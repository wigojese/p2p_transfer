import { Button } from '@passage/ui';
import {
  Actions,
  Confirm,
  Connection,
  createSession,
  CopyButton,
  FileList,
  formatSize,
  Frame,
  itemsFrom,
  LiveProgress,
  plural,
  Problem,
  SAMPLE_CODE,
  SAMPLE_ITEMS,
  SAMPLE_TOTAL,
  SampleControls,
  SampleProgress,
  useSlidingReducer,
  type Control,
} from '@passage/ui/flow';
import { canRunCode, formatLink, parseHash, parseLink, type Invitation } from '@passage/protocol';
import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { useCanSend } from '../landing/useCanSend';
import { createFolder, PIECE, type Folder } from '../net/folder';
import { keptFor, recorder, type Kept } from '../net/kept';
import type { Destination } from '../net/receive-files';
import type { Back, Keeping } from '../net/recipient';
import { Link } from '../router';
import { receiveReducer, START, type Ended, type ReceiveEvent, type ReceiveState } from './receive';

type Trouble = { title: string; happened: string; safe: string; actions: Control[] };

// Large files can only be saved where the page may write straight into a folder.
const canSaveToDisk = () => 'showDirectoryPicker' in window;

const KEPT = 'passage.invitation';

const kept = (): Invitation | null => parseHash(window.sessionStorage.getItem(KEPT) ?? '');

const keep = ({ room, secret }: Invitation) =>
  window.sessionStorage.setItem(KEPT, `1.${room}.${secret}`);

/**
 * What to show for the address the person arrived with. The secret leaves the address bar
 * at once and is kept for this tab only, so a reload still works.
 */
function arrival(): ReceiveState {
  const { hash, pathname } = window.location;
  if (hash) {
    const invitation = parseHash(hash);
    if (invitation) keep(invitation);
    else window.sessionStorage.removeItem(KEPT);
    window.history.replaceState(null, '', pathname);
  }
  if (!kept()) return START;
  return { ...START, step: canSaveToDisk() ? 'open' : 'unsupported' };
}

// After these the invitation is of no further use.
const SPENT: Ended[] = [
  'expired',
  'revoked',
  'inuse',
  'refused',
  'declined',
  'closed',
  'left',
  'lost',
  'broken',
];

export type Connect = (
  invitation: Invitation,
  emit: (event: ReceiveEvent) => void,
  back?: Back,
) => {
  end(): void;
  accept(destination: Destination, keeping?: Keeping): void;
  pause(value: boolean): void;
  retry(): void;
  skip(): void;
  cancel(): void;
};

const STEPS = ['Open', 'Code', 'Review', 'Folder', 'Transfer', 'Done'];
const AT: Record<ReceiveState['step'], number> = {
  paste: 0,
  unsupported: 0,
  open: 0,
  connecting: 0,
  code: 1,
  review: 2,
  // Nothing is reviewed or saved yet, so those steps are not marked as done.
  connected: 1,
  folder: 3,
  transfer: 4,
  done: 5,
};

const THEIRS: Record<ReceiveState['step'], [string, string]> = {
  paste: ['Waiting', 'Open the link they sent you.'],
  unsupported: ['Waiting', 'Nothing has connected yet.'],
  open: ['Waiting', 'Nothing has connected yet.'],
  connecting: ['Answering', 'Their computer must be on and Passage open.'],
  code: [SAMPLE_CODE, 'They compare it with what you tell them.'],
  review: ['Approved', 'Waiting for you to accept.'],
  connected: ['Connected', 'Nothing is being sent.'],
  folder: ['Ready', 'Sending starts when you do.'],
  transfer: ['Sending', 'Their computer stays on until it finishes.'],
  done: ['Finished', 'They have been told it is saved.'],
};

