import { describe, expect, it } from 'vitest';
import { OnePass } from './watch';

/** Lets a pass that was asked for begin and end. */
const settle = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

describe('the watcher’s passes', () => {
  it('answers a tick during a pass with that pass, and adds none after it', async () => {
    const ends: (() => void)[] = [];
    let started = 0;
    const one = new OnePass(
      () =>
        new Promise<void>((resolve) => {
          started++;
          ends.push(resolve);
        }),
    );
    const first = one.run();
    expect(one.run()).toBe(first);
    expect(one.running).toBe(true);
    await settle();
    ends.shift()?.();
    await settle();
    expect(started).toBe(1);
    expect(one.running).toBe(false);
  });
});
