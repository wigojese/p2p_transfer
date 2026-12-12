// @vitest-environment node
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { fromBase64, toBase64 } from './bytes.ts';
import {
  commitment,
  createInvitation,
  fingerprintOf,
  formatLink,
  parseLink,
  proof,
  proofMatches,
  recipientKey,
  roomFor,
  sealer,
  shortCode,
} from './crypto.ts';
import { asControl, asSetup } from './messages.ts';

const v = JSON.parse(
  readFileSync(new URL('../../../test-vectors/signaling-v1.json', import.meta.url), 'utf8'),
);
const invitation = { room: v.room, secret: v.secret };

describe('returning recipient proof', () => {
  const args = async (role: 'recipient' | 'sender') =>
    [
      await recipientKey(fromBase64(v.recipientKey)),
      role,
      fromBase64(v.senderFingerprint),
      fromBase64(v.recipientFingerprint),
      fromBase64(v.challenge),
      fromBase64(v.proofRandom),
    ] as const;

  it('matches the shared vectors, one proof for each direction', async () => {
    expect(await proof(...(await args('recipient')))).toBe(v.recipientProof);
    expect(await proof(...(await args('sender')))).toBe(v.senderProof);
    expect(v.recipientProof).not.toBe(v.senderProof);
  });

  it('verifies a proof, and only for the right role', async () => {
    const [key, , sender, recipient, n, r] = await args('recipient');
    expect(await proofMatches(key, 'recipient', sender, recipient, n, r, v.recipientProof)).toBe(
      true,
    );
    expect(await proofMatches(key, 'sender', sender, recipient, n, r, v.senderProof)).toBe(true);
    expect(await proofMatches(key, 'sender', sender, recipient, n, r, v.recipientProof)).toBe(
      false,
    );
    expect(await proofMatches(key, 'recipient', sender, recipient, n, r, 'not a proof!')).toBe(
      false,
    );
  });

  it('changes with any input', async () => {
    const [key, role, sender, recipient, n, r] = await args('recipient');
    const flipped = (bytes: Uint8Array) => Uint8Array.from(bytes, (b, i) => (i ? b : b ^ 1));
    const same = await proof(key, role, sender, recipient, n, r);
    expect(await proof(key, role, flipped(sender), recipient, n, r)).not.toBe(same);
    expect(await proof(key, role, sender, flipped(recipient), n, r)).not.toBe(same);
    expect(await proof(key, role, sender, recipient, flipped(n), r)).not.toBe(same);
    expect(await proof(key, role, sender, recipient, n, flipped(r))).not.toBe(same);
  });

  it('reads the new messages and refuses malformed ones', () => {
    const b32 = 'A'.repeat(43);
    const id = 'A'.repeat(22);
    for (const good of [
      { t: 'key', k: b32 },
      { t: 'challenge', n: b32 },
      { t: 'proof', r: b32, mac: b32 },
      { t: 'verified', mac: b32 },
      { t: 'kept' },
      { t: 'later' },
      { t: 'rejoin', id, file: 3, offset: 1 << 20, epoch: 2 },
    ]) {
      expect(asControl(JSON.stringify(good))).toEqual(good);
    }
    for (const bad of [
      { t: 'key', k: 'short' },
      { t: 'proof', r: b32 },
      { t: 'rejoin', id: 'short', file: 0, offset: 0, epoch: 0 },
      { t: 'rejoin', id, file: -1, offset: 0, epoch: 0 },
      { t: 'rejoin', id, file: 0, offset: 1.5, epoch: 0 },
    ]) {
      expect(asControl(JSON.stringify(bad))).toBeNull();
    }
  });
});

describe('shared test vectors', () => {
  it('derives the room from the owner token and reads the link', async () => {
    expect(await roomFor(v.owner)).toBe(v.room);
    expect(parseLink(v.link)).toEqual(invitation);
  });

  it('seals exactly like the other implementations, in both directions', async () => {
    const sides = {
      s2r: [await sealer(invitation, 's2r'), await sealer(invitation, 'r2s')],
      r2s: [await sealer(invitation, 'r2s'), await sealer(invitation, 's2r')],
    };
    for (const { direction, nonce, text, data } of v.sealed) {
      const [from, to] = sides[direction as 's2r' | 'r2s'];
      expect(await from!.seal(JSON.parse(text), fromBase64(nonce))).toBe(data);
      expect(await to!.open(data)).toEqual(JSON.parse(text));
      // The same bytes sent back to their author are refused.
      expect(await from!.open(data)).toBeNull();
    }
  });

  it('computes the same commitment and code', async () => {
    expect(await commitment(fromBase64(v.senderRandom))).toBe(v.commitment);
    expect(toBase64(fingerprintOf(v.sdpFingerprint))).toBe(v.senderFingerprint);
    expect(toBase64(fingerprintOf(v.sdpFingerprint.toLowerCase()))).toBe(v.senderFingerprint);
    const code = await shortCode(
      fromBase64(v.senderFingerprint),
      fromBase64(v.recipientFingerprint),
      fromBase64(v.senderRandom),
      fromBase64(v.recipientRandom),
    );
    expect(code).toBe(v.code);
  });
});

describe('refusing bad input', () => {
  it('opens nothing that was altered, or sealed for another invitation', async () => {
    const reader = await sealer(invitation, 'r2s');
    const good: string = v.sealed[0].data;
    const bytes = fromBase64(good);
    for (const at of [0, 5, bytes.length - 1]) {
      const bad = bytes.slice();
      bad[at]! ^= 1;
      expect(await reader.open(toBase64(bad))).toBeNull();
    }
    const other = await createInvitation();
    expect(await (await sealer(other, 'r2s')).open(good)).toBeNull();
    expect(await reader.open('***')).toBeNull();
  });

  it('accepts only complete links', async () => {
    const made = await createInvitation();
    expect(parseLink(formatLink('https://example.invalid', made))).toEqual({
      room: made.room,
      secret: made.secret,
    });
    for (const bad of [
      'https://example.invalid/r',
      `https://example.invalid/r#1.${made.room}`,
      `https://example.invalid/r#2.${made.room}.${made.secret}`,
      `https://example.invalid/x#1.${made.room}.${made.secret}`,
      'not a link',
    ]) {
      expect(parseLink(bad)).toBeNull();
    }
  });

  it('refuses two different fingerprints', () => {
    expect(() => fingerprintOf('v=0\r\n')).toThrow();
    const other = v.sdpFingerprint.replace(/[0-9A-F](?=\r\n$)/, (c: string) =>
      c === '0' ? '1' : '0',
    );
    expect(() => fingerprintOf(v.sdpFingerprint + other)).toThrow();
  });

  it('checks the shape and size of every message', () => {
    const rn = 'a'.repeat(22);
    expect(asSetup({ t: 'hello', v: [1], rn })).toBeTruthy();
    expect(asSetup({ t: 'offer', v: 1, rn, sn: rn, sdp: 'x'.repeat(9000) })).toBeNull();
    expect(asSetup({ t: 'hello', v: [1], rn: 'short' })).toBeNull();
    expect(asSetup({ t: 'toString' })).toBeNull();
    expect(asControl('{"t":"ping"}')).toBeTruthy();
    expect(asControl('{"t":"bye","reason":"nope"}')).toBeNull();
    expect(asControl('not json')).toBeNull();
    expect(asControl(new ArrayBuffer(4))).toBeNull();
  });
});
