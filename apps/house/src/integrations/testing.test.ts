import { describe, expect, it } from 'vitest';
import { INTEGRATIONS } from './index.js';
import { fakeContext } from './testing.js';

describe('integration test helpers', () => {
  it('answers fetch from recorded replies and fails for anything else', async () => {
    const ctx = fakeContext([{ match: 'GET http://192.0.2.10/api', body: { ok: true }, once: true }]);
    const res = await ctx.fetch('http://192.0.2.10/api');
    expect(await res.json()).toEqual({ ok: true });
    await expect(ctx.fetch('http://192.0.2.10/api')).rejects.toThrow('no recorded reply');
    expect(ctx.calls).toHaveLength(2);
  });

  it('runs timers as the clock moves', () => {
    const ctx = fakeContext();
    let ticks = 0;
    ctx.setInterval(() => ticks++, 1000);
    ctx.advance(3500);
    expect(ticks).toBe(3);
  });

  it('gives every integration a unique id', () => {
    const ids = INTEGRATIONS.map((i) => i.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});
