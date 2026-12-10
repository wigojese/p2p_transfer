import { CHUNK, MiB, params, room, makeChunk, signaling, post, log } from './common.js';

const size = Number(params.get('size') || 64) * MiB;
const win = Number(params.get('window') ?? 32) * MiB; // 0 turns the receiver window off
const delay = Number(params.get('delay') || 0); // extra ms per 1 MiB written, to imitate a slow disk
const folderMode = params.get('mode') === 'folder';
const STALL_MS = 5000;
const sink = params.get('sink') === 'none'; // diagnostic: receive without writing
let writeMs = 0;

let handle, writable, send, pc, dc;
let session = 0, received = 0, written = 0, acked = 0, block = [], blockBytes = 0;
let writes = Promise.resolve();
let connected = false, finished = false, lastData = 0, maxQueued = 0, startedAt = 0, droppedAt = 0;
const drops = [];
let info = {};

function flush() {
  if (!blockBytes) return writes;
  const parts = block, bytes = blockBytes;
  block = []; blockBytes = 0;
  writes = writes.then(async () => {
    const t = performance.now();
    if (!sink) await writable.write(new Blob(parts));
    writeMs += performance.now() - t;
    if (delay) await new Promise((r) => setTimeout(r, delay * (bytes / MiB)));
    written += bytes;
    if (written - acked >= 4 * MiB && dc?.readyState === 'open') {
      acked = written;
      dc.send(JSON.stringify({ type: 'ack', written }));
    }
  });
  return writes;
}

function hello() {
  if (finished) return;
  session++;
  send({ type: 'hello', session, size });
}

async function drop(reason) {
  if (!connected || finished) return;
  connected = false;
  droppedAt = performance.now();
  drops.push({ reason, atBytes: received, silentMs: Math.round(droppedAt - lastData) });
  log('connection lost:', reason, 'at', received);
  pc.close();
  await flush(); // the writable stays open
  hello();
}

async function candidatePair() {
  const stats = await pc.getStats();
  let pair;
  stats.forEach((s) => { if (s.type === 'transport') pair = stats.get(s.selectedCandidatePairId); });
  if (!pair) return null;
  const l = stats.get(pair.localCandidateId), r = stats.get(pair.remoteCandidateId);
  return { local: l.candidateType, remote: r.candidateType, protocol: l.protocol };
}

function accept(channel, mine) {
  dc = channel;
  channel.binaryType = 'arraybuffer';
  channel.onopen = async () => {
    connected = true;
    lastData = performance.now();
    startedAt ||= lastData;
    if (droppedAt) { drops.at(-1).reconnectMs = Math.round(lastData - droppedAt); droppedAt = 0; }
    await flush();
    acked = written;
    info.maxMessageSize = mine.sctp?.maxMessageSize;
    info.pair = await candidatePair();
    channel.send(JSON.stringify({ type: 'start', offset: received, size, window: win }));
  };
  channel.onclose = () => { if (channel === dc) drop('channel closed'); };
  channel.onmessage = (e) => {
    if (channel !== dc || finished) return;
    lastData = performance.now();
    if (typeof e.data === 'string') {
      const m = JSON.parse(e.data);
      if (m.type === 'end') finish(m).catch(fail);
      return;
    }
    const at = Number(new DataView(e.data).getBigUint64(0, true));
    if (at !== received) return fail(new Error(`expected offset ${received}, got ${at}`));
    block.push(e.data);
    blockBytes += e.data.byteLength;
    received += e.data.byteLength;
    maxQueued = Math.max(maxQueued, received - written);
    if (blockBytes >= MiB) flush().catch(fail);
  };
}

