import { Logo } from '@passage/ui';
import { SendFlow, startWith, type Item } from '@passage/ui/flow';
import { lazy, Suspense, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Landing } from './landing/Landing';
import { useCanSend } from './landing/useCanSend';
import { startRecipient } from './net/recipient';
import { startSender } from './net/sender';
import { Compatibility, Download, Privacy } from './pages';
import { ReceiveFlow } from './receive/ReceiveFlow';
import { askBeforeLeaving, Link, navigate, usePath } from './router';

// Development only: the build leaves this out.
const Preview = import.meta.env.DEV ? lazy(() => import('./Preview')) : null;

const TITLES: Record<string, string> = {
  '/': 'Send big files straight across',
  '/send': 'Send files',
  '/r': 'Receive',
  '/privacy': 'Privacy',
  '/download': 'Windows app',
  '/compatibility': 'What works where',
};

const NAV = [
  ['/send', 'Send'],
  ['/r', 'Receive'],
  ['/privacy', 'Privacy'],
  ['/download', 'Windows app'],
] as const;

const guard = (busy: boolean) =>
  askBeforeLeaving(busy ? 'Leaving this page ends your link. Leave anyway?' : null);

/** Sending is offered by device, never by window width. */
const guardTransfer = (busy: boolean) =>
  askBeforeLeaving(busy ? 'Leaving this page ends the transfer. Leave anyway?' : null);

function Send({ items, onTaken }: { items: Item[]; onTaken: () => void }) {
  const canSend = useCanSend();
  // The screens keep their own copy, so a later visit starts empty.
  useEffect(() => onTaken(), [onTaken]);
  if (canSend) {
    return (
      <SendFlow
        platform="web"
        initial={startWith(items)}
        appLink={<Link to="/download">the Windows app</Link>}
        connect={startSender}
        onBusy={guard}
      />
    );
  }
  return (
    <div className="site-main">
      <h1 tabIndex={-1}>Sending needs a computer</h1>
      <p>On this device you can open a link someone sent you.</p>
      <Link to="/r" className="button">
        Receive with a link
      </Link>
    </div>
  );
}

export function App() {
  const path = usePath();
  const title = TITLES[path] ?? 'Page not found';
  // Files chosen on the landing page, held only in memory.
  const [chosen, setChosen] = useState<Item[]>([]);
  const previous = useRef(path);
  const forget = useCallback(() => setChosen([]), []);

  // A file dropped where nothing takes it must not make the browser open it and leave.
  useEffect(() => {
    const keep = (event: DragEvent) => {
      if (event.dataTransfer?.types.includes('Files')) event.preventDefault();
    };
    window.addEventListener('dragover', keep);
    window.addEventListener('drop', keep);
    return () => {
      window.removeEventListener('dragover', keep);
      window.removeEventListener('drop', keep);
    };
  }, []);

  useEffect(() => {
    document.title = `${title} | Passage`;
    // After moving between pages, take keyboard and screen reader users along.
    if (previous.current !== path) {
      window.scrollTo(0, 0);
      document.querySelector('h1')?.focus({ preventScroll: true });
    }
    previous.current = path;
  }, [path, title]);

  if (path === '/') {
    return (
      <Landing
        onPick={(items) => {
          setChosen(items);
          navigate('/send');
        }}
      />
    );
  }

  const page = (content: ReactNode) => <main className="site-main">{content}</main>;

  return (
    <>
      <header className="site-header">
        <Link to="/">
          <Logo />
        </Link>
        <nav aria-label="Main">
          {NAV.map(([to, name]) => (
            <Link key={to} to={to} current={to === path}>
              {name}
            </Link>
          ))}
        </nav>
      </header>
      {path === '/send' ? (
        <main>
          <Send items={chosen} onTaken={forget} />
        </main>
      ) : path === '/r' ? (
        <main>
          <ReceiveFlow connect={startRecipient} onBusy={guardTransfer} />
        </main>
      ) : path === '/privacy' ? (
        page(<Privacy />)
      ) : path === '/download' ? (
        page(<Download />)
      ) : path === '/compatibility' ? (
        page(<Compatibility />)
      ) : Preview && path === '/preview' ? (
        <main>
          <Suspense>
            <Preview />
          </Suspense>
        </main>
      ) : (
        page(
          <>
            <h1 tabIndex={-1}>Page not found</h1>
            <p>Check the address.</p>
          </>,
        )
      )}
    </>
  );
}
