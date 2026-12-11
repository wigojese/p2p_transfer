// The recipient's side: nothing here runs until the person presses Connect.
import {
  asSetup,
  commitment,
  createHasher,
  displayCode,
  fingerprintOf,
  fromBase64,
  planPaths,
  random,
  sealer,
  shortCode,
  toBase64,
  type Control,
  type Entry,
  type Invitation,
  type RefusalReason,
  type Setup,
} from '@passage/protocol';
import type { ReceiveEvent } from '../receive/receive';
import { closeSoon, connectionRoute, ICE, queue, throttle, wire } from './peer';
import { createFileReceiver, type Destination, type ReceiveReport } from './receive-files';
import { openSignaling, type ServerMessage } from './signaling';

const ANSWER_WITHIN = 15_000;
const CONNECT_WITHIN = 20_000;

const REFUSALS: Record<RefusalReason, ReceiveEvent['type']> = {
  expired: 'expired',
  revoked: 'revoked',
  inuse: 'inUse',
  refused: 'refused',
  ended: 'senderLeft',
};

export function startRecipient(invitation: Invitation, emit: (event: ReceiveEvent) => void) {
  const send = queue();
  const receive = queue();
  const rn = toBase64(random(16));
  let over = false;
  let joined = false;
  let approved = false;
  let pc: RTCPeerConnection | undefined;
  let channel: RTCDataChannel | undefined;
  let link: ReturnType<typeof wire> | undefined;
  let signaling: ReturnType<typeof openSignaling> | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  // The list of files, gathered page by page.
  let list: { id: string; name: string; count: number; files: Entry[] } | null = null;
  let offered = false;
  let accepted = false;
  let complete = false;
  let receiver: ReturnType<typeof createFileReceiver> | null = null;
  const progress = throttle<{ bytes: number; saved: number; file: number }>((now) =>
    emit({ type: 'progress', ...now }),
  );

  const end = () => {
    if (over) return;
    over = true;
    clearTimeout(timer);
    progress.flush();
    if (!complete) void receiver?.cancel();
    link?.send({ t: 'bye', reason: 'ended' });
    link?.stop();
    if (pc) closeSoon(pc, channel);
    signaling?.close();
    window.removeEventListener('pagehide', end);
  };
  window.addEventListener('pagehide', end);

  const finish = (type: ReceiveEvent['type']) => {
    if (over) return;
    end();
    // After everything is saved, the connection closing is expected.
    if (!complete) emit({ type } as ReceiveEvent);
  };

  function listed(page: Extract<Control, { t: 'manifest' }>) {
    if (offered) return finish('failed');
    list ??= { id: page.id, name: page.name, count: page.count, files: [] };
    if (page.id !== list.id || page.count !== list.count) return finish('failed');
    for (const file of page.files) list.files.push(file);
    if (list.files.length < list.count) return;
    const sizes = list.files.map((file) => file[1]);
    const paths = list.files.length === list.count && planPaths(list.files.map((file) => file[0]));
    if (!paths || !Number.isSafeInteger(sizes.reduce((sum, size) => sum + size, 0))) {
      return finish('failed');
    }
    offered = true;
    emit({ type: 'offer', offer: { name: list.name, paths, sizes } });
  }

  const report = (event: ReceiveReport) => {
    if (over) return;
    if (event.type === 'progress') return progress.push(event);
    progress.flush();
    if (event.type === 'finishing') emit({ type: 'allReceived' });
    else if (event.type === 'trouble') emit(event);
    else if (event.type === 'done') {
      complete = true;
      emit({ type: 'done', saved: event.saved, skipped: event.skipped });
    } else {
      link?.send({ t: 'cancel' });
      finish('failed');
    }
  };

  async function accept(destination: Destination) {
    if (!offered || accepted || over) return;
    accepted = true;
    const hasher = await createHasher();
    if (over) return;
    const sizes = list!.files.map((file) => file[1]);
    receiver = createFileReceiver(
      sizes,
      destination,
      hasher,
      (message) => link?.send(message),
      report,
    );
    link?.send({ t: 'accept' });
  }

  function opened(open: RTCDataChannel) {
    clearTimeout(timer);
    channel = open;
    let hash = '';
    const secret = random(32);
    const message = async (control: Control) => {
      // Once connected, any goodbye means the same to the person: they have gone.
      if (control.t === 'bye') return finish(approved ? 'senderLeft' : REFUSALS[control.reason]);
      if (approved) {
        if (control.t === 'manifest') listed(control);
        else if (control.t === 'cancel') finish('senderLeft');
        else if (control.t === 'pause' || control.t === 'resume') {
          progress.flush();
          emit({ type: control.t });
        }
        return;
      }
      if (control.t === 'commit' && !hash) {
        hash = control.hash;
        link!.send({ t: 'random', r: toBase64(secret) });
      } else if (control.t === 'reveal' && hash) {
        const theirs = fromBase64(control.s);
        // The sender must reveal the value it committed to before seeing ours.
        if ((await commitment(theirs)) !== hash) return finish('refused');
        const code = await shortCode(
          fingerprintOf(pc!.remoteDescription!.sdp),
          fingerprintOf(pc!.localDescription!.sdp),
          theirs,
          secret,
        );
        if (!over) emit({ type: 'needsApproval', code: displayCode(code) });
      } else if (control.t === 'approved') {
        approved = true;
        emit({ type: 'approved' });
        signaling?.close();
        const via = await connectionRoute(pc!);
        if (via && !over) emit({ type: 'route', via });
      }
    };
    link = wire(open, {
      message: (control) => void message(control).catch(() => finish('refused')),
      lost: () => finish(approved ? 'connectionLost' : 'offline'),
    });
  }

  async function run() {
    const seals = await sealer(invitation, 'r2s');
    const tell = (message: Setup) =>
      send(async () => signaling?.send({ type: 'msg', data: await seals.seal(message) }));
    let sn = '';

    async function setup(data: string) {
      const message = asSetup(await seals.open(data));
      if (!message || over) return;
      if (message.t === 'refused' && message.rn === rn) return finish(REFUSALS[message.reason]);
      if (message.t === 'offer' && message.rn === rn && !pc) {
        sn = message.sn;
        clearTimeout(timer);
        timer = setTimeout(() => finish('noDirect'), CONNECT_WITHIN);
        pc = new RTCPeerConnection(ICE);
        pc.onicecandidate = ({ candidate }) => {
          if (candidate) {
            const { candidate: line, sdpMid, sdpMLineIndex } = candidate;
            tell({ t: 'candidate', sn, candidate: { candidate: line, sdpMid, sdpMLineIndex } });
          }
        };
        pc.onconnectionstatechange = () => {
          if (pc!.connectionState === 'failed' && !link) finish('noDirect');
        };
        pc.ondatachannel = ({ channel: open }) => {
          if (open.label === 'control') return opened(open);
          open.binaryType = 'arraybuffer';
          open.onmessage = ({ data }) => {
            // File data before Accept is never expected.
            if (!receiver) return finish('failed');
            link?.alive();
            receiver.frame(data);
          };
        };
        await pc.setRemoteDescription({ type: 'offer', sdp: message.sdp });
        await pc.setLocalDescription();
        tell({ t: 'answer', sn, sdp: pc.localDescription!.sdp });
      } else if (message.t === 'candidate' && message.sn === sn && pc) {
        await pc.addIceCandidate(message.candidate);
      }
    }

    const heard = (message: ServerMessage) => {
      if (message.type === 'joined') {
        joined = true;
        tell({ t: 'hello', v: [1], rn });
        // A sender that cannot read our message stays silent.
        timer = setTimeout(() => finish('offline'), ANSWER_WITHIN);
      } else if (message.type === 'msg') {
        receive(() => setup(message.data).catch(() => finish('noDirect')));
      } else if (message.type === 'error' && !link) {
        finish(
          message.code === 'offline'
            ? 'offline'
            : message.code === 'full'
              ? 'inUse'
              : 'unreachable',
        );
      }
    };

    if (over) return;
    signaling = openSignaling({
      open: () => signaling!.send({ type: 'join', room: invitation.room }),
      message: heard,
      close: () => {
        // Once the channel is open the server is no longer needed.
        if (!link) finish(joined ? 'offline' : 'unreachable');
      },
    });
  }

  run().catch(() => finish('unreachable'));
  return {
    end,
    accept: (destination: Destination) => void accept(destination).catch(() => finish('failed')),
    pause: (value: boolean) => link?.send({ t: value ? 'pause' : 'resume' }),
    retry: () => void receiver?.retry(),
    skip: () => void receiver?.skip(),
    cancel: () => {
      link?.send({ t: 'cancel' });
      end();
    },
  };
}
