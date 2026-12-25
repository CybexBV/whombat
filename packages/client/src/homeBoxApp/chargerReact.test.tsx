// @vitest-environment jsdom
/**
 * The charger's card and modal against the made-up Home box: a choice shows only once the box took it, a refusal
 * leaves the old one, a goal is tried without being kept, and the box is asked more often only while a car charges.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { HOME_CHARGER_MINOR } from '@whombat/home-api/v2';
import { createElement, type ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HomeBoxApi } from '../homeBox/api';
import type { FakeChargerSetup } from '../homeBox/fakeCharger';
import type { HomeAppApi } from './api';
import {
  chargerReadEvery,
  type HomeChargerPlace,
  useChargerHistory,
  useChargerPlan,
  useHomeCharger,
} from './chargerReact';
import { createFakeHomeApp } from './fake';
import { applyHomeLiveEvent } from './live';
import { homeAppQueryKey, makeHomeBoxQueryClient } from './reactBase';

afterEach(() => vi.useRealTimers());

const NOW = new Date('2026-12-10T18:30:00Z');

function draw(charger: FakeChargerSetup, over: Partial<HomeChargerPlace> = {}) {
  const fake = createFakeHomeApp({ now: () => NOW, charger });
  const calls: { call: string; input: unknown }[] = [];
  let hold: Promise<void> | null = null;
  const app: HomeAppApi = {
    call: (async (call: string, input: unknown) => {
      calls.push({ call, input });
      if (call === 'charger.set' && hold) await hold;
      return fake.session.call(call as 'charger', input as never);
    }) as HomeAppApi['call'],
  };
  const qc = makeHomeBoxQueryClient();
  const place: HomeChargerPlace = {
    app,
    api: app as unknown as HomeBoxApi,
    box: 'linden-lane',
    version: { major: 2, minor: HOME_CHARGER_MINOR },
    connected: true,
    canChoose: true,
    locale: 'en',
    o: { locale: 'en', timeZone: 'Europe/Amsterdam' },
    ...over,
  };
  const hook = renderHook(
    ({ device, open }: { device: string | null; open: boolean }) => {
      const state = useHomeCharger(place, device);
      return {
        state,
        plan: useChargerPlan(place, state, open),
        history: useChargerHistory(place, state, open),
      };
    },
    {
      initialProps: { device: null as string | null, open: false },
      wrapper: ({ children }: { children: ReactNode }) =>
        createElement(QueryClientProvider, { client: qc }, children),
    },
  );
  return {
    ...hook,
    qc,
    fake,
    calls,
    sent: () => calls.filter((c) => c.call === 'charger.set').map((c) => c.input),
    asked: (call: string) => calls.filter((c) => c.call === call).length,
    /** Keeps the answer to a choice back until the returned function runs. */
    holdBack() {
      let go = () => {};
      hold = new Promise((resolve) => {
        go = resolve;
      });
      return () => go();
    },
  };
}

const ready = async (h: ReturnType<typeof draw>) => {
  await waitFor(() => expect(h.result.current.state.view).not.toBeNull());
  return h;
};

describe('a choice', () => {
  it('shows as pressed, and moves only with the Home box’s answer', async () => {
    const h = await ready(draw({ story: 'ready' }));
    const go = h.holdBack();
    act(() => h.result.current.state.choose({ mode: 'now' }));
    await waitFor(() => expect(h.result.current.state.pressed.mode).toBe('now'));
    expect(h.result.current.state.view?.choice.mode).toBe('off');
    // A second press waits for the first.
    act(() => h.result.current.state.choose({ mode: 'sun' }));
    await act(async () => go());
    await waitFor(() => expect(h.result.current.state.view?.choice.mode).toBe('now'));
    expect(h.result.current.state.pressed.mode).toBeNull();
    expect(h.sent()).toEqual([{ device: 'car-charger', mode: 'now' }]);
  });

  it('stays on the old one when it is refused, and says why', async () => {
    const h = await ready(draw({ story: 'ready', refuse: true }));
    act(() => h.result.current.state.choose({ mode: 'now' }));
    await waitFor(() => expect(h.result.current.state.error).toBeTruthy());
    expect(h.result.current.state.view?.choice.mode).toBe('off');
    act(() => h.result.current.state.forget());
    await waitFor(() => expect(h.result.current.state.error).toBeNull());
  });

  it('is not there for someone who may not choose, or without one', async () => {
    const guest = await ready(draw({ story: 'ready' }, { canChoose: false }));
    act(() => guest.result.current.state.choose({ mode: 'now' }));
    expect(guest.result.current.state.may).toBe(false);
    const blocked = await ready(draw({ story: 'ready', blocked: 'manager_off' }));
    act(() => blocked.result.current.state.choose({ mode: 'now' }));
    const away = await ready(draw({ story: 'away' }));
    act(() => away.result.current.state.choose({ mode: 'now' }));
    for (const h of [guest, blocked, away]) expect(h.sent()).toEqual([]);
  });
});

