// The pieces every transfer screen is made of: your side, the link, their side.
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { flushSync } from 'react-dom';
import { Button } from '../Button';
import { ProgressMap } from '../ProgressMap';
import './flow.css';
import { formatSize, plural, totals, type Item } from './files';
import { SAMPLE_DONE, SAMPLE_TOTAL } from './sample';
import type { Route } from './send';

type Screen = { step: string; ended: string | null };

const BACKWARD = ['back', 'restart', 'newLink', 'cancelConnect', 'remove'];

/**
 * A reducer whose step changes slide sideways, where the browser can and motion is welcome.
 * The state is worked out as each event arrives, so events from the network keep their
 * order even while a slide is still waiting to start.
 */
export function useSlidingReducer<S extends Screen, E extends { type: string }>(
  reducer: (state: S, event: E) => S,
  initial: S,
) {
  const [state, setState] = useState(initial);
  const latest = useRef(state);
  const dispatch = useCallback(
    (event: E) => {
      const before = latest.current;
      const next = reducer(before, event);
      if (next === before) return;
      latest.current = next;
      const show = () => setState(latest.current);
      const moves = next.step !== before.step || next.ended !== before.ended;
      const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      if (!moves || still || !document.startViewTransition) return show();
      document.documentElement.dataset.slide = BACKWARD.includes(event.type) ? 'back' : 'forward';
      // A quick second change skips the first slide, which is expected, not an error.
      document.startViewTransition(() => flushSync(show)).ready.catch(() => {});
    },
    [reducer],
  );
  return [state, dispatch] as const;
}

type FrameProps = {
  steps: string[];
  at: number;
  /** Connected: the line between the two sides turns solid. */
  linked: boolean;
  theirs: { who: string; head: string; text: string };
  /** Changes when a new screen appears, so focus can follow it. */
  screen: string;
  /** Spoken when it changes within a screen, such as "Paused". */
  announce?: string;
  title: string;
  sample?: boolean;
  controls?: ReactNode;
  children: ReactNode;
};

export function Frame({ steps, at, linked, theirs, screen, announce, ...rest }: FrameProps) {
  const heading = useRef<HTMLHeadingElement>(null);
  const shown = useRef(screen);
  const note = useId();

  // Set once focus has been inside, so that opening the page never moves it.
  const held = useRef(false);

  useEffect(() => {
    if (shown.current !== screen) {
      shown.current = screen;
      window.scrollTo(0, 0);
      heading.current?.focus({ preventScroll: true });
    } else if (held.current && document.activeElement === document.body) {
      // The control that had focus is gone, such as Pause replaced by a problem.
      heading.current?.focus({ preventScroll: true });
    }
  });

  return (
    <div className="flow" onFocus={() => (held.current = true)}>
      <ol className="flow-stops" aria-label="Steps">
        {steps.map((name, i) => (
          <li
            key={name}
            data-past={i < at || undefined}
            aria-current={i === at ? 'step' : undefined}
          >
            {name}
          </li>
        ))}
      </ol>
      {rest.sample && (
        <p className="flow-sample" id={note}>
          <b>Sample screens.</b> Nothing is connected or sent, and the names, numbers and codes here
          are made up.
        </p>
      )}
      <div className="flow-sides">
        <section className="flow-mine" aria-label="Your side">
          <h1 ref={heading} tabIndex={-1} aria-describedby={rest.sample ? note : undefined}>
            {rest.title}
          </h1>
          {rest.children}
        </section>
        <div className="flow-link" data-linked={linked || undefined} aria-hidden="true" />
        <aside className="flow-theirs">
          <b>{theirs.who}</b>
          <strong>{theirs.head}</strong>
          <span>{theirs.text}</span>
        </aside>
      </div>
      <p className="visually-hidden" role="status">
        {announce}
      </p>
      {rest.controls}
    </div>
  );
}

export type Control = [label: string, send: () => void];

/** Stand-ins for the other side and the network. Kept apart from the product's own buttons. */
export function SampleControls({ controls }: { controls: Control[] }) {
  if (!controls.length) return null;
  return (
    <aside className="flow-controls" aria-label="Sample controls">
      <p>Sample controls. They stand in for the other side and the network.</p>
      <div>
        {controls.map(([label, send]) => (
          <Button key={label} onClick={send}>
            {label}
          </Button>
        ))}
      </div>
    </aside>
  );
}

