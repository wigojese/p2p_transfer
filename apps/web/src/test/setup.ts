// jsdom has neither of these. Tests choose which media queries match.
// Some test files run without a page at all.
export const media = new Set<string>(['(any-pointer: fine)']);

if (typeof window !== 'undefined') {
  window.matchMedia = (query: string) =>
    ({
      media: query,
      get matches() {
        return media.has(query);
      },
      addEventListener: () => {},
      removeEventListener: () => {},
    }) as unknown as MediaQueryList;

  window.ResizeObserver = class {
    constructor(private readonly callback: ResizeObserverCallback) {}
    observe() {
      this.callback([], this);
    }
    unobserve() {}
    disconnect() {}
  };

  window.scrollTo = () => {};
}
