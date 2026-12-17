/**
 * Channel review and local push setup in React (Home API 2.25, `devices.channels` and `push.setup`,
 * `docs/contracts/home-move-in.md`): each call's summary with who may see or choose, its lists a page at a time, one
 * value's detail, and the owner's preview-then-confirm changes. Works in React DOM and React Native;
 * `deviceChannels.ts` and `pushSetup.ts` turn what it reads into words.
 *
 * Nothing is asked unless the owner is connected over the home network or the box's own Link. A preview's token stays
 * in memory for the Home box and call that gave it and is sent once, by the owner's Confirm. When that answer doesn't
 * come, the same request with the same token goes again only when the owner presses Try again, and only while the token
 * holds; after that the page reads again and the owner previews again. Nothing is sent again by itself.
 */
import { type QueryClient, useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  ChannelApproval,
  ChannelRow,
  DeviceChannelsInput,
  DeviceChannelsOutput,
  HomeApiVersion,
  HomeRole,
  HomeRoute,
  PushCandidate,
  PushEndpointRow,
  PushKey,
  PushNode,
  PushSetupInput,
  PushSetupOutput,
  WriterTie,
} from '@whombat/home-api/v2';
import { SETUP_CONFIRM_SECONDS } from '@whombat/home-api/v2';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { newControlRequest } from '../homeBox/control';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import { QUERY_ROOT } from '../query/keys';
import type { HomeAppApi } from './api';
import {
  type HomeChannelFilter,
  type HomeSetupAccess,
  type HomeSetupCall,
  type HomeSetupHeld,
  homeChannelSetupMayAsk,
  homeChannelSetupMayOpen,
  homeChannelSetupSpoken,
  homeChannelsInput,
  homeSetupAccess,
  homeSetupConfirmInput,
  homeSetupExpires,
  homeSetupFreshUntil,
} from './deviceChannels';
import { type HomePushFilter, homePushCandidatesInput } from './pushSetup';
import { homeAppQueryKey } from './reactBase';

type Out = DeviceChannelsOutput | PushSetupOutput;
type OutOf<C extends HomeSetupCall> = C extends 'devices.channels' ? DeviceChannelsOutput : PushSetupOutput;
type InOf<C extends HomeSetupCall> = C extends 'devices.channels' ? DeviceChannelsInput : PushSetupInput;
export type HomeSetupPreviewOf<C extends HomeSetupCall> = Extract<OutOf<C>, { status: 'preview' }>;
export type HomeSetupSavedOf<C extends HomeSetupCall> = Extract<OutOf<C>, { status: 'saved' }>;
export type HomeSetupRefusalOf<C extends HomeSetupCall> = Extract<OutOf<C>, { status: 'refused' }>['why'];

const summaryKey = (call: HomeSetupCall) => homeAppQueryKey(call, { action: 'summary' });
/** Where a confirmation whose answer didn't come waits for Try again: outside the reads, so reading again keeps it. */
const pendingKey = (call: HomeSetupCall) => [QUERY_ROOT, 'homeBoxSetupPending', call] as const;
/** A lost confirmation is kept no longer than its token could hold. */
const PENDING_KEPT_MS = SETUP_CONFIRM_SECONDS * 1000 + 60_000;

const unreachable = () => new HomeBoxV2Error({ code: 'unreachable', since: new Date().toISOString() });

/** The Home box refused a read or a change: nothing changed, and `revision` is the call's now. */
export class HomeSetupRefused extends Error {
  readonly why: string;
  readonly revision: number;
  constructor(why: string, revision: number) {
    super(`Home box setup: ${why}`);
    this.name = 'HomeSetupRefused';
    this.why = why;
    this.revision = revision;
  }
}

/** Refusals are answers: reads try once more only when the session itself failed. */
function retryReadOnce(failureCount: number, error: unknown): boolean {
  return !(error instanceof HomeBoxV2Error) && !(error instanceof HomeSetupRefused) && failureCount < 1;
}

function isSetupRead(key: readonly unknown[], call: HomeSetupCall, keepSummary: boolean): boolean {
  const c = key[2] as { call?: unknown } | undefined;
  if (key[0] !== QUERY_ROOT || key[1] !== 'homeBox' || c?.call !== call) return false;
  return !keepSummary || (key[3] as { action?: unknown } | undefined)?.action !== 'summary';
}

