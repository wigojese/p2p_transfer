// The real Windows app sending to a real browser: the window is driven through WebView2's
// debugging port, files are picked by a debug-only setting (the Windows dialog cannot be
// driven), and the saved bytes are compared. BACKGROUND_AGENT.md section 7.
//   npm run test:desktop            (node e2e/desktop.mjs <word> runs matching cases only)
// Everything the app stores goes to a temporary folder. Only processes of the debug build
// are ever ended. Start-at-sign-in is not touched.
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { chromium } from 'playwright-core';
import { hashes, maker, MiB, privateFolder, saved } from './files.mjs';

const run = promisify(execFile);
const PORT = 4182;
const DEBUG_PORT = 9334;
const BASE = `http://localhost:${PORT}`;
const root = fileURLToPath(new URL('..', import.meta.url));
const exe = path.join(root, 'target', 'debug', 'passage-desktop.exe');
const work = await mkdtemp(path.join(process.env.E2E_WORK || tmpdir(), 'passage-desktop-'));
const make = maker(work);
const shots = process.env.E2E_SHOTS;
const results = [];
const problems = [];

const server = spawn(
  process.execPath,
  [`${root}node_modules/vite/bin/vite.js`, 'preview', '--port', String(PORT), '--strictPort'],
  { cwd: `${root}apps/web`, stdio: 'ignore' },
);

const powershell = async (script) =>
  (await run('powershell', ['-NoProfile', '-Command', script])).stdout.trim();

/** Process ids of the debug build, split into window and agent. */
async function running() {
  const out = await powershell(
    `Get-CimInstance Win32_Process -Filter "Name='passage-desktop.exe'" | Where-Object { $_.ExecutablePath -eq '${exe}' } | ForEach-Object { "$($_.ProcessId) $($_.CommandLine)" }`,
  );
  const lines = out ? out.split(/\r?\n/) : [];
  const ids = (agent) =>
    lines.filter((line) => line.includes('--agent') === agent).map((line) => parseInt(line));
  return { windows: ids(false), agents: ids(true) };
}

const kill = (pid) => run('taskkill', ['/PID', String(pid), '/T', '/F']).catch(() => {});

async function until(check, what, timeout = 30_000) {
  const deadline = Date.now() + timeout;
  while (!(await check())) {
    assert.ok(Date.now() < deadline, `never: ${what}`);
    await new Promise((done) => setTimeout(done, 250));
  }
}

let data;
let app;
/** Where "Choose where to save" will answer: the Windows dialog cannot be driven. */
let place = '';

