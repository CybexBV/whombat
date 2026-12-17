/**
 * Groups in React (Home API 2.26, `groups`, `docs/contracts/home-groups.md`): the versioned summary and whether the
 * owner may change anything now, the groups a page at a time, one group with its members, and the owner's changes,
 * each previewed and then confirmed. Works in React DOM and React Native; `groups.ts` turns what it reads into words.
 *
 * A preview changes nothing; its token is kept for this Home box and this owner only, until it runs out. Confirm sends
 * it once, with a request id made for that preview. When the answer doesn't come, Try again sends exactly the same
 * confirmation while the token holds, so the Home box answers it as the first time instead of making the change twice;
 * that lost confirmation waits in the box's own query cache, so leaving the card and coming back still offers it. After
 * the token ran out nothing is sent again: the groups are read again and the owner previews again.
 */
import { type QueryClient, useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  GroupChange,
  GroupMember,
  GroupPreview,
  GroupRow,
  GroupsOutput,
  GroupsRefusal,
  HomeApiVersion,
  HomeRole,
  HomeRoute,
  RequestId,
} from '@whombat/home-api/v2';
import { groupsConfirmInput } from '@whombat/home-api/v2';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { newControlRequest } from '../homeBox/control';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import { QUERY_ROOT } from '../query/keys';
import type { HomeAppApi } from './api';
import {
  type HomeGroupsAccess,
  type HomeGroupsShow,
  homeGroupsAccess,
  homeGroupsFreshUntil,
  homeGroupsListInput,
  homeGroupsMayRead,
  homeGroupsPreviewInput,
  homeGroupsSpoken,
} from './groups';
import { homeAppQueryKey } from './reactBase';

const CALL = 'groups' as const;
/** Every read of the groups, whatever its input. */
export const HOME_GROUPS_READS = [QUERY_ROOT, 'homeBox', { call: CALL }] as const;
const SUMMARY_KEY = homeAppQueryKey(CALL, { action: 'summary' });
/** Where a confirmation whose answer didn't come waits for Try again: outside the reads, so reading again keeps it. */
const PENDING_KEY = [QUERY_ROOT, 'homeBoxGroupsPending'] as const;
/** Where a group command whose answer didn't come waits (`groupActionsReact.ts`), and steps made for the editor. */
export const HOME_GROUP_ACTION_LOST_KEY = [QUERY_ROOT, 'homeBoxGroupActionLost'] as const;
export const HOME_GROUP_STEPS_KEY = [QUERY_ROOT, 'homeBoxGroupSteps'] as const;
/** How long a lost confirmation is kept after its card is gone: no longer than a token can hold. */
const PENDING_KEPT_MS = 10 * 60_000;

const unreachable = () => new HomeBoxV2Error({ code: 'unreachable', since: new Date().toISOString() });

/** The Home box refused a read: nothing changed, and `revision` is the groups' now. */
export class HomeGroupsRefused extends Error {
  readonly why: GroupsRefusal;
  readonly revision: number;
  constructor(why: GroupsRefusal, revision: number) {
    super(`Home box groups: ${why}`);
    this.name = 'HomeGroupsRefused';
    this.why = why;
    this.revision = revision;
  }
}

/** Refusals are answers: reads try once more only when the session itself failed. */
function retryReadOnce(failureCount: number, error: unknown): boolean {
  return !(error instanceof HomeBoxV2Error) && !(error instanceof HomeGroupsRefused) && failureCount < 1;
}

function isGroupsRead(key: readonly unknown[], keepSummary: boolean): boolean {
  const call = key[2] as { call?: unknown } | undefined;
  if (key[0] !== QUERY_ROOT || key[1] !== 'homeBox' || call?.call !== CALL) return false;
  return !keepSummary || (key[3] as { action?: unknown } | undefined)?.action !== 'summary';
}

/** A read of `groups.actions` (an automation compared with a group). */
function isGroupActionsRead(key: readonly unknown[]): boolean {
  const call = key[2] as { call?: unknown } | undefined;
  return key[0] === QUERY_ROOT && key[1] === 'homeBox' && call?.call === 'groups.actions';
}

/** Reads the groups again: every list and group, and the summary too unless a change just answered with it. */
export function readHomeGroupsAgain(qc: QueryClient, keepSummary = false): void {
  void qc.invalidateQueries({ predicate: (q) => isGroupsRead(q.queryKey, keepSummary) });
}