/** Reads a call again: every list and detail, and the summary too unless a change just answered with it. */
export function readHomeSetupAgain(qc: QueryClient, call: HomeSetupCall, keepSummary = false): void {
  void qc.invalidateQueries({ predicate: (q) => isSetupRead(q.queryKey, call, keepSummary) });
}

function expect<S extends Out['status']>(out: Out, status: S): Extract<Out, { status: S }> {
  if (out.status === 'refused') throw new HomeSetupRefused(out.why, out.revision);
  if (out.status !== status) throw new HomeBoxV2Error({ code: 'invalid_input', paths: ['status'] });
  return out as Extract<Out, { status: S }>;
}

/* The summary, and who may see or choose ------------------------------------------------------------------------- */

export interface HomeSetupOptions {
  version: Pick<HomeApiVersion, 'major' | 'minor'> | null | undefined;
  role: HomeRole | null | undefined;
  /** The route of the session open now; null while it isn't. */
  route: HomeRoute | null | undefined;
  connected: boolean;
  enabled?: boolean;
}

/**
 * What a page shows of one call now: nothing new below 2.25, nothing for anyone but the owner or through a Whombat,
 * else the summary with whether the owner may choose. It asks only while the owner is connected over the home network
 * or the box's own Link; offline it keeps showing what it read there. A summary read more than two minutes ago stops
 * offering choices on time; nothing reads again by itself, the owner presses Read again.
 */
export function useHomeSetup<C extends HomeSetupCall>(api: HomeAppApi | null, call: C, o: HomeSetupOptions) {
  const lastRoute = useRef<HomeRoute | null>(null);
  if (o.connected && o.route) lastRoute.current = o.route;
  const route = o.connected ? (o.route ?? null) : lastRoute.current;
  const mayAsk =
    homeChannelSetupSpoken(o.version) &&
    homeChannelSetupMayAsk({ role: o.role, route: o.route, connected: o.connected }) &&
    o.enabled !== false;
  const summary = useQuery({
    queryKey: summaryKey(call),
    queryFn: async (): Promise<OutOf<C>> => {
      if (!api) throw unreachable();
      return (await api.call(call, { action: 'summary' } as never)) as OutOf<C>;
    },
    enabled: api !== null && mayAsk,
    retry: retryReadOnce,
  });
  const qc = useQueryClient();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (summary.dataUpdatedAt > 0) setNow(Date.now());
  }, [summary.dataUpdatedAt]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: who asks, or how, changed: judge the summary against the clock again
  useEffect(() => setNow(Date.now()), [o.connected, o.route, o.role]);
  const access = useMemo(
    () =>
      homeSetupAccess(call as 'devices.channels', o.version, summary.data ?? null, now, {
        role: o.role,
        route,
        connected: o.connected,
      }) as HomeSetupAccess<Extract<OutOf<C>, { status: 'summary' }>['summary']>,
    [call, o.version, summary.data, now, o.role, route, o.connected],
  );
  const freshUntil = access.view === 'shown' && access.current ? homeSetupFreshUntil(access.summary) : null;
  useEffect(() => {
    if (freshUntil === null) return;
    const id = setTimeout(() => setNow(Date.now()), Math.max(0, freshUntil - Date.now()) + 50);
    return () => clearTimeout(id);
  }, [freshUntil]);
  const readAgain = useCallback(() => {
    setNow(Date.now());
    readHomeSetupAgain(qc, call);
  }, [qc, call]);
  return {
    access,
    /** The first read hasn't answered yet. */
    loading: mayAsk && summary.isPending && summary.fetchStatus !== 'idle',
    /** The read failed and nothing is held to show. */
    error: summary.data === undefined ? summary.error : null,
    reading: summary.isFetching,
    /** It may ask the Home box now: the owner, connected at home or on the box's own Link. */
    mayAsk,
    readAgain,
    now,
  };
}

/** Whether a page offers the way in to these calls: a Home box that has them, to its owner. */
export function homeSetupEntryShown(
  version: Pick<HomeApiVersion, 'major' | 'minor'> | null | undefined,
  role: HomeRole | null | undefined,
): boolean {
  return homeChannelSetupSpoken(version) && homeChannelSetupMayOpen(role);
}

/* Lists, a page at a time ---------------------------------------------------------------------------------------- */

