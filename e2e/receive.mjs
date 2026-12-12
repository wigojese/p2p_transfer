// The Windows app's receiving engine (webrtc-rs) against the Windows app's sending engine,
// through the real signaling server, with real files on disk. Run: npm run test:receive
// One computer only: this proves the two native sides agree, not that two networks can
// reach each other. Both sides ask the public address helper (STUN), as the product does.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { maker, MiB } from './files.mjs';

const PORT = 4177;
const BASE = `http://localhost:${PORT}`;
const root = fileURLToPath(new URL('..', import.meta.url));
const ext = process.platform === 'win32' ? '.exe' : '';
const exe = (name) => `${root}target/${process.env.E2E_PROFILE || 'debug'}/examples/${name}${ext}`;

let output = '';
const server = spawn(
  process.execPath,
  [`${root}node_modules/vite/bin/vite.js`, 'preview', '--port', String(PORT), '--strictPort'],
  { cwd: `${root}apps/web` },
);
server.stdout.on('data', (data) => (output += data));
server.stderr.on('data', (data) => (output += data));

const work = await mkdtemp(path.join(process.env.E2E_WORK || tmpdir(), 'passage-receive-'));
const make = maker(work);
const running = new Set();
const problems = [];
const results = [];
const secrets = [];

/** One of the two example programs, with the events it prints and the lines it is given. */
function program(command, args, env = {}) {
  const child = spawn(command, args, { env: { ...process.env, ...env } });
  running.add(child);
  const events = [];
  const seen = [];
  let wake = () => {};
  createInterface({ input: child.stdout }).on('line', (line) => {
    const event = JSON.parse(line);
    seen.push(event.type);
    events.push(event);
    wake();
  });
  child.stderr.on('data', (data) => {
    if (process.env.DBG) console.log('ERR', String(data).trim());
    problems.push(String(data));
  });
  const exited = new Promise((done) => child.on('exit', done));
  const leaves = (within = 30_000) =>
    Promise.race([
      exited,
      new Promise((_, fail) =>
        setTimeout(() => fail(new Error('the program did not exit')), within),
      ),
    ]);
  const next = async (type, within = 30_000) => {
    const deadline = Date.now() + within;
    for (;;) {
      while (!events.length) {
        assert.ok(Date.now() < deadline, `never reported "${type}" (saw ${seen.join()})`);
        await new Promise((done) => {
          wake = done;
          setTimeout(done, 200);
        });
      }
      const event = events.shift();
      if (
        event.type !== type &&
        ['route', 'progress', 'accepted', 'allSent', 'finishing', 'paused', 'keep'].includes(
          event.type,
        )
      ) {
        continue;
      }
      assert.equal(event.type, type, `wanted ${type}, got ${event.type}`);
      return event;
    }
  };
  const say = (line) => child.stdin.write(`${line}\n`);
  return { child, next, say, exited, leaves, seen, events };
}

async function pair({
  sending,
  fault = '',
  ask = true,
  noStun = true,
  requireCode = false,
  lan = false,
  nearby = false,
}) {
  const to = path.join(work, `to-${results.length}-${Date.now()}`);
  await mkdir(to, { recursive: true });
  const from = program(
    exe('send'),
    [
      `ws://localhost:${PORT}/signal`,
      BASE,
      ...(ask ? [] : ['--no-ask']),
      ...(lan ? ['--lan'] : []),
      ...sending,
    ],
    { PASSAGE_FAULT: fault },
  );
  const { link, signal } = await from.next('link');
  const [, room, secret] = new URL(link).hash.slice(1).split('.');
  secrets.push(room, secret);
  const here = program(
    exe('receive'),
    [lan ? signal : `ws://localhost:${PORT}/signal`, nearby ? 'nearby' : link, to],
    {
      PASSAGE_LAN: lan ? '1' : '',
      PASSAGE_NO_STUN: noStun || lan ? '1' : '',
      PASSAGE_REQUIRE_CODE: requireCode ? '1' : '',
    },
  );
  return { from, here, to };
}

