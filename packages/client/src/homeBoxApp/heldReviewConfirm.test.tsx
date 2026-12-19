// @vitest-environment jsdom
/**
 * An Ask me connector setting Home's engine asks the person to confirm (Home API 2.46, `confirm_control`): a lamp's
 * colour temperature or colour, a thermostat's set point, a blind's move. Nothing was sent. Only the newest single
 * press whose answer names exactly its value, request and setting shows the held control's review, in the session it
 * was asked in. Only Confirm sends `control` once, as `confirmControlInput` makes it (Home's `nextRequest` and
 * `connectorReview`), and only Home's answer to that very control counts. Cancel, expiry, a newer press, another
 * session or a lost answer send nothing more; several values at once never ask.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ConfirmControlError, HomeError } from '@whombat/home-api/v2';
import { createElement, type ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { HomeControlTarget } from '../homeBox/control';
import { useHomeControl, useHomeControlRefusals } from '../homeBox/react';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import { type HomeAppApi, homeSessionApi } from './api';
import { useHomeDashboardAct } from './dashboardsReact';
import { type ConfirmControl, confirmControlView } from './heldReview';
import { useHeldReview } from './heldReviewReact';
import { useHomeFavouriteAct } from './quickAccessReact';
import { makeHomeBoxQueryClient } from './reactBase';

const O = { locale: 'en', timeZone: 'Europe/Amsterdam' };
const REVIEW = 'bddee5b1-b0f2-4c57-ba74-3bfabc082de7';
const AT = '2026-12-19T13:42:00Z';
const LAMP: HomeControlTarget = {
  device: 'reading-lamp' as HomeControlTarget['device'],
  control: 'colour-temp',
  value: 'reading-lamp.colour-temp' as HomeControlTarget['value'],
  range: { kind: 'number', min: 2200, max: 6500, step: 50, unit: 'K' },
};
const NAMES: Record<string, string> = { 'reading-lamp': 'Reading lamp', 'garden-blind': 'Garden blind' };
const SETTINGS: Record<string, string> = { 'colour-temp': 'Colour temperature', move: 'Move' };

type Input = Record<string, unknown>;

/** Home's `confirm_control` answer to the very control it got: its value, its request and its exact setting. */
function confirmFor(input: Input, over: Partial<ConfirmControlError> = {}): ConfirmControlError {
  return {
    code: 'confirm_control',
    value: `${input.device}.${input.control}`,
    request: input.request as string,
    name: NAMES[input.device as string] ?? 'Device',
    setting: SETTINGS[input.control as string] ?? 'Setting',
    range: LAMP.range,
    set: input.value as number,
    at: AT,
    expires: new Date(Date.parse(AT) + 30_000).toISOString(),
    review: REVIEW,
    nextRequest: `${input.request as string}_ok`,
    ...over,
  } as ConfirmControlError;
}

function stand({
  confirm,
  firstError,
  confirmed,
  drawn = true,
}: {
  /** Return this error instead of offering a confirmation. */
  firstError?: HomeError | ((input: Input) => HomeError);
  /** Change part of Home's confirmation, such as the request, setting, range or expiry. */
  confirm?: (input: Input) => Partial<ConfirmControlError>;
  /** How Home answers the confirmed control. */
  confirmed?: (input: Input) => Promise<unknown>;
  drawn?: boolean;
} = {}) {
  const sent: { call: string; input: Input }[] = [];
  let session = 1;
  const app: HomeAppApi = {
    reviewSession() {
      const current = session;
      return () => current === session;
    },
    call: (async (call: string, input: Input) => {
      sent.push({ call, input });
      if (call !== 'control') throw new Error(`unexpected ${call}`);
      if ('connectorReview' in input) {
        if (confirmed) return confirmed(input);
        return {
          request: input.request,
          value: `${input.device}.${input.control}`,
          outcome: 'confirmed',
          reading: null,
          at: AT,
          again: false,
        };
      }
      throw new HomeBoxV2Error(
        typeof firstError === 'function'
          ? firstError(input)
          : (firstError ?? confirmFor(input, confirm?.(input))),
      );
    }) as HomeAppApi['call'],
  };
  const box = homeSessionApi({
    app,
    status: () => {
      throw new Error('unexpected status');
    },
  });
  const qc = makeHomeBoxQueryClient();
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client: qc }, children);
  const hook = renderHook(
    ({ drawn }: { drawn: boolean }) => ({
      control: useHomeControl(box, 'Sam'),
      refusals: useHomeControlRefusals(),
      dash: useHomeDashboardAct(app),
      fav: useHomeFavouriteAct(app),
      held: useHeldReview(app, O, drawn),
    }),
    { wrapper, initialProps: { drawn } },
  );
  const calls = () => sent.filter((s) => s.call === 'control');
  const confirmedCalls = () => calls().filter((s) => 'connectorReview' in s.input);
  return {
    hook,
    calls,
    confirmedCalls,
    qc,
    leave: () => {
      session += 1;
    },
  };
}

