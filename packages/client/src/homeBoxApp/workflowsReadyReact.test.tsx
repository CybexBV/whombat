// @vitest-environment jsdom
/**
 * Checks, real use and pausing in React (Home API 2.57, 2.58): an open walkthrough is watched and moves on by itself; an
 * answer that doesn't fit the contract is never shown; a lost answer is never sent again; the report holds every result;
 * and a pause asks first only while real water runs, stops it, waits until nothing runs, and otherwise pauses at once,
 * also when the Home box doesn't answer.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import type { HomeAppApi } from './api';
import { createFakeHomeApp } from './fake';
import { FAKE_CHECK_STEP_MS } from './fakeWorkflows/checks';
import { makeHomeBoxQueryClient } from './react';
import {
  useHomeWaterPause,
  useHomeWorkflowCheck,
  useHomeWorkflowChecks,
  useHomeWorkflowLive,
  useHomeWorkflowReport,
} from './workflowsReadyReact';

type Input = Record<string, unknown>;
type Call = (name: string, input: Input) => Promise<unknown>;

function wrapper() {
  const client = makeHomeBoxQueryClient();
  return ({ children }: { children: ReactNode }) => createElement(QueryClientProvider, { client }, children);
}
const apiOf = (call: Call): HomeAppApi => ({ call: call as HomeAppApi['call'] });
const demo = (o: Parameters<typeof createFakeHomeApp>[0] = {}) =>
  createFakeHomeApp(o).session.call as unknown as Call;
const WALK = { box: 'hb_fern', session: 'me', enabled: true };

describe('a walkthrough', () => {
  it('is watched while it is open, and is left without a result', async () => {
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const ask = vi.fn(demo());
    const api = apiOf(ask);
    const { result } = renderHook(() => useHomeWorkflowCheck(api, 'climate', WALK), {
      wrapper: wrapper(),
    });
    await act(() =>
      result.current.send({
        action: 'begin',
        kind: 'climate',
        revision: 1,
        check: 'valve_moves',
        item: { item: 'equipment', id: 'living-valve' },
        valueId: null,
        request: 'begin-living',
      }),
    );
    expect(result.current.walk?.steps[0]).toMatchObject({ state: 'now' });
    // Home sees the valve close: nobody pressed anything.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(FAKE_CHECK_STEP_MS);
    });
    expect(result.current.walk?.steps[0]?.state).toBe('made');
    await act(() => result.current.leave());
    expect(result.current.walk).toBeNull();
    expect(await ask('workflows.checks', { action: 'list', kind: 'climate' })).toMatchObject({ open: null });
    ask.mockClear();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(FAKE_CHECK_STEP_MS);
    });
    expect(ask).not.toHaveBeenCalled();
  });

  it('sends a lost begin only once and says that no answer came', async () => {
    const call = vi.fn(async () => {
      throw new Error('the line dropped');
    });
    const { result } = renderHook(() => useHomeWorkflowCheck(apiOf(call), 'water', WALK), {
      wrapper: wrapper(),
    });
    await act(() => result.current.resume('ws_livingvalveaaaaa'));
    expect(result.current.note.status).toBe('lost');
    expect(result.current.walk).toBeNull();
    expect(call).toHaveBeenCalledTimes(1);
  });
});

it('never shows a list or a state that doesn’t fit the contract', async () => {
  const odd = apiOf(async () => ({ status: 'live_state', canGoLive: true }));
  const { result } = renderHook(
    () => ({
      checks: useHomeWorkflowChecks(odd, 'climate', true),
      live: useHomeWorkflowLive(odd, 'climate', { box: 'hb_fern', enabled: true }),
    }),
    { wrapper: wrapper() },
  );
  await waitFor(() => expect(result.current.live.error && result.current.checks.error).toBeTruthy());
  expect(result.current.live.pages).toBeNull();
  expect(result.current.checks.pages).toBeNull();
});

it('gathers every result for the report', async () => {
  const { result } = renderHook(() => useHomeWorkflowReport(apiOf(demo()), 'climate'), {
    wrapper: wrapper(),
  });
  await act(async () => {
    await result.current.gather();
  });
  if (result.current.state.status !== 'ready') throw new Error(result.current.state.status);
  expect(result.current.state.name).toMatch(/^home-climate-checks-\d{4}-\d\d-\d\d\.json$/);
  expect(JSON.parse(result.current.state.text)).toMatchObject({
    whole: true,
    records: [{ verdict: 'passed' }],
  });
});

describe('pausing Home', () => {
  /** The made-up garden with its run made real, until it is told to stop. */
  function real(): { call: Call; stopped: () => boolean } {
    const ask = demo();
    let stopped = false;
    return {
      stopped: () => stopped,
      call: async (name, input) => {
        if (name === 'workflows.control') stopped = true;
        const out = (await ask(name, input)) as Input;
        return name === 'workflows' ? { ...out, live: { effects: 'real', outstanding: [] } } : out;
      },
    };
  }
  const hook = (call: Call, minor = 60) => {
    const pause = vi.fn();
    const { result } = renderHook(() => useHomeWaterPause(apiOf(call), minor, pause));
    return { pause, result };
  };

  it('asks nothing in a rehearsal, below 2.58, or when Home doesn’t answer', async () => {
    const silent: Call = async () => {
      throw new Error('nothing comes');
    };
    for (const [call, minor] of [
      [demo(), 60],
      [real().call, 57],
      [silent, 60],
    ] as const) {
      const { pause, result } = hook(call, minor);
      await act(() => result.current.ask());
      expect(pause).toHaveBeenCalledTimes(1);
      expect(result.current.state.ask).toBe('no');
    }
  });

  it('stops real water, waits until nothing runs, and then pauses', async () => {
    const home = real();
    const { pause, result } = hook(home.call);
    await act(() => result.current.ask());
    expect(result.current.state).toEqual({ ask: 'asking', stuck: false });
    expect(pause).not.toHaveBeenCalled();
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });
    await act(async () => {
      const stopped = result.current.stopAndPause();
      await vi.advanceTimersByTimeAsync(999);
      expect(home.stopped()).toBe(true);
      expect(pause).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      await stopped;
    });
    expect(pause).toHaveBeenCalledTimes(1);
    expect(result.current.state.ask).toBe('no');
  });
});
