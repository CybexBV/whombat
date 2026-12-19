// @vitest-environment jsdom
/**
 * A control Home's engine held (Home API 2.46), from the tap to Home's choice: the control is sent once and never
 * again, the value says nothing was sent, Home's review is asked once, and only Confirm sends `targets.choose`, once.
 * Cancel and a lost answer send nothing more; a protected value gets no review at all; two reviews drawn at once (stacked
 * screens) ask Home once, in the one in front. Only Home's answer to exactly that tap opens a review and only exactly the
 * review asked for shows; a newer tap, another session or no review drawn closes it unsent. A dashboard's or a
 * favourite's single value offers the same review; several values at once never do.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { HeldError, TargetRequest } from '@whombat/home-api/v2';
import { TARGET_FIXTURES } from '@whombat/home-api/v2/examples';
import { createElement, type ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { type HomeBoxApi, HomeBoxError } from '../homeBox/api';
import type { HomeControlTarget } from '../homeBox/control';
import { homeBoxQueryKey, useHomeControl, useHomeControlRefusals } from '../homeBox/react';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import type { HomeAppApi } from './api';
import type { DashTarget } from './dashboards';
import { useHomeDashboardAct } from './dashboardsReact';
import { useHeldReview } from './heldReviewReact';
import { useHomeFavouriteAct } from './quickAccessReact';
import { makeHomeBoxQueryClient } from './reactBase';
import { homeRoomWords } from './roomPilot';

const HELD = TARGET_FIXTURES.held as HeldError;
const BLIND: HomeControlTarget = {
  device: 'living-blind' as HomeControlTarget['device'],
  control: 'position',
  value: HELD.value as HomeControlTarget['value'],
  range: { kind: 'number', min: 0, max: 100, step: 1, unit: '%' },
};
const BLIND_ON_DASH: DashTarget = { device: 'living-blind', control: 'position', value: HELD.value };
const LAMP_ON_DASH: DashTarget = { device: 'living-lamp', control: 'on', value: 'living-lamp.on' };
const O = { locale: 'en', timeZone: 'Europe/Amsterdam' };
const EXPIRES = new Date(Date.parse(HELD.at) + 10 * 60_000).toISOString();

type Input = Record<string, unknown>;

/** Home's `held` answer to the very control it got: its value, its request and its change as a target intent. */
function heldFor(input: Input, over: Partial<HeldError> = {}): HeldError {
  const set = input.value;
  const intent =
    typeof set === 'boolean'
      ? { action: 'power' as const, value: set }
      : set === 'stop'
        ? { action: 'stop' as const, value: 'stop' as const }
        : { action: 'position' as const, value: set as number };
  return {
    ...HELD,
    value: `${input.device}.${input.control}`,
    request: input.request as string,
    intent,
    ...over,
  };
}

