// Everything from the other side is untrusted: each message is checked for shape and size.
import { MAX_DEPTH } from './paths.ts';
import { MAX_FILES } from './transfer.ts';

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
  // After approval: the recipient's key, and on every later connection the proof of it.
  | { t: 'key'; k: string }
  /** The sender holds the key and will know this recipient again; without it nobody retries. */
  | { t: 'kept' }
  /** The page is closing but keeps what it needs to come back; unlike `bye`, not final. */
  | { t: 'later' }
  | { t: 'challenge'; n: string }
  | { t: 'proof'; r: string; mac: string }
  | { t: 'verified'; mac: string }
  /** From a returning recipient: everything before this file is saved; carry on here. */
  | { t: 'rejoin'; id: string; file: number; offset: number; epoch: number }
  | { t: 'ping' }
  | { t: 'bye'; reason: RefusalReason }
  // After approval only. The list of files, in as many pages as it needs.
  | { t: 'manifest'; id: string; name: string; count: number; files: Entry[] }
  | { t: 'accept' }
  /** Bytes the recipient has checked and written, counted across all files. */
  | { t: 'ack'; at: number; epoch: number }
  /** Send again from here. */
  | { t: 'from'; file: number; offset: number; epoch: number }
  | { t: 'saved'; file: number }
  | { t: 'done'; saved: number }
  | { t: 'pause' }
  | { t: 'resume' }
  | { t: 'cancel' };

/** Path segments, size, last change. */
export type Entry = [string[], number, number];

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
const count: Check = (value) => Number.isSafeInteger(value) && (value as number) >= 0;
const entry: Check = (value) =>
  Array.isArray(value) &&
  value.length === 3 &&
  Array.isArray(value[0]) &&
  value[0].length > 0 &&
  value[0].length <= MAX_DEPTH &&
  value[0].every(str(1000)) &&
  count(value[1]) &&
  Number.isSafeInteger(value[2]);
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
  key: { k: b32 },
  kept: {},
  later: {},
  challenge: { n: b32 },
  proof: { r: b32, mac: b32 },
  verified: { mac: b32 },
  rejoin: { id: nonce, file: count, offset: count, epoch: count },
  ping: {},
  bye: { reason },
  manifest: {
    id: nonce,
    name: str(60),
    count: (value) => count(value) && (value as number) > 0 && (value as number) <= MAX_FILES,
    files: (value) => Array.isArray(value) && value.length > 0 && value.every(entry),
  },
  accept: {},
  ack: { at: count, epoch: count },
  from: { file: count, offset: count, epoch: count },
  saved: { file: count },
  done: { saved: count },
  pause: {},
  resume: {},
  cancel: {},
};

function check<T>(shapes: Record<string, Record<string, Check>>, value: unknown): T | null {
  if (!object(value) || typeof value.t !== 'string' || !Object.hasOwn(shapes, value.t)) return null;
  const fields = Object.entries(shapes[value.t]!);
  return fields.every(([name, ok]) => ok(value[name])) ? (value as T) : null;
}

export const asSetup = (value: unknown) => check<Setup>(SETUP, value);

// Only the list of files is ever long.
const PAGE_LIMIT = 60_000;
const SHORT_LIMIT = 1000;

export function asControl(data: unknown): Control | null {
  if (typeof data !== 'string' || data.length > PAGE_LIMIT) return null;
  try {
    const message = check<Control>(CONTROL, JSON.parse(data));
    return message && (message.t === 'manifest' || data.length <= SHORT_LIMIT) ? message : null;
  } catch {
    return null;
  }
}

/** Splits the list of files into messages small enough for any receiver. */
export function manifestPages(id: string, name: string, files: Entry[]): Control[] {
  const pages: Control[] = [];
  let page: Entry[] = [];
  let bytes = 0;
  const flush = () => {
    pages.push({ t: 'manifest', id, name, count: files.length, files: page });
    page = [];
    bytes = 0;
  };
  for (const file of files) {
    const size = new TextEncoder().encode(JSON.stringify(file)).length + 1;
    if (page.length && bytes + size > PAGE_LIMIT - SHORT_LIMIT) flush();
    page.push(file);
    bytes += size;
  }
  if (page.length) flush();
  return pages;
}
