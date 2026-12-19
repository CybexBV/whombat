// @vitest-environment jsdom
/**
 * The room-first page's flows against the made-up living room: what a resident sees for each story, and what reading
 * again, reviewing, choosing and Good night send and show. The view's words come from the catalog, so these check
 * facts (values, times, which actions are offered, what was sent), not sentences.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { TargetChoiceResult, TargetClock, TargetRequest } from '@whombat/home-api/v2';
import { createElement, type ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { HomeAppSession } from '../homeBox/v2/session';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import { homeAppApi } from './api';
import { createFakeHomeApp, type FakeHomePerson, type FakeRoomScenario } from './fake';
import { homeAppQueryKey, makeHomeBoxQueryClient } from './react';
import {
  homeRoomWords,
  ROOM_EXTEND_SECONDS,
  roomNightPreview,
  roomNightResults,
  roomReviewView,
} from './roomPilot';
import { roomPilotMemory } from './roomPilotMemory';
import {
  type RoomPilotHere,
  useRoomPilot,
  useRoomPilotChoice,
  useRoomReviewOpen,
  useRoomSessionState,
} from './roomPilotReact';

const NOW = Date.parse('2026-12-12T21:01:30Z');
const O = { locale: 'en', timeZone: 'Europe/Amsterdam', now: new Date(NOW) } as const;
const w = homeRoomWords('en');
const LAMP = 'ht_g4nxa73wsyfkcazv';
const CEILING = 'ht_ko4oa5ngrwdz7ovf';
const DESK = 'ht_byvgpzzvybdeapzf';

/** The value, or the test fails here with what was missing. */
function must<T>(value: T | null | undefined, what = 'value'): T {
  if (value === null || value === undefined) throw new Error(`no ${what}`);
  return value;
}

function setup(scenario: FakeRoomScenario, as: FakeHomePerson = 'member', minor = 13, clock?: TargetClock) {
  const fake = createFakeHomeApp({ as, room: scenario, now: () => new Date(NOW), ...(clock && { clock }) });
  const api = homeAppApi(() => fake.connection.session());
  const calls: { call: string; input: unknown }[] = [];
  // Calls Home refuses to this person from now on, as when an owner takes their access away.
  const denied = new Set<string>();
  // While the phone is offline every call is tried and none reaches Home.
  const net = { offline: false };
  const app = {
    call: ((call: string, input: unknown) => {
      calls.push({ call, input });
      if (net.offline)
        return Promise.reject(new HomeBoxV2Error({ code: 'unreachable', since: new Date().toISOString() }));
      if (denied.has(call))
        return Promise.reject(new HomeBoxV2Error({ code: 'not_allowed', need: 'member' }));
      return api.call(call as never, input as never);
    }) as typeof api.call,
  };
  const here: RoomPilotHere = { app, connection: fake.connection, minor };
  const qc = makeHomeBoxQueryClient();
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client: qc }, children);
  const hook = renderHook(() => useRoomPilot(here, 'living-room', 'Living room', O), { wrapper });
  const sent = () => calls.filter((c) => c.call === 'targets.choose' || c.call === 'lights.off');
  return { fake, hook, here, wrapper, calls, sent, denied, net, qc };
}

/** What the cache still holds for a call: every query's data, none when they are gone or empty. */
const cached = (h: ReturnType<typeof setup>, call: 'targets' | 'lights.results') =>
  h.qc
    .getQueryCache()
    .findAll({ queryKey: homeAppQueryKey(call) })
    .map((q) => q.state.data)
    .filter((data) => data !== undefined && data !== null);

/**
 * Puts `setup`'s room in a sealed session that can be replaced, as a reconnect does: the same person and way in, in
 * another session. `hold(call)` lets Home take that call at once and keeps its answer back until the release it returns.
 */
function sessions(h: ReturnType<typeof setup>) {
  let current: HomeAppSession | null = h.fake.session;
  const sealed = homeAppApi(() => current);
  const app = must(h.here.app);
  app.reviewSession = () => sealed.reviewSession?.() ?? null;
  const gates = new Map<string, { gate: Promise<void>; reached: () => void }>();
  const call = app.call;
  app.call = (async (name: string, input: unknown) => {
    const answer = call(name as never, input as never).then(
      (value) => ({ value }),
      (error: unknown) => ({ error }),
    );
    const held = gates.get(name);
    gates.delete(name);
    if (held) {
      held.reached();
      await held.gate;
    }
    const out = await answer;
    if ('error' in out) throw out.error;
    return out.value;
  }) as typeof call;
  return {
    hold(name: string) {
      let release = () => {};
      let reached = () => {};
      const asked = new Promise<void>((resolve) => {
        reached = resolve;
      });
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      gates.set(name, { gate, reached });
      return { asked, release: () => release() };
    },
    /** The same person again, in a new session. */
    replace() {
      current = { ...h.fake.session };
    },
    /** No session open, as while the app reconnects. */
    away() {
      current = null;
    },
  };
}

