/** Holds the one live connection of a screen: starting another ends the one before. */
export function createSession<T extends { end(): void }>() {
  let current: T | null = null;
  return {
    get: () => current,
    start(next: T | null) {
      current?.end();
      current = next;
    },
    end() {
      current?.end();
    },
  };
}
