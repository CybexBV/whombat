// @vitest-environment jsdom
/**
 * Temporary changes in React: a held light read from every page of the person's targets, Resume sent as Home reviewed
 * it and only once, a review Home wants confirmed waiting for the person, a refusal said with nothing chosen, and a
 * Home box below 2.13 asked nothing. Facts, not sentences.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { TARGET_CALL_EXAMPLES } from '@whombat/home-api/v2/examples';
import { createElement, type ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import { dashRoutinesWords } from '../i18n/messages/dashRoutines';
import type { HomeAppApi } from './api';
import type { DashHoldChoice } from './dashRoutines';
import { type DashRoutinesPlace, useDashHolds } from './dashRoutinesReact';
import { homeAppQueryKey, makeHomeBoxQueryClient } from './reactBase';

const O = { locale: 'en', timeZone: 'Europe/Amsterdam' } as const;
const w = dashRoutinesWords('en').holds;
const iso = (ms: number) => new Date(ms).toISOString();

/** The contract's held reading lamp, read just now and current for ten minutes. */
function targetsNow() {
  const now = Date.now();
  const page = TARGET_CALL_EXAMPLES.targets.output;
  const fresh = { state: 'fresh', at: iso(now - 1000), validUntil: iso(now + 600_000) };
  const lamp = page.targets[0];
  return {
    ...page,
    at: iso(now - 1000),
    expires: iso(now + 600_000),
    targets: [
      {
        ...lamp,
        state: { ...lamp.state, freshness: fresh },
        dependencies: lamp.dependencies.map((d) => ({ ...d, freshness: fresh })),
        hold: { ...lamp.hold, end: { kind: 'timer', at: iso(now + 3_600_000) } },
      },
    ],
  };
}

function setup(
  review: (input: { request: string; target: string; revision: number }) => unknown,
  minor = 13,
  more: { targets?: () => unknown; choose?: (input: { request: string }) => unknown } = {},
) {
  const calls: { call: string; input: unknown }[] = [];
  const app = {
    call: (async (call: string, input: unknown) => {
      calls.push({ call, input });
      if (call === 'targets') return (more.targets ?? targetsNow)();
      if (call === 'targets.review') return review(input as never);
      if (call === 'targets.choose') {
        const i = input as { request: string };
        if (more.choose) return more.choose(i);
        return {
          status: 'accepted',
          request: i.request,
          target: 'ht_readinglampaaaaa',
          revision: 8,
          decision: null,
          hold: null,
        };
      }
      throw new Error(`unexpected ${call}`);
    }) as HomeAppApi['call'],
  } as HomeAppApi;
  const place: DashRoutinesPlace = {
    app,
    box: 'box-1',
    version: { major: 2, minor },
    role: 'member',
    route: 'home_network',
    connected: true,
    session: 'p|member|home_network',
  };
  const qc = makeHomeBoxQueryClient();
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client: qc }, children);
  // Every render's confirmation, with whose session and which revision of the held lamp it showed on.
  const shown: { session: string | null; ask: string | null; revision: number | null }[] = [];
  const hook = renderHook(
    (at: DashRoutinesPlace) => {
      const out = useDashHolds(at, O);
      const extend = out.rows[0]?.extend;
      const revision = extend?.source === 'target' ? extend.request.revision : null;
      shown.push({ session: at.session, ask: out.ask?.key ?? null, revision });
      return out;
    },
    { wrapper, initialProps: place },
  );
  const chosen = () => calls.filter((c) => c.call === 'targets.choose');
  const reviewed = () => calls.filter((c) => c.call === 'targets.review');
  const reads = () => calls.filter((c) => c.call === 'targets').length;
  // Reading every query also retries unrelated workflow calls this target-only box doesn't serve.
  const reread = () => qc.refetchQueries({ queryKey: homeAppQueryKey('targets', { all: true }) });
  return { app, place, hook, calls, chosen, reviewed, reads, reread, shown };
}

