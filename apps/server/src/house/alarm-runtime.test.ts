/** Unit tests for the house alarm runtime's own bookkeeping, with stand-in services (no database). */
import { describe, expect, it } from 'vitest';
import type { Services } from '../services';
import { HouseAlarmManager } from './alarm-runtime';

const BURROW = 'bur_alarm_unit';
const LOAD_FAILED = 'house alarm could not load, trying again';

/** Services whose database read of the alarm always fails, counting the tries, warnings and waits. */
function failingLoad() {
  let now = Date.parse('2026-12-04T01:00:00.000Z');
  const seen = { loads: 0, warnings: 0 };
  const scheduled: Array<{ ms: number; fn: () => void }> = [];
  const services = {
    db: {
      select: () => ({
        from: () => ({
          where: async () => {
            seen.loads += 1;
            throw new Error('row does not parse');
          },
        }),
      }),
    },
    log: {
      warn: (_fields: unknown, msg?: string) => {
        if (msg === LOAD_FAILED) seen.warnings += 1;
      },
      info: () => undefined,
      error: () => undefined,
    },
    clock: () => new Date(now),
  } as unknown as Services;
  const manager = new HouseAlarmManager(services, {
    engineFor: () => null,
    onStateUpdated: () => undefined,
    timers: {
      setTimeout: (fn, ms) => {
        scheduled.push({ ms, fn });
        return { cancel: () => undefined };
      },
    },
  });
  return {
    manager,
    seen,
    scheduled,
    pass: (ms: number) => {
      now += ms;
    },
  };
}

describe('house alarm runtime: an alarm that fails to load', () => {
  it('does not load the house again for every reading while it waits to try again', async () => {
    const h = failingLoad();
    expect(await h.manager.startBurrow(BURROW)).toBeNull();
    expect(h.seen).toEqual({ loads: 1, warnings: 1 });

    // Fifty unrelated Home Assistant updates (and native readings) during the wait start nothing.
    for (let i = 0; i < 50; i++) {
      await h.manager.onSourceStateChanged(BURROW, 'hsrc_unit', ['sensor.power']);
      await h.manager.pushSensorState(BURROW, 'hdv_unit', 'hcp_unit', {
        available: true,
        stale: false,
        lastChanged: null,
        on: true,
      });
    }
    expect(h.seen).toEqual({ loads: 1, warnings: 1 });
    expect(h.scheduled.map((t) => t.ms)).toEqual([5_000]);

    // Once the wait is over (the timer runs late), the next reading tries once; the ones after it wait again.
    h.pass(5_000);
    for (let i = 0; i < 50; i++) await h.manager.onSourceStateChanged(BURROW, 'hsrc_unit', ['sensor.power']);
    expect(h.seen).toEqual({ loads: 2, warnings: 2 });
    expect(h.scheduled.map((t) => t.ms)).toEqual([5_000, 10_000]);

    // The timer keeps trying by itself.
    h.scheduled.at(-1)?.fn();
    await new Promise((resolve) => setImmediate(resolve));
    expect(h.seen).toEqual({ loads: 3, warnings: 3 });
    expect(h.scheduled.map((t) => t.ms)).toEqual([5_000, 10_000, 20_000]);
    h.manager.close();
  });
});
