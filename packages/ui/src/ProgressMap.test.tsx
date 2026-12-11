import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { ProgressMap } from './ProgressMap';

afterEach(cleanup);

const count = (cell: string) => document.querySelectorAll(`[data-cell="${cell}"]`).length;

describe('ProgressMap', () => {
  it('is never full before every byte is verified', () => {
    render(<ProgressMap done={999_999} total={1_000_000} valueText="almost" />);
    expect(count('checked')).toBe(149);
    expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('99');
  });

  it('is full, with nothing moving, when done', () => {
    render(<ProgressMap done={10} total={10} valueText="done" />);
    expect(count('checked')).toBe(150);
    expect(count('moving')).toBe(0);
  });

  it('shows held cells instead of moving ones when paused', () => {
    render(<ProgressMap done={5} total={10} held valueText="paused" />);
    expect(count('held')).toBe(2);
    expect(count('moving')).toBe(0);
  });

  it('shows nothing checked for an empty or unknown total', () => {
    render(<ProgressMap done={0} total={0} valueText="waiting" />);
    expect(count('checked')).toBe(0);
  });
});
