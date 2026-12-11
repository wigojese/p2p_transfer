import { describe, expect, it } from 'vitest';
import { createFolder } from './folder';

const named = (name: string) => Object.assign(new Error(name), { name });

describe('choosing a folder', () => {
  it('is not rejected because one name is refused by the browser', async () => {
    const root = {
      getFileHandle: (name: string) =>
        Promise.reject(named(name.endsWith('.lnk') ? 'TypeError' : 'NotFoundError')),
    } as unknown as FileSystemDirectoryHandle;
    const folder = await createFolder(root, [['shortcut.lnk'], ['notes.txt']]);
    expect(folder.renamed).toEqual([]);
    // That one file still fails, so the receiver leaves it out.
    await expect(folder.open(0)).rejects.toMatchObject({ name: 'TypeError' });
  });
});
