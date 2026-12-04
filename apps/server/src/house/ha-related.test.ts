/** A move preview asks Home Assistant what uses its devices: over one socket, within one time limit, once. */
import { describe, expect, it } from 'vitest';
import type { HaResult } from '../things/kinds/ha-socket';
import { type HaRelatedItem, readHaRelatedMany } from './ha-inventory';

const items = (n: number): HaRelatedItem[] =>
  Array.from({ length: n }, (_, i) => ({ itemType: 'entity', itemId: `light.example_${i}` }));

/** A Home Assistant that answers each `search/related` after `stepMs` on a clock the test moves. */
function fakeHa(opts: { stepMs?: number; answer?: (itemId: string) => HaResult } = {}) {
  let clock = 0;
  let inFlight = 0;
  const seen = { sockets: 0, calls: 0, mostAtOnce: 0 };
  const call = async (_type: string, data?: Record<string, unknown>): Promise<HaResult> => {
    seen.calls += 1;
    inFlight += 1;
    seen.mostAtOnce = Math.max(seen.mostAtOnce, inFlight);
    await new Promise((resolve) => setImmediate(resolve));
    clock += opts.stepMs ?? 1;
    inFlight -= 1;
    const id = String(data?.item_id);
    return opts.answer?.(id) ?? { success: true, result: { automation: [`automation.uses_${id}`] } };
  };
  return {
    seen,
    now: () => clock,
    withSocket: async <T>(_timeoutMs: number, fn: (ha: { call: typeof call }) => Promise<T>) => {
      seen.sockets += 1;
      return fn({ call });
    },
  };
}

const read = (
  rowId: string,
  ha: ReturnType<typeof fakeHa>,
  list: HaRelatedItem[],
  opts: { limitMs?: number; reuse?: boolean } = {},
) =>
  readHaRelatedMany(null as never, { id: rowId } as never, {
    adminToken: null,
    items: list,
    now: ha.now,
    withSocket: ha.withSocket,
    ...opts,
  });

describe('readHaRelatedMany', () => {
  it('asks about every item over one socket, a few at a time, and not again for the prepare', async () => {
    const ha = fakeHa();
    const first = await read('con_example_one', ha, items(40));
    expect(first.complete).toBe(true);
    expect(first.related.get('entity:light.example_7')?.automation).toEqual([
      'automation.uses_light.example_7',
    ]);
    expect(ha.seen).toMatchObject({ sockets: 1, calls: 40 });
    expect(ha.seen.mostAtOnce).toBeLessThanOrEqual(8);

    // The prepare right after the preview: nothing is asked again.
    const again = await read('con_example_one', ha, items(40), { reuse: true });
    expect(again.complete).toBe(true);
    expect(again.related.size).toBe(40);
    expect(ha.seen).toMatchObject({ sockets: 1, calls: 40 });

    // A preview the owner opens again asks again, so an automation added meanwhile shows.
    await read('con_example_one', ha, items(40));
    expect(ha.seen).toMatchObject({ sockets: 2, calls: 80 });
  });

  it('stops at the time limit, says the list is incomplete, and waits before asking that connection again', async () => {
    const ha = fakeHa({ stepMs: 1000 });
    const slow = await read('con_example_slow', ha, items(200), { limitMs: 5000 });
    expect(slow.complete).toBe(false);
    expect(slow.related.size).toBeLessThan(200);
    const calls = ha.seen.calls;

    const next = await read('con_example_slow', ha, items(200), { limitMs: 5000 });
    expect(next.complete).toBe(false);
    expect(ha.seen.calls).toBe(calls);
    expect(ha.seen.sockets).toBe(1);
  });

  it('says when Home Assistant refuses the question', async () => {
    const ha = fakeHa({ answer: () => ({ success: false, code: 'unauthorized', message: 'Unauthorized' }) });
    const denied = await read('con_example_denied', ha, items(3));
    expect(denied).toMatchObject({ accessDenied: true, complete: true });
    expect(denied.related.size).toBe(0);
  });
});
