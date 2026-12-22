/**
 * The local alarm in React (Home API 2.34, `docs/contracts/home-alarm.md`): the alarm read for the person and read again
 * now and then while it shows (2.34 has no live message for it), the person's own requests one at a time, and the
 * owner's setup with Home's review, a save that is always switched off, undo and rehearsing in shadow. Works in React DOM
 * and React Native; `alarm.ts` turns it into words.
 *
 * Nothing is sent again by itself. A request is checked against the answer held just before it goes (its age, the
 * person's role, route and rights); an answer that doesn't come leaves it unknown whether Home did it, so the alarm is
 * read again and the person looks before asking again. What Home told one person goes when another person or role takes
 * the session, and a review's single-use token goes when the session or the Home box changes.
 */
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  AlarmOperation,
  AlarmOperationRefusal,
  AlarmProof,
  AlarmRefusal,
  AlarmRefusalItem,
  AlarmSaveRefusal,
  AlarmSetupOutput,
  AlarmSetupPreview,
  AlarmStatusOutput,
  DeviceRow,
  DevicesList,
  HomeApiVersion,
  HomeRole,
  HomeRoute,
} from '@whombat/home-api/v2';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import {
  type HomeAlarmAccess,
  type HomeAlarmDraft,
  type HomeAlarmRequest,
  homeAlarmAccess,
  homeAlarmRequestCall,
  homeAlarmRequestOffered,
} from './alarm';
import { homeAlarmHurries } from './alarmLive';
import type { HomeAppApi } from './api';
import { homeAppQueryKey } from './reactBase';

export const HOME_ALARM_KEY = homeAppQueryKey('alarm', {});
export const HOME_ALARM_SETUP_KEY = homeAppQueryKey('alarm.setup', {});
const HOME_ALARM_DEVICES_KEY = homeAppQueryKey('devices', { for: 'alarm' });
/** How often the alarm is read again while a page shows it and the session is open: a request needs a recent answer. */
export const HOME_ALARM_READ_EVERY_MS = 10_000;
/** How often the page looks at its clock, so controls go when the answer held is older than Home allows. */
export const HOME_ALARM_TICK_MS = 5_000;
/** From 2.59, while it counts down or goes off: read again sooner, and the seconds shown move. */
export const HOME_ALARM_HURRY_READ_MS = 2_000;
export const HOME_ALARM_HURRY_TICK_MS = 250;
/** Devices are read 50 a page for choosing a zone or a siren, at most this many pages. */
const DEVICE_PAGES_MAX = 4;

const unreachable = () => new HomeBoxV2Error({ code: 'unreachable', since: new Date().toISOString() });

/** Refusals are answers: reads try once more only when the session itself failed. */
function retryReadOnce(failureCount: number, error: unknown): boolean {
  return !(error instanceof HomeBoxV2Error) && !(error instanceof HomeAlarmSetupRefused) && failureCount < 1;
}

/** Errors that leave it unknown whether Home got the request. */
function answerLost(error: unknown): boolean {
  if (!(error instanceof HomeBoxV2Error)) return true;
  return error.code === 'unreachable' || error.code === 'tunnel' || error.code === 'busy';
}

/* The alarm ----------------------------------------------------------------------------------------------------- */

export interface HomeAlarmOptions {
  version: Pick<HomeApiVersion, 'major' | 'minor'> | null | undefined;
  role: HomeRole | null | undefined;
  /** The route of the session open now; null while it isn't. */
  route: HomeRoute | null | undefined;
  connected: boolean;
  /** Who is in the session open now (their person id); null while none is. */
  person: string | null;
  enabled?: boolean;
}

/**
 * The alarm as Home tells this person. While the session is away the last answer stays and nothing is asked; while it
 * is open the alarm is read again every `HOME_ALARM_READ_EVERY_MS`. `now` moves on its own, so a page drops its
 * controls once the answer it holds is older than Home allows.
 */
