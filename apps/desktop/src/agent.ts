// The window's view of the Passage Agent. The agent owns the transfers; this only
// shows what it says and passes on what the person does. File paths never come here.
import {
  START,
  type Item,
  type SendEvent,
  type SenderLink,
  type SendState,
  type StartSender,
} from '@passage/ui/flow';
import { Channel, invoke } from '@tauri-apps/api/core';

export type Status =
  | 'waiting'
  | 'code'
  | 'connected'
  | 'sending'
  | 'finishing'
  | 'away'
  | 'done'
  | 'declined'
  | 'mismatch'
  | 'revoked'
  | 'cancelled'
  | 'expired'
  | 'left'
  | 'lost'
  | 'unreachable'
  | 'interrupted';

export type Transfer = {
  id: string;
  created: number;
  name: string;
  askFirst: boolean;
  items: { name: string; folder: boolean; files: number; size: number }[];
  files: number;
  size: number;
  status: Status;
  link: string;
  code: string;
  route: 'local' | 'direct' | null;
  bytes: number;
  saved: number;
  paused: boolean;
  unreadable: number;
  /** This computer is the one receiving. */
  receiving: boolean;
  /** On this network only. */
  lan: boolean;
  /** Receiving nearby: the person said the code matches. */
  confirmed: boolean;
  note: string;
};

export type Settings = {
  startAtLogin: boolean;
  continueOnClose: boolean;
  preventSleep: boolean;
};

export type Snapshot = {
  ready: boolean;
  transfers: Transfer[];
  settings: Settings;
  pausedAll: boolean;
  /** Devices nearby that are waiting to send, while a screen is looking. */
  nearby: { id: string; name: string }[];
  problem: string;
  /** The window was asked to close and doing so stops the transfers. */
  closing: boolean;
};

type Reply =
  | {
      msg: 'state';
      transfers: Transfer[];
      settings: Settings;
      pausedAll: boolean;
      nearby: Snapshot['nearby'];
    }
  | { msg: 'created'; id: string }
  | { msg: 'failed'; what: string }
  | { msg: 'dropped'; items: Picked[] }
  | { msg: 'closing' }
  | { msg: 'gone' };

type Picked = Omit<Item, 'leftOut'> & { leftOut?: number };

export const ACTIVE: Status[] = ['waiting', 'code', 'connected', 'sending', 'finishing', 'away'];

let snapshot: Snapshot = {
  ready: false,
  transfers: [],
  settings: { startAtLogin: false, continueOnClose: true, preventSleep: false },
  pausedAll: false,
  nearby: [],
  problem: '',
  closing: false,
};
const listeners = new Set<() => void>();
const droppers = new Set<(items: Item[]) => void>();
/** Whoever asked for a new link, until the agent names it. */
let creating: ((id: string | null) => void) | null = null;

const set = (change: Partial<Snapshot>) => {
  snapshot = { ...snapshot, ...change };
  for (const listener of listeners) listener();
};

export const read = () => snapshot;
export function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function request(message: Record<string, unknown>) {
  invoke('request', { request: message }).catch(() =>
    set({ problem: 'The background part of Passage is not answering. Close and open the app.' }),
  );
}

function hear(reply: Reply) {
  if (reply.msg === 'state') {
    const { transfers, settings, pausedAll, nearby } = reply;
    set({ ready: true, transfers, settings, pausedAll, nearby: nearby ?? [] });
  } else if (reply.msg === 'created') {
    creating?.(reply.id);
    creating = null;
  } else if (reply.msg === 'failed') {
    creating?.(null);
    creating = null;
    set({ problem: reply.what });
  } else if (reply.msg === 'dropped') {
    for (const take of droppers) take(reply.items);
  } else if (reply.msg === 'closing') {
    set({ closing: true });
  } else {
    set({ ready: false, problem: 'Passage stopped in the background. Open the app again.' });
  }
}

export function connect() {
  const page = new Channel<Reply>();
  page.onmessage = hear;
  invoke('connect', { page }).catch((error) => set({ problem: String(error) }));
}

export const native = {
  choose: (folder: boolean) => invoke<Item[]>('pick', { folder }),
  onDrop(take: (items: Item[]) => void) {
    droppers.add(take);
    return () => {
      droppers.delete(take);
    };
  },
};

