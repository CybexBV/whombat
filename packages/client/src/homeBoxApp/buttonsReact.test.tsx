// @vitest-environment jsdom
/**
 * The buttons against the made-up Home box (Home API 2.54): a search hears a push, stops when it closes and reads again
 * after the connection came back; a push runs the automation it starts; and what goes off with a room is the Home box's
 * answer, never the app's guess.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FAKE_REMOTE } from '../homeBox/fakeButtons';
import type { HomeAppApi } from './api';
import {
  useHomeButtonFind,
  useHomeButtonStartGive,
  useHomeButtonStartTaken,
  useHomeButtons,
  useHomeRoomOff,
} from './buttonsReact';
import { createFakeHomeApp, type FakeHomeAppOptions } from './fake';
import { applyHomeLiveEvent } from './live';
import { makeHomeBoxQueryClient } from './reactBase';

afterEach(() => vi.useRealTimers());

const REMOTE = { value: `${FAKE_REMOTE}.button-1` };

function world(options: FakeHomeAppOptions = {}) {
  const fake = createFakeHomeApp({ buttons: true, buttonHeardMs: null, ...options });
  const calls: { call: string; input: Record<string, unknown> }[] = [];
  const app: HomeAppApi = {
    call: (async (call: string, input: Record<string, unknown>) => {
      calls.push({ call, input });
      return fake.session.call(call as 'buttons', input as never);
    }) as HomeAppApi['call'],
  };
  const qc = makeHomeBoxQueryClient();
  fake.connection.onLive((event) => void applyHomeLiveEvent(qc, event));
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client: qc }, children);
  return {
    fake,
    app,
    calls,
    wrapper,
    finds: () => calls.filter((c) => c.call === 'buttons.find').map((c) => c.input.action),
  };
}

describe('looking for a button', () => {
  it('hears a push, tells an unknown KNX address apart and stops when it closes', async () => {
    const w = world();
    const hook = renderHook(({ open }) => useHomeButtonFind(w.app, w.fake.connection, open), {
      initialProps: { open: true },
      wrapper: w.wrapper,
    });
    await waitFor(() => expect(hook.result.current.phase).toBe('listening'));
    await act(async () => {
      await w.fake.buttons.press(REMOTE, { is: 'long' });
      w.fake.buttons.pressUnknown();
    });
    const { heard } = hook.result.current;
    expect(heard).toHaveLength(2);
    expect(heard.find((h) => h.what === 'button')).toMatchObject({
      button: { button: REMOTE },
      press: { is: 'long' },
    });
    hook.rerender({ open: false });
    await waitFor(() => expect(w.finds()).toEqual(['start', 'stop']));
  });

  it('reads what it missed once the connection is back', async () => {
    const w = world();
    let tell: Parameters<typeof w.fake.connection.onLive>[0] = () => {};
    const connection = {
      onLive: (listener: typeof tell) => {
        tell = listener;
        return () => {};
      },
    };
    const hook = renderHook(() => useHomeButtonFind(w.app, connection, true), { wrapper: w.wrapper });
    await waitFor(() => expect(hook.result.current.phase).toBe('listening'));
    await act(async () => w.fake.buttons.press(REMOTE, { is: 'short' }));
    expect(hook.result.current.heard).toEqual([]);
    await act(async () => tell({ type: 'read_again', why: 'reopened' }));
    await waitFor(() => expect(hook.result.current.heard).toHaveLength(1));
  });

  it('listens a whole minute, also when the Home box’s clock is far behind', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const w = world({ now: () => new Date('2020-01-01T00:00:00Z') });
    const hook = renderHook(() => useHomeButtonFind(w.app, w.fake.connection, true), { wrapper: w.wrapper });
    await waitFor(() => expect(hook.result.current.phase).toBe('listening'));
    act(() => void vi.advanceTimersByTime(50_000));
    expect(hook.result.current.phase).toBe('listening');
    act(() => void vi.advanceTimersByTime(11_000));
    expect(hook.result.current.phase).toBe('ended');
  });

  it('says it can’t listen when the Home box refuses', async () => {
    const w = world({ as: 'member' });
    const hook = renderHook(() => useHomeButtonFind(w.app, w.fake.connection, true), { wrapper: w.wrapper });
    await waitFor(() => expect(hook.result.current.phase).toBe('failed'));
  });
});

describe('the home’s buttons', () => {
  it('are asked only of a Home box at 2.54, for someone who may', async () => {
    const w = world();
    const hook = renderHook(({ minor, may }) => useHomeButtons(w.app, minor, may), {
      initialProps: { minor: 53, may: true },
      wrapper: w.wrapper,
    });
    hook.rerender({ minor: 54, may: false });
    expect(w.calls).toEqual([]);
    hook.rerender({ minor: 54, may: true });
    await waitFor(() => expect(hook.result.current.data?.length).toBe(5));
  });

  it('start an automation that switches the room off, and say which one', async () => {
    const w = world();
    const made = await w.fake.session.call('rules.draft', {
      name: 'Study off',
      body: {
        kind: 'steps',
        when: [{ on: 'button', button: REMOTE, press: { is: 'long' } }],
        onlyIf: [],
        do: [{ do: 'room_off', room: 'study', what: 'lights' }],
        until: null,
      },
      takesOver: [],
    });
    expect(made.says).toContain('Study');
    expect(made.sets).toEqual(['study-desk-lamp.on']);
    const review = await w.fake.session.call('rules.operations', {
      view: 'review',
      of: { of: 'draft', draft: made.draft },
    } as never);
    const reviewed = (review as { digest?: string | null }).digest ?? undefined;
    const saved = await w.fake.session.call('rules.save', {
      draft: made.draft,
      ...(reviewed && { reviewed }),
    } as never);
    const hook = renderHook(() => useHomeButtons(w.app, 54, true), { wrapper: w.wrapper });
    await waitFor(() =>
      expect(hook.result.current.data?.find((r) => r.button.value === REMOTE.value)?.rules).toEqual([
        saved.rule,
      ]),
    );
  });
});

describe('what goes off with a room', () => {
  it('changes one device and keeps an essential one on', async () => {
    const w = world();
    const hook = renderHook(() => useHomeRoomOff(w.app, 'study'), { wrapper: w.wrapper });
    const goes = () => hook.result.current.off?.rows.filter((r) => r.goes).map((r) => r.device);
    await waitFor(() => expect(goes()).toEqual(['study-desk-lamp']));
    act(() => hook.result.current.set('study-screens', true));
    await waitFor(() => expect(goes()).toEqual(['study-desk-lamp', 'study-screens']));
    act(() => hook.result.current.set('study-router', true));
    await waitFor(() => expect(hook.result.current.failed).toBe(true));
    expect(goes()).toEqual(['study-desk-lamp', 'study-screens']);
  });
});

describe('a button handed to a new automation', () => {
  it('is taken once, and only for the same Home box', () => {
    const w = world();
    const start = { on: 'button', button: REMOTE, press: { is: 'short' } } as const;
    const give = renderHook(() => useHomeButtonStartGive('box-a'), { wrapper: w.wrapper });
    act(() => give.result.current(start));
    const take = (box: string) =>
      renderHook(() => useHomeButtonStartTaken(box, true), { wrapper: w.wrapper }).result.current;
    expect(take('box-b')).toBeNull();
    expect(take('box-a')).toEqual(start);
    expect(take('box-a')).toBeNull();
  });
});
