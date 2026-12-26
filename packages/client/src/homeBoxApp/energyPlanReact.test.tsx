// @vitest-environment jsdom
import { QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import { HOME_INSIGHTS_MINOR, type HomeEnergyPlan } from '@whombat/home-api/v2';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import type { HomeAppApi } from './api';
import type { HomeConnectionState } from './connection';
import { useHomeEnergyPlan } from './energyPlanReact';
import { makeHomeBoxQueryClient } from './reactBase';

const session = {
  phase: 'open',
  api: { major: 2, minor: HOME_INSIGHTS_MINOR },
  route: 'own_link',
  reach: null,
  you: { role: 'member', person: 'resident', name: 'Noor' },
} as const;
const start = Date.parse('2026-03-26T14:00:00Z');
const at = (by: number) => new Date(start + by).toISOString();
const response: HomeEnergyPlan = {
  asOf: at(0),
  until: at(60_000),
  state: 'limited',
  baselineEur: 1.32,
  plannedEur: 2.25,
  reasons: ['Solar'],
  periods: Array.from({ length: 4 }, (_, i) => ({
    kind: 'ev',
    action: 'charge',
    reason: 'Tariff',
    powerW: (i + 1) * 1000,
    start: at(i * 15_000),
    end: at((i + 1) * 15_000),
  })),
};

const owner = { ...session, you: { ...session.you, role: 'owner' } } as const;
const ready: HomeEnergyPlan = { ...response, state: 'ready', dispatch: { enabled: false, revision: 'a' } };

function draw(state: HomeConnectionState = session, initial = response) {
  const qc = makeHomeBoxQueryClient();
  const read = vi.fn(async (_input: unknown) => initial);
  const write = vi.fn(async (_input: unknown) => ({ enabled: true, revision: 'b' }));
  let generation = 0;
  const app: HomeAppApi = {
    reviewSession: () => {
      const current = generation;
      return () => current === generation;
    },
    call: (async (call: string, input: unknown) => {
      if (call === 'place') return { timeZone: 'Europe/Amsterdam' };
      if (call === 'energy.plan') return read(input);
      if (call === 'energy.plan.use') return write(input);
      throw new Error(call);
    }) as HomeAppApi['call'],
  };
  const page = renderHook(
    ({ state, locale, visible }) =>
      useHomeEnergyPlan(
        { app, box: 'box', state, role: state.phase === 'open' ? state.you.role : null },
        locale,
        visible,
      ),
    {
      initialProps: { state, locale: 'en', visible: true },
      wrapper: ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={qc}>{children}</QueryClientProvider>
      ),
    },
  );
  return {
    ...page,
    read,
    write,
    replace: () => {
      generation++;
    },
  };
}

const advance = async (ms = 5) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

