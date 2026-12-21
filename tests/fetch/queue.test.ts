import { describe, expect, it } from 'vitest';
import { RequestQueue } from '../../src/fetch/queue.ts';
import { FakeClock, smallestGap } from '../helpers/fixture-server.ts';

describe('RequestQueue', () => {
  it('leaves at least the minimum gap between request starts', async () => {
    const clock = new FakeClock();
    const queue = new RequestQueue(1100, clock);
    await Promise.all([1, 2, 3, 4, 5].map((n) => queue.run(() => Promise.resolve(n))));
    expect(queue.starts).toEqual([0, 1100, 2200, 3300, 4400]);
  });

  it('does not wait longer than needed when a task was slow', async () => {
    const clock = new FakeClock();
    const queue = new RequestQueue(1000, clock);
    await queue.run(() => clock.sleep(5000));
    await queue.run(() => Promise.resolve());
    expect(queue.starts).toEqual([0, 5000]);
  });

  it('never runs two tasks at the same time', async () => {
    const clock = new FakeClock();
    const queue = new RequestQueue(1000, clock);
    let running = 0;
    let maxRunning = 0;
    const task = async () => {
      running++;
      maxRunning = Math.max(maxRunning, running);
      await new Promise((resolve) => setImmediate(resolve));
      running--;
    };
    await Promise.all([queue.run(task), queue.run(task), queue.run(task)]);
    expect(maxRunning).toBe(1);
  });

  it('keeps going, and keeps the gap, after a task fails', async () => {
    const clock = new FakeClock();
    const queue = new RequestQueue(1000, clock);
    await expect(queue.run(() => Promise.reject(new Error('boom')))).rejects.toThrow('boom');
    await expect(queue.run(() => Promise.resolve('ok'))).resolves.toBe('ok');
    expect(smallestGap(queue.starts)).toBeGreaterThanOrEqual(1000);
  });

  it('waits again when a timer fires early', async () => {
    let time = 0;
    const queue = new RequestQueue(1000, {
      now: () => time,
      // Each sleep ends 5 ms too early.
      sleep: (ms) => {
        time += Math.max(1, ms - 5);
        return Promise.resolve();
      },
    });
    await queue.run(() => Promise.resolve());
    await queue.run(() => Promise.resolve());
    expect(smallestGap(queue.starts)).toBeGreaterThanOrEqual(1000);
  });
});