/** What every page has, whichever list it is. */
type AnyPage = { revision: number; next: string | null };

/** How many times in a row a list starts over after its call changed under it, before it says so and stops. */
const RESTARTS_MAX = 3;

/**
 * One list a page at a time, in the Home box's order: `more` reads on while a page's cursor says there's more. When
 * the call changed under a cursor (`stale`), or pages and summary name different revisions, the list starts over from
 * the first page and says so (`restarted`).
 */
function useSetupPages<T>(
  api: HomeAppApi | null,
  call: HomeSetupCall,
  status: string,
  input: Record<string, unknown>,
  itemsOf: (page: AnyPage) => readonly T[],
  keyOf: (item: T) => string,
  revision: number | null,
  enabled: boolean,
) {
  const qc = useQueryClient();
  const key = homeAppQueryKey(call, input);
  const query = useInfiniteQuery({
    queryKey: key,
    queryFn: async ({ pageParam }): Promise<AnyPage> => {
      if (!api) throw unreachable();
      const out = (await api.call(call, {
        ...input,
        ...(pageParam ? { after: pageParam } : {}),
      } as never)) as Out;
      return expect(out, status as Out['status']) as unknown as AnyPage;
    },
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.next,
    enabled: api !== null && enabled,
    retry: retryReadOnce,
  });
  const pages = query.data?.pages ?? [];
  const first = pages[0]?.revision ?? null;
  const mixed = pages.some((p) => p.revision !== first);
  const staleCursor = query.error instanceof HomeSetupRefused && query.error.why === 'stale';
  const restarts = useRef(0);
  const [restarted, setRestarted] = useState(false);
  const keyText = JSON.stringify(key);
  useEffect(() => {
    if (query.isFetching) return;
    // The summary moved on: read the list from its start. The list moved on: read the summary.
    const behind = first !== null && revision !== null && first < revision;
    if (first !== null && revision !== null && first > revision)
      void qc.invalidateQueries({ queryKey: summaryKey(call) });
    if (!(staleCursor || mixed || behind)) {
      if (!query.isError) restarts.current = 0;
      return;
    }
    if (restarts.current >= RESTARTS_MAX) return;
    restarts.current += 1;
    setRestarted(true);
    void qc.resetQueries({ queryKey: JSON.parse(keyText), exact: true });
  }, [qc, call, keyText, staleCursor, mixed, first, revision, query.isFetching, query.isError]);
  const items = useMemo(() => {
    const seen = new Set<string>();
    const out: T[] = [];
    for (const page of pages)
      for (const item of itemsOf(page)) {
        const k = keyOf(item);
        if (!seen.has(k)) {
          seen.add(k);
          out.push(item);
        }
      }
    return out;
  }, [pages, itemsOf, keyOf]);
  return {
    items,
    /** Something was read, even if it's only kept from before. */
    read: query.data !== undefined,
    /** The revision the pages were read at; null before the first page. */
    revision: mixed ? null : first,
    loading: query.isPending && query.fetchStatus !== 'idle',
    /** A failure other than a list that started over, while nothing or only part is shown. */
    error: staleCursor && restarts.current < RESTARTS_MAX ? null : query.error,
    hasMore: query.hasNextPage && enabled,
    readingMore: query.isFetchingNextPage,
    more: () => {
      if (enabled && query.hasNextPage && !query.isFetchingNextPage) void query.fetchNextPage();
    },
    /** The list started over because the call changed while it was read. */
    restarted,
    dismissRestarted: () => setRestarted(false),
    refetch: () => void query.refetch(),
  };
}
export type HomeSetupPages<T> = ReturnType<typeof useSetupPages<T>>;

type Page<C extends HomeSetupCall, S extends OutOf<C>['status']> = Extract<OutOf<C>, { status: S }>;
const rowsOf = (p: AnyPage) => (p as Page<'devices.channels', 'channels'>).rows;
const tiesOf = (p: AnyPage) => (p as Page<'devices.channels', 'ties'>).ties;
const approvalsOf = (p: AnyPage) => (p as Page<'devices.channels', 'approvals'>).approvals;
const nodesOf = (p: AnyPage) => (p as Page<'push.setup', 'nodes'>).nodes;
const keysOf = (p: AnyPage) => (p as Page<'push.setup', 'keys'>).keys;
const candidatesOf = (p: AnyPage) => (p as Page<'push.setup', 'candidates'>).candidates;
const endpointsOf = (p: AnyPage) => (p as Page<'push.setup', 'endpoints'>).endpoints;
const byValue = (r: ChannelRow) => r.value;
const byTie = (t: WriterTie) => t.tie;
const byRule = (a: ChannelApproval) => a.rule;
const byNode = (n: PushNode) => n.node;
const byKey = (k: PushKey) => k.key;
const byCandidate = (c: PushCandidate) => c.candidate;
const byEndpoint = (e: PushEndpointRow) => e.endpoint;