const accept = (confirm: boolean) => (input: { request: string; target: string; revision: number }) => ({
  status: 'review',
  review: 'review-0001',
  request: input,
  expires: iso(Date.now() + 60_000),
  current: null,
  proposed: { kind: 'timer', at: iso(Date.now() + 7_200_000) },
  confirm,
});

async function held(h: ReturnType<typeof setup>) {
  await waitFor(() => expect(h.hook.result.current.rows).toHaveLength(1));
  return h.hook.result.current.rows[0] as NonNullable<
    ReturnType<typeof setup>['hook']['result']['current']['rows'][0]
  >;
}

describe('Temporary changes in React', () => {
  it('resumes a held light as Home reviewed it, once', async () => {
    const h = setup(accept(false));
    const row = await held(h);
    expect(h.hook.result.current.status).toBe('ready');
    expect(row.resume).not.toBeNull();
    await act(async () => h.hook.result.current.press(row, row.resume as never));
    await waitFor(() => expect(h.hook.result.current.notice).toBe(w.notice.resumed));
    expect(h.chosen()).toHaveLength(1);
    expect(h.chosen()[0]?.input).toMatchObject({ review: 'review-0001', confirmed: true });
  });

  it('waits for the person when Home asks to confirm, and sends nothing on Cancel', async () => {
    const h = setup(accept(true));
    const row = await held(h);
    await act(async () => h.hook.result.current.press(row, row.extend as never));
    await waitFor(() => expect(h.hook.result.current.ask).not.toBeNull());
    expect(h.chosen()).toHaveLength(0);
    act(() => h.hook.result.current.cancel());
    expect(h.hook.result.current.ask).toBeNull();
    expect(h.chosen()).toHaveLength(0);

    await act(async () => h.hook.result.current.press(row, row.extend as never));
    await waitFor(() => expect(h.hook.result.current.ask).not.toBeNull());
    await act(async () => h.hook.result.current.confirm());
    await waitFor(() => expect(h.hook.result.current.notice).toBe(w.notice.extended));
    expect(h.chosen()).toHaveLength(1);
  });

  it('says a refusal and chooses nothing', async () => {
    const h = setup(() => ({ status: 'refused', problem: 'changed' }));
    const row = await held(h);
    await act(async () => h.hook.result.current.press(row, row.resume as never));
    await waitFor(() => expect(h.hook.result.current.notice).not.toBeNull());
    expect(h.chosen()).toHaveLength(0);
  });

  it('asks a Home box below 2.13 nothing and says it doesn’t report them', async () => {
    const h = setup(accept(false), 12);
    await waitFor(() => expect(h.hook.result.current.status).toBe('older'));
    expect(h.calls).toHaveLength(0);
  });
});

