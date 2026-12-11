import { Logo } from '@passage/ui';
import { lazy, Suspense, useEffect, useRef } from 'react';
import { Link, usePath } from './router';

// Development only: the build leaves this out.
const Preview = import.meta.env.DEV ? lazy(() => import('./Preview')) : null;

const PAGES: Record<string, { title: string; note: string }> = {
  '/': { title: 'Home', note: 'The landing page is built in Stage 7.' },
  '/r': { title: 'Receive', note: 'The receiving screens are built in Stage 8.' },
  '/privacy': { title: 'Privacy', note: 'This page is not written yet.' },
  '/download': { title: 'Windows app', note: 'There is no app to download yet.' },
};

const NOT_FOUND = { title: 'Page not found', note: 'Check the address.' };

export function App() {
  const path = usePath();
  const page = PAGES[path] ?? NOT_FOUND;
  const heading = useRef<HTMLHeadingElement>(null);
  const previous = useRef(path);

  useEffect(() => {
    document.title = `${page.title} | Passage`;
    // After moving between pages, take keyboard and screen reader users along.
    if (previous.current !== path) heading.current?.focus();
    previous.current = path;
  }, [path, page.title]);

  return (
    <>
      <header className="site-header">
        <Link to="/">
          <Logo />
        </Link>
        <nav aria-label="Main">
          {Object.entries(PAGES)
            .slice(1)
            .map(([to, { title }]) => (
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
