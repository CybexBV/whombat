// @vitest-environment jsdom
import { QueryClient } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ProjectWork } from '@whombat/core';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { fakeClient } from '../test/session';
import { WhombatClientProvider } from './context';
import { useProjectWorks } from './handoffs';

const card = {
  id: 'prj_1',
  conversationId: 'cnv_1',
  rootId: 'msg_root',
  agentId: 'prn_dusty',
  title: 'Rooms page',
  state: 'running',
  needsYou: false,
  live: true,
  steps: 3,
  done: 1,
  step: { n: 2, title: 'Rooms page' },
  label: 'Building',
  waiting: null,
  activity: null,
  activityAt: null,
  thread: null,
} as unknown as ProjectWork;

function json(body: unknown) {
  return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
}

describe('useProjectWorks', () => {
  it('keeps the cards shown when a read again comes back without them', async () => {
    const answers = [
      { conversationId: 'cnv_1', handoffs: [], projects: [card] },
      // The box couldn't read the projects just then.
      { conversationId: 'cnv_1', handoffs: [] },
      { conversationId: 'cnv_1', handoffs: [], projects: [] },
    ];
    let reads = 0;
    const fetch = vi.fn(async () => json(answers[Math.min(reads++, answers.length - 1)]));
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <WhombatClientProvider
        client={fakeClient(fetch)}
        realtime={null}
        queryClient={queryClient}
        connect={false}
      >
        {children}
      </WhombatClientProvider>
    );
    const { result, rerender } = renderHook(() => useProjectWorks('mara', 'cnv_1'), { wrapper });
    await waitFor(() => expect(result.current.map((p) => p.id)).toEqual(['prj_1']));
    await act(() => queryClient.refetchQueries());
    expect(reads).toBe(2);
    rerender();
    expect(result.current.map((p) => p.id)).toEqual(['prj_1']);
    // An empty list is the box's word that none runs: the card goes.
    await act(() => queryClient.refetchQueries());
    await waitFor(() => expect(result.current).toEqual([]));
  });
});
