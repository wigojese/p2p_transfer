// Everything from the other side is untrusted: each message is checked for shape and size.

export type Candidate = { candidate: string; sdpMid: string | null; sdpMLineIndex: number | null };

export type RefusalReason = 'expired' | 'revoked' | 'inuse' | 'refused' | 'ended';

/** Sealed, and passed on by the signaling server. */
export type Setup =
  | { t: 'hello'; v: number[]; rn: string }
  | { t: 'offer'; v: 1; rn: string; sn: string; sdp: string }
  | { t: 'answer'; sn: string; sdp: string }
  | { t: 'candidate'; sn: string; candidate: Candidate }
  | { t: 'refused'; rn: string; reason: RefusalReason };

/** Sent over the direct, encrypted channel once it is open. */
export type Control =
  | { t: 'commit'; hash: string }
  | { t: 'random'; r: string }
  | { t: 'reveal'; s: string }
  | { t: 'approved' }
  | { t: 'ping' }
  | { t: 'bye'; reason: RefusalReason };

const SDP_LIMIT = 8000;
const REASONS = ['expired', 'revoked', 'inuse', 'refused', 'ended'];

type Check = (value: unknown) => boolean;
const str =
  (max: number): Check =>
  (value) =>
    typeof value === 'string' && value.length <= max;
const nonce: Check = (value) => typeof value === 'string' && /^[\w-]{22}$/.test(value);
const b32: Check = (value) => typeof value === 'string' && /^[\w-]{43}$/.test(value);
const reason: Check = (value) => REASONS.includes(value as string);
const object = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const candidate: Check = (value) =>
  object(value) &&
  str(500)(value.candidate) &&
  (value.sdpMid === null || str(16)(value.sdpMid)) &&
  (value.sdpMLineIndex === null || Number.isInteger(value.sdpMLineIndex));

const SETUP: Record<Setup['t'], Record<string, Check>> = {
  hello: {
    v: (value) => Array.isArray(value) && value.length <= 8 && value.every(Number.isInteger),
    rn: nonce,
  },
  offer: { v: (value) => value === 1, rn: nonce, sn: nonce, sdp: str(SDP_LIMIT) },
  answer: { sn: nonce, sdp: str(SDP_LIMIT) },
  candidate: { sn: nonce, candidate },
  refused: { rn: nonce, reason },
};

const CONTROL: Record<Control['t'], Record<string, Check>> = {
  commit: { hash: b32 },
  random: { r: b32 },
  reveal: { s: b32 },
  approved: {},
  ping: {},
  bye: { reason },
};

function check<T>(shapes: Record<string, Record<string, Check>>, value: unknown): T | null {
  if (!object(value) || typeof value.t !== 'string' || !Object.hasOwn(shapes, value.t)) return null;
  const fields = Object.entries(shapes[value.t]!);
  return fields.every(([name, ok]) => ok(value[name])) ? (value as T) : null;
}

export const asSetup = (value: unknown) => check<Setup>(SETUP, value);

export function asControl(data: unknown): Control | null {
  if (typeof data !== 'string' || data.length > 1000) return null;
  try {
    return check<Control>(CONTROL, JSON.parse(data));
  } catch {
    return null;
  }
}
