/**
 * Local media players and displays in React (Home API 2.35, `docs/contracts/home-media.md`): the players a page at a
 * time with their groups, read again when Home says devices changed; one action at a time, each with a request id of
 * its own; and an automation's media review with the grant an owner or admin gives or revokes. Works in React DOM and
 * React Native; `media.ts` turns it into words.
 *
 * Nothing is ever sent again by itself. An action whose answer never came stays unknown (`lost`): the players are read
 * again so the person sees how it is now, and only a new press sends a new action. A grant names the review the person
 * read; when Home says that review changed (`stale`) the review is read again and nothing is granted in its place.
 * Another Home box or another session forgets what was said, and an answer that comes after that is dropped.
 */
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  HomeApiVersion,
  HomeRole,
  HomeRoute,
  MediaAct,
  MediaGroupRow,
  MediaOutput,
  MediaPlayerRow,
  MediaSubject,
} from '@whombat/home-api/v2';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { newControlRequest } from '../homeBox/control';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import { QUERY_ROOT } from '../query/keys';
import type { HomeAppApi } from './api';
import {
  type HomeMediaAccess,
  type HomeMediaActState,
  type HomeMediaControls,
  type HomeMediaGrantChange,
  type HomeMediaGrantDays,
  homeMediaAccess,
} from './media';
import { homeAppQueryKey } from './reactBase';

export const HOME_MEDIA_KEY = homeAppQueryKey('media', {});
/** 32 players at 16 a page: more pages than that means Home changed under the list. */
const PAGES_MAX = 2;

const unreachable = () => new HomeBoxV2Error({ code: 'unreachable', since: new Date().toISOString() });

/** Refusals are answers: reads try once more only when the session itself failed. */
function retryReadOnce(failureCount: number, error: unknown): boolean {
  return !(error instanceof HomeBoxV2Error) && failureCount < 1;
}

/** Errors that leave it unknown whether Home got the action or the change. */
function answerLost(error: unknown): boolean {
  if (!(error instanceof HomeBoxV2Error)) return true;
  return error.code === 'unreachable' || error.code === 'tunnel' || error.code === 'busy';
}

/** The review's cache key for a rule or a scene. */
export function homeMediaReviewKey(subject: MediaSubject) {
  return homeAppQueryKey('media.review', { subject });
}

/* The players --------------------------------------------------------------------------------------------------- */

export interface HomeMediaOptions {
  version: Pick<HomeApiVersion, 'major' | 'minor'> | null | undefined;
  role: HomeRole | null | undefined;
  /** The route of the session open now; null while it isn't. */
  route: HomeRoute | null | undefined;
  connected: boolean;
  enabled?: boolean;
}

/**
 * The players and screens as Home lists them to this person, every page in Home's order, and the player groups from
 * the first page. While the session is away the last read stays and nothing is asked; Home's `changed` with devices
 * reads it again (`live.ts`).
 */
export function useHomeMedia(api: HomeAppApi | null, o: HomeMediaOptions) {
  const access: HomeMediaAccess = homeMediaAccess(o.version, o);
  const read = api !== null && access.view === 'shown' && o.connected && o.enabled !== false;
  const query = useInfiniteQuery({
    queryKey: HOME_MEDIA_KEY,
    queryFn: async ({ pageParam }): Promise<MediaOutput> => {
      if (!api) throw unreachable();
      return api.call('media', pageParam ? { after: pageParam } : {});
    },
    initialPageParam: null as string | null,
    getNextPageParam: (last, pages) => (pages.length < PAGES_MAX ? last.next : null),
    enabled: read,
    retry: retryReadOnce,
  });
  const pages = query.data?.pages;
  const rows = useMemo((): readonly MediaPlayerRow[] | null => {
    if (!pages) return null;
    const seen = new Set<string>();
    const out: MediaPlayerRow[] = [];
    for (const page of pages)
      for (const row of page.players) {
        if (seen.has(row.player)) continue;
        seen.add(row.player);
        out.push(row);
      }
    return out;
  }, [pages]);
  const groups = useMemo((): readonly MediaGroupRow[] | null => pages?.[0]?.groups ?? null, [pages]);
  const [now, setNow] = useState(() => Date.now());
  // A new answer is told against the clock as it is now.
  useEffect(() => {
    if (query.dataUpdatedAt > 0) setNow(Date.now());
  }, [query.dataUpdatedAt]);
  return {
    access,
    /** Every player read so far; null before the first page answered. */
    rows,
    groups,
    loading: read && query.isPending && query.fetchStatus !== 'idle',
    /** The read failed and nothing is held to show. */
    error: rows === null ? query.error : null,
    reading: query.isFetching,
    hasMore: read && query.hasNextPage,
    readingMore: query.isFetchingNextPage,
    more: () => {
      if (read && query.hasNextPage && !query.isFetchingNextPage) void query.fetchNextPage();
    },
    readAgain: () => {
      setNow(Date.now());
      void query.refetch();
    },
    now,
  };
}

