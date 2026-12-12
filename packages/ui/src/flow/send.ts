import type { Item, Offer } from './files';

// The sender's journey. Events from the person and from the engine go through here.
// "live" screens are driven by a real connection; without one, the sample controls
// send the engine's events.

export type Route = 'local' | 'direct' | 'relayed';

export type SenderLink = {
  approve(): void;
  reject(): void;
  revoke(): void;
  pause(value: boolean): void;
  cancel(): void;
  end(): void;
};

export type StartSender = (
  askFirst: boolean,
  emit: (event: SendEvent) => void,
  offer: Offer,
  /** What was picked, for a sender that reads the files outside the page. */
  items: Item[],
) => SenderLink;

export type SendState = {
  step: 'select' | 'review' | 'who' | 'link' | 'code' | 'connected' | 'transfer' | 'done';
  mode: 'moving' | 'paused' | 'lost' | 'finishing' | 'changed';
  ended:
    | 'mismatch'
    | 'cancelled'
    | 'revoked'
    | 'quit'
    | 'expired'
    | 'unreachable'
    | 'lost'
    | 'left'
    | 'declined'
    | null;
  confirm: 'revoke' | 'cancel' | 'quit' | null;
  items: Item[];
  name: string;
  askFirst: boolean;
  skipped: boolean;
  live: boolean;
  /** Sent on this network only: there is no link, nearby devices find it. */
  nearby: boolean;
  link: string;
  code: string;
  via: Route | null;
  /** What they have checked and written, as they report it. */
  progress: { bytes: number; saved: number };
  /** Files that could no longer be read here. */
  unreadable: number[];
};

export type SendEvent =
  | { type: 'picked'; items: Item[] }
  | { type: 'remove'; id: number }
  | { type: 'name'; name: string }
  | { type: 'askFirst'; value: boolean }
  | { type: 'ask'; what: 'revoke' | 'cancel' | 'quit' }
  | { type: 'linkReady'; link: string }
  | { type: 'recipientConnected'; code?: string }
  | { type: 'route'; via: Route }
  | { type: 'progress'; bytes: number; saved: number }
  | { type: 'unreadable'; file: number }
  | { type: 'saved'; count?: number }
  /** Where a transfer that runs outside the page now stands. */
  | { type: 'sync'; change: Partial<SendState> }
  | {
      type:
        // the person
        | 'continue'
        | 'back'
        | 'createLink'
        | 'codesMatch'
        | 'codesDiffer'
        | 'pause'
        | 'resume'
        | 'keep'
        | 'confirmed'
        | 'sendNewVersion'
        | 'skipFile'
        | 'restart'
        | 'newLink'
        // the engine
        | 'recipientLeft'
        | 'expired'
        | 'unreachable'
        | 'connectionLost'
        | 'connectionRestored'
        | 'sourceChanged'
        | 'accepted'
        | 'declined'
        | 'resending'
        | 'allSent';
    };

export const START: SendState = {
  step: 'select',
  mode: 'moving',
  ended: null,
  confirm: null,
  items: [],
  name: '',
  askFirst: true,
  skipped: false,
  live: false,
  nearby: false,
  link: '',
  code: '',
  via: null,
  progress: { bytes: 0, saved: 0 },
  unreadable: [],
};

export const startWith = (items: Item[]): SendState =>
  items.length ? { ...START, step: 'review', items } : START;

