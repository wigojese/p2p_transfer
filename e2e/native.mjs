// The Windows app's transfer engine (webrtc-rs) talking to real browser recipients
// through the real signaling server.
//   npm run test:native              connects, then sends files from disk
//   node e2e/native.mjs --large 1024 also one file of that many MiB, with memory sampled
// One computer only: this proves the two implementations agree, not that two networks
// can reach each other. Both sides ask the public address helper (STUN), as the product does.
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { hashes, maker, memoryOfTree, MiB, privateFolder, saved } from './files.mjs';

const PORT = 4176;
const BASE = `http://localhost:${PORT}`;
const root = fileURLToPath(new URL('..', import.meta.url));
const exe = `${root}target/debug/examples/send${process.platform === 'win32' ? '.exe' : ''}`;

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

/** A native sender that has a link and is waiting. */
async function native(...flags) {
  const child = spawn(exe, [`ws://localhost:${PORT}/signal`, BASE, ...flags]);
  running.add(child);
  const events = [];
  let wake = () => {};
  createInterface({ input: child.stdout }).on('line', (line) => {
    events.push(JSON.parse(line));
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
      if (event.type !== type && ['route', 'progress'].includes(event.type)) continue;
      if (event.type !== type && type === 'saved') {
        if (['accepted', 'allSent', 'resending', 'unreadable'].includes(event.type)) continue;
      }
      assert.equal(event.type, type, `native event, wanted ${type} got ${event.type}`);
      return event;
    }
  };
  const say = (command) => child.stdin.write(`${command}\n`);
  const { link } = await next('link');
  const [, room, secret] = new URL(link).hash.slice(1).split('.');
  secrets.push(room, secret);
  return { link, next, say, exited, child };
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
    .waitFor({ timeout: 30_000 });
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
  const started = Date.now();
  try {
    const note = await run();
    results.push(`ok    ${name}${note ? ` (${note})` : ''} ${Date.now() - started} ms`);
  } catch (error) {
    results.push(`FAIL  ${name}: ${error.message.split('\n')[0]}`);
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

  await test('sender process killed: recipient told, nothing half written', async () => {
    const pair = await offer([big]);
    await start(pair);
    await under(pair.to, 10);
    pair.from.child.kill();
    await pair.to
      .getByRole('heading', { level: 1, name: /^(The sender disconnected|Connection lost)$/ })
      .waitFor({ timeout: 30_000 });
    await pair.to.waitForTimeout(1000);
    assert.deepEqual(Object.keys(await saved(pair.to)), []);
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
      const file = await make('large.bin', large * MiB);
      const pair = await offer([file]);
      await start(pair);
      const started = Date.now();
      let peak = 0;
      let over = false;
      const done = title(pair.to, 'Saved to “in”', 3_600_000).then(() => (over = true));
      const script = `(Get-Process -Id ${pair.from.child.pid}).PrivateMemorySize64`;
      while (!over) {
        const memory = await new Promise((got) =>
          execFile('powershell', ['-NoProfile', '-Command', script], (_, out) => got(Number(out))),
        );
        peak = Math.max(peak, Math.round((memory || 0) / MiB));
        await new Promise((wait) => setTimeout(wait, 2000));
      }
      await done;
      const seconds = (Date.now() - started) / 1000;
      const browser = await memoryOfTree(pair.to.profile);
      await expectAll(pair.to, { 'large.bin': file });
      return `${((large * MiB) / 1e6 / seconds).toFixed(1)} MB/s; peak sender memory ${peak} MiB; browser at the end ${browser} MiB`;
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
