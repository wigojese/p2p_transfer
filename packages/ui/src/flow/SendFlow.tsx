import { useEffect, useState, type ReactNode } from 'react';
import { Button } from '../Button';
import { formatSize, plural, toOffer, totals, type Item } from './files';
import {
  Actions,
  Confirm,
  Connection,
  CopyButton,
  FileList,
  Frame,
  LiveProgress,
  Problem,
  SampleControls,
  SampleProgress,
  useSlidingReducer,
  type Control,
} from './parts';
import { usePickers } from './pickers';
import { SAMPLE_CODE, SAMPLE_ITEMS, SAMPLE_LINK, SAMPLE_TOTAL } from './sample';
import {
  sendReducer,
  START,
  type SendEvent,
  type SenderLink,
  type SendState,
  type StartSender,
} from './send';
import { createSession } from './session';

type Props = {
  /** The website sends from a tab; the Windows app can pick up again after closing. */
  platform: 'web' | 'app';
  initial?: SendState;
  /** A link to the Windows app, offered by the website. */
  appLink?: ReactNode;
  /** Makes a real connection. Without it the screens are samples. */
  connect?: StartSender;
  /** True while leaving the screen would end a working link. */
  onBusy?: (busy: boolean) => void;
  /** The Windows app picks files itself; the page only gets names and sizes. */
  native?: {
    choose(folder: boolean): Promise<Item[]>;
    onDrop(take: (items: Item[]) => void): () => void;
  };
  /** The Windows app can send on this network only; the person chooses on the Who screen. */
  network?: { value: boolean; set(value: boolean): void };
  /** Joins a transfer that is already running. */
  resume?: (emit: (event: SendEvent) => void) => SenderLink;
};

const THEIRS: Record<SendState['step'], [string, string]> = {
  select: ['Nothing yet', 'They know nothing about this until you send them a link.'],
  review: ['Nothing yet', 'They know nothing about this until you send them a link.'],
  who: ['Nothing yet', 'No link exists.'],
  link: ['The link', 'They open it and press Connect. Nothing about the files is shown yet.'],
  code: [SAMPLE_CODE, 'Their screen asks them to read this code to you.'],
  connected: ['Connected', 'Nothing is being sent.'],
  transfer: ['Saving as it arrives', 'Each piece is checked before it counts.'],
  done: ['In their folder', 'Checked and saved.'],
};

type Ending = { title: string; happened: string; safe: string };

// With a real transfer the sample's made-up counts would be untrue.
function liveEnding({ ended, progress }: SendState): Ending | null {
  const kept = progress.saved
    ? `They keep the ${plural(progress.saved, 'file')} already saved. Anything unfinished is discarded.`
    : 'Nothing was saved on their side.';
  if (ended === 'cancelled') {
    return {
      title: 'You stopped it',
      happened: 'The connection was closed, and the link no longer works.',
      safe: kept,
    };
  }
  if (ended === 'lost') {
    return {
      title: 'Connection lost',
      happened: 'The direct connection dropped, and picking it up again isn’t built yet.',
      safe: `${kept} Make a new link to send again.`,
    };
  }
  if (ended === 'left') {
    return { title: 'They disconnected', happened: 'The other side closed it.', safe: kept };
  }
  return null;
}

