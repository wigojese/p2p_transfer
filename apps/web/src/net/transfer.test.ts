// The two engines joined in memory, with a sender or a disk that misbehaves.
import {
  BLOCK,
  createHasher,
  DATA,
  decodeFrame,
  encodeFrame,
  END,
  type Control,
  join,
  type Hasher,
} from '@passage/protocol';
import { beforeAll, describe, expect, it } from 'vitest';
import { createFileReceiver, type Destination, type ReceiveReport } from './receive-files';
import { createFileSender, type SendReport, type Source } from './send-files';

let hasher: Hasher;
beforeAll(async () => {
  hasher = await createHasher();
});

const bytes = (length: number, seed: number) =>
  Uint8Array.from({ length }, (_, i) => (i * 31 + (i >> 8) + seed) & 255);

const source = (data: Uint8Array<ArrayBuffer>): Source => ({
  size: data.length,
  read: (start, end) => Promise.resolve(data.slice(start, end).buffer),
});

type Options = {
  /** Changes a frame on the way, or drops it by returning null. */
  tamper?: (frame: ArrayBuffer, nth: number) => ArrayBuffer | null;
  fail?: (file: number) => Error | null;
  sources?: Source[];
};

function run(files: Uint8Array<ArrayBuffer>[], options: Options = {}) {
  const saved = new Map<number, Uint8Array>();
  const aborted: number[] = [];
  const reports: ReceiveReport[] = [];
  const sent: SendReport[] = [];
  const asked: Control[] = [];
  let frames = 0;
  let finish = () => {};
  const finished = new Promise<void>((done) => (finish = done));

  const destination: Destination = {
    async open(file) {
      const error = options.fail?.(file);
      if (error) throw error;
      const parts: Uint8Array[] = [];
      return {
        write: async (block) => void parts.push(block),
        close: async () => void saved.set(file, join(...parts)),
        abort: async () => void aborted.push(file),
      };
    },
  };

  const receiver = createFileReceiver(
    files.map((file) => file.length),
    destination,
    hasher,
    (message) => {
      asked.push(message);
      queueMicrotask(() => sender.handle(message));
    },
    (event) => {
      reports.push(event);
      if (event.type === 'done' || event.type === 'failed' || event.type === 'trouble') finish();
    },
  );
  const sender = createFileSender(
    options.sources ?? files.map(source),
    {
      send(frame) {
        const through = options.tamper ? options.tamper(frame, frames++) : frame;
        if (through) receiver.frame(through);
      },
      queued: () => 0,
      drained: () => Promise.resolve(),
    },
    hasher,
    (event) => sent.push(event),
  );
  return { saved, aborted, reports, sent, asked, finished, receiver, sender };
}

const done = (reports: ReceiveReport[]) => reports.find((event) => event.type === 'done');
const flip = (frame: ArrayBuffer, at = 100) => {
  const copy = frame.slice(0);
  new Uint8Array(copy)[at]! ^= 1;
  return copy;
};

