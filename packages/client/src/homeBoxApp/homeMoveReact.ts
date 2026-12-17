/**
 * Migrate from Home Assistant in three steps, in React (Home API 2.23; `docs/design-handoff/home-migrate/`). Bring in
 * reads Home Assistant by itself as its page opens (with the configuration folder where a Whombat of the person's reads
 * it), reads again when the read got too old, and pauses control by itself once the home is in, so Home only reads
 * until Take over. Take over runs here, step by step: control, each group of rooms, the energy manager. Start over
 * hands everything back first where Home runs the home, then clears what was brought in.
 */
import { type QueryClient, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  FavouriteRow,
  FavouritesOutput,
  HomeApiVersion,
  HomeCallInput,
  HomeRole,
  ImportPreview,
  Migration,
  MigrationStatus,
} from '@whombat/home-api/v2';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import type { HomeViewOptions } from '../homeBox/when';
import { QUERY_ROOT } from '../query/keys';
import { type HomeAppApi, homeAppError } from './api';
import { useHomeBringInFolder } from './bringInFolderReact';
import type { HomeClearImport } from './clearImport';
import { homeMoveSameCounts, homeMoveSpoken, homeMoveStale } from './homeMove';
import { homeMoveReadsNote } from './homeMoveCard';
import type { HomeMoveReach } from './homeMoveTakeOver';
import { type HomeMoveRunMark, homeMoveTakePlan } from './homeMoveTakeOver';
import type { HomeMigrateWhombat } from './migrateReact';
import { homeAppQueryKey, useHomePeople } from './react';

const unreachable = () => new HomeBoxV2Error({ code: 'unreachable', since: new Date().toISOString() });

function retryReadOnce(failureCount: number, error: unknown): boolean {
  return !(error instanceof HomeBoxV2Error) && failureCount < 1;
}

/** What the move changes beside itself: the card on Rooms, the pause, the rules it switches, the guesses. */
const MOVE_READS: readonly string[] = [
  'overview',
  'pause',
  'rules',
  'rule',
  'import.review',
  'homeAssistant',
  'settings',
  'migration.status',
  'favourites',
];

function readAgain(qc: QueryClient, calls: readonly string[] = MOVE_READS): void {
  for (const call of calls) void qc.invalidateQueries({ queryKey: [QUERY_ROOT, 'homeBox', { call }] });
}

/* Bring in ------------------------------------------------------------------------------------------------------- */

/** The person's favourites just before and after their Bring in, kept while the app runs (one cache per Home box). */
const FAVOURITES = new WeakMap<QueryClient, { before: FavouriteRow[]; after: FavouriteRow[] }>();

/** The favourites around this person's last Bring in in this session; null when the app didn't see one. */
export function useHomeMoveFavourites(): { before: FavouriteRow[]; after: FavouriteRow[] } | null {
  return FAVOURITES.get(useQueryClient()) ?? null;
}

async function favouritesOf(api: HomeAppApi): Promise<FavouriteRow[] | null> {
  try {
    return ((await api.call('favourites', {})) as FavouritesOutput).items;
  } catch {
    return null;
  }
}

/**
 * Bring in's read and Bring in itself. The read starts by itself once the person's Whombats were asked whether they
 * read the configuration folder: both sources in one preview where one does, else the Home box's own connection. When
 * the preview has got too old by Bring in, Home reads again first and says so (`fresh`).
 */