const ENDED: Record<Ended, { title: string; happened: string; safe: string }> = {
  unreachable: {
    title: 'Can’t reach our connection server',
    happened: 'The two devices couldn’t be introduced.',
    safe: 'Nothing was saved. Check your internet connection and try again.',
  },
  lost: {
    title: 'Connection lost',
    happened: 'The direct connection dropped, and picking it up again isn’t built yet.',
    safe: 'Nothing was saved. Ask the sender for a new link.',
  },
  left: {
    title: 'The sender disconnected',
    happened: 'They closed the connection.',
    safe: 'Nothing was saved.',
  },
  closed: {
    title: 'You disconnected',
    happened: 'The sender has been told.',
    safe: 'Nothing was saved.',
  },
  offline: {
    title: 'The sender isn’t connected',
    happened:
      'Their computer is off, Passage is closed, or the link has already ended. We can’t tell which.',
    safe: 'Nothing was saved. Ask them to open Passage, then try again.',
  },
  nodirect: {
    title: 'A direct connection isn’t possible here',
    happened:
      'One of the two networks blocks it. This is common on work, school and some mobile networks.',
    safe: 'Nothing was saved. Try another network on either side, such as home Wi-Fi. Passage does not route files through a relay.',
  },
  expired: {
    title: 'This link has expired',
    happened: 'It was not accepted within 24 hours.',
    safe: 'Nothing was saved. Ask the sender for a new link.',
  },
  revoked: {
    title: 'The sender withdrew this link',
    happened: 'It no longer gives access.',
    safe: 'Anything already saved stays with you.',
  },
  inuse: {
    title: 'This link is already in use',
    happened: 'Another browser accepted it first.',
    safe: 'Tell the sender. If it wasn’t you, they should revoke it.',
  },
  refused: {
    title: 'The sender didn’t approve',
    happened: 'No files were sent to you.',
    safe: 'If you were expecting them, ask the sender for a new link.',
  },
  broken: {
    title: 'The transfer was stopped',
    happened: 'The other side sent something that doesn’t follow the rules, or the page failed.',
    safe: 'Nothing unchecked was saved. Ask the sender for a new link.',
  },
  declined: {
    title: 'You declined',
    happened: 'The sender has been told, and nothing more will arrive.',
    safe: 'Files already saved stay in your folder.',
  },
  cancelled: {
    title: 'Transfer cancelled',
    happened: 'The sender has been told, and nothing more will arrive.',
    safe: 'The saved file stays in your folder. The unfinished one is discarded.',
  },
};

// With a real transfer, say what is actually in the folder.
function liveEnding({ ended, progress }: ReceiveState) {
  const kept = progress.saved
    ? `The ${plural(progress.saved, 'file')} already saved stay in your folder. Anything unfinished was discarded.`
    : 'Nothing was saved.';
  if (ended === 'lost') {
    return {
      title: 'Connection lost',
      happened: 'The direct connection dropped, and picking it up again isn’t built yet.',
      safe: `${kept} Ask the sender for a new link.`,
    };
  }
  if (ended === 'left') {
    return {
      title: 'The sender disconnected',
      happened: 'They closed the connection.',
      safe: kept,
    };
  }
  if (ended === 'cancelled') {
    return { title: 'Transfer cancelled', happened: 'The sender has been told.', safe: kept };
  }
  return null;
}