function stand({
  held,
  control,
  review,
  choose,
  second,
  drawn = true,
}: {
  /** What Home's held answer changes from the control's own (another request, another change, a problem). */
  held?: Partial<HeldError>;
  /** How Home answers `control` instead of holding it. */
  control?: (input: Input) => unknown;
  /** Home's review, from the one asked for. */
  review?: (input: Input) => unknown;
  choose?: (input: Input) => Promise<unknown>;
  /** A second review on the same Home box (a stacked screen), in front or behind. */
  second?: 'front' | 'behind';
  /** Whether a review is drawn at first. */
  drawn?: boolean;
} = {}) {
  const sent: { call: string; input: Input }[] = [];
  let still = true;
  const app: HomeAppApi = {
    reviewSession: () => () => still,
    call: (async (call: string, input: Input) => {
      sent.push({ call, input });
      if (call === 'control') {
        if (control) return control(input);
        throw new HomeBoxV2Error(heldFor(input, held) as never);
      }
      if (call === 'targets.review') {
        if (review) return review(input);
        return {
          status: 'review',
          review: `rv-${input.request}`,
          request: input as TargetRequest,
          expires: EXPIRES,
          current: { kind: 'timer', at: '2026-12-12T15:02:00+01:00' },
          proposed: { kind: 'timer', at: '2026-12-12T15:32:00+01:00' },
          confirm: true,
        };
      }
      if (call === 'targets.choose') {
        if (choose) return choose(input);
        return {
          status: 'accepted',
          request: input.request,
          target: HELD.target,
          revision: HELD.revision + 1,
          decision: null,
          hold: null,
        };
      }
      throw new Error(`unexpected ${call}`);
    }) as HomeAppApi['call'],
  };
  // The Home screens' calls over the same session, their refusals as the Home section catches them.
  const box: HomeBoxApi = {
    call: (async (call: string, input: Input) => {
      try {
        return await app.call(call as never, input as never);
      } catch (e) {
        if (e instanceof HomeBoxV2Error) throw new HomeBoxError(e.error as never);
        throw e;
      }
    }) as HomeBoxApi['call'],
  };
  const qc = makeHomeBoxQueryClient();
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client: qc }, children);
  const hook = renderHook(
    ({ drawn }: { drawn: boolean }) => {
      const control = useHomeControl(box, 'Sam');
      const refusals = useHomeControlRefusals();
      const dash = useHomeDashboardAct(app);
      const fav = useHomeFavouriteAct(app);
      const held = useHeldReview(app, O, drawn && second !== 'front');
      // Without a second screen it stays behind and never takes anything.
      const other = useHeldReview(app, O, drawn && second === 'front');
      return { control, refusals, dash, fav, held, other: second ? other : null };
    },
    { wrapper, initialProps: { drawn } },
  );
  const calls = (name: string) => sent.filter((s) => s.call === name);
  return {
    hook,
    calls,
    qc,
    leave: () => {
      still = false;
    },
  };
}

/** Lets what is on its way settle: answers, effects and the reads they start. */
const settle = () => act(() => new Promise<void>((done) => setTimeout(done, 20)));

