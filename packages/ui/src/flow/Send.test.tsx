import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { formatSize, fromDrop, fromFileList, toItems, totals } from './files';
import { sendReducer, START, startWith, type SendEvent } from './send';
import { SendFlow } from './SendFlow';

afterEach(cleanup);

const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const heading = () => screen.getByRole('heading', { level: 1 }).textContent;
const file = (name: string, size = 1) => new File(['x'.repeat(size)], name);

describe('file lists', () => {
  it('groups a folder and keeps loose files apart', () => {
    const items = toItems([
      { path: 'Shoot/a.raw', file: file('a.raw', 3) },
      { path: 'notes.txt', file: file('notes.txt', 2) },
      { path: 'Shoot/day 2/b.raw', file: file('b.raw', 5) },
    ]);
    expect(items.map((item) => [item.name, item.folder, item.size])).toEqual([
      ['Shoot', true, 8],
      ['notes.txt', false, 2],
    ]);
    expect(items[0]!.contents.map((entry) => entry.path)).toEqual(['a.raw', 'day 2/b.raw']);
    expect(totals(items)).toEqual({ files: 3, size: 10 });
    expect(formatSize(0)).toBe('0 bytes');
    expect(formatSize(1)).toBe('1 byte');
    expect(formatSize(300 * 1024 ** 3)).toBe('300.0 GB');
  });

  it('lists a dropped folder all the way down, across batches', async () => {
    const entry = (name: string) => ({
      name,
      isFile: true,
      file: (done: (value: File) => void) => done(file(name)),
    });
    const folder = (name: string, batches: unknown[][]) => ({
      name,
      isFile: false,
      createReader: () => ({
        readEntries: (done: (value: unknown[]) => void) => done(batches.shift() ?? []),
      }),
    });
    const root = folder('top', [[entry('one')], [folder('sub', [[entry('two')]])]]);
    const data = {
      items: [{ webkitGetAsEntry: () => root }],
      files: [],
    } as unknown as DataTransfer;
    const [item] = await fromDrop(data);
    expect(item!.name).toBe('top');
    expect(item!.contents.map((found) => found.path)).toEqual(['one', 'sub/two']);
  });
});

const run = (...types: SendEvent['type'][]) =>
  types.reduce(
    (state, type) => sendReducer(state, { type } as SendEvent),
    startWith(fromFileList([file('a')])),
  );

describe('sending order', () => {
  it('sends nothing until the codes are compared', () => {
    const linked = ['continue', 'createLink', 'recipientConnected'] as const;
    expect(run(...linked, 'allSent').step).toBe('code');
    expect(run(...linked, 'codesDiffer', 'codesMatch').ended).toBe('mismatch');
    expect(run(...linked, 'codesMatch').step).toBe('transfer');
  });

  it('says saved only after the other side finishes', () => {
    const moving = ['continue', 'createLink', 'recipientConnected', 'codesMatch'] as const;
    expect(run(...moving, 'saved').step).toBe('transfer');
    expect(run(...moving, 'allSent', 'saved').step).toBe('done');
  });

  it('returns to choosing when the last item is removed', () => {
    const state = startWith(fromFileList([file('a')]));
    expect(sendReducer(state, { type: 'remove', id: state.items[0]!.id })).toEqual(START);
  });
});

describe('send screens', () => {
  it('lists the real choice, then stops using it once the screens are samples', () => {
    render(<SendFlow platform="web" initial={startWith(fromFileList([file('<img src=x>')]))} />);
    expect(screen.getByText('<img src=x>')).toBeTruthy();
    expect(document.querySelector('img')).toBeNull();
    expect(screen.queryByText('Sample screens.')).toBeNull();
    press('Continue');
    press('Create link');
    expect(screen.getByText('Sample screens.')).toBeTruthy();
    for (const name of ['They open the link', 'It matches, send', 'All data arrives']) press(name);
    press('They finish saving');
    expect(heading()).toBe('Saved on their computer');
    expect(document.body.textContent).not.toContain('<img src=x>');
    expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1 }));
  });

  it('never drops keyboard focus when a button goes away', () => {
    const items = fromFileList([file('a'), file('b')]);
    render(<SendFlow platform="web" initial={startWith(items)} />);
    const use = (name: string) => {
      screen.getByRole('button', { name }).focus();
      press(name);
    };
    use('Remove a');
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Remove b');
    use('Continue');
    use('Create link');
    use('They open the link');
    use('It matches, send');
    use('Pause');
    expect(document.activeElement?.textContent).toBe('Resume');
    use('Resume');
    use('Connection drops');
    expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1 }));
  });

  it('asks before cancelling, and keeping goes back', () => {
    render(<SendFlow platform="app" initial={{ ...START, step: 'transfer' }} />);
    press('Cancel transfer');
    const dialog = screen.getByRole('dialog', { name: 'Cancel this transfer?' });
    fireEvent(dialog, new Event('cancel', { cancelable: true })); // Escape
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(heading()).toBe('Sending');
    press('You close the app');
    press('Quit');
    expect(heading()).toBe('Passage was closed');
    expect(screen.queryByRole('button', { name: 'Make a new link' })).toBeNull();
  });
});
