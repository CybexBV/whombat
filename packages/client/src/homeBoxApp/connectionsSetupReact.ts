/**
 * Connecting cameras, players, brokers and ESPHome nodes in React (Home API 2.60), for the web and the phone. Only the
 * reads go through the query cache: a summary, one connection, what was found and a broker's topics hold no login. The
 * guide and every change live in this screen's memory, and a login only in the field it is typed in.
 */
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { ConnectorsList, HomeCallInput, HomeCallOutput } from '@whombat/home-api/v2';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import { QUERY_ROOT } from '../query/keys';
import type { HomeAppApi } from './api';
import { homeCameraKey } from './cameras';
import type { HomeConnection } from './connection';
import {
  type ConnectionGuideStart,
  type ConnectionKeepsake,
  createConnectionGuide,
} from './connectionsGuide';
import type {
  ConnectionFamily,
  ConnectionItem,
  ConnectionRow,
  ConnectionsSummary,
  LoginFields,
} from './connectionsSetup';
import { connectionFamilyName } from './connectionsSetup';
import {
  createSetupChange,
  type SetupChangeOf,
  type SourcesAsker,
  type SourcesCall,
  type SourcesFlag,
  sourcesSetupAccess,
} from './connectionsSetupChange';
import { homeAppQueryKey } from './reactBase';

/** The open Home box as these screens need it; `HomeBoxHere` of either app fits. */
export interface SourcesHere extends SourcesAsker {
  app: HomeAppApi | null;
  box: string;
  connection: HomeConnection;
}
export const CONNECTIONS_KEY = homeAppQueryKey('connections.setup', { action: 'summary' });
const retry = (count: number, error: unknown) => !(error instanceof HomeBoxV2Error) && count < 1;
const PAGES = 8;

/**
 * Whether this box has one of the three setups and this person may use it now. An older box, or one that doesn't say
 * it has it, answers `older`: the app then shows what it always did.
 */
export function useSourcesSetup(here: SourcesHere | null, flag: SourcesFlag) {
  const app = here?.app ?? null;
  const access = here ? sourcesSetupAccess(here) : 'offline';
  const list = useQuery({
    queryKey: homeAppQueryKey('connectors', {}),
    queryFn: (): Promise<ConnectorsList> => (app as HomeAppApi).call('connectors', {}),
    enabled: access === 'ready' && !!app,
    retry,
  });
  const has = list.data?.setup?.[flag];
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    if (has) setSeen(true);
  }, [has]);
  return {
    access: access === 'ready' && list.data && !has ? ('older' as const) : access,
    ready: access === 'ready' && has === true,
    /** It was here in this visit, so a form stays while the session is away. */
    seen: seen || has === true,
  };
}
export type SourcesSetup = ReturnType<typeof useSourcesSetup>;

/* Reads ------------------------------------------------------------------------------------------------------------- */

async function pages<T, P extends { next: string | null }>(
  read: (after?: string) => Promise<P>,
  rows: (page: P) => readonly T[],
): Promise<{ first: P; rows: T[] }> {
  const first = await read();
  const all = [...rows(first)];
  let { next } = first;
  for (let i = 1; next && i < PAGES; i++) {
    const page = await read(next);
    all.push(...rows(page));
    next = page.next;
  }
  return { first, rows: all };
}

type In = HomeCallInput<'connections.setup'>;
type Out = HomeCallOutput<'connections.setup'>;
async function ask<S extends Out['status']>(app: HomeAppApi, input: In, status: S) {
  const out = await app.call('connections.setup', input);
  if (out.status !== status) throw new HomeBoxV2Error({ code: 'invalid_input', paths: ['status'] });
  return out as Extract<Out, { status: S }>;
}

export function useConnections(here: SourcesHere | null, enabled: boolean) {
  const app = here?.app ?? null;
  return useQuery({
    queryKey: CONNECTIONS_KEY,
    enabled: enabled && !!app,
    retry,
    queryFn: async (): Promise<ConnectionsSummary> => {
      const { first, rows } = await pages(
        async (after) =>
          (await ask(app as HomeAppApi, { action: 'summary', ...(after && { after }) }, 'summary')).summary,
        (s) => s.connections,
      );
      return { ...first, connections: rows, next: null };
    },
  });
}

