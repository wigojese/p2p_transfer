// The recipient's journey. Order rules (docs/UX_FLOWS.md): nothing happens before Connect,
// nothing about the files before approval, nothing is written before Accept, and "saved"
// only after the browser has closed the file.

export type Ended =
  'offline' | 'nodirect' | 'expired' | 'revoked' | 'inuse' | 'refused' | 'declined' | 'cancelled';

export type ReceiveState = {
  step:
    | 'paste'
    | 'unsupported'
    | 'open'
    | 'connecting'
    | 'code'
    | 'review'
    | 'folder'
    | 'transfer'
    | 'done';
  mode: 'moving' | 'paused' | 'lost' | 'finishing' | 'disk' | 'permission' | 'corrupt' | 'return';
  ended: Ended | null;
  confirm: boolean;
  folderChosen: boolean;
  skipped: boolean;
};

export type ReceiveEvent = {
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
    | 'needsApproval'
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

export const START: ReceiveState = {
  step: 'paste',
  mode: 'moving',
  ended: null,
  confirm: false,
  folderChosen: false,
  skipped: false,
};

/** Only the shape is checked. The secret after "#" is never kept, logged or sent. */
export function isInvitation(address: string): boolean {
  try {
    const url = new URL(address.trim());
    return url.pathname === '/r' && /^#1\.[\w-]+\.[\w-]+$/.test(url.hash);
  } catch {
    return false;
  }
}

const CONNECT_ENDINGS = {
  offline: 'offline',
  noDirect: 'nodirect',
  expired: 'expired',
  revoked: 'revoked',
  inUse: 'inuse',
} as const;

export function receiveReducer(state: ReceiveState, event: ReceiveEvent): ReceiveState {
  const { step, mode, ended } = state;
  const to = (change: Partial<ReceiveState>): ReceiveState => ({
    ...state,
    confirm: false,
    ...change,
  });

  if (ended) {
    const again = event.type === 'retry' && (ended === 'offline' || ended === 'nodirect');
    return again ? to({ ended: null, step: 'connecting' }) : state;
  }
  const receiving = step === 'transfer';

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
      return step === 'connecting' ? to({ step: 'code' }) : state;
    case 'approved':
      return step === 'connecting' || step === 'code' ? to({ step: 'review' }) : state;
    case 'refused':
      return step === 'code' ? to({ ended: 'refused' }) : state;
    case 'offline':
    case 'noDirect':
    case 'expired':
    case 'revoked':
    case 'inUse':
      return step === 'connecting' ? to({ ended: CONNECT_ENDINGS[event.type] }) : state;
    case 'accept':
      return step === 'review' ? to({ step: 'folder' }) : state;
    case 'decline':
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
