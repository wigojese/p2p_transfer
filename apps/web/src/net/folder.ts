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
  /** The name each top-level entry was given, to find it again after a return. */
  tops: [string, string][];
  /** After a return: opens the file in progress from what was kept, and reads its blocks back. */
  back(file: number, held: Pieces, block: (bytes: Uint8Array) => Uint8Array): Promise<Uint8Array[]>;
  /** Gives up on the file in progress: its pieces and the name held for it go. */
  discard(file: number, held: Pieces | null): Promise<void>;
};

export type Keep = {
  /** A piece of a file was finished and is safe on disk. */
  onSealed(file: number, held: Pieces): unknown;
};

export async function createFolder(
  root: Directory,
  paths: string[][],
  options: { keep?: () => Keep | undefined; tops?: [string, string][] } = {},
): Promise<Folder> {
  // A name already in the chosen folder gets a number, for a file or a whole folder.
  const tops = new Map<string, string>(options.tops);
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
  const ready = new Map<number, Writer>();
  const where = async (file: number) => {
    const [top, ...rest] = paths[file]!;
    const parts = [tops.get(top!)!, ...rest];
    let directory = root;
    for (const part of parts.slice(0, -1)) {
      directory = await directory.getDirectoryHandle(part, { create: true });
    }
    return { directory, name: parts.at(-1)! };
  };
  return {
    renamed,
    tops: [...tops],
    async open(file) {
      const early = ready.get(file);
      if (early) {
        ready.delete(file);
        return early;
      }
      const { directory, name } = await where(file);
      const keep = options.keep?.();
      if (!keep) return writeFile(directory, name);
      return writeInPieces(directory, name, (held) => keep.onSealed(file, held));
    },
    async back(file, held, block) {
      const { directory, name } = await where(file);
      const writer = await writeInPieces(
        directory,
        name,
        (now) => options.keep?.()?.onSealed(file, now),
        {
          name: held.name,
          pieces: held.pieces,
        },
      );
      ready.set(file, writer);
      return writer.rehash(block);
    },
    async discard(file, held) {
      const { directory, name } = await where(file);
      const pieces = held?.pieces ?? [];
      const last = `${name}.part-${pieces.length + 1}`;
      for (const piece of [...pieces, last, name]) {
        await directory.removeEntry(piece).catch(() => {});
      }
    },
  };
}

/** Pieces are this long, a whole number of blocks, so a sealed piece ends on a block. */
export const PIECE = 64 * 1024 * 1024;
const BLOCK = 1024 * 1024;

/** Where a file being received in pieces stands. */
export type Pieces = { name: string; pieces: string[] };

/**
 * For "keep my place": finished pieces are ordinary files, which survive closing the page, and
 * are joined at the end. Needs about twice the space for the file in progress. A piece still
 * being written when the page dies is lost, so at most one piece is received again.
 */
export async function writeInPieces(
  directory: Directory,
  wanted: string,
  onSealed: (held: Pieces) => unknown = () => {},
  resume?: Pieces,
): Promise<
  Writer & { held: Pieces; rehash(block: (bytes: Uint8Array) => Uint8Array): Promise<Uint8Array[]> }
> {
  const name = resume?.name ?? (await free(directory, wanted));
  // Holds the name while the pieces arrive.
  await directory.getFileHandle(name, { create: true });
  // Only pieces that are still there count; the rest of the file starts again from the first gap.
  const pieces: string[] = [];
  for (const piece of resume?.pieces ?? []) {
    try {
      const file = await (await directory.getFileHandle(piece)).getFile();
      if (file.size !== PIECE) break;
      pieces.push(piece);
    } catch {
      break;
    }
  }
  let stream: FileSystemWritableFileStream | null = null;
  let filled = 0;
  const held = { name, pieces } satisfies Pieces;

  const seal = async () => {
    const open = stream;
    stream = null;
    filled = 0;
    await open?.close();
  };

  return {
    held,
    async write(block) {
      if (!stream) {
        const piece = `${name}.part-${pieces.length + 1}`;
        const handle = await directory.getFileHandle(piece, { create: true });
        stream = await handle.createWritable();
      }
      await stream.write(block);
      filled += block.length;
      if (filled >= PIECE) {
        await seal();
        pieces.push(`${name}.part-${pieces.length + 1}`);
        await onSealed({ name, pieces: [...pieces] });
      }
    },
    /** The hash of every block already kept, read back from disk. */
    async rehash(block) {
      const hashes: Uint8Array[] = [];
      for (const piece of pieces) {
        const file = await (await directory.getFileHandle(piece)).getFile();
        for (let at = 0; at < file.size; at += BLOCK) {
          hashes.push(block(new Uint8Array(await file.slice(at, at + BLOCK).arrayBuffer())));
        }
      }
      return hashes;
    },
    // If joining fails the pieces stay, so this can be called again.
    async close() {
      await seal();
      // The piece that was open when the last block arrived.
      const last = `${name}.part-${pieces.length + 1}`;
      const all = [...pieces];
      if (await taken(directory, last)) all.push(last);
      const joined = await (await directory.getFileHandle(name, { create: true })).createWritable();
      try {
        for (const piece of all) {
          await joined.write(await (await directory.getFileHandle(piece)).getFile());
        }
        await joined.close();
      } catch (error) {
        await joined.abort().catch(() => {});
        throw error;
      }
      for (const piece of all) await directory.removeEntry(piece).catch(() => {});
    },
    async abort() {
      await stream?.abort().catch(() => {});
      const last = `${name}.part-${pieces.length + 1}`;
      for (const piece of [...pieces, last, name]) {
        await directory.removeEntry(piece).catch(() => {});
      }
    },
  };
}
