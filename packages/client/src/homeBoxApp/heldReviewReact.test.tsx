// @vitest-environment jsdom
/**
 * A control Home's engine held (Home API 2.45), from the tap to Home's choice: the control is sent once and never
 * again, the value says nothing was sent, Home's review is asked once, and only Confirm sends `targets.choose`, once.
 * Cancel and a lost answer send nothing more; a protected value gets no review at all; two reviews drawn at once (stacked
 * screens) ask Home once, in the one in front.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { HeldError, TargetRequest } from '@whombat/home-api/v2';
import { TARGET_FIXTURES } from '@whombat/home-api/v2/examples';
import { createElement, type ReactNode } from 'react';
import { describe, expect, it } from 'vitest';
import { type HomeBoxApi, HomeBoxError } from '../homeBox/api';
import type { HomeControlTarget } from '../homeBox/control';
import { useHomeControl, useHomeControlRefusals } from '../homeBox/react';
import type { HomeAppApi } from './api';
import { useHeldReview } from './heldReviewReact';
import { makeHomeBoxQueryClient } from './reactBase';

const HELD = TARGET_FIXTURES.held as HeldError;
const BLIND: HomeControlTarget = {
  device: 'living-blind' as HomeControlTarget['device'],
  control: 'position',
  value: HELD.value as HomeControlTarget['value'],
  range: { kind: 'number', min: 0, max: 100, step: 1, unit: '%' },
};
const O = { locale: 'en', timeZone: 'Europe/Amsterdam' };
const EXPIRES = new Date(Date.parse(HELD.at) + 10 * 60_000).toISOString();

function stand({
  held = HELD,
  choose,
  second,
}: {
  held?: HeldError;
  choose?: () => Promise<unknown>;
  /** A second review on the same Home box (a stacked screen), in front or behind. */
  second?: 'front' | 'behind';
} = {}) {
  const sent: { call: string; input: Record<string, unknown> }[] = [];
  const box: HomeBoxApi = {
    call: (async (call: string, input: Record<string, unknown>) => {
      sent.push({ call, input });
      throw new HomeBoxError(held as never);
    }) as HomeBoxApi['call'],
  };
  const app: HomeAppApi = {
    call: (async (call: string, input: Record<string, unknown>) => {
      sent.push({ call, input });
      if (call === 'targets.review')
        return {
          status: 'review',
          review: 'rv-blind-1',
          request: input as TargetRequest,
          expires: EXPIRES,
          current: { kind: 'timer', at: '2026-12-12T15:02:00+01:00' },
          proposed: { kind: 'timer', at: '2026-12-12T15:32:00+01:00' },
          confirm: true,
        };
      if (call === 'targets.choose') {
        if (choose) return choose();
        return {
          status: 'accepted',
          request: input.request,
          target: held.target,
          revision: held.revision + 1,
          decision: null,
          hold: null,
        };
      }
      throw new Error(`unexpected ${call}`);
    }) as HomeAppApi['call'],
  };
  const qc = makeHomeBoxQueryClient();
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client: qc }, children);
  const hook = renderHook(
    () => {
      const control = useHomeControl(box, 'Sam');
      const refusals = useHomeControlRefusals();
      const held = useHeldReview(app, O, second !== 'front');
      // Without a second screen it stays behind and never takes anything.
      const other = useHeldReview(app, O, second === 'front');
      return { control, refusals, held, other: second ? other : null };
    },
    { wrapper },
  );
  const calls = (name: string) => sent.filter((s) => s.call === name);
  return { hook, calls };
}

describe('a held control', () => {
  it('sends nothing more until Confirm, then sends Home’s choice once', async () => {
    const { hook, calls } = stand();
    act(() => hook.result.current.control.tap(BLIND, 80));
    await waitFor(() => expect(hook.result.current.held.view).not.toBeNull());
    expect(calls('control')).toHaveLength(1);
    expect(hook.result.current.refusals.get(BLIND.value)).toBe('held');
    expect(calls('targets.review')).toHaveLength(1);
    expect(calls('targets.review')[0]?.input).toMatchObject({
      target: HELD.target,
      revision: HELD.revision,
      choice: { kind: 'set', intent: { action: 'position', value: 80 } },
    });
    expect(hook.result.current.held.view?.title).toBe('Change · Garden blind');

    const asked = calls('targets.review')[0]?.input.request;
    let outcomes: string[] = [];
    await act(async () => {
      outcomes = await Promise.all([hook.result.current.held.confirm(), hook.result.current.held.confirm()]);
    });
    expect(outcomes).toEqual(['accepted', 'accepted']);
    expect(calls('targets.choose')).toEqual([
      { call: 'targets.choose', input: { review: 'rv-blind-1', request: asked, confirmed: true } },
    ]);
    expect(hook.result.current.held.view).toBeNull();
    expect(hook.result.current.refusals.has(BLIND.value)).toBe(false);
    expect(calls('control')).toHaveLength(1);
  });

  it('leaves the other choice as it is on Cancel', async () => {
    const { hook, calls } = stand();
    act(() => hook.result.current.control.tap(BLIND, 80));
    await waitFor(() => expect(hook.result.current.held.view).not.toBeNull());
    act(() => hook.result.current.held.cancel());
    expect(hook.result.current.held.view).toBeNull();
    expect(hook.result.current.refusals.get(BLIND.value)).toBe('held');
    expect(calls('targets.choose')).toHaveLength(0);
    expect(calls('control')).toHaveLength(1);
  });

  it('never sends the choice again after a lost answer', async () => {
    const { hook, calls } = stand({ choose: () => Promise.reject(new Error('session dropped')) });
    act(() => hook.result.current.control.tap(BLIND, 80));
    await waitFor(() => expect(hook.result.current.held.view).not.toBeNull());
    let outcome = '';
    await act(async () => {
      outcome = await hook.result.current.held.confirm();
    });
    expect(outcome).toBe('lost');
    expect(calls('targets.choose')).toHaveLength(1);
    expect(hook.result.current.held.view).toBeNull();
    expect(hook.result.current.refusals.get(BLIND.value)).toBe('no_answer');
  });

  it('asks no review for a protected value: nothing was sent and nothing can be confirmed', async () => {
    const { hook, calls } = stand({ held: { ...HELD, problem: 'protection' } });
    act(() => hook.result.current.control.tap(BLIND, 80));
    await waitFor(() => expect(hook.result.current.refusals.get(BLIND.value)).toBe('protected'));
    expect(calls('targets.review')).toHaveLength(0);
    expect(hook.result.current.held.view).toBeNull();
    expect(calls('control')).toHaveLength(1);
  });

  it('asks Home once however many reviews are drawn, and shows it in the one in front', async () => {
    const behind = stand({ second: 'behind' });
    act(() => behind.hook.result.current.control.tap(BLIND, 80));
    await waitFor(() => expect(behind.hook.result.current.held.view).not.toBeNull());
    expect(behind.hook.result.current.other?.view).toBeNull();
    expect(behind.calls('targets.review')).toHaveLength(1);

    const front = stand({ second: 'front' });
    act(() => front.hook.result.current.control.tap(BLIND, 80));
    await waitFor(() => expect(front.hook.result.current.other?.view).not.toBeNull());
    expect(front.hook.result.current.held.view).toBeNull();
    expect(front.calls('targets.review')).toHaveLength(1);
  });
});
