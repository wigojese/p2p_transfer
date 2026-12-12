import { Button } from '@passage/ui';
import {
  Actions,
  Confirm,
  FileList,
  formatSize,
  LiveProgress,
  plural,
  Problem,
  type Item,
} from '@passage/ui/flow';
import { useEffect, useState, useSyncExternalStore } from 'react';
import * as agent from './agent';
import { type Transfer } from './agent';

const ENDED: Partial<Record<Transfer['status'], [string, string]>> = {
  declined: ['The sender turned this down', 'Nothing was saved from this transfer.'],
  mismatch: [
    'The codes did not match',
    'Nothing was saved. Someone else may have been on the other end: do not use this link or device again.',
  ],
  revoked: ['The link was revoked', 'The sender stopped it. Nothing more will arrive.'],
  cancelled: ['You stopped it', 'Files already saved stay where they are.'],
  expired: ['This link expired', 'Ask them for a new one.'],
  left: ['The sender stopped sending', 'Files already saved stay where they are.'],
  lost: [
    'The connection was lost',
    'Files already saved stay where they are. Ask them to send again.',
  ],
  unreachable: ['The sender couldn’t be reached', 'Check the link, and that they are online.'],
  interrupted: [
    'Stopped when Passage closed',
    'Files already saved stay where they are. Ask them to send again.',
  ],
};

