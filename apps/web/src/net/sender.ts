// The browser sender's side of one invitation: register, answer whoever knows the secret,
// compare codes, approve one recipient, then send. Nothing about the files leaves before
// approval, and no file content before the recipient accepts.
import {
  asSetup,
  BLOCK,
  commitment,
  createHasher,
  createInvitation,
  displayCode,
  fingerprintOf,
  formatLink,
  FRAME,
  fromBase64,
  manifestPages,
  random,
  sealer,
  shortCode,
  toBase64,
  type Control,
  type RefusalReason,
  type Setup,
} from '@passage/protocol';
import type { StartSender } from '@passage/ui/flow';
import { closeSoon, connectionRoute, ICE, queue, throttle, wire } from './peer';
import { createFileSender, type SendReport } from './send-files';
import { openSignaling, type ServerMessage } from './signaling';

const EXPIRES_AFTER = 24 * 60 * 60 * 1000;
const OPEN_WITHIN = 30_000;
const MAX_HANDSHAKES = 3;
const RETRIES = 5;

type Peer = {
  id: number;
  pc: RTCPeerConnection;
  channel: RTCDataChannel;
  /** File data only, so that pause and cancel never wait behind it. */
  data: RTCDataChannel;
  rn: string;
  sn: string;
  timer: ReturnType<typeof setTimeout>;
  link?: ReturnType<typeof wire>;
};

