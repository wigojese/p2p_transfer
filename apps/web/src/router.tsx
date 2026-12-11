import { useEffect, useState, type ReactNode } from 'react';

// Path routes only. The receive link keeps its secret after "#", so nothing here
// reads, writes or logs the fragment.
const NAVIGATE = 'passage:navigate';

export function usePath(): string {
  const [path, setPath] = useState(() => window.location.pathname);
  useEffect(() => {
    const update = () => setPath(window.location.pathname);
    window.addEventListener('popstate', update);
    window.addEventListener(NAVIGATE, update);
    return () => {
      window.removeEventListener('popstate', update);
      window.removeEventListener(NAVIGATE, update);
    };
  }, []);
  return path;
}

// A question asked before leaving a page that is doing something.
let question: string | null = null;
export const askBeforeLeaving = (text: string | null) => {
  question = text;
};

export function navigate(to: string) {
  if (question && to !== window.location.pathname && !window.confirm(question)) return;
  window.history.pushState(null, '', to);
  window.dispatchEvent(new Event(NAVIGATE));
}

export function Link({
  to,
  children,
  current,
  className,
}: {
  to: string;
  children: ReactNode;
  current?: boolean;
  className?: string;
}) {
  return (
    <a
      href={to}
      className={className}
      aria-current={current ? 'page' : undefined}
      onClick={(event) => {
        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey) return;
        event.preventDefault();
        navigate(to);
      }}
    >
      {children}
    </a>
  );
}
