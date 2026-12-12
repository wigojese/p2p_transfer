// The production server: the built website and the signaling service in one process.
//   npm run build -w @passage/web && node deploy/server.mjs
// Settings come from environment variables; see docs/release/CONFIGURATION.md.
// It speaks plain HTTP. Put a proxy that ends TLS in front of it (see HOSTING.md); it logs nothing
// about requests, and keeps no data on disk.
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { attachSignaling } from '../services/signaling/src/attach.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const site = path.resolve(process.env.SITE_DIR ?? `${root}apps/web/dist`);
const port = Number(process.env.PORT ?? 8787);
const host = process.env.HOST ?? '127.0.0.1';
const origins = process.env.ORIGINS?.split(',').filter(Boolean);
const trustProxy = process.env.TRUST_PROXY === '1';

// The page's own policy is in its <meta> tag; as a header it can also forbid being framed.
const policy = (html) =>
  html
    .match(/http-equiv="Content-Security-Policy" content="([^"]+)"/)?.[1]
    .replaceAll('&#39;', "'");

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
};

const BASE_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), serial=()',
};

const index = await readFile(`${site}/index.html`, 'utf8');
const csp = policy(index);
if (!csp) throw new Error('the built page has no security policy: build it with `npm run build`');

const server = createServer(async (request, response) => {
  const secure = request.headers['x-forwarded-proto'] === 'https' && trustProxy;
  const headers = {
    ...BASE_HEADERS,
    'Content-Security-Policy': `${csp}; frame-ancestors 'none'`,
    ...(secure ? { 'Strict-Transport-Security': 'max-age=31536000' } : {}),
  };
  const url = new URL(request.url ?? '/', 'http://localhost');
  if (url.pathname === '/health') return response.writeHead(200, headers).end('ok');
  if (!['GET', 'HEAD'].includes(request.method ?? '')) {
    return response.writeHead(405, { ...headers, Allow: 'GET, HEAD' }).end();
  }
  // Only files inside the site folder; everything that is not a file is the page itself.
  let file = path.join(site, path.normalize(decodeURIComponent(url.pathname)));
  let asset = file.startsWith(site + path.sep) && (await stat(file).catch(() => null))?.isFile();
  if (!asset) file = `${site}/index.html`;
  const type = TYPES[path.extname(file)] ?? 'application/octet-stream';
  // Built file names carry a hash, so they never change; the page must always be fetched fresh
  // and never kept, because its address can hold an invitation.
  const cache = file.includes(`${path.sep}assets${path.sep}`)
    ? 'public, max-age=31536000, immutable'
    : 'no-store';
  const body = await readFile(file).catch(() => null);
  if (!body) return response.writeHead(404, headers).end();
  response.writeHead(200, { ...headers, 'Content-Type': type, 'Cache-Control': cache });
  response.end(request.method === 'HEAD' ? undefined : body);
});

attachSignaling(server, { origins, trustProxy });
server.listen(port, host, () => console.log(`passage listening on ${host}:${port}`));
for (const signal of ['SIGINT', 'SIGTERM'])
  process.on(signal, () => server.close(() => process.exit(0)));
