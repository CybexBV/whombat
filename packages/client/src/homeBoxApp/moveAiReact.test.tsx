// @vitest-environment jsdom
/**
 * Every page of the AI move's suggestions: the Home box answers fewer than asked when more wouldn't fit one message, so
 * the review follows `next` to the end, up to what a run can make.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import { MOVE_AI_PROPOSALS_MAX, type Proposal } from '@whombat/home-api/v2';
import { PROPOSALS } from '@whombat/home-api/v2/examples';
import { createElement, type ReactNode } from 'react';
import { describe, expect, it } from 'vitest';
import type { HomeAppApi } from './api';
import { useHomeMoveAiProposals } from './moveAiReact';
import { makeHomeBoxQueryClient } from './react';

const counts = { proposed: 0, accepted: 0, declined: 0, stale: 0, safe: 0 };

/** A Home box that answers `size` suggestions a page, `pages` pages (endless when null). */
function pagedApp(size: number, pages: number | null) {
  const asked: unknown[] = [];
  const app = {
    call: (async (call: string, input: { after?: string }) => {
      if (call !== 'move.ai.proposals') throw new Error(call);
      asked.push(input);
      const at = input.after ? Number(input.after.slice(1)) : 0;
      const items = Array.from({ length: size }, (_, i) => ({
        ...(PROPOSALS.answer as unknown as Proposal),
        id: `hm_${String(at * size + i).padStart(16, 'a')}`,
      }));
      const last = pages !== null && at === pages - 1;
      return { items, next: last ? null : `p${at + 1}`, counts };
    }) as unknown as HomeAppApi['call'],
  } as HomeAppApi;
  const qc = makeHomeBoxQueryClient();
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client: qc }, children);
  return { app, asked, wrapper };
}

describe('every page of the suggestions', () => {
  it('follows the cursor past four pages to the end', async () => {
    const h = pagedApp(7, 9);
    const hook = renderHook(() => useHomeMoveAiProposals(h.app), { wrapper: h.wrapper });
    await waitFor(() => expect(hook.result.current.data).toBeDefined());
    expect(hook.result.current.data?.items).toHaveLength(63);
    expect(h.asked).toHaveLength(9);
  });

  it('stops at what a run can make', async () => {
    const h = pagedApp(30, null);
    const hook = renderHook(() => useHomeMoveAiProposals(h.app), { wrapper: h.wrapper });
    await waitFor(() => expect(hook.result.current.data).toBeDefined());
    expect(hook.result.current.data?.items.length).toBeGreaterThanOrEqual(MOVE_AI_PROPOSALS_MAX);
    expect(h.asked).toHaveLength(Math.ceil(MOVE_AI_PROPOSALS_MAX / 30));
  });
});
