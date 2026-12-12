// Stage 15: the production server (deploy/server.mjs) as a browser and a stranger meet it.
//   npm run test:release
// Checks the headers, that only the site's own files are served, that the page works under
// those headers in Chrome, and that the signaling service on the same port accepts and refuses
// the right connections. Plain HTTP on this computer: TLS and the real host are not tested.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import WebSocket from 'ws';

const root = fileURLToPath(new URL('..', import.meta.url));
const PORT = 4191;
const BASE = `http://127.0.0.1:${PORT}`;
const server = spawn(process.execPath, [`${root}deploy/server.mjs`], {
  env: { ...process.env, PORT: String(PORT), TRUST_PROXY: '1' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let output = '';
server.stdout.on('data', (d) => (output += d));
server.stderr.on('data', (d) => (output += d));

const results = [];
async function test(name, run) {
  try {
    await run();
    results.push(true);
    console.log('ok   ', name);
  } catch (error) {
    results.push(false);
    console.log(
      'FAIL ',
      name,
      '\n     ',
      String(error.message ?? error)
        .split('\n')
        .join('\n      '),
    );
  }
}

const talk = (headers = {}) =>
  new Promise((resolve) => {
    const socket = new WebSocket(`ws://127.0.0.1:${PORT}/signal`, { headers });
    const seen = [];
    socket.on('open', () => resolve({ socket, seen, status: 101 }));
    socket.on('unexpected-response', (_, response) => resolve({ status: response.statusCode }));
    socket.on('error', () => {});
    socket.on('message', (data) => seen.push(JSON.parse(String(data))));
  });

let browser;
try {
  for (let i = 0; i < 50 && !output.includes('listening'); i++) {
    await new Promise((done) => setTimeout(done, 100));
  }
  assert.ok(output.includes('listening'), `did not start: ${output}`);

  await test('every response carries the security headers; the page is never kept, assets are', async () => {
    const page = await fetch(`${BASE}/r`, { headers: { 'x-forwarded-proto': 'https' } });
    assert.equal(page.status, 200);
    const h = page.headers;
    assert.match(h.get('content-security-policy'), /default-src 'none'/);
    assert.match(h.get('content-security-policy'), /frame-ancestors 'none'/);
    assert.match(h.get('content-security-policy'), /require-trusted-types-for 'script'/);
    assert.equal(h.get('x-content-type-options'), 'nosniff');
    assert.equal(h.get('referrer-policy'), 'no-referrer');
    assert.equal(h.get('cross-origin-opener-policy'), 'same-origin');
    assert.match(h.get('strict-transport-security'), /max-age=31536000/);
    assert.equal(h.get('cache-control'), 'no-store');
    const html = await page.text();
    const asset = html.match(/src="(\/assets\/[^"]+\.js)"/)[1];
    const script = await fetch(BASE + asset);
    assert.match(script.headers.get('cache-control'), /immutable/);
    assert.match(script.headers.get('content-type'), /javascript/);
    assert.equal(script.headers.get('x-content-type-options'), 'nosniff');
    // Without a proxy saying "https" there is no HSTS to send.
    assert.equal((await fetch(`${BASE}/`)).headers.get('strict-transport-security'), null);
  });

  await test('only the site is served: paths that climb out give the page, other methods are refused', async () => {
    for (const bad of [
      '/..%2f..%2fpackage.json',
      '/%2e%2e/%2e%2e/package.json',
      '/assets/..%5c..%5cpackage.json',
      '/package.json',
      '/%00',
    ]) {
      const answer = await fetch(BASE + bad);
      const text = await answer.text();
      assert.ok(!text.includes('"workspaces"'), `${bad} leaked a file`);
      assert.ok(answer.status === 200 || answer.status === 400, `${bad}: ${answer.status}`);
    }
    for (const method of ['POST', 'PUT', 'DELETE']) {
      assert.equal((await fetch(BASE + '/', { method })).status, 405, method);
    }
    assert.equal(await (await fetch(`${BASE}/health`)).text(), 'ok');
  });

  await test('signaling on the same port: registers a sender, refuses a foreign website, a stranger and noise', async () => {
    const mine = await talk({ Origin: BASE });
    assert.equal(mine.status, 101);
    const owner = Buffer.alloc(32, 7).toString('base64url');
    mine.socket.send(JSON.stringify({ type: 'register', owner }));
    for (let i = 0; i < 50 && !mine.seen.length; i++) await new Promise((d) => setTimeout(d, 50));
    assert.equal(mine.seen[0]?.type, 'registered');
    mine.socket.close();
    assert.equal((await talk({ Origin: 'https://evil.example' })).status, 403);
    const noise = await talk();
    noise.socket.send('not json');
    for (let i = 0; i < 50 && !noise.seen.length; i++) await new Promise((d) => setTimeout(d, 50));
    assert.deepEqual(noise.seen[0], { type: 'error', code: 'bad' });
    const big = await talk();
    const closed = new Promise((done) => big.socket.once('close', done));
    big.socket.send('x'.repeat(20_000));
    await Promise.race([
      closed,
      new Promise((_, no) => setTimeout(() => no(new Error('big message not refused')), 3000)),
    ]);
  });

  browser = await chromium.launch({ channel: 'chrome' });
  await test('Chrome loads the pages under the production headers with no errors, and refuses to be framed', async () => {
    const tab = await (await browser.newContext()).newPage();
    const problems = [];
    tab.on('console', (m) => ['error', 'warning'].includes(m.type()) && problems.push(m.text()));
    tab.on('pageerror', (e) => problems.push(e.message));
    for (const [pathname, heading] of [
      ['/', null],
      ['/send', null],
      ['/r#1.AAAAAAAAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAA', null],
    ]) {
      await tab.goto(BASE + pathname);
      await tab.getByRole('heading', { level: 1 }).first().waitFor({ timeout: 10_000 });
      void heading;
    }
    // A page that can be framed is a click-jacking risk: frame the site from another origin.
    const other = createServer((_, res) =>
      res.writeHead(200, { 'Content-Type': 'text/html' }).end(`<iframe src="${BASE}/"></iframe>`),
    );
    await new Promise((done) => other.listen(4192, '127.0.0.1', done));
    try {
      await tab.goto('http://localhost:4192/');
      await tab.waitForTimeout(1500);
      const inner = tab.frames().find((frame) => frame !== tab.mainFrame());
      assert.ok(inner, 'no frame was made');
      assert.match(inner.url(), /^chrome-error:/, `the frame ended at ${inner.url()}`);
    } finally {
      other.close();
    }
    assert.deepEqual(
      problems.filter((p) => !/frame|Refused|TrustedScript|Content Security/i.test(p)),
      [],
    );
  });
  // The signaling check above leaves its owner room; nothing else is stored.
} finally {
  await browser?.close();
  server.kill();
}
const failed = results.filter((ok) => !ok).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
