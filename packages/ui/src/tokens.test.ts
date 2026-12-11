// @vitest-environment node
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const css = readFileSync(new URL('./tokens.css', import.meta.url), 'utf8');

function token(name: string): string {
  const value = new RegExp(`--${name}:\\s*(#[0-9a-f]{6})`).exec(css)?.[1];
  if (!value) throw new Error(`token --${name} not found`);
  return value;
}

function luminance(hex: string): number {
  const [r = 0, g = 0, b = 0] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const [high = 0, low = 0] = [luminance(token(a)), luminance(token(b))].sort((x, y) => y - x);
  return (high + 0.05) / (low + 0.05);
}

describe('colour contrast', () => {
  it.each([
    ['ink', 'page'],
    ['muted', 'page'],
    ['muted', 'soft'],
    ['muted', 'panel'],
    ['on-lead', 'lead'],
  ])('%s on %s is readable as text', (a, b) => {
    expect(contrast(a, b)).toBeGreaterThanOrEqual(4.5);
  });

  it.each([
    ['lead', 'page'],
    ['move', 'page'],
    ['edge', 'panel'],
  ])('%s on %s is visible as a graphic', (a, b) => {
    expect(contrast(a, b)).toBeGreaterThanOrEqual(3);
  });
});
