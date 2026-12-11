// "Continue later" saving: pieces that are joined at the end. The screens do not offer it
// yet, so this loads the module itself from the development server.
//   node e2e/pieces.mjs [size in MiB, default 4608] [piece in MiB, default 1024]
// Uses the browser's private storage; needs twice the size free in the work folder.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const PORT = 4178;
const root = fileURLToPath(new URL('..', import.meta.url));
const [size = 4608, piece = 1024] = process.argv.slice(2).map(Number);
const server = spawn(
  process.execPath,
  [`${root}node_modules/vite/bin/vite.js`, '--port', String(PORT), '--strictPort'],
  { cwd: `${root}apps/web`, stdio: 'ignore' },
);
const profile = await mkdtemp(path.join(process.env.E2E_WORK || tmpdir(), 'passage-pieces-'));
let context;
try {
  context = await chromium.launchPersistentContext(profile, { channel: 'chrome' });
  const tab = context.pages()[0] ?? (await context.newPage());
  for (let i = 0; ; i++) {
    try {
      await tab.goto(`http://localhost:${PORT}/`);
      break;
    } catch (error) {
      if (i > 50) throw error;
      await new Promise((done) => setTimeout(done, 200));
    }
  }
  const result = await tab.evaluate(
    async ([size, piece]) => {
      const { writeInPieces } = await import('/src/net/folder.ts');
      const MiB = 1 << 20;
      const directory = await navigator.storage.getDirectory();
      const block = (i) => {
        const words = new Uint32Array(MiB / 4);
        for (let w = 0; w < words.length; w++) words[w] = Math.imul(i + 1, 2654435761) + w;
        return new Uint8Array(words.buffer);
      };
      const names = async () => {
        const found = [];
        for await (const name of directory.keys()) found.push(name);
        return found.sort();
      };

      // Given up partway: nothing is left behind.
      const given = await writeInPieces(directory, 'given-up.bin', 2 * MiB);
      for (let i = 0; i < 5; i++) await given.write(block(i));
      await given.abort();
      const afterAbort = await names();

      const writer = await writeInPieces(directory, 'large.bin', piece * MiB);
      let start = performance.now();
      let before;
      for (let i = 0; i < size; i++) {
        await writer.write(block(i));
        if (i === size - 1) before = await names();
      }
      const writeSeconds = (performance.now() - start) / 1000;
      start = performance.now();
      await writer.close();
      const joinSeconds = (performance.now() - start) / 1000;

      const file = await (await directory.getFileHandle('large.bin')).getFile();
      let wrong = 0;
      for (let i = 0; i < size; i++) {
        const got = new Uint32Array(await file.slice(i * MiB, (i + 1) * MiB).arrayBuffer());
        const want = new Uint32Array(block(i).buffer);
        if (got.length !== want.length || got.some((v, w) => v !== want[w])) wrong++;
      }
      return {
        afterAbort,
        before,
        after: await names(),
        bytes: file.size,
        wrong,
        writeSeconds,
        joinSeconds,
      };
    },
    [size, piece],
  );
  console.log(JSON.stringify(result));
  assert.deepEqual(result.afterAbort, []);
  assert.deepEqual(result.after, ['large.bin']);
  assert.equal(result.bytes, size * (1 << 20));
  assert.equal(result.wrong, 0);
  console.log(`ok    ${size} MiB in ${piece} MiB pieces, Chrome ${context.browser()?.version()}`);
} finally {
  await context?.close();
  server.kill();
  await rm(profile, { recursive: true, force: true }).catch(() => {});
}
