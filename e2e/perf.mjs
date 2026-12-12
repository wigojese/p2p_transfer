// Stage 14: speed and memory of the native sender and receiver on this computer.
//   npm run test:perf   (builds the optimised programs first; a debug build is far slower)
// One computer, over the loopback address, so the numbers show what the programs cost, not
// what a network allows. Sizes stay small on purpose (at most 256 MiB).
// Memory is the working set read from Windows every 100 ms: the peak is the largest sample.
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdir, readFile, rm, writeFile, readdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const exe = (name) =>
  `${root}target/${process.env.PASSAGE_PROFILE ?? 'release'}/examples/${name}.exe`;
const work = path.join(process.env.PASSAGE_WORK ?? os.tmpdir(), `passage-perf-${Date.now()}`);
await mkdir(work, { recursive: true });
const MiB = 1024 * 1024;

function memory(pid) {
  try {
    const out = execFileSync('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], {
      encoding: 'utf8',
    });
    const kb = out.split('","')[4]?.replace(/[^\d]/g, '');
    return kb ? Number(kb) / 1024 : 0;
  } catch {
    return 0;
  }
}

function program(file, args, env) {
  const child = spawn(file, args, {
    env: { ...process.env, ...env, PASSAGE_NO_STUN: '1', PASSAGE_LAN: '1' },
    stdio: ['pipe', 'pipe', 'ignore'],
  });
  const events = [];
  let waiting = null;
  let buffer = '';
  child.stdout.on('data', (data) => {
    buffer += data;
    for (let at; (at = buffer.indexOf('\n')) >= 0;) {
      try {
        events.push(JSON.parse(buffer.slice(0, at)));
      } catch {
        /* not an event */
      }
      buffer = buffer.slice(at + 1);
      waiting?.();
    }
  });
  const exited = new Promise((done) => child.once('exit', done));
  let peak = 0;
  const timer = setInterval(() => (peak = Math.max(peak, memory(child.pid))), 100);
  exited.then(() => clearInterval(timer));
  return {
    child,
    exited,
    peak: () => peak,
    say: (line) => child.stdin.write(`${line}\n`),
    async next(type, within = 120_000) {
      const deadline = Date.now() + within;
      for (;;) {
        const at = events.findIndex((event) => event.type === type);
        if (at >= 0) return events.splice(at, 1)[0];
        assert.ok(Date.now() < deadline, `never reported "${type}"`);
        await new Promise((done) => {
          waiting = done;
          setTimeout(done, 100);
        });
      }
    },
  };
}

const sha = async (file) =>
  createHash('sha256')
    .update(await readFile(file))
    .digest('hex');

async function run(label, make) {
  const from = path.join(work, label, 'from');
  const to = path.join(work, label, 'to');
  await mkdir(from, { recursive: true });
  await mkdir(to, { recursive: true });
  const { bytes, count } = await make(from);
  const sender = program(exe('send'), [
    'ws://unused/signal',
    'http://unused',
    '--no-ask',
    '--lan',
    from,
  ]);
  const { signal, link } = await sender.next('link');
  const receiver = program(exe('receive'), [signal, link, to]);
  await receiver.next('offer');
  const start = Date.now();
  receiver.say('accept');
  await receiver.next('done', 300_000);
  const seconds = (Date.now() - start) / 1000;
  await Promise.all([receiver.exited, sender.next('saved').catch(() => {})]);
  sender.say('end');
  await Promise.race([sender.exited, new Promise((done) => setTimeout(done, 5000))]);
  sender.child.kill();
  // Every byte arrived.
  const read = async (folder, prefix = '') => {
    const found = {};
    for (const entry of await readdir(folder, { withFileTypes: true })) {
      const full = path.join(folder, entry.name);
      if (entry.isDirectory()) Object.assign(found, await read(full, `${prefix}${entry.name}/`));
      else found[prefix + entry.name] = await sha(full);
    }
    return found;
  };
  const [sent, got] = [await read(from), await read(to)];
  const inner = Object.keys(got);
  assert.equal(inner.length, count, `${inner.length} files arrived of ${count}`);
  for (const [name, hash] of Object.entries(got)) {
    const match = Object.entries(sent).find(
      ([n]) => n === name.split('/').slice(1).join('/') || n === name,
    );
    assert.equal(hash, match?.[1], `${name} differs`);
  }
  const row = {
    label,
    files: count,
    MiB: Math.round(bytes / MiB),
    seconds: Number(seconds.toFixed(1)),
    'MiB/s': Number((bytes / MiB / seconds).toFixed(1)),
    'sender peak MiB': Math.round(sender.peak()),
    'receiver peak MiB': Math.round(receiver.peak()),
  };
  console.log(JSON.stringify(row));
  return row;
}

const rows = [];
try {
  const big = (size) => async (dir) => {
    await writeFile(path.join(dir, 'big.bin'), randomBytes(size));
    return { bytes: size, count: 1 };
  };
  rows.push(await run('one-64MiB', big(64 * MiB)));
  rows.push(await run('one-256MiB', big(256 * MiB)));
  rows.push(
    await run('files-1500x4KiB', async (dir) => {
      for (let i = 0; i < 1500; i++) {
        await writeFile(path.join(dir, `f${String(i).padStart(4, '0')}.bin`), randomBytes(4096));
      }
      return { bytes: 1500 * 4096, count: 1500 };
    }),
  );
  // Memory must not follow the size of the file: four times the data, about the same peak.
  const [a, b] = rows;
  const grew = b['receiver peak MiB'] - a['receiver peak MiB'];
  console.log(`receiver peak grew ${grew} MiB for 192 MiB more data`);
  assert.ok(grew < 48, 'memory follows the size of the file');
  console.log('\nall transfers arrived byte for byte');
} finally {
  await rm(work, { recursive: true, force: true });
}
process.exit(0);
