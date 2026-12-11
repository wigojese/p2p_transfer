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

// jsdom has dialog elements but cannot open them.
if (typeof HTMLDialogElement !== 'undefined' && !HTMLDialogElement.prototype.showModal) {
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute('open', '');
  };
  HTMLDialogElement.prototype.close = function () {
    this.removeAttribute('open');
  };
}
