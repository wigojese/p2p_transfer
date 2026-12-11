// What the visitor picked, in words. Only names and sizes are looked at here.
const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;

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

const total = (files: File[]) => formatSize(files.reduce((sum, file) => sum + file.size, 0));

export const describeFiles = (files: File[]) => `${plural(files.length, 'file')}, ${total(files)}`;

export const describeFolder = (files: File[]) =>
  `A folder with ${plural(files.length, 'file')}, ${total(files)}`;

// A dropped folder does not say what is inside, so no size is claimed for it.
export function describeDrop(data: DataTransfer): string | null {
  const folders = [...(data.items ?? [])].filter(
    (item) => item.webkitGetAsEntry?.()?.isDirectory,
  ).length;
  const files = [...data.files];
  if (!folders) return files.length ? describeFiles(files) : null;
  const loose = files.length - folders;
  const parts = [plural(folders, 'folder')];
  if (loose > 0) parts.push(plural(loose, 'file'));
  return parts.join(' and ');
}