const sha = async (file) =>
  createHash('sha256')
    .update(await readFile(file))
    .digest('hex');
async function tree(folder, prefix = '') {
  const found = {};
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    if (entry.isDirectory())
      Object.assign(found, await tree(path.join(folder, entry.name), `${prefix}${entry.name}/`));
    else found[prefix + entry.name] = await sha(path.join(folder, entry.name));
  }
  return found;
}

async function lanTests() {
  await test('on one network with no server, the two sides meet through the hub and agree on the code', async () => {
    const files = await picked({ 'set10/a.txt': 'near', 'set10/b.bin': 2 * MiB + 3 });
    const { from, here, to } = await pair({
      sending: [path.dirname(files['set10/a.txt'])],
      lan: true,
      requireCode: true,
    });
    const sender = await from.next('connected');
    const code = await here.next('code');
    assert.equal(sender.code, code.code);
    from.say('approve');
    await here.next('approved');
    await here.next('offer');
    here.say('accept');
    await here.next('done', 60_000);
    assert.deepEqual(await tree(to), {
      'set10/a.txt': await sha(files['set10/a.txt']),
      'set10/b.bin': await sha(files['set10/b.bin']),
    });
  });
}

async function nearbyTests() {
  await test('a receiver that looks nearby finds the announced invitation and receives from it', async () => {
    const files = await picked({ 'set11/a.txt': 'found you' });
    const { from, here, to } = await pair({
      sending: [files['set11/a.txt']],
      lan: true,
      requireCode: true,
      nearby: true,
    });
    const seen = await here.next('nearby', 30_000);
    assert.equal(seen.found, true);
    assert.equal(seen.name, 'A device on this network', 'nothing about the person is announced');
    const sender = await from.next('connected');
    const code = await here.next('code');
    assert.equal(sender.code, code.code);
    from.say('approve');
    await here.next('approved');
    await here.next('offer');
    here.say('accept');
    await here.next('done', 60_000);
    assert.deepEqual(await tree(to), { 'a.txt': await sha(files['set11/a.txt']) });
  });
}

async function test(name, body) {
  if (process.env.ONLY && !name.includes(process.env.ONLY)) return;
  try {
    await body();
    results.push([name, true]);
    console.log(`ok   ${name}`);
  } catch (error) {
    results.push([name, false]);
    console.log(
      `FAIL ${name}\n     ${String(error?.stack ?? error)
        .split('\n')
        .slice(0, 4)
        .join('\n     ')}`,
    );
  } finally {
    for (const child of running) child.kill();
    running.clear();
  }
}

for (let tries = 0; ; tries++) {
  const up = await fetch(BASE).then(
    (r) => r.ok,
    () => false,
  );
  if (up) break;
  assert.ok(tries < 100, `the server did not start: ${output}`);
  await new Promise((done) => setTimeout(done, 100));
}

const picked = async (names) => {
  const out = {};
  for (const [name, size] of Object.entries(names)) out[name] = await make(name, size);
  return out;
};

await test('two native sides agree on the code, and the files arrive byte for byte', async () => {
  const files = await picked({
    'set1/a.txt': 'hello',
    'set1/sub/b.bin': 3 * MiB + 17,
    'set1/empty': '',
  });
  const { from, here, to } = await pair({ sending: [path.dirname(files['set1/a.txt'])] });
  const sender = await from.next('connected');
  const code = await here.next('code');
  assert.match(code.code, /^\d{6}$/);
  assert.equal(sender.code, code.code, 'both people see the same six digits');
  from.say('approve');
  await here.next('approved');
  const offer = await here.next('offer');
  assert.deepEqual(
    offer.sizes.slice().sort((a, b) => a - b),
    [0, 5, 3 * MiB + 17],
  );
  here.say('accept');
  await here.next('done', 60_000);
  await from.next('saved');
  const got = await tree(to);
  const want = {
    'set1/a.txt': await sha(files['set1/a.txt']),
    'set1/sub/b.bin': await sha(files['set1/sub/b.bin']),
    'set1/empty': await sha(files['set1/empty']),
  };
  assert.deepEqual(got, want);
  assert.deepEqual(
    Object.keys(got).filter((name) => name.includes('passage-part')),
    [],
  );
});

