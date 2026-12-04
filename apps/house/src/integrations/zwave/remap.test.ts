import { describe, expect, it } from 'vitest';
import { fakeContext } from '../testing.js';
import { NodeRemapQueue, REMAP_COALESCE_MS, sameCapabilityState } from './remap.js';

describe('zwave node re-mapping', () => {
  it('maps a node once per window however many values arrive, and at once on flush', () => {
    const ctx = fakeContext();
    const runs: number[] = [];
    const queue = new NodeRemapQueue(ctx, REMAP_COALESCE_MS, (id) => runs.push(id));

    // A re-interview reports 40 values for node 5 and a few for node 6.
    for (let i = 0; i < 40; i++) queue.schedule(5);
    queue.schedule(6);
    queue.schedule(6);
    expect(runs).toEqual([]);
    ctx.advance(REMAP_COALESCE_MS);
    expect(runs).toEqual([5, 6]);

    // More values later make one more run.
    queue.schedule(5);
    ctx.advance(REMAP_COALESCE_MS - 1);
    expect(runs).toEqual([5, 6]);
    ctx.advance(1);
    expect(runs).toEqual([5, 6, 5]);

    // An interview that finishes maps right away and drops the waiting run.
    queue.schedule(5);
    queue.flush(5);
    expect(runs).toEqual([5, 6, 5, 5]);
    ctx.advance(REMAP_COALESCE_MS);
    expect(runs).toEqual([5, 6, 5, 5]);

    queue.schedule(6);
    queue.cancelAll();
    ctx.advance(REMAP_COALESCE_MS);
    expect(runs).toEqual([5, 6, 5, 5]);
  });

  it('compares capability states by content, not key order', () => {
    expect(
      sameCapabilityState(
        { available: true, stale: false, lastChanged: '2026-01-15T12:00:00.000Z', on: true },
        { on: true, lastChanged: '2026-01-15T12:00:00.000Z', stale: false, available: true },
      ),
    ).toBe(true);
    expect(
      sameCapabilityState(
        { available: true, stale: false, lastChanged: null, on: true },
        { available: true, stale: false, lastChanged: null, on: false },
      ),
    ).toBe(false);
    expect(
      sameCapabilityState(
        { available: true, stale: false, lastChanged: null, rgb: [255, 0, 0] },
        { available: true, stale: false, lastChanged: null, rgb: [255, 0, 1] },
      ),
    ).toBe(false);
  });
});
