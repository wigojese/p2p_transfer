// What a page remembers so that it can carry on after it was closed or reloaded: in this
// browser only, never sent anywhere, and never any file contents (those are in the folder).
// One record for each invitation. The key is stored as it is: the browser keeps a CryptoKey
// that cannot be read out, even by this page.
import type { Entry } from '@passage/protocol';
import type { Pieces } from './folder';
import type { Checkpoint } from './receive-files';

export type Kept = {
  /** Which invitation this is: the room the link names. */
  room: string;
  /** The sender's list, so that the sender recognises the transfer. */
  list: { id: string; name: string; count: number; files: Entry[] };
  paths: string[][];
  sizes: number[];
  key: CryptoKey;
  folder: FileSystemDirectoryHandle;
  tops: [string, string][];
  /** The file being received, and the pieces of it that are safe on disk. */
  file: number;
  held: Pieces | null;
  saved: number;
  skipped: number[];
  updated: number;
};

const DATABASE = 'passage-kept';
const STORE = 'transfers';

function open(): Promise<IDBDatabase> {
  return new Promise((done, fail) => {
    const request = indexedDB.open(DATABASE, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE, { keyPath: 'room' });
    request.onsuccess = () => done(request.result);
    request.onerror = () => fail(request.error);
  });
}

async function run<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T>) {
  const database = await open();
  try {
    return await new Promise<T>((done, fail) => {
      const request = work(database.transaction(STORE, mode).objectStore(STORE));
      request.onsuccess = () => done(request.result);
      request.onerror = () => fail(request.error);
    });
  } finally {
    database.close();
  }
}

export const keptFor = (room: string) =>
  run<Kept | undefined>('readonly', (store) => store.get(room)).catch(() => undefined);

export const keep = (record: Kept) =>
  run('readwrite', (store) => store.put({ ...record, updated: Date.now() }));

export const forget = (room: string) =>
  run('readwrite', (store) => store.delete(room)).catch(() => undefined);

/** The record of the transfer under way, kept up to date as pieces and files are finished. */
export function recorder() {
  let record: Kept | undefined;
  let wanted = false;
  let tail: Promise<unknown> = Promise.resolve();
  const save = () => {
    const now = { ...record! };
    tail = tail.then(() => keep(now)).catch(() => {});
  };
  return {
    /** Whether the person chose to keep their place; read when a file is opened. */
    get wanted() {
      return wanted;
    },
    want(value: boolean) {
      wanted = value;
    },
    get active() {
      return !!record;
    },
    /** What is kept now: the file in progress and its pieces. */
    snapshot: () => record && { file: record.file, held: record.held, room: record.room },
    start(first: Kept) {
      record = first;
      save();
    },
    sealed(file: number, held: Pieces) {
      if (!record) return;
      Object.assign(record, { file, held });
      save();
    },
    moved(now: Checkpoint) {
      if (!record) return;
      Object.assign(record, { file: now.file, saved: now.saved, skipped: now.skipped, held: null });
      save();
    },
    /** The transfer is over, one way or another: nothing is kept for it. */
    drop() {
      const room = record?.room;
      record = undefined;
      if (room) tail = tail.then(() => forget(room));
      return tail;
    },
  };
}

export type Recorder = ReturnType<typeof recorder>;
