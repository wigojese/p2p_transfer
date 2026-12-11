// @vitest-environment node
import { describe, expect, it } from 'vitest';
import vectors from '../../../test-vectors/transfer-v1.json' with { type: 'json' };
import {
  asControl,
  BLOCK,
  canRunCode,
  createHasher,
  DATA,
  decodeFrame,
  encodeFrame,
  FRAME,
  manifestPages,
  planPaths,
  type Entry,
} from './index.ts';

const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString('hex');

describe('fingerprints', () => {
  it.each(vectors.files)('of $size bytes', async ({ size, seed, blocks, fingerprint }) => {
    const hasher = await createHasher();
    const data = Uint8Array.from({ length: size }, (_, i) => (i * 31 + seed) & 255);
    const hashes = [];
    for (let at = 0; at < size; at += BLOCK) {
      hashes.push(hasher.block(data.subarray(at, at + BLOCK)));
    }
    expect(hashes.map(hex)).toEqual(blocks);
    expect(hex(hasher.file(size, hashes))).toBe(fingerprint);
  });
});

describe('received names', () => {
  it.each(vectors.paths)('are made safe: $name', ({ input, planned }) => {
    expect(planPaths(input)).toEqual(planned);
  });

  it('never leave a path part that could escape or collide', () => {
    const nasty = ['..', '.', '', ' ', 'a.', 'A', 'a', 'x/../..', 'con.', '\u0000'];
    const planned = planPaths(nasty.map((name) => ['top', name]))!;
    const names = planned.map((path) => path[1]!);
    for (const name of names) {
      expect(name).not.toMatch(/^\.*$|[\\/]|[. ]$/);
    }
    expect(new Set(names.map((name) => name.toUpperCase())).size).toBe(names.length);
  });

  it('are refused when too deep or empty', () => {
    expect(planPaths([[]])).toBeNull();
    expect(planPaths([Array(33).fill('a')])).toBeNull();
  });

  it('flags files that can run code', () => {
    expect(canRunCode('setup.EXE')).toBe(true);
    expect(canRunCode('photo.jpg')).toBe(false);
  });
});

describe('messages', () => {
  it('carry a frame there and back, and refuse a bad one', () => {
    const frame = { type: DATA, epoch: 3, file: 9, offset: 2 ** 40, payload: new Uint8Array([1]) };
    expect(decodeFrame(encodeFrame(frame))).toEqual(frame);
    expect(decodeFrame(new ArrayBuffer(15))).toBeNull();
    expect(decodeFrame(new ArrayBuffer(FRAME + 1))).toBeNull();
    expect(decodeFrame(new ArrayBuffer(16))).toBeNull();
    expect(decodeFrame('text')).toBeNull();
  });

  it('splits a long list into pages the other side accepts', () => {
    const files: Entry[] = Array.from({ length: 5000 }, (_, i) => [
      ['ფოლდერი', `${'ა'.repeat(40)}-${i}`],
      i,
      0,
    ]);
    const pages = manifestPages('a'.repeat(22), 'Nino', files);
    expect(pages.length).toBeGreaterThan(1);
    const received = pages.flatMap((page) => {
      const text = JSON.stringify(page);
      expect(new TextEncoder().encode(text).length).toBeLessThanOrEqual(FRAME);
      const message = asControl(text);
      return message?.t === 'manifest' ? message.files : [];
    });
    expect(received).toEqual(files);
  });

  it('refuses an oversized or impossible message', () => {
    expect(asControl(JSON.stringify({ t: 'accept', extra: 'x'.repeat(2000) }))).toBeNull();
    expect(asControl(JSON.stringify({ t: 'ack', at: -1, epoch: 0 }))).toBeNull();
    const manifest = { t: 'manifest', id: 'a'.repeat(22), name: '', count: 200_000, files: [] };
    expect(asControl(JSON.stringify(manifest))).toBeNull();
  });
});
