// What the transfer tests share: source files, and a receiving folder in the browser's
// private storage (a real folder needs a person to choose it; see folder.mjs).
import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdir, open, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
export const MiB = 1 << 20;

/** Writes a source file under `work`/source; a number means that many random bytes. */
export const maker = (work) =>
  async function make(name, content) {
    const file = path.join(work, 'source', ...name.split('/'));
    await mkdir(path.dirname(file), { recursive: true });
    if (typeof content === 'number') {
      const handle = await open(file, 'w');
      for (let left = content; left > 0; left -= 4 * MiB) {
        await handle.write(randomBytes(Math.min(left, 4 * MiB)));
      }
      await handle.close();
    } else await writeFile(file, content);
    return file;
  };

// A hash of each 8 MiB, so that neither side has to hold a whole large file.
export async function hashes(file) {
  const handle = await open(file);
  const out = [];
  const buffer = Buffer.alloc(8 * MiB);
  for (;;) {
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, null);
    if (!bytesRead) break;
    out.push(createHash('sha256').update(buffer.subarray(0, bytesRead)).digest('hex'));
  }
  await handle.close();
  return out.join();
}

/** Everything under the receiving folder, as path → hashes. */
export const saved = (tab) =>
  tab.evaluate(async (size) => {
    const found = {};
    const walk = async (directory, prefix) => {
      for await (const [name, handle] of directory.entries()) {
        if (handle.kind === 'directory') {
          await walk(handle, `${prefix}${name}/`);
          continue;
        }
        const file = await handle.getFile();
        const out = [];
        for (let at = 0; at < file.size; at += size) {
          const digest = await crypto.subtle.digest(
            'SHA-256',
            await file.slice(at, at + size).arrayBuffer(),
          );
          out.push(
            [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join(''),
          );
        }
        found[prefix + name] = out.join();
      }
    };
    await walk(await (await navigator.storage.getDirectory()).getDirectoryHandle('in'), '');
    return found;
  }, 8 * MiB);

export const privateFolder = () => {
  window.showDirectoryPicker = async () =>
    (await navigator.storage.getDirectory()).getDirectoryHandle('in', { create: true });
  // Long tasks would delay the heartbeat that says the connection is alive.
  window.longest = 0;
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries())
      window.longest = Math.max(window.longest, entry.duration);
  }).observe({ type: 'longtask' });
};

/** Private bytes of a browser and every process it started, in MiB. */
export async function memoryOfTree(profile) {
  const script = `
$all = Get-CimInstance Win32_Process
$ids = @($all | Where-Object { $_.CommandLine -like '*${path.basename(profile)}*' } | ForEach-Object ProcessId)
do { $more = @($all | Where-Object { $ids -contains $_.ParentProcessId -and $ids -notcontains $_.ProcessId } | ForEach-Object ProcessId); $ids += $more } while ($more.Count)
($all | Where-Object { $ids -contains $_.ProcessId } | Measure-Object PrivatePageCount -Sum).Sum`;
  const { stdout } = await run('powershell', ['-NoProfile', '-Command', script]);
  return Math.round(Number(stdout.trim() || 0) / MiB);
}
