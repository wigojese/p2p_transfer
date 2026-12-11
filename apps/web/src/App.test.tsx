import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { App } from './App';

afterEach(cleanup);

const open = (url: string) => {
  window.history.replaceState(null, '', url);
  render(<App />);
};
const title = () => screen.getByRole('heading', { level: 1 }).textContent;

describe('routes', () => {
  it('leaves the secret part of a receive link untouched and unshown', () => {
    open('/r#1.sample-room.sample-secret');
    expect(title()).toBe('Open this link in Chrome or Edge');
    expect(window.location.hash).toBe('#1.sample-room.sample-secret');
    expect(document.body.innerHTML).not.toContain('sample-secret');
  });

  it('moves between pages and moves focus to the new heading', () => {
    open('/');
    act(() => {
      fireEvent.click(screen.getByRole('link', { name: 'Privacy details' }));
    });
    expect(window.location.pathname).toBe('/privacy');
    expect(title()).toBe('Who can see what');
    expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1 }));
  });

  it('says so when a page does not exist', () => {
    open('/nothing-here');
    expect(title()).toBe('Page not found');
  });
});
