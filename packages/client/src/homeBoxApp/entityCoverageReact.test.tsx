// @vitest-environment jsdom
/**
 * Entity coverage in React (Home API 2.27): an older box and a member are never asked; the owner's entries are asked
 * only on the household's own routes; lists read on and start over when the coverage changed under them; a preview's
 * token is sent once, by Confirm, to the box that gave it, and a confirmation whose answer didn't come goes again only
 * on Try again, with the same request and token, while the token holds.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { EntityBaselineAccept, MigrationEntitiesOutput } from '@whombat/home-api/v2';
import {
  ENTITY_EXAMPLES,
  ENTITY_REFS,
  ENTITY_ROWS,
  ENTITY_SUMMARY,
  ENTITY_TOKENS,
} from '@whombat/home-api/v2/examples';
import { createElement, type ReactNode } from 'react';
import { describe, expect, it } from 'vitest';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import type { HomeAppApi } from './api';
import {
  homeEntitiesOwnerMayAsk,
  useHomeEntities,
  useHomeEntityBaseline,
  useHomeEntityEntries,
  useHomeEntityQueue,
} from './entityCoverageReact';
import { applyHomeLiveMessage } from './live';
import { makeHomeBoxQueryClient } from './react';

type Input = { action: string; after?: string; confirm?: string; request?: string; [k: string]: unknown };

function stub(answer: (input: Input, n: number) => unknown) {
  const sent: Input[] = [];
  const api: HomeAppApi = {
    call: (async (call: string, input: Input) => {
      if (call !== 'migration.entities') throw new Error(`unexpected call ${call}`);
      sent.push(input);
      return answer(input, sent.length);
    }) as HomeAppApi['call'],
  };
  return { api, sent };
}

function wrapperOf() {
  const qc = makeHomeBoxQueryClient();
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client: qc }, children);
  return { qc, wrapper };
}

const V27 = { major: 2, minor: 27 } as const;
const AT_HOME = { version: V27, role: 'owner', route: 'home_network', connected: true } as const;
const checkedNow = () => new Date(Date.now() - 1000).toISOString();
const summary = (revision = 41): MigrationEntitiesOutput =>
  ({
    status: 'summary',
    summary: { ...ENTITY_SUMMARY, revision, checked: checkedNow() },
  }) as unknown as MigrationEntitiesOutput;
const inMinutes = (m: number) => new Date(Date.now() + m * 60_000).toISOString();
const porch: EntityBaselineAccept = {
  kind: 'changes',
  entries: [{ entry: ENTITY_REFS.porchMotion, version: 3 }],
};
const porchPreview = (expires = inMinutes(5)) => ({ ...ENTITY_EXAMPLES.preview.output, expires });
const saved = (request: string, again = false) => ({
  ...ENTITY_EXAMPLES.confirm.output,
  request,
  again,
  summary: { ...ENTITY_EXAMPLES.confirm.output.summary, checked: checkedNow() },
});
const confirms = (sent: Input[]) => sent.filter((s) => s.action === 'baseline.confirm');

describe('who is asked', () => {
  it('never asks a box below 2.27 or a member', () => {
    const { api, sent } = stub(() => summary());
    const { wrapper } = wrapperOf();
    for (const o of [
      { ...AT_HOME, version: { major: 2, minor: 26 } },
      { ...AT_HOME, role: 'member' },
      { ...AT_HOME, role: null },
    ] as const) {
      const { result, unmount } = renderHook(() => useHomeEntities(api, o), { wrapper });
      expect(result.current.loading).toBe(false);
      expect(result.current.access.view).not.toBe('coverage');
      unmount();
    }
    expect(sent).toEqual([]);
  });

  it('asks the owner’s part only of the owner, connected on the household’s own routes', () => {
    expect(homeEntitiesOwnerMayAsk(AT_HOME)).toBe(true);
    expect(homeEntitiesOwnerMayAsk({ ...AT_HOME, route: 'own_link' })).toBe(true);
    expect(homeEntitiesOwnerMayAsk({ ...AT_HOME, route: 'whombat' })).toBe(false);
    expect(homeEntitiesOwnerMayAsk({ ...AT_HOME, role: 'admin' })).toBe(false);
    expect(homeEntitiesOwnerMayAsk({ ...AT_HOME, connected: false })).toBe(false);
  });

  it('shows an admin the summary through a Whombat, read only, and keeps it offline', async () => {
    const { api } = stub(() => summary());
    const { wrapper } = wrapperOf();
    const { result, rerender } = renderHook(
      ({ connected }: { connected: boolean }) =>
        useHomeEntities(api, { ...AT_HOME, role: 'admin', route: connected ? 'whombat' : null, connected }),
      { wrapper, initialProps: { connected: true } },
    );
    await waitFor(() =>
      expect(result.current.access).toMatchObject({ view: 'coverage', entries: false, readOnly: 'admin' }),
    );
    rerender({ connected: false });
    expect(result.current.access).toMatchObject({ view: 'coverage', readOnly: 'offline', accept: false });
  });

  it('reads the summary again when the move changed, and not for other parts', async () => {
    const { api, sent } = stub(() => summary());
    const { qc, wrapper } = wrapperOf();
    const { result } = renderHook(() => useHomeEntities(api, AT_HOME), { wrapper });
    await waitFor(() => expect(result.current.access.view).toBe('coverage'));
    act(() => applyHomeLiveMessage(qc, { kind: 'changed', what: ['people'] }));
    act(() => applyHomeLiveMessage(qc, { kind: 'changed', what: ['migration'] }));
    await waitFor(() => expect(sent.filter((s) => s.action === 'summary')).toHaveLength(2));
  });
});

describe('lists a page at a time', () => {
  it('reads the queue on with the cursor', async () => {
    const [a, b, c] = ENTITY_EXAMPLES.queue.output.buckets;
    const { api, sent } = stub((input) =>
      input.after
        ? { status: 'queue', revision: 41, buckets: [c], next: null }
        : { status: 'queue', revision: 41, buckets: [a, b], next: 'q2' },
    );
    const { wrapper } = wrapperOf();
    const { result } = renderHook(() => useHomeEntityQueue(api, {}, 41), { wrapper });
    await waitFor(() => expect(result.current.items).toHaveLength(2));
    expect(result.current.hasMore).toBe(true);
    act(() => result.current.more());
    await waitFor(() => expect(result.current.items).toHaveLength(3));
    expect(result.current.hasMore).toBe(false);
    expect(sent.map((s) => s.after ?? null)).toEqual([null, 'q2']);
    // The page size is the Home box's own; the app doesn't ask for one.
    expect(sent[0]).toEqual({ action: 'queue' });
  });

  it('starts the entries over when the coverage changed under the cursor', async () => {
    let stale = true;
    const { api, sent } = stub((input) => {
      if (!input.after) return { status: 'entries', revision: 41, rows: [ENTITY_ROWS.changed], next: 'p2' };
      if (stale) {
        stale = false;
        return { status: 'refused', why: 'stale', revision: 42 };
      }
      return { status: 'entries', revision: 41, rows: [ENTITY_ROWS.independent], next: null };
    });
    const { wrapper } = wrapperOf();
    const { result } = renderHook(() => useHomeEntityEntries(api, { changed: true }, 41), { wrapper });
    await waitFor(() => expect(result.current.items).toHaveLength(1));
    act(() => result.current.more());
    await waitFor(() => expect(result.current.restarted).toBe(true));
    await waitFor(() => expect(result.current.items).toHaveLength(1));
    expect(sent.filter((s) => !s.after).length).toBeGreaterThanOrEqual(2);
    expect(sent.every((s) => s.changed === true)).toBe(true);
    act(() => result.current.more());
    await waitFor(() => expect(result.current.items).toHaveLength(2));
  });

  it('says a refused list instead of retrying it, and asks nothing when not allowed', async () => {
    const { api, sent } = stub(() => ENTITY_EXAMPLES.entriesRelay.output);
    const { wrapper } = wrapperOf();
    const { result } = renderHook(() => useHomeEntityEntries(api, {}, 41), { wrapper });
    await waitFor(() => expect(result.current.error).toBeTruthy());
    expect(sent).toHaveLength(1);
    const off = stub(() => summary());
    renderHook(() => useHomeEntityEntries(off.api, {}, 41, false), { wrapper: wrapperOf().wrapper });
    expect(off.sent).toEqual([]);
  });
});

describe('the owner’s next fixed list', () => {
  it('sends a preview’s token once, by Confirm, with a request of its own, and takes the new summary', async () => {
    const { api, sent } = stub((input) =>
      input.action === 'baseline.preview'
        ? porchPreview()
        : input.action === 'baseline.confirm'
          ? saved(input.request ?? '')
          : summary(42),
    );
    const { qc, wrapper } = wrapperOf();
    const { result } = renderHook(() => useHomeEntityBaseline(api, 'box-a', 41), { wrapper });
    await act(() => result.current.preview(41, porch));
    expect(result.current.state).toMatchObject({ status: 'preview', held: true, lapsed: null });
    expect(result.current.mayConfirm).toBe(true);
    await act(() => result.current.confirm());
    expect(result.current.state.status).toBe('saved');
    await act(() => result.current.confirm());
    await act(() => result.current.retry());
    expect(confirms(sent)).toHaveLength(1);
    // Only the token and a request of its own: nothing else rides along.
    expect(confirms(sent)[0]).toEqual({
      action: 'baseline.confirm',
      confirm: ENTITY_TOKENS.porch,
      request: expect.any(String),
    });
    const cached = qc.getQueryData<MigrationEntitiesOutput>([
      'whombat',
      'homeBox',
      { call: 'migration.entities' },
      { action: 'summary' },
    ]);
    expect(cached).toMatchObject({ status: 'summary', summary: { revision: 42 } });
  });

  it('sends a lost confirmation again only on Try again, the same request and token, and takes `again`', async () => {
    let lose = true;
    const { api, sent } = stub((input) => {
      if (input.action === 'baseline.preview') return porchPreview();
      if (input.action !== 'baseline.confirm') return summary();
      if (lose) {
        lose = false;
        throw new HomeBoxV2Error({ code: 'unreachable', since: new Date().toISOString() });
      }
      return saved(input.request ?? '', true);
    });
    const { wrapper } = wrapperOf();
    const { result } = renderHook(() => useHomeEntityBaseline(api, 'box-a', 41), { wrapper });
    await act(() => result.current.preview(41, porch));
    await act(() => result.current.confirm());
    expect(result.current.state.status).toBe('lost');
    expect(confirms(sent)).toHaveLength(1);
    await act(() => result.current.retry());
    expect(confirms(sent)).toHaveLength(2);
    expect(confirms(sent)[1]).toEqual(confirms(sent)[0]);
    expect(result.current.state).toMatchObject({ status: 'saved', saved: { again: true } });
  });

  it('never sends a lost token after it ran out: it reads again and says it’s unknown', async () => {
    const { api, sent } = stub((input) => {
      if (input.action === 'baseline.preview') return porchPreview(new Date(Date.now() + 80).toISOString());
      if (input.action === 'baseline.confirm') throw new Error('connection dropped');
      return summary();
    });
    const { wrapper } = wrapperOf();
    const { result } = renderHook(() => useHomeEntityBaseline(api, 'box-a', 41), { wrapper });
    await act(() => result.current.preview(41, porch));
    await act(() => result.current.confirm());
    expect(result.current.state.status).toBe('lost');
    await new Promise((r) => setTimeout(r, 120));
    await act(() => result.current.retry());
    expect(result.current.state.status).toBe('unknown');
    expect(confirms(sent)).toHaveLength(1);
  });

  it('stops offering Confirm when the token runs out or the coverage moved on, and sends nothing', async () => {
    const { api, sent } = stub(() => porchPreview(new Date(Date.now() + 80).toISOString()));
    const { wrapper } = wrapperOf();
    const { result } = renderHook(() => useHomeEntityBaseline(api, 'box-a', 41), { wrapper });
    await act(() => result.current.preview(41, porch));
    await waitFor(() => expect(result.current.state).toMatchObject({ status: 'preview', lapsed: 'expired' }));
    await act(() => result.current.confirm());
    expect(confirms(sent)).toEqual([]);

    const moved = stub(() => porchPreview());
    const second = renderHook(
      ({ revision }: { revision: number }) => useHomeEntityBaseline(moved.api, 'box-a', revision),
      { wrapper, initialProps: { revision: 41 } },
    );
    await act(() => second.result.current.preview(41, porch));
    second.rerender({ revision: 42 });
    await waitFor(() => expect(second.result.current.state).toMatchObject({ lapsed: 'moved' }));
    expect(second.result.current.mayConfirm).toBe(false);
    await act(() => second.result.current.confirm());
    expect(confirms(moved.sent)).toEqual([]);
  });

  it('forgets the token on Cancel and on another Home box', async () => {
    const { api, sent } = stub(() => porchPreview());
    const { wrapper } = wrapperOf();
    const { result, rerender } = renderHook(
      ({ box }: { box: string }) => useHomeEntityBaseline(api, box, 41),
      {
        wrapper,
        initialProps: { box: 'box-a' },
      },
    );
    await act(() => result.current.preview(41, porch));
    act(() => result.current.cancel());
    expect(result.current.state.status).toBe('idle');
    await act(() => result.current.confirm());
    await act(() => result.current.preview(41, porch));
    rerender({ box: 'box-b' });
    await waitFor(() => expect(result.current.state.status).toBe('idle'));
    await act(() => result.current.confirm());
    expect(confirms(sent)).toEqual([]);
  });

  it('says a refusal and reads the coverage again before the owner previews again', async () => {
    const { api, sent } = stub((input) =>
      input.action === 'summary'
        ? summary(43)
        : input.action === 'baseline.preview'
          ? porchPreview()
          : { status: 'refused', why: 'stale', revision: 43 },
    );
    const { wrapper } = wrapperOf();
    const { result } = renderHook(
      () => ({ cov: useHomeEntities(api, AT_HOME), base: useHomeEntityBaseline(api, 'box-a', 41) }),
      { wrapper },
    );
    await waitFor(() => expect(result.current.cov.access.view).toBe('coverage'));
    await act(() => result.current.base.preview(41, porch));
    await act(() => result.current.base.confirm());
    expect(result.current.base.state).toMatchObject({ status: 'refused', why: 'stale', at: 'confirm' });
    await waitFor(() => expect(sent.filter((s) => s.action === 'summary')).toHaveLength(2));
    await act(() => result.current.base.retry());
    expect(confirms(sent)).toHaveLength(1);
  });
});
