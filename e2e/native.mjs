// The Windows app's transfer engine (webrtc-rs) talking to real browser recipients
// through the real signaling server.
//   npm run test:native              connects, then sends files from disk
//   node e2e/native.mjs --large 1024 also one file of that many MiB, with memory sampled
// One computer only: this proves the two implementations agree, not that two networks
// can reach each other. Both sides ask the public address helper (STUN), as the product does.
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { appendFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { hashes, maker, memoryOfTree, MiB, privateFolder, saved } from './files.mjs';

const PORT = 4176;
const BASE = `http://localhost:${PORT}`;
const root = fileURLToPath(new URL('..', import.meta.url));
const exe = `${root}target/${process.env.E2E_PROFILE || 'debug'}/examples/send${process.platform === 'win32' ? '.exe' : ''}`;

let output = '';
const server = spawn(
  process.execPath,
  [`${root}node_modules/vite/bin/vite.js`, 'preview', '--port', String(PORT), '--strictPort'],
  { cwd: `${root}apps/web` },
);
server.stdout.on('data', (data) => (output += data));
server.stderr.on('data', (data) => (output += data));

const secrets = [];
const problems = [];
const results = [];
const browsers = {};
const running = new Set();
const receiving = new Set();
const large = Number(process.argv[process.argv.indexOf('--large') + 1] || 0) || 0;
const work = await mkdtemp(path.join(process.env.E2E_WORK || tmpdir(), 'passage-native-'));
const make = maker(work);
async function zeros(name, size) {
  const file = path.join(work, name);
  await new Promise((done, fail) =>
    execFile('fsutil', ['file', 'createnew', file, String(size)], (error) =>
      error ? fail(error) : done(),
    ),
  );
  return file;
}

/**
 * A native sender that has a link and is waiting. A first argument that is an object sets
 * test conditions (`{ fault: 'drop=60' }`, see `Fault` in crates/transfer-core).
 */
async function native(...flags) {
  const { fault = '', restore = '' } = typeof flags[0] === 'object' ? flags.shift() : {};
  const child = spawn(exe, [`ws://localhost:${PORT}/signal`, BASE, ...flags], {
    env: { ...process.env, PASSAGE_FAULT: fault, PASSAGE_RESTORE: restore },
  });
  running.add(child);
  const seen = [];
  const events = [];
  const latest = {};
  let wake = () => {};
  createInterface({ input: child.stdout }).on('line', (line) => {
    const event = JSON.parse(line);
    seen.push(event.type);
    // What a restart needs, as the example sender prints it: never logged or kept in a file.
    if (event.type === 'keep')
      latest.keep = [event.owner, event.secret, event.key, event.list, event.paused].join(' ');
    events.push(event);
    wake();
  });
  child.stderr.on('data', (data) => problems.push(`native: ${data}`));
  const exited = new Promise((done) => child.on('exit', done));
  const next = async (type) => {
    const deadline = Date.now() + (type === 'saved' ? 3_600_000 : 20_000);
    for (;;) {
      while (!events.length) {
        assert.ok(Date.now() < deadline, `native sender never reported "${type}"`);
        await new Promise((done) => {
          wake = done;
          setTimeout(done, 200);
        });
      }
      const event = events.shift();
      // These come at their own pace.
      if (event.type !== type && ['route', 'progress', 'keep'].includes(event.type)) continue;
      // A restored sender is waiting for the recipient before it has said where.
      if (event.type !== type && type === 'link' && event.type === 'away') continue;
      if (event.type !== type && type === 'saved') {
        const quiet = ['accepted', 'allSent', 'resending', 'unreadable'];
        if ([...quiet, 'away', 'returned', 'resumed'].includes(event.type)) continue;
      }
      assert.equal(event.type, type, `native event, wanted ${type} got ${event.type}`);
      return event;
    }
  };
  const say = (command) => child.stdin.write(`${command}\n`);
  const { link } = await next('link');
  const [, room, secret] = new URL(link).hash.slice(1).split('.');
  secrets.push(room, secret);
  return { link, next, say, exited, child, seen, latest };
}

/** A recipient with a profile of its own, whose chosen folder is private storage. */
async function fileRecipient(channel, link) {
  const profile = path.join(work, `profile-${receiving.size}-${Date.now()}`);
  const context = await chromium.launchPersistentContext(profile, { channel });
  receiving.add(context);
  await context.addInitScript(privateFolder);
  const tab = context.pages()[0];
  tab.on('console', (message) => {
    if (['error', 'warning'].includes(message.type())) problems.push(message.text());
  });
  tab.on('pageerror', (error) => problems.push(error.message));
  tab.profile = profile;
  await tab.goto(link);
  await press(tab, 'Connect');
  await tab
    .getByRole('heading', { level: 1, name: /wants to send you \d/ })
    .waitFor({ timeout: large ? 120_000 : 30_000 })
    .catch(async (error) => {
      const text = await tab
        .locator('main')
        .innerText()
        .catch(() => '?');
      console.error('page said:', text.replace(/\s+/g, ' ').slice(0, 200));
      throw error;
    });
  return tab;
}

async function offer(paths, channel = 'chrome') {
  const from = await native('--no-ask', ...paths);
  const to = await fileRecipient(channel, from.link);
  await from.next('connected');
  return { from, to };
}

async function start({ to }) {
  await press(to, 'Accept');
  await press(to, 'Choose a folder');
  await press(to, 'Start receiving');
}

const under = (tab, percent) =>
  tab.waitForFunction(
    (least) =>
      Number(document.querySelector('[role=progressbar]')?.getAttribute('aria-valuenow')) >= least,
    percent,
    { timeout: 60_000, polling: 100 },
  );

const shown = (tab) =>
  tab.evaluate(() =>
    Number(document.querySelector('[role=progressbar]')?.getAttribute('aria-valuenow')),
  );

async function recipient(browser, link) {
  const context = await browsers[browser].newContext();
  const tab = await context.newPage();
  tab.on('console', (message) => {
    if (['error', 'warning'].includes(message.type())) problems.push(message.text());
  });
  tab.on('pageerror', (error) => problems.push(error.message));
  await tab.goto(link);
  await title(tab, 'Someone wants to send you files');
  return tab;
}

const press = (tab, name) => tab.getByRole('button', { name, exact: true }).click();
const title = (tab, name, timeout = 15_000) =>
  tab.getByRole('heading', { level: 1, name, exact: true }).waitFor({ timeout });

async function codesMatch(from, to) {
  await press(to, 'Connect');
  await title(to, 'Read this code to the sender');
  const { code } = await from.next('connected');
  const shown = (await to.locator('.flow-code').textContent()).replace(/\s/g, '');
  assert.match(code, /^\d{6}$/);
  assert.equal(shown, code, 'the two codes');
}

async function test(name, run) {
  // E2E_ONLY=word runs the cases whose name has that word, while developing.
  if (process.env.E2E_ONLY && !name.includes(process.env.E2E_ONLY)) return;
  const started = Date.now();
  try {
    const note = await run();
    results.push(`ok    ${name}${note ? ` (${note})` : ''} ${Date.now() - started} ms`);
  } catch (error) {
    const where = error.stack?.split('\n').find((line) => line.includes('native.mjs'));
    results.push(`FAIL  ${name}: ${error.message.split('\n')[0]} ${where?.trim() ?? ''}`);
    process.exitCode = 1;
  } finally {
    for (const child of running) child.kill();
    running.clear();
    for (const context of receiving) await context.close().catch(() => {});
    receiving.clear();
    for (const browser of Object.values(browsers)) {
      for (const context of browser.contexts()) await context.close();
    }
  }
}

try {
  for (let i = 0; i < 50; i++) {
    const up = await fetch(BASE).then(
      () => true,
      () => false,
    );
    if (up) break;
    await new Promise((done) => setTimeout(done, 200));
  }
  browsers.Chrome = await chromium.launch({ channel: 'chrome' });
  browsers.Edge = await chromium.launch({ channel: 'msedge' });
  console.log(`Chrome ${browsers.Chrome.version()}, Edge ${browsers.Edge.version()}`);

  for (const name of ['Chrome', 'Edge']) {
    await test(`native sender, ${name} recipient: codes match, connected, ended`, async () => {
      const from = await native();
      const to = await recipient(name, from.link);
      await codesMatch(from, to);
      from.say('approve');
      await title(to, 'Connected');
      // Both on this computer, so both must see a local connection.
      assert.equal((await from.next('route')).local, true, 'the sender’s view');
      const route = await to.locator('.flow-connection summary').textContent();
      // Still connected after several heartbeats in both directions.
      await to.waitForTimeout(12_000);
      await title(to, 'Connected');
      from.say('end');
      await title(to, 'The sender disconnected');
      assert.equal(await from.exited, 0);
      return route;
    });
  }

  await test('approval off: connected without a code', async () => {
    const from = await native('--no-ask');
    const to = await recipient('Chrome', from.link);
    await press(to, 'Connect');
    await title(to, 'Connected');
    assert.equal((await from.next('connected')).code, null);
  });

  await test('refused: the recipient is told, and later visitors too', async () => {
    const from = await native();
    const to = await recipient('Edge', from.link);
    await codesMatch(from, to);
    from.say('reject');
    await title(to, 'The sender didn’t approve');
    const again = await recipient('Edge', from.link);
    await press(again, 'Connect');
    await title(again, 'The sender withdrew this link');
  });

  await test('second recipient in use; first one leaving is noticed', async () => {
    const from = await native();
    const first = await recipient('Chrome', from.link);
    await codesMatch(from, first);
    const second = await recipient('Edge', from.link);
    await press(second, 'Connect');
    await title(second, 'This link is already in use');
    from.say('approve');
    await title(first, 'Connected');
    await press(first, 'Disconnect');
    await title(first, 'You disconnected');
    await from.next('declined');
  });

  await test('revoked link', async () => {
    const from = await native();
    from.say('revoke');
    const to = await recipient('Edge', from.link);
    await press(to, 'Connect');
    await title(to, 'The sender withdrew this link');
  });

  const loose = [
    await make('empty.txt', ''),
    await make('one.bin', 1),
    await make('block.bin', MiB),
    await make('three and a bit.bin', 3 * MiB + 17),
  ];
  await make('Footage/clip.mov', 5 * MiB + 1);
  await make('Footage/notes/ქართული ფაილი.txt', 'გამარჯობა');
  await make('Footage/a/b/c/d/deep.bin', 100);
  const folder = path.join(work, 'source', 'Footage');
  const everything = {
    'Footage/clip.mov': path.join(folder, 'clip.mov'),
    'Footage/notes/ქართული ფაილი.txt': path.join(folder, 'notes', 'ქართული ფაილი.txt'),
    'Footage/a/b/c/d/deep.bin': path.join(folder, 'a', 'b', 'c', 'd', 'deep.bin'),
    ...Object.fromEntries(loose.map((file) => [path.basename(file), file])),
  };
  const expectAll = async (tab, files) => {
    const found = await saved(tab);
    for (const [name, source] of Object.entries(files)) {
      assert.ok(name in found, `missing ${name}; found ${Object.keys(found).join(' | ')}`);
      assert.equal(found[name], await hashes(source), `different bytes in ${name}`);
    }
    assert.equal(Object.keys(found).length, Object.keys(files).length, 'extra files');
  };

  for (const channel of ['chrome', 'msedge']) {
    await test(`folder and files to ${channel}, identical`, async () => {
      const pair = await offer([folder, ...loose], channel);
      await start(pair);
      await pair.from.next('accepted');
      await title(pair.to, 'Saved to “in”', 60_000);
      assert.equal((await pair.from.next('saved')).count, 7);
      assert.equal(await pair.from.exited, 0);
      await expectAll(pair.to, everything);
    });
  }

  await test('1,000 small files', async () => {
    for (let i = 0; i < 1000; i++) await make(`Many/${i}.txt`, `file ${i}`);
    const pair = await offer([path.join(work, 'source', 'Many')]);
    const started = Date.now();
    await start(pair);
    await title(pair.to, 'Saved to “in”', 240_000);
    assert.equal((await pair.from.next('saved')).count, 1000);
    const found = await saved(pair.to);
    assert.equal(Object.keys(found).length, 1000);
    assert.equal(found['Many/737.txt'], createHash('sha256').update('file 737').digest('hex'));
    return `${((Date.now() - started) / 1000).toFixed(1)} s after Accept`;
  });

  const big = await make('big.bin', 200 * MiB);

  await test('sender pauses and resumes, then recipient does', async () => {
    const pair = await offer([big]);
    await start(pair);
    await under(pair.to, 5);
    pair.from.say('pause');
    await title(pair.to, 'Paused');
    await pair.to.waitForTimeout(3000);
    const held = await shown(pair.to);
    // Longer than the 10 s after which a silent connection counts as lost.
    await pair.to.waitForTimeout(12_000);
    assert.equal(await shown(pair.to), held, 'moved while paused');
    pair.from.say('resume');
    await title(pair.to, 'Receiving');
    await under(pair.to, held + 10);
    await press(pair.to, 'Pause');
    await title(pair.to, 'Paused');
    await press(pair.to, 'Resume');
    await title(pair.to, 'Saved to “in”', 120_000);
    await expectAll(pair.to, { 'big.bin': big });
    return `held at ${held}%`;
  });

  await test('recipient cancels: sender told and stops', async () => {
    const pair = await offer([loose[2], big]);
    await start(pair);
    await under(pair.to, 10);
    await press(pair.to, 'Cancel transfer');
    await pair.to.locator('dialog').getByRole('button', { name: 'Cancel transfer' }).click();
    await pair.from.next('accepted');
    await pair.from.next('left');
    assert.equal(await pair.from.exited, 0);
    assert.deepEqual(Object.keys(await saved(pair.to)), ['block.bin']);
  });

  // Until the page can keep what it needs to return, closing it is a goodbye, not a drop.
  for (const how of ['closed', 'reloaded']) {
    await test(`recipient tab ${how} mid-file: sender told and stops, nothing waits for ever`, async () => {
      const pair = await offer([big]);
      await start(pair);
      await under(pair.to, 10);
      if (how === 'closed') await pair.to.close({ runBeforeUnload: false });
      else await pair.to.reload();
      await pair.from.next('accepted');
      await pair.from.next('left');
      assert.equal(await pair.from.exited, 0);
      if (how === 'reloaded') {
        const said = (await pair.to.locator('main').innerText()).replace(/\s+/g, ' ');
        assert.ok(!/Connection interrupted|Receiving/.test(said), said.slice(0, 120));
        // A reload cannot tidy up: an empty file of that name may be left, never partial data.
        const left = await saved(pair.to);
        assert.ok(
          Object.values(left).every((hash) => hash === ''),
          JSON.stringify(left),
        );
      }
    });
  }

  // A page that keeps its place can be closed or reloaded and carry on where it was.
  for (const how of ['reloaded', 'closed and the link opened again']) {
    await test(`keeping the place, page ${how} mid-file: carries on, bytes identical`, async () => {
      const from = await native({ fault: 'rate=6000000' }, '--no-ask', big);
      const to = await fileRecipient('chrome', from.link);
      await from.next('connected');
      await press(to, 'Accept');
      await press(to, 'Choose a folder');
      await to.getByRole('checkbox', { name: /Keep my place/ }).check();
      await press(to, 'Start receiving');
      await from.next('accepted');
      await under(to, 40);
      let page = to;
      if (how === 'reloaded') await to.reload();
      else {
        await to.close();
        page = await to.context().newPage();
        await page.goto(from.link);
      }
      await title(page, 'Pick up where you left off');
      await press(page, 'Allow folder and continue');
      await title(page, 'Saved to “in”', 240_000);
      assert.ok(from.seen.includes('away'), 'the sender was never told it was away');
      assert.ok(from.seen.includes('resumed'), 'the sender never carried on');
      assert.equal((await from.next('saved')).count, 1);
      assert.equal(await from.exited, 0);
      assert.equal((await saved(page))['big.bin'], await hashes(big), 'different bytes');
      const left = Object.keys(await saved(page));
      assert.deepEqual(left, ['big.bin'], 'pieces or placeholders left behind');
    });
  }

  await test('keeping the place, page reloaded, then Stop here: sender told, nothing left in the folder', async () => {
    const from = await native({ fault: 'rate=6000000' }, '--no-ask', big);
    const to = await fileRecipient('chrome', from.link);
    await from.next('connected');
    await press(to, 'Accept');
    await press(to, 'Choose a folder');
    await to.getByRole('checkbox', { name: /Keep my place/ }).check();
    await press(to, 'Start receiving');
    await from.next('accepted');
    await under(to, 40);
    await to.reload();
    await title(to, 'Pick up where you left off');
    await press(to, 'Stop here');
    await title(to, 'You declined');
    assert.equal(await from.exited, 0);
    assert.ok(from.seen.includes('away') && from.seen.includes('declined'), from.seen.join());
    assert.deepEqual(await saved(to), {}, 'pieces or placeholders left behind');
  });

  for (const after of [500, 4000]) {
    await test(`sender cancels after ${after} ms: recipient told it was the sender`, async () => {
      const pair = await offer([loose[2], big]);
      await start(pair);
      await pair.to.waitForTimeout(after);
      pair.from.say('cancel');
      await title(pair.to, 'The sender disconnected', 30_000);
      assert.equal(await pair.from.exited, 0);
    });
  }

  await test('sender process killed: the page keeps waiting; cancelling leaves nothing half written', async () => {
    const pair = await offer([big]);
    await start(pair);
    await under(pair.to, 10);
    pair.from.child.kill();
    // No goodbye came, so the page cannot tell a crash from a restart: it waits for the sender.
    await title(pair.to, 'Connection interrupted', 30_000);
    await pair.to.waitForTimeout(12_000);
    await title(pair.to, 'Connection interrupted');
    await press(pair.to, 'Cancel transfer');
    await pair.to.locator('dialog').getByRole('button', { name: 'Cancel transfer' }).click();
    await pair.to.waitForTimeout(1000);
    assert.deepEqual(Object.keys(await saved(pair.to)), []);
  });

  await test('connection cut twice mid-file: the page comes back by itself, bytes identical', async () => {
    const from = await native({ fault: 'drop=60,130' }, '--no-ask', big);
    const to = await fileRecipient('chrome', from.link);
    await from.next('connected');
    await start({ to });
    await title(to, 'Connection interrupted', 60_000);
    await title(to, 'Saved to “in”', 180_000);
    assert.equal((await from.next('saved')).count, 1);
    assert.equal(from.seen.filter((type) => type === 'away').length, 2);
    assert.equal(from.seen.filter((type) => type === 'resumed').length, 2);
    assert.equal(await from.exited, 0);
    assert.equal((await saved(to))['big.bin'], await hashes(big), 'different bytes');
  });

  // Test-only faults in the sender: each is one thing wrong with the network or the source.
  for (const [name, fault, size, check] of [
    ['a damaged block is sent again', 'corrupt=3', 20 * MiB, null],
    ['limited bandwidth (4 MB/s)', 'rate=4000000', 24 * MiB, (seconds) => seconds >= 5],
    ['high latency (80 ms per block)', 'delay=80', 40 * MiB, (seconds) => seconds >= 3],
  ]) {
    await test(`${name}: bytes identical`, async () => {
      const file = await make(`fault-${fault.split('=')[0]}.bin`, size);
      const from = await native({ fault }, '--no-ask', file);
      const to = await fileRecipient('chrome', from.link);
      await from.next('connected');
      await start({ to });
      const began = Date.now();
      await title(to, 'Saved to “in”', 120_000);
      const seconds = (Date.now() - began) / 1000;
      assert.equal((await from.next('saved')).count, 1);
      assert.equal(await from.exited, 0);
      assert.equal((await saved(to))[path.basename(file)], await hashes(file), 'different bytes');
      if (check) assert.ok(check(seconds), `finished too fast to have been limited: ${seconds} s`);
      return `${(size / MiB / seconds).toFixed(1)} MiB/s`;
    });
  }

  await test('source file grows while it is being sent: left out and said so, nothing half written', async () => {
    const file = await make('growing.bin', 40 * MiB);
    const from = await native({ fault: 'rate=4000000' }, '--no-ask', file);
    const to = await fileRecipient('chrome', from.link);
    await from.next('connected');
    await start({ to });
    await under(to, 20);
    await appendFile(file, randomBytes(1000));
    await title(to, 'Finished, with files missing', 120_000);
    await to.getByText('Not saved: growing.bin').waitFor();
    assert.deepEqual(Object.keys(await saved(to)), []);
  });

  await test('sender process killed and started again with what it kept: the page carries on, bytes identical', async () => {
    const first = await native({ fault: 'rate=6000000' }, '--no-ask', big);
    const to = await fileRecipient('chrome', first.link);
    await first.next('connected');
    await start({ to });
    await under(to, 30);
    assert.ok(first.latest.keep, 'the sender never said what to keep');
    first.child.kill();
    await first.exited;
    await title(to, 'Connection interrupted', 60_000);
    const second = await native({ restore: first.latest.keep }, big);
    assert.equal(second.link, first.link, 'a different link');
    await title(to, 'Saved to “in”', 240_000);
    assert.equal((await second.next('saved')).count, 1);
    assert.ok(second.seen.includes('away') && second.seen.includes('resumed'), second.seen.join());
    assert.equal(await second.exited, 0);
    assert.equal((await saved(to))['big.bin'], await hashes(big), 'different bytes');
  });

  await test('changed, deleted and locked files are left out and said so', async () => {
    const changed = await make('changed.bin', 2 * MiB);
    const gone = await make('gone.bin', 10);
    const locked = await make('locked.bin', 10);
    const pair = await offer([changed, gone, locked, loose[2]]);
    await writeFile(changed, randomBytes(2 * MiB + 5));
    await rm(gone);
    // Opens it so that no one else may read it, until told to stop.
    const holder = execFile('powershell', [
      '-NoProfile',
      '-Command',
      `$f=[IO.File]::Open('${locked}','Open','Read','None'); 'held'; $null=[Console]::ReadLine()`,
    ]);
    await new Promise((done) => holder.stdout.once('data', done));
    try {
      await start(pair);
      await title(pair.to, 'Finished, with files missing', 60_000);
      for (const name of ['changed.bin', 'gone.bin', 'locked.bin']) {
        await pair.to.getByText(`Not saved: ${name}`).waitFor();
      }
      assert.equal((await pair.from.next('saved')).count, 1);
      await expectAll(pair.to, { 'block.bin': loose[2] });
    } finally {
      holder.stdin.end('\n');
    }
  });

  if (large) {
    await test(`one file of ${large} MiB`, async () => {
      // E2E_ZEROS=1: a file of zeros made instantly (not random data): same bytes through every
      // stage, but it says nothing about data that does not repeat. Reported as such.
      const file = process.env.E2E_ZEROS
        ? await zeros('large.bin', large * MiB)
        : await make('large.bin', large * MiB);
      const began = Date.now();
      const pair = await offer([file]);
      console.error(`offer shown after ${((Date.now() - began) / 1000).toFixed(1)} s`);
      await start(pair);
      const started = Date.now();
      let peak = 0;
      let cpu = 0;
      let over = false;
      const done = title(pair.to, 'Saved to “in”', 3_600_000).then(() => (over = true));
      const script = `$p = Get-Process -Id ${pair.from.child.pid}; "$($p.PrivateMemorySize64) $($p.TotalProcessorTime.TotalSeconds)"`;
      while (!over) {
        const [memory, seconds] = await new Promise((got) =>
          execFile('powershell', ['-NoProfile', '-Command', script], (_, out) =>
            got(String(out).trim().split(' ').map(Number)),
          ),
        );
        cpu = seconds || cpu;
        peak = Math.max(peak, Math.round((memory || 0) / MiB));
        await new Promise((wait) => setTimeout(wait, 2000));
      }
      await done;
      const seconds = (Date.now() - started) / 1000;
      const browser = await memoryOfTree(pair.to.profile);
      await expectAll(pair.to, { 'large.bin': file });
      return `${((large * MiB) / 1e6 / seconds).toFixed(1)} MB/s; peak sender memory ${peak} MiB; sender CPU ${cpu.toFixed(0)} s (${((cpu / seconds) * 100).toFixed(0)}% of one core); browser at the end ${browser} MiB`;
    });
  }

  await test('nothing secret in the server output', async () => {
    for (const value of secrets) assert.ok(!output.includes(value), 'secret in output');
  });

  await test('no console errors or native warnings', async () => {
    assert.deepEqual(problems, []);
  });
} finally {
  await browsers.Chrome?.close();
  await browsers.Edge?.close();
  server.kill();
  await rm(work, { recursive: true, force: true }).catch(() => {});
  console.log(results.join('\n'));
}
