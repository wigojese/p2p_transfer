// Standard primitives only (SECURITY_THREAT_MODEL.md, section 4).
import { fromBase64, join, random, sha256, text, toBase64 } from './bytes.ts';

const VERSION = 1;

export type Invitation = { room: string; secret: string };

/** The sender's side of a new invitation. `owner` proves the room is theirs. */
export async function createInvitation(): Promise<Invitation & { owner: string }> {
  const owner = random(32);
  return {
    owner: toBase64(owner),
    room: await roomFor(toBase64(owner)),
    secret: toBase64(random(16)),
  };
}

export async function roomFor(owner: string): Promise<string> {
  return toBase64((await sha256(fromBase64(owner))).slice(0, 16));
}

export const formatLink = (origin: string, { room, secret }: Invitation) =>
  `${origin}/r#1.${room}.${secret}`;

const ID = /^[\w-]{22}$/; // 16 bytes

/** Reads the part after "#". Returns null for anything that is not a complete invitation. */
export function parseHash(hash: string): Invitation | null {
  const [version, room, secret, ...rest] = hash.replace(/^#/, '').split('.');
  if (version !== '1' || rest.length || !room || !secret) return null;
  return ID.test(room) && ID.test(secret) ? { room, secret } : null;
}

export function parseLink(address: string): Invitation | null {
  try {
    const url = new URL(address.trim());
    return url.pathname === '/r' ? parseHash(url.hash) : null;
  } catch {
    return null;
  }
}

export type Direction = 's2r' | 'r2s';

export type Sealer = {
  /** `nonce` is only for the shared test vectors. */
  seal(message: unknown, nonce?: Uint8Array<ArrayBuffer>): Promise<string>;
  /** Null when the data is not a message from the other side of this invitation. */
  open(data: string): Promise<unknown>;
};

/** One per side: it seals what this side sends and opens what the other side sends. */
export async function sealer({ room, secret }: Invitation, sends: Direction): Promise<Sealer> {
  const roomId = fromBase64(room);
  const base = await crypto.subtle.importKey('raw', fromBase64(secret), 'HKDF', false, [
    'deriveKey',
  ]);
  const key = (direction: Direction) =>
    crypto.subtle.deriveKey(
      { name: 'HKDF', hash: 'SHA-256', salt: roomId, info: text(`passage/1 ${direction}`) },
      base,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt'],
    );
  const receives: Direction = sends === 's2r' ? 'r2s' : 's2r';
  const [out, back] = await Promise.all([key(sends), key(receives)]);
  const bound = (direction: Direction) => join(new Uint8Array([VERSION]), roomId, text(direction));

  return {
    async seal(message, nonce = random(12)) {
      const body = await crypto.subtle.encrypt(
        { name: 'AES-GCM', iv: nonce, additionalData: bound(sends) },
        out,
        text(JSON.stringify(message)),
      );
      return toBase64(join(new Uint8Array([VERSION]), nonce, new Uint8Array(body)));
    },
    async open(data) {
      try {
        const bytes = fromBase64(data);
        if (bytes[0] !== VERSION) return null;
        const plain = await crypto.subtle.decrypt(
          { name: 'AES-GCM', iv: bytes.slice(1, 13), additionalData: bound(receives) },
          back,
          bytes.slice(13),
        );
        return JSON.parse(new TextDecoder().decode(plain)) as unknown;
      } catch {
        return null;
      }
    },
  };
}

/**
 * The certificate fingerprint named in a session description, as raw bytes, so that
 * differences in how two libraries write the line cannot change the code.
 */
export function fingerprintOf(sdp: string): Uint8Array<ArrayBuffer> {
  const found = new Set<string>();
  for (const match of sdp.matchAll(/^a=fingerprint:sha-256 ([0-9a-f:]+)\s*$/gim)) {
    found.add(match[1]!.replace(/:/g, '').toLowerCase());
  }
  const [hex, ...others] = [...found];
  if (!hex || others.length || hex.length !== 64) throw new Error('no single fingerprint');
  return Uint8Array.from({ length: 32 }, (_, i) => parseInt(hex.slice(i * 2, i * 2 + 2), 16));
}

/**
 * Proof that a connection belongs to the recipient who was approved, and that the sender
 * is the one that approved them. `n` is the sender's fresh random value, `r` the recipient's;
 * each direction has its own label, so one proof cannot be sent back as the other.
 */
export async function proof(
  key: CryptoKey,
  role: 'recipient' | 'sender',
  senderFingerprint: Uint8Array,
  recipientFingerprint: Uint8Array,
  n: Uint8Array,
  r: Uint8Array,
): Promise<string> {
  const data = join(text(`passage/1 proof ${role}`), senderFingerprint, recipientFingerprint, n, r);
  return toBase64(new Uint8Array(await crypto.subtle.sign('HMAC', key, data)));
}

/** Whether `mac` is the proof for these inputs, compared by the browser's own verifier. */
export async function proofMatches(
  key: CryptoKey,
  role: 'recipient' | 'sender',
  senderFingerprint: Uint8Array,
  recipientFingerprint: Uint8Array,
  n: Uint8Array,
  r: Uint8Array,
  mac: string,
): Promise<boolean> {
  try {
    const data = join(
      text(`passage/1 proof ${role}`),
      senderFingerprint,
      recipientFingerprint,
      n,
      r,
    );
    return await crypto.subtle.verify('HMAC', key, fromBase64(mac), data);
  } catch {
    return false;
  }
}

/** A new recipient key: the bytes to give the sender once, and a key that cannot be read back. */
export async function newRecipientKey(): Promise<{ raw: Uint8Array<ArrayBuffer>; key: CryptoKey }> {
  const raw = random(32);
  return { raw, key: await recipientKey(raw) };
}

export const recipientKey = (raw: Uint8Array<ArrayBuffer>) =>
  crypto.subtle.importKey('raw', raw, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);

export const commitment = async (senderRandom: Uint8Array) => toBase64(await sha256(senderRandom));

/** The six digits both people compare. */
export async function shortCode(
  senderFingerprint: Uint8Array,
  recipientFingerprint: Uint8Array,
  senderRandom: Uint8Array,
  recipientRandom: Uint8Array,
): Promise<string> {
  const digest = await sha256(
    text('passage/1 code'),
    senderFingerprint,
    recipientFingerprint,
    senderRandom,
    recipientRandom,
  );
  const number = new DataView(digest.buffer).getUint32(0) % 1_000_000;
  return String(number).padStart(6, '0');
}

export const displayCode = (code: string) => `${code.slice(0, 3)} ${code.slice(3)}`;