export function useHomeMoveBringIn(
  app: HomeAppApi | null,
  options: {
    whombats: readonly HomeMigrateWhombat[];
    migration: Migration | null | undefined;
    locale?: string | null;
    enabled?: boolean;
  },
) {
  const qc = useQueryClient();
  const enabled = (options.enabled ?? true) && app !== null;
  const ha = options.migration?.homeAssistant ?? null;
  const combine = useMemo(() => (ha ? { url: ha.url, ha: ha.ha } : null), [ha]);
  const folder = useHomeBringInFolder(app, options.whombats, ha?.url ?? null, {
    enabled,
    locale: options.locale,
    combine,
  });
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [fresh, setFresh] = useState(false);
  const choice = folder.choices.find((c) => c.ready && c.combines) ?? null;
  const readFolder = folder.read.mutateAsync;
  const readLive = folder.live.mutateAsync;
  const read = useMutation<ImportPreview, unknown, void>({
    mutationFn: async () => {
      if (choice) {
        try {
          return await readFolder({ device: choice.device, connection: choice.connection, combines: true });
        } catch {
          // The folder couldn't go with it: Home's own connection alone still can.
        }
      }
      return readLive();
    },
    onSuccess: setPreview,
  });
  const { mutate, isPending, isError, isIdle } = read;
  // The first read goes by itself, once it is known whether a Whombat reads the folder.
  useEffect(() => {
    if (enabled && isIdle && !preview && !folder.testing) mutate();
  }, [enabled, isIdle, preview, folder.testing, mutate]);
  const migration = options.migration;
  const commit = useMutation<{ brought: boolean }, unknown, void>({
    mutationFn: async () => {
      if (!app || !preview) throw unreachable();
      if (homeMoveStale(preview)) {
        const again = await read.mutateAsync();
        setFresh(true);
        setPreview(again);
        return { brought: false };
      }
      const before = await favouritesOf(app);
      await app.call('import.commit', { preview: preview.preview });
      const after = await favouritesOf(app);
      if (before && after) FAVOURITES.set(qc, { before, after });
      // Until Take over, Home only reads: Bring in pauses control by itself.
      const now = (qc.getQueryData<Migration>(homeAppQueryKey('migration')) ?? migration)?.state;
      if (now !== 'shadow' && now !== 'taking_over' && now !== 'done') {
        const moved = await app.call('migration.set', { do: 'shadow' });
        qc.setQueryData(homeAppQueryKey('migration'), moved);
      }
      return { brought: true };
    },
    onSettled: () => {
      qc.removeQueries({ queryKey: [QUERY_ROOT, 'homeBox', { call: 'compare.mapping' }] });
      void qc.invalidateQueries({ queryKey: [QUERY_ROOT, 'homeBox'] });
    },
  });
  return {
    preview,
    /** Read again after the read got too old: the page says so above the preview. */
    fresh,
    reading: isPending || (enabled && !preview && !isError && (folder.testing || isIdle)),
    readFailed: isError && !preview,
    /** Read it again, after a failed read. */
    again: useCallback(() => {
      setFresh(false);
      mutate();
    }, [mutate]),
    commit,
  };
}

/* Take over ------------------------------------------------------------------------------------------------------ */

const SWITCHING_WAIT_MS = 1500;
const SWITCHING_WAITS = 40;

/** The call that takes over one step of the run, by its key. */
function takeOverInput(key: string): HomeCallInput<'migration.set'> {
  if (key === 'control') return { do: 'take_over', what: { stage: 'control' } };
  if (key === 'energy') return { do: 'take_over', what: { stage: 'energy' } };
  return { do: 'take_over', what: { stage: 'room', group: key.slice('group:'.length) } };
}

/**
 * Take over, run here: control, then each group of rooms, then the energy manager, one after the other. Control that
 * won't switch stops everything; a group Home Assistant didn't switch needs a look and the run goes on, and the energy
 * manager then waits until every room is Home's. What went over stays Home's. `marks` says how each step goes in this
 * run, on top of what the Home box says.
 */
