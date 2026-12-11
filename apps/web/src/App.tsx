import { Logo } from '@passage/ui';
import { lazy, Suspense, useEffect, useRef } from 'react';
import { Landing } from './landing/Landing';
import { Link, usePath } from './router';

// Development only: the build leaves this out.
const Preview = import.meta.env.DEV ? lazy(() => import('./Preview')) : null;

const PAGES: Record<string, { title: string; note: string }> = {
  '/r': { title: 'Receive', note: 'The receiving screens are built in Stage 8.' },
  '/privacy': { title: 'Privacy', note: 'This page is not written yet.' },
  '/download': { title: 'Windows app', note: 'There is no app to download yet.' },
};

const HOME = { title: 'Send big files straight across', note: '' };
const NOT_FOUND = { title: 'Page not found', note: 'Check the address.' };

export function App() {
  const path = usePath();
  const page = path === '/' ? HOME : (PAGES[path] ?? NOT_FOUND);
  const heading = useRef<HTMLHeadingElement>(null);
  const previous = useRef(path);

  useEffect(() => {
    document.title = `${page.title} | Passage`;
    // After moving between pages, take keyboard and screen reader users along.
    if (previous.current !== path) {
      window.scrollTo(0, 0);
      heading.current?.focus({ preventScroll: true });
    }
    previous.current = path;
  }, [path, page.title]);

  if (path === '/') return <Landing headingRef={heading} />;

  return (
    <>
      <header className="site-header">
        <Link to="/">
          <Logo />
        </Link>
        <nav aria-label="Main">
          {Object.entries(PAGES).map(([to, { title }]) => (
            <Link key={to} to={to} current={to === path}>
              {title}
            </Link>
          ))}
        </nav>
      </header>
      <main className="site-main">
        {Preview && path === '/preview' ? (
          <Suspense>
            <Preview />
          </Suspense>
        ) : (
          <>
            <h1 ref={heading} tabIndex={-1}>
              {page.title}
            </h1>
            <p>Placeholder. {page.note}</p>
          </>
        )}
      </main>
    </>
  );
}
