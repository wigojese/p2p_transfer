// The recipient's side: nothing here runs until the person presses Connect.
// After approval the page holds a key that only it and the sender know. If the connection
// drops, the page connects again by itself, proves it holds the key (and checks that the
// sender does too), and carries on from the last block it wrote.
import {
  asSetup,
  BLOCK,
  commitment,
  createHasher,
  displayCode,
  fingerprintOf,
  fromBase64,
  newRecipientKey,
  planPaths,
  proof,
  proofMatches,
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
import type { Folder } from './folder';
import type { Kept, Recorder } from './kept';
import { createFileReceiver, type Destination, type ReceiveReport } from './receive-files';
import { openSignaling, type ServerMessage } from './signaling';

const ANSWER_WITHIN = 15_000;
const CONNECT_WITHIN = 20_000;
/** Between attempts to come back: soon at first, then no more often than this. */
const FIRST_RETRY = 500;
const LONGEST_RETRY = 30_000;

const REFUSALS: Record<RefusalReason, ReceiveEvent['type']> = {
  expired: 'expired',
  revoked: 'revoked',
  inuse: 'inUse',
  refused: 'refused',
  ended: 'senderLeft',
};

/** A page coming back after it was closed or reloaded: what it kept, and where it saves. */
export type Back = {
  record: Kept;
  folder: Folder;
  rec: Recorder;
  /** Only to tell the sender this transfer is given up, once, without waiting for it. */
  stop?: boolean;
};

/** Asks for the place to be kept, so that a closed page can carry on. */
export type Keeping = {
  rec: Recorder;
  folder: FileSystemDirectoryHandle;
  tops: [string, string][];
};

export function startRecipient(
  invitation: Invitation,
  emit: (event: ReceiveEvent) => void,
  back?: Back,
) {
  const send = queue();
  const receive = queue();
  let rn = toBase64(random(16));
  let over = false;
  let joined = false;
  let approved = !!back;
  let pc: RTCPeerConnection | undefined;
  let channel: RTCDataChannel | undefined;
  let link: ReturnType<typeof wire> | undefined;
  let signaling: ReturnType<typeof openSignaling> | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  // The list of files, gathered page by page.
  let list: { id: string; name: string; count: number; files: Entry[] } | null =
    back?.record.list ?? null;
  let offered = !!back;
  let accepted = !!back;
  // Set once the sender says it holds the key; a sender that cannot come back never does.
  let kept = !!back;
  // Set while a closed page could still come back to this transfer.
  let rec: Recorder | undefined = back?.rec;
  let complete = false;
  let paused = false;
  let receiver: ReturnType<typeof createFileReceiver> | null = null;
  // What makes the sender recognise this page when it comes back.
  let key: CryptoKey | undefined = back?.record.key;
  let attempts = 0;
  let away = !!back;
  const progress = throttle<{ bytes: number; saved: number; file: number }>((now) =>
    emit({ type: 'progress', ...now }),
  );

  const closeConnection = () => {
    clearTimeout(timer);
    link?.stop();
    link = undefined;
    if (pc) closeSoon(pc, channel);
    pc = undefined;
    channel = undefined;
    signaling?.close();
    signaling = null;
    joined = false;
  };

  const end = () => {
    if (over) return;
    over = true;
    clearTimeout(retryTimer);
    clearTimeout(timer);
    progress.flush();
    if (!complete) {
      void receiver?.cancel();
      void giveUp();
    }
    link?.send({ t: 'bye', reason: 'ended' });
    link?.stop();
    if (pc) closeSoon(pc, channel);
    signaling?.close();
    window.removeEventListener('pagehide', leave);
  };
  /** Nothing is kept for this transfer any more: what was set aside goes too. */
  async function giveUp() {
    const now = rec?.snapshot();
    await rec?.drop();
    if (now && back) await back.folder.discard(now.file, now.held).catch(() => {});
  }

  /** The page is closing. If it keeps its place it says it will come back, which is not a goodbye. */
  const leave = () => {
    if (over) return;
    if (!(rec?.active && kept && accepted && !complete)) return end();
    over = true;
    clearTimeout(retryTimer);
    clearTimeout(timer);
    progress.flush();
    link?.send({ t: 'later' });
    link?.stop();
    if (pc) closeSoon(pc, channel);
    signaling?.close();
    window.removeEventListener('pagehide', leave);
  };
  window.addEventListener('pagehide', leave);

  const finish = (type: ReceiveEvent['type']) => {
    if (over) return;
    end();
    // After everything is saved, the connection closing is expected.
    if (!complete) emit({ type } as ReceiveEvent);
  };

  /** Back after a drop, which is only possible with the key and a transfer under way. */
  const returning = () => approved && accepted && kept && !!key && !complete;

  /** The connection is gone: try again by itself, or end if there is no way back. */
  const lose = (ending: ReceiveEvent['type']) => {
    if (over) return;
    if (!returning() || back?.stop) return finish(ending);
    if (!away) {
      away = true;
      progress.flush();
      emit({ type: 'reconnecting' });
    }
    closeConnection();
    const wait = Math.min(FIRST_RETRY * 2 ** attempts, LONGEST_RETRY);
    attempts += 1;
    clearTimeout(retryTimer);
    retryTimer = setTimeout(() => void attempt().catch(() => lose('offline')), wait);
  };

  function listed(page: Extract<Control, { t: 'manifest' }>) {
    // The same list again, after coming back before it was accepted: nothing to do.
    if (offered && list && page.id === list.id) return;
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
      void rec?.drop();
      emit({ type: 'done', saved: event.saved, skipped: event.skipped });
    } else {
      link?.send({ t: 'cancel' });
      finish('failed');
    }
  };

  async function accept(destination: Destination, keeping?: Keeping) {
    if (!offered || accepted || over) return;
    accepted = true;
    const hasher = await createHasher();
    if (over) return;
    const sizes = list!.files.map((file) => file[1]);
    if (keeping && key) {
      rec = keeping.rec;
      rec.start({
        room: invitation.room,
        list: list!,
        paths: planPaths(list!.files.map((file) => file[0]))!,
        sizes,
        key,
        folder: keeping.folder,
        tops: keeping.tops,
        file: 0,
        held: null,
        saved: 0,
        skipped: [],
        updated: Date.now(),
      });
    }
    receiver = createFileReceiver(
      sizes,
      destination,
      hasher,
      (message) => link?.send(message),
      report,
      { checkpoint: (now) => rec?.moved(now) },
    );
    link?.send({ t: 'accept' });
  }

  /** Once the sender has shown it holds the key too: say where to carry on. */
  async function carryOn() {
    away = false;
    attempts = 0;
    if (back?.stop) {
      link?.send({ t: 'cancel' });
      return end();
    }
    if (receiver && list) {
      const at = await receiver.rejoin();
      if (!at || over) return;
      link?.send({ t: 'rejoin', id: list.id, ...at });
      // Paused here, still paused there.
      if (paused) link?.send({ t: 'pause' });
    }
    emit({ type: 'connectionRestored' });
    const via = pc && (await connectionRoute(pc));
    if (via && !over) emit({ type: 'route', via });
  }

  function opened(open: RTCDataChannel) {
    clearTimeout(timer);
    channel = open;
    let hash = '';
    const secret = random(32);
    // This connection's side of the proof, kept until the sender answers it.
    let asked: { n: Uint8Array; r: Uint8Array; sender: Uint8Array; own: Uint8Array } | null = null;
    const message = async (control: Control) => {
      if (control.t === 'bye') {
        // A goodbye before the proof is finished is a refusal, not the sender leaving.
        return finish(approved && !asked ? 'senderLeft' : REFUSALS[control.reason]);
      }
      if (approved) {
        if (control.t === 'challenge' && key && !asked) {
          const n = fromBase64(control.n);
          const r = random(32);
          const sender = fingerprintOf(pc!.remoteDescription!.sdp);
          const own = fingerprintOf(pc!.localDescription!.sdp);
          asked = { n, r, sender, own };
          const mac = await proof(key, 'recipient', sender, own, n, r);
          link?.send({ t: 'proof', r: toBase64(r), mac });
        } else if (control.t === 'verified' && key && asked) {
          const { n, r, sender, own } = asked;
          // The sender must hold the key as well: someone with only the link cannot.
          if (!(await proofMatches(key, 'sender', sender, own, n, r, control.mac))) {
            return finish('refused');
          }
          asked = null;
          await carryOn();
        } else if (control.t === 'kept') kept = true;
        else if (control.t === 'manifest') listed(control);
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
        // The key is given once, over this encrypted channel; the page keeps it unreadable.
        const made = await newRecipientKey();
        key = made.key;
        link?.send({ t: 'key', k: toBase64(made.raw) });
        emit({ type: 'approved' });
        signaling?.close();
        const via = await connectionRoute(pc!);
        if (via && !over) emit({ type: 'route', via });
      }
    };
    link = wire(open, {
      message: (control) => void message(control).catch(() => finish('refused')),
      lost: () => lose(approved ? 'connectionLost' : 'offline'),
    });
  }

  async function attempt() {
    if (over) return;
    rn = toBase64(random(16));
    const seals = await sealer(invitation, 'r2s');
    const tell = (message: Setup) =>
      send(async () => signaling?.send({ type: 'msg', data: await seals.seal(message) }));
    let sn = '';
    // Coming back, a failed attempt is only tried again; the first time it ends.
    const failed = (type: ReceiveEvent['type']) => lose(type);
    const mine = rn;

    async function setup(data: string) {
      const message = asSetup(await seals.open(data));
      if (!message || over || mine !== rn) return;
      if (message.t === 'refused' && message.rn === rn) {
        // The sender answers a returning page only to say it has stopped for good.
        return finish(REFUSALS[message.reason]);
      }
      if (message.t === 'offer' && message.rn === rn && !pc) {
        sn = message.sn;
        clearTimeout(timer);
        timer = setTimeout(() => failed('noDirect'), CONNECT_WITHIN);
        pc = new RTCPeerConnection(ICE);
        pc.onicecandidate = ({ candidate }) => {
          if (candidate) {
            const { candidate: line, sdpMid, sdpMLineIndex } = candidate;
            tell({ t: 'candidate', sn, candidate: { candidate: line, sdpMid, sdpMLineIndex } });
          }
        };
        pc.onconnectionstatechange = () => {
          if (pc?.connectionState === 'failed' && !link) failed('noDirect');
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
        timer = setTimeout(() => failed('offline'), ANSWER_WITHIN);
      } else if (message.type === 'msg') {
        receive(() => setup(message.data).catch(() => failed('noDirect')));
      } else if (message.type === 'error' && !link) {
        failed(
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
        if (!link && mine === rn) failed(joined ? 'offline' : 'unreachable');
      },
    });
  }

  /** Coming back: read what was kept off the disk, then reach the sender. */
  async function prepare(here: Back) {
    const { record } = here;
    if (here.stop) return void (await attempt());
    const hasher = await createHasher();
    const sizes = record.sizes;
    const hashes = record.held?.pieces.length
      ? await here.folder.back(record.file, record.held, (bytes) => hasher.block(bytes))
      : [];
    if (over) return;
    receiver = createFileReceiver(
      sizes,
      here.folder,
      hasher,
      (message) => link?.send(message),
      report,
      {
        resume: {
          file: record.file,
          offset: hashes.length * BLOCK,
          saved: record.saved,
          skipped: record.skipped,
          hashes,
        },
        checkpoint: (now) => rec?.moved(now),
      },
    );
    emit({ type: 'reconnecting' });
    await attempt();
  }

  if (back) prepare(back).catch(() => finish('failed'));
  else attempt().catch(() => finish('unreachable'));
  return {
    end,
    accept: (destination: Destination, keeping?: Keeping) =>
      void accept(destination, keeping).catch(() => finish('failed')),
    pause: (value: boolean) => {
      paused = value;
      link?.send({ t: value ? 'pause' : 'resume' });
    },
    retry: () => void receiver?.retry(),
    skip: () => void receiver?.skip(),
    cancel: () => {
      link?.send({ t: 'cancel' });
      end();
    },
  };
}
