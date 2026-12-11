import { Button, Logo } from '@passage/ui';
import { usePickers, type Item } from '@passage/ui/flow';
import { useEffect, useRef } from 'react';
import { Link } from '../router';
import { setupHeroGrid } from './heroGrid';
import './landing.css';
import { setupSideways } from './sideways';
import { useCanSend } from './useCanSend';

const SECTIONS = [
  ['start', 'Start'],
  ['how', 'How it works'],
  ['privacy', 'Privacy'],
  ['large', 'Large files'],
  ['app', 'Windows app'],
] as const;

export function Landing({ onPick }: { onPick: (items: Item[]) => void }) {
  const canSend = useCanSend();
  const { dragging, message, chooseFiles, chooseFolder, inputs } = usePickers(onPick, canSend);
  const root = useRef<HTMLDivElement>(null);
  const hero = useRef<HTMLElement>(null);
  const relayout = useRef(() => {});

  useEffect(() => setupHeroGrid(hero.current!), []);

  useEffect(() => {
    const movement = setupSideways(root.current!);
    relayout.current = movement.layout;
    return movement.destroy;
  }, []);

  // New words can change whether a section still fits the window.
  useEffect(() => relayout.current(), [message, canSend]);

  return (
    <div className="landing" ref={root}>
      <header className="top">
        <Link to="/">
          <Logo />
        </Link>
        <nav aria-label="Main">
          <a href="#how">How it works</a>
          <a href="#privacy">Privacy</a>
          <a href="#app">Windows app</a>
        </nav>
        {canSend ? (
          <Button onClick={chooseFiles}>Send files</Button>
        ) : (
          <Link to="/r" className="button">
            Receive
          </Link>
        )}
      </header>

      <main className="journey">
        <div className="view">
          <div className="track">
            <section className="panel hero" id="start" tabIndex={-1} ref={hero} aria-label="Start">
              <div className="hero-cols">
                <div className="hero-intro">
                  <h1 tabIndex={-1}>
                    <span>Straight</span> <span>across.</span>
                  </h1>
                  <p className="lede">
                    Big files go from your computer to theirs, checked piece by piece. Nothing is
                    uploaded to our cloud storage.
                  </p>
                </div>
                <div className="disc" data-dragging={dragging || undefined}>
                  <p className="disc-title" role="status">
                    {!canSend ? 'Got a link?' : (message ?? 'Drop your files here.')}
                  </p>
                  {canSend ? (
                    <>
                      <Button className="disc-main" onClick={chooseFiles}>
                        Choose files
                      </Button>
                      <Button className="disc-other" onClick={chooseFolder}>
                        Choose a folder
                      </Button>
                    </>
                  ) : (
                    <Link to="/r" className="button disc-main">
                      Receive with a link
                    </Link>
                  )}
                </div>

                <div className="hero-more">
                  {!canSend && (
                    <p className="muted">
                      Sending works from a computer. On this device you can open a link someone sent
                      you.
                    </p>
                  )}
                  <p className="also">
                    {canSend && <Link to="/r">Receive with a link</Link>}
                    <a href="#app">Get the Windows app</a>
                  </p>
                  <p className="muted">
                    Files travel directly between the two devices, or not at all.
                  </p>
                  <p className="preview-note">
                    Early preview: sending and receiving don’t work yet.
                  </p>
                </div>
              </div>
            </section>

            <section className="panel" id="how" tabIndex={-1} aria-labelledby="how-title">
              <h2 id="how-title">Three stops, no depot.</h2>
              <ol className="chain">
                <li>
                  <b>Pick files or folders</b>No zipping and no upload.
                </li>
                <li>
                  <b>Share a private link</b>Then compare a short code.
                </li>
                <li>
                  <b>They accept and save</b>Into a folder they choose.
                </li>
              </ol>
            </section>

            <section className="panel" id="privacy" tabIndex={-1} aria-labelledby="privacy-title">
              <h2 id="privacy-title">We’re beside the path, not on it.</h2>
              <div className="privacy-cols">
                <div
                  className="path"
                  role="img"
                  aria-label="Your computer and theirs are joined directly. A small server helps them find each other. Files do not pass through it."
                >
                  <div className="node server">Our server</div>
                  <span className="hint" />
                  <span className="hint right" />
                  <div className="node device mine">Your computer</div>
                  <div className="wire" />
                  <div className="node device theirs">Their computer</div>
                  <p className="say">Files travel here, encrypted</p>
                </div>
                <div>
                  <p className="lede">
                    The server introduces the two devices. It sees network addresses, not file names
                    or contents. There is no relay: if a direct connection can’t be made, nothing is
                    sent.
                  </p>
                  <p className="muted">
                    This doesn’t make you anonymous. Each side can see the other’s IP address.
                  </p>
                  <p className="also">
                    <Link to="/privacy">Privacy and connection details</Link>
                  </p>
                </div>
              </div>
            </section>

            <section className="panel" id="large" tabIndex={-1} aria-labelledby="large-title">
              <h2 id="large-title">The line can drop. Your place stays.</h2>
              <div className="ribbon" aria-hidden="true">
                <i className="checked" />
                <i className="moving" />
                <i className="remaining" />
              </div>
              <p className="lede">
                If the connection drops, it carries on from the last checked piece. If the receiving
                tab closes, finished files are kept and the unfinished one starts again.
              </p>
              <p className="muted">
                Both computers need to stay on. How long it takes depends on the slower connection.
              </p>
            </section>

            <section className="panel end" id="app" tabIndex={-1} aria-labelledby="app-title">
              <h2 id="app-title">Passage for Windows</h2>
              <p className="lede">
                Keeps sending in the background and continues after a restart. Recipients need
                nothing installed.
              </p>
              <div className="end-actions">
                <Button disabled>No app to download yet</Button>
                <Link to="/download">About the Windows app</Link>
              </div>
              <footer>
                <p>
                  Planned: sending from a computer, receiving large files in Chrome or Edge, and an
                  app for Windows 11.
                </p>
                <nav aria-label="Footer">
                  <a href="#how">How it works</a>
                  <Link to="/privacy">Privacy details</Link>
                  <Link to="/compatibility">Compatibility</Link>
                  <Link to="/r">Receive with a link</Link>
                </nav>
              </footer>
            </section>
          </div>
        </div>
      </main>

      <nav className="route" aria-label="Sections">
        <ol>
          {SECTIONS.map(([id, name]) => (
            <li key={id}>
              <a href={`#${id}`}>
                <i />
                {name}
              </a>
            </li>
          ))}
          <li className="dot" aria-hidden="true" />
        </ol>
      </nav>

      {inputs}
    </div>
  );
}
