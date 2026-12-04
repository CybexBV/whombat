import { getEventListeners } from 'node:events';
import { describe, expect, it } from 'vitest';
import { ActionTooLateError, actionSignal, msLeft, sleepWithin, tooLate, untilDeadline } from './deadline.js';
import { fakeContext } from './testing.js';

describe('action deadlines', () => {
  it('says when an action may no longer be sent', () => {
    const ctx = fakeContext();
    const live = { notAfter: ctx.now() + 1_000, signal: new AbortController().signal };
    expect(tooLate(live, ctx.now())).toBe(false);
    expect(msLeft(live, ctx.now())).toBe(1_000);
    expect(tooLate(live, ctx.now() + 1_000)).toBe(true);
    const given = new AbortController();
    given.abort();
    expect(tooLate({ notAfter: ctx.now() + 1_000, signal: given.signal }, ctx.now())).toBe(true);
    expect(msLeft({ notAfter: ctx.now() + 1_000, signal: given.signal }, ctx.now())).toBe(0);
  });

  it('stops waiting at the deadline or the signal and leaves no listener behind', async () => {
    const ctx = fakeContext();
    const controller = new AbortController();
    const req = { notAfter: ctx.now() + 1_000, signal: controller.signal };

    const never = untilDeadline(ctx, req, new Promise<void>(() => {}));
    ctx.advance(1_000);
    await expect(never).rejects.toBeInstanceOf(ActionTooLateError);

    const later = untilDeadline(ctx, { ...req, notAfter: ctx.now() + 1_000 }, new Promise<void>(() => {}));
    controller.abort();
    await expect(later).rejects.toBeInstanceOf(ActionTooLateError);

    const fresh = new AbortController();
    const quick = untilDeadline(
      ctx,
      { notAfter: ctx.now() + 1_000, signal: fresh.signal },
      Promise.resolve(7),
    );
    await expect(quick).resolves.toBe(7);
    expect(getEventListeners(fresh.signal, 'abort')).toHaveLength(0);
    expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0);
  });

  it('waits a retry only when it ends before the deadline', async () => {
    const ctx = fakeContext();
    const req = { notAfter: ctx.now() + 1_000, signal: new AbortController().signal };
    await expect(sleepWithin(ctx, req, 1_000)).rejects.toBeInstanceOf(ActionTooLateError);
    const short = sleepWithin(ctx, req, 500);
    ctx.advance(500);
    await expect(short).resolves.toBeUndefined();
  });

  it('ends a request’s signal with the action or the instance', () => {
    const action = new AbortController();
    const instance = new AbortController();
    const signal = actionSignal({ notAfter: 0, signal: action.signal }, instance.signal, null);
    expect(signal.aborted).toBe(false);
    instance.abort();
    expect(signal.aborted).toBe(true);
    expect(actionSignal({ notAfter: 0, signal: action.signal })).toBe(action.signal);
  });
});
