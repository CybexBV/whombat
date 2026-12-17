// @vitest-environment jsdom
/**
 * The maintenance review in React (Home API 2.35): a member, an older Home box or a session that isn't open is never
 * asked; pages are read on by their cursor and a job read twice shows once; pages of different revisions start the
 * list over and say so; `none` says nothing was brought in; a confirmation names the revision seen and is sent once; a
 * lost answer reads the review again and sends nothing again; a refusal reads again.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { HomeRole, HomeRoute, MaintenanceRow } from '@whombat/home-api/v2';
import { MEDIA_ANSWERS, MEDIA_CALL_EXAMPLES, MEDIA_REFS } from '@whombat/home-api/v2/examples';
import { createElement, type ReactNode } from 'react';
import { describe, expect, it } from 'vitest';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import type { HomeAppApi } from './api';
import { useHomeMaintenanceConfirm, useHomeMaintenanceReview } from './maintenanceReviewReact';
import { makeHomeBoxQueryClient } from './react';

type Input = Record<string, unknown>;
const V35 = { major: 2, minor: 35 } as const;
const REVIEW = MEDIA_CALL_EXAMPLES['migration.maintenance'].output;
const [PURGE, BACKUP, SHELL] = REVIEW.rows as unknown as [MaintenanceRow, MaintenanceRow, MaintenanceRow];
const page1 = (revision = 4) => ({ ...REVIEW, revision, rows: [PURGE, BACKUP], next: 'after-backup' });
const page2 = (revision = 4) => ({ ...REVIEW, revision, rows: [BACKUP, SHELL], next: null });

function stub(
  read: (input: Input, n: number) => unknown,
  confirm: (input: Input) => unknown = () => MEDIA_CALL_EXAMPLES['migration.maintenance.confirm'].output,
) {
  const reads: Input[] = [];
  const confirms: Input[] = [];
  const api: HomeAppApi = {
    call: (async (call: string, input: Input) => {
      if (call === 'migration.maintenance') {
        reads.push(input);
        return read(input, reads.length);
      }
      if (call === 'migration.maintenance.confirm') {
        confirms.push(input);
        return confirm(input);
      }
      throw new Error(`unexpected call ${call}`);
    }) as HomeAppApi['call'],
  };
  return { api, reads, confirms };
}

function wrapperOf() {
  const qc = makeHomeBoxQueryClient();
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client: qc }, children);
  return { qc, wrapper };
}

const asker = (role: HomeRole | null, route: HomeRoute | null = 'home_network', connected = true) => ({
  version: V35,
  role,
  route,
  connected,
});
const paged = (input: Input) => (input.after ? page2() : page1());

describe('reading the review', () => {
  it('never asks a member, an older Home box or a session that isn’t open', async () => {
    const { api, reads } = stub(paged);
    const { wrapper } = wrapperOf();
    for (const o of [
      asker('member'),
      asker(null),
      asker('owner', null, false),
      { ...asker('owner'), version: { major: 2, minor: 34 } },
    ]) {
      const { result, unmount } = renderHook(() => useHomeMaintenanceReview(api, o), { wrapper });
      await act(async () => {});
      expect(result.current.review).toBeNull();
      expect(result.current.rows).toEqual([]);
      unmount();
    }
    expect(reads).toEqual([]);
  });

  it('reads an admin’s review through a Whombat too, page by page, each job once', async () => {
    const { api, reads } = stub(paged);
    const { wrapper } = wrapperOf();
    const { result } = renderHook(() => useHomeMaintenanceReview(api, asker('admin', 'whombat')), {
      wrapper,
    });
    await waitFor(() => expect(result.current.review?.revision).toBe(4));
    expect(result.current.access).toMatchObject({ view: 'shown', confirm: false, why: 'admin' });
    expect(result.current.hasMore).toBe(true);
    act(() => result.current.more());
    await waitFor(() => expect(result.current.rows).toHaveLength(3));
    expect(result.current.rows.map((r) => r.ref)).toEqual([
      MEDIA_REFS.purge,
      MEDIA_REFS.backup,
      MEDIA_REFS.shell,
    ]);
    expect(reads).toEqual([{}, { after: 'after-backup' }]);
    expect(result.current.hasMore).toBe(false);
  });

  it('starts over when a page names another revision, and says so', async () => {
    let changed = false;
    const { api, reads } = stub((input) => {
      if (!input.after) return page1(changed ? 5 : 4);
      // The review changes between the first page and the second.
      changed = true;
      return page2(5);
    });
    const { wrapper } = wrapperOf();
    const { result } = renderHook(() => useHomeMaintenanceReview(api, asker('owner')), { wrapper });
    await waitFor(() => expect(result.current.review).not.toBeNull());
    act(() => result.current.more());
    await waitFor(() => expect(result.current.restarted).toBe(true));
    await waitFor(() => expect(result.current.review?.revision).toBe(5));
    expect(reads.filter((r) => !r.after).length).toBeGreaterThanOrEqual(2);
    expect(result.current.rows.map((r) => r.ref)).toEqual([MEDIA_REFS.purge, MEDIA_REFS.backup]);
  });

  it('says nothing was brought in', async () => {
    const { api } = stub(() => ({ status: 'none' }));
    const { wrapper } = wrapperOf();
    const { result } = renderHook(() => useHomeMaintenanceReview(api, asker('owner')), { wrapper });
    await waitFor(() => expect(result.current.none).toBe(true));
    expect(result.current.review).toBeNull();
  });
});

describe('the owner’s confirmation', () => {
  it('sends it once, at the revision seen, and reads the review again', async () => {
    const { api, reads, confirms } = stub(() => page2());
    const { wrapper } = wrapperOf();
    const { result } = renderHook(
      () => ({
        review: useHomeMaintenanceReview(api, asker('owner')),
        confirm: useHomeMaintenanceConfirm(api, 'box-a'),
      }),
      { wrapper },
    );
    await waitFor(() => expect(result.current.review.revision).toBe(4));
    await act(() => result.current.confirm.send(MEDIA_REFS.purge, true, 4));
    expect(confirms).toEqual([{ revision: 4, ref: MEDIA_REFS.purge, confirm: true }]);
    expect(result.current.confirm.state).toMatchObject({ status: 'done', confirm: true });
    await waitFor(() => expect(reads).toHaveLength(2));
  });

  it('reads again after a lost answer and sends nothing again', async () => {
    const { api, reads, confirms } = stub(
      () => page2(),
      () => {
        throw new HomeBoxV2Error({ code: 'tunnel', problem: 'closed' });
      },
    );
    const { wrapper } = wrapperOf();
    const { result } = renderHook(
      () => ({
        review: useHomeMaintenanceReview(api, asker('owner')),
        confirm: useHomeMaintenanceConfirm(api, 'box-a'),
      }),
      { wrapper },
    );
    await waitFor(() => expect(result.current.review.revision).toBe(4));
    await act(() => result.current.confirm.send(MEDIA_REFS.backup, true, 4));
    expect(result.current.confirm.state).toMatchObject({ status: 'lost', ref: MEDIA_REFS.backup });
    await waitFor(() => expect(reads).toHaveLength(2));
    await waitFor(() => expect(result.current.review.reading).toBe(false));
    expect(confirms).toHaveLength(1);
  });

  it('says a refusal and reads again', async () => {
    const { api, reads } = stub(
      () => page2(),
      () => MEDIA_ANSWERS.confirmStays,
    );
    const { wrapper } = wrapperOf();
    const { result } = renderHook(
      () => ({
        review: useHomeMaintenanceReview(api, asker('owner')),
        confirm: useHomeMaintenanceConfirm(api, 'box-a'),
      }),
      { wrapper },
    );
    await waitFor(() => expect(result.current.review.revision).toBe(4));
    await act(() => result.current.confirm.send(MEDIA_REFS.shell, true, 4));
    expect(result.current.confirm.state).toMatchObject({ status: 'refused', why: 'stays' });
    await waitFor(() => expect(reads).toHaveLength(2));
  });
});
