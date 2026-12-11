// "Crossing" movement: vertical scrolling carries the page sideways along a route.
// It needs a mouse, a large enough window, motion allowed and every section fitting
// the window; otherwise the page scrolls down as usual.
const WIDE = '(min-width: 900px) and (min-height: 640px) and (pointer: fine)';

export function setupSideways(root: HTMLElement): { layout: () => void; destroy: () => void } {
  const find = (selector: string) => root.querySelector<HTMLElement>(selector)!;
  const header = find('.top');
  const journey = find('.journey');
  const view = find('.view');
  const track = find('.track');
  const route = find('.route ol');
  const dot = find('.route .dot');
  const panels = [...track.querySelectorAll<HTMLElement>(':scope > .panel')];
  const stops = [...root.querySelectorAll<HTMLAnchorElement>('.route a')];

  const wide = window.matchMedia(WIDE);
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const on = () => root.classList.contains('sideways');
  const range = () => journey.offsetHeight - window.innerHeight;

  const paint = () => {
    if (!on()) return;
    const progress = Math.min(1, Math.max(0, (window.scrollY - journey.offsetTop) / range()));
    const at = progress * (panels.length - 1);
    track.style.transform = `translate3d(${-at * panels[0]!.offsetWidth}px, 0, 0)`;
    // The dot sits exactly on each stop and travels between them.
    const origin = route.getBoundingClientRect().left;
    const centres = stops.map((stop) => {
      const mark = stop.firstElementChild!.getBoundingClientRect();
      return mark.left + mark.width / 2 - origin;
    });
    const from = Math.min(centres.length - 2, Math.floor(at));
    const x = centres[from]! + (centres[from + 1]! - centres[from]!) * (at - from);
    dot.style.transform = `translateX(${x - 7}px)`;
    const current = Math.round(at);
    stops.forEach((stop, i) => {
      if (i === current) stop.setAttribute('aria-current', 'true');
      else stop.removeAttribute('aria-current');
    });
    header.toggleAttribute('data-dark', current === panels.length - 1);
  };

  // A sideways section cannot scroll, so all of its content has to fit the window.
  const fits = (panel: HTMLElement) => {
    const content = [...panel.children].filter((child) => !child.classList.contains('hero-grid'));
    const last = content.at(-1)!;
    const style = getComputedStyle(panel);
    const height =
      last.getBoundingClientRect().bottom +
      parseFloat(getComputedStyle(last).marginBottom) -
      content[0]!.getBoundingClientRect().top;
    return (
      height + parseFloat(style.paddingTop) + parseFloat(style.paddingBottom) <=
      window.innerHeight + 1
    );
  };

  const layout = () => {
    root.classList.toggle('sideways', wide.matches && !reduceMotion.matches);
    if (on() && !panels.every(fits)) root.classList.remove('sideways');
    if (!on()) {
      track.style.transform = '';
      header.removeAttribute('data-dark');
    }
    paint();
  };

  const goTo = (index: number, smooth: boolean) => {
    const behavior = smooth && !reduceMotion.matches ? 'smooth' : 'instant';
    if (on()) {
      const top = journey.offsetTop + (range() * index) / (panels.length - 1);
      window.scrollTo({ top, behavior });
    } else {
      panels[index]!.scrollIntoView({ behavior });
    }
  };

  const click = (event: MouseEvent) => {
    const link = (event.target as Element).closest<HTMLAnchorElement>('a[href^="#"]');
    if (!link) return;
    const index = panels.findIndex((panel) => `#${panel.id}` === link.getAttribute('href'));
    if (index < 0) return;
    event.preventDefault();
    // Keyboard users continue from the section they asked for.
    panels[index]!.focus({ preventScroll: true });
    goTo(index, true);
  };
  // Keyboard focus must never land off screen. Only for keyboard focus: scrolling
  // on a mouse press would move a button before its click lands.
  const focus = (event: FocusEvent) => {
    if (!on()) return;
    view.scrollLeft = 0;
    const target = event.target as HTMLElement;
    const panel = target.closest<HTMLElement>('.panel');
    if (!panel || panel === target || !target.matches(':focus-visible')) return;
    if (Math.abs(panel.getBoundingClientRect().left) > 2) goTo(panels.indexOf(panel), false);
  };

  root.addEventListener('click', click);
  track.addEventListener('focusin', focus);
  window.addEventListener('scroll', paint, { passive: true });
  window.addEventListener('resize', layout);
  wide.addEventListener('change', layout);
  reduceMotion.addEventListener('change', layout);
  let alive = true;
  void document.fonts?.ready.then(() => {
    if (alive) layout();
  });
  layout();

  return {
    layout,
    destroy: () => {
      alive = false;
      root.removeEventListener('click', click);
      track.removeEventListener('focusin', focus);
      window.removeEventListener('scroll', paint);
      window.removeEventListener('resize', layout);
      wide.removeEventListener('change', layout);
      reduceMotion.removeEventListener('change', layout);
    },
  };
}
