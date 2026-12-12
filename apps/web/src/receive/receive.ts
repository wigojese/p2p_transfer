// The recipient's journey. Order rules (docs/UX_FLOWS.md): nothing happens before Connect,
// nothing about the files before approval, nothing is written before Accept, and "saved"
// only after the browser has closed the file.

import type { Route } from '@passage/ui/flow';

export type Ended =
  | 'unreachable'
  | 'lost'
  | 'left'
  | 'closed'
  | 'offline'
  | 'nodirect'
  | 'expired'
  | 'revoked'
  | 'inuse'
  | 'refused'
  | 'declined'
  | 'cancelled'
  | 'broken';

export type ReceiveState = {
  step:
    | 'paste'
    | 'unsupported'
    | 'open'
    | 'connecting'
    | 'code'
    | 'review'
    | 'connected'
    | 'folder'
    | 'transfer'
    | 'done';
  mode: 'moving' | 'paused' | 'lost' | 'finishing' | 'disk' | 'permission' | 'corrupt' | 'return';
  ended: Ended | null;
  confirm: boolean;
  folderChosen: boolean;
  skipped: boolean;
  live: boolean;
  code: string;
  via: Route | null;
  /** What the sender offers, with names already made safe. Null in the sample screens. */
  offer: Offer | null;
  folder: { name: string; renamed: [string, string][] } | null;
  progress: { bytes: number; saved: number; file: number };
  /** The file a problem is about. */
  stuck: number;
  /** Files left out. */
  missing: number[];
};

export type Offer = { name: string; paths: string[][]; sizes: number[] };

type Plain = {
  type:
    // the person
    | 'linkRead'
    | 'unsupported'
    | 'continueAnyway'
    | 'connect'
    | 'cancelConnect'
    | 'retry'
    | 'accept'
    | 'decline'
    | 'chooseFolder'
    | 'startReceiving'
    | 'pause'
    | 'resume'
    | 'ask'
    | 'keep'
    | 'confirmed'
    | 'spaceFreed'
    | 'anotherDrive'
    | 'allowAccess'
    | 'retryFile'
    | 'finishWithout'
    // the engine
    | 'unreachable'
    | 'senderLeft'
    | 'approved'
    | 'refused'
    | 'offline'
    | 'noDirect'
    | 'expired'
    | 'revoked'
    | 'inUse'
    | 'connectionLost'
    | 'reconnecting'
    | 'connectionRestored'
    | 'diskFull'
    | 'folderLost'
    | 'checkFailed'
    | 'reopened'
    | 'allReceived'
    | 'saved'
    | 'failed';
};

export type ReceiveEvent =
  | Plain
  | { type: 'needsApproval'; code?: string }
  | { type: 'route'; via: Route }
  | { type: 'offer'; offer: Offer }
  | { type: 'folderReady'; folder: NonNullable<ReceiveState['folder']> }
  | { type: 'progress'; bytes: number; saved: number; file: number }
  | { type: 'trouble'; kind: 'disk' | 'folder' | 'corrupt'; file: number }
  | { type: 'done'; saved: number; skipped: number[] }
  /** A transfer this page kept its place in is found: pick up where it left off. */
  | {
      type: 'returning';
      offer: Offer;
      folder: NonNullable<ReceiveState['folder']>;
      progress: ReceiveState['progress'];
    };

export const START: ReceiveState = {
  step: 'paste',
  mode: 'moving',
  ended: null,
  confirm: false,
  folderChosen: false,
  skipped: false,
  live: false,
  code: '',
  via: null,
  offer: null,
  folder: null,
  progress: { bytes: 0, saved: 0, file: 0 },
  stuck: 0,
  missing: [],
};

const CONNECT_ENDINGS = {
  offline: 'offline',
  noDirect: 'nodirect',
  expired: 'expired',
  revoked: 'revoked',
  inUse: 'inuse',
  unreachable: 'unreachable',
} as const;