/** `stay`: kept in view at the bottom of the window while the rest of the page scrolls. */
export const Actions = ({ children, stay }: { children: ReactNode; stay?: boolean }) => (
  <div className="flow-actions" data-stay={stay || undefined}>
    {children}
  </div>
);

const SHOWN = 100;

export function FileList({
  items,
  status,
  onRemove,
}: {
  items: Item[];
  status?: (item: Item, index: number) => string;
  onRemove?: (id: number) => void;
}) {
  const sum = totals(items);
  const list = useRef<HTMLUListElement>(null);
  const removed = useRef<number | null>(null);
  // After a removal, focus moves to the row that took its place.
  useEffect(() => {
    if (removed.current === null) return;
    const buttons = list.current?.querySelectorAll<HTMLButtonElement>('[data-remove]');
    buttons?.[Math.min(removed.current, buttons.length - 1)]?.focus();
    removed.current = null;
  }, [items]);
  return (
    <>
      <ul className="flow-files" ref={list}>
        {items.slice(0, SHOWN).map((item, i) => (
          <li key={item.id}>
            {item.folder ? (
              <details>
                <summary>
                  <span className="name">{item.name}</span>
                  <span className="kind">Folder, {plural(item.contents.length, 'file')}</span>
                </summary>
                <ul>
                  {item.contents.slice(0, SHOWN).map((file) => (
                    <li key={file.path}>
                      <span className="name">{file.path}</span>
                      <span>{formatSize(file.size)}</span>
                    </li>
                  ))}
                  {item.contents.length > SHOWN && <li>and {item.contents.length - SHOWN} more</li>}
                </ul>
              </details>
            ) : (
              <span className="name">{item.name}</span>
            )}
            {status && <span className="kind">{status(item, i)}</span>}
            <span className="size">{formatSize(item.size)}</span>
            {onRemove && (
              <button
                type="button"
                className="flow-text-button"
                aria-label={`Remove ${item.name}`}
                data-remove
                onClick={() => {
                  removed.current = i;
                  onRemove(item.id);
                }}
              >
                Remove
              </button>
            )}
          </li>
        ))}
        {items.length > SHOWN && <li>and {items.length - SHOWN} more</li>}
      </ul>
      <p className="flow-total">
        {plural(items.length, 'item')}, {plural(sum.files, 'file')}, {formatSize(sum.size)}
      </p>
    </>
  );
}

export function Problem({ happened, safe }: { happened: string; safe: string }) {
  return (
    <>
      <p className="flow-mark" aria-hidden="true">
        !
      </p>
      <p className="flow-lede">{happened}</p>
      <p className="muted">{safe}</p>
    </>
  );
}

const ROUTES: Record<Route, string> = {
  local: 'Local network connection, encrypted',
  direct: 'Direct connection, encrypted',
  relayed: 'Relayed connection, encrypted',
};

export function Connection({ up, via = 'direct' }: { up: boolean; via?: Route | null }) {
  return (
    <details className="flow-connection">
      <summary>
        {!up ? 'No connection right now' : via ? ROUTES[via] : 'Connected, encrypted'}
      </summary>
      <p>
        Files go straight between the two devices, with no relay. A small server only helps them
        find each other. Each side can see the other’s IP address.
      </p>
    </details>
  );
}

/** Progress with fixed sample figures. It never moves by itself. */
export function SampleProgress({ held, sender }: { held: boolean; sender: boolean }) {
  const done = formatSize(SAMPLE_DONE);
  const total = formatSize(SAMPLE_TOTAL);
  const percent = Math.floor((SAMPLE_DONE / SAMPLE_TOTAL) * 100);
  return (
    <>
      <p className="flow-big">{done}</p>
      <p>
        of {total} {sender ? 'received by them' : 'received'}
      </p>
      <ProgressMap
        done={SAMPLE_DONE}
        total={SAMPLE_TOTAL}
        held={held}
        valueText={`Sample: ${percent} percent, ${done} of ${total}`}
      />
      <p className="flow-key" aria-hidden="true">
        <span data-cell="checked">Checked</span>
        {held ? <span data-cell="held">On hold</span> : <span data-cell="moving">Moving now</span>}
        <span data-cell="left">Still to come</span>
      </p>
      <dl className="flow-stats">
        <div>
          <dt>Speed now</dt>
          <dd>{held ? '0 MB/s' : '12 MB/s'}</dd>
        </div>
        <div>
          <dt>Time left, estimate</dt>
          <dd>{held ? 'unknown' : 'about 2 h 40 min'}</dd>
        </div>
        <div>
          <dt>{sender ? 'Files they saved' : 'Files saved'}</dt>
          <dd>1 of 6</dd>
        </div>
        <div>
          <dt>Checks</dt>
          <dd>all passed</dd>
        </div>
      </dl>
    </>
  );
}

