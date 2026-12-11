import type { ReactNode } from 'react';
import { Button } from '../Button';
import { formatSize } from './files';
import {
  Actions,
  Confirm,
  Connection,
  CopyButton,
  FileList,
  Frame,
  Problem,
  SampleControls,
  SampleProgress,
  useSlidingReducer,
  type Control,
} from './parts';
import { usePickers } from './pickers';
import { SAMPLE_CODE, SAMPLE_ITEMS, SAMPLE_LINK, SAMPLE_TOTAL } from './sample';
import { sendReducer, START, type SendEvent, type SendState } from './send';

type Props = {
  /** The website sends from a tab; the Windows app can pick up again after closing. */
  platform: 'web' | 'app';
  initial?: SendState;
  /** A link to the Windows app, offered by the website. */
  appLink?: ReactNode;
};

const THEIRS: Record<SendState['step'], [string, string]> = {
  select: ['Nothing yet', 'They know nothing about this until you send them a link.'],
  review: ['Nothing yet', 'They know nothing about this until you send them a link.'],
  who: ['Nothing yet', 'No link exists.'],
  link: ['The link', 'They open it and press Connect. Nothing about the files is shown yet.'],
  code: [SAMPLE_CODE, 'Their screen asks them to read this code to you.'],
  transfer: ['Saving as it arrives', 'Each piece is checked before it counts.'],
  done: ['In their folder', 'Checked and saved.'],
};

const ENDED = {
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
    title: 'Passage is closed',
    happened: 'Sending stopped for now.',
    safe: 'Open the app again and it continues with the same link. It lapses after 7 days without activity.',
  },
  cancelled: {
    title: 'Transfer cancelled',
    happened: 'The other files will not arrive, and the link no longer works.',
    safe: 'They keep the file already saved.',
  },
};

export function SendFlow({ platform, initial = START, appLink }: Props) {
  const [state, dispatch] = useSlidingReducer(sendReducer, initial);
  const { step, mode, ended, confirm } = state;
  const choosing = !ended && (step === 'select' || step === 'review');
  const pickers = usePickers((items) => dispatch({ type: 'picked', items }), choosing);
  const send = (type: Exclude<SendEvent, { items: unknown } | { id: number }>['type']) => () =>
    dispatch({ type } as SendEvent);
  const app = platform === 'app';

  const names = ['Files', 'Who', 'Link', 'Code', 'Transfer', 'Done'];
  const keys: SendState['step'][] = ['review', 'who', 'link', 'code', 'transfer', 'done'];
  if (!state.askFirst) {
    names.splice(3, 1);
    keys.splice(3, 1);
  }

  const [theirHead, theirText] = ended ? ['Closed', 'The connection has ended.'] : THEIRS[step];
  const frame = {
    steps: names,
    at: step === 'select' ? 0 : keys.indexOf(step),
    linked:
      !ended && (step === 'code' || step === 'done' || (step === 'transfer' && mode !== 'lost')),
    theirs: { who: 'Their side', head: theirHead, text: theirText },
    screen: ended ?? step,
    sample: !choosing && step !== 'who',
  };

  const show = (title: string, body: ReactNode, controls: Control[] = [], announce?: string) => (
    <Frame
      {...frame}
      title={title}
      announce={announce}
      controls={<SampleControls controls={controls} />}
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
      {confirm === 'cancel' && (
        <Confirm
          title="Cancel this transfer?"
          text="They keep the 1 file already saved. The other 5 will not arrive, and the link stops working."
          keep="Keep sending"
          go="Cancel transfer"
          onKeep={send('keep')}
          onGo={send('confirmed')}
        />
      )}
      {confirm === 'quit' && (
        <Confirm
          title="Quit while sending?"
          text="Sending stops. Open the app again and it continues with the same link. It lapses after 7 days without activity."
          keep="Keep sending"
          go="Quit"
          onKeep={send('keep')}
          onGo={send('confirmed')}
        />
      )}
    </Frame>
  );

  if (ended) {
    const { title, happened, safe } = ENDED[ended];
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
            <Button primary onClick={pickers.chooseFiles}>
              Choose files
            </Button>
            <Button onClick={pickers.chooseFolder}>Choose a folder</Button>
          </div>
        </>,
        [],
      );
    case 'review':
      return show(
        'Ready to send',
        <>
          <FileList items={state.items} onRemove={(id) => dispatch({ type: 'remove', id })} />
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
            <Button onClick={pickers.chooseFiles}>Add files</Button>
            <Button onClick={pickers.chooseFolder}>Add a folder</Button>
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
              checked={state.askFirst}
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
          <p className="muted">
            Sending isn’t built yet. The next screens are samples and use made-up files, not yours.
          </p>
          <Actions>
            <Button primary onClick={send('createLink')}>
              Create link
            </Button>
            <Button onClick={send('back')}>Back</Button>
          </Actions>
        </>,
      );
    case 'link':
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
            Private link (sample)
            <input
              type="text"
              readOnly
              value={SAMPLE_LINK}
              onFocus={(event) => event.target.select()}
            />
          </label>
          <Actions>
            <CopyButton
              text={SAMPLE_LINK}
              failed="Couldn’t copy. Select the link and press Ctrl+C."
            />
            <Button onClick={() => dispatch({ type: 'ask', what: 'revoke' })}>Revoke link</Button>
          </Actions>
          <p className="muted">
            Anyone who can read the message with this link can use it. It stops working after 24
            hours if nobody accepts.
          </p>
          {app ? (
            <p className="muted">Keep this computer on and Passage open.</p>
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
          <p className="flow-code">{SAMPLE_CODE}</p>
          <p className="muted">Check by phone or in person. They cannot see your file names yet.</p>
          <Actions>
            <Button primary onClick={send('codesMatch')}>
              It matches, send
            </Button>
            <Button onClick={send('codesDiffer')}>It doesn’t match</Button>
          </Actions>
        </>,
      );
    case 'done':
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
        <p className="muted">Keep {app ? 'the app' : 'this tab'} open until it says saved.</p>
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
      ? 'Keep this computer on and Passage open.'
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
      <SampleProgress held={mode !== 'moving'} sender />
      <Connection up={mode !== 'lost'} />
      <Actions>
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