export function ReceiveFlow({
  initial,
  connect,
  onBusy,
}: {
  initial?: ReceiveState;
  /** Makes a real connection. Without it the screens are samples. */
  connect?: Connect;
  /** True while leaving the screen would end a transfer. */
  onBusy?: (busy: boolean) => void;
}) {
  const [start] = useState(() => ({ ...(initial ?? arrival()), live: !!connect }));
  const [state, dispatch] = useSlidingReducer(receiveReducer, start);
  const { step, mode, ended, live } = state;
  const [link, setLink] = useState('');
  const [badLink, setBadLink] = useState(false);
  // The same device test as for sending: a phone is told to use a computer, not another browser.
  const computer = useCanSend();
  const [session] = useState(() => createSession<ReturnType<Connect>>());
  // Keeping the place: what a page needs to carry on if it is closed or reloaded.
  const [rec] = useState(recorder);
  const [keepPlace, setKeepPlace] = useState(false);
  const [found, setFound] = useState<Kept | null>(null);
  const [leaving, setLeaving] = useState(false);

  useEffect(() => () => session.end(), [session]);

  const busy = live && !ended && step === 'transfer';
  useEffect(() => {
    if (!busy) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    onBusy?.(true);
    return () => {
      window.removeEventListener('beforeunload', warn);
      onBusy?.(false);
    };
  }, [busy, onBusy]);

  // The folder the person chose, and the writer made for it.
  const [chosen, setChosen] = useState<{
    handle: FileSystemDirectoryHandle;
    folder: Folder;
  } | null>(null);
  const [pickFailed, setPickFailed] = useState(false);

  const chooseFolder = async () => {
    const offer = state.offer!;
    try {
      const handle = await window.showDirectoryPicker({ id: 'passage', mode: 'readwrite' });
      const folder = await createFolder(handle, offer.paths, {
        keep: () => (rec.wanted ? { onSealed: (file, held) => rec.sealed(file, held) } : undefined),
      });
      setChosen({ handle, folder });
      // Worth the extra space for something large; the person may change it.
      const worth = Math.max(0, ...offer.sizes) >= 4 * PIECE;
      rec.want(worth);
      setKeepPlace(worth);
      setPickFailed(false);
      dispatch({ type: 'folderReady', folder: { name: handle.name, renamed: folder.renamed } });
    } catch (error) {
      // Closing the picker is not a problem to report.
      if ((error as Error).name !== 'AbortError') setPickFailed(true);
    }
  };

  // A page that was closed or reloaded in the middle of a transfer finds its place again.
  const openStep = live && step === 'open';
  useEffect(() => {
    const invitation = kept();
    if (!openStep || !invitation) return;
    let current = true;
    void keptFor(invitation.room).then((record) => {
      if (!current || !record) return;
      setFound(record);
      let bytes = 0;
      for (let i = 0; i < record.file; i++) bytes += record.sizes[i] ?? 0;
      bytes += (record.held?.pieces.length ?? 0) * PIECE;
      dispatch({
        type: 'returning',
        offer: { name: record.list.name, paths: record.paths, sizes: record.sizes },
        folder: { name: record.folder.name, renamed: [] },
        progress: { bytes, saved: record.saved, file: record.file },
      });
    });
    return () => {
      current = false;
    };
  }, [openStep, dispatch]);

  /** After a return: the browser asks again for access to the folder, then the transfer carries on. */
  const continueKept = async () => {
    const invitation = kept();
    if (!found || !invitation || !connect) return;
    const granted = await found.folder
      .requestPermission({ mode: 'readwrite' })
      .catch(() => 'denied');
    if (granted !== 'granted') return;
    const folder = await createFolder(found.folder, found.paths, {
      tops: found.tops,
      keep: () => ({ onSealed: (file, held) => rec.sealed(file, held) }),
    });
    rec.start(found);
    dispatch({ type: 'allowAccess' });
    session.start(connect(invitation, dispatch, { record: found, folder, rec }));
  };

  /** After a return, the person decides not to carry on: what was set aside goes. */
  const stopKept = async () => {
    if (!found || leaving) return;
    setLeaving(true);
    const folder = await createFolder(found.folder, found.paths, { tops: found.tops });
    const granted = await found.folder
      .requestPermission({ mode: 'readwrite' })
      .catch(() => 'denied');
    if (granted === 'granted') {
      await folder.discard(found.file, found.held).catch(() => {});
    }
    rec.start(found);
    await rec.drop();
    const invitation = kept();
    // Tell the sender if it can be reached now; if not, it learns when it next hears from us.
    if (invitation && connect) {
      session.start(connect(invitation, () => {}, { record: found, folder, rec, stop: true }));
    }
    dispatch({ type: 'decline' });
  };

  const allowAndRetry = async () => {
    const granted = await chosen?.handle
      .requestPermission({ mode: 'readwrite' })
      .catch(() => 'denied');
    if (granted !== 'granted') return;
    dispatch({ type: 'allowAccess' });
    session.get()?.retry();
  };

  useEffect(() => {
    if (ended && SPENT.includes(ended)) window.sessionStorage.removeItem(KEPT);
  }, [ended]);

  // What the person does also happens to the real connection.
  type Plain = Exclude<
    ReceiveEvent['type'],
    'route' | 'offer' | 'folderReady' | 'progress' | 'trouble' | 'done'
  >;
  const send = (type: Plain) => () => {
    if (type === 'cancelConnect') session.end();
    if (live) {
      const link = session.get();
      if (type === 'decline' || type === 'confirmed') link?.cancel();
      if (type === 'pause') link?.pause(true);
      if (type === 'resume') link?.pause(false);
      if (type === 'startReceiving' && chosen) {
        link?.accept(
          chosen.folder,
          rec.wanted ? { rec, folder: chosen.handle, tops: chosen.folder.tops } : undefined,
        );
      }
      if (type === 'spaceFreed' || type === 'retryFile') link?.retry();
      if (type === 'finishWithout') link?.skip();
    } else if (type === 'decline') session.end();
    dispatch({ type } as ReceiveEvent);
    const invitation = (type === 'connect' || type === 'retry') && kept();
    if (invitation && connect) {
      session.start(connect(invitation, dispatch));
    }
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const invitation = parseLink(link);
    if (!invitation) return setBadLink(true);
    keep(invitation);
    setLink('');
    dispatch({ type: canSaveToDisk() ? 'linkRead' : 'unsupported' });
  };

  const code = state.code || SAMPLE_CODE;
  const [theirHead, theirText] = ended
    ? ['Closed', 'There is no connection.']
    : step === 'code'
      ? [code, THEIRS.code[1]]
      : live && step === 'connected'
        ? ['Connected', 'Their list of files is on the way.']
        : step === 'transfer' && state.mode === 'paused'
          ? ['Paused', 'Nothing is moving.']
          : THEIRS[step];
  const offer = state.offer;
  const items = offer ? itemsFrom(offer.paths, offer.sizes) : [];
  const total = offer?.sizes.reduce((sum, size) => sum + size, 0) ?? 0;
  const nameOf = (file: number) => offer?.paths[file]?.join('/') ?? 'A file';
  const show = (title: string, body: ReactNode, controls: Control[] = [], announce?: string) => (
    <Frame
      steps={STEPS}
      // With approval off there was no code, so that step is not marked either.
      at={step === 'connected' && !state.code ? 0 : AT[step]}
      linked={
        !ended &&
        (step === 'code' ||
          step === 'connected' ||
          step === 'review' ||
          step === 'folder' ||
          step === 'done' ||
          (step === 'transfer' && mode !== 'lost' && mode !== 'return'))
      }
      theirs={{ who: 'The sender’s side', head: theirHead, text: theirText }}
      screen={ended ?? step}
      sample={!live && step !== 'paste' && step !== 'unsupported'}
      title={title}
      announce={announce}
      controls={<SampleControls controls={live ? [] : controls} />}
    >
      {body}
      {state.confirm && (
        <Confirm
          title="Cancel this transfer?"
          text={
            live
              ? `Files already saved stay in your folder (${state.progress.saved} so far). The unfinished file is discarded.`
              : 'The 1 saved file stays in your folder. The unfinished file is discarded.'
          }
          keep="Keep receiving"
          go="Cancel transfer"
          onKeep={send('keep')}
          onGo={send('confirmed')}
        />
      )}
    </Frame>
  );

  if (ended) {
    const { title, happened, safe } = (live && liveEnding(state)) || ENDED[ended];
    return show(
      title,
      <>
        <Problem happened={happened} safe={safe} />
        <Actions>
          {(ended === 'offline' || ended === 'nodirect' || ended === 'unreachable') && (
            <Button primary onClick={send('retry')}>
              Try again
            </Button>
          )}
          <Link to="/">Back to the start</Link>
        </Actions>
      </>,
    );
  }

  switch (step) {
    case 'paste':
      return show(
        'Receive with a link',
        <form onSubmit={submit} noValidate className="paste">
          <label className="flow-field">
            Paste the link you were sent
            <input
              type="url"
              autoComplete="off"
              spellCheck={false}
              value={link}
              aria-invalid={badLink}
              aria-describedby="link-help"
              onChange={(event) => {
                setLink(event.target.value);
                setBadLink(false);
              }}
            />
          </label>
          <p id="link-help" className={badLink ? '' : 'muted'} role="status">
            {badLink
              ? 'That isn’t a complete link. Copy the whole address from the message, including everything after #.'
              : 'The link is checked on this page. The part after # is not sent to our server.'}
          </p>
          <Actions>
            <Button primary type="submit">
              Continue
            </Button>
          </Actions>
        </form>,
        [['Open a sample link', send(canSaveToDisk() ? 'linkRead' : 'unsupported')]],
      );
    case 'unsupported':
      return show(
        computer ? 'Open this link in Chrome or Edge' : 'Open this link on a computer',
        <>
          <Problem
            happened="This browser can’t save large files straight to your disk, so receiving here isn’t offered."
            safe="Nothing has connected. Copy the link and open it in Chrome or Edge on a computer."
          />
          <Actions>
            {kept() && (
              <CopyButton
                text={formatLink(window.location.origin, kept()!)}
                failed="Couldn’t copy. Copy the link from the message you were sent."
              />
            )}
            <Link to="/compatibility">Which browsers work</Link>
          </Actions>
        </>,
        [['Show the next screens anyway', send('continueAnyway')]],
      );
    case 'open':
      return show(
        'Someone wants to send you files',
        <>
          <p className="flow-lede">
            Press Connect to reach their computer. You will see what it is before anything is saved.
          </p>
          <p className="muted">
            Connecting shows them your IP address. Only continue if you were expecting this.
          </p>
          <Actions>
            <Button primary onClick={send('connect')}>
              Connect
            </Button>
            <Link to="/privacy">Privacy and connection details</Link>
          </Actions>
        </>,
      );
    case 'connecting':
      return show(
        'Reaching their computer',
        <>
          <p className="flow-lede">Connecting directly…</p>
          <Actions>
            <Button onClick={send('cancelConnect')}>Cancel</Button>
          </Actions>
        </>,
        [
          ['Sender asks to approve you', send('needsApproval')],
          ['Connected, no approval needed', send('approved')],
          ['Sender not there', send('offline')],
          ['Networks block it', send('noDirect')],
          ['Link expired', send('expired')],
          ['Link revoked', send('revoked')],
          ['Link in use', send('inUse')],
        ],
      );
    case 'code':
      return show(
        'Read this code to the sender',
        <>
          <p className="flow-code">{code}</p>
          <p className="flow-lede">Waiting for them to approve…</p>
          <p className="muted">
            Say it by phone or in person. Nothing about the files is shown until they approve.
          </p>
        </>,
        [
          ['They approve', send('approved')],
          ['They refuse', send('refused')],
        ],
      );
    case 'connected':
      return show(
        'Connected',
        <>
          <p className="flow-lede">You are connected to the sender.</p>
          <p className="muted">Waiting for their list of files. Nothing is saved yet.</p>
          <Connection up via={state.via} />
          <Actions>
            <Button onClick={send('decline')}>Disconnect</Button>
          </Actions>
        </>,
        [],
        'Connected.',
      );
    case 'review':
      if (live && offer) {
        const risky = offer.paths.filter((path) => canRunCode(path.at(-1)!)).length;
        return show(
          `${offer.name || 'Someone'} wants to send you ${formatSize(total)}`,
          <>
            {offer.name && (
              <p className="muted">
                “{offer.name}” is a name the sender typed. It is not verified.
              </p>
            )}
            <FileList items={items} />
            {risky > 0 && (
              <p>
                <b>
                  {risky === 1 ? '1 file' : `${risky} files`} here can run programs on your
                  computer.
                </b>{' '}
                Only accept them if you were expecting them.
              </p>
            )}
            <p className="muted">
              You need {formatSize(total)} of free space. Keep this tab open until it finishes: if
              it closes, an unfinished file is lost.
            </p>
            <Connection up via={state.via} />
            <Actions>
              <Button primary onClick={send('accept')}>
                Accept
              </Button>
              <Button onClick={send('decline')}>Decline</Button>
            </Actions>
          </>,
        );
      }
      return show(
        `Nino wants to send you ${formatSize(SAMPLE_TOTAL)}`,
        <>
          <p className="muted">“Nino” is a name the sender typed. It is not verified.</p>
          <FileList items={SAMPLE_ITEMS} />
          <p className="muted">
            You need {formatSize(SAMPLE_TOTAL)} of free space. A transfer this size can take hours.
            Only open files from someone you trust: some kinds can run programs.
          </p>
          <Connection up />
          <Actions>
            <Button primary onClick={send('accept')}>
              Accept
            </Button>
            <Button onClick={send('decline')}>Decline</Button>
          </Actions>
        </>,
      );
    case 'folder':
      if (live) {
        const folder = state.folder;
        return show(
          'Where should it go?',
          folder ? (
            <>
              <p className="flow-lede">Saving into the folder “{folder.name}”.</p>
              {folder.renamed.length > 0 && (
                <p className="muted">
                  Nothing is overwritten, so {plural(folder.renamed.length, 'name')} already there
                  will be saved with a number, such as “{folder.renamed[0]![1]}”.
                </p>
              )}
              <label className="flow-check">
                <input
                  type="checkbox"
                  checked={keepPlace}
                  onChange={(event) => {
                    rec.want(event.target.checked);
                    setKeepPlace(event.target.checked);
                  }}
                />
                <span>
                  <b>Keep my place if this page closes</b>
                  <span className="muted">
                    Saved in pieces, so a closed or reloaded page can carry on. Needs about twice
                    the space for the file being received, and a little time to join it at the end.
                  </span>
                </span>
              </label>
              <Actions>
                <Button primary onClick={send('startReceiving')}>
                  Start receiving
                </Button>
                <Button onClick={() => void chooseFolder()}>Choose another folder</Button>
              </Actions>
            </>
          ) : (
            <>
              <p className="flow-lede">
                Pick a folder with {formatSize(total)} free. Your browser will ask you to let this
                page save into it.
              </p>
              <p className="muted" role="status">
                {pickFailed &&
                  'That folder can’t be used. Choose or make another one, not a whole drive or a system folder.'}
              </p>
              <Actions>
                <Button primary onClick={() => void chooseFolder()}>
                  Choose a folder
                </Button>
                <Button onClick={send('decline')}>Decline</Button>
              </Actions>
            </>
          ),
        );
      }
      return show(
        'Where should it go?',
        state.folderChosen ? (
          <>
            <p className="flow-lede">Saving into the folder “Footage”.</p>
            <p className="muted">
              Delivery notes.pdf is already there, so the new one is saved as Delivery notes
              (2).pdf. Nothing is overwritten.
            </p>
            <Actions>
              <Button primary onClick={send('startReceiving')}>
                Start receiving
              </Button>
              <Button onClick={send('chooseFolder')}>Choose another folder</Button>
            </Actions>
          </>
        ) : (
          <>
            <p className="flow-lede">
              Pick a folder with enough space. Your browser will ask you to let this page save into
              it.
            </p>
            <p className="muted">In this sample no folder is opened and no permission is asked.</p>
            <Actions>
              <Button primary onClick={send('chooseFolder')}>
                Choose a folder
              </Button>
            </Actions>
          </>
        ),
      );
    case 'done':
      if (live) {
        const missing = new Set(state.missing);
        return show(
          missing.size ? 'Finished, with files missing' : `Saved to “${state.folder?.name}”`,
          <>
            <p className="flow-big">
              {state.progress.saved} of {offer?.paths.length ?? 0}
            </p>
            <p className="flow-lede">
              {missing.size
                ? `The rest are saved in “${state.folder?.name}”. ${plural(missing.size, 'file')} could not be: either your browser won’t create a file with that name, or the sender could no longer read it. Ask the sender to zip or rename what you still need.`
                : 'Checked and saved. You can close this tab.'}
            </p>
            {missing.size > 0 && (
              <ul>
                {state.missing.slice(0, 20).map((file) => (
                  <li key={file}>Not saved: {nameOf(file)}</li>
                ))}
              </ul>
            )}
            <p className="muted">
              Checked means each piece matched what the sender sent. It does not mean the files are
              safe to open.
            </p>
            <Actions>
              <Link to="/">Back to the start</Link>
            </Actions>
          </>,
        );
      }
      return show(
        'Saved to “Footage”',
        <>
          <p className="flow-big">{formatSize(SAMPLE_TOTAL)}</p>
          <p className="flow-lede">
            {state.skipped
              ? 'Stills.zip was not saved. The others are checked and saved.'
              : 'Checked and saved. You can close this tab.'}
          </p>
          <FileList
            items={SAMPLE_ITEMS}
            status={(item) => (state.skipped && item.name === 'Stills.zip' ? 'Not saved' : 'Saved')}
          />
          <p className="muted">
            Checked means each piece matched what the sender sent. It does not mean the files are
            safe to open.
          </p>
          <Actions>
            <Link to="/">Back to the start</Link>
          </Actions>
        </>,
      );
    case 'transfer':
      break;
  }

  if (mode === 'finishing') {
    return show(
      'Saving to your folder',
      <>
        <p className="flow-lede">
          All data has arrived and passed its checks. Your browser is finishing the files, which can
          take a while and can’t be measured.
        </p>
        <p>
          <b>Don’t close this tab yet.</b> Files are only saved once this finishes.
        </p>
      </>,
      [['Saving finishes', send('saved')]],
      'Saving to your folder. Don’t close this tab yet.',
    );
  }

  if (mode === 'disk' || mode === 'permission' || mode === 'corrupt' || mode === 'return') {
    const cancel: Control = ['Cancel transfer', send('ask')];
    const real: Partial<Record<typeof mode, Trouble>> = {
      return: {
        title: 'Pick up where you left off',
        happened: `${plural(state.progress.saved, 'file')} saved so far. ${nameOf(state.progress.file)} continues from its last saved piece.`,
        safe: `Saved files are in “${state.folder?.name ?? 'your folder'}”. Part of the file in progress may be received again. Nothing is changed until you continue.`,
        actions: [
          ['Allow folder and continue', () => void continueKept()],
          ['Stop here', () => void stopKept()],
        ],
      },
      disk: {
        title: 'Not enough space',
        happened: `The drive had no room for ${nameOf(state.stuck)}.`,
        safe: 'Saved files are safe. Free up space and continue; this file starts again.',
        actions: [['I freed space, continue', send('spaceFreed')], cancel],
      },
      permission: {
        title: 'Can’t write to your folder',
        happened:
          'The drive may have been removed, the page may have lost permission, or the folder changed.',
        safe: 'Saved files stay where they are. Allow access again; this file starts again.',
        actions: [['Allow access', () => void allowAndRetry()], cancel],
      },
      corrupt: {
        title: 'A file didn’t pass its check',
        happened: `${nameOf(state.stuck)} kept arriving damaged, so it was not saved.`,
        safe: 'The other files are unaffected.',
        actions: [
          ['Try this file again', send('retryFile')],
          ['Finish without it', send('finishWithout')],
        ],
      },
    };
    const sample: Record<typeof mode, Trouble> = {
      disk: {
        title: 'Not enough space on this drive',
        happened: 'Reception master.mov needs 96.0 GB and the drive has 40 GB free.',
        safe: 'The saved file is safe. Free up space and continue; the unfinished file starts again.',
        actions: [
          ['I freed space, continue', send('spaceFreed')],
          ['Choose another drive', send('anotherDrive')],
        ],
      },
      permission: {
        title: 'Can’t reach your folder',
        happened: 'The drive was removed, or the page no longer has permission to “Footage”.',
        safe: 'Saved files stay where they are. Reconnect the drive, then allow access again.',
        actions: [['Allow access', send('allowAccess')]],
      },
      corrupt: {
        title: 'A file didn’t pass its check',
        happened: 'Stills.zip kept arriving damaged, so it was not saved.',
        safe: 'The other files are unaffected.',
        actions: [
          ['Try this file again', send('retryFile')],
          ['Finish without it', send('finishWithout')],
        ],
      },
      return: {
        title: 'Pick up where you left off',
        happened:
          '1 file is saved. Reception master.mov was not finished and starts again from the beginning.',
        safe: 'A leftover file ending in .crswap may be in your folder. Your browser made it, and you can delete it.',
        actions: [
          ['Allow folder and continue', send('allowAccess')],
          ['Stop here', send('decline')],
        ],
      },
    };
    const problem = (live && real[mode]) || sample[mode];
    return show(
      problem.title,
      <>
        <Problem happened={problem.happened} safe={problem.safe} />
        <Actions>
          {problem.actions.map(([label, act], i) => (
            <Button key={label} primary={i === 0} onClick={act}>
              {label}
            </Button>
          ))}
        </Actions>
      </>,
      [],
      problem.title,
    );
  }

  const title = { moving: 'Receiving', paused: 'Paused', lost: 'Connection interrupted' }[mode];
  const explain = {
    moving: live
      ? 'Keep this tab open. If it closes, the transfer ends and the unfinished file is lost.'
      : 'Keep this tab open. If it closes, the unfinished file starts again.',
    paused: 'Nothing is lost while both sides stay open.',
    lost: 'Reconnecting. It continues from the last saved piece.',
  }[mode];
  const controls: Control[] =
    mode === 'moving'
      ? [
          ['Connection drops', send('connectionLost')],
          ['Disk fills up', send('diskFull')],
          ['Folder is lost', send('folderLost')],
          ['A check fails', send('checkFailed')],
          ['Tab was closed and reopened', send('reopened')],
          ['All data arrives', send('allReceived')],
        ]
      : mode === 'lost'
        ? [['Connection returns', send('connectionRestored')]]
        : [];

  return show(
    title,
    <>
      <p>{explain}</p>
      {live ? (
        <LiveProgress
          done={state.progress.bytes}
          total={total}
          saved={state.progress.saved}
          files={offer?.paths.length ?? 0}
          held={mode !== 'moving'}
          sender={false}
        />
      ) : (
        <SampleProgress held={mode !== 'moving'} sender={false} />
      )}
      <Connection up={mode !== 'lost'} via={live ? state.via : undefined} />
      <Actions stay>
        {/* One button, so focus stays on it as its label changes. */}
        {mode !== 'lost' && (
          <Button
            primary={mode === 'paused'}
            onClick={send(mode === 'paused' ? 'resume' : 'pause')}
          >
            {mode === 'paused' ? 'Resume' : 'Pause'}
          </Button>
        )}
        <Button onClick={send('ask')}>Cancel transfer</Button>
      </Actions>
    </>,
    controls,
    `${title}. ${explain}`,
  );
}