const ENDED: Record<NonNullable<SendState['ended']>, Ending> = {
  expired: {
    title: 'This link expired',
    happened: 'Nobody accepted it within 24 hours.',
    safe: 'Nothing was sent.',
  },
  unreachable: {
    title: 'Can’t reach our connection server',
    happened: 'The link couldn’t be made or kept.',
    safe: 'Nothing was sent. Check your internet connection and try again.',
  },
  declined: {
    title: 'They declined',
    happened: 'The other person did not accept the files, and the link no longer works.',
    safe: 'Nothing was sent.',
  },
  lost: {
    title: 'Connection lost',
    happened: 'The direct connection dropped.',
    safe: 'Nothing was sent.',
  },
  left: {
    title: 'They disconnected',
    happened: 'The other side closed the connection.',
    safe: 'Nothing was sent.',
  },
  mismatch: {
    title: 'Nothing was sent',
    happened: 'The connection was closed and the link no longer works.',
    safe: 'Someone else may have seen your link. Make a new one and share it another way.',
  },
  revoked: {
    title: 'Link revoked',
    happened: 'It stopped working at once.',
    safe: 'Nothing was sent.',
  },
  quit: {
    title: 'Passage was closed',
    happened: 'Sending stopped before it finished, and the link no longer works.',
    safe: 'They keep the files already saved. Continuing later isn’t built yet.',
  },
  cancelled: {
    title: 'Transfer cancelled',
    happened: 'The other files will not arrive, and the link no longer works.',
    safe: 'They keep the file already saved.',
  },
};