// Bytes per second over the last few seconds, or null before there is enough to say.
function useSpeed(done: number, held: boolean) {
  const [speed, setSpeed] = useState<number | null>(null);
  const latest = useRef(done);
  useEffect(() => {
    latest.current = done;
  }, [done]);
  useEffect(() => {
    if (held) return;
    const samples: [number, number][] = [[performance.now(), latest.current]];
    const timer = setInterval(() => {
      samples.push([performance.now(), latest.current]);
      if (samples.length > 8) samples.shift();
      const [from, first] = samples[0]!;
      const [now, last] = samples.at(-1)!;
      setSpeed(samples.length > 2 ? Math.max(0, ((last - first) * 1000) / (now - from)) : null);
    }, 1000);
    return () => {
      clearInterval(timer);
      setSpeed(null);
    };
  }, [held]);
  return held ? 0 : speed;
}

function duration(seconds: number) {
  if (seconds < 60) return 'under a minute';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `about ${minutes} min`;
  return `about ${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

/** Real figures: bytes that have been checked and written, never what was merely sent. */
export function LiveProgress({
  done,
  total,
  saved,
  files,
  held,
  sender,
}: {
  done: number;
  total: number;
  saved: number;
  files: number;
  held: boolean;
  sender: boolean;
}) {
  const speed = useSpeed(done, held);
  const percent = total ? Math.floor((done / total) * 100) : 0;
  const amount = formatSize(done);
  const all = formatSize(total);
  return (
    <>
      <p className="flow-big">{amount}</p>
      <p>
        of {all} {sender ? 'received by them' : 'received'}
      </p>
      <ProgressMap
        done={done}
        total={total}
        held={held}
        valueText={`${percent} percent, ${amount} of ${all}`}
      />
      <p className="flow-key" aria-hidden="true">
        <span data-cell="checked">Checked</span>
        {held ? <span data-cell="held">On hold</span> : <span data-cell="moving">Moving now</span>}
        <span data-cell="left">Still to come</span>
      </p>
      <dl className="flow-stats">
        <div>
          <dt>Speed now</dt>
          <dd>{speed === null ? 'measuring' : `${formatSize(Math.round(speed))}/s`}</dd>
        </div>
        <div>
          <dt>Time left, estimate</dt>
          <dd>{speed ? duration((total - done) / speed) : 'unknown'}</dd>
        </div>
        <div>
          <dt>{sender ? 'Files they saved' : 'Files saved'}</dt>
          <dd>
            {saved} of {files}
          </dd>
        </div>
      </dl>
    </>
  );
}

/** A modal question. The browser keeps focus inside and gives it back on close. */
export function Confirm({
  title,
  text,
  keep,
  go,
  onKeep,
  onGo,
}: {
  title: string;
  text: string;
  keep: string;
  go: string;
  onKeep: () => void;
  onGo: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const label = useId();
  useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);
  return (
    <dialog
      ref={dialog}
      className="flow-dialog"
      aria-labelledby={label}
      onCancel={(event) => {
        event.preventDefault();
        onKeep();
      }}
    >
      <h2 id={label}>{title}</h2>
      <p>{text}</p>
      <Actions>
        {/* First, so it has focus when the question opens. */}
        <Button primary onClick={onKeep}>
          {keep}
        </Button>
        <Button onClick={onGo}>{go}</Button>
      </Actions>
    </dialog>
  );
}

export function CopyButton({ text, failed }: { text: string; failed: string }) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setState('copied');
    } catch {
      setState('failed');
    }
  };
  return (
    <>
      <Button primary onClick={copy}>
        {state === 'copied' ? 'Copied' : 'Copy link'}
      </Button>
      <span className="muted" role="status">
        {state === 'failed' ? failed : ''}
      </span>
    </>
  );
}
