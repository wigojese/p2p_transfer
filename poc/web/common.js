// Shared by the experiment pages. Throwaway code, not product code.
export const CHUNK = 64 * 1024;
export const MiB = 1024 * 1024;

// Inside the Tauri window there is no query string, so use these defaults.
const inTauri = Boolean(window.__TAURI__);
export const params = new URLSearchParams(inTauri ? 'source=tauri&api=http://127.0.0.1:8787' : location.search);
export const api = params.get('api') || '';
export const room = params.get('room') || 'r';

// Deterministic test data. The native sender builds exactly the same bytes.
const base = new Uint32Array(CHUNK / 4);
for (let i = 0, x = 0x12345678; i < base.length; i++) {
  x ^= x << 13; x >>>= 0;
  x ^= x >>> 17;
  x ^= x << 5; x >>>= 0;
  base[i] = x;
}
const baseBytes = new Uint8Array(base.buffer);

export function makeChunk(offset, len = CHUNK) {
  const c = baseBytes.slice(0, len);
  new DataView(c.buffer).setBigUint64(0, BigInt(offset), true);
  return c;
}

export function post(path, body) {
  return fetch(api + path, { method: 'POST', body: JSON.stringify(body) });
}

export function signaling(role, onMessage) {
  const peer = role === 'sender' ? 'receiver' : 'sender';
  const events = new EventSource(`${api}/events?room=${room}&role=${role}`);
  events.onmessage = (e) => onMessage(JSON.parse(e.data));
  let chain = Promise.resolve(); // keeps offer, answer and candidates in order
  return (msg) => (chain = chain.then(() => post(`/send?room=${room}&to=${peer}`, msg)));
}

export const log = (...a) => {
  console.log(...a);
  document.getElementById('log')?.append(a.join(' ') + '\n');
};