/** Starts the window and returns its page. `pick` is what "Choose files" will return. */
async function openWindow(pick = []) {
  const child = spawn(exe, [], {
    env: {
      ...process.env,
      PASSAGE_DATA: data,
      PASSAGE_SITE: BASE,
      PASSAGE_TEST_PICK: pick.join(';'),
      PASSAGE_TEST_PLACE: place,
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${DEBUG_PORT}`,
      WEBVIEW2_USER_DATA_FOLDER: path.join(work, 'webview'),
    },
    stdio: 'ignore',
  });
  let browser;
  await until(async () => {
    browser = await chromium.connectOverCDP(`http://localhost:${DEBUG_PORT}`).catch(() => null);
    return browser?.contexts()[0]?.pages().length;
  }, 'the window opens');
  const page = browser.contexts()[0].pages()[0];
  page.on('console', (message) => {
    if (['error', 'warning'].includes(message.type())) problems.push(message.text());
  });
  page.on('pageerror', (error) => problems.push(error.message));
  await page.getByRole('button', { name: 'Settings' }).waitFor();
  await page.getByText('Starting…').waitFor({ state: 'hidden' });
  app = { child, browser, page };
  return page;
}

/** Closes the window as the close button does, and waits for its process to end. */
async function closeWindow() {
  const { child } = app;
  await powershell(`(Get-Process -Id ${child.pid}).CloseMainWindow() | Out-Null`);
  await until(() => child.exitCode !== null, 'the window closes');
}

const press = (tab, name) => tab.getByRole('button', { name, exact: true }).click();
const title = (tab, name, timeout = 30_000) =>
  tab.getByRole('heading', { level: 1, name, exact: true }).waitFor({ timeout });

async function shot(page, name) {
  if (!shots) return;
  await page.waitForTimeout(600);
  await page.screenshot({ path: path.join(shots, `app-${name}.png`) });
}

/** In the app: pick, and make a link. */
async function link(page, { askFirst = false } = {}) {
  await press(page, 'Choose files');
  await title(page, 'Ready to send');
  await press(page, 'Continue');
  if (!askFirst) await page.getByLabel('Ask me before sending').uncheck();
  await press(page, 'Create link');
  await page.waitForFunction(() => document.querySelector('input[readonly]')?.value);
  return page.getByLabel('Private link').inputValue();
}

const receivers = [];
async function receiver(url) {
  const profile = path.join(work, `receiver-${receivers.length}`);
  const context = await chromium.launchPersistentContext(profile, { channel: 'chrome' });
  receivers.push(context);
  await context.addInitScript(privateFolder);
  const tab = context.pages()[0];
  tab.on('pageerror', (error) => problems.push(error.message));
  await tab.goto(url);
  await press(tab, 'Connect');
  return tab;
}

async function accept(tab) {
  await tab
    .getByRole('heading', { level: 1, name: /wants to send you \d/ })
    .waitFor({ timeout: 30_000 });
  await press(tab, 'Accept');
  await press(tab, 'Choose a folder');
  await press(tab, 'Start receiving');
}

const under = (tab, percent) =>
  tab.waitForFunction(
    (least) =>
      Number(document.querySelector('[role=progressbar]')?.getAttribute('aria-valuenow')) >= least,
    percent,
    { timeout: 60_000, polling: 100 },
  );

const history = async () => JSON.parse(await readFile(path.join(data, 'history.json'), 'utf8'));

/** One of the example programs (a sender or receiver without a window), and what it says. */
const programs = [];
function example(name, args, env = {}) {
  const child = spawn(path.join(root, 'target', 'debug', 'examples', `${name}.exe`), args, {
    env: { ...process.env, ...env },
  });
  programs.push(child);
  const events = [];
  const waiting = [];
  createInterface({ input: child.stdout }).on('line', (line) => {
    events.push(JSON.parse(line));
    for (const wake of waiting.splice(0)) wake();
  });
  const next = async (type, within = 30_000) => {
    const deadline = Date.now() + within;
    for (;;) {
      const at = events.findIndex((event) => event.type === type);
      if (at >= 0) return events.splice(0, at + 1).at(-1);
      assert.ok(Date.now() < deadline, `the example never said "${type}"`);
      await new Promise((done) => {
        waiting.push(done);
        setTimeout(done, 200);
      });
    }
  };
  return { child, next, say: (line) => child.stdin.write(`${line}\n`) };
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

const only = process.argv[2];

async function test(name, body) {
  if (only && !name.includes(only)) return;
  data = path.join(work, `data-${results.length}`);
  const started = Date.now();
  try {
    const note = await body();
    results.push(`ok    ${name}${note ? ` (${note})` : ''} ${Date.now() - started} ms`);
  } catch (error) {
    results.push(`FAIL  ${name}: ${error.message.split('\n')[0]}`);
    process.exitCode = 1;
  } finally {
    await app?.browser.close().catch(() => {});
    app = undefined;
    const { windows, agents } = await running();
    for (const pid of [...windows, ...agents]) await kill(pid);
    for (const context of receivers.splice(0)) await context.close().catch(() => {});
    for (const child of programs.splice(0)) child.kill();
    console.log(results.at(-1));
  }
}

try {
  assert.deepEqual(await running(), { windows: [], agents: [] }, 'a debug build is already open');
  const big = await make('big.bin', 300 * MiB);
  const small = await make('notes.txt', 'ქართული');
  await make('Folder/inside/one.bin', 3 * MiB);
  const folder = path.join(work, 'source', 'Folder');
  const everything = {
    'big.bin': big,
    'notes.txt': small,
    'Folder/inside/one.bin': path.join(folder, 'inside', 'one.bin'),
  };
  const identical = async (tab) => {
    const found = await saved(tab);
    for (const [name, source] of Object.entries(everything)) {
      assert.equal(found[name], await hashes(source), `different or missing: ${name}`);
    }
  };
  const picked = [big, small, folder];

  for (const how of ['closed', 'killed']) {
    await test(`window ${how} mid-transfer: the agent finishes, bytes identical`, async () => {
      const page = await openWindow(picked);
      const url = await link(page);
      const to = await receiver(url);
      await accept(to);
      await under(to, 10);
      await title(page, 'Sending');
      await shot(page, 'sending');
      if (how === 'closed') await closeWindow();
      else await kill(app.child.pid);
      const at = Number(await to.locator('[role=progressbar]').getAttribute('aria-valuenow'));
      assert.ok(at < 90, `already at ${at}% when the window went`);
      assert.deepEqual((await running()).windows, []);
      assert.equal((await running()).agents.length, 1, 'the agent is running');
      await title(to, 'Saved to “in”', 180_000);
      await identical(to);

      const again = await openWindow();
      await press(again, 'Transfers');
      await again.getByText('Saved on their computer').waitFor();
      await shot(again, 'history');
      const [record] = await history();
      assert.equal(record.status, 'done');
      assert.equal(record.link, '');
      const text = await readFile(path.join(data, 'history.json'), 'utf8');
      const [, room, secret] = new URL(url).hash.slice(1).split('.');
      for (const value of [room, secret, work.replaceAll('\\', '\\\\')]) {
        assert.ok(!text.includes(value), 'a secret or path is in the history');
      }
      return `window gone at ${at}%`;
    });
  }

  await test('reopened window joins a running transfer; pause all and resume', async () => {
    const page = await openWindow(picked);
    const to = await receiver(await link(page));
    await accept(to);
    await under(to, 5);
    await closeWindow();
    const again = await openWindow();
    await press(again, 'Transfers (1)');
    await shot(again, 'list-active');
    await press(again, 'Open');
    await title(again, 'Sending');
    await shot(again, 'joined');
    await press(again, 'Transfers (1)');
    await press(again, 'Pause all');
    await title(to, 'Paused');
    await to.waitForTimeout(2000);
    const held = await to.locator('[role=progressbar]').getAttribute('aria-valuenow');
    await to.waitForTimeout(12_000);
    assert.equal(await to.locator('[role=progressbar]').getAttribute('aria-valuenow'), held);
    await press(again, 'Resume all');
    await title(to, 'Saved to “in”', 180_000);
    await identical(to);
  });

  await test('codes compared in the app, approved after reopening the window', async () => {
    const page = await openWindow([small]);
    const url = await link(page, { askFirst: true });
    await closeWindow();
    const to = await receiver(url);
    await title(to, 'Read this code to the sender');
    const theirs = (await to.locator('.flow-code').textContent()).replace(/\s/g, '');
    const again = await openWindow();
    await press(again, 'Transfers (1)');
    await press(again, 'Open');
    await title(again, 'Does their code match?');
    await shot(again, 'code');
    assert.equal((await again.locator('.flow-code').textContent()).replace(/\s/g, ''), theirs);
    await press(again, 'It matches, connect');
    await accept(to);
    await title(to, 'Saved to “in”', 60_000);
    await title(again, 'Saved on their computer');
  });

  await test('quit completely: recipient told, transfer kept as interrupted', async () => {
    const page = await openWindow([big]);
    const to = await receiver(await link(page));
    await accept(to);
    await under(to, 5);
    await press(page, 'Settings');
    await shot(page, 'settings');
    await press(page, 'Quit Passage completely');
    await page.locator('dialog').getByRole('button', { name: 'Quit' }).click();
    await title(to, 'The sender disconnected');
    await until(async () => {
      const { windows, agents } = await running();
      return !windows.length && !agents.length;
    }, 'everything ends');
    assert.equal((await history())[0].status, 'interrupted');
  });

  await test('agent killed mid-transfer: starts again, the page carries on, bytes identical', async () => {
    const page = await openWindow([big]);
    const url = await link(page);
    const to = await receiver(url);
    await accept(to);
    await under(to, 5);
    await closeWindow();
    for (const pid of (await running()).agents) await kill(pid);
    await to
      .getByRole('heading', { level: 1, name: 'Connection interrupted', exact: true })
      .waitFor({ timeout: 30_000 });
    // What was kept is on disk, and nothing in it can be read without Windows' help.
    const kept = path.join(data, 'transfers');
    const [file] = await readdir(kept);
    assert.ok(file.endsWith('.state'), file);
    const raw = (await readFile(path.join(kept, file))).toString('latin1');
    const [, room, secret] = new URL(url).hash.slice(1).split('.');
    for (const value of [room, secret, 'big.bin', work.replaceAll('\\', '\\\\'), work]) {
      assert.ok(!raw.includes(value), 'something readable is in the state file');
    }
    const again = await openWindow();
    await press(again, 'Transfers (1)');
    await again.getByText('Waiting for them to come back').waitFor();
    await title(to, 'Saved to “in”', 240_000);
    assert.equal((await saved(to))['big.bin'], await hashes(big), 'different bytes');
    await again.getByText('Saved on their computer').waitFor();
    assert.deepEqual(await readdir(kept), [], 'the state file was not deleted');
  });

  await test('background sending turned off: closing asks, then stops everything', async () => {
    const page = await openWindow([small]);
    await press(page, 'Settings');
    await page.getByRole('checkbox', { name: /Keep sending when this window closes/ }).uncheck();
    await press(page, 'New transfer');
    const url = await link(page);
    await powershell(`(Get-Process -Id ${app.child.pid}).CloseMainWindow() | Out-Null`);
    await title(page, 'Send them this link');
    await page.locator('dialog').getByRole('button', { name: 'Close and stop' }).click();
    await until(async () => {
      const { windows, agents } = await running();
      return !windows.length && !agents.length;
    }, 'everything ends');
    const to = await receiver(url);
    await title(to, 'The sender isn’t connected');
  });

  await test('only this program is let in to the agent', async () => {
    const page = await openWindow();
    const pipes = (await readdir('\\\\.\\pipe\\')).filter((name) =>
      name.startsWith('passage-agent-'),
    );
    assert.equal(pipes.length, 1);
    const heard = await new Promise((done) => {
      let bytes = 0;
      const stranger = net.connect(`\\\\.\\pipe\\${pipes[0]}`);
      stranger.on('data', (chunk) => (bytes += chunk.length));
      stranger.on('error', () => done(bytes));
      stranger.on('close', () => done(bytes));
      setTimeout(() => done(bytes), 3000);
    });
    assert.equal(heard, 0, 'another program was told something');
    await press(page, 'Transfers');
  });

  await test('a second agent steps aside; an idle one ends itself', async () => {
    await openWindow();
    const [first] = (await running()).agents;
    const second = spawn(exe, ['--agent'], {
      env: { ...process.env, PASSAGE_DATA: data, PASSAGE_SITE: BASE },
      stdio: 'ignore',
    });
    await until(() => second.exitCode !== null, 'the second agent ends');
    assert.deepEqual((await running()).agents, [first]);
    await closeWindow();
    const started = Date.now();
    await until(async () => !(await running()).agents.length, 'the idle agent ends', 60_000);
    return `after ${Math.round((Date.now() - started) / 1000)} s`;
  });

  // The app on the receiving side, against the example sender (a different program, so this
  // is the app's engine and the sending engine agreeing, on one computer).
  const received = async (page, sender, to, { nearby = false } = {}) => {
    const connected = await sender.next('connected');
    await title(page, 'Is this their code?');
    assert.equal(
      (await page.locator('.flow-code').textContent()).replace(/\s/g, ''),
      connected.code,
    );
    await shot(page, 'receive-code');
    sender.say('approve');
    const offer = page.getByRole('heading', { level: 1, name: /wants to send you/ });
    if (nearby) {
      // Nearby, the sender's approval alone shows nothing: this side confirms the code too.
      await page.waitForTimeout(1500);
      assert.equal(await offer.count(), 0, 'the offer appeared before the code was confirmed');
      await press(page, 'It matches');
    }
    await offer.waitFor({ timeout: 30_000 });
    await shot(page, 'receive-offer');
    await press(page, 'Choose where to save');
    await title(page, 'Receiving');
    await shot(page, 'receiving');
    await title(page, 'Saved', 120_000);
    await sender.next('saved');
    void nearby;
    void to;
  };
  const sources = async () => {
    const a = await make('give/a.txt', 'for the app');
    const b = await make('give/deep/b.bin', 5 * MiB + 11);
    return {
      dir: path.dirname(a),
      want: { 'give/a.txt': await sha(a), 'give/deep/b.bin': await sha(b) },
    };
  };

  await test('the app receives from a link: code compared, place chosen, bytes identical', async () => {
    const { dir, want } = await sources();
    place = path.join(work, `saved-${results.length}`);
    await mkdir(place, { recursive: true });
    const sender = example('send', [`ws://localhost:${PORT}/signal`, BASE, dir], {
      PASSAGE_FAULT: 'rate=1500000',
    });
    const { link: url } = await sender.next('link');
    const page = await openWindow();
    await press(page, 'Receive');
    await page.getByLabel('Private link').fill(url);
    await press(page, 'Connect');
    await received(page, sender, place);
    assert.deepEqual(await tree(place), want);
    await shot(page, 'received');
    const [record] = await history();
    assert.equal(record.receiving, true);
    assert.equal(record.status, 'done');
    const text = await readFile(path.join(data, 'history.json'), 'utf8');
    const [, room, secret] = new URL(url).hash.slice(1).split('.');
    for (const value of [room, secret, place.replaceAll('\\', '\\\\')]) {
      assert.ok(!text.includes(value), 'a secret or path is in the history');
    }
  });

  await test('the app receives from a device nearby, with no server: found, code, bytes identical', async () => {
    const { dir, want } = await sources();
    place = path.join(work, `saved-${results.length}`);
    await mkdir(place, { recursive: true });
    const sender = example('send', [`ws://localhost:${PORT}/signal`, BASE, '--lan', dir]);
    await sender.next('link');
    const page = await openWindow();
    await press(page, 'Receive');
    await page.getByText('A device on this network').waitFor({ timeout: 30_000 });
    await shot(page, 'nearby');
    await page.getByRole('button', { name: 'Receive', exact: true }).last().click();
    await received(page, sender, place, { nearby: true });
    assert.deepEqual(await tree(place), want);
  });

  await test('the app sends on this network only: a nearby receiver finds it, code, bytes identical', async () => {
    const { dir, want } = await sources();
    const page = await openWindow([dir]);
    await press(page, 'Choose files');
    await title(page, 'Ready to send');
    await press(page, 'Continue');
    await page.getByLabel('Send on this network only').check();
    await shot(page, 'who-nearby');
    await press(page, 'Create link');
    await title(page, 'Waiting for a device nearby');
    await shot(page, 'nearby-waiting');
    const to = path.join(work, `to-${results.length}`);
    await mkdir(to, { recursive: true });
    const here = example('receive', ['unused', 'nearby', to], {
      PASSAGE_LAN: '1',
      PASSAGE_NO_STUN: '1',
      PASSAGE_REQUIRE_CODE: '1',
    });
    const seen = await here.next('nearby');
    assert.equal(seen.found, true);
    const code = await here.next('code');
    await title(page, 'Does their code match?');
    assert.equal((await page.locator('.flow-code').textContent()).replace(/\s/g, ''), code.code);
    await press(page, 'It matches, connect');
    await here.next('offer');
    here.say('accept');
    await here.next('done', 120_000);
    await title(page, 'Saved on their computer');
    assert.deepEqual(await tree(to), want);
  });

  await test('no errors in the window or the recipient page', async () => {
    assert.deepEqual(problems, []);
  });
} finally {
  server.kill();
  await rm(work, { recursive: true, force: true }).catch(() => {});
  console.log(`\n${results.join('\n')}`);
}
