// File transfers between two real browsers against the production build.
//   npm run test:transfer              Chrome and Edge, files up to 200 MB
//   node e2e/transfer.mjs --large 1024 also one file of that many MiB, with memory sampled
// Both browsers are headless on this computer. The folder picker is replaced by the
// browser's private storage, because a real folder needs a person to click; saving into a
// real folder is checked separately (e2e/folder.mjs).
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { hashes, maker, memoryOfTree, MiB, privateFolder, saved } from './files.mjs';

const PORT = 4177;
const BASE = `http://localhost:${PORT}`;
const root = fileURLToPath(new URL('..', import.meta.url));
const large = Number(process.argv[process.argv.indexOf('--large') + 1] || 0) || 0;
const only = process.argv.includes('--only') && process.argv[process.argv.indexOf('--only') + 1];

const server = spawn(
  process.execPath,
  [`${root}node_modules/vite/bin/vite.js`, 'preview', '--port', String(PORT), '--strictPort'],
  { cwd: `${root}apps/web`, stdio: 'ignore' },
);
const work = await mkdtemp(path.join(process.env.E2E_WORK || tmpdir(), 'passage-transfer-'));
const make = maker(work);
const results = [];
const problems = [];
const browsers = {};

// Each side gets its own profile, so the two are separate browsers as far as storage goes.
async function launch(channel, role, init) {
  const profile = path.join(work, `${role}-${channel}-${results.length}`);
  const context = await chromium.launchPersistentContext(profile, { channel });
  await context.addInitScript(privateFolder);
  if (init) await context.addInitScript(init);
  const tab = context.pages()[0] ?? (await context.newPage());
  tab.on('console', (message) => {
    if (['error', 'warning'].includes(message.type())) problems.push(message.text());
  });
  tab.on('pageerror', (error) => problems.push(error.message));
  tab.profile = profile;
  tab.frames = [];
  tab.on('websocket', (socket) => {
    // Only the kind of message, never a value in it: tokens and sealed data stay unseen.
    const note = (way) => (frame) =>
      tab.frames.push(`${way}${/"type":"(\w+)"/.exec(String(frame.payload))?.[1] ?? '?'}`);
    socket.on('framesent', note('>'));
    socket.on('framereceived', note('<'));
    socket.on('close', () => tab.frames.push('closed'));
  });
  browsers[role] = context;
  return tab;
}

const press = (tab, name) => tab.getByRole('button', { name, exact: true }).click();
const title = (tab, name, timeout = 30_000) =>
  tab.getByRole('heading', { level: 1, name, exact: true }).waitFor({ timeout });

/** Both sides up to the recipient's list of files. */
async function offer(files, { folder, from = 'chrome', to = 'msedge', init, name } = {}) {
  const sender = await launch(from, 'send', init);
  await sender.goto(`${BASE}/send`);
  if (folder) await sender.locator('input[type=file]:not([multiple])').setInputFiles(folder);
  if (files.length) await sender.locator('input[multiple]').setInputFiles(files);
  await press(sender, 'Continue');
  if (name) await sender.getByLabel('Your name (optional)').fill(name);
  await sender.getByRole('checkbox').uncheck();
  await press(sender, 'Create link');
  await sender.waitForFunction(() => document.querySelector('input[readonly]')?.value);
  const recipient = await launch(to, 'receive');
  await recipient.goto(await sender.getByLabel('Private link').inputValue());
  await press(recipient, 'Connect');
  try {
    await recipient
      .getByRole('heading', { level: 1, name: /wants to send you \d/ })
      .waitFor({ timeout: 30_000 });
  } catch (error) {
    const seen = async (tab) =>
      (
        await tab
          .locator('main')
          .innerText()
          .catch(() => '?')
      )
        .replace(/\s+/g, ' ')
        .slice(0, 160);
    console.error(
      'DIAG frames sender:',
      JSON.stringify(sender.frames),
      'recipient:',
      JSON.stringify(recipient.frames),
    );
    console.error('DIAG problems:', JSON.stringify(problems.slice(-6)));
    console.error('DIAG recipient:', await seen(recipient), '| sender:', await seen(sender));
    throw error;
  }
  return { sender, recipient };
}