async function ready(h: ReturnType<typeof setup>) {
  await waitFor(() => expect(h.hook.result.current.view).not.toBeNull());
  return h.hook.result.current;
}

const light = (h: ReturnType<typeof setup>, target: string) => {
  const found = h.hook.result.current.view?.lights.find((l) => l.target === target);
  if (!found) throw new Error(`no light ${target}`);
  return found;
};

describe('the room-first page', () => {
  it('finds the light that stayed on after Good night, says why and until when, and offers to reverse it', async () => {
    const h = setup('wall');
    const pilot = await ready(h);
    const view = must(pilot.view);
    expect(view.focus?.target).toBe(LAMP);
    expect(view.focus).toMatchObject({ power: 'on', value: 'On', resume: true, extend: true, check: false });
    expect(view.focus?.set).toEqual({ on: false, label: w.act.turnOff });
    expect(view.focus?.why).toBe(w.why.wallBackOn.replace('{time}', '22:01'));
    expect(view.focus?.end).toBe(w.end.resume.replace('{time}', '22:02'));
    expect(view.count).toContain('1');
    expect(view.night).toEqual({ label: expect.any(String), results: true });
    // Its activity: the wall switch, then the press's per-light results, newest first.
    expect(view.activity.map((r) => [r.time, r.glyph])).toEqual([
      ['22:01', 'toggle'],
      ['22:00:25', 'check'],
      ['22:00:01', 'check'],
      ['22:00', 'moon'],
    ]);
    expect(view.activity.at(-1)?.results).toBe(true);
    // Good night's results stay apart from what each light reads now.
    const results = must(roomNightResults(must(pilot.input)));
    expect(results.complete).toBe(true);
    expect(results.when).toContain('22:00');
    expect(results.lines.map((l) => [l.target, l.tone])).toEqual([
      [LAMP, 'ok'],
      [CEILING, 'ok'],
      [DESK, null],
    ]);
    // Nothing was sent to find all that.
    expect(h.sent()).toEqual([]);
  });

  it('reverses the wall switch with a reviewed Turn off: waiting first, then confirmed, without installer access', async () => {
    const h = setup('wall', 'member');
    await ready(h);
    const reviewed = await act(() => h.hook.result.current.review(light(h, LAMP), 'set'));
    expect(reviewed.ok).toBe(true);
    if (!reviewed.ok) return;
    const words = must(roomReviewView(must(h.hook.result.current.input), reviewed.review, 'set'));
    expect(words).toMatchObject({ current: '22:02', proposed: '22:31', expired: false });
    expect(h.sent()).toEqual([]);

    const chosen = await act(() => h.hook.result.current.choose(reviewed.review, 'set'));
    expect(chosen).toEqual({ ok: true, announce: expect.stringContaining('Reading lamp') });
    expect(h.sent().map((c) => c.call)).toEqual(['targets.choose']);
    // A receipt is not a reading: the lamp waits, and nothing else can be sent for it meanwhile.
    await waitFor(() => expect(light(h, LAMP).detail).toBe(w.detail.waiting));
    expect(light(h, LAMP)).toMatchObject({
      power: 'on',
      set: null,
      resume: false,
      extend: false,
      check: true,
    });
    expect(light(h, LAMP).why).toBe(w.why.youAskedOff);

    await act(() => h.hook.result.current.checkAgain());
    await waitFor(() => expect(light(h, LAMP).power).toBe('off'));
    expect(light(h, LAMP).set).toEqual({ on: true, label: w.act.turnOn });
    expect(h.hook.result.current.view?.count).toContain('0');
    expect(h.sent().map((c) => c.call)).toEqual(['targets.choose']);
  });

  it('extends and resumes with Home’s own ends', async () => {
    const h = setup('another');
    await ready(h);
    expect(light(h, LAMP).why).toBe(w.why.other.replace('{value}', w.value.on).replace('{time}', '22:01'));
    const extend = await act(() => h.hook.result.current.review(light(h, LAMP), 'extend'));
    if (!extend.ok) throw new Error(extend.notice);
    expect(roomReviewView(must(h.hook.result.current.input), extend.review, 'extend')).toMatchObject({
      current: '22:02',
      proposed: '22:32',
    });
    await act(() => h.hook.result.current.choose(extend.review, 'extend'));
    await waitFor(() => expect(light(h, LAMP).end).toContain('22:32'));

    const resume = await act(() => h.hook.result.current.review(light(h, LAMP), 'resume'));
    if (!resume.ok) throw new Error(resume.notice);
    await act(() => h.hook.result.current.choose(resume.review, 'resume'));
    await waitFor(() => expect(light(h, LAMP).end).toBeNull());
    expect(light(h, LAMP).resume).toBe(false);
  });

  it('keeps the switch and Resume while Home’s clock isn’t set, but not Extend, which Home refuses then', async () => {
    const h = setup('wall', 'member', 46, 'untrusted');
    await ready(h);
    expect(light(h, LAMP)).toMatchObject({
      resume: true,
      extend: false,
      set: { on: false, label: w.act.turnOff },
    });
    // Home itself won't extend without a set clock, so asking anyway changes nothing.
    const asked = await h.here.app?.call('targets.review', {
      target: LAMP,
      revision: light(h, LAMP).revision,
      request: 'extend-anyway',
      choice: { kind: 'extend', seconds: ROOM_EXTEND_SECONDS },
    } as never);
    expect(asked).toEqual({ status: 'refused', problem: 'untrusted_clock' });
    const resume = await act(() => h.hook.result.current.review(light(h, LAMP), 'resume'));
    expect(resume.ok).toBe(true);

    // The switch: Home's review counts its ends from Home's own clock, it is sent once and the lamp confirms off.
    const reviewed = await act(() => h.hook.result.current.review(light(h, LAMP), 'set'));
    if (!reviewed.ok) throw new Error(reviewed.notice);
    const fromNow = (n: number) => w.end.fromNow.replace('{left}', w.end.left(n, { count: n }));
    expect(roomReviewView(must(h.hook.result.current.input), reviewed.review, 'set')).toMatchObject({
      current: fromNow(1),
      proposed: fromNow(30),
    });
    await act(() => h.hook.result.current.choose(reviewed.review, 'set'));
    expect(h.sent().map((c) => c.call)).toEqual(['targets.choose']);
    await act(() => h.hook.result.current.checkAgain());
    await waitFor(() => expect(light(h, LAMP).power).toBe('off'));
    // What happened says who chose and that the lamp confirmed it, never at what time.
    expect(light(h, LAMP).why).toBe(w.untimed.yours.replace('{value}', w.value.off));
    const view = must(h.hook.result.current.view);
    expect(view.activity.length).toBeGreaterThan(4);
    expect(view.activity.every((r) => r.time === '')).toBe(true);
    expect(h.sent().map((c) => c.call)).toEqual(['targets.choose']);
  });

  it('keeps a pending light apart from confirmed ones, and a late reply arrives on Check again', async () => {
    const h = setup('pending');
    const pilot = await ready(h);
    expect(pilot.view?.focus?.target).toBe(CEILING);
    expect(light(h, CEILING)).toMatchObject({
      power: 'on',
      detail: w.detail.waiting,
      check: true,
      set: null,
    });
    let results = must(roomNightResults(must(pilot.input)));
    expect(results.complete).toBe(false);
    expect(results.lines.find((l) => l.target === CEILING)?.tone).toBe('warn');

    const checked = await act(() => h.hook.result.current.checkAgain());
    expect(checked.changed).toBe(true);
    await waitFor(() => expect(light(h, CEILING).power).toBe('off'));
    results = must(roomNightResults(must(h.hook.result.current.input)));
    expect(results.complete).toBe(true);
    expect(results.lines.find((l) => l.target === CEILING)?.detail).toContain('25');
    expect(h.hook.result.current.view?.activity.some((r) => r.time === '22:00:25')).toBe(true);
    expect(h.sent()).toEqual([]);
  });

  it('says plainly when a light was offline, its cause was unknown, or its reading old, and only offers Check again', async () => {
    const offline = setup('offline');
    await ready(offline);
    expect(light(offline, LAMP)).toMatchObject({
      power: 'unknown',
      detail: w.detail.offline,
      set: null,
      check: true,
    });
    expect(offline.hook.result.current.view?.count).toContain(w.count.unknown.split(' ').at(-1));
    expect(roomNightResults(must(offline.hook.result.current.input))?.complete).toBe(false);

    const unknown = setup('unknown');
    await ready(unknown);
    expect(light(unknown, LAMP)).toMatchObject({
      power: 'on',
      why: w.why.unknownWaiting,
      set: null,
      check: true,
    });
    await act(() => unknown.hook.result.current.checkAgain());
    await waitFor(() => expect(light(unknown, LAMP).why).toBe(w.why.unknownCheckedOn));
    expect(light(unknown, LAMP).set).toEqual({ on: false, label: w.act.turnOff });

    const stale = setup('stale');
    await ready(stale);
    expect(light(stale, LAMP)).toMatchObject({ power: 'unknown', set: null, resume: false, check: true });
    expect(light(stale, LAMP).detail).toContain('22:01');
    await act(() => stale.hook.result.current.checkAgain());
    await waitFor(() => expect(light(stale, LAMP).power).toBe('on'));
  });

  it('respects the owner’s pause: a notice, no actions and no Good night', async () => {
    const h = setup('paused');
    const pilot = await ready(h);
    expect(pilot.view).toMatchObject({ paused: true, notice: w.notice.paused, night: null });
    for (const l of must(pilot.view).lights)
      expect([l.set, l.resume, l.extend]).toEqual([null, false, false]);
    expect(roomNightPreview(must(pilot.input)).canStart).toBe(false);
    expect(await act(() => h.hook.result.current.goodNight())).toEqual({
      ok: false,
      notice: w.notice.pausedNothing,
    });
  });

  it('asks again when someone else changed the choice in the meantime, and keeps Home’s new end', async () => {
    const h = setup('conflict');
    await ready(h);
    const reviewed = await act(() => h.hook.result.current.review(light(h, LAMP), 'set'));
    if (!reviewed.ok) throw new Error(reviewed.notice);
    const chosen = await act(() => h.hook.result.current.choose(reviewed.review, 'set'));
    expect(chosen.ok).toBe(false);
    await waitFor(() => expect(light(h, LAMP).end).toContain('22:15'));
    expect(light(h, LAMP).power).toBe('on');
  });

  it('tells a refused choice without changing the light', async () => {
    const h = setup('failed');
    await ready(h);
    const reviewed = await act(() => h.hook.result.current.review(light(h, LAMP), 'set'));
    if (!reviewed.ok) throw new Error(reviewed.notice);
    const chosen = await act(() => h.hook.result.current.choose(reviewed.review, 'set'));
    expect(chosen.ok).toBe(false);
    expect(light(h, LAMP)).toMatchObject({ power: 'on', set: { on: false, label: w.act.turnOff } });
  });

  it('never sends a review that expired; it reads again instead', async () => {
    const h = setup('wall');
    await ready(h);
    const reviewed = await act(() => h.hook.result.current.review(light(h, LAMP), 'set'));
    if (!reviewed.ok) throw new Error(reviewed.notice);
    reviewed.review.expires = '2026-12-12T21:00:00.000Z';
    const chosen = await act(() => h.hook.result.current.choose(reviewed.review, 'set'));
    expect(chosen.ok).toBe(false);
    expect(h.sent()).toEqual([]);
  });

  it('rejects a reply for a different action on the same quiet lamp', async () => {
    const h = setup('quiet', 'member', 46);
    await ready(h);
    const app = must(h.here.app);
    const call = app.call;
    app.call = ((name: string, input: unknown) =>
      name === 'targets.review'
        ? call(name, {
            ...(input as TargetRequest),
            choice: { kind: 'set', intent: { action: 'power', value: true } },
          })
        : call(name as never, input as never)) as typeof call;
    const out = await act(() => h.hook.result.current.review(light(h, LAMP), 'set', false));
    expect(out).toEqual({ ok: false, notice: w.notice.changed });
    expect(h.sent()).toEqual([]);
  });

  it('closes the room sheet on expiry without another render or a tap', async () => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'],
      shouldAdvanceTime: true,
    });
    try {
      const h = setup('another', 'member', 46);
      const pilot = await ready(h);
      const out = await act(() => pilot.review(light(h, LAMP), 'resume'));
      if (!out.ok) throw new Error(out.notice);
      const dismiss = vi.fn();
      // Expire before the next ten-second room redraw. A phone clock step must not bring the deadline forward.
      out.review.expires = new Date(NOW + 3_000).toISOString();
      const shown = renderHook(() => useRoomReviewOpen(pilot, out.review, false, dismiss));
      act(() => vi.setSystemTime(Date.now() + 3_600_000));
      shown.rerender();
      expect(shown.result.current).toBe(true);
      expect(dismiss).not.toHaveBeenCalled();
      act(() => vi.advanceTimersByTime(3_100));
      expect(shown.result.current).toBe(false);
      expect(dismiss).toHaveBeenCalledExactlyOnceWith(true);
      expect(h.sent()).toEqual([]);
      shown.unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it('drops a changed light’s review on the next read and refuses a kept Confirm', async () => {
    const h = setup('another', 'member', 46);
    const pilot = await ready(h);
    const out = await act(() => pilot.review(light(h, LAMP), 'resume'));
    if (!out.ok) throw new Error(out.notice);
    const dismiss = vi.fn();
    const shown = renderHook(() => useRoomReviewOpen(pilot, out.review, false, dismiss));
    expect(shown.result.current).toBe(true);
    const targets = structuredClone(must(pilot.input).targets);
    const lamp = must(targets.pages.flatMap(({ page }) => page.targets).find((t) => t.target === LAMP));
    lamp.revision += 1;
    act(() => {
      h.qc.setQueryData(homeAppQueryKey('targets', { room: 'living-room' }), targets);
    });
    await waitFor(() => expect(light(h, LAMP).revision).toBe(lamp.revision));
    shown.rerender();
    expect(shown.result.current).toBe(false);
    expect(dismiss).toHaveBeenCalledExactlyOnceWith(true);
    const result = await act(() => pilot.choose(out.review, 'resume'));
    expect(result).toEqual({ ok: false, notice: w.notice.changed });
    expect(h.sent()).toEqual([]);
  });

  it('keeps waiting for a send at expiry, but hides the sheet silently in a new session', async () => {
    const h = setup('another', 'member', 46);
    const pilot = await ready(h);
    let sameSession = true;
    must(h.here.app).reviewSession = () => () => sameSession;
    const out = await act(() => pilot.review(light(h, LAMP), 'resume'));
    if (!out.ok) throw new Error(out.notice);
    const dismiss = vi.fn();
    const shown = renderHook(() => useRoomReviewOpen(pilot, out.review, true, dismiss));
    out.review.expires = new Date(NOW - 1).toISOString();
    shown.rerender();
    expect(shown.result.current).toBe(true);
    expect(dismiss).not.toHaveBeenCalled();
    sameSession = false;
    shown.rerender();
    expect(shown.result.current).toBe(false);
    expect(dismiss).toHaveBeenCalledExactlyOnceWith(false);
    expect(h.sent()).toEqual([]);
  });

  it('never sends a room review after a change of session', async () => {
    const h = setup('another', 'member', 46);
    await ready(h);
    let sameSession = true;
    must(h.here.app).reviewSession = () => () => sameSession;
    const out = await act(() => h.hook.result.current.review(light(h, LAMP), 'resume'));
    if (!out.ok) throw new Error(out.notice);
    sameSession = false;
    const result = await act(() => h.hook.result.current.choose(out.review, 'resume'));
    expect(result.ok).toBe(false);
    expect(h.sent()).toEqual([]);
  });

  it('treats a receipt for a different request as a lost reply and never sends it again', async () => {
    const h = setup('another', 'member', 46);
    await ready(h);
    const out = await act(() => h.hook.result.current.review(light(h, LAMP), 'extend'));
    if (!out.ok) throw new Error(out.notice);
    const app = must(h.here.app);
    const call = app.call;
    app.call = (async (name: string, input: unknown) => {
      const result = await call(name as never, input as never);
      return name === 'targets.choose'
        ? { ...(result as TargetChoiceResult), request: 'different-request' }
        : result;
    }) as typeof call;
    for (let tap = 0; tap < 2; tap++) {
      const result = await act(() => h.hook.result.current.choose(out.review, 'extend'));
      expect(result).toEqual({ ok: false, notice: w.notice.lost });
    }
    expect(h.sent()).toHaveLength(1);
  });

  it('does not resend a choice whose answer was lost', async () => {
    const h = setup('wall');
    await ready(h);
    const reviewed = await act(() => h.hook.result.current.review(light(h, LAMP), 'set'));
    if (!reviewed.ok) throw new Error(reviewed.notice);
    h.fake.setReachable(false);
    const chosen = await act(() => h.hook.result.current.choose(reviewed.review, 'set'));
    expect(chosen).toEqual({ ok: false, notice: w.notice.lost });
    h.fake.setReachable(true);
    await act(() => h.hook.result.current.retry());
    expect(h.calls.filter((c) => c.call === 'targets.choose')).toHaveLength(1);
  });

  it('sends each write once when it is tapped twice, or again on a review already sent', async () => {
    const h = setup('wall');
    await ready(h);
    const reviewed = await act(() => h.hook.result.current.review(light(h, LAMP), 'set'));
    if (!reviewed.ok) throw new Error(reviewed.notice);
    const [first, second] = await act(() =>
      Promise.all([
        h.hook.result.current.choose(reviewed.review, 'set'),
        h.hook.result.current.choose(reviewed.review, 'set'),
      ]),
    );
    expect(first.ok).toBe(true);
    expect(second).toEqual(first);
    await act(() => h.hook.result.current.choose(reviewed.review, 'set'));
    expect(h.sent().map((c) => c.call)).toEqual(['targets.choose']);

    const night = setup('ready');
    await ready(night);
    const outcomes = await act(() =>
      Promise.all([night.hook.result.current.goodNight(), night.hook.result.current.goodNight()]),
    );
    expect(outcomes).toEqual([{ ok: true }, { ok: true }]);
    expect(night.sent().map((c) => c.call)).toEqual(['lights.off']);
  });

  it('takes the room away at once when Home refuses the person: nothing private stays on screen or in the cache', async () => {
    const h = setup('wall');
    const choice = renderHook(() => useRoomPilotChoice(h.here, 'living-room'), { wrapper: h.wrapper });
    await ready(h);
    await waitFor(() => expect(choice.result.current).toBe('pilot'));
    // Another room read earlier in this session, and the evening's Good night with its results.
    const kitchen = setup('wall');
    const other = await kitchen.here.app?.call('targets', { room: 'living-room' });
    h.qc.setQueryData(homeAppQueryKey('targets', { room: 'kitchen' }), other);
    expect(h.hook.result.current.memory.press).not.toBeNull();
    expect(cached(h, 'lights.results')).not.toEqual([]);

    h.denied.add('targets');
    h.denied.add('lights.results');
    await act(() => h.hook.result.current.retry());
    await waitFor(() => expect(h.hook.result.current.targets.isError).toBe(true));
    expect(h.hook.result.current.view).toBeNull();
    expect(h.hook.result.current.input).toBeNull();
    expect(h.hook.result.current.memory).toMatchObject({ press: null, own: [], focus: null, policy: null });
    expect(cached(h, 'targets')).toEqual([]);
    expect(cached(h, 'lights.results')).toEqual([]);
    // The page falls back to the existing room page, which says what Home allows.
    expect(choice.result.current).toBe('existing');
    // It never read in a loop, and never sent anything.
    expect(h.calls.filter((c) => c.call === 'targets').length).toBeLessThan(6);
    expect(h.sent()).toEqual([]);

    // Access back: Try again shows the room again.
    h.denied.clear();
    await act(() => h.hook.result.current.retry());
    await waitFor(() => expect(h.hook.result.current.view?.lights).toHaveLength(3));
  });

  it('drops a press whose results Home refuses, and keeps the room as it reads now', async () => {
    const h = setup('wall');
    await ready(h);
    expect(h.hook.result.current.memory.press).not.toBeNull();
    h.denied.add('lights.results');
    await act(() => h.hook.result.current.checkAgain());
    await waitFor(() => expect(h.hook.result.current.memory.press).toBeNull());
    expect(cached(h, 'lights.results')).toEqual([]);
    const view = must(h.hook.result.current.view);
    expect(view.lights.map((l) => [l.target, l.power])).toEqual([
      [LAMP, 'on'],
      [CEILING, 'off'],
      [DESK, 'off'],
    ]);
    expect(view.night).toMatchObject({ results: false });
  });

  it('previews Good night without sending, then reports each light, pending first and late after', async () => {
    const h = setup('ready');
    const pilot = await ready(h);
    expect(pilot.view?.night).toMatchObject({ results: false });
    const preview = roomNightPreview(must(pilot.input));
    expect(preview.canStart).toBe(true);
    expect(preview.lines.map((l) => [l.target, l.detail])).toEqual([
      [LAMP, w.night.plan.turnOff],
      [CEILING, w.night.plan.turnOff],
      [DESK, w.night.plan.already],
    ]);
    expect(h.sent()).toEqual([]);

    expect(await act(() => h.hook.result.current.goodNight())).toEqual({ ok: true });
    expect(h.sent().map((c) => c.call)).toEqual(['lights.off']);
    expect(h.sent()[0]?.input).toMatchObject({ where: { room: 'living-room' }, request: expect.any(String) });
    await waitFor(() => expect(roomNightResults(must(h.hook.result.current.input))).not.toBeNull());
    let results = must(roomNightResults(must(h.hook.result.current.input)));
    expect(results.complete).toBe(false);
    expect(results.lines.find((l) => l.target === CEILING)?.tone).toBe('warn');
    expect(results.lines.find((l) => l.target === LAMP)?.tone).toBe('ok');

    await act(() => h.hook.result.current.checkAgain());
    await waitFor(() => expect(roomNightResults(must(h.hook.result.current.input))?.complete).toBe(true));
    results = must(roomNightResults(must(h.hook.result.current.input)));
    expect(results.lines.find((l) => l.target === CEILING)?.detail).toContain('25');
    expect(h.hook.result.current.view?.night).toMatchObject({ results: true });
    // Check again only reads.
    expect(h.sent().map((c) => c.call)).toEqual(['lights.off']);
  });

  it('gives a room with no lights its empty state, and a failed read its retry', async () => {
    const empty = setup('empty');
    const view = must((await ready(empty)).view);
    expect(view.lights).toEqual([]);
    expect(view.night).toBeNull();

    const failing = setup('error');
    await waitFor(() => expect(failing.hook.result.current.targets.isError).toBe(true));
    await act(() => failing.hook.result.current.retry());
    await waitFor(() => expect(failing.hook.result.current.view?.lights).toHaveLength(3));
  });

  it('keeps the existing page for rooms outside the pilot, older Home boxes and boxes without targets', async () => {
    const pilot = setup('wall');
    const choice = (here: RoomPilotHere, room: string) =>
      renderHook(() => useRoomPilotChoice(here, room), { wrapper: pilot.wrapper });
    const living = choice(pilot.here, 'living-room');
    await waitFor(() => expect(living.result.current).toBe('pilot'));
    // Home answers the kitchen with the existing policy: the page remembers that and keeps the existing page.
    const kitchen = choice(pilot.here, 'kitchen');
    await waitFor(() =>
      expect(roomPilotMemory(pilot.fake.connection).room('kitchen').policy).toBe('existing'),
    );
    expect(kitchen.result.current).toBe('existing');

    const older = choice({ ...pilot.here, minor: 12 }, 'living-room');
    expect(older.result.current).toBe('existing');

    // A made-up home without the pilot answers `targets` as an unknown call.
    const plain = createFakeHomeApp({ as: 'member', now: () => new Date(NOW) });
    const plainHere = {
      app: homeAppApi(() => plain.connection.session()),
      connection: plain.connection,
      minor: 13,
    };
    const plainQc = makeHomeBoxQueryClient();
    const noTargets = renderHook(() => useRoomPilotChoice(plainHere, 'living-room'), {
      wrapper: ({ children }: { children: ReactNode }) =>
        createElement(QueryClientProvider, { client: plainQc }, children),
    });
    await waitFor(() =>
      expect(plainQc.getQueryCache().find({ queryKey: ['whombat'], exact: false })?.state.status).toBe(
        'error',
      ),
    );
    expect(noTargets.result.current).toBe('existing');
  });
});

