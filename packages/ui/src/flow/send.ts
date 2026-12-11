import type { Item } from './files';

// The sender's journey. Events from the person and from the engine go through here;
// until the engine exists, the sample controls send the engine's events.

export type SendState = {
  step: 'select' | 'review' | 'who' | 'link' | 'code' | 'transfer' | 'done';
  mode: 'moving' | 'paused' | 'lost' | 'finishing' | 'changed';
  ended: 'mismatch' | 'cancelled' | 'revoked' | 'quit' | null;
  confirm: 'revoke' | 'cancel' | 'quit' | null;
  items: Item[];
  name: string;
  askFirst: boolean;
  skipped: boolean;
};

export type SendEvent =
  | { type: 'picked'; items: Item[] }
  | { type: 'remove'; id: number }
  | { type: 'name'; name: string }
  | { type: 'askFirst'; value: boolean }
  | { type: 'ask'; what: 'revoke' | 'cancel' | 'quit' }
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
        | 'recipientConnected'
        | 'connectionLost'
        | 'connectionRestored'
        | 'sourceChanged'
        | 'allSent'
        | 'saved';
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
};

export const startWith = (items: Item[]): SendState =>
  items.length ? { ...START, step: 'review', items } : START;

export function sendReducer(state: SendState, event: SendEvent): SendState {
  const { step, mode, ended } = state;
  const to = (change: Partial<SendState>): SendState => ({ ...state, confirm: null, ...change });
  const sending = step === 'transfer' && !ended;

  if (event.type === 'restart') return START;
  if (event.type === 'newLink')
    return ended && ended !== 'quit' ? to({ ...START, step: 'who', items: state.items }) : state;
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
    case 'recipientConnected':
      if (step !== 'link') return state;
      return to({ step: state.askFirst ? 'code' : 'transfer', mode: 'moving' });
    case 'codesMatch':
      return step === 'code' ? to({ step: 'transfer', mode: 'moving' }) : state;
    case 'codesDiffer':
      return step === 'code' ? to({ ended: 'mismatch' }) : state;
    case 'pause':
      return sending && mode === 'moving' ? to({ mode: 'paused' }) : state;
    case 'resume':
      return sending && mode === 'paused' ? to({ mode: 'moving' }) : state;
    case 'connectionLost':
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
      return sending && mode === 'finishing' ? to({ step: 'done' }) : state;
    case 'ask': {
      const allowed = event.what === 'revoke' ? step === 'link' : sending && mode !== 'finishing';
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
