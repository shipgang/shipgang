import type { Clock } from "./host-types.ts";

// Calls that wait for a newer state. A waiter is registered before the state is read, so a change between
// the read and the wait is not missed.
export class Waiters {
  readonly #clock: Clock;
  readonly #wakes = new Set<() => void>();
  // Each waiter names what it waits on, so a change wakes only those that could see it.
  readonly #byKey = new Map<string, Set<() => void>>();
  #stopped = false;

  constructor(clock: Clock) {
    this.#clock = clock;
  }

  wake(keys: Iterable<string>) {
    for (const key of keys) for (const wake of this.#byKey.get(key) ?? []) wake();
  }

  stop() {
    this.#stopped = true;
    for (const wake of this.#wakes) wake();
  }

  #next(keys: readonly string[], ms: number, signal?: AbortSignal) {
    const done: { wake?: () => void } = {};
    const changed = new Promise<void>(resolve => {
      const cancel = this.#clock.timer(Math.max(0, ms), () => done.wake?.());
      const wake = () => {
        cancel();
        this.#wakes.delete(wake);
        for (const key of keys) {
          const set = this.#byKey.get(key);
          set?.delete(wake);
          if (set?.size === 0) this.#byKey.delete(key);
        }
        signal?.removeEventListener("abort", wake);
        resolve();
      };
      done.wake = wake;
      this.#wakes.add(wake);
      for (const key of keys) this.#byKey.set(key, (this.#byKey.get(key) ?? new Set()).add(wake));
      signal?.addEventListener("abort", wake, { once: true });
    });
    return { changed, cancel: () => done.wake?.() };
  }

  async hold<T>(keys: readonly string[], holdMs: number, signal: AbortSignal | undefined, look: () => Promise<{ done: boolean; value: T }>): Promise<T> {
    const until = this.#clock.now() + holdMs;
    for (;;) {
      const next = this.#next(keys, until - this.#clock.now(), signal);
      // oxlint-disable-next-line no-await-in-loop -- each look depends on the state the last wait ended on
      const seen = await look();
      if (seen.done || this.#stopped || signal?.aborted || this.#clock.now() >= until) {
        next.cancel();
        return seen.value;
      }
      // oxlint-disable-next-line no-await-in-loop -- waiting is the point
      await next.changed;
    }
  }
}