export interface ConnectionDetail {
  revision: number;
  connection: ConnectionRow;
  settings: Extract<Out, { status: 'connection' }>['settings'];
  items: ConnectionItem[];
}
export function useConnection(here: SourcesHere | null, connection: string | null, enabled: boolean) {
  const app = here?.app ?? null;
  return useQuery({
    queryKey: homeAppQueryKey('connections.setup', { action: 'connection', connection }),
    enabled: enabled && !!app && !!connection,
    retry,
    queryFn: async (): Promise<ConnectionDetail> => {
      const { first, rows } = await pages(
        (after) =>
          ask(
            app as HomeAppApi,
            { action: 'connection', connection: connection as string, ...(after && { after }) },
            'connection',
          ),
        (p) => p.items,
      );
      return {
        revision: first.revision,
        connection: first.connection,
        settings: first.settings,
        items: rows,
      };
    },
  });
}

/** A saved connection's cameras as camera access names them, to go on there with one filled in. */
export function useConnectionCameras(here: SourcesHere | null, connection: string | null) {
  const read = useConnection(here, connection, !!connection);
  return {
    /** Still being read: going on now would lose which camera it was. */
    reading: !!connection && read.isPending && read.fetchStatus !== 'idle',
    cameras: (read.data?.items ?? []).flatMap((i) =>
      i.kind === 'camera' ? [{ key: homeCameraKey(i), name: i.name }] : [],
    ),
  };
}

/** What Home already heard of this family. It starts no scan. */
export function useConnectionsFound(here: SourcesHere | null, family: ConnectionFamily, enabled: boolean) {
  const app = here?.app ?? null;
  return useQuery({
    queryKey: homeAppQueryKey('connections.setup', { action: 'find', family }),
    enabled: enabled && !!app && family !== 'home_screen',
    retry,
    queryFn: async () => (await ask(app as HomeAppApi, { action: 'find', family }, 'found')).devices,
  });
}

export function useBrokerTopics(here: SourcesHere | null, connection: string, enabled: boolean) {
  const app = here?.app ?? null;
  return useQuery({
    queryKey: homeAppQueryKey('connections.setup', { action: 'topics', connection }),
    enabled: enabled && !!app,
    retry,
    queryFn: async () =>
      (
        await pages(
          (after) =>
            ask(app as HomeAppApi, { action: 'topics', connection, ...(after && { after }) }, 'topics'),
          (p) => p.topics,
        )
      ).rows,
  });
}

/* Changes ----------------------------------------------------------------------------------------------------------- */

const READS: Record<SourcesCall, readonly string[]> = {
  'connections.setup': [
    'connections.setup',
    'push.setup',
    'connectors.directory',
    'connectors',
    'cameras',
    'media',
    'devices',
  ],
  'weather.setup': ['weather.setup', 'dashboard', 'energy'],
  'events.setup': ['events.setup', 'rules.workshop', 'rules', 'presence.inputs'],
};

export function useReadSourcesAgain(call: SourcesCall) {
  const qc = useQueryClient();
  return useCallback(() => {
    for (const c of READS[call])
      void qc.invalidateQueries({ queryKey: [QUERY_ROOT, 'homeBox', { call: c }] });
  }, [qc, call]);
}

/** One change from preview to undo. What it holds, a webhook's key too, goes when the screen does. */
export function useSetupChange<C extends SourcesCall>(
  here: SourcesHere | null,
  call: C,
  revision: number | null | undefined,
) {
  const now = useRef({ app: here?.app ?? null, revision, saved: () => {} });
  now.current = { app: here?.app ?? null, revision, saved: useReadSourcesAgain(call) };
  const [, redraw] = useState(0);
  const [change] = useState(() =>
    createSetupChange(call, () => now.current.app, {
      revision: async () => {
        if (!now.current.revision) throw new Error('No revision');
        return now.current.revision;
      },
      onState: () => redraw((n) => n + 1),
      onSaved: () => now.current.saved(),
    }),
  );
  useEffect(() => () => change.clear(), [change]);
  return {
    ...change.state(),
    ask: (next: SetupChangeOf<C>) => void change.preview(next),
    confirm: () => void change.confirm(),
    undo: () => void change.undo(),
    clear: change.clear,
  };
}
export type SetupChangeHook<C extends SourcesCall> = ReturnType<typeof useSetupChange<C>>;

