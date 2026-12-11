// Connection tests with two real browsers against the production build.
//   npm run test:connect
// Uses the installed Chrome (sender) and Edge (recipient), both headless, on this computer.
// That proves the handshake, not that two networks can reach each other.
// The browsers ask the public address helper (STUN) for this computer's address, as the
// product does.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const PORT = 4175;
const BASE = `http://localhost:${PORT}`;
const root = fileURLToPath(new URL('..', import.meta.url));
const sample = fileURLToPath(new URL('./connect.mjs', import.meta.url));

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
let chrome;
let edge;

// Records every peer connection so that its settings and candidates can be checked.
const watchPeers = () => {
  const Real = window.RTCPeerConnection;
  window.peers = [];
  window.RTCPeerConnection = class extends Real {
    constructor(config) {
      super(config);
      window.peers.push({ config, pc: this });
    }
  };
};

async function page(browser, init) {
  const context = await browser.newContext();
  await context.addInitScript(watchPeers);
  if (init) await context.addInitScript(init);
  const tab = await context.newPage();
  tab.sockets = [];
  tab.on('websocket', (socket) => tab.sockets.push(socket.url()));
  tab.on('console', (message) => {
    if (['error', 'warning'].includes(message.type())) problems.push(message.text());
  });
  tab.on('pageerror', (error) => problems.push(error.message));
  return tab;
}

const press = (tab, name) => tab.getByRole('button', { name, exact: true }).click();
const title = (tab, name, timeout = 15_000) =>
  tab.getByRole('heading', { level: 1, name, exact: true }).waitFor({ timeout });

/** A sender who has a link and is waiting. */
async function sender({ askFirst = true, init, before } = {}) {
  const tab = await page(chrome, init);
  if (before) await before(tab);
  await tab.goto(`${BASE}/send`);
  await tab.locator('input[multiple]').setInputFiles(sample);
  await press(tab, 'Continue');
  if (!askFirst) await tab.getByRole('checkbox').uncheck();
  await press(tab, 'Create link');
  const field = tab.getByLabel('Private link');
  await tab.waitForFunction(() => document.querySelector('input[readonly]')?.value);
  tab.link = await field.inputValue();
  const [, room, secret] = new URL(tab.link).hash.slice(1).split('.');
  secrets.push(room, secret);
  return tab;
}

/** A recipient who has opened the link and not yet pressed anything. */
async function recipient(link, init) {
  const tab = await page(edge, init);
  await tab.goto(link);
  await title(tab, 'Someone wants to send you files');
  return tab;
}

// Once approved, the recipient is shown what is offered (e2e/transfer.mjs goes on from there).
const listed = (tab) =>
  tab.getByRole('heading', { level: 1, name: /^Someone wants to send you \d/ }).waitFor();

const code = async (tab) => (await tab.locator('.flow-code').textContent()).trim();

async function connected(from, to) {
  await press(to, 'Connect');
  await title(from, 'Does their code match?');
  await title(to, 'Read this code to the sender');
  const [mine, theirs] = [await code(from), await code(to)];
  assert.match(mine, /^\d{3} \d{3}$/);
  assert.equal(mine, theirs, 'the two codes');
  return mine;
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
    for (const browser of [chrome, edge]) {
      for (const context of browser.contexts()) await context.close();
    }
  }
}