export function useHomeAlarm(api: HomeAppApi | null, o: HomeAlarmOptions) {
  const qc = useQueryClient();
  const access: HomeAlarmAccess = homeAlarmAccess(o.version, o);
  const shown = access.view === 'shown';
  const more = access.view === 'shown' && access.more;
  const read = api !== null && shown && o.connected && o.enabled !== false;
  // Another person or role in the session: what Home told the one before goes with them.
  const who = o.connected ? `${o.person ?? ''}|${o.role ?? ''}` : null;
  const whoRef = useRef(who);
  useEffect(() => {
    if (who === null) return;
    if (whoRef.current !== null && whoRef.current !== who) {
      void qc.resetQueries({ queryKey: HOME_ALARM_KEY, exact: true });
      void qc.resetQueries({ queryKey: HOME_ALARM_SETUP_KEY, exact: true });
    }
    whoRef.current = who;
  }, [who, qc]);
  const query = useQuery({
    queryKey: HOME_ALARM_KEY,
    queryFn: async (): Promise<AlarmStatusOutput> => {
      if (!api) throw unreachable();
      return api.call('alarm', {});
    },
    enabled: read,
    retry: retryReadOnce,
    staleTime: 0,
    refetchInterval: (q) => {
      if (!read) return false;
      const s = q.state.data;
      return more && s?.status === 'alarm' && homeAlarmHurries(s)
        ? HOME_ALARM_HURRY_READ_MS
        : HOME_ALARM_READ_EVERY_MS;
    },
  });
  const hurry = more && query.data?.status === 'alarm' && homeAlarmHurries(query.data);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (query.dataUpdatedAt > 0) setNow(Date.now());
  }, [query.dataUpdatedAt]);
  useEffect(() => {
    if (!shown) return;
    const id = setInterval(() => setNow(Date.now()), hurry ? HOME_ALARM_HURRY_TICK_MS : HOME_ALARM_TICK_MS);
    return () => clearInterval(id);
  }, [shown, hurry]);
  const refetch = query.refetch;
  const readAgain = useCallback(() => {
    setNow(Date.now());
    void refetch();
  }, [refetch]);
  return {
    access,
    /** The last answer; null before the first. */
    status: query.data ?? null,
    /** When it came, by this device's clock: a countdown is measured from then. */
    readAt: query.dataUpdatedAt,
    loading: read && query.isPending && query.fetchStatus !== 'idle',
    /** The read failed and nothing is held to show. */
    error: query.data === undefined ? query.error : null,
    reading: query.isFetching,
    readAgain,
    now,
  };
}

/* A person's requests ------------------------------------------------------------------------------------------- */

export type HomeAlarmRequestState =
  | { status: 'idle' }
  | { status: 'sending'; request: HomeAlarmRequest }
  /** Done in the alarm's own state (arm, disarm, acknowledge, reset). */
  | { status: 'done'; request: HomeAlarmRequest }
  /** A lock or gate: every check passed, Home recorded it, and nothing moved. */
  | { status: 'withheld'; request: HomeAlarmRequest }
  | { status: 'refused'; request: HomeAlarmRequest; why: AlarmRefusal; items: readonly AlarmRefusalItem[] }
  /** The answer held no longer offers it (too old, rights or route changed): nothing was sent; it is read again. */
  | { status: 'not_offered'; request: HomeAlarmRequest }
  /** No answer came: unknown whether it happened. The alarm is read again; nothing is sent again by itself. */
  | { status: 'lost'; request: HomeAlarmRequest }
  /** Home answered with an error: nothing happened. */
  | { status: 'failed'; request: HomeAlarmRequest; error: unknown };

export interface HomeAlarmRequestOptions {
  /** The open Home box: another one forgets what was said. */
  box: string;
  /** Who is in which session now (person, role and route); a change forgets what was said and drops a late answer. */
  session: string | null;
}

/**
 * The person's own requests, one at a time, each at the revision of the answer held and only when that answer still
 * offers it at the moment it is sent. Every outcome reads the alarm again.
 */