describe('sending files', () => {
  const files = () => [bytes(3 * BLOCK + 17, 1), bytes(0, 2), bytes(BLOCK, 3), bytes(5, 4)];

  it('arrives byte for byte, empty files included', async () => {
    const all = files();
    const { saved, reports, finished } = run(all);
    await finished;
    expect(done(reports)).toMatchObject({ saved: 4, skipped: [] });
    all.forEach((file, i) => expect(saved.get(i)).toEqual(new Uint8Array(file)));
  });

  it('asks again for a damaged block and writes only the good one', async () => {
    const all = files();
    // The second block's first data frame.
    let damaged = false;
    const { saved, asked, finished } = run(all, {
      tamper: (frame) => {
        const header = decodeFrame(frame)!;
        if (damaged || header.type !== DATA || header.offset !== BLOCK) return frame;
        damaged = true;
        return flip(frame);
      },
    });
    await finished;
    expect(asked).toContainEqual({ t: 'from', file: 0, offset: BLOCK, epoch: 1 });
    expect(saved.get(0)).toEqual(all[0]);
  });

  it('gives up on a block that stays damaged, even the first, then skips on request', async () => {
    const all = [bytes(2000, 1), bytes(2000, 2)];
    const run1 = run(all, {
      tamper: (frame) => {
        const header = decodeFrame(frame)!;
        return header.type === DATA && header.file === 0 ? flip(frame) : frame;
      },
    });
    await run1.finished;
    expect(run1.reports.at(-1)).toEqual({ type: 'trouble', kind: 'corrupt', file: 0 });
    expect(run1.asked.filter((message) => message.t === 'from')).toHaveLength(2);
    await run1.receiver.skip();
    await expect.poll(() => done(run1.reports)).toMatchObject({ saved: 1, skipped: [0] });
    expect(run1.saved.get(1)).toEqual(all[1]);
    expect(run1.saved.has(0)).toBe(false);
  });

  it('restarts a file after the disk fills, and keeps nothing half written', async () => {
    let full = true;
    const all = [bytes(10, 1), bytes(20, 2)];
    const { saved, reports, finished, receiver } = run(all, {
      fail: (file) => (full && file === 1 ? new DOMException('full', 'QuotaExceededError') : null),
    });
    await finished;
    expect(reports.at(-1)).toEqual({ type: 'trouble', kind: 'disk', file: 1 });
    full = false;
    await receiver.retry();
    await expect.poll(() => done(reports)).toMatchObject({ saved: 2 });
    expect(saved.get(1)).toEqual(all[1]);
  });

  it('leaves out a name the browser refuses', async () => {
    const { saved, reports, finished } = run([bytes(10, 1), bytes(20, 2)], {
      fail: (file) => (file === 0 ? new TypeError('Name is not allowed.') : null),
    });
    await finished;
    expect(done(reports)).toMatchObject({ saved: 1, skipped: [0] });
    expect(saved.has(1)).toBe(true);
  });

  it('leaves out a file the sender can no longer read', async () => {
    const all = [bytes(10, 1), bytes(20, 2)];
    const broken: Source = { size: 10, read: () => Promise.reject(new Error('changed')) };
    const { saved, reports, sent, finished } = run(all, { sources: [broken, source(all[1]!)] });
    await finished;
    expect(done(reports)).toMatchObject({ saved: 1, skipped: [0] });
    expect(sent).toContainEqual({ type: 'unreadable', file: 0 });
    expect(saved.has(1)).toBe(true);
  });

  it.each([
    ['sends more than the declared size', 8, (frame: ArrayBuffer) => frame],
    [
      'jumps ahead',
      10,
      (frame: ArrayBuffer) => {
        const header = decodeFrame(frame)!;
        return header.type === DATA ? encodeFrame({ ...header, offset: 5 }) : frame;
      },
    ],
    [
      'names another file',
      10,
      (frame: ArrayBuffer) => encodeFrame({ ...decodeFrame(frame)!, file: 7 }),
    ],
  ])('stops at once if the sender %s', async (_, declared, tamper) => {
    const data = bytes(10, 1);
    const saved: number[] = [];
    const reports: ReceiveReport[] = [];
    const receiver = createFileReceiver(
      [declared],
      {
        open: async () => ({
          write: async () => {},
          close: async () => void saved.push(0),
          abort: async () => {},
        }),
      },
      hasher,
      () => {},
      (event) => reports.push(event),
    );
    receiver.frame(
      tamper(encodeFrame({ type: DATA, epoch: 0, file: 0, offset: 0, payload: data })),
    );
    await receiver.idle();
    expect(reports).toEqual([{ type: 'failed' }]);
    expect(saved).toEqual([]);
  });

  it('rejects a file whose final fingerprint does not match', async () => {
    const { saved, reports, finished } = run([bytes(100, 1)], {
      tamper: (frame) => (decodeFrame(frame)!.type === END ? flip(frame, 20) : frame),
    });
    await finished;
    expect(reports.at(-1)).toEqual({ type: 'trouble', kind: 'corrupt', file: 0 });
    expect(saved.size).toBe(0);
  });
});
