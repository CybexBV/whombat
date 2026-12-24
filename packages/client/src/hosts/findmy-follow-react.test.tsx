// @vitest-environment jsdom
/**
 * Following someone from the apps: an open view asks the box, reads what it shows and fetches only another picture; it
 * says goodbye when it closes and nothing when it goes out of sight; and what it showed last stays after the end.
 */
import { focusManager, QueryClient } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { HostFindMyFollow } from '@whombat/core/domain';
import type { ReactNode } from 'react';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { WhombatClientProvider } from '../react/context';
import { BURROW } from '../test/fixtures';
import { drivenRealtime, fakeClient } from '../test/session';
import { setFindMyFollowPollMsForTests, useFindMyFollow } from './findmy-follow-react';

const NOOR = 'db6613615969';
const RUBEN = 'ec426f0b76f2';
const T = '2026-12-24T14:02:35.000Z';

/** A box that follows whom it is asked to, with what it shows in the test's hands. */
function box() {
  const asked: string[] = [];
  const shows: { state: HostFindMyFollow['state']; n: number; end: HostFindMyFollow['end'] } = {
    state: 'following',
    n: 1,
    end: null,
  };
  let person = NOOR;
  let refuse = false;
  let down = false;
  /** The views that look, as the box counts them. */
  const viewers = new Set<string>();
  const answer = (viewer: string): HostFindMyFollow => {
    if (!viewers.has(viewer))
      return {
        server: 'studio',
        asOf: T,
        state: 'none',
        person: null,
        startedAt: null,
        until: null,
        more: false,
        row: null,
        map: null,
        news: { count: 0, at: null, everyS: null },
        end: null,
      };
    const running = shows.state === 'following';
    return {
      server: 'studio',
      asOf: T,
      state: shows.state,
      person: { id: person, name: person === NOOR ? 'Noor Visser' : 'Ruben Visser' },
      startedAt: T,
      until: T,
      more: true,
      row: running ? { place: 'Home', address: null, when: 'Now', seen: null, at: T } : null,
      map: running ? { n: shows.n, at: T } : null,
      news: { count: 0, at: null, everyS: null },
      end: shows.end,
    };
  };
  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    const u = new URL(url, 'http://x');
    const what = `${init?.method ?? 'GET'} ${u.pathname.replace(/^.*\/find-my/, '')}`;
    const body = init?.body ? (JSON.parse(String(init.body)) as { person?: string; viewer?: string }) : {};
    const viewer = body.viewer ?? u.searchParams.get('viewer') ?? '';
    asked.push(what);
    if (down) throw new TypeError('network');
    const json = (value: unknown, status = 200) =>
      new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });
    if (what === 'POST /follow') {
      if (refuse)
        return json({ error: { code: 'conflict', message: 'Follow is off for Find My on studio.' } }, 409);
      person = body.person ?? person;
      viewers.add(viewer);
    }
    if (what === 'POST /follow/stop') viewers.delete(viewer);
    if (what === 'GET /follow/map')
      return json({
        server: 'studio',
        person,
        n: shows.n,
        imageB64: `cGljdHVyZQ${shows.n}`,
        format: 'jpeg',
        w: 640,
        h: 400,
        at: T,
      });
    return json(answer(viewer));
  });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <WhombatClientProvider client={fakeClient(fetch)} realtime={drivenRealtime()} queryClient={queryClient}>
      {children}
    </WhombatClientProvider>
  );
  const refused: string[] = [];
  const view = (who = NOOR, strict = false) =>
    renderHook(
      ({ person: p }) =>
        useFindMyFollow({
          burrow: BURROW,
          serverId: 'studio',
          person: p,
          onRefused: (problem) => refused.push(problem),
        }),
      { wrapper, initialProps: { person: who }, reactStrictMode: strict },
    );
  const count = (what: string) => asked.filter((a) => a === what).length;
  return {
    view,
    asked,
    count,
    shows,
    refused,
    refuse: () => {
      refuse = true;
    },
    down: (is: boolean) => {
      down = is;
    },
  };
}

beforeAll(() => setFindMyFollowPollMsForTests(10));
afterAll(() => setFindMyFollowPollMsForTests());
afterEach(() => focusManager.setFocused(undefined));

