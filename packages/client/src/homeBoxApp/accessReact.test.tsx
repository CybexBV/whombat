// @vitest-environment jsdom
/**
 * Pressing a gate, garage door or lock against the made-up Home box: one press sends once, only a yes sends an opening,
 * a lost answer is never sent again, and nothing shows as done before Home says so.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FakeAccessSetup } from '../homeBox/fakeAccess';
import { type HomeAccessPlace, useAccessHistory, useHomeDoors } from './accessReact';
import { homeAccessWords } from './accessView';
import type { HomeAppApi } from './api';
import { createFakeHomeApp, FAKE_GARAGE, FAKE_GATE, FAKE_LOCK } from './fake';
import { applyHomeLiveEvent } from './live';
import { makeHomeBoxQueryClient } from './reactBase';

const START = new Date('2026-12-10T18:30:00Z');
const w = homeAccessWords('en');

beforeEach(() => {
  vi.useFakeTimers({ now: START, shouldAdvanceTime: true });
});
afterEach(() => vi.useRealTimers());

function draw(access: FakeAccessSetup, over: Partial<HomeAccessPlace> = {}) {
  const fake = createFakeHomeApp({ access });
  const calls: { call: string; input: Record<string, unknown> }[] = [];
  let same = true;
  let hold: Promise<void> | null = null;
  const app: HomeAppApi = {
    reviewSession: () => (same ? () => same : null),
    call: (async (call: string, input: Record<string, unknown>) => {
      calls.push({ call, input });
      if (call === 'access.act' && hold) await hold;
      return fake.session.call(call as 'access', input as never);
    }) as HomeAppApi['call'],
  };
  const qc = makeHomeBoxQueryClient();
  const place: HomeAccessPlace = {
    app,
    connected: true,
    spoken: true,
    owner: true,
    o: { locale: 'en', timeZone: 'Europe/Amsterdam' },
    ...over,
  };
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client: qc }, children);
  const off = fake.session.onLive((e) => applyHomeLiveEvent(qc, e));
  const hook = renderHook(() => useHomeDoors(place), { wrapper });
  const doorOf = (device: string) => hook.result.current.doors.find((d) => d.view.device === device);
  return {
    ...hook,
    fake,
    place,
    wrapper,
    off,
    door: doorOf,
    sent: () => calls.filter((c) => c.call === 'access.act').map((c) => c.input),
    asked: (call: string) => calls.filter((c) => c.call === call).length,
    endSession() {
      same = false;
    },
    holdBack() {
      let go = () => {};
      hold = new Promise<void>((resolve) => {
        go = () => {
          hold = null;
          resolve();
        };
      });
      return () => go();
    },
    async ready() {
      await waitFor(() => expect(hook.result.current.doors).toHaveLength(3));
    },
  };
}

describe('opening', () => {
  it('sends nothing but the question until the person says yes, then sends once', async () => {
    const d = draw({});
    await d.ready();
    act(() => d.result.current.press(FAKE_GATE, 'open'));
    await waitFor(() => expect(d.result.current.confirm).not.toBeNull());
    expect(d.sent()).toHaveLength(1);
    expect(d.door(FAKE_GATE)?.view.word).toBe('Closed');
    expect(d.result.current.confirm?.view.warnings).toContain(w.confirm.opens);
    act(() => {
      d.result.current.confirm?.yes();
      d.result.current.confirm?.yes();
    });
    await waitFor(() => expect(d.door(FAKE_GATE)?.view.word).toBe('Opening…'));
    expect(d.sent()).toHaveLength(2);
    expect(d.sent()[1]).toMatchObject({ action: 'open', seen: 'closed', review: expect.any(String) });
    expect(d.result.current.confirm).toBeNull();
    d.off();
  });

  it('never says Opening before Home does', async () => {
    const d = draw({ hold: true });
    await d.ready();
    const go = d.holdBack();
    act(() => d.result.current.press(FAKE_GATE, 'open', true));
    await waitFor(() => expect(d.sent()).toHaveLength(1));
    expect(d.door(FAKE_GATE)).toMatchObject({ asking: 'open', view: { word: 'Closed' } });
    // A second press while the first is on its way does nothing.
    act(() => d.result.current.press(FAKE_GATE, 'open', true));
    expect(d.sent()).toHaveLength(1);
    act(() => go());
    await waitFor(() => expect(d.door(FAKE_GATE)?.view.word).toBe('Opening…'));
    d.off();
  });

  it('asks by itself when a button that is to be held was only pressed', async () => {
    const d = draw({ hold: true });
    await d.ready();
    act(() => d.result.current.press(FAKE_GATE, 'open'));
    expect(d.sent()).toHaveLength(0);
    expect(d.result.current.confirm?.view.warnings).toEqual([w.confirm.opens]);
    act(() => d.result.current.confirm?.yes());
    await waitFor(() => expect(d.sent()).toHaveLength(1));
    expect(d.sent()[0]).not.toHaveProperty('review');
    d.off();
  });

  it('closes the question unsent when its time is up', async () => {
    const d = draw({});
    await d.ready();
    act(() => d.result.current.press(FAKE_GATE, 'open'));
    await waitFor(() => expect(d.result.current.confirm).not.toBeNull());
    await act(() => vi.advanceTimersByTimeAsync(31_000));
    expect(d.result.current.confirm).toBeNull();
    expect(d.door(FAKE_GATE)?.result?.text).toBe(w.why.review_ended);
    expect(d.sent()).toHaveLength(1);
    d.off();
  });

  it('closes the question unsent when someone else moved the door', async () => {
    const d = draw({});
    await d.ready();
    act(() => d.result.current.press(FAKE_GATE, 'open'));
    await waitFor(() => expect(d.result.current.confirm).not.toBeNull());
    act(() => d.fake.access.set(FAKE_GATE, { state: 'open' }));
    await waitFor(() => expect(d.result.current.confirm).toBeNull());
    expect(d.door(FAKE_GATE)?.result?.text).toBe(w.why.changed);
    expect(d.sent()).toHaveLength(1);
    d.off();
  });

  it('closes the question unsent when the session is another one', async () => {
    const d = draw({});
    await d.ready();
    act(() => d.result.current.press(FAKE_GATE, 'open'));
    await waitFor(() => expect(d.result.current.confirm).not.toBeNull());
    d.endSession();
    act(() => d.result.current.confirm?.yes());
    expect(d.result.current.confirm).toBeNull();
    expect(d.sent()).toHaveLength(1);
    d.off();
  });
});

describe('when it goes wrong', () => {
  it('says that a lost answer may have moved it, and never sends it again', async () => {
    const d = draw({ story: 'lost' });
    await d.ready();
    act(() => d.result.current.press(FAKE_GARAGE, 'open'));
    await waitFor(() => expect(d.result.current.confirm).not.toBeNull());
    act(() => d.result.current.confirm?.yes());
    await waitFor(() => expect(d.asked('access')).toBeGreaterThan(1));
    await act(() => vi.advanceTimersByTimeAsync(3_000));
    // Home tells how the door stands: it did move.
    expect(d.door(FAKE_GARAGE)?.view.word).toBe('Opening…');
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    expect(d.sent()).toHaveLength(2);
    d.off();
  });

  it('keeps saying to look at it while the state doesn’t tell', async () => {
    const d = draw({ story: 'uncertain' });
    await d.ready();
    act(() => d.result.current.press(FAKE_GATE, 'open'));
    await waitFor(() => expect(d.result.current.confirm).not.toBeNull());
    act(() => d.result.current.confirm?.yes());
    await waitFor(() => expect(d.door(FAKE_GATE)?.result?.text).toContain('may have moved'));
    await act(() => vi.advanceTimersByTimeAsync(2_000));
    const gate = d.door(FAKE_GATE)?.view;
    // Home holds the next opening back, and the app offers none.
    expect(gate?.buttons.filter((b) => b.opens && b.why === null)).toEqual([]);
    expect(d.sent()).toHaveLength(2);
    d.off();
  });

  it('says that nothing went out without a session', async () => {
    const d = draw({ story: 'openLong' });
    await d.ready();
    d.endSession();
    act(() => d.result.current.press(FAKE_GARAGE, 'close'));
    await waitFor(() => expect(d.door(FAKE_GARAGE)?.result?.text).toBe(w.line.notSent));
    expect(d.sent()).toHaveLength(0);
    d.off();
  });

  it('says a rehearsal sent nothing, and leaves the door as it was', async () => {
    const d = draw({ story: 'rehearsal' });
    await d.ready();
    act(() => d.result.current.press(FAKE_GATE, 'open'));
    await waitFor(() => expect(d.result.current.confirm).not.toBeNull());
    act(() => d.result.current.confirm?.yes());
    await waitFor(() => expect(d.door(FAKE_GATE)?.result?.text).toBe(w.line.rehearsed));
    expect(d.door(FAKE_GATE)?.view.word).toBe('Closed');
    d.off();
  });
});

it('closes with one tap, and stops while something else is still being asked', async () => {
  const d = draw({ story: 'openLong' });
  await d.ready();
  act(() => d.result.current.press(FAKE_GARAGE, 'close'));
  await waitFor(() => expect(d.door(FAKE_GARAGE)?.view.word).toBe('Closing…'));
  expect(d.sent()).toHaveLength(1);
  act(() => d.result.current.press(FAKE_GARAGE, 'stop'));
  await waitFor(() => expect(d.door(FAKE_GARAGE)?.view.word).toBe('Halfway open'));
  d.off();
});

it('says unknown once nothing was heard for a while', async () => {
  const d = draw({});
  await d.ready();
  d.fake.setReachable(false);
  await act(() => vi.advanceTimersByTimeAsync(100_000));
  expect(d.door(FAKE_LOCK)?.view).toMatchObject({ word: 'Unknown', tone: 'unknown', buttons: [] });
  d.off();
});

it('asks nothing of a Home box below 2.55', async () => {
  const d = draw({}, { spoken: false });
  await act(() => vi.advanceTimersByTimeAsync(5_000));
  expect(d.asked('access')).toBe(0);
  expect(d.result.current).toMatchObject({ shown: false, doors: [], loading: false });
  d.off();
});

it('reads what happened a page at a time', async () => {
  const d = draw({});
  await d.ready();
  const { result } = renderHook(() => useAccessHistory(d.place, FAKE_GATE), { wrapper: d.wrapper });
  await waitFor(() => expect(result.current.rows).toHaveLength(4));
  act(() => result.current.more?.());
  await waitFor(() => expect(result.current.rows).toHaveLength(6));
  expect(result.current.more).toBeNull();
  d.off();
});