async function onSignal(m) {
  if (m.type === 'ready') { if (!connected) hello(); return; }
  if (m.session !== session) return;
  if (m.type === 'offer') {
    const mine = (pc = new RTCPeerConnection());
    mine.ondatachannel = (e) => accept(e.channel, mine);
    mine.onicecandidate = (e) => e.candidate && send({ type: 'candidate', session, candidate: e.candidate.toJSON() });
    mine.onconnectionstatechange = () => {
      if (mine === pc && mine.connectionState === 'failed') drop('connection failed');
    };
    await mine.setRemoteDescription({ type: 'offer', sdp: m.sdp });
    await mine.setLocalDescription(await mine.createAnswer());
    send({ type: 'answer', session, sdp: mine.localDescription.sdp });
  } else if (m.type === 'candidate') {
    await pc.addIceCandidate(m.candidate);
  }
}

async function finish(endMessage) {
  const transferred = performance.now();
  finished = true;
  await flush();
  const closeStart = performance.now();
  await writable.close();
  const closeMs = Math.round(performance.now() - closeStart);
  const writtenAt = performance.now();
  pc.close();

  // Verify by reading the saved file back, not the bytes that arrived.
  const file = await handle.getFile();
  const hasher = await window.hashwasm.createBLAKE3();
  let pos = 0, bad = 0, carry = new Uint8Array(0);
  const check = (c) => {
    const want = makeChunk(pos, c.length);
    const a = new Uint32Array(c.buffer, c.byteOffset, c.length >> 2), b = new Uint32Array(want.buffer);
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) { bad++; break; }
    pos += c.length;
  };
  const verifyStart = performance.now();
  for await (const piece of file.stream()) {
    hasher.update(piece);
    let data = new Uint8Array(carry.length + piece.length);
    data.set(carry); data.set(piece, carry.length);
    let i = 0;
    for (; i + CHUNK <= data.length; i += CHUNK) check(data.subarray(i, i + CHUNK));
    carry = data.slice(i);
  }
  if (carry.length) check(carry);
  const verifyMs = Math.round(performance.now() - verifyStart);

  const hash = hasher.digest('hex');
  const result = {
    size, savedSize: file.size, badChunks: bad,
    ok: file.size === size && bad === 0,
    blake3: hash,
    transferMs: Math.round(transferred - startedAt),
    MBps: +(size / 1e6 / ((writtenAt - startedAt) / 1000)).toFixed(1),
    closeMs, verifyMs, writeMs: Math.round(writeMs), sink, maxQueued, senderMaxBuffered: endMessage.maxBuffered,
    drops, ...info,
    ...(endMessage.senderBlake3 && { blake3Match: endMessage.senderBlake3 === hash }), userAgent: navigator.userAgent,
    target: folderMode ? 'chosen folder' : 'browser private storage (OPFS)',
  };
  log(JSON.stringify(result, null, 2));
  await post(`/result?room=${room}`, result);
}

function fail(err) {
  finished = true;
  log('error:', err);
  post(`/result?room=${room}`, { error: String(err), received, drops });
}

async function start(dir) {
  handle = await dir.getFileHandle(`passage-test-${size / MiB}MiB.bin`, { create: true });
  writable = await handle.createWritable();
  let queue = Promise.resolve();
  send = signaling('receiver', (m) => (queue = queue.then(() => onSignal(m)).catch(fail)));
  hello();
  setInterval(() => {
    if (finished) return;
    if (connected && performance.now() - lastData > STALL_MS && received < size) drop('no data for 5 s');
    post(`/progress?room=${room}`, { received, written, state: pc?.connectionState, opened: Boolean(startedAt) });
    const el = document.getElementById('progress');
    if (el) el.textContent = `${(received / MiB).toFixed(0)} of ${size / MiB} MiB received`;
  }, 500);
}

if (folderMode) {
  const button = document.getElementById('choose');
  button.hidden = false;
  button.onclick = async () => {
    const dir = await window.showDirectoryPicker({ mode: 'readwrite' });
    button.hidden = true;
    start(dir).catch(fail);
  };
} else {
  navigator.storage.getDirectory().then(start).catch(fail);
}
