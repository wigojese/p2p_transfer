import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { media } from '../test/setup';
import { setupHeroGrid } from './heroGrid';
import { Landing } from './Landing';
import { describeDrop, formatSize } from './selection';

const FINE = '(any-pointer: fine)';
const REDUCE = '(prefers-reduced-motion: reduce)';

beforeEach(() => {
  media.clear();
  media.add(FINE);
});
afterEach(cleanup);

// A 200 by 120 hero holds five columns and three rows of 40px cells.
function grid() {
  const hero = document.createElement('section');
  Object.defineProperties(hero, { clientWidth: { value: 200 }, clientHeight: { value: 120 } });
  hero.getBoundingClientRect = () => ({ left: 0, top: 0 }) as DOMRect;
  const destroy = setupHeroGrid(hero);
  const cells = [...hero.querySelectorAll('i')];
  const point = (type: string, x: number, y: number, pointerType = 'mouse') =>
    hero.dispatchEvent(
      Object.assign(new MouseEvent(type, { clientX: x, clientY: y }), { pointerType }),
    );
  const lit = () => cells.filter((cell) => cell.style.backgroundColor !== '');
  return { hero, cells, point, lit, destroy };
}

describe('hero grid', () => {
  it('lights the cell under the pointer and fades the one just left', () => {
    const { cells, point, lit } = grid();
    expect(cells).toHaveLength(15);
    point('pointermove', 90, 50); // column 2, row 1
    expect(lit()).toEqual([cells[7]]);
    point('pointermove', 10, 10);
    expect(lit()).toEqual([cells[0]]);
    expect(cells[7]!.style.transition).toBe('background-color 900ms ease-out');
    point('pointermove', 50, 10);
    // The cell before last is dropped, so no longer trail builds up.
    expect(cells[7]!.style.transition).toBe('none');
    expect(cells[0]!.style.transition).toBe('background-color 900ms ease-out');
    point('pointerleave', 0, 0);
    expect(lit()).toEqual([]);
    expect(cells[1]!.style.transition).toBe('background-color 900ms ease-out');
  });

  it('stays still when reduced motion is asked for', () => {
    media.add(REDUCE);
    const { point, lit } = grid();
    point('pointermove', 90, 50);
    point('pointerdown', 90, 50, 'touch');
    expect(lit()).toEqual([]);
  });

  it('leaves no trail while a finger moves', () => {
    const { point, lit } = grid();
    point('pointermove', 90, 50, 'touch');
    expect(lit()).toEqual([]);
  });

  it('is hidden from assistive technology and removed cleanly', () => {
    const { hero, destroy } = grid();
    expect(hero.firstElementChild?.getAttribute('aria-hidden')).toBe('true');
    destroy();
    expect(hero.childElementCount).toBe(0);
  });
});

describe('choosing files', () => {
  it('says what was picked and that nothing was sent', () => {
    render(<Landing headingRef={null} />);
    const input = document.querySelector<HTMLInputElement>('input[multiple]')!;
    const files = [new File(['a'.repeat(1536)], 'one.txt'), new File(['b'], '<img src=x>.txt')];
    fireEvent.change(input, { target: { files } });
    expect(screen.getByRole('status').textContent).toBe('2 files, 1.5 KB');
    expect(screen.getByText(/Nothing has left this computer/)).toBeTruthy();
    expect(document.querySelector('img')).toBeNull();
  });

  it('offers a folder picker as well', () => {
    render(<Landing headingRef={null} />);
    expect(screen.getByRole('button', { name: 'Choose a folder' })).toBeTruthy();
    expect(document.querySelector('input[webkitdirectory]')).toBeTruthy();
  });

  it('claims no size for a dropped folder', () => {
    const folder = { webkitGetAsEntry: () => ({ isDirectory: true }) };
    const file = { webkitGetAsEntry: () => ({ isDirectory: false }) };
    const data = { items: [folder, file], files: [{}, {}] } as unknown as DataTransfer;
    expect(describeDrop(data)).toBe('1 folder and 1 file');
    expect(formatSize(0)).toBe('0 bytes');
    expect(formatSize(300 * 1024 ** 3)).toBe('300.0 GB');
  });

  it('offers receiving instead on a touch-only device', () => {
    media.delete(FINE);
    render(<Landing headingRef={null} />);
    expect(screen.queryByRole('button', { name: 'Choose files' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Send files' })).toBeNull();
    expect(screen.getAllByRole('link', { name: 'Receive with a link' })).not.toHaveLength(0);
    expect(screen.getByText(/Sending works from a computer/)).toBeTruthy();
  });
});