export function sendReducer(state: SendState, event: SendEvent): SendState {
  const { step, mode, ended } = state;
  const to = (change: Partial<SendState>): SendState => ({ ...state, confirm: null, ...change });
  const sending = step === 'transfer' && !ended;
  const waiting = step === 'link' || step === 'code';
  const afterApproval = state.live ? 'connected' : 'transfer';

  const fresh = { ...START, live: state.live };
  if (event.type === 'restart') return fresh;
  if (event.type === 'sync') {
    const moved =
      (event.change.step ?? step) !== step ||
      (event.change.ended !== undefined && event.change.ended !== ended);
    return { ...state, ...event.change, confirm: moved ? null : state.confirm };
  }
  if (event.type === 'newLink') {
    return ended && ended !== 'quit' ? { ...fresh, step: 'who', items: state.items } : state;
  }
  if (ended) return state;

  switch (event.type) {
    case 'picked':
      return step === 'select' || step === 'review'
        ? to({ step: 'review', items: [...state.items, ...event.items] })
        : state;
    case 'remove': {
      if (step !== 'review') return state;
      const items = state.items.filter((item) => item.id !== event.id);
      return to({ items, step: items.length ? 'review' : 'select' });
    }
    case 'name':
      return step === 'who' ? to({ name: event.name }) : state;
    case 'askFirst':
      return step === 'who' ? to({ askFirst: event.value }) : state;
    case 'continue':
      return step === 'review' ? to({ step: 'who' }) : state;
    case 'back':
      return step === 'who' ? to({ step: 'review' }) : state;
    case 'createLink':
      return step === 'who' ? to({ step: 'link' }) : state;
    case 'linkReady':
      return step === 'link' ? to({ link: event.link }) : state;
    case 'recipientConnected':
      if (step !== 'link') return state;
      return to({
        step: state.askFirst ? 'code' : afterApproval,
        mode: 'moving',
        code: event.code ?? '',
      });
    case 'recipientLeft':
      // Before approval the link is simply waiting again.
      if (step === 'code') return to({ step: 'link', code: '' });
      return step === 'connected' || (state.live && step === 'transfer')
        ? to({ ended: 'left' })
        : state;
    case 'accepted':
      return state.live && step === 'connected' ? to({ step: 'transfer', mode: 'moving' }) : state;
    case 'declined':
      return step === 'connected' ? to({ ended: 'declined' }) : state;
    case 'progress':
      return state.live && sending
        ? { ...state, progress: { bytes: event.bytes, saved: event.saved } }
        : state;
    case 'unreadable':
      return state.live && sending
        ? { ...state, unreadable: [...state.unreadable, event.file] }
        : state;
    case 'resending':
      return sending && mode === 'finishing' ? to({ mode: 'moving' }) : state;
    case 'route':
      return state.live ? { ...state, via: event.via } : state;
    case 'expired':
    case 'unreachable':
      return waiting ? to({ ended: event.type }) : state;
    case 'codesMatch':
      return step === 'code' ? to({ step: afterApproval, mode: 'moving' }) : state;
    case 'codesDiffer':
      return step === 'code' ? to({ ended: 'mismatch' }) : state;
    case 'pause':
      return sending && mode === 'moving' ? to({ mode: 'paused' }) : state;
    case 'resume':
      return sending && mode === 'paused' ? to({ mode: 'moving' }) : state;
    case 'connectionLost':
      // Picking a live transfer up again is not built yet, so it ends.
      if (step === 'connected' || (state.live && sending)) return to({ ended: 'lost' });
      return sending && (mode === 'moving' || mode === 'paused') ? to({ mode: 'lost' }) : state;
    case 'connectionRestored':
      return sending && mode === 'lost' ? to({ mode: 'moving' }) : state;
    case 'sourceChanged':
      return sending && mode === 'moving' ? to({ mode: 'changed' }) : state;
    case 'sendNewVersion':
      return sending && mode === 'changed' ? to({ mode: 'moving' }) : state;
    case 'skipFile':
      return sending && mode === 'changed' ? to({ mode: 'moving', skipped: true }) : state;
    case 'allSent':
      return sending && mode === 'moving' ? to({ mode: 'finishing' }) : state;
    case 'saved':
      // "Saved" only after the other side finished writing.
      if (state.live) {
        return sending
          ? to({ step: 'done', progress: { ...state.progress, saved: event.count ?? 0 } })
          : state;
      }
      return sending && mode === 'finishing' ? to({ step: 'done' }) : state;
    case 'ask': {
      const allowed =
        event.what === 'revoke'
          ? waiting
          : (sending && mode !== 'finishing') || (event.what === 'cancel' && step === 'connected');
      return allowed ? { ...state, confirm: event.what } : state;
    }
    case 'keep':
      return to({});
    case 'confirmed':
      if (state.confirm === 'revoke') return to({ ended: 'revoked' });
      // Quitting keeps the place; cancelling does not.
      if (state.confirm === 'quit') return to({ ended: 'quit' });
      if (state.confirm) return to({ ended: 'cancelled' });
      return state;
  }
}