describe('the Energy screen’s private plan', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(start);
  });
  afterEach(() => vi.useRealTimers());

  it('only reads in a visible, supported personal session and drops the plan when the session closes', async () => {
    const page = draw({ ...session, api: { major: 2, minor: HOME_INSIGHTS_MINOR - 1 } });
    await advance();
    expect(page.result.current).toBeNull();
    page.rerender({ state: session, locale: 'en', visible: false });
    await advance();
    expect(page.read).not.toHaveBeenCalled();
    page.rerender({ state: session, locale: 'nl-NL', visible: true });
    await advance();
    expect(page.read).toHaveBeenCalledWith({ language: 'nl' });
    expect(page.result.current?.view?.horizon).toContain('Europe/Amsterdam');
    expect(page.result.current?.rows).toHaveLength(3);
    act(() => page.result.current?.toggleRows());
    expect(page.result.current?.rows).toHaveLength(4);
    page.rerender({ state: session, locale: 'en-GB', visible: true });
    expect(page.result.current?.view).toBeNull();
    await advance();
    expect(page.read).toHaveBeenLastCalledWith({ language: 'en' });
    page.rerender({ state: { phase: 'connecting' }, locale: 'en', visible: true });
    expect(page.result.current).toBeNull();
    await advance(360_000);
    expect(page.read).toHaveBeenCalledTimes(2);
    page.unmount();
  });

  it('checks a short plan when it ends and never marks an unchanged answer fresh', async () => {
    const page = draw();
    await advance();
    expect(page.result.current?.warning).toBeNull();
    await advance(60_000);
    expect(page.read).toHaveBeenCalledTimes(2);
    expect(page.result.current?.warning).toBe(page.result.current?.words.ended);
    await advance(60_000);
    expect(page.read).toHaveBeenCalledTimes(2);
    page.unmount();
  });

  it('marks a failed refresh, then removes all details on a refusal', async () => {
    const page = draw();
    await advance();
    page.read.mockRejectedValueOnce(new Error('offline'));
    act(() => page.result.current?.refresh());
    await advance();
    expect(page.result.current?.warning).toBe(page.result.current?.words.last);
    expect(page.result.current?.view?.costs?.higher).toBe(true);
    page.read.mockRejectedValueOnce(new HomeBoxV2Error({ code: 'not_allowed', need: 'owner' }));
    act(() => page.result.current?.refresh());
    await advance();
    expect(page.result.current).toBeNull();
    await advance(360_000);
    expect(page.read).toHaveBeenCalledTimes(3);
    page.unmount();
  });

  it('only offers opt-in to a bound owner with a current, ready plan and a supported setup', async () => {
    const page = draw(owner);
    const mode = () => page.result.current?.dispatch;
    await advance();
    expect(mode()).toBeNull();
    for (const plan of [
      { ...ready, state: 'limited' as const },
      { ...ready, state: 'unavailable' as const },
      { ...ready, asOf: at(-900_000) },
      { ...ready, until: at(-1) },
    ]) {
      page.read.mockResolvedValueOnce(plan);
      act(() => page.result.current?.refresh());
      await advance();
      expect(mode()?.action).toBeNull();
    }
    page.read.mockResolvedValue(ready);
    act(() => page.result.current?.refresh());
    await advance();
    expect(mode()?.action).toBe(page.result.current?.words.reviewOn);
    for (const role of ['admin', 'member'] as const) {
      page.rerender({ state: { ...owner, you: { ...owner.you, role } }, locale: 'en', visible: true });
      expect(mode()?.title).toBe(page.result.current?.words.advice);
      expect(mode()?.action).toBeNull();
      act(() => mode()?.review());
      expect(mode()?.question).toBeNull();
    }
    expect(page.write).not.toHaveBeenCalled();
    page.unmount();
  });

  it('invalidates an old confirmation on replacement, changed role, revised setup, or expiry', async () => {
    const page = draw(owner, ready);
    await advance();
    const open = () => {
      act(() => page.result.current?.dispatch?.review());
      expect(page.result.current?.dispatch?.question).toBe(page.result.current?.words.askOn);
      return page.result.current?.dispatch?.confirm;
    };
    const previous = open();
    page.replace();
    await act(async () => previous?.());
    expect(page.result.current?.dispatch?.question).toBeNull();
    const oldOwner = open();
    page.rerender({ state: session, locale: 'en', visible: true });
    page.rerender({ state: owner, locale: 'en', visible: true });
    await act(async () => oldOwner?.());
    expect(page.result.current?.dispatch?.question).toBeNull();
    const revised = open();
    page.read.mockResolvedValue({ ...ready, dispatch: { enabled: false, revision: 'new' } });
    act(() => page.result.current?.refresh());
    await advance();
    await act(async () => revised?.());
    expect(page.result.current?.dispatch?.question).toBeNull();
    const expired = open();
    vi.setSystemTime(start + 60_001);
    await act(async () => expired?.());
    expect(page.write).not.toHaveBeenCalled();
    page.unmount();
  });

  it('consumes a review only once, refreshes after saving, and never retries a lost change', async () => {
    const page = draw(owner, ready);
    await advance();
    act(() => page.result.current?.dispatch?.review());
    const confirm = page.result.current?.dispatch?.confirm;
    page.read.mockResolvedValue({
      ...ready,
      dispatch: { enabled: true, revision: 'b' },
      state: 'unavailable',
    });
    await act(async () => {
      await Promise.all([confirm?.(), confirm?.()]);
    });
    await advance();
    expect(page.write).toHaveBeenCalledTimes(1);
    expect(page.write).toHaveBeenCalledWith({ enabled: true, revision: 'a' });
    expect(page.read).toHaveBeenCalledTimes(2);
    expect(page.result.current?.dispatch?.action).toBe(page.result.current?.words.reviewOff);
    act(() => page.result.current?.dispatch?.review());
    page.write.mockRejectedValueOnce(new Error('lost'));
    await act(async () => page.result.current?.dispatch?.confirm());
    await advance(360_000);
    expect(page.result.current?.dispatch?.note).toBe(page.result.current?.words.unconfirmed);
    expect(page.write).toHaveBeenCalledTimes(2);
    expect(page.write).toHaveBeenLastCalledWith({ enabled: false, revision: 'b' });
    page.unmount();
  });
});
