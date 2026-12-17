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
import { describe, expect, it } from 'vitest';
import { dashRoutinesWords } from '../i18n/messages/dashRoutines';
import type { HomeAppApi } from './api';
import { type DashRoutinesPlace, useDashHolds } from './dashRoutinesReact';
import { makeHomeBoxQueryClient } from './react';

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
) {
  const calls: { call: string; input: unknown }[] = [];
  const app = {
    call: (async (call: string, input: unknown) => {
      calls.push({ call, input });
      if (call === 'targets') return targetsNow();
      if (call === 'targets.review') return review(input as never);
      if (call === 'targets.choose') {
        const i = input as { request: string };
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
  const hook = renderHook(() => useDashHolds(place, O), { wrapper });
  const chosen = () => calls.filter((c) => c.call === 'targets.choose');
  return { hook, calls, chosen };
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
