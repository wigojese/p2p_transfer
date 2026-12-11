// The Windows app's connection code (webrtc-rs) talking to real browser recipients
// through the real signaling server.
//   npm run test:native
// One computer only: this proves the two implementations agree, not that two networks
// can reach each other. Both sides ask the public address helper (STUN), as the product does.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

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
    const deadline = Date.now() + 20_000;
    while (!events.length) {
      assert.ok(Date.now() < deadline, `native sender never reported "${type}"`);
      await new Promise((done) => {
        wake = done;
        setTimeout(done, 200);
      });
    }
    const event = events.shift();
    assert.equal(event.type, type, 'native event');
    return event;
  };
  const say = (command) => child.stdin.write(`${command}\n`);
  const { link } = await next('link');
  const [, room, secret] = new URL(link).hash.slice(1).split('.');
  secrets.push(room, secret);
  return { link, next, say, exited };
}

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
    await from.next('left');
  });

  await test('revoked link', async () => {
    const from = await native();
    from.say('revoke');
    const to = await recipient('Edge', from.link);
    await press(to, 'Connect');
    await title(to, 'The sender withdrew this link');
  });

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
  console.log(results.join('\n'));
}
