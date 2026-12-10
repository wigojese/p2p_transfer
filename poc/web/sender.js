import { CHUNK, MiB, params, makeChunk, signaling, post, log } from './common.js';

const HIGH = 8 * MiB;
const LOW = 1 * MiB;
const source = params.get('source') || 'gen'; // gen | file | tauri

let pc, dc, session = 0, pending = [];
let file; // for source=file: a real disk-backed File

async function prepareFile(size) {
  const dir = await navigator.storage.getDirectory();
  const handle = await dir.getFileHandle('source.bin', { create: true });
  if ((await handle.getFile()).size !== size) {
    const w = await handle.createWritable();
    for (let o = 0; o < size; o += MiB) {
      const block = new Uint8Array(MiB);
      for (let i = 0; i < MiB; i += CHUNK) block.set(makeChunk(o + i), i);
      await w.write(block);
    }
    await w.close();
  }
  file = await handle.getFile();
}

let tauriBlock = { start: -1, data: null };
async function readChunk(offset) {
  if (source === 'gen') return makeChunk(offset);
  if (source === 'file') return new Uint8Array(await file.slice(offset, offset + CHUNK).arrayBuffer());
  const start = offset - (offset % MiB); // Rust to page, 1 MiB at a time
  if (tauriBlock.start !== start) {
    const buf = await window.__TAURI__.core.invoke('read_block', { offset: start, len: MiB });
    tauriBlock = { start, data: new Uint8Array(buf) };
  }
  return tauriBlock.data.subarray(offset - start, offset - start + CHUNK);
}

async function pump(channel, { offset, size, window: win }, state) {
  channel.bufferedAmountLowThreshold = LOW;
  let maxBuffered = 0;
  const until = (check) => new Promise((resolve) => {
    state.wake = () => { if (check() || channel.readyState !== 'open') resolve(); };
    state.wake();
  });
  while (offset < size && channel.readyState === 'open') {
    if (channel.bufferedAmount > HIGH) await until(() => channel.bufferedAmount <= LOW);
    if (win && offset - state.acked >= win) await until(() => offset - state.acked < win);
    if (channel.readyState !== 'open') return;
    const chunk = await readChunk(offset);
    if (channel.readyState !== 'open') return;
    channel.send(chunk);
    offset += chunk.byteLength;
    maxBuffered = Math.max(maxBuffered, channel.bufferedAmount);
  }
  if (channel.readyState === 'open') {
    channel.send(JSON.stringify({ type: 'end', maxBuffered }));
  }
}

async function connect() {
  pc?.close();
  pending = [];
  const mine = new RTCPeerConnection();
  pc = mine;
  const channel = (dc = mine.createDataChannel('data'));
  const state = { acked: 0, wake: () => {} };
  channel.onbufferedamountlow = () => state.wake();
  channel.onclose = () => state.wake();
  channel.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.type === 'start') {
      state.acked = m.offset;
      pump(channel, m, state).catch((err) => post('/result', { error: 'sender: ' + err }));
    } else if (m.type === 'ack') {
      state.acked = m.written;
      state.wake();
    }
  };
  mine.onicecandidate = (e) => e.candidate && send({ type: 'candidate', session, candidate: e.candidate.toJSON() });
  await mine.setLocalDescription(await mine.createOffer());
  send({ type: 'offer', session, sdp: mine.localDescription.sdp });
}

let send;
async function onSignal(m) {
  if (m.type === 'hello') {
    session = m.session;
    if (source === 'file') await prepareFile(m.size);
    await connect();
  } else if (m.session !== session) {
    return;
  } else if (m.type === 'answer') {
    await pc.setRemoteDescription({ type: 'answer', sdp: m.sdp });
    for (const c of pending.splice(0)) await pc.addIceCandidate(c);
  } else if (m.type === 'candidate') {
    if (pc.remoteDescription) await pc.addIceCandidate(m.candidate);
    else pending.push(m.candidate);
  }
}

let queue = Promise.resolve();
send = signaling('sender', (m) => (queue = queue.then(() => onSignal(m)).catch((e) => log('sender error', e))));
send({ type: 'ready' });
log('sender ready, source', source);