/* One action, once ---------------------------------------------------------------------------------------------- */

export interface HomeMediaActOptions {
  /** The open Home box: another one forgets what was said. */
  box: string;
  /** Who is in which session now; a change forgets what was said, and a late answer is dropped. */
  session: string | null;
}

/**
 * One action at a time. Each press is a new request id; an answer is what Home said, and the players are read again
 * after every one. A lost answer is said as unknown and never sent again: the person checks the player and presses
 * again if they still want it, which is a new action.
 */
export function useHomeMediaAct(api: HomeAppApi | null, o: HomeMediaActOptions) {
  const qc = useQueryClient();
  const [state, setState] = useState<HomeMediaActState>({ status: 'idle' });
  const gen = useRef(0);
  const inFlight = useRef(false);
  const where = `${o.box}|${o.session ?? ''}`;
  const whereRef = useRef(where);
  useEffect(() => {
    if (whereRef.current === where) return;
    whereRef.current = where;
    gen.current += 1;
    inFlight.current = false;
    setState({ status: 'idle' });
  }, [where]);
  // Leaving the page: a late answer finds nothing to say it in.
  useEffect(
    () => () => {
      gen.current += 1;
    },
    [],
  );

  const act = useCallback(
    async (
      player: string,
      action: MediaAct,
      opts: { confirmed: boolean; room?: string },
    ): Promise<HomeMediaActState> => {
      if (!api || inFlight.current) return { status: 'idle' };
      inFlight.current = true;
      gen.current += 1;
      const mine = gen.current;
      const request = newControlRequest();
      setState({ status: 'sending', player, act: action, request });
      let next: HomeMediaActState;
      try {
        const out = await api.call('media.act', {
          player,
          act: action,
          request,
          confirmed: opts.confirmed,
          ...(opts.room ? { room: opts.room } : {}),
        });
        next = { status: 'answered', player, act: action, out };
      } catch (error) {
        next = answerLost(error)
          ? { status: 'lost', player, act: action, request }
          : { status: 'failed', player, act: action, error };
      }
      if (gen.current !== mine) return { status: 'idle' };
      inFlight.current = false;
      // How it is now, whatever came of it: never a second send.
      void qc.invalidateQueries({ queryKey: HOME_MEDIA_KEY });
      setState(next);
      return next;
    },
    [api, qc],
  );

  return {
    state,
    act,
    /** Forgets what was said; an action on its way keeps going and is said when it comes. */
    dismiss: useCallback(() => setState((s) => (s.status === 'sending' ? s : { status: 'idle' })), []),
    sending: state.status === 'sending',
  };
}

/* An automation's review and grant ------------------------------------------------------------------------------ */

/** The media review of a rule or scene, for owners and admins; read again when Home says rules or devices changed. */
export function useHomeMediaReview(api: HomeAppApi | null, subject: MediaSubject | null, enabled: boolean) {
  return useQuery({
    queryKey: subject ? homeMediaReviewKey(subject) : homeAppQueryKey('media.review', {}),
    queryFn: () => {
      if (!api || !subject) throw unreachable();
      return api.call('media.review', { subject });
    },
    enabled: api !== null && subject !== null && enabled,
    retry: retryReadOnce,
  });
}

