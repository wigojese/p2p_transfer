import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { media } from '../test/setup';
import { setupHeroGrid } from './heroGrid';
import { Landing } from './Landing';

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
  it('hands over what was picked', () => {
    const onPick = vi.fn();
    render(<Landing onPick={onPick} />);
    const input = document.querySelector<HTMLInputElement>('input[multiple]')!;
    fireEvent.change(input, { target: { files: [new File(['a'], 'one.txt')] } });
    expect(onPick.mock.calls[0]![0]).toMatchObject([{ name: 'one.txt', size: 1 }]);
  });

  it('offers a folder picker as well', () => {
    render(<Landing onPick={() => {}} />);
    expect(screen.getByRole('button', { name: 'Choose a folder' })).toBeTruthy();
    expect(document.querySelector('input[webkitdirectory]')).toBeTruthy();
  });

  it('offers receiving instead on a touch-only device', () => {
    media.delete(FINE);
    render(<Landing onPick={() => {}} />);
    expect(screen.queryByRole('button', { name: 'Choose files' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Send files' })).toBeNull();
    expect(screen.getAllByRole('link', { name: 'Receive with a link' })).not.toHaveLength(0);
    expect(screen.getByText(/Sending works from a computer/)).toBeTruthy();
  });
});