/** The values with a channel, those needing a look first; filters only narrow. */
export function useHomeChannelValues(
  api: HomeAppApi | null,
  filter: HomeChannelFilter,
  revision: number | null,
  enabled = true,
) {
  const { limit: _limit, ...input } = homeChannelsInput(filter);
  return useSetupPages(api, 'devices.channels', 'channels', input, rowsOf, byValue, revision, enabled);
}

/** The ties: waiting ones first, lapsed ones before the rest. */
export function useHomeChannelTies(api: HomeAppApi | null, revision: number | null, enabled = true) {
  return useSetupPages(api, 'devices.channels', 'ties', { action: 'ties' }, tiesOf, byTie, revision, enabled);
}

/** The enabled routines whose approval no longer holds. */
export function useHomeChannelApprovals(api: HomeAppApi | null, revision: number | null, enabled = true) {
  return useSetupPages(
    api,
    'devices.channels',
    'approvals',
    { action: 'approvals' },
    approvalsOf,
    byRule,
    revision,
    enabled,
  );
}

/** One value with its tie and the routines that switch it: read when opened. */
export function useHomeChannelDetail(api: HomeAppApi | null, value: string | null) {
  return useQuery({
    queryKey: homeAppQueryKey('devices.channels', { action: 'channel', value }),
    queryFn: async () => {
      if (!api || !value) throw unreachable();
      return expect(await api.call('devices.channels', { action: 'channel', value }), 'channel') as Page<
        'devices.channels',
        'channel'
      >;
    },
    enabled: api !== null && value !== null,
    retry: retryReadOnce,
  });
}

/** The ESPHome nodes Home heard, with their keys by name. */
export function useHomePushNodes(api: HomeAppApi | null, revision: number | null, enabled = true) {
  return useSetupPages(api, 'push.setup', 'nodes', { action: 'nodes' }, nodesOf, byNode, revision, enabled);
}

/** The ESPHome keys the operator provided, by name. */
export function useHomePushKeys(api: HomeAppApi | null, revision: number | null, enabled = true) {
  return useSetupPages(api, 'push.setup', 'keys', { action: 'keys' }, keysOf, byKey, revision, enabled);
}

/** What Home found, ready ones first; filters only narrow. */
export function useHomePushCandidates(
  api: HomeAppApi | null,
  filter: HomePushFilter,
  revision: number | null,
  enabled = true,
) {
  const { limit: _limit, ...input } = homePushCandidatesInput(filter);
  return useSetupPages(api, 'push.setup', 'candidates', input, candidatesOf, byCandidate, revision, enabled);
}

/** What the owner added. */
export function useHomePushEndpoints(api: HomeAppApi | null, revision: number | null, enabled = true) {
  return useSetupPages(
    api,
    'push.setup',
    'endpoints',
    { action: 'endpoints' },
    endpointsOf,
    byEndpoint,
    revision,
    enabled,
  );
}

/* The owner's changes -------------------------------------------------------------------------------------------- */

type Pending<P> = HomeSetupHeld & { preview: P };

export type HomeSetupFlow<C extends HomeSetupCall> =
  | { status: 'idle' }
  | { status: 'previewing' }
  /**
   * What the change touches. `held`: its token is kept, so Confirm may send it once. `lapsed`: the token is gone
   * because it ran out or the call moved on since; the owner previews again.
   */
  | { status: 'preview'; preview: HomeSetupPreviewOf<C>; held: boolean; lapsed: 'expired' | 'moved' | null }
  | { status: 'confirming'; preview: HomeSetupPreviewOf<C> }
  /** Saved, or (`again`) already saved by this same request; the summary is the call's now. */
  | { status: 'saved'; saved: HomeSetupSavedOf<C>; preview: HomeSetupPreviewOf<C> | null }
  /** Nothing changed; the call is read again before the owner previews again. */
  | { status: 'refused'; why: HomeSetupRefusalOf<C>; at: 'preview' | 'confirm' }
  /** No answer came: unknown whether it was saved. Try again sends the same request with the same token. */
  | { status: 'lost'; preview: HomeSetupPreviewOf<C> | null }
  /** No answer came and the token ran out: the call is read again, and the owner checks what it says. */
  | { status: 'unknown' }
  /** The Home box answered with an error, or the change was never sent: nothing was saved. */
  | { status: 'failed'; error: unknown; at: 'preview' | 'confirm' };

