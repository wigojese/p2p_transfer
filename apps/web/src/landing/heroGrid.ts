// The interactive 40px grid behind the hero (Part 8 of the instruction).
// Cells are styled directly: pointer movement never causes a React render.
const CELL = 40;

export function setupHeroGrid(hero: HTMLElement): () => void {
  const grid = document.createElement('div');
  grid.className = 'hero-grid';
  grid.setAttribute('aria-hidden', 'true');
  hero.prepend(grid);

  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  let columns = 0;
  let active: HTMLElement | null = null;
  let fading: HTMLElement[] = [];
  let tapTimer: number | undefined;

  // 'none' also cancels a fade that is already running; an empty value does not.
  const clear = (cell: HTMLElement) => {
    cell.style.transition = 'none';
    cell.style.backgroundColor = '';
  };
  const reset = () => {
    for (const cell of [active, ...fading]) if (cell) clear(cell);
    active = null;
    fading = [];
  };
  const fade = () => {
    if (!active) return;
    active.style.transition = 'background-color 900ms ease-out';
    active.style.backgroundColor = '';
    fading.push(active);
    active = null;
  };
  const light = (event: PointerEvent) => {
    const box = hero.getBoundingClientRect();
    const column = Math.floor((event.clientX - box.left) / CELL);
    const row = Math.floor((event.clientY - box.top) / CELL);
    if (column < 0 || column >= columns || row < 0) return;
    const cell = grid.children[row * columns + column] as HTMLElement | undefined;
    if (!cell || cell === active) return;
    // Only the active cell and the one just left may be lit.
    fading.forEach(clear);
    fading = [];
    fade();
    active = cell;
    cell.style.transition = 'none';
    cell.style.backgroundColor = 'var(--grid-hit)';
  };

  const move = (event: PointerEvent) => {
    if (event.pointerType !== 'touch' && !reduceMotion.matches) light(event);
  };
  // Touch gets one brief cell on tap. Nothing here stops the page from scrolling.
  const down = (event: PointerEvent) => {
    if (event.pointerType !== 'touch' || reduceMotion.matches) return;
    light(event);
    window.clearTimeout(tapTimer);
    tapTimer = window.setTimeout(fade, 200);
  };

  const resize = new ResizeObserver(() => {
    reset();
    columns = Math.ceil(hero.clientWidth / CELL);
    const needed = columns * Math.ceil(hero.clientHeight / CELL);
    grid.style.gridTemplateColumns = `repeat(${columns}, ${CELL}px)`;
    while (grid.childElementCount > needed) grid.lastElementChild?.remove();
    while (grid.childElementCount < needed) grid.append(document.createElement('i'));
  });
  resize.observe(hero);

  hero.addEventListener('pointermove', move);
  hero.addEventListener('pointerdown', down);
  hero.addEventListener('pointerleave', fade);
  reduceMotion.addEventListener('change', reset);

  return () => {
    window.clearTimeout(tapTimer);
    resize.disconnect();
    hero.removeEventListener('pointermove', move);
    hero.removeEventListener('pointerdown', down);
    hero.removeEventListener('pointerleave', fade);
    reduceMotion.removeEventListener('change', reset);
    grid.remove();
  };
}
