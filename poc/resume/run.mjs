// Experiment: can a download continue after the receiving page is closed partway?
//   node run.mjs                 visible Chrome, a real folder (needs a few clicks)
//   node run.mjs --opfs          unattended rehearsal in the browser's private storage
//   node run.mjs --edge          the same in Edge (only --cases reload,tab works: Edge
//                                hands over to another process, which this cannot close)
// Options: --size 512 (MiB), --cases reload,tab,window,kill
// Pass: at least 90% of what was written before closing is verified and reused,
// and the finished file matches byte for byte.
import http from 'node:http';
import { spawn, execFileSync } from 'node:child_process';
import { appendFile, mkdir, open, readdir, readFile, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { chromium } from 'playwright-core';

const args = process.argv.slice(2);
const option = (name, fallback) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback);
const opfs = args.includes('--opfs');
const edge = args.includes('--edge');
const blocks = Number(option('--size', '512'));
const cases = option('--cases', 'reload,tab,window,kill').split(',');
const WORK = 'D:\\passage-poc\\resume';
const FOLDER = path.join(WORK, 'folder');
const PROFILE = path.join(WORK, edge ? 'edge-profile' : 'chrome-profile');
const EXE = edge
  ? 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
  : 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const URL = `http://127.0.0.1:8788/${opfs ? '?opfs' : ''}`;
const MiB = 1 << 20;

const server = http.createServer(async (_, response) => {
  response.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' });
  response.end(await readFile(path.join(import.meta.dirname, 'page.html')));
});
await new Promise((ok) => server.listen(8788, '127.0.0.1', ok));

let child, browser, context, page;
async function launch() {
  child = spawn(
    EXE,
    [
      `--user-data-dir=${PROFILE}`,
      '--remote-debugging-port=9444',
      '--no-first-run',
      '--no-default-browser-check',
      ...(opfs ? ['--headless=new'] : []),
      'about:blank',
    ],
    { stdio: 'ignore' },
  );
  for (let i = 0; ; i++) {
    try {
      browser = await chromium.connectOverCDP('http://127.0.0.1:9444');
      break;
    } catch (error) {
      if (i > 50) throw error;
      await sleep(200);
    }
  }
  context = browser.contexts()[0];
}
const exited = () => child.exitCode !== null || child.signalCode !== null;
async function waitExit() {
  for (let i = 0; i < 100 && !exited(); i++) await sleep(100);
  return exited();
}
async function newPage() {
  page = await context.newPage();
  await page.goto(URL);
}
async function ready() {
  await page.bringToFront();
  return page.evaluate(() => window.ready());
}
async function disk() {
  if (opfs) return 'private storage (not visible)';
  const names = await readdir(FOLDER);
  return Promise.all(names.map(async (name) => `${name}: ${(await stat(path.join(FOLDER, name))).size}`));
}

// Closes the page the way each case says, and reports how it went.
async function close(how) {
  if (how === 'reload') {
    await page.reload();
    return 'reloaded';
  }
  if (how === 'tab') {
    // The same as the tab's close button; the browser stays open on its other tab.
    await page.close({ runBeforeUnload: true });
    return 'tab closed';
  }
  if (how === 'window' && !opfs) {
    // Without /F this asks the window to close, like its close button.
    execFileSync('taskkill', ['/PID', String(child.pid)], { stdio: 'ignore' });
  } else if (how === 'window') {
    const session = await browser.newBrowserCDPSession();
    await session.send('Browser.close').catch(() => {});
  } else {
    execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
  }
  if (!(await waitExit())) throw new Error(`the browser did not exit after "${how}"`);
  return how === 'window' ? 'browser closed normally' : 'browser process killed';
}

async function matches(name) {
  if (opfs) return page.evaluate(([n, b]) => window.check(n, b), [name, blocks]);
  const file = await open(path.join(FOLDER, name));
  try {
    if ((await file.stat()).size !== blocks * MiB) return false;
    const got = Buffer.alloc(MiB);
    const want = new Uint32Array(MiB / 4);
    for (let b = 0; b < blocks; b++) {
      for (let i = 0; i < want.length; i++) want[i] = Math.imul(b + 1, 2654435761) + i;
      await file.read(got, 0, MiB, b * MiB);
      if (!got.equals(Buffer.from(want.buffer))) return false;
    }
    return true;
  } finally {
    await file.close();
  }
}

const record = async (entry) => {
  console.log(JSON.stringify(entry));
  await appendFile(
    path.join(import.meta.dirname, 'results.jsonl'),
    JSON.stringify({ at: new Date().toISOString(), browser: edge ? 'Edge' : 'Chrome', place: opfs ? 'private' : 'folder', ...entry }) + '\n',
  );
};

await rm(PROFILE, { recursive: true, force: true });
await rm(FOLDER, { recursive: true, force: true });
await mkdir(FOLDER, { recursive: true });
try {
  await launch();
  await newPage();
  await record({ browserVersion: browser.version() });
  if (!opfs) {
    const session = await context.newCDPSession(page);
    const data = { items: [], files: [FOLDER], dragOperationsMask: 1 };
    for (const type of ['dragEnter', 'dragOver', 'drop'])
      await session.send('Input.dispatchDragEvent', { type, x: 200, y: 200, data });
    await page.waitForFunction(() => window.dropped);
  }

  for (const how of cases) {
    const name = `case-${how}.bin`;
    const first = await ready();
    page.evaluate(([n, b]) => window.begin(n, b), [name, blocks]).catch(() => {});
    await page.waitForFunction((half) => window.written >= half, blocks / 2, { polling: 50, timeout: 0 });
    const writtenBeforeClose = await page.evaluate(() => window.written);
    const closed = await close(how);
    await sleep(500);
    const diskAtOnce = await disk();
    await sleep(10000);
    const diskLater = await disk();

    if (how === 'window' || how === 'kill') await launch();
    if (how !== 'reload') await newPage();
    const again = await ready();
    const result = await page.evaluate(([n, b]) => window.resume(n, b), [name, blocks]);
    const identical = await matches(name);
    await record({
      case: how,
      sizeMiB: blocks,
      closed,
      writtenBeforeClose,
      diskAtOnce,
      diskLater,
      permissionOnReturn: again.before,
      clickNeeded: again.clicked,
      firstClickNeeded: first.clicked,
      ...result,
      identical,
      pass: identical && result.verified >= 0.9 * writtenBeforeClose,
    });
    await page.evaluate((n) => window.remove(n), name);
    for (const entry of await page.evaluate(() => window.list()))
      await page.evaluate((n) => window.remove(n), entry.name);
  }

  await ready();
  const joined = await page.evaluate(([b]) => window.parts('joined.bin', b, 64), [blocks]);
  await record({ case: 'pieces', sizeMiB: blocks, ...joined, identical: await matches('joined.bin') });
  await page.evaluate(() => window.remove('joined.bin'));
} finally {
  try {
    if (child && !exited()) execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
  } catch {}
  server.close();
  await sleep(1000);
  await rm(PROFILE, { recursive: true, force: true }).catch(() => {});
  await rm(FOLDER, { recursive: true, force: true }).catch(() => {});
}
process.exit(0);