describe('the room across a change of session', () => {
  it('says nothing in the next session of a review the last one asked, and offers no sheet', async () => {
    for (const refused of [false, true]) {
      const h = setup('another', 'member', 46);
      const s = sessions(h);
      await ready(h);
      if (refused) h.denied.add('targets.review');
      const answer = s.hold('targets.review');
      const asked = h.hook.result.current.review(light(h, LAMP), 'resume');
      await act(() => answer.asked);
      s.replace();
      answer.release();
      expect(await act(() => asked)).toEqual({ ok: false });
      expect(h.sent()).toEqual([]);
    }
  });

  it('keeps no Good night the last session pressed, says nothing of it and never presses again', async () => {
    for (const late of ['lights.off', 'lights.results', 'unreachable'] as const) {
      const h = setup('ready');
      const s = sessions(h);
      await ready(h);
      h.net.offline = late === 'unreachable';
      const answer = s.hold(late === 'lights.results' ? 'lights.results' : 'lights.off');
      const pressed = h.hook.result.current.goodNight();
      await act(() => answer.asked);
      s.replace();
      answer.release();
      expect(await act(() => pressed)).toEqual({ ok: false });
      h.net.offline = false;
      // A reconnect can also happen between Home taking the press and returning the results.
      h.hook.rerender();
      expect(h.hook.result.current.memory.press).toBeNull();
      await waitFor(() => expect(h.hook.result.current.view?.night).toMatchObject({ results: false }));
      expect(h.sent().map((c) => c.call)).toEqual(['lights.off']);
    }
  });

  it('keeps a completed Good night only in the session that pressed it', async () => {
    const h = setup('ready');
    const s = sessions(h);
    await ready(h);
    expect(await act(() => h.hook.result.current.goodNight())).toEqual({ ok: true });
    h.hook.rerender();
    expect(h.hook.result.current.memory.press).not.toBeNull();
    s.replace();
    h.hook.rerender();
    expect(h.hook.result.current.memory.press).toBeNull();
    expect(h.hook.result.current.view?.night?.results).toBe(false);
    expect(h.sent().map((c) => c.call)).toEqual(['lights.off']);
  });

  it('says nothing in the next session of a Check again the last one asked', async () => {
    const h = setup('wall');
    const s = sessions(h);
    await ready(h);
    const answer = s.hold('targets');
    const checked = h.hook.result.current.checkAgain();
    await act(() => answer.asked);
    s.replace();
    answer.release();
    expect(await act(() => checked)).toEqual({ changed: false });
    expect(h.sent()).toEqual([]);
  });

  it('shows the room’s notice only in the session that said it', async () => {
    const h = setup('wall');
    const s = sessions(h);
    const pilot = await ready(h);
    const notice = renderHook(() => useRoomSessionState(pilot));
    act(() => notice.result.current[1](w.notice.nothingSent));
    notice.rerender();
    expect(notice.result.current[0]).toBe(w.notice.nothingSent);
    // The same person reconnects: the last session's notice is gone; the new one's shows.
    s.replace();
    notice.rerender();
    expect(notice.result.current[0]).toBeNull();
    act(() => notice.result.current[1]((shown) => (shown === null ? w.notice.stale : shown)));
    expect(notice.result.current[0]).toBe(w.notice.stale);
    // Said while no session was open, it lasts until one opens.
    s.away();
    act(() => notice.result.current[1](w.notice.lost));
    notice.rerender();
    expect(notice.result.current[0]).toBe(w.notice.lost);
    s.replace();
    notice.rerender();
    expect(notice.result.current[0]).toBeNull();
  });
});