/**
 * Forgets every answer about the groups, a group command whose answer didn't come and steps waiting for the editor:
 * for a person who may not read them any more.
 */
function forgetHomeGroups(qc: QueryClient): void {
  qc.removeQueries({ predicate: (q) => isGroupsRead(q.queryKey, false) || isGroupActionsRead(q.queryKey) });
  qc.setQueryData(PENDING_KEY, null);
  qc.setQueryData(HOME_GROUP_ACTION_LOST_KEY, null);
  qc.setQueryData(HOME_GROUP_STEPS_KEY, null);
}

function expect<S extends GroupsOutput['status']>(
  out: GroupsOutput,
  status: S,
): Extract<GroupsOutput, { status: S }> {
  if (out.status === 'refused') throw new HomeGroupsRefused(out.why, out.revision);
  if (out.status !== status) throw new HomeBoxV2Error({ code: 'invalid_input', paths: ['status'] });
  return out as Extract<GroupsOutput, { status: S }>;
}

/* The summary, and who may see or change ------------------------------------------------------------------------- */

/** The versioned summary (the owner's, from 2.26). */
export function useHomeGroupsSummary(api: HomeAppApi | null, enabled = true) {
  return useQuery({
    queryKey: SUMMARY_KEY,
    queryFn: async (): Promise<GroupsOutput> => {
      if (!api) throw unreachable();
      return api.call(CALL, { action: 'summary' });
    },
    enabled: api !== null && enabled,
    retry: retryReadOnce,
  });
}

export interface HomeGroupsOptions {
  version: Pick<HomeApiVersion, 'major' | 'minor'> | null | undefined;
  role: HomeRole | null | undefined;
  /** The route of the last session that opened; it stays while the session is away. */
  route: HomeRoute | null | undefined;
  connected: boolean;
  enabled?: boolean;
}

/**
 * What a page shows of the groups now: `older` below 2.26, nothing for anyone but the owner or on a Whombat's route,
 * else the summary with whether the owner may change anything. A summary read more than two minutes ago stops offering
 * changes on time (the page re-renders then); nothing reads again by itself, the owner presses Read again. When the
 * person stops being the owner, every answer about the groups is forgotten at once.
 */
export function useHomeGroups(api: HomeAppApi | null, o: HomeGroupsOptions) {
  const spoken = homeGroupsSpoken(o.version);
  const mayRead = homeGroupsMayRead(o.role);
  const routeOk = o.route === 'home_network' || o.route === 'own_link';
  const summary = useHomeGroupsSummary(api, spoken && mayRead && routeOk && o.enabled !== false);
  const qc = useQueryClient();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (summary.dataUpdatedAt > 0) setNow(Date.now());
  }, [summary.dataUpdatedAt]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: who asks, or how, changed: judge the summary against the clock again
  useEffect(() => setNow(Date.now()), [o.connected, o.route, o.role]);
  useEffect(() => {
    if (!mayRead || !routeOk) forgetHomeGroups(qc);
  }, [qc, mayRead, routeOk]);
  const access: HomeGroupsAccess = useMemo(
    () =>
      homeGroupsAccess(o.version, summary.data ?? null, now, {
        role: o.role ?? null,
        route: o.route ?? null,
        connected: o.connected,
      }),
    [o.version, summary.data, now, o.role, o.route, o.connected],
  );
  const freshUntil = access.view === 'groups' && access.current ? homeGroupsFreshUntil(access.summary) : null;
  useEffect(() => {
    if (freshUntil === null) return;
    const id = setTimeout(() => setNow(Date.now()), Math.max(0, freshUntil - Date.now()) + 50);
    return () => clearTimeout(id);
  }, [freshUntil]);
  const readAgain = useCallback(() => {
    setNow(Date.now());
    readHomeGroupsAgain(qc);
  }, [qc]);
  return {
    access,
    loading: spoken && mayRead && routeOk && summary.isPending && summary.fetchStatus !== 'idle',
    /** The read failed and nothing is held to show. */
    error: summary.data === undefined ? summary.error : null,
    reading: summary.isFetching,
    readAgain,
    now,
  };
}

/* Pages ---------------------------------------------------------------------------------------------------------- */

type PageOf<S extends 'groups' | 'members'> = Extract<GroupsOutput, { status: S }>;
type AnyPage = { revision: number; next: string | null };

/** How many times in a row a list starts over after the groups changed under it, before it says so and stops. */
const RESTARTS_MAX = 3;

