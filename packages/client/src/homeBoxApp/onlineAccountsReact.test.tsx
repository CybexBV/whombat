// @vitest-environment jsdom
/**
 * The owner's online accounts in React (Home API 2.35): nobody but the owner, connected on the home network or the
 * box's own Link, is ever asked for them; leaving those routes forgets what was read; a change names the revision seen
 * and is sent once per press; a lost answer reads the accounts again and sends nothing again; a refusal reads again;
 * another Home box drops what this one said.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { HomeRole, HomeRoute } from '@whombat/home-api/v2';
import { MEDIA_ANSWERS, MEDIA_CALL_EXAMPLES, MEDIA_REFS } from '@whombat/home-api/v2/examples';
import { createElement, type ReactNode } from 'react';
import { describe, expect, it } from 'vitest';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import type { HomeAppApi } from './api';
import { HOME_ONLINE_KEY, useHomeOnline, useHomeOnlineChange } from './onlineAccountsReact';
import { makeHomeBoxQueryClient } from './react';

type Input = Record<string, unknown>;
const V35 = { major: 2, minor: 35 } as const;
const PAGE = MEDIA_CALL_EXAMPLES.online.output;
const AFTER = { ...PAGE, revision: MEDIA_REFS.onlineAfter, on: true };

function stub(set: (input: Input, n: number) => unknown = () => MEDIA_CALL_EXAMPLES['online.set'].output) {
  const reads: Input[] = [];
  const sets: Input[] = [];
  let changed = false;
  const api: HomeAppApi = {
    call: (async (call: string, input: Input) => {
      if (call === 'online') {
        reads.push(input);
        return changed ? AFTER : PAGE;
      }
      if (call === 'online.set') {
        sets.push(input);
        const out = set(input, sets.length);
        changed = true;
        return out;
      }
      throw new Error(`unexpected call ${call}`);
    }) as HomeAppApi['call'],
  };
  return { api, reads, sets };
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

describe('reading the accounts', () => {
  it('never asks anyone but the owner, on the owner’s own routes, from 2.35', async () => {
    const { api, reads } = stub();
    const { wrapper } = wrapperOf();
    const cases = [
      asker('admin'),
      asker('member'),
      asker(null),
      asker('owner', 'whombat'),
      asker('owner', null, false),
      { ...asker('owner'), version: { major: 2, minor: 34 } },
    ];
    for (const o of cases) {
      const { result, unmount } = renderHook(() => useHomeOnline(api, o), { wrapper });
      await act(async () => {});
      expect(result.current.data).toBeNull();
      expect(result.current.loading).toBe(false);
      unmount();
    }
    expect(reads).toEqual([]);
  });

  it('reads once for the owner at home, and forgets it when the session moves to a Whombat’s route', async () => {
    const { api, reads } = stub();
    const { qc, wrapper } = wrapperOf();
    const { result, rerender } = renderHook((o: ReturnType<typeof asker>) => useHomeOnline(api, o), {
      wrapper,
      initialProps: asker('owner'),
    });
    await waitFor(() => expect(result.current.data?.status).toBe('accounts'));
    expect(reads).toHaveLength(1);
    rerender(asker('owner', 'whombat'));
    expect(result.current.data).toBeNull();
    expect(result.current.access).toEqual({ view: 'away', why: 'route' });
    await waitFor(() => expect(qc.getQueryData(HOME_ONLINE_KEY)).toBeUndefined());
    expect(reads).toHaveLength(1);
  });

  it('forgets what was read when the person is no longer the owner', async () => {
    const { api } = stub();
    const { qc, wrapper } = wrapperOf();
    const { result, rerender } = renderHook((o: ReturnType<typeof asker>) => useHomeOnline(api, o), {
      wrapper,
      initialProps: asker('owner'),
    });
    await waitFor(() => expect(result.current.data).not.toBeNull());
    rerender(asker('admin'));
    expect(result.current.data).toBeNull();
    await waitFor(() => expect(qc.getQueryData(HOME_ONLINE_KEY)).toBeUndefined());
  });
});

describe('the owner’s changes', () => {
  it('sends a change once, at the revision seen, and reads the accounts again', async () => {
    const { api, reads, sets } = stub();
    const { wrapper } = wrapperOf();
    const { result } = renderHook(
      () => ({ online: useHomeOnline(api, asker('owner')), change: useHomeOnlineChange(api, 'box-a') }),
      { wrapper },
    );
    await waitFor(() => expect(result.current.online.data?.status).toBe('accounts'));
    await act(() => result.current.change.send({ kind: 'switch', on: true }, MEDIA_REFS.online));
    expect(sets).toEqual([{ action: 'switch', revision: MEDIA_REFS.online, on: true }]);
    expect(result.current.change.state).toMatchObject({ status: 'done', revision: MEDIA_REFS.onlineAfter });
    await waitFor(() => expect(reads).toHaveLength(2));
    await waitFor(() =>
      expect(result.current.online.data).toMatchObject({ revision: MEDIA_REFS.onlineAfter, on: true }),
    );
  });

  it('reads again after a lost answer and sends nothing again, so nothing happens twice', async () => {
    const { api, reads, sets } = stub(() => {
      throw new HomeBoxV2Error({ code: 'unreachable', since: new Date().toISOString() });
    });
    const { wrapper } = wrapperOf();
    const { result } = renderHook(
      () => ({ online: useHomeOnline(api, asker('owner')), change: useHomeOnlineChange(api, 'box-a') }),
      { wrapper },
    );
    await waitFor(() => expect(result.current.online.data).not.toBeNull());
    const renew = {
      kind: 'renew',
      account: MEDIA_REFS.kitchen,
      label: 'Kitchen appliances',
      days: 90,
    } as const;
    await act(() => result.current.change.send(renew, MEDIA_REFS.online));
    expect(result.current.change.state).toMatchObject({ status: 'lost' });
    await waitFor(() => expect(reads).toHaveLength(2));
    // Read again, and nothing sent again with it; the hook offers no way to resend the old revision.
    await waitFor(() => expect(result.current.online.reading).toBe(false));
    expect(sets).toHaveLength(1);
    expect('retry' in result.current.change).toBe(false);
    act(() => result.current.change.dismiss());
    expect(result.current.change.state.status).toBe('idle');
  });

  it('says a refusal, changes nothing and reads again', async () => {
    const { api, reads } = stub(() => MEDIA_ANSWERS.onlineStale);
    const { wrapper } = wrapperOf();
    const { result } = renderHook(
      () => ({ online: useHomeOnline(api, asker('owner')), change: useHomeOnlineChange(api, 'box-a') }),
      { wrapper },
    );
    await waitFor(() => expect(result.current.online.data).not.toBeNull());
    await act(() => result.current.change.send({ kind: 'switch', on: false }, MEDIA_REFS.online));
    expect(result.current.change.state).toMatchObject({ status: 'refused', why: 'stale' });
    await waitFor(() => expect(reads).toHaveLength(2));
  });

  it('sends one change at a time, and an answer for another Home box is dropped', async () => {
    let answer: (v: unknown) => void = () => {};
    const { api, sets } = stub(() => new Promise((r) => (answer = r)));
    const { wrapper } = wrapperOf();
    const { result, rerender } = renderHook((box: string) => useHomeOnlineChange(api, box), {
      wrapper,
      initialProps: 'box-a',
    });
    let first: Promise<unknown> = Promise.resolve();
    act(() => {
      first = result.current.send({ kind: 'switch', on: true }, MEDIA_REFS.online);
    });
    expect(result.current.sending).toBe(true);
    await act(async () => {
      expect(await result.current.send({ kind: 'switch', on: true }, MEDIA_REFS.online)).toEqual({
        status: 'idle',
      });
    });
    expect(sets).toHaveLength(1);
    rerender('box-b');
    await act(async () => {
      answer(MEDIA_CALL_EXAMPLES['online.set'].output);
      await first;
    });
    expect(result.current.state).toEqual({ status: 'idle' });
  });
});