await test('nothing in the folder is replaced, and a taken name gets a number', async () => {
  const files = await picked({ 'set2/a.txt': 'new content' });
  const { from, here, to } = await pair({ sending: [files['set2/a.txt']] });
  await writeFile(path.join(to, 'a.txt'), 'already here');
  await from.next('connected');
  await here.next('code');
  from.say('approve');
  await here.next('approved');
  await here.next('offer');
  here.say('accept');
  await here.next('done');
  assert.equal(await readFile(path.join(to, 'a.txt'), 'utf8'), 'already here');
  assert.equal(await readFile(path.join(to, 'a (2).txt'), 'utf8'), 'new content');
});

await test('stopping on the receiving side removes the half-written file and keeps the finished ones', async () => {
  const files = await picked({ 'set3/a.txt': 'small', 'set3/z-big.bin': 24 * MiB });
  const { from, here, to } = await pair({
    sending: [path.dirname(files['set3/a.txt'])],
    fault: 'rate=4000000',
  });
  await from.next('connected');
  await here.next('code');
  from.say('approve');
  await here.next('approved');
  await here.next('offer');
  here.say('accept');
  // Wait until the big file is under way: the small one is saved and a temporary file exists.
  for (let tries = 0; ; tries++) {
    assert.ok(tries < 200, 'the big file never started');
    const names = await readdir(path.join(to, 'set3')).catch(() => []);
    if (names.includes('a.txt') && names.some((name) => name.endsWith('.passage-part'))) break;
    await new Promise((done) => setTimeout(done, 100));
  }
  here.say('cancel');
  assert.equal((await here.next('ended')).reason, 'cancelled');
  await here.leaves();
  assert.deepEqual(await tree(to), { 'set3/a.txt': await sha(files['set3/a.txt']) });
});

await test('the sender cancelling is reported, and leaves nothing half written', async () => {
  const files = await picked({ 'set4/big.bin': 24 * MiB });
  const { from, here, to } = await pair({
    sending: [files['set4/big.bin']],
    fault: 'rate=4000000',
  });
  await from.next('connected');
  await here.next('code');
  from.say('approve');
  await here.next('approved');
  await here.next('offer');
  here.say('accept');
  await new Promise((done) => setTimeout(done, 3000));
  from.say('cancel');
  const ended = await here.next('ended');
  assert.equal(ended.reason, 'senderleft');
  await here.leaves();
  assert.deepEqual(await readdir(to), []);
});

await test('a connection that drops is made again by itself, and the file arrives intact', async () => {
  const files = await picked({ 'set5/big.bin': 24 * MiB });
  const { from, here, to } = await pair({ sending: [files['set5/big.bin']], fault: 'drop=6' });
  await from.next('connected');
  await here.next('code');
  from.say('approve');
  await here.next('approved');
  await here.next('offer');
  here.say('accept');
  await here.next('reconnecting', 60_000);
  await here.next('restored', 60_000);
  await here.next('done', 90_000);
  assert.deepEqual(await tree(to), { 'big.bin': await sha(files['set5/big.bin']) });
});

await test('stopping on the sender after a drop is reported, and nothing is left half written', async () => {
  const files = await picked({ 'set5b/big.bin': 24 * MiB });
  const { from, here, to } = await pair({
    sending: [files['set5b/big.bin']],
    fault: 'rate=3000000',
  });
  await from.next('connected');
  await here.next('code');
  from.say('approve');
  await here.next('approved');
  await here.next('offer');
  here.say('accept');
  await new Promise((done) => setTimeout(done, 2500));
  from.child.kill();
  await here.next('reconnecting', 30_000);
  here.say('end');
  assert.equal((await here.next('ended')).reason, 'cancelled');
  await here.leaves();
  assert.deepEqual(await readdir(to), []);
});