/**
 * A list a page at a time, in the Home box's order: `more` reads on while a page's cursor says there's more. When the
 * groups changed under a cursor (`stale`), or pages and summary name different revisions, the list starts over from
 * its first page and says so (`restarted`).
 */
function useGroupsPages<S extends 'groups' | 'members', T>(
  api: HomeAppApi | null,
  status: S,
  input: Record<string, unknown>,
  revision: number | null,
  enabled: boolean,
  itemsOf: (page: PageOf<S>) => readonly T[],
  keyOf: (item: T) => string,
) {
  const qc = useQueryClient();
  const key = homeAppQueryKey(CALL, input);
  const query = useInfiniteQuery({
    queryKey: key,
    queryFn: async ({ pageParam }): Promise<PageOf<S>> => {
      if (!api) throw unreachable();
      const out = await api.call(CALL, { ...input, ...(pageParam ? { after: pageParam } : {}) } as never);
      return expect(out as GroupsOutput, status) as PageOf<S>;
    },
    initialPageParam: null as string | null,
    getNextPageParam: (last) => (last as AnyPage).next,
    enabled: api !== null && enabled,
    retry: retryReadOnce,
  });
  const pages = (query.data?.pages ?? []) as PageOf<S>[];
  const first = (pages[0] as AnyPage | undefined)?.revision ?? null;
  const mixed = pages.some((p) => (p as AnyPage).revision !== first);
  const staleCursor = query.error instanceof HomeGroupsRefused && query.error.why === 'stale';
  const restarts = useRef(0);
  const [restarted, setRestarted] = useState(false);
  const keyText = JSON.stringify(key);
  useEffect(() => {
    if (query.isFetching) return;
    // The summary moved on: read the list from its start. The list moved on: read the summary.
    const behind = first !== null && revision !== null && first < revision;
    if (first !== null && revision !== null && first > revision)
      void qc.invalidateQueries({ queryKey: SUMMARY_KEY });
    if (!(staleCursor || mixed || behind)) {
      if (!query.isError) restarts.current = 0;
      return;
    }
    if (restarts.current >= RESTARTS_MAX) return;
    restarts.current += 1;
    setRestarted(true);
    void qc.resetQueries({ queryKey: JSON.parse(keyText), exact: true });
  }, [qc, keyText, staleCursor, mixed, first, revision, query.isFetching, query.isError]);
  const items = useMemo(() => {
    const seen = new Set<string>();
    const out: T[] = [];
    for (const page of pages)
      for (const item of itemsOf(page)) {
        const k = keyOf(item);
        if (seen.has(k)) continue;
        seen.add(k);
        out.push(item);
      }
    return out;
  }, [pages, itemsOf, keyOf]);
  return {
    items,
    /** The revision the pages were read at; null before the first page or while they differ. */
    revision: mixed ? null : first,
    loading: query.isPending && query.fetchStatus !== 'idle',
    /** A failure other than a list that started over. */
    error: staleCursor && restarts.current < RESTARTS_MAX ? null : query.error,
    hasMore: query.hasNextPage,
    readingMore: query.isFetchingNextPage,
    more: () => {
      if (query.hasNextPage && !query.isFetchingNextPage) void query.fetchNextPage();
    },
    restarted,
    dismissRestarted: () => setRestarted(false),
    refetch: () => void query.refetch(),
  };
}

const rowsOf = (page: PageOf<'groups'>) => page.rows;
const rowKey = (row: GroupRow) => row.group;
const membersOf = (page: PageOf<'members'>) => page.members;
const memberKey = (m: GroupMember) => m.value ?? `name:${m.name}`;

/** The groups, waiting ones first; the filter only narrows. */
export function useHomeGroupsList(
  api: HomeAppApi | null,
  show: HomeGroupsShow,
  revision: number | null,
  enabled = true,
) {
  const { limit: _limit, ...input } = homeGroupsListInput(show);
  return useGroupsPages(api, 'groups', input, revision, enabled, rowsOf, rowKey);
}

/** One group: its row, its first members, what it sends, the automations that use it and what's next. */
export function useHomeGroup(api: HomeAppApi | null, group: string | null) {
  return useQuery({
    queryKey: homeAppQueryKey(CALL, { action: 'group', group }),
    queryFn: async () => {
      if (!api || !group) throw unreachable();
      return expect(await api.call(CALL, { action: 'group', group }), 'group');
    },
    enabled: api !== null && group !== null,
    retry: retryReadOnce,
  });
}