describe('the room while this phone’s clock steps', () => {
  // This phone's clocks as the tests drive them: `Date` is its wall clock, which a person or a correction can step, and
  // `performance` its steady clock of time passed. Home's own clock stays where the made-up Home box keeps it.
  const phoneClocks = () =>
    vi.useFakeTimers({
      toFake: ['Date', 'performance', 'setInterval', 'clearInterval'],
      shouldAdvanceTime: true,
    });
  const HOUR = 3_600_000;

  it('keeps the room current and its choices on offer when the clock steps forward, and sends the confirmed one', async () => {
    phoneClocks();
    try {
      const h = setup('wall');
      await ready(h);
      act(() => vi.setSystemTime(Date.now() + HOUR));
      // Ten seconds of the read's fifteen passed: the room is still current on Home's clock.
      act(() => vi.advanceTimersByTime(10_000));
      expect(h.hook.result.current.view?.live).toBe(true);
      expect(light(h, LAMP)).toMatchObject({ resume: true, set: { on: false, label: w.act.turnOff } });
      const reviewed = await act(() => h.hook.result.current.review(light(h, LAMP), 'set'));
      if (!reviewed.ok) throw new Error(reviewed.notice);
      expect(roomReviewView(must(h.hook.result.current.input), reviewed.review, 'set')?.expired).toBe(false);
      const chosen = await act(() => h.hook.result.current.choose(reviewed.review, 'set'));
      expect(chosen.ok).toBe(true);
      expect(h.sent().map((c) => c.call)).toEqual(['targets.choose']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('lets an offline read and its review expire on time passed when the clock steps back, and Confirm sends nothing', async () => {
    phoneClocks();
    try {
      const h = setup('wall');
      await ready(h);
      const reviewed = await act(() => h.hook.result.current.review(light(h, LAMP), 'set'));
      if (!reviewed.ok) throw new Error(reviewed.notice);
      h.net.offline = true;
      act(() => vi.setSystemTime(Date.now() - HOUR));
      // Past the read's expiry and the review's on Home's clock, whatever this phone's own clock reads.
      act(() => vi.advanceTimersByTime(31_000));
      expect(h.hook.result.current.view?.live).toBe(false);
      expect(light(h, LAMP)).toMatchObject({ set: null, resume: false, extend: false });
      expect(roomReviewView(must(h.hook.result.current.input), reviewed.review, 'set')?.expired).toBe(true);
      const chosen = await act(() => h.hook.result.current.choose(reviewed.review, 'set'));
      expect(chosen).toEqual({ ok: false, notice: w.notice.changed });
      expect(h.sent()).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });
});
