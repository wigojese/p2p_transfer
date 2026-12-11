import { useCallback, useEffect, useRef, useState, type ChangeEvent } from 'react';
import { fromDrop, fromFileList, type Item } from './files';

/**
 * The two file pickers and drop-anywhere, shared by the landing page and the send screens.
 * `enabled` is false where sending is not offered: drops are then swallowed, not taken.
 */
export function usePickers(onPick: (items: Item[]) => void, enabled = true) {
  const fileInput = useRef<HTMLInputElement>(null);
  const folderInput = useRef<HTMLInputElement | null>(null);
  const [dragging, setDragging] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const latest = useRef(onPick);

  useEffect(() => {
    latest.current = onPick;
  });

  const deliver = useCallback((items: Item[]) => {
    if (!items.length) return setMessage('There are no files in that.');
    setMessage(null);
    latest.current(items);
  }, []);

  // A file dropped anywhere is taken, so a near miss never makes the browser open it.
  useEffect(() => {
    const hasFiles = (event: DragEvent) => event.dataTransfer?.types.includes('Files');
    const over = (event: DragEvent) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      setDragging(enabled);
    };
    const leave = (event: DragEvent) => {
      if (!event.relatedTarget) setDragging(false);
    };
    const drop = (event: DragEvent) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      setDragging(false);
      if (!enabled) return;
      setMessage('Reading what you dropped…');
      fromDrop(event.dataTransfer!).then(deliver, () =>
        setMessage('That couldn’t be read. Try “Choose files” or “Choose a folder”.'),
      );
    };
    window.addEventListener('dragover', over);
    window.addEventListener('dragleave', leave);
    window.addEventListener('drop', drop);
    return () => {
      window.removeEventListener('dragover', over);
      window.removeEventListener('dragleave', leave);
      window.removeEventListener('drop', drop);
    };
  }, [enabled, deliver]);

  const folderRef = useCallback((input: HTMLInputElement | null) => {
    folderInput.current = input;
    input?.setAttribute('webkitdirectory', '');
  }, []);

  const take = (event: ChangeEvent<HTMLInputElement>) => {
    const files = [...(event.target.files ?? [])];
    event.target.value = '';
    if (files.length) deliver(fromFileList(files));
  };

  return {
    dragging,
    message,
    chooseFiles: () => fileInput.current?.click(),
    chooseFolder: () => folderInput.current?.click(),
    inputs: enabled && (
      <>
        <input ref={fileInput} type="file" multiple hidden onChange={take} />
        <input ref={folderRef} type="file" hidden onChange={take} />
      </>
    ),
  };
}
