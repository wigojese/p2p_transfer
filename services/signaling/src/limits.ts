// Per-address limits, held in memory only and forgotten after a minute.

export type RateOptions = { perMinute: number; open: number; failedJoins: number };

export const RATES: RateOptions = { perMinute: 60, open: 30, failedJoins: 10 };

export function createRates(options: RateOptions = RATES, now: () => number = Date.now) {
  const seen = new Map<string, { since: number; count: number; failed: number; open: number }>();

  const entry = (address: string) => {
    let found = seen.get(address);
    if (!found) seen.set(address, (found = { since: now(), count: 0, failed: 0, open: 0 }));
    if (now() - found.since >= 60_000) Object.assign(found, { since: now(), count: 0, failed: 0 });
    return found;
  };

  return {
    /** Counts a new connection. False when this address has to wait. */
    admit(address: string) {
      const found = entry(address);
      if (
        found.count >= options.perMinute ||
        found.open >= options.open ||
        found.failed >= options.failedJoins
      ) {
        return false;
      }
      found.count++;
      found.open++;
      return true;
    },
    release(address: string) {
      const found = seen.get(address);
      if (found) found.open--;
    },
    /** Guessing at room names slows the guesser down. */
    joinFailed: (address: string) => void entry(address).failed++,
    sweep() {
      for (const [address, found] of seen) {
        if (!found.open && now() - found.since >= 60_000) seen.delete(address);
      }
    },
    size: () => seen.size,
  };
}
