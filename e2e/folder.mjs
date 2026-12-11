// The real screens saving into a real folder. A person chooses the folder and allows it;
// everything else is automatic, and the saved bytes are compared on disk.
//   npm run build -w @passage/web && node e2e/folder.mjs [large file in MiB, default 1024]
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, open, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const PORT = 4179;
const BASE = `http://localhost:${PORT}`;
const MiB = 1 << 20;
const root = fileURLToPath(new URL('..', import.meta.url));
const large = Number(process.argv[2] || 1024);
const base = process.env.E2E_WORK || 'D:\\passage-poc';
const target = path.join(base, 'save-here');
await mkdir(base, { recursive: true });
const work = await mkdtemp(path.join(base, 'folder-'));
await rm(target, { recursive: true, force: true });
await mkdir(target, { recursive: true });
// Something already there, which must survive.
await writeFile(path.join(target, 'already here.txt'), 'mine');

async function make(name, content) {
  const file = path.join(work, 'source', ...name.split('/'));
  await mkdir(path.dirname(file), { recursive: true });
  if (typeof content !== 'number') await writeFile(file, content);
  else {
    const handle = await open(file, 'w');
    for (let left = content; left > 0; left -= 4 * MiB) {
      await handle.write(randomBytes(Math.min(left, 4 * MiB)));
    }
    await handle.close();
  }
  return file;
}
async function hash(file) {
  const digest = createHash('sha256');
  const handle = await open(file);
  for await (const part of handle.createReadStream()) digest.update(part);
  return digest.digest('hex');
}
async function tree(directory, prefix = '') {
  const found = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const name = prefix + entry.name;
    if (entry.isDirectory()) {
      found.push(...(await tree(path.join(directory, entry.name), `${name}/`)));
    } else found.push(name);
  }
  return found;
}

// Names a browser may refuse to create.
const RISKY = ['shortcut.lnk', 'app.local', 'desktop.ini', 'page.url', '~$draft.docx', 'tool.exe'];

const files = [
  await make('already here.txt', 'theirs'),
  await make('large.bin', large * MiB),
  await make('empty.txt', ''),
  await make('ქართული.txt', 'გამარჯობა'),
];
for (const name of RISKY) files.push(await make(name, `content of ${name}`));
await make('Folder/inside/one.bin', 3 * MiB);