/** Shown at once; the agent's next word replaces it, also if it refused. */
export function choose(settings: Settings) {
  set({ settings });
  request({ cmd: 'settings', settings });
}

export const dismiss = () => set({ problem: '' });
export const keepOpen = () => set({ closing: false });
export const leave = (stop: boolean) => void invoke('leave', { stop });

const ENDED: Partial<Record<Status, SendState['ended']>> = {
  declined: 'declined',
  mismatch: 'mismatch',
  revoked: 'revoked',
  cancelled: 'cancelled',
  expired: 'expired',
  left: 'left',
  lost: 'lost',
  unreachable: 'unreachable',
  interrupted: 'quit',
};

const STEP: Partial<Record<Status, SendState['step']>> = {
  waiting: 'link',
  code: 'code',
  connected: 'connected',
  sending: 'transfer',
  finishing: 'transfer',
  away: 'transfer',
  done: 'done',
};

/** What the sending screens show for a transfer as the agent has it. */
export function view(transfer: Transfer): Partial<SendState> {
  const { status } = transfer;
  return {
    step: STEP[status] ?? 'link',
    mode:
      status === 'finishing'
        ? 'finishing'
        : status === 'away'
          ? 'lost'
          : transfer.paused
            ? 'paused'
            : 'moving',
    ended: ENDED[status] ?? null,
    askFirst: transfer.askFirst,
    nearby: transfer.lan,
    name: transfer.name,
    link: transfer.link,
    code: transfer.code.replace(/^(\d{3})/, '$1 '),
    via: transfer.route,
    progress: { bytes: transfer.bytes, saved: transfer.saved },
    unreadable: Array.from({ length: transfer.unreadable }, (_, i) => i),
  };
}

export function opened(transfer: Transfer): SendState {
  // Only the count of files and the sizes are kept, which is all the screens need here.
  const items = transfer.items.map((item, id) => ({
    id,
    name: item.name,
    folder: item.folder,
    size: item.size,
    contents: Array.from({ length: item.files }, () => ({ path: '', size: 0 })),
  }));
  return { ...START, ...view(transfer), items, live: true };
}

/** Follows one transfer and passes on what the person does to it. */
function follow(emit: (event: SendEvent) => void, known: string | null) {
  let id = known;
  let last: Transfer | undefined;
  const update = () => {
    const now = snapshot.transfers.find((transfer) => transfer.id === id);
    if (!now || now === last) return;
    last = now;
    emit({ type: 'sync', change: view(now) });
  };
  const stop = subscribe(update);
  update();
  const tell = (cmd: string, more?: object) => id && request({ cmd, id, ...more });
  const link: SenderLink = {
    approve: () => tell('approve'),
    reject: () => tell('reject'),
    revoke: () => tell('revoke'),
    pause: (value) => tell('pause', { value }),
    cancel: () => tell('cancel'),
    // Leaving the screen never stops a transfer.
    end: stop,
  };
  return {
    link,
    named(created: string | null) {
      id = created;
      if (!id) emit({ type: 'sync', change: { step: 'who' } });
      update();
    },
  };
}

/** The next link to send is made for this network only. Set by the screen that asks. */
let nearbyOnly = false;
export const sendNearby = (value: boolean) => {
  nearbyOnly = value;
};

export const start: StartSender = (askFirst, emit, offer, items) => {
  const followed = follow(emit, null);
  creating = followed.named;
  request({
    cmd: 'create',
    picks: items.map((item) => item.id),
    name: offer.name,
    askFirst: askFirst || nearbyOnly,
    lan: nearbyOnly,
  });
  return followed.link;
};

/** Receiving. The agent names the new transfer, and `named` is told which. */
export function receive(link: string, named: (id: string | null) => void) {
  creating = named;
  request({ cmd: 'receive', link });
}
export function join(nearby: string, named: (id: string | null) => void) {
  creating = named;
  request({ cmd: 'join', nearby });
}
/** Looks for devices nearby only while a screen shows them. */
export const look = (on: boolean) => request({ cmd: 'nearby', on });
/** The person picks the folder in Windows' dialog; the agent saves there. */
export async function accept(id: string) {
  const place = await invoke<number | null>('pick_place');
  if (place !== null && place !== undefined) request({ cmd: 'accept', id, place });
}

export const resume = (id: string) => (emit: (event: SendEvent) => void) => follow(emit, id).link;