async function start({ recipient }) {
  await press(recipient, 'Accept');
  await press(recipient, 'Choose a folder');
  await press(recipient, 'Start receiving');
}

async function finished({ sender, recipient }, timeout = 60_000) {
  await title(recipient, 'Saved to “in”', timeout);
  await title(sender, 'Saved on their computer', timeout);
}

const bytesShown = (tab) =>
  tab.evaluate(() =>
    Number(document.querySelector('[role=progressbar]')?.getAttribute('aria-valuenow') ?? -1),
  );

async function test(name, body) {
  if (only && !only.split(',').some((word) => name.includes(word))) return;
  const started = Date.now();
  try {
    const note = await body();
    results.push(`ok    ${name}${note ? ` (${note})` : ''} ${Date.now() - started} ms`);
  } catch (error) {
    results.push(`FAIL  ${name}: ${error.message.split('\n')[0]}`);
    process.exitCode = 1;
  } finally {
    for (const context of Object.values(browsers)) await context.close().catch(() => {});
    console.log(results.at(-1));
  }
}

// Flips one byte of one frame of file data on its way out.
const damageOnce = () => {
  const send = RTCDataChannel.prototype.send;
  let done = false;
  RTCDataChannel.prototype.send = function (data) {
    if (!done && this.label === 'data' && data.byteLength > 1000) {
      done = true;
      window.damaged = true;
      const copy = data.slice(0);
      new Uint8Array(copy)[500] ^= 1;
      return send.call(this, copy);
    }
    return send.call(this, data);
  };
};