await test('a receiver that requires a code refuses a sender that skips it', async () => {
  const files = await picked({ 'set9/a.txt': 'x' });
  const { from, here } = await pair({
    sending: [files['set9/a.txt']],
    ask: false,
    requireCode: true,
  });
  const ended = await here.next('ended', 30_000);
  assert.equal(ended.reason, 'refused');
  void from;
});

await test('a block damaged on the way is asked for again, and the file still arrives intact', async () => {
  const files = await picked({ 'set6/big.bin': 6 * MiB });
  const { from, here, to } = await pair({ sending: [files['set6/big.bin']], fault: 'corrupt=2' });
  await from.next('connected');
  await here.next('code');
  from.say('approve');
  await here.next('approved');
  await here.next('offer');
  here.say('accept');
  await here.next('done', 60_000);
  assert.deepEqual(await tree(to), { 'big.bin': await sha(files['set6/big.bin']) });
});

await test('the sender refusing after the code is reported as a refusal', async () => {
  const files = await picked({ 'set7/a.txt': 'x' });
  const { from, here } = await pair({ sending: [files['set7/a.txt']] });
  await from.next('connected');
  await here.next('code');
  from.say('reject');
  const ended = await here.next('ended');
  assert.ok(['refused', 'revoked'].includes(ended.reason), ended.reason);
});

await test('a browser sender, and the native receiver saves what it offers byte for byte', async () => {
  const files = await picked({ 'set8/a.txt': 'from a page', 'set8/deep/b.bin': 2 * MiB + 5 });
  const context = await chromium.launchPersistentContext(path.join(work, `page-${Date.now()}`), {
    channel: 'chrome',
  });
  try {
    const page = context.pages()[0] ?? (await context.newPage());
    page.on('pageerror', (error) => problems.push(error.message));
    await page.goto(`${BASE}/send`);
    await page
      .locator('input[multiple]')
      .setInputFiles([files['set8/a.txt'], files['set8/deep/b.bin']]);
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    await page.getByRole('checkbox').uncheck();
    await page.getByRole('button', { name: 'Create link', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('input[readonly]')?.value);
    const link = await page.getByLabel('Private link').inputValue();
    const [, room, secret] = new URL(link).hash.slice(1).split('.');
    secrets.push(room, secret);
    const to = path.join(work, `to-page-${Date.now()}`);
    await mkdir(to, { recursive: true });
    const here = program(exe('receive'), [`ws://localhost:${PORT}/signal`, link, to], {
      PASSAGE_NO_STUN: '',
    });
    await here.next('approved', 60_000);
    const offer = await here.next('offer', 60_000);
    assert.deepEqual(
      offer.sizes.slice().sort((a, b) => a - b),
      [11, 2 * MiB + 5],
    );
    here.say('accept');
    await here.next('done', 60_000);
    assert.deepEqual(await tree(to), {
      'a.txt': await sha(files['set8/a.txt']),
      'b.bin': await sha(files['set8/deep/b.bin']),
    });
  } finally {
    await context.close();
  }
});

await test('a link that is not one is turned away at once', async () => {
  const child = spawn(exe('receive'), [
    `ws://localhost:${PORT}/signal`,
    'https://example.invalid/r#9.x.y',
    work,
  ]);
  const [code] = await new Promise((done) => child.on('exit', (...args) => done(args)));
  assert.equal(code, 2);
});

await lanTests();
await nearbyTests();

await new Promise((done) => setTimeout(done, 300));
for (const secret of secrets)
  assert.ok(!output.includes(secret), 'a secret reached the server log');
assert.deepEqual(
  problems.filter((line) => !/^\s*$/.test(line)),
  [],
  'programs wrote to stderr',
);
server.kill();
await rm(work, { recursive: true, force: true }).catch(() => {});
const failed = results.filter(([, ok]) => !ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
