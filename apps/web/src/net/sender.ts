// The browser sender's side of one invitation: register, answer whoever knows the secret,
// compare codes, approve one recipient. No file names, sizes or contents are sent.
import {
  asSetup,
  commitment,
  createInvitation,
  displayCode,
  fingerprintOf,
  formatLink,
  fromBase64,
  random,
  sealer,
  shortCode,
  toBase64,
  type Control,
  type RefusalReason,
  type Setup,
} from '@passage/protocol';
import type { StartSender } from '@passage/ui/flow';
import { closeSoon, connectionRoute, ICE, queue, wire } from './peer';
import { openSignaling, type ServerMessage } from './signaling';

const EXPIRES_AFTER = 24 * 60 * 60 * 1000;
const OPEN_WITHIN = 30_000;
const MAX_HANDSHAKES = 3;
const RETRIES = 5;

type Peer = {
  id: number;
  pc: RTCPeerConnection;
  channel: RTCDataChannel;
  rn: string;
  sn: string;
  timer: ReturnType<typeof setTimeout>;
  link?: ReturnType<typeof wire>;
};

export const startSender: StartSender = (askFirst, emit) => {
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
    clearTimeout(expiry);
    signaling?.close();
    window.removeEventListener('pagehide', end);
  };
  window.addEventListener('pagehide', end);

  const approve = (peer: Peer) => {
    approved = true;
    clearTimeout(expiry);
    peer.link!.send({ t: 'approved' });
    void connectionRoute(peer.pc).then((via) => via && emit({ type: 'route', via }));
  };

  async function run() {
    const invitation = await createInvitation();
    const seals = await sealer(invitation, 's2r');
    const tell = (to: number, message: Setup) =>
      send(async () => signaling?.send({ type: 'msg', to, data: await seals.seal(message) }));

    async function offer(id: number, rn: string) {
      const pc = new RTCPeerConnection(ICE);
      const channel = pc.createDataChannel('control');
      const sn = toBase64(random(16));
      const peer: Peer = {
        id,
        pc,
        channel,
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
        }
      };
      peer.link = wire(peer.channel, {
        message: (control) => void message(control).catch(() => drop(peer)),
        lost: () => {
          if (holder !== peer) return;
          const wasApproved = approved;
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
        approve(peer);
        emit({ type: 'recipientConnected', code: '' });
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
    end,
  };
};