const settle = () => act(() => new Promise<void>((done) => setTimeout(done, 20)));

describe('an Ask me connector setting', () => {
  it('shows the exact setting and sends Home’s confirmed control once, only on Confirm', async () => {
    const { hook, calls, confirmedCalls } = stand();
    act(() => hook.result.current.control.tap(LAMP, 3000));
    await waitFor(() => expect(hook.result.current.held.view).not.toBeNull());
    expect(calls()).toHaveLength(1);
    expect(hook.result.current.refusals.get(LAMP.value)).toBe('ask');
    expect(hook.result.current.held.view).toMatchObject({
      title: 'Change · Reading lamp',
      confirm: 'Change',
      action: 'connector',
      expired: false,
      rows: [
        ['Setting', 'Colour temperature'],
        ['Your choice', '3000 K'],
      ],
    });
    // It names no end and no other choice: the confirmation only allows this setting.
    expect(JSON.stringify(hook.result.current.held.view)).not.toMatch(/resume|replace it|until|minute/i);
    const first = calls()[0]?.input.request as string;

    let outcomes: string[] = [];
    await act(async () => {
      outcomes = await Promise.all([hook.result.current.held.confirm(), hook.result.current.held.confirm()]);
    });
    expect(outcomes).toEqual(['accepted', 'accepted']);
    expect(confirmedCalls().map((c) => c.input)).toEqual([
      {
        device: 'reading-lamp',
        control: 'colour-temp',
        value: 3000,
        request: `${first}_ok`,
        connectorReview: REVIEW,
      },
    ]);
    expect(hook.result.current.held.view).toBeNull();
    expect(hook.result.current.refusals.has(LAMP.value)).toBe(false);
    await settle();
    expect(calls()).toHaveLength(2);
  });

  it.each([
    ['another setting', () => ({ set: 3050 }), 'ask'],
    ['another request', () => ({ request: 'wSomeoneElse01' }), 'failed'],
    ['another value', () => ({ value: 'reading-lamp.colour' }), 'failed'],
    ['a review longer than 30 seconds', () => ({ expires: '2026-12-19T13:43:00Z' }), 'failed'],
    [
      'a next request equal to the press',
      (input: Input) => ({ nextRequest: input.request as string }),
      'failed',
    ],
  ] as const)('opens nothing for an answer with %s', async (_, over, said) => {
    const { hook, calls } = stand({ confirm: over });
    act(() => hook.result.current.control.tap(LAMP, 3000));
    await waitFor(() => expect(hook.result.current.refusals.get(LAMP.value)).toBe(said));
    await settle();
    expect(hook.result.current.held.view).toBeNull();
    expect(calls()).toHaveLength(1);
  });

  it('leaves the setting as it is on Cancel, and nothing opens or sends later', async () => {
    const { hook, calls } = stand();
    act(() => hook.result.current.control.tap(LAMP, 3000));
    await waitFor(() => expect(hook.result.current.held.view).not.toBeNull());
    const confirm = hook.result.current.held.confirm;
    act(() => hook.result.current.held.cancel());
    expect(hook.result.current.held.view).toBeNull();
    expect(hook.result.current.refusals.get(LAMP.value)).toBe('ask');
    await act(async () => {
      await confirm();
    });
    await settle();
    expect(hook.result.current.held.view).toBeNull();
    expect(calls()).toHaveLength(1);
  });

  it('hides a cancelled setting’s notice as soon as the session changes, even with no review open', async () => {
    const { hook, leave, calls } = stand();
    act(() => hook.result.current.control.tap(LAMP, 3000));
    await waitFor(() => expect(hook.result.current.held.view).not.toBeNull());
    act(() => hook.result.current.held.cancel());
    expect(hook.result.current.held.view).toBeNull();
    expect(hook.result.current.refusals.get(LAMP.value)).toBe('ask');
    leave();
    hook.rerender({ drawn: true });
    expect(hook.result.current.refusals.has(LAMP.value)).toBe(false);
    expect(calls()).toHaveLength(1);
  });

  it('closes an older press’s review unsent on a newer press, and only the newer one’s Confirm sends', async () => {
    const { hook, calls, confirmedCalls } = stand();
    act(() => hook.result.current.control.tap(LAMP, 3000));
    await waitFor(() => expect(hook.result.current.held.view).not.toBeNull());
    const older = hook.result.current.held.confirm;
    act(() => hook.result.current.control.tap(LAMP, 3500));
    await waitFor(() => expect(hook.result.current.held.view?.rows?.[1]?.[1]).toBe('3500 K'));
    let outcome = '';
    await act(async () => {
      outcome = await older();
    });
    expect(outcome).toBe('refused');
    expect(confirmedCalls()).toHaveLength(0);
    await act(async () => {
      outcome = await hook.result.current.held.confirm();
    });
    expect(outcome).toBe('accepted');
    const newer = calls()[1]?.input.request as string;
    expect(confirmedCalls().map((c) => [c.input.value, c.input.request])).toEqual([[3500, `${newer}_ok`]]);
  });

  it.each(['control', 'dashboard', 'favourite'])(
    'drops a late first answer after a session change on %s',
    async (where) => {
      const { hook, calls, leave } = stand();
      await act(async () => {
        const action = { kind: 'control' as const, device: LAMP.device, control: LAMP.control, value: 3000 };
        const pending =
          where === 'control'
            ? hook.result.current.control.tap(LAMP, 3000)
            : where === 'dashboard'
              ? hook.result.current.dash.act('lamp', { kind: 'control', target: LAMP, value: 3000 })
              : hook.result.current.fav.act({ key: 'lamp', action });
        expect(calls()).toHaveLength(1);
        leave();
        await pending;
      });
      expect(hook.result.current.held.view).toBeNull();
      expect(hook.result.current.refusals.get(LAMP.value)).toBeUndefined();
      expect(hook.result.current.dash.press).toBeNull();
      expect(hook.result.current.fav.press).toBeNull();
      expect(calls()).toHaveLength(1);
    },
  );

  it('hides an open setting on the first render after its sealed session changes', async () => {
    const { hook, confirmedCalls, leave } = stand();
    act(() => hook.result.current.control.tap(LAMP, 3000));
    await waitFor(() => expect(hook.result.current.held.view).not.toBeNull());
    const previous = hook.result.current.held.confirm;
    leave();
    hook.rerender({ drawn: true });
    expect(hook.result.current.held.view).toBeNull();
    await act(async () => {
      await previous();
    });
    expect(confirmedCalls()).toHaveLength(0);
  });

  it('sends nothing once the session changed under the review', async () => {
    const { hook, confirmedCalls, leave } = stand();
    act(() => hook.result.current.control.tap(LAMP, 3000));
    await waitFor(() => expect(hook.result.current.held.view).not.toBeNull());
    leave();
    let outcome = '';
    await act(async () => {
      outcome = await hook.result.current.held.confirm();
    });
    expect(outcome).toBe('refused');
    expect(confirmedCalls()).toHaveLength(0);
    expect(hook.result.current.held.view).toBeNull();
    expect(hook.result.current.refusals.get(LAMP.value)).toBeUndefined();
  });

  it('leaves no message from an earlier session when a confirmed setting gets a late refusal', async () => {
    const { hook, confirmedCalls, leave } = stand({
      confirmed: async () => {
        leave();
        throw new HomeBoxV2Error({ code: 'expired' });
      },
    });
    act(() => hook.result.current.control.tap(LAMP, 3000));
    await waitFor(() => expect(hook.result.current.held.view).not.toBeNull());
    await act(async () => {
      await hook.result.current.held.confirm();
    });
    expect(confirmedCalls()).toHaveLength(1);
    expect(hook.result.current.refusals.get(LAMP.value)).toBeUndefined();
  });

  it('reports an existing hold without opening a connector setting review', async () => {
    const { hook, calls } = stand({
      firstError: { code: 'not_controllable', why: 'held', value: LAMP.value },
    });
    act(() => hook.result.current.control.tap(LAMP, 3000));
    await waitFor(() => expect(hook.result.current.refusals.get(LAMP.value)).toBe('held'));
    expect(hook.result.current.held.view).toBeNull();
    expect(calls()).toHaveLength(1);
  });

  it.each(['same', 'another request', 'another value'])(
    'reports an unconfirmed send without a retry prompt and checks the reply (%s)',
    async (which) => {
      const { hook, confirmedCalls } = stand({
        confirmed: async (input) => {
          throw new HomeBoxV2Error({
            code: 'not_confirmed',
            request: which === 'another request' ? 'wSomeoneElse01' : (input.request as string),
            value: which === 'another value' ? 'reading-lamp.colour' : LAMP.value,
            sentAt: AT,
          });
        },
      });
      act(() => hook.result.current.control.tap(LAMP, 3000));
      await waitFor(() => expect(hook.result.current.held.view).not.toBeNull());
      let outcome = '';
      await act(async () => {
        outcome = await hook.result.current.held.confirm();
      });
      expect(outcome).toBe(which === 'same' ? 'not_confirmed' : 'lost');
      expect(hook.result.current.held.view).toBeNull();
      expect(hook.result.current.refusals.get(LAMP.value)).toEqual(
        which === 'same'
          ? {
              code: 'not_confirmed',
              request: confirmedCalls()[0]?.input.request,
              value: LAMP.value,
              sentAt: AT,
            }
          : 'no_answer',
      );
      await settle();
      expect(confirmedCalls()).toHaveLength(1);
    },
  );

  it('never takes a lost answer as done, and never sends again', async () => {
    const { hook, calls } = stand({ confirmed: () => Promise.reject(new Error('session dropped')) });
    act(() => hook.result.current.control.tap(LAMP, 3000));
    await waitFor(() => expect(hook.result.current.held.view).not.toBeNull());
    let outcome = '';
    await act(async () => {
      outcome = await hook.result.current.held.confirm();
    });
    expect(outcome).toBe('lost');
    expect(hook.result.current.refusals.get(LAMP.value)).toBe('no_answer');
    await settle();
    expect(calls()).toHaveLength(2);
  });

  it('takes an answer to another control as no answer', async () => {
    const { hook } = stand({
      confirmed: async (input) => ({
        request: 'wSomeoneElse01',
        value: `${input.device}.${input.control}`,
        outcome: 'confirmed',
        reading: null,
        at: AT,
        again: false,
      }),
    });
    act(() => hook.result.current.control.tap(LAMP, 3000));
    await waitFor(() => expect(hook.result.current.held.view).not.toBeNull());
    let outcome = '';
    await act(async () => {
      outcome = await hook.result.current.held.confirm();
    });
    expect(outcome).toBe('lost');
    expect(hook.result.current.refusals.get(LAMP.value)).toBe('no_answer');
  });

  it('closes unsent when it expires on time passed, whatever this phone’s clock does', async () => {
    vi.useFakeTimers({
      toFake: ['Date', 'performance', 'setInterval', 'clearInterval'],
      shouldAdvanceTime: true,
    });
    try {
      const { hook, confirmedCalls } = stand();
      act(() => hook.result.current.control.tap(LAMP, 3000));
      await waitFor(() => expect(hook.result.current.held.view).not.toBeNull());
      const confirm = hook.result.current.held.confirm;
      act(() => vi.setSystemTime(Date.now() - 3_600_000));
      act(() => vi.advanceTimersByTime(20_000));
      expect(hook.result.current.held.view?.expired).toBe(false);
      act(() => vi.advanceTimersByTime(11_000));
      expect(hook.result.current.held.view).toBeNull();
      expect(hook.result.current.refusals.get(LAMP.value)).toBe('ask');
      await act(async () => {
        await confirm();
      });
      expect(confirmedCalls()).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('only says it while no review is drawn, and opens nothing later', async () => {
    const { hook, calls } = stand({ drawn: false });
    act(() => hook.result.current.control.tap(LAMP, 3000));
    await waitFor(() => expect(hook.result.current.refusals.get(LAMP.value)).toBe('ask'));
    hook.rerender({ drawn: true });
    await settle();
    expect(hook.result.current.held.view).toBeNull();
    expect(calls()).toHaveLength(1);
  });

  it.each([
    ['dash', false],
    ['dash', true],
    ['fav', false],
    ['fav', true],
  ] as const)('shows an uncertain write on its own %s tile (reviewed %s)', async (where, reviewed) => {
    const uncertain = (input: Input): HomeError => ({
      code: 'not_confirmed',
      request: input.request as string,
      value: LAMP.value,
      sentAt: AT,
    });

    const { hook, calls, qc, leave } = stand(
      reviewed
        ? {
            confirmed: async (input) => {
              throw new HomeBoxV2Error(uncertain(input));
            },
          }
        : { firstError: uncertain },
    );
    const readAgain = vi.spyOn(qc, 'invalidateQueries');
    await act(async () => {
      if (where === 'dash')
        await hook.result.current.dash.act('lamp', { kind: 'control', target: LAMP, value: 3000 });
      else
        await hook.result.current.fav.act({
          key: 'lamp',
          action: { kind: 'control', device: LAMP.device, control: LAMP.control, value: 3000 },
        });
    });
    if (reviewed) {
      await waitFor(() => expect(hook.result.current.held.view).not.toBeNull());
      expect(hook.result.current[where].press).toBeNull();
      await act(async () => {
        await hook.result.current.held.confirm();
      });
    }
    const notice = hook.result.current[where].press;
    expect(notice).toEqual({ key: 'lamp', state: 'not_confirmed' });
    expect(hook.result.current[where === 'dash' ? 'fav' : 'dash'].press).toBeNull();
    expect(hook.result.current.refusals.get(LAMP.value)).toEqual(uncertain(calls().at(-1)?.input ?? {}));
    expect(readAgain).toHaveBeenCalled();
    hook.rerender({ drawn: true });
    expect(hook.result.current[where].press).toBe(notice);
    leave();
    hook.rerender({ drawn: true });
    expect(hook.result.current[where].press).toBeNull();
    expect(calls()).toHaveLength(reviewed ? 2 : 1);
    hook.unmount();
  });

  it.each(['request', 'value'])(
    'treats a different %s on a direct uncertain reply as a lost answer',
    async (which) => {
      const { hook, qc, calls } = stand({
        firstError: (input) => ({
          code: 'not_confirmed',
          request: which === 'request' ? 'wOtherRequest' : (input.request as string),
          value: which === 'value' ? 'reading-lamp.colour' : LAMP.value,
          sentAt: AT,
        }),
      });
      const readAgain = vi.spyOn(qc, 'invalidateQueries');
      act(() => hook.result.current.control.tap(LAMP, 3000));
      await waitFor(() => expect(hook.result.current.refusals.get(LAMP.value)).toBe('no_answer'));
      expect(readAgain).toHaveBeenCalled();
      expect(calls()).toHaveLength(1);
    },
  );

  it('forgets a tile warning after 20 seconds of elapsed time despite a change to the phone clock', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout'] });
    try {
      const { hook } = stand({
        firstError: (input) => ({
          code: 'not_confirmed',
          request: input.request as string,
          value: LAMP.value,
          sentAt: AT,
        }),
      });
      await act(async () => {
        await hook.result.current.dash.act('lamp', { kind: 'control', target: LAMP, value: 3000 });
      });
      expect(hook.result.current.dash.press?.state).toBe('not_confirmed');
      vi.setSystemTime(Date.now() - 3_600_000);
      act(() => vi.advanceTimersByTime(20_000));
      expect(hook.result.current.dash.press).toBeNull();
      hook.unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it('never asks for several values at once', async () => {
    const { hook, calls } = stand();
    const other = { device: 'garden-lamp', control: 'colour-temp', value: 'garden-lamp.colour-temp' };
    await act(async () => {
      await hook.result.current.dash.act('both', {
        kind: 'controls',
        targets: [
          { target: { device: 'reading-lamp', control: 'colour-temp', value: LAMP.value }, value: 3000 },
          { target: other, value: 2700 },
        ],
      });
    });
    await settle();
    expect(hook.result.current.held.view).toBeNull();
    expect(calls()).toHaveLength(2);
  });
});

describe('a connector review in words', () => {
  const at = (set: ConfirmControlError['set'], range: ConfirmControlError['range']): ConfirmControl => ({
    confirm: confirmFor(
      { device: 'reading-lamp', control: 'colour-temp', value: set, request: 'wPress00001' },
      { range, set },
    ),
    receivedAt: 1_000,
  });
  const view = (c: ConfirmControl, locale = 'en', now = 1_000) =>
    confirmControlView(c, { ...O, locale }, now);
  const choice = (c: ConfirmControl, locale = 'en') => view(c, locale)?.rows?.[1]?.[1];

  it('names every number exactly, with its unit, in English and Dutch', () => {
    const temp = at(21.25, { kind: 'number', min: 5, max: 30, step: 0.25, unit: '°C' });
    expect(choice(temp)).toBe('21.25 °C');
    expect(choice(temp, 'nl')).toBe('21,25 °C');
    expect(choice(at(21, { kind: 'number', min: 5, max: 30, step: 0.5, unit: '°C' }), 'nl')).toBe('21,0 °C');
    expect(choice(at(3000, LAMP.range))).toBe('3000 K');
    expect(view(at(3000, LAMP.range), 'nl')).toMatchObject({
      title: 'Wijzigen · Reading lamp',
      rows: [
        ['Instelling', 'Colour temperature'],
        ['Je keuze', '3000 K'],
      ],
    });
  });

  it('names both parts of a colour', () => {
    const colour = at({ hue: 30.5, saturation: 80 }, { kind: 'colour' });
    expect(choice(colour)).toBe('Hue 30.5° · saturation 80 %');
    expect(choice(colour, 'nl')).toBe('Tint 30,5° · verzadiging 80 %');
  });

  it('names a blind’s move and a switch’s state as their own words', () => {
    const move: ConfirmControlError['range'] = { kind: 'state', states: ['open', 'close', 'stop'] };
    expect(choice(at('close', move))).toBe('Close');
    expect(choice(at('close', move), 'nl')).toBe('Sluiten');
    expect(view(at('stop', move))?.title).toBe('Stop · Reading lamp');
    expect(view(at(true, { kind: 'on' }))?.confirm).toBe('Turn on');
    expect(choice(at(true, { kind: 'on' }))).toBe('On');
    expect(choice(at(false, { kind: 'open' }), 'nl')).toBe('Dicht');
  });

  it('expires on Home’s clock as time passed here, and shows nothing it can’t name', () => {
    expect(view(at(3000, LAMP.range), 'en', 30_999)?.expired).toBe(false);
    expect(view(at(3000, LAMP.range), 'en', 31_000)?.expired).toBe(true);
    expect(view(at(true, LAMP.range))).toBeNull();
  });
});
