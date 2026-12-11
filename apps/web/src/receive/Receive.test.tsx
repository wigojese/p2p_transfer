import { SAMPLE_ITEMS } from '@passage/ui/flow';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { media } from '../test/setup';
import { isInvitation, receiveReducer, START, type ReceiveEvent } from './receive';
import { ReceiveFlow } from './ReceiveFlow';

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(window, 'showDirectoryPicker');
  window.history.replaceState(null, '', '/');
});

const run = (...types: ReceiveEvent['type'][]) =>
  types.reduce((state, type) => receiveReducer(state, { type }), START);
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const showsAFile = () => SAMPLE_ITEMS.some((item) => document.body.textContent.includes(item.name));
const arriveWithLink = () => {
  Object.assign(window, { showDirectoryPicker: () => {} });
  window.history.replaceState(null, '', '/r#1.sample-room.sample-secret');
  render(<ReceiveFlow />);
};

describe('order rules', () => {
  it('does nothing until Connect is pressed', () => {
    expect(run('linkRead', 'needsApproval', 'approved', 'accept').step).toBe('open');
  });

  it('writes nothing before Accept and a chosen folder', () => {
    const reviewed = ['linkRead', 'connect', 'approved'] as const;
    expect(run(...reviewed, 'startReceiving', 'allReceived').step).toBe('review');
    expect(run(...reviewed, 'accept', 'startReceiving').step).toBe('folder');
    expect(run(...reviewed, 'accept', 'chooseFolder', 'startReceiving').step).toBe('transfer');
  });

  it('says saved only after the finishing wait', () => {
    const moving = [
      'linkRead',
      'connect',
      'approved',
      'accept',
      'chooseFolder',
      'startReceiving',
    ] as const;
    expect(run(...moving, 'saved').step).toBe('transfer');
    expect(run(...moving, 'allReceived', 'saved').step).toBe('done');
  });

  it('shows nothing about the files before the sender approves', () => {
    arriveWithLink();
    expect(showsAFile()).toBe(false);
    press('Connect');
    expect(showsAFile()).toBe(false);
    press('Sender asks to approve you');
    expect(showsAFile()).toBe(false);
    press('They approve');
    expect(showsAFile()).toBe(true);
  });
});

describe('arriving', () => {
  it('warns before connecting when the browser cannot save to disk', () => {
    window.history.replaceState(null, '', '/r#1.sample-room.sample-secret');
    render(<ReceiveFlow />);
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(
      'Open this link in Chrome or Edge',
    );
    expect(screen.queryByRole('button', { name: 'Connect' })).toBeNull();
    expect(document.body.innerHTML).not.toContain('sample-secret');
  });

  it('sends a phone to a computer rather than to another browser', () => {
    media.delete('(any-pointer: fine)');
    window.history.replaceState(null, '', '/r#1.sample-room.sample-secret');
    render(<ReceiveFlow />);
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(
      'Open this link on a computer',
    );
    media.add('(any-pointer: fine)');
  });

  it('accepts only a complete link', () => {
    expect(isInvitation('https://example.invalid/r#1.room.secret')).toBe(true);
    expect(isInvitation('https://example.invalid/r')).toBe(false);
    expect(isInvitation('https://example.invalid/r#1.room')).toBe(false);
    expect(isInvitation('not a link')).toBe(false);
    Object.assign(window, { showDirectoryPicker: () => {} });
    render(<ReceiveFlow />);
    const input = screen.getByLabelText('Paste the link you were sent');
    fireEvent.change(input, { target: { value: 'https://example.invalid/r' } });
    press('Continue');
    expect(input.getAttribute('aria-invalid')).toBe('true');
    fireEvent.change(input, { target: { value: 'https://example.invalid/r#1.room.secret' } });
    press('Continue');
    expect(screen.getByRole('button', { name: 'Connect' })).toBeTruthy();
  });

  it('marks every connected screen as a sample', () => {
    arriveWithLink();
    expect(screen.getByText('Sample screens.')).toBeTruthy();
  });
});
