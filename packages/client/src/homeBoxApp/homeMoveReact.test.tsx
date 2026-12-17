// @vitest-environment jsdom
/**
 * Migrate from Home Assistant in React against the made-up home (Home API 2.23): Bring in reads by itself and pauses
 * control once the home is in, Take over runs control, the rooms and the energy manager in order and stops when control
 * won't move, and Start over hands everything back first where Home runs the home.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { HomeCallName, Migration } from '@whombat/home-api/v2';
import { createElement, type ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { type HomeAppApi, homeAppApi } from './api';
import { createFakeHomeApp } from './fake';
import {
  useHomeMoveBringIn,
  useHomeMoveFavourites,
  useHomeMoveReach,
  useHomeMoveStartOver,
  useHomeMoveTakeOver,
} from './homeMoveReact';
import { homeMoveRunsHome } from './homeMoveTakeOver';
import { useHomeMigration } from './migrateReact';
import { makeHomeBoxQueryClient } from './react';

function wrapperOf() {
  const qc = makeHomeBoxQueryClient();
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client: qc }, children);
  return { qc, wrapper };
}

function made(
  migration: NonNullable<Parameters<typeof createFakeHomeApp>[0]>['migration'],
  as: 'owner' | 'admin' = 'owner',
) {
  const fake = createFakeHomeApp({ as, migration });
  const api = homeAppApi(() => fake.connection.session());
  const sent: { call: string; input: unknown }[] = [];
  const app: HomeAppApi = {
    call: ((call: HomeCallName, input: unknown) => {
      sent.push({ call, input });
      return api.call(call, input as never);
    }) as HomeAppApi['call'],
  };
  return { app, sent };
}

describe('Bring in', () => {
  it('reads by itself, brings the home in, and pauses control until Take over', async () => {
    const { app, sent } = made('bring_in');
    const { wrapper } = wrapperOf();
    const hook = renderHook(
      () => {
        const migration = useHomeMigration(app);
        const bring = useHomeMoveBringIn(app, { whombats: [], migration: migration.data, locale: 'en' });
        return { migration, bring, favourites: useHomeMoveFavourites() };
      },
      { wrapper },
    );
    await waitFor(() => expect(hook.result.current.bring.preview).not.toBeNull());
    expect(sent.filter((s) => s.call === 'import.preview')).toHaveLength(1);
    await act(async () => {
      await hook.result.current.bring.commit.mutateAsync();
    });
    const calls = sent.map((s) => s.call);
    // Favourites are read on both sides of the commit, and control pauses right after it.
    expect(calls.slice(calls.indexOf('import.commit') - 1, calls.indexOf('import.commit') + 3)).toEqual([
      'favourites',
      'import.commit',
      'favourites',
      'migration.set',
    ]);
    expect(sent.find((s) => s.call === 'migration.set')?.input).toEqual({ do: 'shadow' });
    await waitFor(() => expect(hook.result.current.migration.data?.state).toBe('shadow'));
    hook.rerender();
    expect(hook.result.current.favourites).not.toBeNull();
  });
});

describe('Take over', () => {
  it('takes over control, each group of rooms and the energy manager, in that order', async () => {
    const { app, sent } = made('shadow');
    const { wrapper } = wrapperOf();
    const hook = renderHook(() => ({ migration: useHomeMigration(app), take: useHomeMoveTakeOver(app) }), {
      wrapper,
    });
    await waitFor(() => expect(hook.result.current.migration.data).toBeDefined());
    await act(async () => {
      await hook.result.current.take.run();
    });
    const stages = sent
      .filter((s) => s.call === 'migration.set')
      .map((s) => (s.input as { what: { stage: string } }).what.stage);
    expect(stages[0]).toBe('control');
    expect(stages.slice(1, -1).every((s) => s === 'room')).toBe(true);
    const m = hook.result.current.migration.data as Migration;
    if (m.takeOver?.energy.rule) expect(stages.at(-1)).toBe('energy');
    await waitFor(() => expect(homeMoveRunsHome(hook.result.current.migration.data as Migration)).toBe(true));
    expect(hook.result.current.take.running).toBe(false);
  });
  it('stops when control won’t move, and nothing else moves', async () => {
    const { app, sent } = made('shadow', 'admin');
    const { wrapper } = wrapperOf();
    const hook = renderHook(() => ({ migration: useHomeMigration(app), take: useHomeMoveTakeOver(app) }), {
      wrapper,
    });
    await waitFor(() => expect(hook.result.current.migration.data).toBeDefined());
    await act(async () => {
      await hook.result.current.take.run();
    });
    expect(sent.filter((s) => s.call === 'migration.set')).toHaveLength(1);
    expect(hook.result.current.take.marks).toEqual({ control: 'failed' });
  });
  it('hands one group back, then everything', async () => {
    const { app, sent } = made('done');
    const { wrapper } = wrapperOf();
    const hook = renderHook(() => ({ migration: useHomeMigration(app), take: useHomeMoveTakeOver(app) }), {
      wrapper,
    });
    await waitFor(() => expect(hook.result.current.migration.data).toBeDefined());
    const group = hook.result.current.migration.data?.takeOver?.rooms.groups[0]?.group ?? '';
    await act(async () => {
      await hook.result.current.take.handBack.mutateAsync(`group:${group}`);
    });
    expect(hook.result.current.take.marks[`group:${group}`]).toBe('handed');
    await act(async () => {
      await hook.result.current.take.handBackAll.mutateAsync();
    });
    expect(sent.at(-1)?.input).toEqual({ do: 'hand_back', what: { stage: 'everything' } });
    await waitFor(() => expect(hook.result.current.migration.data?.state).toBe('shadow'));
  });
});

describe('What still needs Home Assistant', () => {
  it('counts what only Home Assistant reaches', async () => {
    const { app } = made('done');
    const { wrapper } = wrapperOf();
    const hook = renderHook(() => useHomeMoveReach(app), { wrapper });
    await waitFor(() => expect(hook.result.current.data).toBeDefined());
    expect(hook.result.current.data?.devices).toBeGreaterThanOrEqual(0);
  });
});

describe('Start over', () => {
  it('hands everything back first, then clears what was brought in', async () => {
    const { app, sent } = made('done');
    const { wrapper } = wrapperOf();
    const done = vi.fn();
    const hook = renderHook(() => useHomeMoveStartOver(app, done), { wrapper });
    await waitFor(() => expect(hook.result.current.result).not.toBeNull());
    expect(hook.result.current.result?.state).toBe('hand_back');
    expect(hook.result.current.canClear).toBe(true);
    act(() => hook.result.current.clear());
    await waitFor(() => expect(done).toHaveBeenCalled());
    const calls = sent.map((s) => s.call);
    expect(calls.indexOf('migration.set')).toBeLessThan(calls.lastIndexOf('migration.clearImport'));
    expect(sent.at(-1)?.input).toMatchObject({ confirm: expect.any(String) });
  });
});
