// @vitest-environment jsdom
/**
 * Signing an online account in, in React (Home API 2.41), over the stand-in Home box and provider: nothing is asked
 * but by the owner at home on a 2.41 Home box; the code shows only from the start that asked for it, at the revision
 * seen, and goes when the session, the route or the Home box changes, when it runs out and when it is cancelled;
 * nothing is checked, retried or sent again by itself; a lost answer is said and nothing more is sent; signing in reads
 * the accounts again.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import type { HomeRoute, OnlineAccountRow } from '@whombat/home-api/v2';
import { createElement, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HomeAppApi } from './api';
import { createFakeOnlineHome } from './fakeOnlineHome';
import { HOME_ONLINE_KEY } from './onlineAccountsReact';
import {
  HOME_ONLINE_SIGN_IN_TICK,
  type HomeOnlineSignInFor,
  type HomeOnlineSignInOptions,
  useHomeOnlineSignIn,
} from './onlineSignInReact';
import { makeHomeBoxQueryClient } from './react';

const START = Date.parse('2026-12-17T19:15:00Z');
const KITCHEN: OnlineAccountRow = {
  account: 'oa_7d2c9e4b1a6f3058',
  provider: 'home_connect',
  label: 'Birch Row kitchen',
  status: 'needs_sign_in',
  on: true,
  requested: ['identify', 'monitor'],
  granted: [],
  unused: [],
  consentUntil: new Date(START + 90 * 86_400_000).toISOString(),
  signedIn: null,
  revoked: null,
  failure: null,
  quota: { perDay: 300, perMinute: 6, usedToday: 0 },
  lastSuccess: null,
  appliances: [],
};
const FOR: HomeOnlineSignInFor = {
  account: KITCHEN.account,
  provider: 'home_connect',
  label: KITCHEN.label,
  scopes: ['identify', 'monitor'],
};
const SESSION = { opened: 1 };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(START);
  HOME_ONLINE_SIGN_IN_TICK.ms = 10;
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  HOME_ONLINE_SIGN_IN_TICK.ms = 1_000;
});

function setup(over: { before?: (call: string) => void | Promise<void> } = {}) {
  const box = createFakeOnlineHome({ rows: [KITCHEN], ...(over.before ? { before: over.before } : {}) });
  const qc = makeHomeBoxQueryClient();
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client: qc }, children);
  const signIns = () => box.callsOf('online.signIn');
  return { box, qc, wrapper, signIns };
}

const options = (over: Partial<HomeOnlineSignInOptions> = {}): HomeOnlineSignInOptions => ({
  box: 'box-a',
  session: SESSION,
  version: { major: 2, minor: 41 },
  role: 'owner',
  route: 'home_network',
  revision: `${'0'.repeat(31)}1`,
  ...over,
});

function render(api: HomeAppApi, wrapper: (p: { children: ReactNode }) => ReactNode, o = options()) {
  return renderHook((props: HomeOnlineSignInOptions) => useHomeOnlineSignIn(api, props), {
    wrapper,
    initialProps: o,
  });
}

async function started(result: { current: ReturnType<typeof useHomeOnlineSignIn> }) {
  await act(async () => {
    await result.current.start(FOR);
  });
  const s = result.current.state;
  if (s.step !== 'code') throw new Error(`no code: ${JSON.stringify(s)}`);
  return s.code;
}

describe('who may sign in', () => {
  it.each<[string, Partial<HomeOnlineSignInOptions>]>([
    ['an admin', { role: 'admin' }],
    ['through the box’s own Link', { route: 'own_link' as HomeRoute }],
    ['through a Whombat', { route: 'whombat' as HomeRoute }],
    ['below 2.41', { version: { major: 2, minor: 40 } }],
    ['without a session', { session: null }],
    ['before the accounts were read', { revision: null }],
  ])('asks nothing for %s', async (_, over) => {
    const { box, wrapper, signIns } = setup();
    const { result } = render(box.api, wrapper, options(over));
    expect(result.current.mayStart).toBe(false);
    await act(async () => {
      await result.current.start(FOR);
    });
    expect(signIns()).toEqual([]);
    expect(result.current.state.step).toBe('ready');
  });
});

describe('a sign-in the owner starts', () => {
  it('shows the code, checks only when asked and allowed, and signs in', async () => {
    const { box, qc, wrapper, signIns } = setup();
    const { result } = render(box.api, wrapper, options({ revision: box.revision() }));
    const code = await started(result);
    expect(signIns()).toEqual([
      {
        action: 'start',
        revision: box.revision(),
        account: KITCHEN.account,
        scopes: ['identify', 'monitor'],
      },
    ]);
    expect(code.verification).toBe(box.provider.page);
    // Too soon to check: nothing goes.
    expect(result.current.mayCheck).toBe(false);
    await act(async () => {
      await result.current.check();
    });
    expect(signIns()).toHaveLength(1);
    // Time passes on screen, and nothing is asked by itself.
    vi.setSystemTime(code.checkAfter);
    await waitFor(() => expect(result.current.mayCheck).toBe(true));
    expect(signIns()).toHaveLength(1);
    await act(async () => {
      await result.current.check();
    });
    expect(result.current.state).toMatchObject({ step: 'code', said: { kind: 'pending', wait: null } });
    box.provider.approve(code.userCode);
    vi.setSystemTime(code.checkAfter + 5_000);
    await waitFor(() => expect(result.current.mayCheck).toBe(true));
    const invalidate = vi.spyOn(qc, 'invalidateQueries');
    await act(async () => {
      await result.current.check();
    });
    expect(result.current.state).toMatchObject({ step: 'signed_in', account: { account: KITCHEN.account } });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: HOME_ONLINE_KEY });
    expect(signIns().map((i) => (i as { action: string }).action)).toEqual(['start', 'check', 'check']);
  });

  it('goes when it runs out, without a call', async () => {
    const { box, wrapper, signIns } = setup();
    const { result } = render(box.api, wrapper, options({ revision: box.revision() }));
    const code = await started(result);
    vi.setSystemTime(code.expires);
    await waitFor(() =>
      expect(result.current.state).toMatchObject({ step: 'ready', said: { kind: 'ended', why: 'expired' } }),
    );
    expect(signIns()).toHaveLength(1);
  });

  it('cancelling puts the code away at once and sends one cancel', async () => {
    const { box, wrapper, signIns } = setup();
    const { result } = render(box.api, wrapper, options({ revision: box.revision() }));
    const code = await started(result);
    await act(async () => {
      await result.current.cancel();
    });
    expect(result.current.state).toMatchObject({ step: 'ready', said: { kind: 'cancelled' } });
    expect(signIns()).toEqual([
      expect.objectContaining({ action: 'start' }),
      { action: 'cancel', handle: code.handle },
    ]);
    expect(box.signIn.held()).toBeNull();
  });

  it.each<[string, Partial<HomeOnlineSignInOptions>]>([
    ['a new session', { session: { opened: 2 } }],
    ['another route', { route: 'own_link' }],
    ['another Home box', { box: 'box-b' }],
    ['another role', { role: 'admin' }],
  ])('%s forgets the code and sends nothing', async (_, over) => {
    const { box, wrapper, signIns } = setup();
    const o = options({ revision: box.revision() });
    const { result, rerender } = render(box.api, wrapper, o);
    await started(result);
    rerender({ ...o, ...over });
    expect(result.current.state).toMatchObject({ step: 'ready', said: { kind: 'session' } });
    expect(JSON.stringify(result.current.state)).not.toMatch(/osi_|userCode|verification/);
    expect(signIns()).toHaveLength(1);
  });
});

describe('answers bound to what asked them', () => {
  it('drops a start’s code that comes after the session changed', async () => {
    let release = () => {};
    const held = new Promise<void>((r) => {
      release = r;
    });
    const { box, wrapper } = setup({ before: (call) => (call === 'online.signIn' ? held : undefined) });
    const o = options({ revision: box.revision() });
    const { result, rerender } = render(box.api, wrapper, o);
    let pending: Promise<void> = Promise.resolve();
    act(() => {
      pending = result.current.start(FOR);
    });
    expect(result.current.state.step).toBe('starting');
    rerender({ ...o, session: { opened: 2 } });
    release();
    await act(async () => {
      await pending;
    });
    expect(result.current.state).toMatchObject({ step: 'ready', said: { kind: 'session' } });
  });

  it('drops a code from a start at a revision the owner no longer sees', async () => {
    let release = () => {};
    const held = new Promise<void>((r) => {
      release = r;
    });
    const { box, wrapper } = setup({ before: (call) => (call === 'online.signIn' ? held : undefined) });
    const o = options({ revision: box.revision() });
    const { result, rerender } = render(box.api, wrapper, o);
    let pending: Promise<void> = Promise.resolve();
    act(() => {
      pending = result.current.start(FOR);
    });
    rerender({ ...o, revision: 'f'.repeat(32) });
    release();
    await act(async () => {
      await pending;
    });
    expect(result.current.state).toMatchObject({ step: 'ready', said: { kind: 'refused', why: 'stale' } });
  });

  it('drops an answer from a session the app says ended', async () => {
    const { box, wrapper } = setup();
    let open = true;
    const api: HomeAppApi = { ...box.api, call: box.api.call, reviewSession: () => () => open };
    const { result } = render(api, wrapper, options({ revision: box.revision() }));
    await started(result);
    open = false;
    await waitFor(() =>
      expect(result.current.state).toMatchObject({ step: 'ready', said: { kind: 'session' } }),
    );
  });

  it('drops a start’s answer for another account, with its code', async () => {
    const { box, wrapper } = setup();
    const api: HomeAppApi = {
      call: (async (call: string, input: unknown) => {
        const out = await box.api.call(call as 'online.signIn', input as never);
        return { ...(out as object), account: 'oa_0000000000000fff' };
      }) as HomeAppApi['call'],
    };
    const { result } = render(api, wrapper, options({ revision: box.revision() }));
    await act(async () => {
      await result.current.start(FOR);
    });
    expect(result.current.state).toMatchObject({ step: 'ready' });
    expect(JSON.stringify(result.current.state)).not.toMatch(/osi_/);
  });
});

describe('nothing by itself', () => {
  it('a lost check keeps the code and sends nothing again', async () => {
    let drop = false;
    const { box, wrapper, signIns } = setup({
      before: () => {
        if (drop) throw new Error('the line dropped');
      },
    });
    const { result } = render(box.api, wrapper, options({ revision: box.revision() }));
    const code = await started(result);
    vi.setSystemTime(code.checkAfter);
    await waitFor(() => expect(result.current.mayCheck).toBe(true));
    drop = true;
    await act(async () => {
      await result.current.check();
    });
    expect(result.current.state).toMatchObject({ step: 'code', said: { kind: 'lost', during: 'check' } });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 60));
    });
    expect(signIns()).toHaveLength(2);
  });

  it('a lost start says so and sends nothing again', async () => {
    const { box, wrapper, signIns } = setup({
      before: (call) => {
        if (call === 'online.signIn') throw new Error('the line dropped');
      },
    });
    const { result } = render(box.api, wrapper, options({ revision: box.revision() }));
    await act(async () => {
      await result.current.start(FOR);
    });
    expect(result.current.state).toMatchObject({ step: 'ready', said: { kind: 'lost', during: 'start' } });
    expect(signIns()).toHaveLength(1);
  });

  it('a rate limit waits until the time the provider gave before another start', async () => {
    const { box, wrapper, signIns } = setup();
    box.provider.fail('authorize', 'rate_limited');
    const { result } = render(box.api, wrapper, options({ revision: box.revision() }));
    await act(async () => {
      await result.current.start(FOR);
    });
    expect(result.current.state).toMatchObject({ said: { kind: 'failed', failure: 'rate_limited' } });
    expect(result.current.mayStart).toBe(false);
    vi.setSystemTime(START + 61_000);
    await waitFor(() => expect(result.current.mayStart).toBe(true));
    expect(signIns()).toHaveLength(1);
  });
});
