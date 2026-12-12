// Checks every block before writing it, and tells the sender how far it has got.
// The sender is not trusted: anything out of order or too long ends the transfer.
import {
  BLOCK,
  DATA,
  decodeFrame,
  END,
  GONE,
  HASH,
  sameBytes,
  type Control,
  type Frame,
  type Hasher,
} from '@passage/protocol';

const TRIES = 3;

export type Writer = {
  write(block: Uint8Array<ArrayBuffer>): Promise<void>;
  close(): Promise<void>;
  abort(): Promise<void>;
};

export type Destination = { open(file: number): Promise<Writer> };

/** Why nothing more is written until the person decides. */
export type Trouble = 'disk' | 'folder' | 'corrupt';

export type ReceiveReport =
  | { type: 'progress'; bytes: number; saved: number; file: number }
  | { type: 'finishing' }
  | { type: 'trouble'; kind: Trouble; file: number }
  | { type: 'done'; saved: number; skipped: number[] }
  | { type: 'failed' };

const trouble = (error: unknown): Trouble =>
  (error as Error)?.name === 'QuotaExceededError' ? 'disk' : 'folder';

/** Where a page that closed and came back carries on. */
export type Resume = {
  file: number;
  offset: number;
  saved: number;
  skipped: number[];
  /** The hash of each block already kept of that file. */
  hashes: Uint8Array[];
};

/** What is worth remembering if the page closes: which file, and what is already settled. */
export type Checkpoint = { file: number; saved: number; skipped: number[] };

export function createFileReceiver(
  sizes: number[],
  destination: Destination,
  hasher: Hasher,
  send: (message: Control) => void,
  report: (event: ReceiveReport) => void,
  options: { resume?: Resume; checkpoint?: (now: Checkpoint) => void } = {},
) {
  const starts = [0];
  for (const size of sizes) starts.push(starts.at(-1)! + size);
  const total = starts[sizes.length]!;

  const { resume, checkpoint } = options;
  let file = resume?.file ?? 0;
  let offset = resume?.offset ?? 0;
  let epoch = 0;
  let chunks: Uint8Array[] = [];
  let buffered = 0;
  let hashes: Uint8Array[] = resume?.hashes ?? [];
  let writer: Writer | null = null;
  let tries = 0;
  let saved = resume?.saved ?? 0;
  const skipped: number[] = [...(resume?.skipped ?? [])];
  const remember = () => checkpoint?.({ file, saved, skipped: [...skipped] });
  let halted = false;
  let over = false;
  let tail: Promise<unknown> = Promise.resolve();

  const fail = () => {
    if (over) return;
    over = true;
    void writer?.abort().catch(() => {});
    report({ type: 'failed' });
  };

  // One thing at a time, in the order it happened.
  const queue = (work: () => unknown) => {
    tail = tail.then(() => (over ? undefined : work())).catch(fail);
    return tail;
  };

  const progress = () => report({ type: 'progress', bytes: starts[file]! + offset, saved, file });

  const discard = async () => {
    const old = writer;
    writer = null;
    await old?.abort().catch(() => {});
  };

  const finish = () => {
    if (file < sizes.length) return false;
    over = true;
    send({ t: 'done', saved });
    report({ type: 'done', saved, skipped: [...skipped] });
    return true;
  };

  // Moves to a place and asks for it; anything already on its way is then ignored.
  function from(to: number, at: number) {
    if (to !== file || at === 0) hashes = [];
    // Asking for the same block again must not reset how often it has failed.
    if (to !== file) tries = 0;
    const moved = to !== file;
    file = to;
    offset = at;
    if (moved) remember();
    chunks = [];
    buffered = 0;
    epoch += 1;
    send({ t: 'from', file: to, offset: at, epoch });
    if (!finish()) progress();
  }

  const next = () => {
    file += 1;
    offset = 0;
    hashes = [];
    tries = 0;
    remember();
    if (!finish()) progress();
  };

  const stopFor = async (kind: Trouble) => {
    halted = true;
    await discard();
    report({ type: 'trouble', kind, file });
  };

  async function open() {
    if (writer) return true;
    try {
      writer = await destination.open(file);
      return true;
    } catch (error) {
      // A name the browser will not create: leave that file out and go on.
      if ((error as Error)?.name === 'TypeError') {
        skipped.push(file);
        from(file + 1, 0);
      } else await stopFor(trouble(error));
      return false;
    }
  }

  async function take({ type, file: of, offset: at, payload }: Frame) {
    if (of !== file) return fail();
    const size = sizes[file]!;
    const length = Math.min(BLOCK, size - offset);
    if (type === DATA) {
      if (at !== offset + buffered || buffered + payload.length > length) return fail();
      chunks.push(payload);
      buffered += payload.length;
    } else if (type === HASH) {
      if (at !== offset || !length || buffered !== length) return fail();
      const block = new Uint8Array(length);
      let position = 0;
      for (const chunk of chunks) {
        block.set(chunk, position);
        position += chunk.length;
      }
      chunks = [];
      buffered = 0;
      const hash = hasher.block(block);
      if (!sameBytes(hash, payload)) {
        if (++tries < TRIES) return from(file, offset);
        return stopFor('corrupt');
      }
      tries = 0;
      if (!(await open())) return;
      try {
        await writer!.write(block);
      } catch (error) {
        return stopFor(trouble(error));
      }
      hashes.push(hash);
      offset += length;
      // Only after the write: this is what holds the sender back on a slow disk.
      send({ t: 'ack', at: starts[file]! + offset, epoch });
      progress();
    } else if (type === END) {
      if (at !== size || offset !== size || buffered) return fail();
      if (!sameBytes(hasher.file(size, hashes), payload)) return stopFor('corrupt');
      if (!(await open())) return;
      if (starts[file]! + size === total) report({ type: 'finishing' });
      try {
        await writer!.close();
      } catch (error) {
        return stopFor(trouble(error));
      }
      writer = null;
      saved += 1;
      send({ t: 'saved', file });
      next();
    } else if (type === GONE) {
      await discard();
      chunks = [];
      buffered = 0;
      skipped.push(file);
      next();
    }
  }

  return {
    frame(data: unknown) {
      const frame = decodeFrame(data);
      void queue(() => {
        if (!frame) return fail();
        // Sent before the sender heard that we asked again.
        if (halted || frame.epoch !== (epoch & 255)) return;
        return take(frame);
      });
    },
    /** After trouble: this file again from the start. */
    retry: () =>
      queue(() => {
        if (!halted) return;
        halted = false;
        tries = 0;
        from(file, 0);
      }),
    /** After trouble: leave this file out. */
    skip: () =>
      queue(() => {
        if (!halted) return;
        halted = false;
        skipped.push(file);
        from(file + 1, 0);
      }),
    cancel() {
      over = true;
      return tail.then(discard);
    },
    /**
     * After the connection was replaced: where to carry on. Anything half received is dropped,
     * and frames still on their way from the old connection are ignored. Null when over.
     */
    rejoin: () =>
      queue(() => {
        chunks = [];
        buffered = 0;
        tries = 0;
        epoch += 1;
        return { file, offset, epoch };
      }) as Promise<{ file: number; offset: number; epoch: number } | undefined>,
    /** Settles once everything received so far has been dealt with. */
    idle: () => tail,
  };
}