try {
  for (let i = 0; i < 50; i++) {
    if (
      await fetch(BASE).then(
        () => true,
        () => false,
      )
    )
      break;
    await new Promise((done) => setTimeout(done, 200));
  }
  chrome = await chromium.launch({ channel: 'chrome' });
  edge = await chromium.launch({ channel: 'msedge' });
  console.log(`Chrome ${chrome.version()}, Edge ${edge.version()}`);

  await test('codes match, sender approves, both connected', async () => {
    const from = await sender();
    const to = await recipient(from.link);
    assert.equal(to.sockets.length, 0, 'no server contact before Connect');
    assert.equal(new URL(to.url()).hash, '', 'secret left in the address bar');
    await connected(from, to);
    // Nothing about the files may have crossed.
    assert.ok(!(await to.content()).includes('connect.mjs'));
    await press(from, 'It matches, connect');
    await title(from, 'Connected');
    await listed(to);
    await to.locator('.flow-connection summary', { hasText: 'connection' }).waitFor();
    const route = await to.locator('.flow-connection summary').textContent();
    const facts = await from.evaluate(async () => {
      const { config, pc } = window.peers.at(-1);
      const kinds = new Set();
      (await pc.getStats()).forEach(
        (s) => s.type === 'local-candidate' && kinds.add(s.candidateType),
      );
      return { urls: config.iceServers.flatMap((s) => s.urls), kinds: [...kinds] };
    });
    assert.deepEqual(facts.urls, ['stun:stun.cloudflare.com:3478']);
    assert.equal(route, 'Local network connection, encrypted', 'one computer is local');
    // Still connected after a few heartbeats.
    await from.waitForTimeout(12_000);
    await title(from, 'Connected');
    await listed(to);
    // Leaving is noticed by the other side.
    await from.close({ runBeforeUnload: false });
    await title(to, 'The sender disconnected');
    return `${route}; candidates ${facts.kinds.join('/')}`;
  });

  await test('approval off: connected without a code; recipient leaving is noticed', async () => {
    const from = await sender({ askFirst: false });
    const to = await recipient(from.link);
    await press(to, 'Connect');
    await listed(to);
    await title(from, 'Connected');
    await press(to, 'Decline');
    await title(to, 'You declined');
    await title(from, 'They declined');
  });

  await test('codes differ: nothing approved, link dead', async () => {
    const from = await sender();
    const to = await recipient(from.link);
    await connected(from, to);
    await press(from, 'It doesn’t match');
    await title(from, 'Nothing was sent');
    await title(to, 'The sender didn’t approve');
    const again = await recipient(from.link);
    await press(again, 'Connect');
    await title(again, 'The sender withdrew this link');
  });

  await test('a second recipient is told the link is in use', async () => {
    const from = await sender();
    const first = await recipient(from.link);
    await connected(from, first);
    const second = await recipient(from.link);
    await press(second, 'Connect');
    await title(second, 'This link is already in use');
    await title(from, 'Does their code match?');
    await press(from, 'It matches, connect');
    await listed(first);
    const third = await recipient(from.link);
    await press(third, 'Connect');
    await title(third, 'This link is already in use');
  });

  await test('a recipient who gives up leaves the link waiting again', async () => {
    const from = await sender();
    const first = await recipient(from.link);
    await connected(from, first);
    await first.close({ runBeforeUnload: true });
    await title(from, 'Keep this tab open');
    const second = await recipient(from.link);
    await connected(from, second);
  });

  await test('revoked link', async () => {
    const from = await sender();
    await press(from, 'Revoke link');
    await from.locator('dialog').getByRole('button', { name: 'Revoke link' }).click();
    await title(from, 'Link revoked');
    const to = await recipient(from.link);
    await press(to, 'Connect');
    await title(to, 'The sender withdrew this link');
  });

  await test('expired after 24 hours (browser clock moved)', async () => {
    const from = await sender({ before: (tab) => tab.clock.install() });
    await from.clock.fastForward('24:00:01');
    await title(from, 'This link expired');
  });

  await test('sender gone', async () => {
    const from = await sender();
    const link = from.link;
    await from.context().close();
    const to = await recipient(link);
    await press(to, 'Connect');
    await title(to, 'The sender isn’t connected');
  });

  await test('altered secret: the sender stays silent', async () => {
    const from = await sender();
    const wrong =
      from.link.slice(0, -2) + (from.link.at(-2) === 'A' ? 'B' : 'A') + from.link.at(-1);
    const to = await recipient(wrong);
    await press(to, 'Connect');
    await title(to, 'The sender isn’t connected', 25_000);
    assert.equal(await from.evaluate(() => window.peers.length), 0, 'sender started a connection');
  });

  await test('signaling server unreachable', async () => {
    const tab = await page(chrome);
    await tab.routeWebSocket(/\/signal$/, (socket) => socket.close());
    await tab.goto(`${BASE}/send`);
    await tab.locator('input[multiple]').setInputFiles(sample);
    await press(tab, 'Continue');
    await press(tab, 'Create link');
    await title(tab, 'Can’t reach our connection server');
  });

  await test('no direct path (addresses withheld on purpose)', async () => {
    const withhold = () => {
      window.RTCPeerConnection.prototype.addIceCandidate = async () => {};
    };
    const from = await sender({ init: withhold });
    const to = await recipient(from.link, withhold);
    await press(to, 'Connect');
    await title(to, 'A direct connection isn’t possible here', 45_000);
  });

  await test('a reload keeps the invitation in that tab only', async () => {
    const from = await sender();
    const to = await recipient(from.link);
    await to.reload();
    await title(to, 'Someone wants to send you files');
    await connected(from, to);
  });

  await test('nothing secret in the server output', async () => {
    assert.ok(secrets.length >= 16);
    for (const value of secrets) assert.ok(!output.includes(value), 'secret in output');
    return `${output.trim().split('\n').length} lines of output`;
  });

  await test('no console errors or policy violations', async () => {
    // The unreachable-server and withheld-address cases fail on purpose.
    const unexpected = problems.filter((text) => !/WebSocket|\/signal/.test(text));
    assert.deepEqual(unexpected, []);
  });
} finally {
  await chrome?.close();
  await edge?.close();
  server.kill();
  console.log(results.join('\n'));
}
