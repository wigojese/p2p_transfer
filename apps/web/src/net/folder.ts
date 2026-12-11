// Writing into the folder the recipient chose. Nothing there is ever overwritten.
// Paths given here have already been cleaned by planPaths().
import { numbered } from '@passage/protocol';
import type { Destination, Writer } from './receive-files';

type Directory = FileSystemDirectoryHandle;

async function taken(directory: Directory, name: string): Promise<boolean> {
  try {
    await directory.getFileHandle(name);
    return true;
  } catch (error) {
    const kind = (error as Error).name;
    if (kind === 'NotFoundError') return false;
    // A folder has that name.
    if (kind === 'TypeMismatchError') return true;
    // The browser will not create this name. open() fails for it and the file is skipped.
    if (kind === 'TypeError') return false;
    throw error;
  }
}

async function free(directory: Directory, wanted: string) {
  let name = wanted;
  for (let i = 2; await taken(directory, name); i++) name = numbered(wanted, i);
  return name;
}

async function writeFile(directory: Directory, wanted: string): Promise<Writer> {
  const name = await free(directory, wanted);
  const handle = await directory.getFileHandle(name, { create: true });
  const stream = await handle.createWritable();
  // The empty file made above goes if the write is given up.
  const remove = () => directory.removeEntry(name).catch(() => {});
  return {
    write: (block) => stream.write(block),
    // The real file changes only here.
    close: () => stream.close(),
    abort: async () => {
      await stream.abort().catch(() => {});
      await remove();
    },
  };
}

export type Folder = Destination & {
  /** Top-level names that were changed because something there already had them. */
  renamed: [string, string][];
};

export async function createFolder(root: Directory, paths: string[][]): Promise<Folder> {
  // A name already in the chosen folder gets a number, for a file or a whole folder.
  const tops = new Map<string, string>();
  const renamed: [string, string][] = [];
  const planned = new Set(paths.map((path) => path[0]!.toUpperCase()));
  for (const [top] of paths) {
    if (tops.has(top!)) continue;
    let name = top!;
    for (let i = 2; await taken(root, name); i++) {
      name = numbered(top!, i);
      while (planned.has(name.toUpperCase())) name = numbered(top!, ++i);
    }
    tops.set(top!, name);
    if (name !== top) renamed.push([top!, name]);
  }
  return {
    renamed,
    async open(file) {
      const [top, ...rest] = paths[file]!;
      const parts = [tops.get(top!)!, ...rest];
      let directory = root;
      for (const part of parts.slice(0, -1)) {
        directory = await directory.getDirectoryHandle(part, { create: true });
      }
      return writeFile(directory, parts.at(-1)!);
    },
  };
}

/**
 * For "continue later": finished pieces are ordinary files, which survive closing the
 * browser, and are joined at the end. Needs about twice the space.
 * Not offered yet: continuing needs the sender to recognise a returning recipient (Stage 12).
 */
export async function writeInPieces(
  directory: Directory,
  wanted: string,
  pieceSize: number,
): Promise<Writer> {
  const name = await free(directory, wanted);
  // Holds the name while the pieces arrive.
  await directory.getFileHandle(name, { create: true });
  const pieces: string[] = [];
  let stream: FileSystemWritableFileStream | null = null;
  let filled = 0;

  const seal = async () => {
    const open = stream;
    stream = null;
    filled = 0;
    await open?.close();
  };

  return {
    async write(block) {
      if (!stream) {
        const piece = `${name}.part-${pieces.length + 1}`;
        const handle = await directory.getFileHandle(piece, { create: true });
        stream = await handle.createWritable();
        pieces.push(piece);
      }
      await stream.write(block);
      filled += block.length;
      if (filled >= pieceSize) await seal();
    },
    // If joining fails the pieces stay, so this can be called again.
    async close() {
      await seal();
      const joined = await (await directory.getFileHandle(name, { create: true })).createWritable();
      try {
        for (const piece of pieces) {
          await joined.write(await (await directory.getFileHandle(piece)).getFile());
        }
        await joined.close();
      } catch (error) {
        await joined.abort().catch(() => {});
        throw error;
      }
      for (const piece of pieces) await directory.removeEntry(piece);
    },
    async abort() {
      await stream?.abort().catch(() => {});
      for (const piece of [...pieces, name]) await directory.removeEntry(piece).catch(() => {});
    },
  };
}
