// @vitest-environment jsdom
/**
 * Groups in React (Home API 2.26): an older box, an admin and a Whombat's route are never asked; a list the groups
 * changed under starts over; and an owner's change goes as preview then confirm, the confirmation once, with the
 * preview's own token and one request id. When its answer doesn't come, Try again sends exactly the same confirmation
 * while the token holds, and nothing after it ran out. Another Home box or person never gets a held preview.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { GroupsOutput, GroupsSummary } from '@whombat/home-api/v2';
import { GROUP_EXAMPLES, GROUP_ROWS, GROUP_TOKENS, GROUPS_SUMMARY } from '@whombat/home-api/v2/examples';
import { createElement, type ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import type { HomeAppApi } from './api';
import { homeGroupApproveChange } from './groups';
import { useHomeGroupChange, useHomeGroups, useHomeGroupsList } from './groupsReact';
import { applyHomeLiveMessage } from './live';
import { homeAppQueryKey, makeHomeBoxQueryClient } from './react';

type Input = { action: string; after?: string; request?: string; confirm?: string; revision?: number };

function stub(answer: (input: Input, n: number) => unknown) {
  const sent: Input[] = [];
  const api: HomeAppApi = {
    call: (async (call: string, input: Input) => {
      if (call !== 'groups') throw new Error(`unexpected call ${call}`);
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

const fresh = (revision = 52): GroupsSummary =>
  ({ ...GROUPS_SUMMARY, revision, checked: new Date(Date.now() - 1000).toISOString() }) as GroupsSummary;
const summaryOut = (revision = 52): GroupsOutput => ({ status: 'summary', summary: fresh(revision) });
const V26 = { major: 2, minor: 26 } as const;
const owner = { version: V26, role: 'owner', route: 'home_network', connected: true } as const;

/** The approval preview with a token that holds for five minutes from now. */
const approvePreview = (minutes = 5) => ({
  ...GROUP_EXAMPLES.approvePreview.output,
  expires: new Date(Date.now() + minutes * 60_000).toISOString(),
});
const saved = () => ({
  ...GROUP_EXAMPLES.confirm.output,
  request: undefined as unknown as string,
  summary: { ...GROUP_EXAMPLES.confirm.output.summary, checked: new Date().toISOString() },
});

afterEach(() => {
  vi.useRealTimers();
});

describe('who is asked', () => {
  it('never asks a box below 2.26, an admin or through a Whombat', () => {
    const { api, sent } = stub(() => summaryOut());
    const { wrapper } = wrapperOf();
    const older = renderHook(() => useHomeGroups(api, { ...owner, version: { major: 2, minor: 25 } }), {
      wrapper,
    });
    expect(older.result.current.access).toEqual({ view: 'older' });
    const admin = renderHook(() => useHomeGroups(api, { ...owner, role: 'admin' }), { wrapper });
    expect(admin.result.current.access).toEqual({ view: 'unavailable', why: 'owner' });
    const relay = renderHook(() => useHomeGroups(api, { ...owner, route: 'whombat' }), { wrapper });
    expect(relay.result.current.access).toEqual({ view: 'unavailable', why: 'route' });
    expect(sent).toEqual([]);
  });

  it('forgets what it read once the person is no longer the owner', async () => {
    const { api } = stub(() => summaryOut());
    const { qc, wrapper } = wrapperOf();
    const { result, rerender } = renderHook(
      ({ role }: { role: 'owner' | 'admin' }) => useHomeGroups(api, { ...owner, role }),
      { wrapper, initialProps: { role: 'owner' } },
    );
    await waitFor(() => expect(result.current.access.view).toBe('groups'));
    rerender({ role: 'admin' });
    // A disabled read may stay listed for the mounted hook, but no answer about the groups is held any more.
    await waitFor(() =>
      expect(
        qc
          .getQueryCache()
          .findAll({ predicate: (q) => JSON.stringify(q.queryKey).includes('"groups"') })
          .filter((q) => q.state.data !== undefined),
      ).toEqual([]),
    );
    expect(result.current.access).toEqual({ view: 'unavailable', why: 'owner' });
  });

  it('reads again when the Home box says rules or devices changed', async () => {
    const { api, sent } = stub(() => summaryOut());
    const { qc, wrapper } = wrapperOf();
    const { result } = renderHook(() => useHomeGroups(api, owner), { wrapper });
    await waitFor(() => expect(result.current.access.view).toBe('groups'));
    act(() => {
      applyHomeLiveMessage(qc, { kind: 'changed', what: ['devices'] } as never);
    });
    await waitFor(() => expect(sent.filter((s) => s.action === 'summary')).toHaveLength(2));
  });
});

describe('the list', () => {
  it('reads on while a page says there’s more, and starts over when the groups changed under it', async () => {
    const rows = Object.values(GROUP_ROWS);
    let revision = 52;
    const { api, sent } = stub((input) => {
      if (input.after === 'c_two') {
        revision = 53;
        return { status: 'refused', why: 'stale', revision };
      }
      return input.after
        ? { status: 'groups', revision, rows: rows.slice(3), next: null }
        : { status: 'groups', revision, rows: rows.slice(0, 3), next: revision === 52 ? 'c_two' : null };
    });
    const { wrapper } = wrapperOf();
    const { result } = renderHook(() => useHomeGroupsList(api, 'all', null), { wrapper });
    await waitFor(() => expect(result.current.items).toHaveLength(3));
    act(() => result.current.more());
    await waitFor(() => expect(result.current.restarted).toBe(true));
    await waitFor(() => expect(result.current.revision).toBe(53));
    expect(sent.map((s) => s.after ?? null)).toEqual([null, 'c_two', null]);
    expect(result.current.error).toBeNull();
  });
});

