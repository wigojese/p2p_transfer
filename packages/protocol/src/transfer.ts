// How file bytes travel on the direct "data" channel, and how a file is fingerprinted.
// docs/ARCHITECTURE.md, section 4. crates/transfer-core must match this from Stage 11.
import { createBLAKE3 } from 'hash-wasm';
import { join, text } from './bytes.ts';

export const BLOCK = 1 << 20;
/** The largest message sent, header included. webrtc-rs accepts no more. */
export const FRAME = 1 << 16;
export const HEADER = 16;
export const MAX_FILES = 100_000;

export const DATA = 1;
/** After a block's data: its hash. */
export const HASH = 2;
/** After a file's last block: the file's fingerprint. */
export const END = 3;
/** The sender can no longer read this file. */
export const GONE = 4;

export type Frame = {
  type: number;
  /** Raised each time the recipient asks to be sent something again. */
  epoch: number;
  file: number;
  offset: number;
  payload: Uint8Array<ArrayBuffer>;
};

// [type][epoch][0][0][file: u32][offset: u64], big-endian, then the payload.
export function encodeFrame({ type, epoch, file, offset, payload }: Frame): ArrayBuffer {
  const out = new Uint8Array(HEADER + payload.length);
  const view = new DataView(out.buffer);
  view.setUint8(0, type);
  view.setUint8(1, epoch & 255);
  view.setUint32(4, file);
  view.setBigUint64(8, BigInt(offset));
  out.set(payload, HEADER);
  return out.buffer;
}

export function decodeFrame(data: unknown): Frame | null {
  if (!(data instanceof ArrayBuffer) || data.byteLength < HEADER || data.byteLength > FRAME) {
    return null;
  }
  const view = new DataView(data);
  const type = view.getUint8(0);
  const offset = view.getBigUint64(8);
  if (type < DATA || type > GONE || offset > BigInt(Number.MAX_SAFE_INTEGER)) return null;
  return {
    type,
    epoch: view.getUint8(1),
    file: view.getUint32(4),
    offset: Number(offset),
    payload: new Uint8Array(data, HEADER),
  };
}

export const sameBytes = (a: Uint8Array, b: Uint8Array) =>
  a.length === b.length && a.every((byte, i) => byte === b[i]);

/** BLAKE3 of each block, and of a file as its size plus those block hashes. */
export async function createHasher() {
  const blake3 = await createBLAKE3();
  const hash = (data: Uint8Array) =>
    new Uint8Array(blake3.init().update(data).digest('binary')) as Uint8Array<ArrayBuffer>;
  return {
    block: hash,
    file(size: number, blocks: Uint8Array[]) {
      const length = new Uint8Array(8);
      new DataView(length.buffer).setBigUint64(0, BigInt(size));
      return hash(join(text('passage/1 file'), length, ...blocks));
    },
  };
}

export type Hasher = Awaited<ReturnType<typeof createHasher>>;