export function SendFlow(props: Props) {
  const { platform, initial = START, appLink, connect, onBusy, native, resume, network } = props;
  const [state, dispatch] = useSlidingReducer(sendReducer, { ...initial, live: !!connect });
  const { step, mode, ended, confirm, live } = state;
  const [session] = useState(() => createSession<SenderLink>());
  const busy =
    live &&
    !ended &&
    (step === 'link' || step === 'code' || step === 'connected' || step === 'transfer');
  const sum = totals(state.items);

  useEffect(() => () => session.end(), [session]);

  // Joined once: the transfer was there before this screen.
  const [joined] = useState(() => resume);
  useEffect(() => {
    if (joined) session.start(joined(dispatch));
  }, [joined, session, dispatch]);
  useEffect(
    () => native?.onDrop((items) => dispatch({ type: 'picked', items })),
    [native, dispatch],
  );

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
  const choosing = !ended && (step === 'select' || step === 'review');
  const pickers = usePickers((items) => dispatch({ type: 'picked', items }), choosing && !native);
  const choose = (folder: boolean) => () => {
    if (native) {
      void native.choose(folder).then((items) => dispatch({ type: 'picked', items }));
    } else if (folder) pickers.chooseFolder();
    else pickers.chooseFiles();
  };
  // What the person does also happens to the real connection.
  const send = (type: Exclude<SendEvent, { items: unknown } | { id: number }>['type']) => () => {
    if (type === 'codesMatch') session.get()?.approve();
    if (type === 'codesDiffer') session.get()?.reject();
    if (type === 'confirmed') {
      if (confirm === 'revoke') session.get()?.revoke();
      else session.get()?.cancel();
    }
    if (type === 'pause') session.get()?.pause(true);
    if (type === 'resume') session.get()?.pause(false);
    if (type === 'restart' || type === 'newLink') session.end();
    dispatch({ type } as SendEvent);
  };
  const createLink = () => {
    dispatch({ type: 'createLink' });
    const offer = toOffer(state.items, state.name);
    session.start(connect?.(state.askFirst, dispatch, offer, state.items) ?? null);
  };
  const app = platform === 'app';
  const leftOut = state.items.reduce((count, item) => count + (item.leftOut ?? 0), 0);

  const names = ['Files', 'Who', 'Link', 'Code', 'Transfer', 'Done'];
  const keys: SendState['step'][] = ['review', 'who', 'link', 'code', 'transfer', 'done'];
  if (!state.askFirst) {
    names.splice(3, 1);
    keys.splice(3, 1);
  }

  const code = state.code || SAMPLE_CODE;
  const [theirHead, theirText] = ended
    ? ['Closed', 'There is no connection.']
    : step === 'code'
      ? [code, THEIRS.code[1]]
      : live && step === 'connected'
        ? ['Connected', 'They are looking at the list.']
        : step === 'link' && state.nearby
          ? [
              'A device nearby',
              'It picks this computer from its list. Nothing about the files is shown yet.',
            ]
          : step === 'transfer' && state.mode === 'paused'
            ? ['Paused', 'Nothing is moving.']
            : THEIRS[step];
  const frame = {
    steps: names,
    // Connected without anything being sent: the Transfer step has not been reached.
    at:
      step === 'select'
        ? 0
        : keys.indexOf(step === 'connected' ? (state.askFirst ? 'code' : 'link') : step),
    linked:
      !ended &&
      (step === 'code' ||
        step === 'connected' ||
        step === 'done' ||
        (step === 'transfer' && mode !== 'lost')),
    theirs: { who: 'Their side', head: theirHead, text: theirText },
    screen: ended ?? step,
    sample: !live && !choosing && step !== 'who',
  };

  const show = (title: string, body: ReactNode, controls: Control[] = [], announce?: string) => (
    <Frame
      {...frame}
      title={title}
      announce={announce}
      controls={<SampleControls controls={live ? [] : controls} />}
    >
      {body}
      {pickers.inputs}
      {confirm === 'revoke' && (
        <Confirm
          title="Revoke this link?"
          text="It stops working at once. Anything already received stays with them."
          keep="Keep it"
          go="Revoke link"
          onKeep={send('keep')}
          onGo={send('confirmed')}
        />
      )}
      {confirm === 'cancel' && step === 'connected' && (
        <Confirm
          title="Disconnect?"
          text="The link stops working. No file has been sent."
          keep="Stay connected"
          go="Disconnect"
          onKeep={send('keep')}
          onGo={send('confirmed')}
        />
      )}
      {confirm === 'cancel' && step === 'transfer' && (
        <Confirm
          title="Cancel this transfer?"
          text={
            live
              ? `Files already saved stay with them (${state.progress.saved} so far). The rest will not arrive, and the link stops working.`
              : 'They keep the 1 file already saved. The other 5 will not arrive, and the link stops working.'
          }
          keep="Keep sending"
          go="Cancel transfer"
          onKeep={send('keep')}
          onGo={send('confirmed')}
        />
      )}
      {confirm === 'quit' && (
        <Confirm
          title="Quit while sending?"
          text="Sending stops and the link no longer works. Continuing later isn’t built yet."
          keep="Keep sending"
          go="Quit"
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
          {ended !== 'quit' && (
            <Button primary onClick={send('newLink')}>
              Make a new link
            </Button>
          )}
          <Button onClick={send('restart')}>Send something else</Button>
        </Actions>
      </>,
    );
  }

  switch (step) {
    case 'select':
      return show(
        'Send files',
        <>
          <div className="flow-disc" data-dragging={pickers.dragging || undefined}>
            <p role="status">{pickers.message ?? 'Drop your files here.'}</p>
            <Button primary onClick={choose(false)}>
              Choose files
            </Button>
            <Button onClick={choose(true)}>Choose a folder</Button>
          </div>
        </>,
        [],
      );
    case 'review':
      return show(
        'Ready to send',
        <>
          <FileList items={state.items} onRemove={(id) => dispatch({ type: 'remove', id })} />
          {leftOut > 0 && (
            <p className="muted">
              {plural(leftOut, 'item')} inside will not be sent: hidden Windows system files and
              links to other places.
            </p>
          )}
          <p className="muted">
            Only names and sizes have been looked at. Nothing has left this computer.
          </p>
          <p className="muted" role="status">
            {pickers.message}
          </p>
          <Actions>
            <Button primary onClick={send('continue')}>
              Continue
            </Button>
            <Button onClick={choose(false)}>Add files</Button>
            <Button onClick={choose(true)}>Add a folder</Button>
          </Actions>
        </>,
      );
    case 'who':
      return show(
        'Who can receive it?',
        <>
          <p className="flow-lede">One person, with a link only you create.</p>
          <label className="flow-field">
            Your name (optional)
            <input
              type="text"
              autoComplete="off"
              maxLength={60}
              value={state.name}
              onChange={(event) => dispatch({ type: 'name', name: event.target.value })}
            />
          </label>
          <p className="muted">They see this as a name you typed. It is not verified.</p>
          <label className="flow-check">
            <input
              type="checkbox"
              checked={state.askFirst || !!network?.value}
              disabled={!!network?.value}
              onChange={(event) => dispatch({ type: 'askFirst', value: event.target.checked })}
            />
            <span>
              <b>Ask me before sending</b>
              <span className="muted">
                You compare a code with them first. If you turn this off, whoever opens the link
                first gets the files.
              </span>
            </span>
          </label>
          {network && (
            <label className="flow-check">
              <input
                type="checkbox"
                checked={network.value}
                onChange={(event) => network.set(event.target.checked)}
              />
              <span>
                <b>Send on this network only</b>
                <span className="muted">
                  No server or internet needed. A device on the same network picks you from a list,
                  and you always compare a code with them first.
                </span>
              </span>
            </label>
          )}
          {!live && (
            <p className="muted">The next screens are samples and use made-up files, not yours.</p>
          )}
          <Actions>
            <Button primary onClick={createLink}>
              Create link
            </Button>
            <Button onClick={send('back')}>Back</Button>
          </Actions>
        </>,
      );
    case 'link':
      if (state.nearby) {
        return show(
          'Waiting for a device nearby',
          <>
            <p className="flow-lede">
              On the other computer, open Passage, choose Receive, then pick this computer from the
              list of devices nearby.
            </p>
            <p className="muted">
              This computer is announced on your network only while it waits, and nothing about you
              or the files is announced. No server or internet connection is used. You compare a
              code with them before anything is sent.
            </p>
            <Actions>
              <Button onClick={() => dispatch({ type: 'ask', what: 'revoke' })}>
                Stop waiting
              </Button>
            </Actions>
          </>,
          [['A device connects', send('recipientConnected')]],
        );
      }
      return show(
        app ? 'Send them this link' : 'Keep this tab open',
        <>
          {!app && (
            <p className="flow-lede">
              You are sending from the browser. If you reload or close this tab, the transfer ends
              and you need a new link.
            </p>
          )}
          <label className="flow-field">
            {live ? 'Private link' : 'Private link (sample)'}
            <input
              type="text"
              readOnly
              value={live ? state.link : SAMPLE_LINK}
              placeholder="Making your link…"
              onFocus={(event) => event.target.select()}
            />
          </label>
          <Actions>
            {(!live || state.link) && (
              <CopyButton
                text={live ? state.link : SAMPLE_LINK}
                failed="Couldn’t copy. Select the link and press Ctrl+C."
              />
            )}
            <Button onClick={() => dispatch({ type: 'ask', what: 'revoke' })}>Revoke link</Button>
          </Actions>
          <p className="muted">
            Anyone who can read the message with this link can use it. It stops working after 24
            hours if nobody accepts.
          </p>
          {app ? (
            <p className="muted">
              Keep this computer on. You can close this window: Passage stays in the system tray.
            </p>
          ) : (
            appLink && (
              <p className="muted">For very large files, {appLink} can resume after a restart.</p>
            )
          )}
        </>,
        [['They open the link', send('recipientConnected')]],
      );
    case 'code':
      return show(
        'Does their code match?',
        <>
          <p className="flow-lede">Ask them to read you the code on their screen.</p>
          <p className="flow-code">{code}</p>
          <p className="muted">Check by phone or in person. They cannot see your file names yet.</p>
          <Actions>
            <Button primary onClick={send('codesMatch')}>
              {live ? 'It matches, connect' : 'It matches, send'}
            </Button>
            <Button onClick={send('codesDiffer')}>It doesn’t match</Button>
          </Actions>
        </>,
      );
    case 'connected':
      return show(
        'Connected',
        <>
          <p className="flow-lede">
            {state.askFirst
              ? 'The codes matched and you approved them.'
              : 'Someone opened your link. You chose not to compare codes.'}
          </p>
          <p className="muted">
            They can now see the names and sizes. Nothing is sent until they accept.
          </p>
          <Connection up via={state.via} />
          <Actions>
            <Button onClick={() => dispatch({ type: 'ask', what: 'cancel' })}>Disconnect</Button>
          </Actions>
        </>,
        [],
        'Connected. Waiting for them to accept.',
      );
    case 'done': {
      if (live) {
        const all = state.progress.saved === sum.files;
        return show(
          all ? 'Saved on their computer' : 'Finished, with files missing',
          <>
            <p className="flow-big">
              {state.progress.saved} of {sum.files}
            </p>
            <p className="flow-lede">
              {all
                ? 'Every piece matched what you sent, and their browser has saved the files.'
                : 'Their browser saved these. The rest could not be read here or created there.'}
            </p>
            <Actions>
              <Button primary onClick={send('restart')}>
                Send something else
              </Button>
            </Actions>
          </>,
        );
      }
      return show(
        'Saved on their computer',
        <>
          <p className="flow-big">{formatSize(SAMPLE_TOTAL)}</p>
          <p className="flow-lede">
            {state.skipped
              ? 'You skipped one file. Every piece of the others matched what you sent.'
              : 'Every piece matched what you sent.'}
          </p>
          <FileList
            items={SAMPLE_ITEMS}
            status={(_, i) => (state.skipped && i === 1 ? 'Skipped' : 'Saved')}
          />
          <Actions>
            <Button primary onClick={send('restart')}>
              Send something else
            </Button>
          </Actions>
        </>,
      );
    }
    case 'transfer':
      break;
  }

  if (mode === 'finishing') {
    return show(
      'They are finishing the save',
      <>
        <p className="flow-lede">
          Everything is sent. Their browser is writing the last file to disk, which can take a while
          for large files.
        </p>
        <p className="muted">
          {app ? 'Keep this computer on' : 'Keep this tab open'} until it says saved.
        </p>
      </>,
      [['They finish saving', send('saved')]],
      'Everything is sent. They are finishing the save.',
    );
  }
  if (mode === 'changed') {
    return show(
      'A file changed while sending',
      <>
        <Problem
          happened="Reception master.mov was changed on this computer after sending started."
          safe="Mixing old and new parts would damage it, so that file stopped. Files already saved are fine."
        />
        <Actions>
          <Button primary onClick={send('sendNewVersion')}>
            Send the new version from the start
          </Button>
          <Button onClick={send('skipFile')}>Skip this file</Button>
        </Actions>
      </>,
      [],
      'A file changed while sending.',
    );
  }

  const title = { moving: 'Sending', paused: 'Paused', lost: 'Connection interrupted' }[mode];
  const explain = {
    moving: app
      ? 'Keep this computer on. Closing this window does not stop it.'
      : 'Keep this tab open. A reload or close ends the transfer.',
    paused: 'Nothing is lost while both sides stay open.',
    lost: 'Reconnecting. It continues from the last saved piece.',
  }[mode];
  const controls: Control[] =
    mode === 'moving'
      ? [
          ['Connection drops', send('connectionLost')],
          ['A file changes', send('sourceChanged')],
          ['All data arrives', send('allSent')],
          ...(app
            ? ([['You close the app', () => dispatch({ type: 'ask', what: 'quit' })]] as Control[])
            : []),
        ]
      : mode === 'lost'
        ? [['Connection returns', send('connectionRestored')]]
        : [];

  return show(
    title,
    <>
      <p>{explain}</p>
      {live ? (
        <>
          <LiveProgress
            done={state.progress.bytes}
            total={sum.size}
            saved={state.progress.saved}
            files={sum.files}
            held={mode !== 'moving'}
            sender
          />
          {state.unreadable.length > 0 && (
            <p role="status">
              {plural(state.unreadable.length, 'file')} changed or could not be read, and will not
              arrive.
            </p>
          )}
        </>
      ) : (
        <SampleProgress held={mode !== 'moving'} sender />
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
        <Button onClick={() => dispatch({ type: 'ask', what: 'cancel' })}>Cancel transfer</Button>
      </Actions>
    </>,
    controls,
    `${title}. ${explain}`,
  );
}