export function useHomeAlarmRequest(api: HomeAppApi | null, o: HomeAlarmRequestOptions) {
  const qc = useQueryClient();
  const [state, setState] = useState<HomeAlarmRequestState>({ status: 'idle' });
  const inFlight = useRef(false);
  const where = `${o.box}#${o.session ?? ''}`;
  const whereRef = useRef(where);
  useEffect(() => {
    if (whereRef.current === where) return;
    whereRef.current = where;
    setState({ status: 'idle' });
  }, [where]);
  const readAgain = useCallback(() => void qc.invalidateQueries({ queryKey: HOME_ALARM_KEY }), [qc]);

  const send = useCallback(
    async (
      request: HomeAlarmRequest,
      held: { status: AlarmStatusOutput | null; access: HomeAlarmAccess },
      /** From 2.59: goes into the call alone; no state here ever holds a code. */
      proof?: AlarmProof,
      /** The revision that proof was made for, when a newer answer came in meanwhile. */
      revision?: number,
    ): Promise<HomeAlarmRequestState> => {
      if (!api || inFlight.current || o.session === null) return { status: 'idle' };
      const from = whereRef.current;
      const s = held.status;
      if (s?.status !== 'alarm' || !homeAlarmRequestOffered(s, held.access, Date.now(), request)) {
        readAgain();
        const next: HomeAlarmRequestState = { status: 'not_offered', request };
        setState(next);
        return next;
      }
      inFlight.current = true;
      setState({ status: 'sending', request });
      let next: HomeAlarmRequestState;
      try {
        const ask = homeAlarmRequestCall(request, revision ?? s.revision, proof);
        let out:
          | { status: 'done' | 'withheld' }
          | { status: 'refused'; why: AlarmRefusal; items: AlarmRefusalItem[] };
        switch (ask.call) {
          case 'alarm.arm':
            out = await api.call('alarm.arm', ask.input);
            break;
          case 'alarm.access.release':
          case 'alarm.access.secure':
            out = await api.call(ask.call, ask.input);
            break;
          default:
            out = await api.call(ask.call, ask.input);
        }
        next =
          out.status === 'refused'
            ? { status: 'refused', request, why: out.why, items: out.items }
            : { status: out.status, request };
      } catch (error) {
        next = answerLost(error) ? { status: 'lost', request } : { status: 'failed', request, error };
      } finally {
        inFlight.current = false;
      }
      readAgain();
      if (whereRef.current !== from) return { status: 'idle' };
      setState(next);
      return next;
    },
    [api, o.session, readAgain],
  );

  return {
    state,
    send,
    dismiss: useCallback(() => setState((s) => (s.status === 'sending' ? s : { status: 'idle' })), []),
    sending: state.status === 'sending',
  };
}

/* The owner's setup --------------------------------------------------------------------------------------------- */

/** Home refused to show the setup: this route isn't the home network or the box's own Link. */
export class HomeAlarmSetupRefused extends Error {
  readonly why: 'route';
  constructor() {
    super('Home box alarm setup: route');
    this.name = 'HomeAlarmSetupRefused';
    this.why = 'route';
  }
}

export type HomeAlarmSetupRead = Extract<AlarmSetupOutput, { status: 'setup' }>;

/** The saved setup, for the owner on the home network or the box's own Link. */
export function useHomeAlarmSetup(api: HomeAppApi | null, enabled: boolean) {
  const read = api !== null && enabled;
  const query = useQuery({
    queryKey: HOME_ALARM_SETUP_KEY,
    queryFn: async (): Promise<HomeAlarmSetupRead> => {
      if (!api) throw unreachable();
      const out = await api.call('alarm.setup', {});
      if (out.status === 'refused') throw new HomeAlarmSetupRefused();
      return out;
    },
    enabled: read,
    retry: retryReadOnce,
    staleTime: 0,
  });
  const refetch = query.refetch;
  return {
    setup: query.data ?? null,
    loading: read && query.isPending && query.fetchStatus !== 'idle',
    error: query.data === undefined ? query.error : null,
    readAgain: useCallback(() => void refetch(), [refetch]),
  };
}

type SetupKind = 'preview' | 'save' | 'operation';

export type HomeAlarmSetupChange =
  | { status: 'idle' }
  | { status: 'sending'; kind: SetupKind }
  /** Home's review, with the draft it reviewed (null for an undo). */
  | { status: 'preview'; preview: AlarmSetupPreview; draft: HomeAlarmDraft | null }
  | { status: 'saved'; change: 'save' | 'restore' | 'remove' }
  | { status: 'switched'; operation: AlarmOperation }
  /** Nothing changed; the setup is read again where that helps. */
  | { status: 'refused'; kind: SetupKind; why: AlarmSaveRefusal | AlarmOperationRefusal | 'nothing_to_undo' }
  /** No answer came: unknown whether it changed. The setup is read again; nothing is sent again by itself. */
  | { status: 'lost'; kind: SetupKind }
  | { status: 'failed'; kind: SetupKind; error: unknown };

/**
 * The owner's changes, one at a time: ask Home to review a draft or an undo at the revision seen, save what it
 * reviewed with its single-use token (always switched off), and switch the saved setup between off and shadow at the
 * revision and digest seen. A save or a switch reads the setup and the alarm again. The token is dropped with the
 * session, the Home box, or once it has run out.
 */