describe('Temporary changes in React: only what Home reviewed, on Home’s clock', () => {
  /** The held lamp with a set or unset clock (2.46), read just now. */
  const lampAt = (clock: () => 'trusted' | 'untrusted') => () => ({ ...targetsNow(), clock: clock() });
  type Input = { request: string; target: string; revision: number; choice?: unknown };
  const echo = (change: (input: Input) => unknown, confirm: boolean) => (input: Input) => ({
    ...accept(confirm)(input),
    request: change(input),
  });

  it('sends nothing for a review of anything but what was asked, says so and reads again', async () => {
    const h = setup(
      echo((i) => ({ ...i, revision: i.revision + 1 }), false),
      46,
    );
    const row = await held(h);
    const before = h.reads();
    await act(async () => h.hook.result.current.press(row, row.resume as never));
    await waitFor(() => expect(h.hook.result.current.notice).toBe(w.notice.stale));
    expect(h.chosen()).toHaveLength(0);
    expect(h.reads()).toBeGreaterThan(before);
  });

  it('never offers to confirm a review of another change', async () => {
    const h = setup(
      echo((i) => ({ ...i, choice: { kind: 'extend', seconds: 7200 } }), true),
      46,
    );
    const row = await held(h);
    await act(async () => h.hook.result.current.press(row, row.extend as never));
    await waitFor(() => expect(h.hook.result.current.notice).toBe(w.notice.stale));
    expect(h.hook.result.current.ask).toBeNull();
    expect(h.chosen()).toHaveLength(0);
  });

  it('drops a confirmation from an earlier session', async () => {
    const h = setup(accept(true), 46);
    let sameSession = true;
    h.app.reviewSession = () => () => sameSession;
    const row = await held(h);
    await act(async () => h.hook.result.current.press(row, row.resume as never));
    await waitFor(() => expect(h.hook.result.current.ask).not.toBeNull());
    sameSession = false;
    await act(() => h.hook.result.current.confirm());
    expect(h.chosen()).toHaveLength(0);
    expect(h.hook.result.current.notice).toBe(w.notice.stale);
  });

  it('says the answer was lost, not done, when Home accepts some other request', async () => {
    const h = setup(accept(false), 46, {
      choose: () => ({
        status: 'accepted',
        request: 'someone-elses-request',
        target: 'ht_readinglampaaaaa',
        revision: 8,
        decision: null,
        hold: null,
      }),
    });
    const row = await held(h);
    await act(async () => h.hook.result.current.press(row, row.resume as never));
    await waitFor(() => expect(h.hook.result.current.notice).toBe(w.notice.lost));
    expect(h.chosen()).toHaveLength(1);
  });

  it('never asks Extend once the read says Home’s clock isn’t set, even from an earlier offer', async () => {
    let clock: 'trusted' | 'untrusted' = 'trusted';
    const h = setup(accept(false), 46, { targets: lampAt(() => clock) });
    const row = await held(h);
    expect(row.extend).not.toBeNull();
    clock = 'untrusted';
    await act(async () => h.reread());
    await waitFor(() => expect(h.hook.result.current.rows[0]?.extend).toBeNull());
    expect(h.hook.result.current.rows[0]?.resume).not.toBeNull();
    await act(async () => h.hook.result.current.press(row, row.extend as never));
    await waitFor(() => expect(h.hook.result.current.notice).toBe(w.notice.stale));
    expect(h.reviewed()).toHaveLength(0);
    expect(h.chosen()).toHaveLength(0);
  });

  it('sends nothing on Confirm once the read says Home’s clock isn’t set', async () => {
    let clock: 'trusted' | 'untrusted' = 'trusted';
    const h = setup(accept(true), 46, { targets: lampAt(() => clock) });
    const row = await held(h);
    await act(async () => h.hook.result.current.press(row, row.extend as never));
    await waitFor(() => expect(h.hook.result.current.ask).not.toBeNull());
    clock = 'untrusted';
    await act(async () => h.reread());
    await waitFor(() => expect(h.hook.result.current.rows[0]?.extend).toBeNull());
    await act(async () => h.hook.result.current.confirm());
    await waitFor(() => expect(h.hook.result.current.notice).toBe(w.notice.stale));
    expect(h.chosen()).toHaveLength(0);
  });

  it('words Home’s proposed end on Home’s clock, not this device’s', async () => {
    // Home's day is 12 December, whatever day this device thinks it is.
    const homeAt = Date.parse('2026-12-12T13:00:00Z');
    const fresh = { state: 'fresh', at: iso(homeAt), validUntil: iso(homeAt + 600_000) };
    const lamp = TARGET_CALL_EXAMPLES.targets.output.targets[0];
    const page = {
      ...TARGET_CALL_EXAMPLES.targets.output,
      at: iso(homeAt),
      expires: iso(homeAt + 600_000),
      targets: [
        {
          ...lamp,
          state: { ...lamp.state, freshness: fresh },
          dependencies: lamp.dependencies.map((d) => ({ ...d, freshness: fresh })),
          hold: { ...lamp.hold, end: { kind: 'timer', at: iso(homeAt + 3_600_000) } },
        },
      ],
    };
    const h = setup(
      (input) => ({
        status: 'review',
        review: 'review-0002',
        request: input,
        expires: iso(homeAt + 60_000),
        current: null,
        proposed: { kind: 'timer', at: iso(homeAt + 7_200_000) },
        confirm: true,
      }),
      46,
      { targets: () => page },
    );
    const row = await held(h);
    await act(async () => h.hook.result.current.press(row, row.extend as never));
    await waitFor(() => expect(h.hook.result.current.ask).not.toBeNull());
    expect(h.hook.result.current.ask?.text).toContain('16:00');
    expect(h.hook.result.current.ask?.text).not.toMatch(/Dec/);
    await act(async () => h.hook.result.current.confirm());
    await waitFor(() => expect(h.hook.result.current.notice).toBe(w.notice.extended));
    expect(h.chosen()).toHaveLength(1);
  });
});

