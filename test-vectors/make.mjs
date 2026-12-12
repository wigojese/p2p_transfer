// Writes signaling-v1.json with Node's own crypto, independently of both implementations.
// Run: node test-vectors/make.mjs
import { Buffer } from 'node:buffer';
import { createCipheriv, createHash, createHmac, hkdfSync } from 'node:crypto';
import { writeFileSync } from 'node:fs';

const bytes = (length, start) => Buffer.from({ length }, (_, i) => (start + i) % 256);
const b64 = (value) => Buffer.from(value).toString('base64url');
const sha256 = (...parts) => createHash('sha256').update(Buffer.concat(parts)).digest();

const owner = bytes(32, 1);
const roomId = sha256(owner).subarray(0, 16);
const secret = bytes(16, 40);
const key = (direction) =>
  Buffer.from(hkdfSync('sha256', secret, roomId, `passage/1 ${direction}`, 32));

const seal = (direction, nonce, text) => {
  const cipher = createCipheriv('aes-256-gcm', key(direction), nonce);
  cipher.setAAD(Buffer.concat([Buffer.from([1]), roomId, Buffer.from(direction)]));
  const body = Buffer.concat([cipher.update(text, 'utf8'), cipher.final(), cipher.getAuthTag()]);
  return b64(Buffer.concat([Buffer.from([1]), nonce, body]));
};

const hex = (value) =>
  [...value].map((b) => b.toString(16).padStart(2, '0').toUpperCase()).join(':');
const senderPrint = sha256(Buffer.from('sender certificate'));
const recipientPrint = sha256(Buffer.from('recipient certificate'));
const s = bytes(32, 100);
const r = bytes(32, 200);
const digest = sha256(Buffer.from('passage/1 code'), senderPrint, recipientPrint, s, r);
const code = String(digest.readUInt32BE(0) % 1_000_000).padStart(6, '0');

// Returning recipient: HMAC-SHA256 over a label per direction, both fingerprints, n and r.
const counting = (length, start) =>
  Buffer.from(Uint8Array.from({ length }, (_, i) => (start + i) % 256));
const recipientKey = counting(32, 150);
const challenge = counting(32, 60);
const proofRandom = counting(32, 90);
const mac = (role) =>
  createHmac('sha256', recipientKey)
    .update(
      Buffer.concat([
        Buffer.from(`passage/1 proof ${role}`),
        senderPrint,
        recipientPrint,
        challenge,
        proofRandom,
      ]),
    )
    .digest();

const vectors = {
  owner: b64(owner),
  room: b64(roomId),
  secret: b64(secret),
  link: `https://example.invalid/r#1.${b64(roomId)}.${b64(secret)}`,
  sealed: ['s2r', 'r2s'].map((direction, i) => {
    const text = JSON.stringify({ t: 'hello', v: [1], note: 'ünïcode ✓' });
    const nonce = bytes(12, 7 + i);
    return { direction, nonce: b64(nonce), text, data: seal(direction, nonce, text) };
  }),
  sdpFingerprint: `v=0\r\na=fingerprint:sha-256 ${hex(senderPrint)}\r\n`,
  senderFingerprint: b64(senderPrint),
  recipientFingerprint: b64(recipientPrint),
  senderRandom: b64(s),
  recipientRandom: b64(r),
  commitment: b64(sha256(s)),
  recipientKey: b64(recipientKey),
  challenge: b64(challenge),
  proofRandom: b64(proofRandom),
  recipientProof: b64(mac('recipient')),
  senderProof: b64(mac('sender')),
  code,
};

writeFileSync(
  new URL('signaling-v1.json', import.meta.url),
  JSON.stringify(vectors, null, 2) + '\n',
);
console.log('code', code);