export function useHomeAlarmSetupChange(api: HomeAppApi | null, o: HomeAlarmRequestOptions) {
  const qc = useQueryClient();
  const [state, setState] = useState<HomeAlarmSetupChange>({ status: 'idle' });
  const inFlight = useRef(false);
  const where = `${o.box}#${o.session ?? ''}`;
  const whereRef = useRef(where);
  useEffect(() => {
    if (whereRef.current === where) return;
    whereRef.current = where;
    setState({ status: 'idle' });
  }, [where]);
  const readAgain = useCallback(() => {
    void qc.invalidateQueries({ queryKey: HOME_ALARM_SETUP_KEY });
    void qc.invalidateQueries({ queryKey: HOME_ALARM_KEY });
  }, [qc]);

  const run = useCallback(
    async (
      kind: SetupKind,
      ask: (api: HomeAppApi) => Promise<HomeAlarmSetupChange>,
    ): Promise<HomeAlarmSetupChange> => {
      if (!api || inFlight.current || o.session === null) return { status: 'idle' };
      const from = whereRef.current;
      inFlight.current = true;
      setState({ status: 'sending', kind });
      let next: HomeAlarmSetupChange;
      try {
        next = await ask(api);
      } catch (error) {
        next = answerLost(error) ? { status: 'lost', kind } : { status: 'failed', kind, error };
      } finally {
        inFlight.current = false;
      }
      // A review changes nothing at home; anything else, and any refusal, reads the setup and the alarm again.
      if (next.status !== 'preview') readAgain();
      if (whereRef.current !== from) return { status: 'idle' };
      setState(next);
      return next;
    },
    [api, o.session, readAgain],
  );

  const preview = useCallback(
    (revision: number, draft: HomeAlarmDraft | null) =>
      run('preview', async (a) => {
        const out = await a.call(
          'alarm.setup.preview',
          draft ? { from: 'draft', revision, setup: draft } : { from: 'undo', revision },
        );
        return out.status === 'refused'
          ? { status: 'refused', kind: 'preview', why: out.why === 'route' ? 'route' : out.why }
          : { status: 'preview', preview: out, draft };
      }),
    [run],
  );

  const save = useCallback(
    (held: AlarmSetupPreview) =>
      run('save', async (a) => {
        // A token that ran out is never sent: Home would refuse it, and the owner reviews again.
        if (!held.confirm || !held.expires || !(Date.parse(held.expires) > Date.now()))
          return { status: 'refused', kind: 'save', why: 'expired' };
        const out = await a.call('alarm.setup.save', { revision: held.revision, confirm: held.confirm });
        return out.status === 'saved'
          ? { status: 'saved', change: out.change }
          : { status: 'refused', kind: 'save', why: out.why };
      }),
    [run],
  );

  const operation = useCallback(
    (revision: number, digest: string, to: AlarmOperation) =>
      run('operation', async (a) => {
        const out = await a.call('alarm.operation', { revision, digest, operation: to });
        return out.status === 'set'
          ? { status: 'switched', operation: out.operation }
          : { status: 'refused', kind: 'operation', why: out.why };
      }),
    [run],
  );

  return {
    state,
    preview,
    save,
    operation,
    dismiss: useCallback(() => setState((s) => (s.status === 'sending' ? s : { status: 'idle' })), []),
    sending: state.status === 'sending',
  };
}

/* Devices to choose from ---------------------------------------------------------------------------------------- */

/** The Home box's devices, a page at a time, for choosing what a new zone watches or a new siren switches. */
export function useHomeAlarmDevices(api: HomeAppApi | null, enabled: boolean) {
  const read = api !== null && enabled;
  const query = useInfiniteQuery({
    queryKey: HOME_ALARM_DEVICES_KEY,
    queryFn: async ({ pageParam }): Promise<DevicesList> => {
      if (!api) throw unreachable();
      return api.call('devices', pageParam ? { after: pageParam, limit: 50 } : { limit: 50 });
    },
    initialPageParam: null as string | null,
    getNextPageParam: (last, pages) => (pages.length < DEVICE_PAGES_MAX ? last.next : null),
    enabled: read,
    retry: retryReadOnce,
  });
  const pages = query.data?.pages;
  const rows = useMemo(
    (): readonly DeviceRow[] | null => (pages ? pages.flatMap((p) => p.rows) : null),
    [pages],
  );
  return {
    rows,
    loading: read && query.isPending && query.fetchStatus !== 'idle',
    error: rows === null ? query.error : null,
    hasMore: read && query.hasNextPage,
    readingMore: query.isFetchingNextPage,
    more: () => {
      if (read && query.hasNextPage && !query.isFetchingNextPage) void query.fetchNextPage();
    },
  };
}