/** Try a saved connection once. */
export function useConnectionTest(here: SourcesHere | null, connection: string) {
  const app = here?.app ?? null;
  const again = useReadSourcesAgain('connections.setup');
  const [state, set] = useState<
    | { is: 'idle' | 'busy' | 'failed' }
    | { is: 'tested'; problem: Extract<Out, { status: 'tested' }>['problem'] }
  >({ is: 'idle' });
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const test = async () => {
    if (!app || state.is === 'busy') return;
    set({ is: 'busy' });
    let next: typeof state = { is: 'failed' };
    try {
      const out = await app.call('connections.setup', { action: 'test', connection });
      if (out.status === 'tested') next = { is: 'tested', problem: out.problem };
      else if (out.status === 'failed') next = { is: 'tested', problem: out.problem };
    } catch {
      // Fixed words below say it: an error's own text never shows.
    }
    if (!mounted.current) return;
    set(next);
    again();
  };
  return { state, test: () => void test() };
}

/* The guide --------------------------------------------------------------------------------------------------------- */

/**
 * What a guide had when its session ended, by the box's connection and the person. It holds no login, lives in memory
 * and goes as soon as the next guide takes it.
 */
const keepsakes = new WeakMap<object, Map<string, ConnectionKeepsake>>();

export function useConnectionGuide(
  here: SourcesHere,
  family: ConnectionFamily,
  start: ConnectionGuideStart,
  locale?: string | null,
) {
  const again = useReadSourcesAgain('connections.setup');
  const now = useRef({ app: here.app, again, tell: () => {} });
  const [, redraw] = useState(0);
  now.current = { app: here.app, again, tell: () => redraw((n) => n + 1) };
  // One guide a mount; the screen is keyed by what it is for. StrictMode mounts twice, so a closed one is made anew.
  const { connection } = here;
  const person = here.state.phase === 'open' ? here.state.you.person : null;
  const drawer = `${person}|${family}`;
  const make = () => {
    const mine = start.kind === 'add' && !start.address ? keepsakes.get(connection)?.get(drawer) : null;
    if (mine) keepsakes.get(connection)?.delete(drawer);
    return createConnectionGuide(family, start, {
      keepsake: mine ?? null,
      api: () => now.current.app,
      familyName: connectionFamilyName(family, locale),
      onState: () => now.current.tell(),
      onSaved: () => now.current.again(),
    });
  };
  const [guide, setGuide] = useState(make);
  const closed = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: made once for this mount
  useEffect(() => {
    let mine = guide;
    if (closed.current) {
      mine = make();
      closed.current = false;
      setGuide(mine);
    }
    void mine.open();
    const still = connection.session();
    return () => {
      closed.current = true;
      // The page went because the session did: the next one starts with what was filled in here.
      const cut = connection.session() !== still && start.kind === 'add' && mine.state().step !== 'done';
      if (cut) {
        const all = keepsakes.get(connection) ?? new Map<string, ConnectionKeepsake>();
        keepsakes.set(connection, all.set(drawer, mine.keepsake()));
      }
      mine.close();
    };
  }, []);
  // A draft is the box's for one app session. A new one, even of the same person, has to ask again.
  const open = here.state.phase === 'open' ? here.state : null;
  const session = open ? `${open.you.person}|${open.you.role}|${open.route}` : null;
  const bound = useMemo(() => (open ? (here.app?.reviewSession?.() ?? null) : null), [open, here.app]);
  const last = useRef({ session, bound });
  useEffect(() => {
    const before = last.current;
    if (before.session !== session || (before.bound && !before.bound())) guide.sessionEnded();
    last.current = { session, bound };
  }, [session, bound, guide]);
  return { ...guide.state(), guide, access: sourcesSetupAccess(here) };
}
export type ConnectionGuideHook = ReturnType<typeof useConnectionGuide>;

/**
 * A login's fields. The secret is here and nowhere else: `take` hands it to the one call and empties the field in the
 * same step, `hide` empties it when the page goes out of sight, and it goes with the form.
 */
export function useLoginFields() {
  const [fields, set] = useState<LoginFields>({ username: '', secret: '' });
  const [shown, show] = useState(false);
  const [cleared, setCleared] = useState(false);
  const now = useRef(fields);
  now.current = fields;
  return {
    ...fields,
    shown,
    show,
    /** The page was hidden while something was typed. */
    cleared,
    setUsername: (username: string) => set((f) => ({ ...f, username })),
    setSecret: (secret: string) => {
      setCleared(false);
      set((f) => ({ ...f, secret }));
    },
    take(): LoginFields {
      const typed = now.current;
      now.current = { ...typed, secret: '' };
      set(now.current);
      show(false);
      return typed;
    },
    hide: useCallback(() => {
      if (!now.current.secret) return;
      now.current = { ...now.current, secret: '' };
      set(now.current);
      show(false);
      setCleared(true);
    }, []),
  };
}
export type LoginFieldsHook = ReturnType<typeof useLoginFields>;