export const startSender: StartSender = (askFirst, emit, offered) => {
  const peers = new Map<number, Peer>();
  const send = queue();
  const receive = queue();
  let over = false;
  let closedFor: RefusalReason | null = null;
  let holder: Peer | null = null;
  let approved = false;
  let signaling: ReturnType<typeof openSignaling> | null = null;
  let registered = false;
  let retries = 0;
  let expiry: ReturnType<typeof setTimeout> | undefined;
  let accepted = false;
  let engine: ReturnType<typeof createFileSender> | null = null;
  const progress = throttle<{ bytes: number; saved: number }>((now) =>
    emit({ type: 'progress', ...now }),
  );

  const drop = (peer: Peer, reason?: RefusalReason) => {
    clearTimeout(peer.timer);
    if (reason) peer.link?.send({ t: 'bye', reason });
    peer.link?.stop();
    closeSoon(peer.pc, peer.channel);
    peers.delete(peer.id);
    if (holder === peer) holder = null;
  };

  // The invitation stops working; the room stays so that later visitors can be told why.
  const stop = (reason: RefusalReason) => {
    closedFor = reason;
    for (const peer of [...peers.values()]) drop(peer, peer === holder ? reason : undefined);
  };

  const end = () => {
    if (over) return;
    stop('ended');
    over = true;
    engine?.stop();
    progress.flush();
    clearTimeout(expiry);
    signaling?.close();
    window.removeEventListener('pagehide', end);
  };
  window.addEventListener('pagehide', end);

  const approve = (peer: Peer) => {
    approved = true;
    clearTimeout(expiry);
    peer.link!.send({ t: 'approved' });
    const files = offered.files.map(
      (file) => [file.path, file.size, file.modified] as [string[], number, number],
    );
    const id = toBase64(random(16));
    for (const page of manifestPages(id, offered.name, files)) peer.link!.send(page);
    void connectionRoute(peer.pc).then((via) => via && emit({ type: 'route', via }));
  };

  const report = (event: SendReport) => {
    if (event.type === 'progress') return progress.push(event);
    progress.flush();
    if (event.type === 'allSent') emit({ type: 'allSent' });
    else if (event.type === 'resending') emit({ type: 'resending' });
    else if (event.type === 'unreadable') emit({ type: 'unreadable', file: event.file });
    else if (event.type === 'done') {
      emit({ type: 'saved', count: event.saved });
      end();
    } else {
      end();
      emit({ type: 'connectionLost' });
    }
  };

  async function transfer(peer: Peer) {
    const hasher = await createHasher();
    const { data, pc } = peer;
    if (data.readyState === 'connecting') {
      await new Promise((open) => data.addEventListener('open', open, { once: true }));
    }
    if (over || holder !== peer) return;
    data.bufferedAmountLowThreshold = 4 * BLOCK;
    const sources = offered.files.map(({ file, size }) => ({
      size,
      read: (start: number, end: number) => file.slice(start, end).arrayBuffer(),
    }));
    const pipe = {
      send: (frame: ArrayBuffer) => data.send(frame),
      queued: () => data.bufferedAmount,
      drained: () =>
        new Promise<void>((done) => {
          data.addEventListener('bufferedamountlow', () => done(), { once: true });
        }),
    };
    const largest = Math.min(FRAME, pc.sctp?.maxMessageSize || FRAME);
    engine = createFileSender(sources, pipe, hasher, report, largest);
  }

  /** What the recipient says once approved. */
  const heardAfterApproval = (peer: Peer, control: Control) => {
    if (control.t === 'accept' && !accepted) {
      accepted = true;
      emit({ type: 'accepted' });
      void transfer(peer).catch(() => report({ type: 'failed' }));
    } else if (control.t === 'cancel') {
      const started = accepted;
      end();
      emit({ type: started ? 'recipientLeft' : 'declined' });
    } else if (control.t === 'pause' || control.t === 'resume') {
      engine?.pause(control.t === 'pause');
      progress.flush();
      emit({ type: control.t });
    } else engine?.handle(control);
  };

  async function run() {
    const invitation = await createInvitation();
    const seals = await sealer(invitation, 's2r');
    const tell = (to: number, message: Setup) =>
      send(async () => signaling?.send({ type: 'msg', to, data: await seals.seal(message) }));

    async function offer(id: number, rn: string) {
      const pc = new RTCPeerConnection(ICE);
      const channel = pc.createDataChannel('control');
      const data = pc.createDataChannel('data');
      const sn = toBase64(random(16));
      const peer: Peer = {
        id,
        pc,
        channel,
        data,
        rn,
        sn,
        timer: setTimeout(() => drop(peer), OPEN_WITHIN),
      };
      peers.set(id, peer);
      pc.onicecandidate = ({ candidate }) => {
        if (candidate) {
          const { candidate: line, sdpMid, sdpMLineIndex } = candidate;
          tell(id, { t: 'candidate', sn, candidate: { candidate: line, sdpMid, sdpMLineIndex } });
        }
      };
      channel.onopen = () => opened(peer);
      await pc.setLocalDescription();
      tell(id, { t: 'offer', v: 1, rn, sn, sdp: pc.localDescription!.sdp });
    }

    function opened(peer: Peer) {
      clearTimeout(peer.timer);
      const secret = random(32);
      let revealed = false;
      const message = async (control: Control) => {
        if (control.t === 'bye') {
          drop(peer);
          emit({ type: 'recipientLeft' });
        } else if (control.t === 'random' && askFirst && !revealed) {
          revealed = true;
          peer.link!.send({ t: 'reveal', s: toBase64(secret) });
          const code = await shortCode(
            fingerprintOf(peer.pc.localDescription!.sdp),
            fingerprintOf(peer.pc.remoteDescription!.sdp),
            secret,
            fromBase64(control.r),
          );
          if (holder === peer) emit({ type: 'recipientConnected', code: displayCode(code) });
        } else if (approved && holder === peer) {
          heardAfterApproval(peer, control);
        }
      };
      peer.link = wire(peer.channel, {
        message: (control) => void message(control).catch(() => drop(peer)),
        lost: () => {
          if (holder !== peer) return;
          const wasApproved = approved;
          engine?.stop();
          progress.flush();
          drop(peer);
          emit({ type: wasApproved ? 'connectionLost' : 'recipientLeft' });
        },
      });
      // One recipient only (D4): whoever comes second is told the link is taken.
      if (holder || approved || closedFor) return drop(peer, closedFor ?? 'inuse');
      holder = peer;
      if (askFirst) {
        void commitment(secret).then((hash) => peer.link!.send({ t: 'commit', hash }));
      } else {
        emit({ type: 'recipientConnected', code: '' });
        approve(peer);
      }
    }

    async function setup(from: number, data: string) {
      const message = asSetup(await seals.open(data));
      // Nothing is answered unless it was sealed with the secret from the link.
      if (!message) return;
      const peer = peers.get(from);
      if (message.t === 'hello') {
        const reason = closedFor ?? (approved || holder ? 'inuse' : null);
        if (reason) return tell(from, { t: 'refused', rn: message.rn, reason });
        if (!peer && message.v.includes(1) && peers.size < MAX_HANDSHAKES) {
          await offer(from, message.rn);
        }
      } else if (message.t === 'answer' && peer?.sn === message.sn) {
        if (!peer.pc.remoteDescription) {
          await peer.pc
            .setRemoteDescription({ type: 'answer', sdp: message.sdp })
            .catch(() => drop(peer));
        }
      } else if (message.t === 'candidate' && peer?.sn === message.sn) {
        await peer.pc.addIceCandidate(message.candidate);
      }
    }

    const heard = (message: ServerMessage) => {
      if (message.type === 'registered') {
        retries = 0;
        if (!registered) emit({ type: 'linkReady', link: formatLink(location.origin, invitation) });
        registered = true;
      } else if (message.type === 'msg' && message.from) {
        const { from, data } = message;
        receive(() => setup(from, data));
      } else if (message.type === 'left') {
        const peer = peers.get(message.from);
        // After approval the direct channel no longer depends on the server.
        if (!peer || (peer === holder && approved)) return;
        const waiting = peer === holder;
        drop(peer);
        if (waiting) emit({ type: 'recipientLeft' });
      }
    };

    const listen = () => {
      if (over) return;
      signaling = openSignaling({
        open: () => signaling!.send({ type: 'register', owner: invitation.owner }),
        message: heard,
        close: () => {
          if (over || approved) return;
          if (registered && retries++ < RETRIES) return void setTimeout(listen, 1000 * retries);
          end();
          emit({ type: 'unreachable' });
        },
      });
    };

    expiry = setTimeout(() => {
      if (approved) return;
      stop('expired');
      emit({ type: 'expired' });
    }, EXPIRES_AFTER);
    listen();
  }

  run().catch(() => {
    end();
    emit({ type: 'unreachable' });
  });

  return {
    approve: () => holder?.link && !approved && approve(holder),
    reject: () => {
      // The one refused is told so; anyone later finds the link withdrawn.
      if (holder) drop(holder, 'refused');
      stop('revoked');
    },
    revoke: () => stop('revoked'),
    pause: (value) => {
      engine?.pause(value);
      holder?.link?.send({ t: value ? 'pause' : 'resume' });
    },
    cancel: () => {
      holder?.link?.send({ t: 'cancel' });
      end();
    },
    end,
  };
};
