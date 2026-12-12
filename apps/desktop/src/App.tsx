import { Button, Logo } from '@passage/ui';
import { Confirm, formatSize, plural, SendFlow } from '@passage/ui/flow';
import { useEffect, useState, useSyncExternalStore } from 'react';
import * as agent from './agent';
import { ACTIVE, type Settings, type Transfer } from './agent';
import { ReceiveStart, ReceiveView } from './Receive';

type Screen =
  { name: 'new'; round: number } | { name: 'list' | 'settings' | 'receive' } | { id: string };

const WORDS: Record<Transfer['status'], string> = {
  waiting: 'Waiting for them to open the link',
  code: 'Compare codes to approve',
  connected: 'They are looking at the list',
  sending: 'Sending',
  finishing: 'They are saving it',
  away: 'Waiting for them to come back',
  done: 'Saved on their computer',
  declined: 'They declined',
  mismatch: 'Codes did not match',
  revoked: 'Link revoked',
  cancelled: 'You stopped it',
  expired: 'Link expired',
  left: 'They disconnected',
  lost: 'Connection lost',
  unreachable: 'Connection server unreachable',
  interrupted: 'Stopped when Passage closed',
};

// What each status says when this computer is the one receiving.
const RECEIVING: Partial<Record<Transfer['status'], string>> = {
  waiting: 'Connecting',
  code: 'Compare codes',
  connected: 'Waiting for you to choose where to save',
  sending: 'Receiving',
  finishing: 'Finishing the last file',
  away: 'Connecting again',
  done: 'Saved on this computer',
  declined: 'The sender turned this down',
  mismatch: 'Codes did not match',
  cancelled: 'You stopped it',
  left: 'The sender stopped sending',
  lost: 'Connection lost',
  unreachable: 'The sender couldn’t be reached',
  interrupted: 'Stopped when Passage closed',
};

function words(transfer: Transfer) {
  if (transfer.paused) return 'Paused';
  if (transfer.receiving) return RECEIVING[transfer.status] ?? WORDS[transfer.status];
  if (transfer.status === 'done' && transfer.saved < transfer.files) {
    return 'Finished, with files missing';
  }
  return WORDS[transfer.status];
}

const title = ({ items, receiving, name }: Transfer) =>
  !items.length
    ? receiving
      ? name || 'Receiving'
      : 'Files'
    : items.length === 1
      ? items[0]!.name
      : `${items[0]?.name} and ${items.length - 1} more`;

function List({ open }: { open: (id: string) => void }) {
  const { transfers, pausedAll } = useSyncExternalStore(agent.subscribe, agent.read);
  const active = transfers.some((transfer) => ACTIVE.includes(transfer.status));
  const finished = transfers.some((transfer) => !ACTIVE.includes(transfer.status));
  return (
    <section className="desktop-panel" aria-labelledby="transfers">
      <h1 id="transfers">Transfers</h1>
      {!transfers.length && <p className="muted">Nothing has been sent or received here yet.</p>}
      <ul className="desktop-rows">
        {transfers.map((transfer) => {
          const running = ACTIVE.includes(transfer.status);
          return (
            <li key={transfer.id}>
              <div>
                <b>{title(transfer)}</b>
                <span className="muted">
                  {plural(transfer.files, 'file')}, {formatSize(transfer.size)}.{' '}
                  {new Date(transfer.created).toLocaleString()}
                </span>
                <span>
                  {words(transfer)}
                  {transfer.status === 'sending' &&
                    transfer.size > 0 &&
                    `, ${Math.floor((transfer.bytes / transfer.size) * 100)}%`}
                </span>
              </div>
              {running ? (
                <Button onClick={() => open(transfer.id)}>Open</Button>
              ) : (
                <Button onClick={() => agent.request({ cmd: 'remove', id: transfer.id })}>
                  Remove
                </Button>
              )}
            </li>
          );
        })}
      </ul>
      <div className="flow-actions">
        {(active || pausedAll) && (
          <Button onClick={() => agent.request({ cmd: 'pauseAll', value: !pausedAll })}>
            {pausedAll ? 'Resume all' : 'Pause all'}
          </Button>
        )}
        {finished && (
          <Button onClick={() => agent.request({ cmd: 'clearHistory' })}>Clear history</Button>
        )}
      </div>
      <p className="muted">
        History is kept on this computer only: names, sizes and how it ended. No links, codes or
        contents. A transfer you receive does not carry on after Passage restarts. While a transfer
        is under way, what it needs to carry on after a restart, such as where the files are, is
        also kept, protected for your Windows account, and deleted when the transfer ends.
      </p>
    </section>
  );
}