/** Every member of a big group, a page at a time; read only once the owner asks for more than the detail lists. */
export function useHomeGroupMembers(
  api: HomeAppApi | null,
  group: string | null,
  revision: number | null,
  enabled: boolean,
) {
  return useGroupsPages(
    api,
    'members',
    { action: 'members', group },
    revision,
    enabled && group !== null,
    membersOf,
    memberKey,
  );
}

/* The owner's changes -------------------------------------------------------------------------------------------- */

/** A preview held for one Home box and one owner, with the request id its confirmation goes with. */
export interface HomeGroupHeld {
  box: string;
  person: string;
  /** The group's name as the owner saw it, or the new group's. */
  name: string;
  change: GroupChange;
  preview: GroupPreview;
  request: RequestId;
}

type Saved = Extract<GroupsOutput, { status: 'saved' }>;

export type HomeGroupChangeState =
  | { status: 'idle' }
  | { status: 'previewing'; change: GroupChange; name: string }
  /** What the change does, and its token; `expired` once it ran out (preview again). */
  | { status: 'preview'; held: HomeGroupHeld; expired: boolean }
  | { status: 'confirming'; held: HomeGroupHeld }
  /** Saved, or (`again`) already saved by this same request; the summary is the groups' now. */
  | { status: 'saved'; change: GroupChange; name: string; saved: Saved }
  /** Nothing changed; the groups are read again before the owner previews again. */
  | { status: 'refused'; change: GroupChange; name: string; why: GroupsRefusal; at: 'preview' | 'confirm' }
  /** No answer came to the confirmation: Try again sends the same one while it holds; after that, read again. */
  | { status: 'lost'; held: HomeGroupHeld; expired: boolean }
  /** The Home box answered with an error: nothing was changed. */
  | { status: 'failed'; change: GroupChange; name: string; at: 'preview' | 'confirm' };

/** Errors that leave it unknown whether the Home box got the confirmation. */
function answerLost(error: unknown): boolean {
  if (!(error instanceof HomeBoxV2Error)) return true;
  return error.code === 'unreachable' || error.code === 'tunnel' || error.code === 'busy';
}

const expiresAt = (held: HomeGroupHeld) => Date.parse(held.preview.expires);

/**
 * The owner's changes to one Home box's groups: preview one, then confirm what the preview showed. One at a time. A
 * new box or another person starts afresh: nothing held for one is ever sent to another.
 */
