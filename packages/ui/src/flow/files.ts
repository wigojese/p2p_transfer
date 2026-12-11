// What the person picked. Nothing is read until the other person accepts.

export type Picked = { path: string; file: File };

export type Item = {
  id: number;
  name: string;
  folder: boolean;
  size: number;
  contents: { path: string; size: number; file?: File }[];
  /** System files and links inside a folder that will not be sent. */
  leftOut?: number;
};

export const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;

export function formatSize(bytes: number): string {
  const units = ['bytes', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  if (value === 1 && unit === 0) return '1 byte';
  return `${unit === 0 ? value : value.toFixed(1)} ${units[unit]}`;
}

let nextId = 1;

/** One entry per loose file and one per top folder, in the order picked. */
export function toItems(picked: Picked[]): Item[] {
  const items: Item[] = [];
  const folders = new Map<string, Item>();
  for (const { path, file } of picked) {
    const slash = path.indexOf('/');
    if (slash < 0) {
      const contents = [{ path, size: file.size, file }];
      items.push({ id: nextId++, name: path, folder: false, size: file.size, contents });
      continue;
    }
    const name = path.slice(0, slash);
    let item = folders.get(name);
    if (!item) {
      item = { id: nextId++, name, folder: true, size: 0, contents: [] };
      folders.set(name, item);
      items.push(item);
    }
    item.size += file.size;
    item.contents.push({ path: path.slice(slash + 1), size: file.size, file });
  }
  return items;
}

export const fromFileList = (files: Iterable<File>): Item[] =>
  toItems([...files].map((file) => ({ path: file.webkitRelativePath || file.name, file })));

export function totals(items: Item[]) {
  return items.reduce(
    (sum, item) => ({ files: sum.files + item.contents.length, size: sum.size + item.size }),
    { files: 0, size: 0 },
  );
}

/** What is offered to the other person: one entry per file. */
export type Offer = {
  name: string;
  files: { path: string[]; size: number; modified: number; file: File }[];
};

export function toOffer(items: Item[], name: string): Offer {
  const files = items.flatMap((item) =>
    item.contents.flatMap(({ path, size, file }) => {
      if (!file) return [];
      const parts = item.folder ? [item.name, ...path.split('/')] : [item.name];
      return [{ path: parts, size, modified: file.lastModified, file }];
    }),
  );
  return { name: name.trim(), files };
}

/** The same grouping for a list that arrived from the other side. */
export function itemsFrom(paths: string[][], sizes: number[]): Item[] {
  const items: Item[] = [];
  const folders = new Map<string, Item>();
  paths.forEach((parts, i) => {
    const [top, ...rest] = parts as [string, ...string[]];
    const size = sizes[i]!;
    const contents = { path: rest.join('/') || top, size };
    if (!rest.length) {
      items.push({ id: nextId++, name: top, folder: false, size, contents: [contents] });
      return;
    }
    let item = folders.get(top);
    if (!item) {
      item = { id: nextId++, name: top, folder: true, size: 0, contents: [] };
      folders.set(top, item);
      items.push(item);
    }
    item.size += size;
    item.contents.push(contents);
  });
  return items;
}

async function walk(entry: FileSystemEntry, prefix: string, into: Picked[]): Promise<void> {
  const path = prefix + entry.name;
  if (entry.isFile) {
    const file = await new Promise<File>((done, fail) =>
      (entry as FileSystemFileEntry).file(done, fail),
    );
    into.push({ path, file });
    return;
  }
  const reader = (entry as FileSystemDirectoryEntry).createReader();
  // A folder is listed in batches; an empty batch means the end.
  for (;;) {
    const batch = await new Promise<FileSystemEntry[]>((done, fail) =>
      reader.readEntries(done, fail),
    );
    if (!batch.length) return;
    for (const child of batch) await walk(child, `${path}/`, into);
  }
}

/** Dropped files and folders, with the folders listed all the way down. */
export function fromDrop(data: DataTransfer): Promise<Item[]> {
  // The entries must be taken now: the drop data is gone after the event.
  const entries = [...(data.items ?? [])]
    .map((item) => item.webkitGetAsEntry?.())
    .filter((entry): entry is FileSystemEntry => !!entry);
  const loose = [...data.files];
  if (!entries.length) return Promise.resolve(fromFileList(loose));
  return (async () => {
    const picked: Picked[] = [];
    for (const entry of entries) await walk(entry, '', picked);
    return toItems(picked);
  })();
}