describe('a held control', () => {
  it('sends nothing more until Confirm, then sends Home’s choice once', async () => {
    const { hook, calls } = stand();
    act(() => hook.result.current.control.tap(BLIND, 80));
    await waitFor(() => expect(hook.result.current.held.view).not.toBeNull());
    expect(calls('control')).toHaveLength(1);
    expect(hook.result.current.refusals.get(BLIND.value)).toBe('held');
    expect(calls('targets.review')).toHaveLength(1);
    // Exactly the held change, with a request id of its own and no duration or proposal.
    const asked = calls('targets.review')[0]?.input.request;
    expect(calls('targets.review')[0]?.input).toEqual({
      target: HELD.target,
      revision: HELD.revision,
      request: asked,
      choice: { kind: 'set', intent: { action: 'position', value: 80 } },
    });
    expect(asked).not.toBe(calls('control')[0]?.input.request);
    expect(hook.result.current.held.view?.title).toBe('Change · Garden blind · 80 % closed');

    let outcomes: string[] = [];
    await act(async () => {
      outcomes = await Promise.all([hook.result.current.held.confirm(), hook.result.current.held.confirm()]);
    });
    expect(outcomes).toEqual(['accepted', 'accepted']);
    expect(calls('targets.choose')).toEqual([
      { call: 'targets.choose', input: { review: `rv-${asked}`, request: asked, confirmed: true } },
    ]);
    expect(hook.result.current.held.view).toBeNull();
    expect(hook.result.current.refusals.has(BLIND.value)).toBe(false);
    expect(calls('control')).toHaveLength(1);
  });

  it('clears a cancelled Stop on the same blind when a later position replaces that hold', async () => {
    const { hook, calls } = stand();
    const stop = { ...BLIND, value: 'living-blind.stop' as HomeControlTarget['value'], control: 'stop' };
    act(() => hook.result.current.control.tap(stop, 'stop'));
    await waitFor(() => expect(hook.result.current.held.view).not.toBeNull());
    act(() => hook.result.current.held.cancel());
    expect(hook.result.current.refusals.get(stop.value)).toBe('held');
    act(() => hook.result.current.control.tap(BLIND, 60));
    await waitFor(() => expect(hook.result.current.held.view).not.toBeNull());
    await act(async () => {
      expect(await hook.result.current.held.confirm()).toBe('accepted');
    });
    expect(hook.result.current.refusals.get(stop.value)).toBeUndefined();
    expect(hook.result.current.refusals.get(BLIND.value)).toBeUndefined();
    expect(calls('targets.choose')).toHaveLength(1);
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

  it('takes an acceptance of another choice as no answer, and sends nothing again', async () => {
    const { hook, calls } = stand({
      choose: async () => ({
        status: 'accepted',
        request: 'wSomeoneElse01',
        target: HELD.target,
        revision: HELD.revision + 1,
        decision: null,
        hold: null,
      }),
    });
    act(() => hook.result.current.control.tap(BLIND, 80));
    await waitFor(() => expect(hook.result.current.held.view).not.toBeNull());
    let outcome = '';
    await act(async () => {
      outcome = await hook.result.current.held.confirm();
    });
    expect(outcome).toBe('lost');
    expect(calls('targets.choose')).toHaveLength(1);
    expect(hook.result.current.refusals.get(BLIND.value)).toBe('no_answer');
  });

  it('asks no review for a protected value: nothing was sent and nothing can be confirmed', async () => {
    const { hook, calls } = stand({ held: { problem: 'protection' } });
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

describe('only what this tap was', () => {
  it('opens no review for a held answer to another control or another change', async () => {
    const another = stand({ held: { request: HELD.request } });
    act(() => another.hook.result.current.control.tap(BLIND, 80));
    // Not an answer to this tap: what became of it isn't known, and nothing of it may be confirmed.
    await waitFor(() => expect(another.hook.result.current.refusals.get(BLIND.value)).toBe('failed'));
    const changed = stand({ held: { intent: { action: 'position', value: 20 } } });
    act(() => changed.hook.result.current.control.tap(BLIND, 80));
    await waitFor(() => expect(changed.hook.result.current.refusals.get(BLIND.value)).toBe('held'));
    await settle();
    for (const s of [another, changed]) {
      expect(s.calls('targets.review')).toHaveLength(0);
      expect(s.hook.result.current.held.view).toBeNull();
      expect(s.calls('control')).toHaveLength(1);
    }
  });

  it('shows no review but the one asked for: another request, a duration or a proposal', async () => {
    const answers: ((asked: Input) => Input)[] = [
      (asked) => ({ ...asked, request: 'wSomeoneElse01' }),
      (asked) => ({ ...asked, choice: { ...(asked.choice as object), seconds: 3600 } }),
      (asked) => ({ ...asked, proposal: 'wProposal0001' }),
    ];
    for (const change of answers) {
      const s = stand({
        review: (asked) => ({
          status: 'review',
          review: 'rv-blind-other',
          request: change(asked),
          expires: EXPIRES,
          current: null,
          proposed: { kind: 'timer', at: '2026-12-12T23:32:00+01:00' },
          confirm: true,
        }),
      });
      act(() => s.hook.result.current.control.tap(BLIND, 80));
      await waitFor(() => expect(s.calls('targets.review')).toHaveLength(1));
      await settle();
      expect(s.hook.result.current.held.view).toBeNull();
      expect(s.hook.result.current.refusals.get(BLIND.value)).toBe('held');
      expect(s.calls('targets.choose')).toHaveLength(0);
    }
  });

  it('closes an older review unsent when the person taps the value again, and its Confirm never wins', async () => {
    const { hook, calls } = stand();
    act(() => hook.result.current.control.tap(BLIND, 80));
    await waitFor(() => expect(hook.result.current.held.view).not.toBeNull());
    const older = hook.result.current.held.confirm;
    act(() => hook.result.current.control.tap(BLIND, 40));
    await waitFor(() => expect(calls('targets.review')).toHaveLength(2));
    await waitFor(() => expect(hook.result.current.held.view).not.toBeNull());
    let outcome = '';
    await act(async () => {
      outcome = await older();
    });
    expect(outcome).toBe('refused');
    expect(calls('targets.choose')).toHaveLength(0);
    // The newer tap's review stays and is the only one Confirm sends.
    expect(hook.result.current.held.view).not.toBeNull();
    await act(async () => {
      outcome = await hook.result.current.held.confirm();
    });
    expect(outcome).toBe('accepted');
    const newer = calls('targets.review')[1]?.input;
    expect(newer?.choice).toEqual({ kind: 'set', intent: { action: 'position', value: 40 } });
    expect(calls('targets.choose').map((c) => c.input.request)).toEqual([newer?.request]);
    expect(calls('control')).toHaveLength(2);
  });

  it('sends nothing once the session changed under the review', async () => {
    const { hook, calls, leave } = stand();
    act(() => hook.result.current.control.tap(BLIND, 80));
    await waitFor(() => expect(hook.result.current.held.view).not.toBeNull());
    leave();
    let outcome = '';
    await act(async () => {
      outcome = await hook.result.current.held.confirm();
    });
    expect(outcome).toBe('refused');
    expect(calls('targets.choose')).toHaveLength(0);
    expect(hook.result.current.held.view).toBeNull();
    expect(hook.result.current.refusals.get(BLIND.value)).toBeUndefined();
  });

  it.each(['review', 'choose'])('keeps a late %s refusal out of the next session', async (step) => {
    const late = async () => {
      leave();
      throw new Error('old session closed');
    };
    const { hook, leave, calls } = stand(step === 'review' ? { review: late } : { choose: late });
    act(() => hook.result.current.control.tap(BLIND, 80));
    if (step === 'choose') {
      await waitFor(() => expect(hook.result.current.held.view).not.toBeNull());
      await act(async () => {
        await hook.result.current.held.confirm();
      });
    }
    await waitFor(() => expect(calls('targets.review')).toHaveLength(1));
    await settle();
    expect(hook.result.current.held.view).toBeNull();
    expect(hook.result.current.refusals.get(BLIND.value)).toBeUndefined();
    expect(calls('targets.choose')).toHaveLength(step === 'choose' ? 1 : 0);
  });

  it('only says a held control while no review is drawn, and opens nothing later', async () => {
    const { hook, calls } = stand({ drawn: false });
    act(() => hook.result.current.control.tap(BLIND, 80));
    await waitFor(() => expect(hook.result.current.refusals.get(BLIND.value)).toBe('held'));
    hook.rerender({ drawn: true });
    await settle();
    expect(calls('targets.review')).toHaveLength(0);
    expect(hook.result.current.held.view).toBeNull();
  });
});

describe('a control whose answer was lost', () => {
  it('is never sent again by itself: the value says so and the pages read what Home has', async () => {
    for (const lose of [
      () => Promise.reject(new Error('the answer was lost on the way')),
      () => Promise.reject(new HomeBoxV2Error({ code: 'unreachable', since: HELD.at } as never)),
    ]) {
      const { hook, calls, qc } = stand({ control: lose });
      const overview = homeBoxQueryKey('overview');
      qc.setQueryData(overview, { values: [] });
      act(() => hook.result.current.control.tap(BLIND, 80));
      await waitFor(() => expect(hook.result.current.refusals.get(BLIND.value)).toBe('no_answer'));
      await settle();
      expect(calls('control')).toHaveLength(1);
      expect(qc.getQueryState(overview)?.isInvalidated).toBe(true);
      expect(calls('targets.review')).toHaveLength(0);
    }
  });
});

describe('a dashboard’s and a favourite’s tap', () => {
  it('offer Home’s review for one value, and the tap says nothing more', async () => {
    const { hook, calls } = stand();
    await act(() =>
      hook.result.current.dash.act('blind', { kind: 'control', target: BLIND_ON_DASH, value: 80 }),
    );
    await waitFor(() => expect(hook.result.current.held.view).not.toBeNull());
    expect(hook.result.current.dash.press).toBeNull();
    act(() => hook.result.current.held.cancel());

    await act(() =>
      hook.result.current.fav.act({
        key: 'fav-blind',
        action: { kind: 'control', device: 'living-blind', control: 'position', value: 80 },
      }),
    );
    await waitFor(() => expect(hook.result.current.held.view).not.toBeNull());
    expect(hook.result.current.fav.press).toBeNull();
    act(() => hook.result.current.held.cancel());
    expect(calls('targets.review')).toHaveLength(2);
    expect(calls('control')).toHaveLength(2);
    expect(calls('targets.choose')).toHaveLength(0);
  });

  it.each(['same', 'channel', 'intent'])(
    'checks the %s before reporting an uncertain held choice',
    async (which) => {
      const { hook, calls } = stand({
        choose: async ({ request }) => ({
          status: 'accepted',
          request,
          target: HELD.target,
          revision: HELD.revision + 1,
          hold: null,
          decision: {
            request,
            at: HELD.at,
            reason: 'manual',
            requested: { action: 'position', value: which === 'intent' ? 45 : 80 },
            result: {
              kind: 'chosen',
              chosen: { action: 'position', value: 80 },
              channel: which === 'channel' ? 'other.position' : BLIND.value,
              feedback: { status: 'not_confirmed' },
            },
          },
        }),
      });
      await act(() =>
        hook.result.current.dash.act('blind', { kind: 'control', target: BLIND_ON_DASH, value: 80 }),
      );
      await waitFor(() => expect(hook.result.current.held.view).not.toBeNull());
      await act(async () => {
        expect(await hook.result.current.held.confirm()).toBe(which === 'same' ? 'not_confirmed' : 'lost');
      });
      expect(hook.result.current.dash.press).toEqual({ key: 'blind', state: 'not_confirmed' });
      expect(hook.result.current.refusals.get(BLIND.value)).toEqual(
        which === 'same'
          ? {
              code: 'not_confirmed',
              request: calls('targets.choose')[0]?.input.request,
              value: BLIND.value,
              sentAt: HELD.at,
            }
          : 'no_answer',
      );
      expect(calls('targets.choose')).toHaveLength(1);
      expect(calls('control')).toHaveLength(1);
    },
  );

  it('keeps the warning when another dashboard command is refused in the same tap', async () => {
    const { hook, calls } = stand({
      control: ({ device, request }) => {
        if (device === BLIND_ON_DASH.device)
          throw new HomeBoxV2Error({
            code: 'not_confirmed',
            request: String(request),
            value: BLIND.value,
            sentAt: HELD.at,
          });
        throw new HomeBoxV2Error({ code: 'not_allowed', need: 'member' });
      },
    });
    await act(() =>
      hook.result.current.dash.act('all', {
        kind: 'controls',
        targets: [
          { target: LAMP_ON_DASH, value: true },
          { target: BLIND_ON_DASH, value: 80 },
        ],
      }),
    );
    expect(hook.result.current.dash.press).toEqual({ key: 'all', state: 'not_confirmed' });
    expect(calls('control')).toHaveLength(2);
    expect(calls('targets.review')).toHaveLength(0);
  });

  it('never asks a review for several values at once, and sends each once', async () => {
    const { hook, calls } = stand();
    await act(() =>
      hook.result.current.dash.act('all', {
        kind: 'controls',
        targets: [
          { target: BLIND_ON_DASH, value: 80 },
          { target: LAMP_ON_DASH, value: true },
        ],
      }),
    );
    await settle();
    expect(hook.result.current.dash.press).toMatchObject({
      key: 'all',
      state: 'failed',
      error: { code: 'held' },
    });
    expect(hook.result.current.refusals.get(BLIND.value)).toBe('held');
    expect(hook.result.current.refusals.get('living-lamp.on')).toBe('held');
    expect(calls('targets.review')).toHaveLength(0);
    expect(hook.result.current.held.view).toBeNull();
    expect(calls('control')).toHaveLength(2);
  });
});

describe('an open review', () => {
  const w = homeRoomWords('en');
  const inMinutes = (n: number) => w.end.fromNow.replace('{left}', w.end.left(n, { count: n }));
  const later = (minutes: number) => new Date(Date.parse(HELD.at) + minutes * 60_000).toISOString();
  /** A review while Home's clock isn't set: it proposes 15 minutes and expires 20 minutes after Home held the tap. */
  const counting = () =>
    stand({
      held: { clock: 'untrusted' },
      review: (asked) => ({
        status: 'review',
        review: `rv-${asked.request}`,
        request: asked,
        expires: later(20),
        current: null,
        proposed: { kind: 'timer', at: later(15) },
        confirm: true,
      }),
    });
  // This phone's clocks as the tests drive them: `Date` is its wall clock, which a person or a correction can step, and
  // `performance` its steady clock of time passed.
  const phoneClocks = () =>
    vi.useFakeTimers({
      toFake: ['Date', 'performance', 'setInterval', 'clearInterval'],
      shouldAdvanceTime: true,
    });
  const HOUR = 3_600_000;

  it('counts its time left down while it shows, on any screen, while Home’s clock isn’t set', async () => {
    phoneClocks();
    try {
      const { hook, calls } = counting();
      act(() => hook.result.current.control.tap(BLIND, 80));
      await waitFor(() => expect(hook.result.current.held.view).not.toBeNull());
      expect(hook.result.current.held.view?.proposed).toBe(inMinutes(15));
      // The screen's own options stay the same: the review moves on by itself.
      act(() => vi.advanceTimersByTime(61_000));
      expect(hook.result.current.held.view?.proposed).toBe(inMinutes(14));
      expect(hook.result.current.held.view?.expired).toBe(false);
      act(() => vi.advanceTimersByTime(19 * 60_000));
      expect(hook.result.current.held.view?.expired).toBe(true);
      // Past its expiry Confirm sends nothing: the next tap asks again.
      let outcome = '';
      await act(async () => {
        outcome = await hook.result.current.held.confirm();
      });
      expect(outcome).toBe('refused');
      expect(calls('targets.choose')).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    ['forward', HOUR],
    ['back', -HOUR],
  ])('counts only time passed when this phone’s clock steps %s while it shows', async (_, step) => {
    phoneClocks();
    try {
      const { hook } = counting();
      act(() => hook.result.current.control.tap(BLIND, 80));
      await waitFor(() => expect(hook.result.current.held.view).not.toBeNull());
      act(() => vi.setSystemTime(Date.now() + step));
      act(() => vi.advanceTimersByTime(61_000));
      expect(hook.result.current.held.view?.proposed).toBe(inMinutes(14));
      expect(hook.result.current.held.view?.hint).toBe('Your choice pauses routines for it for 14 minutes.');
      expect(hook.result.current.held.view?.expired).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('still sends the choice the person confirms before it expires, after this phone’s clock stepped forward', async () => {
    phoneClocks();
    try {
      const { hook, calls } = counting();
      act(() => hook.result.current.control.tap(BLIND, 80));
      await waitFor(() => expect(hook.result.current.held.view).not.toBeNull());
      act(() => vi.setSystemTime(Date.now() + HOUR));
      act(() => vi.advanceTimersByTime(10 * 60_000));
      let outcome = '';
      await act(async () => {
        outcome = await hook.result.current.held.confirm();
      });
      expect(outcome).toBe('accepted');
      expect(calls('targets.choose')).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('expires on time passed after this phone’s clock stepped back, and Confirm then sends nothing', async () => {
    phoneClocks();
    try {
      const { hook, calls } = counting();
      act(() => hook.result.current.control.tap(BLIND, 80));
      await waitFor(() => expect(hook.result.current.held.view).not.toBeNull());
      act(() => vi.setSystemTime(Date.now() - HOUR));
      act(() => vi.advanceTimersByTime(20 * 60_000));
      expect(hook.result.current.held.view?.expired).toBe(true);
      let outcome = '';
      await act(async () => {
        outcome = await hook.result.current.held.confirm();
      });
      expect(outcome).toBe('refused');
      expect(calls('targets.choose')).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