const server = spawn(
  process.execPath,
  [`${root}node_modules/vite/bin/vite.js`, 'preview', '--port', String(PORT), '--strictPort'],
  { cwd: `${root}apps/web`, stdio: 'ignore' },
);
let sendContext, receiveContext;
try {
  for (let i = 0; i < 50; i++) {
    const up = await fetch(BASE).then(
      () => true,
      () => false,
    );
    if (up) break;
    await new Promise((done) => setTimeout(done, 200));
  }
  sendContext = await chromium.launchPersistentContext(path.join(work, 'send'), {
    channel: 'msedge',
  });
  receiveContext = await chromium.launchPersistentContext(path.join(work, 'receive'), {
    channel: 'chrome',
    headless: false,
  });
  // Keeps the chosen folder within reach of this script; the real picker still runs.
  await receiveContext.addInitScript(() => {
    const note = (text) => console.log(`folder: ${text}`);
    const pick = window.showDirectoryPicker.bind(window);
    window.showDirectoryPicker = async (options) => {
      note('picker opened');
      try {
        window.picked = await pick(options);
      } catch (error) {
        note(`picker ${error.name}: ${error.message}`);
        throw error;
      }
      note(`picked ${window.picked.name}`);
      return window.picked;
    };
    const get = window.FileSystemDirectoryHandle.prototype.getFileHandle;
    window.FileSystemDirectoryHandle.prototype.getFileHandle = async function (name, options) {
      try {
        return await get.call(this, name, options);
      } catch (error) {
        if (error.name !== 'NotFoundError') note(`${name}: ${error.name}: ${error.message}`);
        throw error;
      }
    };
  });
  const sender = sendContext.pages()[0];
  const recipient = receiveContext.pages()[0];
  recipient.on('console', (message) => {
    if (message.text().startsWith('folder:')) console.log(message.text());
  });
  const press = (tab, name) => tab.getByRole('button', { name, exact: true }).click();

  await sender.goto(`${BASE}/send`);
  await sender
    .locator('input[type=file]:not([multiple])')
    .setInputFiles(path.join(work, 'source', 'Folder'));
  await sender.locator('input[multiple]').setInputFiles(files);
  await press(sender, 'Continue');
  await sender.getByRole('checkbox').uncheck();
  await press(sender, 'Create link');
  await sender.waitForFunction(() => document.querySelector('input[readonly]')?.value);
  await recipient.goto(await sender.getByLabel('Private link').inputValue());
  await press(recipient, 'Connect');
  await press(recipient, 'Accept');
  console.log(`Waiting for a person to choose ${target}`);
  await press(recipient, 'Choose a folder');
  await recipient
    .getByRole('button', { name: 'Start receiving' })
    .waitFor({ timeout: 15 * 60_000 });

  const refused = await recipient.evaluate(async (names) => {
    const out = {};
    for (const name of names) {
      const probe = `probe-${name}`;
      for (const candidate of [name, probe]) {
        try {
          await window.picked.getFileHandle(candidate, { create: true });
          await window.picked.removeEntry(candidate);
          out[candidate] = 'created';
        } catch (error) {
          out[candidate] = error.name;
        }
        if (candidate === name && out[candidate] === 'created') break;
      }
    }
    return { folder: window.picked.name, out };
  }, RISKY);
  console.log(JSON.stringify(refused));
  assert.equal(refused.folder, 'save-here', 'a different folder was chosen');

  await press(recipient, 'Start receiving');
  const started = Date.now();
  let closing = 0;
  recipient
    .getByRole('heading', { name: 'Saving to your folder' })
    .waitFor({ timeout: 0 })
    .then(() => (closing = Date.now()))
    .catch(() => {});
  const heading = recipient.getByRole('heading', {
    level: 1,
    name: /^(Saved to|Finished, with|Can’t write|Not enough|The transfer was|Connection lost|A file didn)/,
  });
  await heading.waitFor({ timeout: 20 * 60_000 });
  const ending = await heading.textContent();
  const seconds = (Date.now() - started) / 1000;
  const missing = await recipient.locator('li', { hasText: 'Not saved:' }).allTextContents();
  console.log(
    JSON.stringify({
      ending,
      missing,
      seconds,
      finishingSeconds: closing ? (Date.now() - closing) / 1000 : null,
    }),
  );

  const found = await tree(target);
  console.log(JSON.stringify(found));
  assert.equal(await readFile(path.join(target, 'already here.txt'), 'utf8'), 'mine');
  const left = missing.map((line) => line.replace('Not saved: ', ''));
  for (const source of [...files, path.join(work, 'source', 'Folder', 'inside', 'one.bin')]) {
    const relative = path.relative(path.join(work, 'source'), source).replaceAll('\\', '/');
    if (left.includes(relative)) continue;
    const name = relative === 'already here.txt' ? 'already here (2).txt' : relative;
    assert.ok(found.includes(name), `missing on disk: ${name}`);
    assert.equal(await hash(path.join(target, name)), await hash(source), `different: ${name}`);
  }
  assert.ok(!found.some((name) => name.endsWith('.crswap')), 'a temporary file was left');
  assert.ok((await stat(path.join(target, 'large.bin'))).size === large * MiB);
  console.log('ok    saved to a real folder, every saved file identical on disk');
} finally {
  await sendContext?.close().catch(() => {});
  await receiveContext?.close().catch(() => {});
  server.kill();
  await rm(work, { recursive: true, force: true }).catch(() => {});
}
