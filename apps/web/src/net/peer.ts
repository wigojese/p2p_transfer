// What both sides of a connection share.
import { asControl, type Control } from '@passage/protocol';
import type { Route } from '@passage/ui/flow';

// A public address helper only. There is no relay (TURN) address, so none can be used.
export const ICE: RTCConfiguration = { iceServers: [{ urls: 'stun:stun.cloudflare.com:3478' }] };

const PING_EVERY = 3_000;
const LOST_AFTER = 10_000;

/** The open channel: checked messages in, and word when the other side goes quiet. */
export function wire(
  channel: RTCDataChannel,
  on: { message(message: Control): void; lost(): void },
) {
  let heard = Date.now();
  let over = false;
  const send = (message: Control) => {
    if (channel.readyState === 'open') channel.send(JSON.stringify(message));
  };
  const lost = () => {
    if (over) return;
    stop();
    on.lost();
  };
  const timer = setInterval(() => {
    if (Date.now() - heard > LOST_AFTER) return lost();
    send({ t: 'ping' });
  }, PING_EVERY);
  const stop = () => {
    over = true;
    clearInterval(timer);
  };
  channel.onmessage = ({ data }) => {
    const message = asControl(data);
    if (!message || over) return;
    heard = Date.now();
    if (message.t !== 'ping') on.message(message);
  };
  // Messages already received are handled first.
  channel.onclose = () => setTimeout(lost);
  return { send, stop };
}

/** Closes after what was just sent has had time to leave. */
export function closeSoon(pc: RTCPeerConnection, channel?: RTCDataChannel) {
  channel?.close();
  setTimeout(() => pc.close(), 500);
}

const PRIVATE =
  /^(10\.|127\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|::1$|fe[89ab]|f[cd])/i;

type Candidate = { candidateType?: string; address?: string };

const near = (address: string) => PRIVATE.test(address) || address.endsWith('.local');

/**
 * Browsers hide the address of a "host" candidate in their statistics. The session
 * description still lists them: if every one is local, so is the hidden one.
 */
export function reveal(candidate: Candidate, sdp: string): Candidate {
  if (candidate.address || candidate.candidateType !== 'host') return candidate;
  const hosts = [...sdp.matchAll(/^a=candidate:\S+ \d+ \S+ \d+ (\S+) \d+ typ host\b/gm)];
  return hosts.length && hosts.every((match) => near(match[1]!))
    ? { ...candidate, address: 'hidden.local' }
    : candidate;
}

/** From this side's own statistics and addresses, never from what the other side claims. */
export function routeOf(local: Candidate, remote: Candidate): Route {
  if (local.candidateType === 'relay' || remote.candidateType === 'relay') return 'relayed';
  // An unknown address is not evidence of a local network, so it counts as direct.
  return near(local.address ?? '') && near(remote.address ?? '') ? 'local' : 'direct';
}

export async function connectionRoute(pc: RTCPeerConnection): Promise<Route | null> {
  const stats = await pc.getStats();
  let pair: { localCandidateId: string; remoteCandidateId: string } | undefined;
  stats.forEach((entry) => {
    if (entry.type === 'transport' && entry.selectedCandidatePairId) {
      pair = stats.get(entry.selectedCandidatePairId);
    }
  });
  if (!pair) return null;
  return routeOf(
    reveal(stats.get(pair.localCandidateId), pc.localDescription?.sdp ?? ''),
    reveal(stats.get(pair.remoteCandidateId), pc.remoteDescription?.sdp ?? ''),
  );
}

/** Runs async work one at a time, in the order it arrived. */
export function queue() {
  let tail: Promise<unknown> = Promise.resolve();
  return (work: () => unknown) => {
    tail = tail.then(work).catch(() => {});
  };
}