describe('Temporary changes in React: a confirmation only while it still holds', () => {
  /** The held lamp as `targetsNow`, at the contract's revision or `bump` later. */
  const lampRevised = (bump: () => number) => () => {
    const page = targetsNow();
    return { ...page, targets: page.targets.map((t) => ({ ...t, revision: t.revision + bump() })) };
  };

  it('stops asking another person, and sends nothing', async () => {
    const h = setup(accept(true), 46);
    const row = await held(h);
    await act(async () => h.hook.result.current.press(row, row.extend as never));
    await waitFor(() => expect(h.hook.result.current.ask).not.toBeNull());
    h.hook.rerender({ ...h.place, session: 'q|member|home_network' });
    expect(h.hook.result.current.ask).toBeNull();
    expect(h.shown.filter((r) => r.session !== h.place.session && r.ask !== null)).toEqual([]);
    await act(async () => h.hook.result.current.confirm());
    expect(h.chosen()).toHaveLength(0);
    // The change was the other person's: nothing is said to this one about it.
    expect(h.hook.result.current.notice).toBeNull();
  });

  it('keeps a completed change’s notice with the person who made it', async () => {
    const h = setup(accept(false), 46);
    const row = await held(h);
    await act(async () => h.hook.result.current.press(row, row.resume as never));
    await waitFor(() => expect(h.hook.result.current.notice).toBe(w.notice.resumed));
    h.hook.rerender({ ...h.place });
    expect(h.hook.result.current.notice).toBe(w.notice.resumed);
    h.hook.rerender({ ...h.place, session: 'q|member|home_network' });
    expect(h.hook.result.current.notice).toBeNull();
    h.hook.rerender(h.place);
    expect(h.hook.result.current.notice).toBeNull();
  });

  it('never reports a late answer from the previous Home on this one', async () => {
    let finish!: () => void;
    const h = setup(accept(false), 46, {
      choose: (input) =>
        new Promise((resolve) => {
          finish = () =>
            resolve({
              status: 'accepted',
              request: input.request,
              target: 'ht_readinglampaaaaa',
              revision: 8,
              decision: null,
              hold: null,
            });
        }),
    });
    const row = await held(h);
    await act(async () => h.hook.result.current.press(row, row.resume as never));
    await waitFor(() => expect(h.chosen()).toHaveLength(1));
    h.hook.rerender({ ...h.place, box: 'other-box' });
    await act(async () => finish());
    await waitFor(() => expect(h.hook.result.current.busy).toBeNull());
    expect(h.hook.result.current.notice).toBeNull();
    expect(h.chosen()).toHaveLength(1);
  });

  it('stops asking once the sealed session is replaced, at the next render', async () => {
    const h = setup(accept(true), 46);
    let sameSession = true;
    h.app.reviewSession = () => () => sameSession;
    const row = await held(h);
    await act(async () => h.hook.result.current.press(row, row.resume as never));
    await waitFor(() => expect(h.hook.result.current.ask).not.toBeNull());
    sameSession = false;
    h.hook.rerender(h.place);
    expect(h.hook.result.current.ask).toBeNull();
    await act(async () => h.hook.result.current.confirm());
    expect(h.chosen()).toHaveLength(0);
  });

  it('stops asking when Home’s review expires on Home’s clock, says so and sends nothing', async () => {
    // The read is a second behind this device, so Home's review ends a little over a second from now.
    const h = setup((input) => ({ ...accept(true)(input), expires: iso(Date.now() + 200) }), 46);
    const row = await held(h);
    await act(async () => h.hook.result.current.press(row, row.resume as never));
    await waitFor(() => expect(h.hook.result.current.ask).not.toBeNull());
    const before = h.reads();
    await waitFor(() => expect(h.hook.result.current.ask).toBeNull(), { timeout: 3_000 });
    expect(h.hook.result.current.notice).toBe(w.notice.stale);
    await waitFor(() => expect(h.reads()).toBeGreaterThan(before));
    await act(async () => h.hook.result.current.confirm());
    expect(h.chosen()).toHaveLength(0);
  });

  it('never asks about a later hold on the same row, says so and sends nothing', async () => {
    let bump = 0;
    const h = setup(accept(true), 46, { targets: lampRevised(() => bump) });
    const row = await held(h);
    await act(async () => h.hook.result.current.press(row, row.extend as never));
    await waitFor(() => expect(h.hook.result.current.ask).not.toBeNull());
    const asked = h.hook.result.current.ask?.key;
    bump = 1;
    await act(async () => h.reread());
    // The same row, now with Home's newer revision, and still offering Extend.
    const revision = (choice: DashHoldChoice | null | undefined) =>
      choice?.source === 'target' ? choice.request.revision : null;
    const first = revision(row.extend) ?? Number.NaN;
    await waitFor(() => expect(revision(h.hook.result.current.rows[0]?.extend)).toBe(first + 1));
    expect(asked).toBe(`${h.hook.result.current.rows[0]?.key}:extend`);
    expect(h.hook.result.current.ask).toBeNull();
    expect(h.shown.filter((r) => r.revision === first + 1 && r.ask !== null)).toEqual([]);
    await waitFor(() => expect(h.hook.result.current.notice).toBe(w.notice.stale));
    await act(async () => h.hook.result.current.confirm());
    expect(h.chosen()).toHaveLength(0);
  });

  it('still asks and sends a review that holds through other renders', async () => {
    const h = setup(accept(true), 46);
    const row = await held(h);
    await act(async () => h.hook.result.current.press(row, row.extend as never));
    await waitFor(() => expect(h.hook.result.current.ask).not.toBeNull());
    h.hook.rerender({ ...h.place });
    await act(async () => h.reread());
    expect(h.hook.result.current.ask).not.toBeNull();
    expect(h.hook.result.current.notice).toBeNull();
    await act(async () => h.hook.result.current.confirm());
    await waitFor(() => expect(h.hook.result.current.notice).toBe(w.notice.extended));
    expect(h.chosen()).toHaveLength(1);
  });
});