export function useHomeGroupChange(api: HomeAppApi | null, at: { box: string; person: string }) {
  const qc = useQueryClient();
  const { box, person } = at;
  const heldHere = useCallback((): HomeGroupHeld | null => {
    const p = qc.getQueryData<HomeGroupHeld | null>(PENDING_KEY) ?? null;
    return p && p.box === box && p.person === person ? p : null;
  }, [qc, box, person]);
  const [now, setNow] = useState(() => Date.now());
  const [state, setState] = useState<HomeGroupChangeState>(() => {
    const p = heldHere();
    return p ? { status: 'lost', held: p, expired: Date.now() >= expiresAt(p) } : { status: 'idle' };
  });
  const inFlight = useRef(false);
  const who = useRef(`${box}\n${person}`);
  useEffect(() => {
    qc.setQueryDefaults(PENDING_KEY, { gcTime: PENDING_KEPT_MS, staleTime: Number.POSITIVE_INFINITY });
  }, [qc]);
  useEffect(() => {
    const key = `${box}\n${person}`;
    if (who.current === key) return;
    who.current = key;
    inFlight.current = false;
    const p = heldHere();
    setState(p ? { status: 'lost', held: p, expired: Date.now() >= expiresAt(p) } : { status: 'idle' });
  }, [box, person, heldHere]);

  // A held preview runs out on time: the page stops offering its confirmation then.
  const held = state.status === 'preview' || state.status === 'lost' ? state.held : null;
  const until = held ? expiresAt(held) : null;
  useEffect(() => {
    if (until === null) return;
    const id = setTimeout(() => setNow(Date.now()), Math.max(0, until - Date.now()) + 50);
    return () => clearTimeout(id);
  }, [until]);
  const shown: HomeGroupChangeState =
    (state.status === 'preview' || state.status === 'lost') && !state.expired && now >= expiresAt(state.held)
      ? { ...state, expired: true }
      : state;

  const keep = useCallback((p: HomeGroupHeld | null) => qc.setQueryData(PENDING_KEY, p), [qc]);
  const still = useCallback((key: string) => who.current === key, []);

  const preview = useCallback(
    async (change: GroupChange, revision: number, name: string): Promise<HomeGroupChangeState> => {
      if (!api || inFlight.current) return { status: 'idle' };
      const key = `${box}\n${person}`;
      inFlight.current = true;
      setState({ status: 'previewing', change, name });
      let next: HomeGroupChangeState;
      try {
        const out = await api.call(CALL, homeGroupsPreviewInput(revision, change));
        if (!still(key)) return { status: 'idle' };
        if (out.status === 'preview') {
          next = {
            status: 'preview',
            held: { box, person, name, change, preview: out, request: newControlRequest() },
            expired: false,
          };
          setNow(Date.now());
        } else if (out.status === 'refused') {
          readHomeGroupsAgain(qc);
          next = { status: 'refused', change, name, why: out.why, at: 'preview' };
        } else next = { status: 'failed', change, name, at: 'preview' };
      } catch {
        if (!still(key)) return { status: 'idle' };
        next = { status: 'failed', change, name, at: 'preview' };
      } finally {
        if (still(key)) inFlight.current = false;
      }
      setState(next);
      return next;
    },
    [api, box, person, qc, still],
  );

  const send = useCallback(
    async (h: HomeGroupHeld): Promise<HomeGroupChangeState> => {
      if (!api || inFlight.current) return { status: 'idle' };
      const key = `${box}\n${person}`;
      if (h.box !== box || h.person !== person) return { status: 'idle' };
      const input = groupsConfirmInput(
        { box: h.box, confirm: h.preview.confirm, expires: h.preview.expires },
        { box },
        Date.now(),
        h.request,
      );
      if (!input) {
        setNow(Date.now());
        const next: HomeGroupChangeState =
          state.status === 'lost'
            ? { status: 'lost', held: h, expired: true }
            : { status: 'preview', held: h, expired: true };
        setState(next);
        return next;
      }
      keep(h);
      inFlight.current = true;
      setState({ status: 'confirming', held: h });
      let next: HomeGroupChangeState;
      try {
        const out = await api.call(CALL, input);
        if (!still(key)) return { status: 'idle' };
        keep(null);
        if (out.status === 'saved') {
          qc.setQueryData(SUMMARY_KEY, { status: 'summary', summary: out.summary } satisfies GroupsOutput);
          readHomeGroupsAgain(qc, true);
          next = { status: 'saved', change: h.change, name: h.name, saved: out };
        } else if (out.status === 'refused') {
          readHomeGroupsAgain(qc);
          next = { status: 'refused', change: h.change, name: h.name, why: out.why, at: 'confirm' };
        } else {
          readHomeGroupsAgain(qc);
          next = { status: 'failed', change: h.change, name: h.name, at: 'confirm' };
        }
      } catch (error) {
        if (!still(key)) return { status: 'idle' };
        if (answerLost(error)) next = { status: 'lost', held: h, expired: Date.now() >= expiresAt(h) };
        else {
          keep(null);
          readHomeGroupsAgain(qc);
          next = { status: 'failed', change: h.change, name: h.name, at: 'confirm' };
        }
      } finally {
        if (still(key)) inFlight.current = false;
      }
      setState(next);
      return next;
    },
    [api, box, person, qc, keep, state.status, still],
  );

  /** Confirms what the preview showed, once, while its token holds. */
  const confirm = useCallback(async () => {
    if (state.status !== 'preview') return { status: 'idle' } as HomeGroupChangeState;
    return send(state.held);
  }, [state, send]);

  /** Sends the lost confirmation again, exactly as it was, while its token holds. */
  const retry = useCallback(async () => {
    if (state.status !== 'lost') return { status: 'idle' } as HomeGroupChangeState;
    return send(state.held);
  }, [state, send]);

  /** Leaves the flow: a held preview is dropped, a lost confirmation forgotten, and the groups read again. */
  const reset = useCallback(() => {
    if (inFlight.current) return;
    if (state.status === 'lost') {
      keep(null);
      readHomeGroupsAgain(qc);
    }
    setState({ status: 'idle' });
  }, [state.status, keep, qc]);

  return {
    state: shown,
    preview,
    confirm,
    retry,
    reset,
    busy: shown.status === 'previewing' || shown.status === 'confirming',
  };
}
