// Development only: jumps to any screen of the two journeys. The build leaves this out.
import { SendFlow, START as SEND, type SendState } from '@passage/ui/flow';
import { START as RECEIVE, type ReceiveState } from './receive/receive';
import { ReceiveFlow } from './receive/ReceiveFlow';

const send = (change: Partial<SendState>) => (
  <SendFlow platform="web" initial={{ ...SEND, ...change }} />
);
const appSend = (change: Partial<SendState>) => (
  <SendFlow platform="app" initial={{ ...SEND, ...change }} />
);
const receive = (change: Partial<ReceiveState>) => (
  <ReceiveFlow initial={{ ...RECEIVE, ...change }} />
);

// Names are the ids used in docs/UX_FLOWS.md.
const SCREENS: Record<string, () => React.ReactNode> = {
  's-select': () => appSend({}),
  's-waiting': () => appSend({ step: 'link' }),
  's-revoke': () => appSend({ step: 'link', confirm: 'revoke' }),
  's-approve': () => appSend({ step: 'code' }),
  's-mismatch': () => appSend({ step: 'code', ended: 'mismatch' }),
  's-sending': () => appSend({ step: 'transfer' }),
  's-paused': () => appSend({ step: 'transfer', mode: 'paused' }),
  's-lost': () => appSend({ step: 'transfer', mode: 'lost' }),
  's-cancel': () => appSend({ step: 'transfer', confirm: 'cancel' }),
  's-quit': () => appSend({ step: 'transfer', confirm: 'quit' }),
  's-finishing': () => appSend({ step: 'transfer', mode: 'finishing' }),
  's-done': () => appSend({ step: 'done' }),
  's-changed': () => appSend({ step: 'transfer', mode: 'changed' }),
  's-browser': () => send({ step: 'link' }),
  'b-invite': () => send({ step: 'who' }),
  'w-receive': () => receive({}),
  'r-compat': () => receive({ step: 'unsupported' }),
  'r-landing': () => receive({ step: 'open' }),
  'r-connecting': () => receive({ step: 'connecting' }),
  'r-code': () => receive({ step: 'code' }),
  'r-review': () => receive({ step: 'review' }),
  'r-folder': () => receive({ step: 'folder' }),
  'r-receiving': () => receive({ step: 'transfer' }),
  'r-paused': () => receive({ step: 'transfer', mode: 'paused' }),
  'r-lost': () => receive({ step: 'transfer', mode: 'lost' }),
  'r-cancel': () => receive({ step: 'transfer', confirm: true }),
  'r-finishing': () => receive({ step: 'transfer', mode: 'finishing' }),
  'r-done': () => receive({ step: 'done' }),
  'r-return': () => receive({ step: 'transfer', mode: 'return' }),
  'r-declined': () => receive({ ended: 'declined' }),
  'r-refused': () => receive({ ended: 'refused' }),
  'r-offline': () => receive({ ended: 'offline' }),
  'r-expired': () => receive({ ended: 'expired' }),
  'r-revoked': () => receive({ ended: 'revoked' }),
  'r-inuse': () => receive({ ended: 'inuse' }),
  'r-nodirect': () => receive({ ended: 'nodirect' }),
  'r-disk': () => receive({ step: 'transfer', mode: 'disk' }),
  'r-permission': () => receive({ step: 'transfer', mode: 'permission' }),
  'r-corrupt': () => receive({ step: 'transfer', mode: 'corrupt' }),
};

export default function Preview() {
  const screen = SCREENS[new URLSearchParams(window.location.search).get('screen') ?? ''];
  if (screen) return screen();
  return (
    <div className="site-main preview">
      <h1>Screens</h1>
      <p>Development only.</p>
      <ul className="preview-row">
        {Object.keys(SCREENS).map((id) => (
          <li key={id}>
            <a href={`/preview?screen=${id}`}>{id}</a>
          </li>
        ))}
      </ul>
    </div>
  );
}