export function receiveReducer(state: ReceiveState, event: ReceiveEvent): ReceiveState {
  const { step, mode, ended } = state;
  const to = (change: Partial<ReceiveState>): ReceiveState => ({
    ...state,
    confirm: false,
    ...change,
  });

  if (ended) {
    const again =
      event.type === 'retry' &&
      (ended === 'offline' || ended === 'nodirect' || ended === 'unreachable');
    return again ? to({ ended: null, step: 'connecting' }) : state;
  }
  const receiving = step === 'transfer';
  const reaching = step === 'connecting' || step === 'code';

  switch (event.type) {
    case 'returning':
      return step === 'open'
        ? to({
            step: 'transfer',
            mode: 'return',
            offer: event.offer,
            folder: event.folder,
            progress: event.progress,
          })
        : state;
    case 'linkRead':
      return step === 'paste' ? to({ step: 'open' }) : state;
    case 'unsupported':
      return step === 'paste' ? to({ step: 'unsupported' }) : state;
    case 'continueAnyway':
      return step === 'unsupported' ? to({ step: 'open' }) : state;
    case 'connect':
      return step === 'open' ? to({ step: 'connecting' }) : state;
    case 'cancelConnect':
      return step === 'connecting' ? to({ step: 'open' }) : state;
    case 'retry':
      return state;
    case 'needsApproval':
      return step === 'connecting' ? to({ step: 'code', code: event.code ?? '' }) : state;
    case 'approved':
      return reaching ? to({ step: state.live ? 'connected' : 'review' }) : state;
    case 'route':
      return state.live ? { ...state, via: event.via } : state;
    case 'refused':
      return reaching ? to({ ended: 'refused' }) : state;
    case 'senderLeft': {
      const during = state.live && (step === 'review' || step === 'folder' || receiving);
      return reaching || step === 'connected' || during ? to({ ended: 'left' }) : state;
    }
    case 'offer':
      return step === 'connected' ? to({ step: 'review', offer: event.offer }) : state;
    case 'folderReady':
      return step === 'folder' ? to({ folderChosen: true, folder: event.folder }) : state;
    case 'progress': {
      const { bytes, saved, file } = event;
      return receiving ? { ...state, progress: { bytes, saved, file } } : state;
    }
    case 'trouble': {
      if (!receiving) return state;
      const next = event.kind === 'folder' ? 'permission' : event.kind;
      return to({ mode: next, stuck: event.file });
    }
    case 'done':
      return receiving
        ? to({
            step: 'done',
            progress: { ...state.progress, saved: event.saved },
            missing: event.skipped,
          })
        : state;
    case 'failed':
      return to({ ended: 'broken' });
    case 'offline':
    case 'noDirect':
    case 'expired':
    case 'revoked':
    case 'inUse':
    case 'unreachable':
      return reaching ? to({ ended: CONNECT_ENDINGS[event.type] }) : state;
    case 'accept':
      return step === 'review' ? to({ step: 'folder' }) : state;
    case 'decline':
      if (step === 'connected') return to({ ended: 'closed' });
      return step === 'review' || step === 'folder' || (receiving && mode === 'return')
        ? to({ ended: 'declined' })
        : state;
    case 'chooseFolder':
      return step === 'folder' ? to({ folderChosen: true }) : state;
    case 'startReceiving':
      return step === 'folder' && state.folderChosen
        ? to({ step: 'transfer', mode: 'moving' })
        : state;
    case 'pause':
      return receiving && mode === 'moving' ? to({ mode: 'paused' }) : state;
    case 'resume':
      return receiving && mode === 'paused' ? to({ mode: 'moving' }) : state;
    case 'reconnecting':
      // The page is trying again by itself; nothing is lost while it does.
      return receiving && (mode === 'moving' || mode === 'paused') ? to({ mode: 'lost' }) : state;
    case 'connectionLost':
      // The connection ended for good: there is no recipient key to come back with.
      if (
        step === 'connected' ||
        (state.live && (receiving || step === 'review' || step === 'folder'))
      ) {
        return to({ ended: 'lost' });
      }
      return receiving && (mode === 'moving' || mode === 'paused') ? to({ mode: 'lost' }) : state;
    case 'connectionRestored':
      return receiving && mode === 'lost' ? to({ mode: 'moving' }) : state;
    case 'diskFull':
      return receiving && mode === 'moving' ? to({ mode: 'disk' }) : state;
    case 'folderLost':
      return receiving && mode === 'moving' ? to({ mode: 'permission' }) : state;
    case 'checkFailed':
      return receiving && mode === 'moving' ? to({ mode: 'corrupt' }) : state;
    case 'reopened':
      return receiving && mode === 'moving' ? to({ mode: 'return' }) : state;
    case 'spaceFreed':
      return receiving && mode === 'disk' ? to({ mode: 'moving' }) : state;
    case 'anotherDrive':
      return receiving && mode === 'disk' ? to({ step: 'folder', folderChosen: false }) : state;
    case 'allowAccess':
      return receiving && (mode === 'permission' || mode === 'return')
        ? to({ mode: 'moving' })
        : state;
    case 'retryFile':
      return receiving && mode === 'corrupt' ? to({ mode: 'moving' }) : state;
    case 'finishWithout':
      return receiving && mode === 'corrupt'
        ? to({ mode: state.live ? 'moving' : 'finishing', skipped: true })
        : state;
    case 'allReceived':
      return receiving && (mode === 'moving' || mode === 'paused')
        ? to({ mode: 'finishing' })
        : state;
    case 'saved':
      return receiving && mode === 'finishing' ? to({ step: 'done' }) : state;
    case 'ask':
      return receiving && mode !== 'finishing' ? { ...state, confirm: true } : state;
    case 'keep':
      return to({});
    case 'confirmed':
      return state.confirm ? to({ ended: 'cancelled' }) : state;
  }
}
