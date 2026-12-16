// @vitest-environment jsdom
/**
 * Whether the Home box's pages hold a copy of the home, for the manual path: not the app's own note of the connection,
 * only what the Home box answered, as soon as it lands in the cache.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { describe, expect, it } from 'vitest';
import { HOME_BOX_STATUS_KEY } from '../homeBox/react';
import { homeAppQueryKey, makeHomeBoxQueryClient, useEverydayCopyShown } from './react';

describe('a copy of the home on screen', () => {
  it('counts only what the Home box answered, from the moment it is cached', () => {
    const qc = makeHomeBoxQueryClient();
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(QueryClientProvider, { client: qc }, children);
    const { result } = renderHook(() => useEverydayCopyShown(), { wrapper });
    expect(result.current).toBe(false);
    act(() => {
      qc.setQueryData(HOME_BOX_STATUS_KEY, { paired: true });
    });
    expect(result.current).toBe(false);
    act(() => {
      qc.setQueryData(homeAppQueryKey('devices', { limit: 50 }), { rows: [] }, { updatedAt: 1 });
    });
    expect(result.current).toBe(true);
    act(() => {
      qc.clear();
    });
    expect(result.current).toBe(false);
  });

  it('follows nothing while the manual path isn’t shown', () => {
    const qc = makeHomeBoxQueryClient();
    qc.setQueryData(homeAppQueryKey('devices', { limit: 50 }), { rows: [] });
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(QueryClientProvider, { client: qc }, children);
    const { result, rerender } = renderHook(({ on }) => useEverydayCopyShown(on), {
      wrapper,
      initialProps: { on: false },
    });
    expect(result.current).toBe(false);
    rerender({ on: true });
    expect(result.current).toBe(true);
  });
});
