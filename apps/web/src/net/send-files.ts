// Reads the picked files one block at a time and puts them on the data channel.
// Never more than a few megabytes are held: the channel's queue and the amount the
// recipient has not yet written are both limited.
import {
  BLOCK,
  DATA,
  encodeFrame,
  END,
  FRAME,
  GONE,
  HASH,
  HEADER,
  type Control,
  type Hasher,
} from '@passage/protocol';

const MAX_QUEUED = 8 * BLOCK;
const MAX_UNWRITTEN = 32 * BLOCK;
// Small files add almost no bytes, so they are limited by number too.
const MAX_UNSAVED_FILES = 64;

export type Source = { size: number; read(start: number, end: number): Promise<ArrayBuffer> };

export type Pipe = {
  send(frame: ArrayBuffer): void;
  queued(): number;
  /** Resolves when the queue has room again. */
  drained(): Promise<void>;
};

export type SendReport =
  | { type: 'progress'; bytes: number; saved: number }
  | { type: 'allSent' }
  /** The recipient asked for something again. */
  | { type: 'resending' }
  | { type: 'unreadable'; file: number }
  | { type: 'done'; saved: number }
  | { type: 'failed' };

export function createFileSender(
  sources: Source[],
  pipe: Pipe,
  hasher: Hasher,
  report: (event: SendReport) => void,
  frameSize = FRAME,
) {
  // Where each file starts, counting all files as one run of bytes.
  const starts = [0];
  for (const source of sources) starts.push(starts.at(-1)! + source.size);
  const hashes = sources.map(() => [] as Uint8Array[]);

  let file = 0;
  let offset = 0;
  let epoch = 0;
  let written = 0;
  let settled = 0;
  let saved = 0;
  let paused = false;
  let over = false;
  let announced = false;
  let wake = () => {};
  const sleep = () => new Promise<void>((done) => (wake = done));

  const frame = (type: number, at: number, payload: Uint8Array<ArrayBuffer>) =>
    pipe.send(encodeFrame({ type, epoch, file, offset: at, payload }));

  const progress = () => report({ type: 'progress', bytes: written, saved });

  async function pump() {
    while (!over) {
      if (paused || file >= sources.length) {
        if (file >= sources.length && !announced) {
          announced = true;
          report({ type: 'allSent' });
        }
        await sleep();
        continue;
      }
      if (pipe.queued() > MAX_QUEUED) {
        await pipe.drained();
        continue;
      }
      const position = starts[file]! + offset;
      if (position - written > MAX_UNWRITTEN || file - settled > MAX_UNSAVED_FILES) {
        await sleep();
        continue;
      }
      const source = sources[file]!;
      if (offset === source.size) {
        frame(END, offset, hasher.file(source.size, hashes[file]!));
        file += 1;
        offset = 0;
        continue;
      }
      const was = epoch;
      const length = Math.min(BLOCK, source.size - offset);
      let block: Uint8Array<ArrayBuffer> | null = null;
      try {
        block = new Uint8Array(await source.read(offset, offset + length));
      } catch {
        // The browser refuses to read a file that changed or disappeared.
      }
      if (over || was !== epoch) continue;
      if (block?.length !== length) {
        frame(GONE, offset, new Uint8Array(0));
        report({ type: 'unreadable', file });
        file += 1;
        offset = 0;
        continue;
      }
      for (let at = 0; at < length; at += frameSize - HEADER) {
        frame(DATA, offset + at, block.subarray(at, at + frameSize - HEADER));
      }
      const hash = hasher.block(block);
      hashes[file]![offset / BLOCK] = hash;
      frame(HASH, offset, hash);
      offset += length;
    }
  }

  pump().catch(() => {
    over = true;
    report({ type: 'failed' });
  });

  return {
    /** A message from the recipient; anything impossible is ignored. */
    handle(message: Control) {
      if (over) return;
      if (message.t === 'ack') {
        if (message.epoch !== epoch || message.at > starts[sources.length]!) return;
        written = Math.max(written, message.at);
        progress();
      } else if (message.t === 'saved') {
        if (message.file >= sources.length) return;
        settled = Math.max(settled, message.file + 1);
        saved += 1;
        progress();
      } else if (message.t === 'from') {
        const { file: to, offset: at } = message;
        // Only to a place already passed or the next file, and on a block boundary.
        if (message.epoch !== epoch + 1 || to > sources.length) return;
        if (at % BLOCK || (at && at > (hashes[to]?.length ?? 0) * BLOCK)) return;
        epoch = message.epoch;
        file = to;
        offset = at;
        settled = to;
        written = starts[to]! + at;
        if (announced) report({ type: 'resending' });
        announced = false;
        progress();
      } else if (message.t === 'done') {
        over = true;
        report({ type: 'done', saved: Math.min(message.saved, sources.length) });
      } else return;
      wake();
    },
    pause(value: boolean) {
      paused = value;
      wake();
    },
    stop() {
      over = true;
      wake();
    },
  };
}