export function useHomeMoveTakeOver(app: HomeAppApi | null) {
  const qc = useQueryClient();
  const [marks, setMarks] = useState<Record<string, HomeMoveRunMark>>({});
  const [running, setRunning] = useState(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const mark = useCallback((key: string, to: HomeMoveRunMark | null) => {
    if (!alive.current) return;
    setMarks((m) => {
      const next = { ...m };
      if (to) next[key] = to;
      else delete next[key];
      return next;
    });
  }, []);
  const current = useCallback(() => qc.getQueryData<Migration>(homeAppQueryKey('migration')) ?? null, [qc]);
  const keep = useCallback((m: Migration) => qc.setQueryData(homeAppQueryKey('migration'), m), [qc]);

  /** One step; resolves with whether it went (taken), needs a look, or failed. */
  const one = useCallback(
    async (
      key: string,
      input: HomeCallInput<'migration.set'>,
    ): Promise<'taken' | 'look' | 'failed' | 'waits'> => {
      if (!app) return 'failed';
      mark(key, 'switching');
      try {
        let m = await app.call('migration.set', input);
        keep(m);
        const stateOf = (x: Migration) => {
          if (key === 'control') return x.takeOver?.control.state;
          if (key === 'energy') return x.takeOver?.energy.state;
          return x.takeOver?.rooms.groups.find((g) => `group:${g.group}` === key)?.state;
        };
        for (let i = 0; i < SWITCHING_WAITS && stateOf(m) === 'switching'; i++) {
          await new Promise((r) => setTimeout(r, SWITCHING_WAIT_MS));
          m = await app.call('migration', {});
          keep(m);
        }
        const state = stateOf(m);
        mark(key, null);
        return state === 'taken' ? 'taken' : state === 'needs_look' ? 'look' : 'failed';
      } catch (error) {
        const e = homeAppError(error);
        if (e?.code === 'migration' && e.problem === 'rooms_first') {
          mark(key, null);
          return 'waits';
        }
        mark(key, 'failed');
        return 'failed';
      }
    },
    [app, keep, mark],
  );

  /** Take over, or Take over the rest: every step not taken yet, in order. */
  const run = useCallback(async () => {
    const m = current();
    if (!app || !m || running) return;
    const plan = homeMoveTakePlan(m);
    if (plan.length === 0) return;
    setRunning(true);
    setMarks(Object.fromEntries(plan.map((s) => [s.key, 'queued' as const])));
    try {
      for (const step of plan) {
        // Leaving the page stops the run after the step it was on.
        if (!alive.current) break;
        if (step.key === 'energy') {
          const groups = current()?.takeOver?.rooms.groups ?? [];
          if (!groups.every((g) => g.state === 'taken')) {
            mark('energy', null);
            continue;
          }
        }
        const out = await one(step.key, takeOverInput(step.key));
        if (step.key === 'control' && out !== 'taken') {
          // Without control nothing else can move: the rest waits as it was.
          setMarks((was) => Object.fromEntries(Object.entries(was).filter(([, v]) => v !== 'queued')));
          break;
        }
      }
    } finally {
      if (alive.current) setRunning(false);
      readAgain(qc);
    }
  }, [app, current, mark, one, qc, running]);

  /** Try again on one row: that step alone. */
  const retry = useCallback(
    async (key: string) => {
      if (running) return;
      setRunning(true);
      try {
        await one(key, takeOverInput(key));
      } finally {
        if (alive.current) setRunning(false);
        readAgain(qc);
      }
    },
    [one, qc, running],
  );

  /** Hand back one group of rooms, or the energy manager: Home Assistant's automations there go back on. */
  const handBack = useMutation<Migration, unknown, string>({
    mutationFn: async (key) => {
      if (!app) throw unreachable();
      mark(key, 'handing');
      return app.call('migration.set', {
        do: 'hand_back',
        what: key === 'energy' ? { stage: 'energy' } : { stage: 'room', group: key.slice('group:'.length) },
      });
    },
    onSuccess: (m, key) => {
      keep(m);
      mark(key, 'handed');
      readAgain(qc);
    },
    onError: (_e, key) => mark(key, null),
  });

  /** Hand back everything: the rooms, the energy manager, then control; Home only reads again. */
  const handBackAll = useMutation<Migration, unknown, void>({
    mutationFn: () => {
      if (!app) throw unreachable();
      return app.call('migration.set', { do: 'hand_back', what: { stage: 'everything' } });
    },
    onSuccess: (m) => {
      keep(m);
      setMarks({});
      readAgain(qc);
    },
  });

  return { marks, running, run, retry, handBack, handBackAll };
}

/* What still needs Home Assistant -------------------------------------------------------------------------------- */

const REACH_PAGES = 20;

/** What only Home Assistant reaches, counted from every page of `migration.status`: devices, and cloud services. */
export function useHomeMoveReach(app: HomeAppApi | null, enabled = true) {
  return useQuery<HomeMoveReach>({
    queryKey: homeAppQueryKey('migration.status', { reach: true }),
    queryFn: async () => {
      if (!app) throw unreachable();
      const reach: HomeMoveReach = { devices: 0, cloud: 0, connector: false };
      let after: string | undefined;
      for (let page = 0; page < REACH_PAGES; page++) {
        const out = (await app.call('migration.status', after ? { after } : {})) as MigrationStatus;
        for (const row of out.rows) {
          if (row.state === 'native') continue;
          if (row.reasons.includes('cloud')) reach.cloud++;
          else {
            reach.devices++;
            if (row.reasons.includes('connector_possible') || row.reasons.includes('native_possible'))
              reach.connector = true;
          }
        }
        if (!out.next) break;
        after = out.next;
      }
      return reach;
    },
    enabled: app !== null && enabled,
    retry: retryReadOnce,
  });
}

/** When the home was last brought in (`migration.status`'s first page). */
export function useHomeMoveBroughtIn(app: HomeAppApi | null, enabled = true) {
  return useQuery<string | null>({
    queryKey: homeAppQueryKey('migration.status', { broughtIn: true }),
    queryFn: async () => {
      if (!app) throw unreachable();
      const out = (await app.call('migration.status', { limit: 1 })) as MigrationStatus;
      return out.broughtIn?.at ?? null;
    },
    enabled: app !== null && enabled,
    retry: retryReadOnce,
  });
}

/* Start over ----------------------------------------------------------------------------------------------------- */

/**
 * Start over (the owner's): a preview as the dialog opens, then Start over with its confirmation. Where Home runs the
 * home, Start over hands everything back first, previews again, and goes on when the numbers didn't change; else the
 * owner checks the new numbers (`stale`). Once cleared every Home box read starts over and `done` runs.
 */
export function useHomeMoveStartOver(app: HomeAppApi | null, done: () => void) {
  const qc = useQueryClient();
  const [shown, setShown] = useState<{ result: HomeClearImport; stale: boolean } | null>(null);
  const look = useMutation<HomeClearImport, unknown, void>({
    mutationFn: () => {
      if (!app) throw unreachable();
      return app.call('migration.clearImport', {});
    },
    onSuccess: (result) => setShown({ result, stale: false }),
  });
  const clear = useMutation<HomeClearImport | null, unknown, void>({
    mutationFn: async () => {
      if (!app || !shown) throw unreachable();
      let before = shown.result;
      if (before.state === 'hand_back') {
        const m = await app.call('migration.set', { do: 'hand_back', what: { stage: 'everything' } });
        qc.setQueryData(homeAppQueryKey('migration'), m);
        const again = await app.call('migration.clearImport', {});
        if (again.state !== 'preview' || !homeMoveSameCounts(before, again)) {
          setShown({ result: again, stale: again.state === 'preview' });
          return null;
        }
        before = again;
      }
      if (before.state !== 'preview' || !before.confirm) return null;
      const result = await app.call('migration.clearImport', { confirm: before.confirm });
      if (result.state !== 'cleared') {
        setShown({ result, stale: result.state === 'preview' });
        return null;
      }
      return result;
    },
    onSuccess: async (result) => {
      if (!result) return;
      FAVOURITES.delete(qc);
      await qc.resetQueries({ queryKey: [QUERY_ROOT, 'homeBox'] });
      done();
    },
  });
  const preview = look.mutate;
  useEffect(() => {
    if (app) preview();
  }, [app, preview]);
  const state = shown?.result.state ?? null;
  return {
    result: shown?.result ?? null,
    stale: shown?.stale ?? false,
    looking: look.isPending,
    clearing: clear.isPending,
    error: clear.error ?? (shown ? null : look.error),
    /** Whether Start over may go: a preview, or one that hands back first. */
    canClear: state === 'preview' || state === 'hand_back',
    again: () => {
      clear.reset();
      preview();
    },
    clear: () => {
      if (!clear.isPending) clear.mutate();
    },
  };
}

/**
 * Rooms' closing line while Home only reads until Take over (Home API 2.23): the owner's own, or with the owner's name
 * for everyone else. Null otherwise, where Rooms says its own.
 */
export function useHomeMoveReadsNote(
  app: HomeAppApi | null,
  version: Pick<HomeApiVersion, 'major' | 'minor'> | null | undefined,
  role: HomeRole | null | undefined,
  state: Migration['state'] | null | undefined,
  o: HomeViewOptions = {},
): string | null {
  const spoken = homeMoveSpoken(version);
  const people = useHomePeople(app, spoken && state === 'shadow' && role !== 'owner');
  const owner = people.data?.people.find((p) => p.role === 'owner')?.name ?? null;
  return spoken ? homeMoveReadsNote(state, role, owner, o) : null;
}
