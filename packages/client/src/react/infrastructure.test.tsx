// @vitest-environment jsdom
import { QueryClient } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { InfrastructureView } from '@whombat/core';
import { api } from '@whombat/core/contracts';
import { INFRASTRUCTURE_MINOR } from '@whombat/protocol/session';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { createWorkFixtures } from '../fixtures/work';
import { queryKeys } from '../query/keys';
import { fakeClient } from '../test/session';
import { WhombatClientProvider } from './context';
import { useInfrastructure } from './infrastructure';

function setup(protocolMinor: number) {
  const world = createWorkFixtures();
  const read = vi.fn(
    async (url: string, init: RequestInit) =>
      (await world.handle(new Request(url, init))) ?? new Response(null, { status: 404 }),
  );
  const client = fakeClient(read, { origin: 'https://example.com', fake: { protocolMinor } });
  const queryClient = new QueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <WhombatClientProvider client={client} queryClient={queryClient} connect={false}>
      {children}
    </WhombatClientProvider>
  );
  return { wrapper, read, session: client.session, queryClient };
}

describe('useInfrastructure', () => {
  it('waits for the first report on return when the cached report has expired', async () => {
    const { wrapper, session, queryClient } = setup(INFRASTRUCTURE_MINOR);
    const burrow = 'burrow-hq';
    const first = renderHook(() => useInfrastructure(burrow), { wrapper });
    try {
      act(() => session.connect());
      await waitFor(() => expect(first.result.current.pageData).toBeDefined());
      const previous = first.result.current.pageData;
      first.unmount();
      queryClient.setQueryData(
        queryKeys.endpoint(api.things.infrastructure, { params: { burrow } }),
        previous,
        {
          updatedAt: Date.now() - 60_000,
        },
      );
      const reopened = renderHook(() => useInfrastructure(burrow), { wrapper });
      try {
        expect(reopened.result.current.data).toBeDefined();
        expect(reopened.result.current.pageData).toBeUndefined();
        await waitFor(() => expect(reopened.result.current.pageData).toBeDefined());
      } finally {
        reopened.unmount();
      }
    } finally {
      session.close();
    }
  });

  it('does not ask a box before it supports the combined read', async () => {
    const { wrapper, read, session } = setup(INFRASTRUCTURE_MINOR - 1);
    const hook = renderHook(() => useInfrastructure('burrow-hq'), { wrapper });
    try {
      act(() => session.connect());
      await waitFor(() => expect(session.state().status).toBe('open'));
      expect(hook.result.current.supported).toBe(false);
      expect(read).not.toHaveBeenCalled();
    } finally {
      hook.unmount();
      session.close();
    }
  });

  it('reads the map and recurring problems together, refreshes and checks again for a confirmation', async () => {
    const { wrapper, read, session } = setup(INFRASTRUCTURE_MINOR);
    const hook = renderHook(() => useInfrastructure('burrow-hq'), { wrapper });
    try {
      act(() => session.connect());
      await waitFor(() => expect(hook.result.current.isSuccess).toBe(true));
      expect(read).toHaveBeenCalledTimes(1);
      const view = InfrastructureView.parse(hook.result.current.data);
      expect(view.nodes.length).toBeGreaterThan(0);
      expect(view.problems.length).toBeGreaterThan(0);
      await act(async () => {
        await hook.result.current.refetch();
      });
      expect(read).toHaveBeenCalledTimes(2);
      const confirm = renderHook(() => useInfrastructure('burrow-hq', { fresh: true }), { wrapper });
      try {
        await waitFor(() => expect(confirm.result.current.isFetchedAfterMount).toBe(true));
        expect(read).toHaveBeenCalledTimes(3);
      } finally {
        confirm.unmount();
      }
    } finally {
      hook.unmount();
      session.close();
    }
  });
});
