// The recipient's side: nothing here runs until the person presses Connect.
import {
  asSetup,
  commitment,
  displayCode,
  fingerprintOf,
  fromBase64,
  random,
  sealer,
  shortCode,
  toBase64,
  type Control,
  type Invitation,
  type RefusalReason,
  type Setup,
} from '@passage/protocol';
import type { ReceiveEvent } from '../receive/receive';
import { closeSoon, connectionRoute, ICE, queue, wire } from './peer';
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

  const end = () => {
    if (over) return;
    over = true;
    clearTimeout(timer);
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
    emit({ type } as ReceiveEvent);
  };

  function opened(open: RTCDataChannel) {
    clearTimeout(timer);
    channel = open;
    let hash = '';
    const secret = random(32);
    const message = async (control: Control) => {
      if (control.t === 'bye') return finish(REFUSALS[control.reason]);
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
      } else if (control.t === 'approved' && !approved) {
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
        pc.ondatachannel = ({ channel: open }) => opened(open);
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
  return { end };
}
