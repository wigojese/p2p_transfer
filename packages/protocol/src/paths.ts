// Names come from the other person and are treated as hostile.
// docs/SECURITY_THREAT_MODEL.md, section 7. Cases: test-vectors/transfer-v1.json.

export const MAX_DEPTH = 32;
// Leaves room under Windows' 255 for a " (2)" suffix.
const MAX_NAME = 240;

// Controls, characters Windows refuses, and marks that make a name read backwards.
// eslint-disable-next-line no-control-regex
const FORBIDDEN = /[\u0000-\u001f\u007f-\u009f<>:"/\\|?*\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;
const RESERVED = /^(con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³])( *\..*)?$/i;

const RUNS_CODE =
  /\.(exe|msi|msix|appx|bat|cmd|com|scr|pif|ps1|vbs|vbe|js|jse|wsf|wsh|hta|cpl|jar|lnk|reg|msc|dll|url|iso|img|vhd|vhdx|apk|sh|docm|xlsm|pptm)$/i;

export const canRunCode = (name: string) => RUNS_CODE.test(name);

function extension(name: string): [string, string] {
  const dot = name.lastIndexOf('.');
  return dot > 0 && name.length - dot <= 16 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
}

// Never ends a name on half of a two-part character.
const cut = (value: string, length: number) =>
  value.slice(0, length).replace(/[\ud800-\udbff]$/, '');

export function cleanName(raw: string): string {
  let name = raw
    .normalize('NFC')
    .replace(FORBIDDEN, '_')
    .replace(/[. ]+$/, '');
  if (!name) return '_';
  if (RESERVED.test(name)) name = `_${name}`;
  if (name.length > MAX_NAME) {
    const [stem, end] = extension(name);
    name = cut(stem, MAX_NAME - end.length).replace(/[. ]+$/, '') + end;
  }
  return name || '_';
}

export const numbered = (name: string, count: number) => {
  const [stem, end] = extension(name);
  return `${stem} (${count})${end}`;
};

type Folder = { used: Set<string>; folders: Map<string, [string, Folder]> };
const folder = (): Folder => ({ used: new Set(), folders: new Map() });

// Windows treats names that differ only in case as the same.
const fold = (name: string) => name.toUpperCase();

function claim(into: Folder, wanted: string): string {
  let name = wanted;
  for (let i = 2; into.used.has(fold(name)); i++) name = numbered(wanted, i);
  into.used.add(fold(name));
  return name;
}

/**
 * Safe, distinct paths for a list of received ones, in the same order.
 * Null if the list itself is unacceptable.
 */
export function planPaths(paths: string[][]): string[][] | null {
  const root = folder();
  const planned: string[][] = [];
  for (const segments of paths) {
    if (!segments.length || segments.length > MAX_DEPTH) return null;
    let at = root;
    const out: string[] = [];
    segments.forEach((raw, i) => {
      if (i === segments.length - 1) return out.push(claim(at, cleanName(raw)));
      let next = at.folders.get(raw);
      if (!next) {
        next = [claim(at, cleanName(raw)), folder()];
        at.folders.set(raw, next);
      }
      out.push(next[0]);
      at = next[1];
    });
    planned.push(out);
  }
  return planned;
}