/** Errors that leave it unknown whether the Home box got the confirmation. */
function answerLost(error: unknown): boolean {
  if (!(error instanceof HomeBoxV2Error)) return true;
  return error.code === 'unreachable' || error.code === 'tunnel' || error.code === 'busy';
}

/**
 * The owner's preview and confirmation of one call's change, for one Home box. One change at a time: `preview` asks
 * what a change would touch and keeps its token; `confirm` sends that token once with a new request id; `retry` sends a
 * lost confirmation again exactly as it was while its token holds. `cancel` forgets a preview's token. A preview whose
 * token ran out, or whose call moved past the revision it was made at, can't be confirmed: the owner previews again.
 */
export function useHomeSetupChange<C extends HomeSetupCall>(
  api: HomeAppApi | null,
  box: string,
  call: C,
  revision: number | null,
) {
  type P = HomeSetupPreviewOf<C>;
  type Flow = HomeSetupFlow<C>;
  const qc = useQueryClient();
  const held = useRef<HomeSetupHeld | null>(null);
  const pendingOf = useCallback((): Pending<P> | null => {
    const p = qc.getQueryData<Pending<P> | null>(pendingKey(call)) ?? null;
    return p && p.box === box && p.call === call ? p : null;
  }, [qc, box, call]);
  const [state, setState] = useState<Flow>(() => {
    const p = pendingOf();
    return p ? { status: 'lost', preview: p.preview } : { status: 'idle' };
  });
  const inFlight = useRef(false);
  const boxRef = useRef(box);
  useEffect(() => {
    qc.setQueryDefaults(pendingKey(call), { gcTime: PENDING_KEPT_MS, staleTime: Number.POSITIVE_INFINITY });
  }, [qc, call]);
  // Another Home box: nothing of this one's preview or token goes with it.
  useEffect(() => {
    if (boxRef.current === box) return;
    boxRef.current = box;
    held.current = null;
    const p = pendingOf();
    setState(p ? { status: 'lost', preview: p.preview } : { status: 'idle' });
  }, [box, pendingOf]);
  const hold = useCallback((p: Pending<P> | null) => qc.setQueryData(pendingKey(call), p), [qc, call]);

  const lapse = useCallback((why: 'expired' | 'moved') => {
    held.current = null;
    setState((s) => (s.status === 'preview' && !s.lapsed ? { ...s, held: false, lapsed: why } : s));
  }, []);
  // The token runs out at its time: Confirm stops being offered then, not when the owner presses it.
  const expiresAt =
    state.status === 'preview' && state.held && held.current ? homeSetupExpires(held.current) : null;
  useEffect(() => {
    if (expiresAt === null) return;
    const id = setTimeout(() => lapse('expired'), Math.max(0, expiresAt - Date.now()));
    return () => clearTimeout(id);
  }, [expiresAt, lapse]);
  // The call moved on since the preview: confirming it would only be refused as stale.
  const previewRevision = state.status === 'preview' && !state.lapsed ? state.preview.revision : null;
  useEffect(() => {
    if (previewRevision !== null && revision !== null && previewRevision !== revision) lapse('moved');
  }, [previewRevision, revision, lapse]);

  const preview = useCallback(
    async (input: Extract<InOf<C>, { action: 'preview' | 'writer.preview' }>): Promise<Flow> => {
      if (!api || inFlight.current) return { status: 'idle' };
      const at = box;
      inFlight.current = true;
      held.current = null;
      setState({ status: 'previewing' });
      let next: Flow;
      try {
        const out = (await api.call(call, input as never)) as Out;
        if (boxRef.current !== at) return { status: 'idle' };
        if (out.status === 'preview') {
          held.current =
            out.confirm && out.expires
              ? {
                  box: at,
                  call,
                  confirm: out.confirm,
                  expires: out.expires,
                  request: newControlRequest(),
                  revision: out.revision,
                }
              : null;
          next = { status: 'preview', preview: out as P, held: held.current !== null, lapsed: null };
        } else if (out.status === 'refused') {
          readHomeSetupAgain(qc, call);
          next = { status: 'refused', why: out.why as HomeSetupRefusalOf<C>, at: 'preview' };
        } else {
          next = { status: 'failed', error: new Error(`unexpected ${out.status}`), at: 'preview' };
        }
      } catch (error) {
        if (boxRef.current !== at) return { status: 'idle' };
        next = { status: 'failed', error, at: 'preview' };
      } finally {
        inFlight.current = false;
      }
      setState(next);
      return next;
    },
    [api, box, call, qc],
  );

  const send = useCallback(
    async (p: Pending<P>): Promise<Flow> => {
      if (!api || inFlight.current) return { status: 'idle' };
      const input = homeSetupConfirmInput(p, { box: p.box, call }, Date.now());
      if (!input) {
        // The token ran out while its answer was lost: what happened is read, never sent again.
        hold(null);
        readHomeSetupAgain(qc, call);
        const next: Flow = { status: 'unknown' };
        setState(next);
        return next;
      }
      inFlight.current = true;
      setState({ status: 'confirming', preview: p.preview });
      let next: Flow;
      try {
        const out = (await api.call(call, input as never)) as Out;
        if (boxRef.current !== p.box) return { status: 'idle' };
        hold(null);
        if (out.status === 'saved') {
          qc.setQueryData(summaryKey(call), { status: 'summary', summary: out.summary });
          readHomeSetupAgain(qc, call, true);
          next = { status: 'saved', saved: out as HomeSetupSavedOf<C>, preview: p.preview };
        } else if (out.status === 'refused') {
          readHomeSetupAgain(qc, call);
          next = { status: 'refused', why: out.why as HomeSetupRefusalOf<C>, at: 'confirm' };
        } else {
          next = { status: 'failed', error: new Error(`unexpected ${out.status}`), at: 'confirm' };
        }
      } catch (error) {
        if (boxRef.current !== p.box) return { status: 'idle' };
        if (answerLost(error)) {
          next = { status: 'lost', preview: p.preview };
        } else {
          hold(null);
          readHomeSetupAgain(qc, call);
          next = { status: 'failed', error, at: 'confirm' };
        }
      } finally {
        inFlight.current = false;
      }
      setState(next);
      return next;
    },
    [api, call, qc, hold],
  );

  const confirm = useCallback(async (): Promise<Flow> => {
    const h = held.current;
    if (!h || state.status !== 'preview' || !state.held || state.lapsed) return state;
    if (!(Date.now() < homeSetupExpires(h))) {
      lapse('expired');
      return state;
    }
    // The token leaves the page's hands now: only Try again of this same request may send it again.
    held.current = null;
    const p: Pending<P> = { ...h, preview: state.preview };
    hold(p);
    return send(p);
  }, [state, send, hold, lapse]);

  const retry = useCallback(async (): Promise<Flow> => {
    const p = pendingOf();
    return p ? send(p) : { status: 'idle' };
  }, [pendingOf, send]);

  /** Forgets a preview's token; a confirmation on its way or lost stays until it is answered. */
  const cancel = useCallback(() => {
    setState((s) => {
      if (s.status === 'confirming' || s.status === 'lost' || s.status === 'previewing') return s;
      held.current = null;
      return { status: 'idle' };
    });
  }, []);

  return {
    state,
    preview,
    confirm,
    retry,
    cancel,
    /** A preview or a confirmation is on its way. */
    sending: state.status === 'previewing' || state.status === 'confirming',
    /** Confirm may be pressed now. */
    mayConfirm: state.status === 'preview' && state.held && state.lapsed === null,
  };
}

/** The owner's writer choices for ties (`devices.channels`). */
export function useHomeChannelWriter(api: HomeAppApi | null, box: string, revision: number | null) {
  return useHomeSetupChange(api, box, 'devices.channels', revision);
}

/** The owner's local push changes (`push.setup`). */
export function useHomePushChange(api: HomeAppApi | null, box: string, revision: number | null) {
  return useHomeSetupChange(api, box, 'push.setup', revision);
}