describe('the plan', () => {
  it('tries a goal without keeping it, and sends it with Cheapest in one choice', async () => {
    const h = await ready(draw({ story: 'ready' }));
    expect(h.result.current.plan.goal).toEqual({ kWh: 20, readyBy: '07:00' });
    expect(h.asked('charger.plan')).toBe(0);
    h.rerender({ device: null, open: true });
    // The plan and the prices used to draw it arrive independently.
    await waitFor(() => {
      expect(h.result.current.plan.words.sum?.tone).toBe('ok');
      expect(h.result.current.plan.chart?.bars.some((b) => b.picked.length > 0)).toBe(true);
    });
    act(() => h.result.current.plan.set({ kWh: 25 }));
    expect(h.result.current.plan.words.sum?.tone).toBe('plain');
    await waitFor(() => expect(h.result.current.plan.words.sum?.tone).toBe('ok'));
    expect(h.sent()).toEqual([]);
    act(() => h.result.current.plan.use());
    await waitFor(() => expect(h.result.current.plan.changed).toBe(false));
    expect(h.sent()).toEqual([
      { device: 'car-charger', mode: 'cheapest', goal: { kWh: 25, readyBy: '07:00' } },
    ]);
    expect(h.result.current.state.view?.stage).toBe('plan');
  });

  it('draws the plan in force without asking for it', async () => {
    const h = await ready(draw({ story: 'waiting' }));
    h.rerender({ device: null, open: true });
    await waitFor(() => expect(h.result.current.plan.chart).not.toBeNull());
    expect(h.result.current.plan).toMatchObject({ changed: false, goal: { kWh: 24, readyBy: '07:00' } });
    expect(h.asked('charger.plan')).toBe(0);
  });
});

describe('the reads', () => {
  it('come often while the car charges or a choice is on its way', async () => {
    const c = (await ready(draw({ story: 'charging' }))).result.current.state.charger;
    const idle = (await ready(draw({ story: 'ready' }))).result.current.state.charger;
    if (!c || !idle) throw new Error('no charger');
    expect(chargerReadEvery(c)).toBeLessThanOrEqual(15_000);
    expect(chargerReadEvery(idle)).toBeGreaterThanOrEqual(60_000);
    const confirming = { ...idle, control: { ...idle.control, wait: 'confirming' as const } };
    expect(chargerReadEvery(confirming)).toBeLessThan(chargerReadEvery(c));
  });

  it('happen again when the Home box says its state changed', async () => {
    const h = await ready(draw({ story: 'ready' }));
    const before = h.asked('charger');
    const values = (state: string) =>
      act(() => {
        applyHomeLiveEvent(h.qc, {
          type: 'message',
          message: {
            kind: 'values',
            changes: [
              { value: 'car-charger.state', reading: { kind: 'state', state }, at: NOW.toISOString() },
            ],
          },
        } as unknown as Parameters<typeof applyHomeLiveEvent>[1]);
      });
    values('connected');
    expect(h.asked('charger')).toBe(before);
    values('charging');
    await waitFor(() => expect(h.asked('charger')).toBe(before + 1));
    act(() => {
      applyHomeLiveEvent(h.qc, { type: 'message', message: { kind: 'changed', what: ['devices'] } } as never);
    });
    await waitFor(() => expect(h.asked('charger')).toBe(before + 2));
  });

  it('take history only when it is looked at, and a month back', async () => {
    const h = await ready(draw({ story: 'charging' }));
    expect(h.asked('charger.history')).toBe(0);
    h.rerender({ device: null, open: true });
    await waitFor(() => expect(h.result.current.history.view).not.toBeNull());
    const previous = h.result.current.history.view?.previous ?? null;
    act(() => h.result.current.history.show(previous));
    await waitFor(() => expect(h.result.current.history.view?.next).toBe('2026-12'));
    expect(h.asked('charger.history')).toBe(2);
  });

  it('reads this month for the card once no car is connected', async () => {
    const h = await ready(draw({ story: 'nocar' }));
    await waitFor(() =>
      expect(h.result.current.state.view?.facts.find((f) => f.key === 'month')?.figure).not.toBe('—'),
    );
  });

  it('keep each charger apart', async () => {
    const h = await ready(draw({ story: 'charging', chargers: 2 }));
    expect(h.result.current.state.chargers).toHaveLength(2);
    h.rerender({ device: 'garage-charger', open: false });
    await waitFor(() => expect(h.result.current.state.view?.stage).toBe('nocar'));
    act(() => h.result.current.state.choose({ mode: 'now' }));
    await waitFor(() => expect(h.sent()).toHaveLength(1));
    expect(
      h.qc.getQueryData<{ charger: { device: string } }>(homeAppQueryKey('charger'))?.charger.device,
    ).toBe('car-charger');
  });
});