/**
 * Granting a review seen, for some days or until revoked, and revoking: one at a time, each once. Every outcome reads
 * the review again; a refusal or a lost answer is said and nothing is sent again by itself. A scene's grant (2.40) also
 * reads the scenes again, whose rows say whether their player steps are granted. Another Home box, subject or session
 * (`session`: who is in which session, with their role and route) forgets what was said, and a late answer is dropped.
 */
export function useHomeMediaGrant(
  api: HomeAppApi | null,
  o: { box: string; subject: MediaSubject; session?: string | null },
) {
  const qc = useQueryClient();
  const [state, setState] = useState<HomeMediaGrantChange>({ status: 'idle' });
  const inFlight = useRef(false);
  const where = `${o.box}|${JSON.stringify(o.subject)}|${o.session ?? ''}`;
  const whereRef = useRef(where);
  useEffect(() => {
    if (whereRef.current === where) return;
    whereRef.current = where;
    setState({ status: 'idle' });
  }, [where]);
  const subject = o.subject;

  const send = useCallback(
    async (
      kind: 'grant' | 'revoke',
      ask: () => Promise<HomeMediaGrantChange>,
    ): Promise<HomeMediaGrantChange> => {
      if (!api || inFlight.current) return { status: 'idle' };
      const from = whereRef.current;
      inFlight.current = true;
      setState({ status: 'sending', kind });
      let next: HomeMediaGrantChange;
      try {
        next = await ask();
      } catch (error) {
        next = answerLost(error) ? { status: 'lost', kind } : { status: 'failed', kind, error };
      } finally {
        inFlight.current = false;
      }
      if (whereRef.current !== from) return { status: 'idle' };
      void qc.invalidateQueries({ queryKey: homeAppQueryKey('media.review', {}).slice(0, 3) });
      if ('scene' in subject)
        void qc.invalidateQueries({ queryKey: [QUERY_ROOT, 'homeBox', { call: 'scenes' }] });
      setState(next);
      return next;
    },
    [api, qc, subject],
  );

  const grant = useCallback(
    (reviewed: string, days: HomeMediaGrantDays) =>
      send('grant', async () => {
        const out = await (api as HomeAppApi).call('media.grant', { subject, reviewed, days });
        return out.status === 'granted'
          ? { status: 'granted' }
          : { status: 'refused', kind: 'grant', why: out.why };
      }),
    [api, send, subject],
  );

  const revoke = useCallback(
    () =>
      send('revoke', async () => {
        const out = await (api as HomeAppApi).call('media.revoke', { subject });
        return out.status === 'revoked'
          ? { status: 'revoked' }
          : { status: 'refused', kind: 'revoke', why: out.why };
      }),
    [api, send, subject],
  );

  return {
    state,
    grant,
    revoke,
    dismiss: useCallback(() => setState((s) => (s.status === 'sending' ? s : { status: 'idle' })), []),
    sending: state.status === 'sending',
  };
}

/** Only explicit edits override the player's latest reading. After a press let the next answer supply the
 * actual volume, including any rounding the equipment applied. Never carry a draft into another group. */
export function useHomeMediaVolumes(controls: HomeMediaControls | null, onSend: (act: MediaAct) => void) {
  const [draft, setVolume] = useState<string | null>(null);
  const [groupDraft, setGroupDraft] = useState<{ group: string; value: string } | null>(null);
  const group = controls?.groupVolume;
  return {
    volume: draft ?? String(controls?.volume?.now ?? ''),
    setVolume,
    groupVolume: group && groupDraft?.group === group.group ? groupDraft.value : String(group?.now ?? ''),
    setGroupVolume: (value: string) => {
      if (group) setGroupDraft({ group: group.group, value });
    },
    send: (act: MediaAct) => {
      if (act.kind === 'set_volume' || act.kind === 'step_volume') setVolume(null);
      if (act.kind === 'group_volume' || act.kind === 'group_leave' || act.kind === 'group_join')
        setGroupDraft(null);
      onSend(act);
    },
  };
}
