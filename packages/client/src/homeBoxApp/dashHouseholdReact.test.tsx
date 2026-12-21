// @vitest-environment jsdom
/**
 * The household board in React: a Home box below 2.39 is asked nothing, a change is sent once with the week the cards
 * read and its answer replaces the board, and a refusal is said on the card. Facts, not sentences.
 */
import { notifyManager, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { DASHBOARD_PLANNER_BOARD } from '@whombat/home-api/v2/examples';
import { createElement, type ReactNode } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import { dashHouseholdWords } from '../i18n/messages/dashHousehold';
import type { HomeAppApi } from './api';
import { useDashHousehold } from './dashHouseholdReact';
import { makeHomeBoxQueryClient } from './react';

// Start in the fixture's week so a calendar rollover cannot add a week-correction read.
const O = { locale: 'en', timeZone: 'Europe/Amsterdam', now: new Date(DASHBOARD_PLANNER_BOARD.now) } as const;
const ID = DASHBOARD_PLANNER_BOARD.dashboard;

function setup(minor: number, answer: (input: Record<string, unknown>) => unknown) {
  const calls: Record<string, unknown>[] = [];
  const app = {
    call: (async (_call: string, input: Record<string, unknown>) => {
      calls.push(input);
      return answer(input);
    }) as HomeAppApi['call'],
  };
  const place = {
    app,
    box: 'box',
    version: { major: 2, minor },
    role: 'owner' as const,
    route: 'local' as const,
    connected: true,
    person: DASHBOARD_PLANNER_BOARD.people[0].id,
    session: 's',
  };
  const qc = makeHomeBoxQueryClient();
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client: qc }, children);
  const hook = renderHook(() => useDashHousehold(place as never, ID, O), { wrapper });
  return { hook, calls };
}

describe('the household board in React', () => {
  afterEach(async () => {
    // A refusal refetches the board. Finish its queued notifications before jsdom closes.
    await act(() => new Promise<void>((resolve) => notifyManager.schedule(resolve)));
    cleanup();
  });

  it('asks a Home box below 2.39 nothing', () => {
    const { hook, calls } = setup(38, () => DASHBOARD_PLANNER_BOARD);
    expect(hook.result.current.state).toBe('older');
    expect(calls).toHaveLength(0);
  });

  it('hides cached plans and stops changes if access is revoked', async () => {
    let allowed = true;
    const { hook } = setup(39, () => {
      if (!allowed) throw new HomeBoxV2Error({ code: 'not_found', what: 'dashboard' });
      return DASHBOARD_PLANNER_BOARD;
    });
    await waitFor(() => expect(hook.result.current.live).toBe(true));
    allowed = false;
    act(() => hook.result.current.readAgain());
    await waitFor(() => expect(hook.result.current.state).toBe('failed'));
    expect(hook.result.current.read).toBeNull();
    expect(hook.result.current.live).toBe(false);
  });

  it('sends a change once, for the week it reads, and shows the answer', async () => {
    const ticked = { ...DASHBOARD_PLANNER_BOARD, revision: 13 };
    const { hook, calls } = setup(39, (input) => (input.op === 'read' ? DASHBOARD_PLANNER_BOARD : ticked));
    await waitFor(() => expect(hook.result.current.state).toBe('shown'));
    const read = calls.at(-1);
    expect(read).toMatchObject({ op: 'read', dashboard: ID, days: 7 });
    let sent = false;
    await act(async () => {
      sent = await hook.result.current.send({ op: 'item.done', item: 'hi_breadaaaaaaaaaaa', done: true });
    });
    expect(sent).toBe(true);
    expect(calls.filter((c) => c.op === 'item.done')).toHaveLength(1);
    expect(calls.at(-1)).toMatchObject({ dashboard: ID, from: read?.from, days: 7 });
    expect(hook.result.current.read?.board.revision).toBe(13);
  });

  it('says a refusal on the card', async () => {
    const { hook, calls } = setup(39, (input) => {
      if (input.op === 'read') return DASHBOARD_PLANNER_BOARD;
      throw new HomeBoxV2Error({ code: 'full', what: 'dashboards' });
    });
    await waitFor(() => expect(hook.result.current.state).toBe('shown'));
    await act(async () => {
      await hook.result.current.send({ op: 'timer.add', name: 'Tea', seconds: 60 });
    });
    await waitFor(() => expect(calls.map((call) => call.op)).toEqual(['read', 'timer.add', 'read']));
    expect(hook.result.current.notice).toEqual({ text: dashHouseholdWords('en').refused.full, alert: true });
  });
});
