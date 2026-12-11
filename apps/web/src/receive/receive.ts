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
  | 'cancelled';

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
};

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
    | 'connectionRestored'
    | 'diskFull'
    | 'folderLost'
    | 'checkFailed'
    | 'reopened'
    | 'allReceived'
    | 'saved';
};

export type ReceiveEvent =
  Plain | { type: 'needsApproval'; code?: string } | { type: 'route'; via: Route };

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
    case 'senderLeft':
      return reaching || step === 'connected' ? to({ ended: 'left' }) : state;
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
      return step === 'review' || (receiving && mode === 'return')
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
    case 'connectionLost':
      if (step === 'connected') return to({ ended: 'lost' });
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
      return receiving && mode === 'corrupt' ? to({ mode: 'finishing', skipped: true }) : state;
    case 'allReceived':
      return receiving && mode === 'moving' ? to({ mode: 'finishing' }) : state;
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