try {
  for (let i = 0; i < 50; i++) {
    const up = await fetch(BASE).then(
      () => true,
      () => false,
    );
    if (up) break;
    await new Promise((done) => setTimeout(done, 200));
  }

  const loose = [
    await make('empty.txt', ''),
    await make('one.bin', 1),
    await make('block.bin', MiB),
    await make('three and a bit.bin', 3 * MiB + 17),
  ];
  await make('Footage/clip.mov', 5 * MiB + 1);
  await make('Footage/notes/ქართული ფაილი.txt', 'გამარჯობა');
  await make('Footage/notes/café.txt', 'composed');
  await make('Footage/notes/cafe\u0301.txt', 'decomposed');
  await make('Footage/a/b/c/d/deep.bin', 100);
  const folder = path.join(work, 'source', 'Footage');

  const expectAll = async (recipient, files) => {
    const found = await saved(recipient);
    // Two names that become one: whichever is listed first keeps it.
    const [a, b] = ['Footage/notes/café.txt', 'Footage/notes/café (2).txt'];
    if (a in files && found[a] !== (await hashes(files[a])))
      [found[a], found[b]] = [found[b], found[a]];
    for (const [name, source] of Object.entries(files)) {
      assert.ok(name in found, `missing ${name}; found ${Object.keys(found).join(' | ')}`);
      assert.equal(found[name], await hashes(source), `different bytes in ${name}`);
    }
    assert.equal(Object.keys(found).length, Object.keys(files).length, 'extra files');
  };
  const inFolder = (name) => path.join(folder, ...name.split('/'));
  const everything = {
    'Footage/clip.mov': inFolder('clip.mov'),
    'Footage/notes/ქართული ფაილი.txt': inFolder('notes/ქართული ფაილი.txt'),
    'Footage/notes/café.txt': inFolder('notes/café.txt'),
    // The same name once normalised, so it gets a number.
    'Footage/notes/café (2).txt': inFolder('notes/cafe\u0301.txt'),
    'Footage/a/b/c/d/deep.bin': inFolder('a/b/c/d/deep.bin'),
    ...Object.fromEntries(loose.map((file) => [path.basename(file), file])),
  };

  for (const [from, to] of [
    ['chrome', 'msedge'],
    ['msedge', 'chrome'],
  ]) {
    await test(`folder and files, ${from} to ${to}, identical`, async () => {
      const pair = await offer(loose, { folder, from, to, name: 'Nino' });
      await title(pair.recipient, 'Nino wants to send you 9.0 MB');
      assert.equal(Object.keys(await savedOrNone(pair.recipient)).length, 0);
      await start(pair);
      await finished(pair);
      await expectAll(pair.recipient, everything);
    });
  }

  await test('nothing already in the folder is overwritten', async () => {
    const pair = await offer([loose[2]]);
    await pair.recipient.evaluate(async () => {
      const root = await navigator.storage.getDirectory();
      const directory = await root.getDirectoryHandle('in', { create: true });
      const stream = await (
        await directory.getFileHandle('block.bin', { create: true })
      ).createWritable();
      await stream.write('mine');
      await stream.close();
    });
    await start(pair);
    await finished(pair);
    const found = await saved(pair.recipient);
    assert.equal(found['block.bin'], createHash('sha256').update('mine').digest('hex'));
    assert.equal(found['block (2).bin'], await hashes(loose[2]));
  });

  await test('1,000 small files', async () => {
    for (let i = 0; i < 1000; i++) await make(`Many/${i}.txt`, `file ${i}`);
    const pair = await offer([], { folder: path.join(work, 'source', 'Many') });
    const started = Date.now();
    await start(pair);
    await finished(pair, 240_000);
    const found = await saved(pair.recipient);
    assert.equal(Object.keys(found).length, 1000);
    assert.equal(found['Many/737.txt'], createHash('sha256').update('file 737').digest('hex'));
    return `${((Date.now() - started) / 1000).toFixed(1)} s after Accept`;
  });

  await test('a block damaged on the way is sent again', async () => {
    const pair = await offer([loose[3]], { init: damageOnce });
    await start(pair);
    await finished(pair);
    assert.equal(await pair.sender.evaluate(() => window.damaged), true);
    await expectAll(pair.recipient, { 'three and a bit.bin': loose[3] });
  });

  const big = await make('big.bin', 200 * MiB);
  const under = async (tab, percent) => {
    await tab.waitForFunction(
      (least) =>
        Number(document.querySelector('[role=progressbar]')?.getAttribute('aria-valuenow')) >=
        least,
      percent,
      { timeout: 60_000, polling: 100 },
    );
  };

  await test('pause holds, resume completes', async () => {
    const pair = await offer([big]);
    await start(pair);
    await under(pair.recipient, 5);
    await press(pair.recipient, 'Pause');
    await title(pair.sender, 'Paused');
    await pair.recipient.waitForTimeout(1500);
    const held = await bytesShown(pair.recipient);
    // Longer than the 10 s after which a silent connection counts as lost.
    await pair.recipient.waitForTimeout(12_000);
    assert.equal(await bytesShown(pair.recipient), held, 'moved while paused');
    await press(pair.sender, 'Resume');
    await title(pair.recipient, 'Receiving');
    await finished(pair, 120_000);
    await expectAll(pair.recipient, { 'big.bin': big });
    return `held at ${held}%`;
  });

  await test('recipient cancels: nothing half written, sender told', async () => {
    const pair = await offer([loose[2], big]);
    await start(pair);
    await under(pair.recipient, 10);
    await press(pair.recipient, 'Cancel transfer');
    await pair.recipient.locator('dialog').getByRole('button', { name: 'Cancel transfer' }).click();
    await title(pair.recipient, 'Transfer cancelled');
    await title(pair.sender, 'They disconnected');
    await pair.recipient.waitForTimeout(1000);
    assert.deepEqual(Object.keys(await saved(pair.recipient)), ['block.bin']);
  });

  await test('sender cancels: recipient told, finished file kept', async () => {
    const pair = await offer([loose[2], big]);
    await start(pair);
    await under(pair.recipient, 10);
    await press(pair.sender, 'Cancel transfer');
    await pair.sender.locator('dialog').getByRole('button', { name: 'Cancel transfer' }).click();
    await title(pair.sender, 'You stopped it');
    await title(pair.recipient, 'The sender disconnected');
    await pair.recipient.waitForTimeout(1000);
    assert.deepEqual(Object.keys(await saved(pair.recipient)), ['block.bin']);
  });

  await test('sender cancels at once: still told it was the sender', async () => {
    const pair = await offer([big]);
    await start(pair);
    await press(pair.sender, 'Cancel transfer');
    await pair.sender.locator('dialog').getByRole('button', { name: 'Cancel transfer' }).click();
    await title(pair.recipient, 'The sender disconnected');
  });

  await test('sender tab closed mid-transfer: recipient told', async () => {
    const pair = await offer([big]);
    await start(pair);
    await under(pair.recipient, 10);
    await pair.sender.close({ runBeforeUnload: false });
    await pair.recipient
      .getByRole('heading', { level: 1, name: /^(The sender disconnected|Connection lost)$/ })
      .waitFor({ timeout: 30_000 });
    await pair.recipient.waitForTimeout(1000);
    assert.deepEqual(Object.keys(await saved(pair.recipient)), []);
  });

  await test('a source file changed before it was read is left out, and said so', async () => {
    const late = await make('late.bin', 2 * MiB);
    const pair = await offer([big, late]);
    await writeFile(late, randomBytes(2 * MiB + 5));
    await start(pair);
    await title(pair.recipient, 'Finished, with files missing', 120_000);
    await title(pair.sender, 'Finished, with files missing');
    await pair.recipient.getByText('Not saved: late.bin').waitFor();
    await expectAll(pair.recipient, { 'big.bin': big });
  });

  if (large) {
    await test(`one file of ${large} MiB`, async () => {
      const file = await make('large.bin', large * MiB);
      const pair = await offer([file]);
      await start(pair);
      const started = Date.now();
      // Only the transfer counts, not loading the page.
      for (const tab of [pair.sender, pair.recipient]) {
        await tab.evaluate(() => (window.longest = 0));
      }
      const peak = { sender: 0, receiver: 0 };
      let over = false;
      const done = finished(pair, 3_600_000).then(() => (over = true));
      while (!over) {
        peak.sender = Math.max(peak.sender, await memoryOfTree(pair.sender.profile));
        peak.receiver = Math.max(peak.receiver, await memoryOfTree(pair.recipient.profile));
        await new Promise((wait) => setTimeout(wait, 2000));
      }
      await done;
      const seconds = (Date.now() - started) / 1000;
      const longest = [
        await pair.sender.evaluate(() => window.longest),
        await pair.recipient.evaluate(() => window.longest),
      ];
      await expectAll(pair.recipient, { 'large.bin': file });
      return `${((large * MiB) / 1e6 / seconds).toFixed(1)} MB/s; peak memory ${peak.sender} / ${peak.receiver} MiB; longest task ${longest.map(Math.round).join(' / ')} ms`;
    });
  }

  await test('no console errors or policy violations', async () => {
    assert.deepEqual([...new Set(problems.filter((text) => !/WebSocket|\/signal/.test(text)))], []);
  });

  async function savedOrNone(tab) {
    return tab.evaluate(async () => {
      const root = await navigator.storage.getDirectory();
      const names = [];
      for await (const name of root.keys()) names.push(name);
      return Object.fromEntries(names.map((name) => [name, true]));
    });
  }
} finally {
  server.kill();
  await rm(work, { recursive: true, force: true }).catch(() => {});
  console.log(`\n${results.join('\n')}`);
}
