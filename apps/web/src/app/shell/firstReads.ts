/**
 * A burrow's first reads, sent together instead of one after another (open-speed.md AP-4404). Opening a Whombat asked
 * the account, then the bootstrap, then mounted the shell, whose sidebar asked its reads, then Chat its rooms, then the
 * room its conversation, then its messages: on a new session each step waited a round trip for the one before. Here
 * the bootstrap goes out with the session's first requests; once the session has said what its runtime is, the
 * sidebar's reads and Chat's rooms; once the rooms are in, the open room's conversation and newest messages.
 * The screens ask the same queries (`BurrowShell`, `ChatRoomScreen`, `useRoomMessages`), so they find these answers in
 * the cache, or join the request still on its way. Once per burrow and app: later navigations read what is cached.
 */
import { chatRoomsOf, myRoleIn } from '@whombat/client';
import type { ApplianceSession } from '@whombat/client/session';
import { type ChatRoom, topics } from '@whombat/core';
import { api } from '@whombat/core/contracts';
import type { OpenPhase } from '../openTiming';
import { type AppServices, isRememberedMember } from '../services';

/** How long the warm-up holds the room's live updates: by then the room holds them itself, or isn't open. */
const HOLD_MS = 30_000;

const warmed = new WeakMap<AppServices, Set<string>>();

/** The Chat shell's room a path opens: `/` and `/chat` Chat, `/feedback` the Feedback room; null for the others. */
export function firstRoom(pathname: string): ChatRoom | null {
  if (pathname === '/' || pathname === '/chat') return 'chat';
  if (pathname === '/feedback') return 'feedback';
  return null;
}

export function warmBurrow(services: AppServices, burrow: string, pathname: string): void {
  const done = warmed.get(services) ?? new Set<string>();
  warmed.set(services, done);
  if (done.has(burrow)) return;
  done.add(burrow);
  const { queryClient, queries, realtime, session } = services;
  const ensure = (options: Parameters<typeof queryClient.ensureQueryData>[0], phase?: OpenPhase) =>
    queryClient
      .ensureQueryData({ ...options, revalidateIfStale: true })
      .then((data) => {
        if (phase) services.openTiming?.mark(phase);
        return data;
      })
      .catch(() => undefined);
  const params = { burrow };
  void ensure(queries.conversations.bootstrap({ params }), 'bootstrap');
  // A member's session has none of the owner's reads (members-channels.md): only the channels go out with it.
  const me = queryClient.getQueryData(queries.me.get().queryKey);
  if (isRememberedMember(burrow) || (me && myRoleIn(me, burrow).role === 'member')) {
    whenOpen(session, () => {
      void ensure({ ...queries.endpoint(api.channels.list, { params, query: {} }), retry: false });
    });
    return;
  }
  whenOpen(session, () => {
    // Without retries, as the shell asks these: the shell joins this request, and a retry would hold its error back.
    void ensure({ ...queries.endpoint(api.home.overview, { params }), retry: false });
    void ensure({ ...queries.endpoint(api.hosts.status, { params }), retry: false });
    const room = firstRoom(pathname);
    const chatsOpts = { ...queries.endpoint(api.chats.list, { params, query: {} }), retry: false };
    // When hydrated from the encrypted browser cache, the open room's conversation id is already known:
    // subscribe to live updates and start revalidating the thread list in parallel with chats.list (saving 1 RTT).
    const cachedList = queryClient.getQueryData(chatsOpts.queryKey);
    const cachedRef = room && cachedList ? chatRoomsOf(cachedList.chats)[room] : undefined;
    if (cachedRef && room) {
      realtime?.connect();
      const release = realtime?.subscribe(topics.conversation(cachedRef.id));
      if (release) setTimeout(release, HOLD_MS);
      void queryClient
        .prefetchInfiniteQuery(queries.chats.threadsInfinite({ params, query: { room, state: 'open' } }))
        .then(() => services.openTiming?.mark('history'))
        .catch(() => undefined);
    }
    void queryClient
      .ensureQueryData({ ...chatsOpts, revalidateIfStale: true })
      .then((list) => {
        services.openTiming?.mark('rooms');
        const ref = room ? chatRoomsOf(list.chats)[room] : undefined;
        if (!ref || !room || cachedRef?.id === ref.id) return;
        // Live updates before the room's threads, so nothing posted meanwhile is missed. A subscription reaches the
        // box only while the realtime is connected, which the shell does once it mounts: connect it here (again is a
        // no-op), or the threads would be asked first.
        realtime?.connect();
        const release = realtime?.subscribe(topics.conversation(ref.id));
        if (release) setTimeout(release, HOLD_MS);
        // Chat and Feedback render the thread list directly rather than top-level room messages.
        void queryClient
          .prefetchInfiniteQuery(queries.chats.threadsInfinite({ params, query: { room, state: 'open' } }))
          .then(() => services.openTiming?.mark('history'))
          .catch(() => undefined);
      })
      .catch(() => undefined);
  });
}

/** `run` once the session is open (now, when it is); never once it has closed. */
function whenOpen(session: ApplianceSession, run: () => void): void {
  const status = session.state().status;
  if (status === 'open') {
    run();
    return;
  }
  if (status === 'closed') return;
  const off = session.onState((s) => {
    if (s.status !== 'open' && s.status !== 'closed') return;
    off();
    if (s.status === 'open') run();
  });
}