describe('the owner’s changes', () => {
  const at = { box: 'box-a', person: 'hp_mara' };
  const approve = homeGroupApproveChange(GROUP_ROWS.studyPower as never);

  it('previews, then confirms once with the preview’s own token and a request id', async () => {
    const { api, sent } = stub((input) =>
      input.action === 'preview' ? approvePreview() : { ...saved(), request: input.request },
    );
    const { qc, wrapper } = wrapperOf();
    const { result } = renderHook(() => useHomeGroupChange(api, at), { wrapper });
    await act(async () => {
      await result.current.preview(approve, 52, 'Study power');
    });
    expect(result.current.state).toMatchObject({ status: 'preview', expired: false });
    expect(sent[0]).toEqual({ action: 'preview', revision: 52, change: approve });
    await act(async () => {
      await result.current.confirm();
    });
    expect(sent[1]).toMatchObject({ action: 'confirm', confirm: GROUP_TOKENS.studyApprove });
    expect(sent[1]?.request).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
    expect(sent).toHaveLength(2);
    expect(result.current.state).toMatchObject({ status: 'saved', name: 'Study power' });
    // The saved answer's summary is the groups' now, without another read.
    expect(qc.getQueryData<GroupsOutput>(homeAppQueryKey('groups', { action: 'summary' }))).toMatchObject({
      status: 'summary',
      summary: { revision: 53, held: 1 },
    });
  });

  it('sends the same confirmation again on Try again when no answer came, never a new one', async () => {
    let lose = true;
    const { api, sent } = stub((input) => {
      if (input.action === 'preview') return approvePreview();
      if (lose) {
        lose = false;
        throw new HomeBoxV2Error({ code: 'unreachable', since: new Date().toISOString() });
      }
      return { ...saved(), request: input.request, again: true };
    });
    const { wrapper } = wrapperOf();
    const { result, unmount } = renderHook(() => useHomeGroupChange(api, at), { wrapper });
    await act(async () => {
      await result.current.preview(approve, 52, 'Study power');
    });
    await act(async () => {
      await result.current.confirm();
    });
    expect(result.current.state).toMatchObject({ status: 'lost', expired: false });
    unmount();
    // Leaving and coming back still offers Try again with the same request.
    const again = renderHook(() => useHomeGroupChange(api, at), { wrapper });
    expect(again.result.current.state).toMatchObject({ status: 'lost' });
    await act(async () => {
      await again.result.current.retry();
    });
    const confirms = sent.filter((s) => s.action === 'confirm');
    expect(confirms).toHaveLength(2);
    expect(confirms[1]).toEqual(confirms[0]);
    expect(again.result.current.state).toMatchObject({ status: 'saved' });
  });

  it('sends nothing once the preview ran out', async () => {
    const { api, sent } = stub((input) => (input.action === 'preview' ? approvePreview(0.001) : saved()));
    const { wrapper } = wrapperOf();
    const { result } = renderHook(() => useHomeGroupChange(api, at), { wrapper });
    await act(async () => {
      await result.current.preview(approve, 52, 'Study power');
    });
    await waitFor(() => expect(result.current.state).toMatchObject({ status: 'preview', expired: true }));
    await act(async () => {
      await result.current.confirm();
    });
    expect(sent.filter((s) => s.action === 'confirm')).toEqual([]);
  });

  it('reads again after a refusal, and lets the owner preview again', async () => {
    const { api, sent } = stub((input) => {
      if (input.action === 'preview') return approvePreview();
      if (input.action === 'confirm') return GROUP_EXAMPLES.stale.output;
      return summaryOut(54);
    });
    const { wrapper } = wrapperOf();
    const groups = renderHook(() => useHomeGroups(api, owner), { wrapper });
    await waitFor(() => expect(groups.result.current.access.view).toBe('groups'));
    const { result } = renderHook(() => useHomeGroupChange(api, at), { wrapper });
    await act(async () => {
      await result.current.preview(approve, 52, 'Study power');
    });
    await act(async () => {
      await result.current.confirm();
    });
    expect(result.current.state).toMatchObject({ status: 'refused', why: 'stale', at: 'confirm' });
    await waitFor(() => expect(sent.filter((s) => s.action === 'summary').length).toBeGreaterThanOrEqual(2));
  });

  it('drops a held preview for another Home box or person, and never sends it there', async () => {
    const { api, sent } = stub(() => approvePreview());
    const { wrapper } = wrapperOf();
    const { result, rerender } = renderHook(
      (p: { box: string; person: string }) => useHomeGroupChange(api, p),
      {
        wrapper,
        initialProps: at,
      },
    );
    await act(async () => {
      await result.current.preview(approve, 52, 'Study power');
    });
    expect(result.current.state.status).toBe('preview');
    rerender({ box: 'box-b', person: 'hp_mara' });
    expect(result.current.state).toEqual({ status: 'idle' });
    await act(async () => {
      await result.current.confirm();
    });
    rerender({ box: 'box-a', person: 'hp_ines' });
    expect(result.current.state).toEqual({ status: 'idle' });
    expect(sent.filter((s) => s.action === 'confirm')).toEqual([]);
  });

  it('says a preview failed without changing anything', async () => {
    const { api } = stub(() => {
      throw new HomeBoxV2Error({ code: 'unreachable', since: new Date().toISOString() });
    });
    const { wrapper } = wrapperOf();
    const { result } = renderHook(() => useHomeGroupChange(api, at), { wrapper });
    await act(async () => {
      await result.current.preview(approve, 52, 'Study power');
    });
    expect(result.current.state).toMatchObject({ status: 'failed', at: 'preview' });
  });
});
