// Experiment runner. Usage:
//   node run.mjs --sender chrome|native|tauri --size 1024 [--source gen|file|tauri]
//     [--window 32] [--delay 0] [--kill-at 0.4] [--minimize]
//     [--folder [--crash-receiver-at 0.5]]   (real folder: click the button in the window)
// --size and --window are in MiB. Listens on 127.0.0.1 only.
import http from 'node:http';
import { spawn, execFileSync } from 'node:child_process';
import { readFile, rm, mkdir, appendFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import path from 'node:path';

const here = import.meta.dirname;
const args = {};
for (let i = 2; i < process.argv.length; i++) {
  const key = process.argv[i].slice(2);
  args[key] = process.argv[i + 1]?.startsWith('--') || i + 1 >= process.argv.length ? true : process.argv[++i];
}
const sender = args.sender || 'chrome';
const size = Number(args.size || 64);
const source = sender === 'tauri' ? 'tauri' : args.source || 'gen';
const WORK = process.env.POC_WORK || 'D:\\passage-poc';
const TARGET = process.env.CARGO_TARGET_DIR || 'D:\\passage-target';
const CHROME = process.env.CHROME || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PORT = 8787;

const peers = {}; // role -> deliver function
const queued = { sender: [], receiver: [] };
// Security test: alter the certificate fingerprint in transit.
//   --tamper answer (the sender must refuse) | offer (the browser must refuse) | remove
const tampered = [];
function tamper(to, msg) {
  const target = args.tamper === 'offer' ? 'offer' : 'answer';
  if (!args.tamper || msg.type !== target) return msg;
  const sdp = args.tamper === 'remove'
    ? msg.sdp.replace(/a=fingerprint:[^\r\n]*\r\n/g, '')
    : msg.sdp.replace(/(a=fingerprint:sha-256 )([0-9A-Fa-f])/g, (_, head, c) => head + (c === '0' ? '1' : '0'));
  tampered.push(sdp !== msg.sdp);
  return { ...msg, sdp };
}
function deliver(to, msg) {
  msg = tamper(to, msg);
  if (process.env.POC_DEBUG) console.error(`-> ${to}: ${msg.type} ${msg.session ?? ""} ${msg.candidate ? JSON.stringify(msg.candidate) : ""}`);
  if (peers[to]) peers[to](msg);
  else queued[to].push(msg);
}
function register(role, fn) {
  peers[role] = fn;
  for (const m of queued[role].splice(0)) fn(m);
}

let done, progress = { received: 0 }, killed = false;
const states = new Set(); // connection states the receiver reported
let opened = false;
const result = new Promise((resolve) => (done = resolve));
const types = { '.html': 'text/html', '.js': 'text/javascript' };

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  res.setHeader('Access-Control-Allow-Origin', '*');
  if (url.pathname === '/events') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
    res.write(':ok\n\n');
    register(url.searchParams.get('role'), (m) => res.write(`data: ${JSON.stringify(m)}\n\n`));
    return;
  }
  if (req.method === 'POST') {
    let body = '';
    for await (const part of req) body += part;
    res.end();
    const data = JSON.parse(body);
    if (url.pathname === '/send') deliver(url.searchParams.get('to'), data);
    else if (url.pathname === '/progress') onProgress(data);
    else if (url.pathname === '/result') done(data);
    return;
  }
  const name = url.pathname === '/hash-wasm.js'
    ? path.join(here, 'node_modules/hash-wasm/dist/blake3.umd.min.js')
    : path.join(here, 'web', path.basename(url.pathname));
  try {
    const file = await readFile(name);
    res.writeHead(200, { 'Content-Type': types[path.extname(name)], 'Cache-Control': 'no-store' });
    res.end(file);
  } catch {
    res.writeHead(404).end();
  }
});

const children = [];
function chrome(tag, page, headless = true) {
  const child = spawn(CHROME, [
    ...(headless ? ['--headless=new'] : []),
    `--user-data-dir=${path.join(WORK, tag)}`,
    '--no-first-run', '--no-default-browser-check', '--remote-debugging-port=0',
    page,
  ], { stdio: 'ignore' });
  children.push(child);
  return child;
}

function nativeSender() {
  const child = spawn(path.join(TARGET, 'release', 'native-sender.exe'), [], { stdio: ['pipe', 'pipe', 'inherit'] });
  children.push(child);
  createInterface({ input: child.stdout }).on('line', (line) => deliver('receiver', JSON.parse(line)));
  child.stdin.on('error', () => {});
  register('sender', (m) => child.stdin.write(JSON.stringify(m) + '\n'));
  return child;
}

