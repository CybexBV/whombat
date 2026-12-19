// @vitest-environment jsdom
/**
 * A favourite's tap and “All lights off” are sent once: a lost answer, or a Home box that didn't answer, is never sent
 * again by itself (Home may have it, and a repeat could undo what someone did at the wall since), the favourites read
 * what Home has, and an older press's late answer never covers a newer one.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import type { LightsOffOutput } from '@whombat/home-api/v2';
import { createElement, type ReactNode } from 'react';
import { describe, expect, it } from 'vitest';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import type { HomeAppApi } from './api';
import { useHomeFavouriteAct, useHomeLightsOff } from './quickAccessReact';
import { homeAppQueryKey, makeHomeBoxQueryClient } from './reactBase';

function stand(answer: (call: string) => Promise<unknown>) {
  const sent: { call: string; input: unknown }[] = [];
  const app: HomeAppApi = {
    call: (async (call: string, input: unknown) => {
      sent.push({ call, input });
      return answer(call);
    }) as HomeAppApi['call'],
  };
  const qc = makeHomeBoxQueryClient();
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client: qc }, children);
  return { app, qc, sent, wrapper };
}

const LOSES = [
  () => Promise.reject(new Error('the answer was lost on the way')),
  () => Promise.reject(new HomeBoxV2Error({ code: 'unreachable', since: new Date().toISOString() })),
];

describe('a favourite’s tap', () => {
  it('is never sent again by itself after a lost answer, and the tiles read what Home has', async () => {
    for (const lose of LOSES) {
      const h = stand(lose);
      h.qc.setQueryData(homeAppQueryKey('favourites'), { items: [] });
      const hook = renderHook(() => useHomeFavouriteAct(h.app), { wrapper: h.wrapper });
      await act(() =>
        hook.result.current.act({
          key: 'fav-ceiling',
          action: { kind: 'control', device: 'kitchen-ceiling', control: 'on', value: true },
        }),
      );
      expect(hook.result.current.press).toMatchObject({ key: 'fav-ceiling', state: 'failed' });
      expect(h.sent.map((s) => s.call)).toEqual(['control']);
      expect(h.qc.getQueryState(homeAppQueryKey('favourites'))?.isInvalidated).toBe(true);
    }
  });

  it('never covers a newer tap with an older tap’s late answer', async () => {
    const answers: ((out: unknown) => void)[] = [];
    const h = stand(() => new Promise((resolve) => answers.push(resolve)));
    const hook = renderHook(() => useHomeFavouriteAct(h.app), { wrapper: h.wrapper });
    let first: Promise<void> | undefined;
    act(() => {
      first = hook.result.current.act({
        key: 'fav-ceiling',
        action: { kind: 'control', device: 'kitchen-ceiling', control: 'on', value: true },
      });
    });
    act(() => {
      void hook.result.current.act({
        key: 'fav-porch',
        action: { kind: 'control', device: 'porch', control: 'on', value: true },
      });
    });
    expect(hook.result.current.press).toEqual({ key: 'fav-porch', state: 'sending' });
    await act(async () => {
      answers[0]?.({ value: 'kitchen-ceiling.on', reading: null });
      await first;
    });
    expect(hook.result.current.press).toEqual({ key: 'fav-porch', state: 'sending' });
  });
});

describe('All lights off', () => {
  it('is never sent again by itself after a lost answer', async () => {
    for (const lose of LOSES) {
      const h = stand(lose);
      const hook = renderHook(() => useHomeLightsOff(h.app), { wrapper: h.wrapper });
      await act(() => hook.result.current.run({ home: true }));
      expect(hook.result.current.last).toMatchObject({ key: 'home', state: 'failed' });
      expect(h.sent.map((s) => s.call)).toEqual(['lights.off']);
    }
  });

  it('keeps the newest press when an older one answers late', async () => {
    const answers: ((out: unknown) => void)[] = [];
    const h = stand(() => new Promise((resolve) => answers.push(resolve)));
    const hook = renderHook(() => useHomeLightsOff(h.app), { wrapper: h.wrapper });
    const output = { switched: 2, failed: [] } as unknown as LightsOffOutput;
    let first: Promise<void> | undefined;
    act(() => {
      first = hook.result.current.run({ home: true });
    });
    act(() => {
      void hook.result.current.run({ floor: 'upstairs' } as never);
    });
    await act(async () => {
      answers[0]?.(output);
      await first;
    });
    expect(hook.result.current.last).toMatchObject({ key: 'floor:upstairs', state: 'sending' });
  });
});
