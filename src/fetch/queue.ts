import { setTimeout as delay } from 'node:timers/promises';

export interface Clock {
  /** Monotonic milliseconds. */
  now(): number;
  sleep(ms: number): Promise<void>;
}

export const realClock: Clock = {
  now: () => performance.now(),
  sleep: (ms) => delay(ms).then(() => undefined),
};

/**
 * The one queue every request goes through. Tasks run one at a time, and a task
 * never starts sooner than `minGapMs` after the previous one started.
 */
export class RequestQueue {
  private tail: Promise<unknown> = Promise.resolve();
  private lastStart: number | null = null;
  private readonly minGapMs: number;
  private readonly clock: Clock;
  /** Start time of every request, on the queue's clock. */
  readonly starts: number[] = [];

  constructor(minGapMs: number, clock: Clock = realClock) {
    this.minGapMs = minGapMs;
    this.clock = clock;
  }

  run<T>(task: () => Promise<T>): Promise<T> {
    const result = this.tail.then(async () => {
      if (this.lastStart !== null) {
        const earliest = this.lastStart + this.minGapMs;
        // Timers can fire a little early, so check again after each sleep.
        for (let now = this.clock.now(); now < earliest; now = this.clock.now()) {
          await this.clock.sleep(earliest - now);
        }
      }
      this.lastStart = this.clock.now();
      this.starts.push(this.lastStart);
      return task();
    });
    this.tail = result.catch(() => undefined);
    return result;
  }
}
