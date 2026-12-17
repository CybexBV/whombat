// @vitest-environment jsdom
/**
 * Every page of the AI move's suggestions: the Home box answers fewer than asked when more wouldn't fit one message, so
 * the review follows `next` to the end, past an empty page, up to fifty pages. And Accept all safe ones when one of
 * them became a safety item since the list was read.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import type { MoveAiDecided, Proposal } from '@whombat/home-api/v2';
import { PROPOSALS } from '@whombat/home-api/v2/examples';
import { createElement, type ReactNode } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import type { HomeAppApi } from './api';
import { useHomeMoveAiDecide, useHomeMoveAiProposals } from './homeMoveAiReact';
import { makeHomeBoxQueryClient } from './react';

afterEach(cleanup);

const counts = { proposed: 0, accepted: 0, declined: 0, stale: 0, safe: 0 };

/** A Home box that answers `size` suggestions a page, `pages` pages (endless when null), none on the `empty` ones. */
function pagedApp(size: number, pages: number | null, empty: readonly number[] = []) {
  const asked: unknown[] = [];
  const app = {
    call: (async (call: string, input: { after?: string }) => {
      if (call !== 'move.ai.proposals') throw new Error(call);
      asked.push(input);
      const at = input.after ? Number(input.after.slice(1)) : 0;
      const items = Array.from({ length: empty.includes(at) ? 0 : size }, (_, i) => ({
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
    expect(hook.result.current.data?.cut).toBe(false);
    expect(h.asked).toHaveLength(9);
  });

  it('goes on past an empty page that still points on, and past 400 with earlier runs’ decisions', async () => {
    const h = pagedApp(60, 9, [0, 4]);
    const hook = renderHook(() => useHomeMoveAiProposals(h.app), { wrapper: h.wrapper });
    await waitFor(() => expect(hook.result.current.data).toBeDefined());
    expect(hook.result.current.data?.items).toHaveLength(7 * 60);
    expect(h.asked).toHaveLength(9);
  });

  it('stops after fifty pages of a list that never ends', async () => {
    const h = pagedApp(30, null);
    const hook = renderHook(() => useHomeMoveAiProposals(h.app), { wrapper: h.wrapper });
    await waitFor(() => expect(hook.result.current.data).toBeDefined());
    expect(h.asked).toHaveLength(50);
    // The review says that more aren't shown.
    expect(hook.result.current.data?.cut).toBe(true);
  });
});

describe('Accept all safe ones', () => {
  it('accepts the rest when one became a safety item since, which then waits for the owner', async () => {
    const id = (n: number) => `hm_${String(n).padStart(16, 'a')}`;
    let items = [1, 2, 3].map((n) => ({ ...(PROPOSALS.answer as unknown as Proposal), id: id(n) }));
    const decided: { accept: string[] }[] = [];
    const app = {
      call: (async (call: string, input: { accept: string[] }) => {
        if (call === 'move.ai.proposals') return { items, next: null, counts };
        if (call !== 'move.ai.decide') throw new Error(call);
        decided.push(input);
        // As the Home box does: one named that is a safety item now decides nothing, says which, and lists it so.
        if (input.accept.includes(id(2))) {
          items = items.map((p) => (p.id === id(2) ? { ...p, safety: true } : p));
          return { applied: [], declined: [], stale: [], dashboards: [], safety: [id(2)] };
        }
        items = items.map((p) => (input.accept.includes(p.id) ? { ...p, state: 'accepted' } : p));
        return { applied: input.accept, declined: [], stale: [], dashboards: [], safety: [] };
      }) as unknown as HomeAppApi['call'],
    } as HomeAppApi;
    const qc = makeHomeBoxQueryClient();
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(QueryClientProvider, { client: qc }, children);
    const hook = renderHook(() => ({ list: useHomeMoveAiProposals(app), decide: useHomeMoveAiDecide(app) }), {
      wrapper,
    });
    await waitFor(() => expect(hook.result.current.list.data).toBeDefined());
    let out: MoveAiDecided | undefined;
    await act(async () => {
      out = await hook.result.current.decide.mutateAsync({ accept: [id(1), id(2), id(3)], decline: [] });
    });
    expect(decided.map((d) => d.accept)).toEqual([
      [id(1), id(2), id(3)],
      [id(1), id(3)],
    ]);
    expect(out).toMatchObject({ applied: [id(1), id(3)], safety: [id(2)] });
    const now = () => new Map(hook.result.current.list.data?.items.map((p) => [p.id, p]));
    await waitFor(() => expect(now().get(id(1))?.state).toBe('accepted'));
    expect(now().get(id(2))).toMatchObject({ state: 'proposed', safety: true });
    // One accept alone that waits isn't sent again.
    decided.length = 0;
    await act(async () => {
      await hook.result.current.decide.mutateAsync({ accept: [id(2)], decline: [] });
    });
    // The mutation promise resolves before React publishes this second decision to its observers.
    await waitFor(() =>
      expect(hook.result.current.decide.data).toMatchObject({ applied: [], safety: [id(2)] }),
    );
    expect(decided).toHaveLength(1);
  });
});