describe('useFindMyFollow', () => {
  it('asks to follow, and fetches the map only when it is another picture', async () => {
    const b = box();
    const { result } = b.view();
    await waitFor(() => expect(result.current.map?.n).toBe(1));
    expect(b.count('POST /follow')).toBe(1);
    const looks = b.count('GET /follow');
    await waitFor(() => expect(b.count('GET /follow')).toBeGreaterThan(looks + 3));
    expect(b.count('GET /follow/map')).toBe(1);
    b.shows.n = 2;
    await waitFor(() => expect(result.current.map?.n).toBe(2));
    expect(b.count('GET /follow/map')).toBe(2);
    expect(result.current.lost).toBe(false);
  });

  it('keeps what it showed last once it ended, stops asking, and can start again', async () => {
    const b = box();
    const { result } = b.view();
    await waitFor(() => expect(result.current.map).not.toBeNull());
    b.shows.state = 'ended';
    b.shows.end = { code: 'time', at: T, problem: null, again: null };
    await waitFor(() => expect(result.current.state?.state).toBe('ended'));
    expect(result.current.last?.row?.place).toBe('Home');
    expect(result.current.map?.n).toBe(1);
    const looks = b.count('GET /follow');
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(b.count('GET /follow')).toBe(looks);

    b.shows.state = 'following';
    b.shows.end = null;
    let problem: string | null = 'unset';
    await act(async () => {
      problem = await result.current.ask();
    });
    expect(problem).toBeNull();
    await waitFor(() => expect(b.count('GET /follow')).toBeGreaterThan(looks + 2));
  });

  it('asks nothing while it is out of sight, and says goodbye only when it closes', async () => {
    const b = box();
    const { result, unmount } = b.view();
    await waitFor(() => expect(result.current.map).not.toBeNull());
    act(() => focusManager.setFocused(false));
    await new Promise((resolve) => setTimeout(resolve, 40));
    const looks = b.count('GET /follow');
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(b.count('GET /follow')).toBe(looks);
    expect(b.count('POST /follow/stop')).toBe(0);
    act(() => focusManager.setFocused(true));
    await waitFor(() => expect(b.count('GET /follow')).toBeGreaterThan(looks));
    unmount();
    await waitFor(() => expect(b.count('POST /follow/stop')).toBe(1));
  });

  it('closed before the box answered, says goodbye after it', async () => {
    const b = box();
    const { unmount } = b.view();
    unmount();
    await waitFor(() => expect(b.asked.at(-1)).toBe('POST /follow/stop'));
    await waitFor(() => expect(b.count('POST /follow/stop')).toBe(2));
    expect(b.asked.lastIndexOf('POST /follow')).toBeLessThan(b.asked.lastIndexOf('POST /follow/stop'));
  });

  it('opened twice in a row, the goodbye of the first never ends the second', async () => {
    // As React's strict mode mounts everything twice, and as someone does who closes a view and opens it at once.
    const b = box();
    const { result } = b.view(NOOR, true);
    await waitFor(() => expect(result.current.map?.n).toBe(1));
    await waitFor(() => expect(b.count('POST /follow/stop')).toBe(2));
    const looks = b.count('GET /follow');
    await waitFor(() => expect(b.count('GET /follow')).toBeGreaterThan(looks + 3));
    expect(result.current.state?.state).toBe('following');
  });

  it('tells why it couldn’t start, and that the box doesn’t answer', async () => {
    const off = box();
    off.refuse();
    off.view();
    await waitFor(() => expect(off.refused[0]).toContain('Follow is off'));

    const b = box();
    const { result } = b.view();
    await waitFor(() => expect(result.current.map).not.toBeNull());
    b.down(true);
    await waitFor(() => expect(result.current.lost).toBe(true));
    // The picture stays; the view turns it down.
    expect(result.current.state?.map?.n).toBe(1);
    b.down(false);
    await waitFor(() => expect(result.current.lost).toBe(false));
  });

  it('never shows one person’s map or words for another', async () => {
    const b = box();
    const { result, rerender } = b.view();
    await waitFor(() => expect(result.current.map?.person).toBe(NOOR));
    rerender({ person: RUBEN });
    expect(result.current.map).toBeNull();
    expect(result.current.last).toBeNull();
  });
});