function tauriSender() {
  const child = spawn(path.join(TARGET, 'release', 'tauri-sender.exe'), args.minimize ? ['--minimize'] : [], {
    stdio: ['ignore', 'inherit', 'inherit'],
    env: { ...process.env, WEBVIEW2_USER_DATA_FOLDER: path.join(WORK, 'webview2') },
  });
  children.push(child);
  return child;
}

const base = `http://127.0.0.1:${PORT}`;
const startSender = () => sender === 'native' ? nativeSender()
  : sender === 'tauri' ? tauriSender()
  : chrome('chrome-send', `${base}/sender.html?source=${source}`);
const killTree = (child) => {
  try { execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch {}
};

let senderProcess;
function onProgress(p) {
  progress = p;
  if (p.state) states.add(p.state);
  opened ||= Boolean(p.opened);
  // Imitate a browser crash partway, to see what is left in the folder.
  const crashAt = Number(args['crash-receiver-at'] || 0);
  if (crashAt && p.received >= crashAt * size * 1024 * 1024) {
    done({ ok: false, receiverCrashedAtBytes: p.received });
  }
  const killAt = Number(args['kill-at'] || 0);
  if (killAt && !killed && p.received >= killAt * size * 1024 * 1024) {
    killed = true;
    console.log(`killing the sender at ${(p.received / 1048576).toFixed(0)} MiB, restarting it`);
    delete peers.sender;
    killTree(senderProcess);
    setTimeout(() => (senderProcess = startSender()), 1000);
  }
}

// Private bytes of every process belonging to each side, once a second.
const peak = {};
const sampler = spawn('powershell', ['-NoProfile', '-Command', `
while ($true) {
  $p = Get-CimInstance Win32_Process
  $sum = { param($f) [long]($p | Where-Object $f | Measure-Object PrivatePageCount -Sum).Sum }
  $r = & $sum { $_.CommandLine -like '*passage-poc\\chrome-recv*' }
  $s = & $sum { $_.CommandLine -like '*passage-poc\\chrome-send*' -or $_.CommandLine -like '*passage-poc\\webview2*' -or $_.Name -eq 'native-sender.exe' -or $_.Name -eq 'tauri-sender.exe' }
  [Console]::Out.WriteLine("$r $s")
  Start-Sleep -Milliseconds 700
}`], { stdio: ['ignore', 'pipe', 'inherit'] });
createInterface({ input: sampler.stdout }).on('line', (line) => {
  const [receiver, send] = line.split(' ').map((n) => Math.round(Number(n) / 1048576));
  for (const [key, v] of [['receiver', receiver], ['sender', send]]) {
    if (!v) continue;
    peak[key] ??= { first: v, peak: v };
    peak[key].peak = Math.max(peak[key].peak, v);
  }
});

// Browsers can relaunch themselves, so also stop anything still using our test profiles.
const stopLeftovers = () => execFileSync('powershell', ['-NoProfile', '-Command',
  "Get-CimInstance Win32_Process | Where-Object { $_.Name -in 'chrome.exe','msedge.exe' -and $_.CommandLine -like '*passage-poc*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }"],
  { stdio: 'ignore' });

stopLeftovers();
await mkdir(WORK, { recursive: true });
await new Promise((r) => server.listen(PORT, '127.0.0.1', r));
const query = new URLSearchParams({ size, window: args.window ?? 32, delay: args.delay || 0, mode: args.folder ? 'folder' : 'opfs', sink: args['no-write'] ? 'none' : '' });
if (args.bench) {
  chrome('chrome-recv', `${base}/bench.html?size=${size}&msg=${args.msg || 64}`, !args.headed);
} else {
  chrome('chrome-recv', `${base}/receiver.html?${query}`, !(args.folder || args.headed));
  senderProcess = startSender();
}

const timeout = setTimeout(() => done({ error: 'timed out', progress }), Number(args.timeout || 900) * 1000);
const out = await result;
clearTimeout(timeout);
const report = { run: process.argv.slice(2).join(' '), at: new Date().toISOString(), ...out, memoryMiB: peak,
  ...(args.tamper && { tamperedMessages: tampered.filter(Boolean).length, channelOpened: opened, receiverStates: [...states] }) };
console.log(JSON.stringify(report, null, 2));
await appendFile(path.join(here, 'results.jsonl'), JSON.stringify(report) + '\n');

sampler.kill();
children.forEach(killTree);
stopLeftovers();
server.closeAllConnections();
server.close();
// Remove the test data this run created (throwaway browser profiles under WORK).
await new Promise((r) => setTimeout(r, 1500));
for (const dir of ['chrome-recv', 'chrome-send']) {
  await rm(path.join(WORK, dir), { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }).catch(() => {});
}
process.exit(out.ok ? 0 : 1);
