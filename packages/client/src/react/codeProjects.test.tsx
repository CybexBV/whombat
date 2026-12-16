// @vitest-environment jsdom
import { QueryClient } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import { type ReactNode, StrictMode } from 'react';
import { expect, it, vi } from 'vitest';
import { fakeClient } from '../test/session';
import { useProjectBriefing } from './codeProjects';
import { WhombatClientProvider } from './context';

it('marks a visit only when opening or returning to the overview, including a screen kept mounted', async () => {
  const since = '2026-10-23T09:00:00.000Z';
  const at = '2026-10-24T09:00:00.000Z';
  const fetch = vi.fn(async (_url: string) => Response.json({ since, at, updates: [] }));
  const client = fakeClient(fetch);
  const queryClient = new QueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <StrictMode>
      <WhombatClientProvider client={client} realtime={null} queryClient={queryClient} connect={false}>
        {children}
      </WhombatClientProvider>
    </StrictMode>
  );
  const { result, rerender } = renderHook((shown) => useProjectBriefing('mara', shown), {
    initialProps: false,
    wrapper,
  });
  expect(fetch).not.toHaveBeenCalled();
  rerender(true);
  await waitFor(() => expect(result.current?.since).toBe(since));
  rerender(true);
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(fetch.mock.calls[0]?.[0]).toContain('/code-projects/visit');
  rerender(false);
  expect(result.current).toBeUndefined();
  rerender(true);
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
});
