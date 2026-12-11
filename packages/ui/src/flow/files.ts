// What the person picked. Only names and sizes are looked at; nothing is read or sent.

export type Picked = { path: string; file: File };

export type Item = {
  id: number;
  name: string;
  folder: boolean;
  size: number;
  contents: { path: string; size: number; file?: File }[];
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