describe('Temporary changes in React while this phone’s clock steps', () => {
  // This phone's clocks as the tests drive them: `Date` is its wall clock, which a person or a correction can step, and
  // `performance` its steady clock of time passed.
  const phoneClocks = () =>
    vi.useFakeTimers({
      toFake: ['Date', 'performance', 'setInterval', 'clearInterval'],
      shouldAdvanceTime: true,
    });
  const HOUR = 3_600_000;
  const START = Date.parse('2026-12-12T13:00:00Z');

  /**
   * Home's side: its own clock runs on with time passed, whatever this phone's wall clock does. Each read is current for
   * a minute and holds the lamp for an hour from the start; each review expires a minute after it is asked. Offline,
   * nothing reaches Home.
   */
  function home() {
    const p0 = performance.now();
    const now = () => START + (performance.now() - p0);
    const net = { offline: false };
    const unreachable = () => new HomeBoxV2Error({ code: 'unreachable', since: new Date().toISOString() });
    const lamp = TARGET_CALL_EXAMPLES.targets.output.targets[0];
    const read = () => {
      if (net.offline) throw unreachable();
      const at = now();
      const fresh = { state: 'fresh', at: iso(at), validUntil: iso(at + 600_000) };
      return {
        ...TARGET_CALL_EXAMPLES.targets.output,
        at: iso(at),
        expires: iso(at + 60_000),
        targets: [
          {
            ...lamp,
            state: { ...lamp.state, freshness: fresh },
            dependencies: lamp.dependencies.map((d) => ({ ...d, freshness: fresh })),
            hold: { ...lamp.hold, end: { kind: 'timer', at: iso(START + HOUR) } },
          },
        ],
      };
    };
    const review = (input: { request: string; target: string; revision: number }) => {
      if (net.offline) throw unreachable();
      return {
        status: 'review',
        review: 'review-0003',
        request: input,
        expires: iso(now() + 60_000),
        current: null,
        proposed: { kind: 'timer', at: iso(START + 3 * HOUR) },
        confirm: true,
      };
    };
    const h = setup(review, 46, { targets: read });
    return { ...h, net };
  }

  /** Extend pressed on the held lamp, and Home's review shown for the person to confirm. */
  async function asked(h: ReturnType<typeof home>) {
    const row = await held(h);
    expect(row.extend).not.toBeNull();
    await act(async () => h.hook.result.current.press(row, row.extend as never));
    await waitFor(() => expect(h.hook.result.current.ask).not.toBeNull());
  }

  it('keeps the hold, its Extend and the review when the clock steps forward offline, and sends the confirmed one', async () => {
    phoneClocks();
    try {
      const h = home();
      await asked(h);
      h.net.offline = true;
      act(() => vi.setSystemTime(Date.now() + HOUR));
      // Half the read's minute passed on Home's clock, and the card was drawn again meanwhile.
      act(() => vi.advanceTimersByTime(31_000));
      expect(h.hook.result.current.rows).toHaveLength(1);
      expect(h.hook.result.current.rows[0]?.extend).not.toBeNull();
      expect(h.hook.result.current.ask).not.toBeNull();
      expect(h.hook.result.current.notice).toBeNull();
      h.net.offline = false;
      await act(async () => h.hook.result.current.confirm());
      await waitFor(() => expect(h.hook.result.current.notice).toBe(w.notice.extended));
      expect(h.chosen()).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('dismisses the review once it expires on time passed after the clock stepped back offline, and sends nothing', async () => {
    phoneClocks();
    try {
      const h = home();
      await asked(h);
      h.net.offline = true;
      act(() => vi.setSystemTime(Date.now() - HOUR));
      act(() => vi.advanceTimersByTime(61_000));
      await waitFor(() => expect(h.hook.result.current.ask).toBeNull());
      expect(h.hook.result.current.notice).toBe(w.notice.stale);
      // The read expired too: nothing is offered on it any more.
      expect(h.hook.result.current.rows[0]?.extend ?? null).toBeNull();
      h.net.offline = false;
      await act(async () => h.hook.result.current.confirm());
      expect(h.chosen()).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('sends nothing from a Confirm kept since the review showed, once it expired after the clock stepped back', async () => {
    phoneClocks();
    try {
      const h = home();
      await asked(h);
      const kept = h.hook.result.current.confirm;
      h.net.offline = true;
      act(() => vi.setSystemTime(Date.now() - HOUR));
      act(() => vi.advanceTimersByTime(61_000));
      h.net.offline = false;
      await act(async () => kept());
      expect(h.chosen()).toHaveLength(0);
      expect(h.hook.result.current.notice).toBe(w.notice.stale);
    } finally {
      vi.useRealTimers();
    }
  });
});