/** The start of receiving: a link, or a device nearby. */
export function ReceiveStart({ open }: { open: (id: string) => void }) {
  const { nearby } = useSyncExternalStore(agent.subscribe, agent.read);
  const [link, setLink] = useState('');
  const [busy, setBusy] = useState(false);
  // Only while this screen is shown, the computer looks for devices nearby.
  useEffect(() => {
    agent.look(true);
    return () => agent.look(false);
  }, []);
  const named = (id: string | null) => {
    setBusy(false);
    if (id) open(id);
  };
  return (
    <section className="desktop-panel" aria-labelledby="receive">
      <h1 id="receive">Receive files</h1>
      <form
        className="flow-field"
        onSubmit={(event) => {
          event.preventDefault();
          if (!link.trim()) return;
          setBusy(true);
          agent.receive(link, named);
        }}
      >
        <label htmlFor="receive-link">Private link</label>
        <input
          id="receive-link"
          type="text"
          value={link}
          autoComplete="off"
          spellCheck={false}
          onChange={(event) => setLink(event.target.value)}
        />
        <Actions>
          <Button primary type="submit" disabled={busy || !link.trim()}>
            Connect
          </Button>
        </Actions>
      </form>
      <h2>On this network</h2>
      {nearby.length ? (
        <ul className="desktop-rows">
          {nearby.map((found) => (
            <li key={found.id}>
              <div>
                <b>{found.name}</b>
                <span className="muted">
                  Waiting to send. You compare a code before anything is sent.
                </span>
              </div>
              <Button
                disabled={busy}
                onClick={() => {
                  setBusy(true);
                  agent.join(found.id, named);
                }}
              >
                Receive
              </Button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted">
          No device here is waiting to send. On the other computer choose “Send on this network
          only”. Devices are looked for only while this screen is open.
        </p>
      )}
    </section>
  );
}

const asItems = (transfer: Transfer): Item[] =>
  transfer.items.map((item, id) => ({
    id,
    name: item.name,
    folder: item.folder,
    size: item.size,
    contents: Array.from({ length: item.files }, (_, i) => ({ path: `${id}-${i}`, size: 0 })),
  }));

/** One transfer this computer is receiving. */
export function ReceiveView({ transfer }: { transfer: Transfer }) {
  const [stopping, setStopping] = useState(false);
  const { status, id } = transfer;
  const ended = ENDED[status];
  const tell = (cmd: string, more?: object) => agent.request({ cmd, id, ...more });
  let body;
  if (ended) {
    body = (
      <>
        <h1>{ended[0]}</h1>
        <Problem happened={transfer.note || ended[0]} safe={ended[1]} />
      </>
    );
  } else if (status === 'done') {
    body = (
      <>
        <h1>Saved</h1>
        <p className="flow-lede">
          {transfer.saved === transfer.files
            ? `${plural(transfer.files, 'file')}, ${formatSize(transfer.size)}, are saved.`
            : `${transfer.saved} of ${plural(transfer.files, 'file')} were saved. Some could not be sent.`}
        </p>
        <p className="muted">
          Files from other people can be unsafe. Open them only if you trust the sender.
        </p>
      </>
    );
  } else if (status === 'waiting') {
    body = (
      <>
        <h1>Connecting…</h1>
        <p className="muted">
          {transfer.lan
            ? 'Connecting straight to the other computer on this network.'
            : 'Reaching the sender through the link.'}
        </p>
        <Actions>
          <Button onClick={() => tell('cancel')}>Cancel</Button>
        </Actions>
      </>
    );
  } else if (status === 'code') {
    body = (
      <>
        <h1>Is this their code?</h1>
        <p className="flow-lede">Read this code to the sender. They need to see the same one.</p>
        <p className="flow-code">{transfer.code.replace(/^(\d{3})/, '$1 ')}</p>
        <p className="muted">
          {transfer.lan
            ? 'Anyone on this network can pretend to be the sender, so only go on if the code is the one the person you mean to receive from reads out.'
            : 'Check by phone or in person. They approve it on their side; nothing is shown or sent before that.'}
        </p>
        {transfer.lan && transfer.confirmed ? (
          <p className="muted">Waiting for the sender to approve.</p>
        ) : null}
        <Actions>
          {transfer.lan && !transfer.confirmed && (
            <Button primary onClick={() => tell('approve')}>
              It matches
            </Button>
          )}
          <Button onClick={() => tell('reject')}>It doesn’t match</Button>
        </Actions>
      </>
    );
  } else if (status === 'connected' && !transfer.files) {
    body = (
      <>
        <h1>Waiting for the sender</h1>
        <p className="muted">They are approving the connection.</p>
        <Actions>
          <Button onClick={() => tell('cancel')}>Cancel</Button>
        </Actions>
      </>
    );
  } else if (status === 'connected') {
    body = (
      <>
        <h1>
          {transfer.name ? `${transfer.name} wants to send you` : 'Someone wants to send you'}
        </h1>
        <p className="flow-lede">
          {plural(transfer.files, 'file')}, {formatSize(transfer.size)}
        </p>
        <FileList items={asItems(transfer)} />
        <p className="muted">
          The name they gave is what they typed; it isn’t checked. Nothing is saved until you choose
          a place. Names are made safe for Windows, and nothing already in the folder is replaced.
        </p>
        <Actions stay>
          <Button primary onClick={() => void agent.accept(id)}>
            Choose where to save
          </Button>
          <Button onClick={() => tell('cancel')}>Decline</Button>
        </Actions>
      </>
    );
  } else {
    const held = transfer.paused;
    body = (
      <>
        <h1>
          {status === 'away'
            ? 'Connecting again…'
            : status === 'finishing'
              ? 'Finishing the last file'
              : held
                ? 'Paused'
                : 'Receiving'}
        </h1>
        <LiveProgress
          done={transfer.bytes}
          total={transfer.size}
          saved={transfer.saved}
          files={transfer.files}
          held={held || status === 'away'}
          sender={false}
        />
        <p className="muted">
          {transfer.route === 'local'
            ? 'Local network connection, encrypted. '
            : transfer.route
              ? 'Direct connection, encrypted. '
              : ''}
          {transfer.lan
            ? 'No server is used.'
            : 'Files go straight between the two devices, with no relay.'}
        </p>
        <Actions stay>
          {status !== 'away' && (
            <Button onClick={() => tell('pause', { value: !held })}>
              {held ? 'Resume' : 'Pause'}
            </Button>
          )}
          <Button onClick={() => setStopping(true)}>Stop receiving</Button>
        </Actions>
        {stopping && (
          <Confirm
            title="Stop receiving?"
            text="Files already saved stay. The file in progress is removed, and the rest will not arrive."
            keep="Keep receiving"
            go="Stop"
            onKeep={() => setStopping(false)}
            onGo={() => {
              setStopping(false);
              tell('cancel');
            }}
          />
        )}
      </>
    );
  }
  return (
    <section className="desktop-panel" aria-live="polite">
      {body}
    </section>
  );
}