const CHOICES: [keyof Settings, string, string][] = [
  [
    'continueOnClose',
    'Keep sending when this window closes',
    'Passage stays in the system tray while a link or transfer is live.',
  ],
  [
    'preventSleep',
    'Stop this computer sleeping while sending',
    'Closing the lid or pressing the power button still puts it to sleep.',
  ],
  [
    'startAtLogin',
    'Start in the background when you sign in to Windows',
    'Adds one entry for your account only. No administrator rights.',
  ],
];

function Options() {
  const { settings, transfers } = useSyncExternalStore(agent.subscribe, agent.read);
  const [quitting, setQuitting] = useState(false);
  const active = transfers.some((transfer) => ACTIVE.includes(transfer.status));
  return (
    <section className="desktop-panel" aria-labelledby="settings">
      <h1 id="settings">Settings</h1>
      {CHOICES.map(([key, label, explain]) => (
        <label className="flow-check" key={key}>
          <input
            type="checkbox"
            checked={settings[key]}
            onChange={(event) => agent.choose({ ...settings, [key]: event.target.checked })}
          />
          <span>
            <b>{label}</b>
            <span className="muted">{explain}</span>
          </span>
        </label>
      ))}
      <div className="flow-actions">
        <Button onClick={() => (active ? setQuitting(true) : agent.leave(true))}>
          Quit Passage completely
        </Button>
      </div>
      {quitting && (
        <Confirm
          title="Quit and stop sending?"
          text="Live links stop working and unfinished transfers stop. Continuing later isn’t built yet."
          keep="Keep sending"
          go="Quit"
          onKeep={() => setQuitting(false)}
          onGo={() => agent.leave(true)}
        />
      )}
    </section>
  );
}

export function App() {
  const { ready, transfers, problem, closing } = useSyncExternalStore(agent.subscribe, agent.read);
  const [screen, setScreen] = useState<Screen>({ name: 'new', round: 0 });
  useEffect(() => agent.connect(), []);
  const active = transfers.filter((transfer) => ACTIVE.includes(transfer.status)).length;
  const here = 'name' in screen ? screen.name : 'list';
  const shown = 'id' in screen && transfers.find((transfer) => transfer.id === screen.id);
  const [nearby, setNearby] = useState(false);
  useEffect(() => agent.sendNearby(nearby), [nearby]);

  const tab = (name: 'new' | 'receive' | 'list' | 'settings', label: string) => (
    <button
      type="button"
      aria-current={here === name ? 'page' : undefined}
      onClick={() => setScreen(name === 'new' ? { name, round: Date.now() } : { name })}
    >
      {label}
    </button>
  );

  return (
    <>
      <header className="desktop-top">
        <Logo />
        <nav aria-label="Passage">
          {tab('new', 'New transfer')}
          {tab('receive', 'Receive')}
          {tab('list', active ? `Transfers (${active})` : 'Transfers')}
          {tab('settings', 'Settings')}
        </nav>
      </header>
      <main>
        {problem && (
          <div className="desktop-problem" role="alert">
            <p>{problem}</p>
            <Button onClick={agent.dismiss}>Close message</Button>
          </div>
        )}
        {!ready ? (
          <p className="desktop-wait" role="status">
            Starting…
          </p>
        ) : shown && shown.receiving ? (
          <ReceiveView key={shown.id} transfer={shown} />
        ) : shown ? (
          <SendFlow
            key={shown.id}
            platform="app"
            initial={agent.opened(shown)}
            connect={agent.start}
            resume={agent.resume(shown.id)}
            native={agent.native}
          />
        ) : here === 'new' ? (
          <SendFlow
            key={'round' in screen ? screen.round : 0}
            platform="app"
            connect={agent.start}
            native={agent.native}
            network={{ value: nearby, set: setNearby }}
          />
        ) : here === 'receive' ? (
          <ReceiveStart open={(id) => setScreen({ id })} />
        ) : here === 'list' ? (
          <List open={(id) => setScreen({ id })} />
        ) : (
          <Options />
        )}
      </main>
      {closing && (
        <Confirm
          title="Close and stop sending?"
          text="You turned off sending in the background, so closing stops every link and transfer."
          keep="Keep sending"
          go="Close and stop"
          onKeep={agent.keepOpen}
          onGo={() => agent.leave(true)}
        />
      )}
    </>
  );
}
