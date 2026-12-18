/**
 * Migrate from Home Assistant in three steps, in React (Home API 2.23; `docs/design-handoff/home-migrate/`). Bring in
 * reads Home Assistant by itself as its page opens (with the configuration folder where a Whombat of the person's reads
 * it), reads again when the read got too old, and pauses control by itself once the home is in, so Home only reads
 * until Take over. Take over runs here, step by step: control, each group of rooms, the energy manager. Start over
 * hands everything back first where Home runs the home, then clears what was brought in.
 */
import { type QueryClient, useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { sha256Hex } from '@whombat/core/audit';
import type {
  FavouriteRow,
  FavouritesOutput,
  HaCandidates,
  HomeApiVersion,
  HomeCallInput,
  HomeCallName,
  HomeCallOutput,
  HomeRole,
  ImportPreview,
  Migration,
  MigrationStatus,
  TakeOverState,
} from '@whombat/home-api/v2';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { HomeBoxV2Error, HomeHaFolderError, type WhombatHomeApi } from '../homeBox/v2/whombat';
import type { HomeViewOptions } from '../homeBox/when';
import { QUERY_ROOT } from '../query/keys';
import { type HomeAppApi, homeAppError } from './api';
import {
  type HomeMigrateVia,
  type HomeMigrateWhombatAnswer,
  homeMoveSameCounts,
  homeMoveSpoken,
  homeMoveStale,
} from './homeMove';
import { homeMoveReadsNote } from './homeMoveCard';
import {
  type HomeMoveFile,
  HomeMoveFileError,
  type HomeMoveFileSource,
  type HomeMoveFileState,
  homeMoveFileName,
  homeMoveFileProblemOf,
  homeMoveFileRead,
} from './homeMoveFile';
import {
  type HomeFolderBox,
  type HomeFolderChoice,
  type HomeFolderStage,
  homeBringInFolderChoices,
  homeFolderCombinedRetry,
} from './homeMoveFolder';
import type { HomeMoveReach } from './homeMoveTakeOver';
import { type HomeMoveRunMark, homeMoveTakePlan } from './homeMoveTakeOver';
import { homeAppQueryKey, useHomePeople } from './reactBase';

/** What `migration.clearImport` answers: a preview to confirm, or that it cleared. */
export type HomeClearImport = HomeCallOutput<'migration.clearImport'>;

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

/**
 * The move itself too, after a step whose answer may not say where it stands now: one refused (control was handed back
 * elsewhere), one that failed partway, or one that never answered.
 */
const MOVE_AND_READS: readonly string[] = [...MOVE_READS, 'migration'];

function readAgain(qc: QueryClient, calls: readonly string[] = MOVE_READS): void {
  for (const call of calls) void qc.invalidateQueries({ queryKey: [QUERY_ROOT, 'homeBox', { call }] });
}

/* The person's Whombats ------------------------------------------------------------------------------------------ */

/** How long a page of the move waits at most for the person's Whombats after it opens. */
export const HOME_MOVE_WHOMBATS_WAIT_MS = 20_000;

/**
 * Whether a page of the move still waits for the person's Whombats: while the app is still looking for them or opening
 * its sessions with them (`looking`), for at most `waitMs` after the page opened, so a Whombat that never connects
 * doesn't hold the page.
 */
export function useHomeMoveLooking(looking: boolean, waitMs = HOME_MOVE_WHOMBATS_WAIT_MS): boolean {
  const [opened] = useState(() => Date.now());
  const [over, setOver] = useState(false);
  useEffect(() => {
    if (!looking || over) return;
    const timer = setTimeout(() => setOver(true), Math.max(0, opened + waitMs - Date.now()));
    return () => clearTimeout(timer);
  }, [looking, over, opened, waitMs]);
  return looking && !over;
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
 * Bring in's read and Bring in itself. The read starts by itself once the person's Whombats are found (`looking` is
 * false: `useHomeMoveLooking`) and were asked whether they read the configuration folder: both sources in one preview
 * where one does, else the Home box's own connection. `file` adds the folder as a zip the person chooses on this
 * device instead (`homeMoveFile.ts`): the Home box reads it beside its own connection, and the zip stays only in this
 * page's memory, so a read too old is read again with it. When the preview has got too old by Bring in, Home reads
 * again first and says so (`fresh`).
 */
export function useHomeMoveBringIn(
  app: HomeAppApi | null,
  options: {
    whombats: readonly HomeMigrateWhombat[];
    /**
     * The app is still looking for the person's Whombats or opening its sessions with them: the first read waits, so
     * one that connects a moment after the page opens still has its folder read.
     */
    looking?: boolean;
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
  /** The person's own zip while it is in the preview; held in this page's memory only. */
  const held = useRef<HomeMoveFile | null>(null);
  const [heldName, setHeldName] = useState<string | null>(null);
  const [fileStage, setFileStage] = useState<{ name: string; stage: HomeFolderStage } | null>(null);
  /** The file under way: leaving the page stops sending it. */
  const fileRun = useRef<AbortController | null>(null);
  useEffect(() => () => fileRun.current?.abort(), []);
  /** One preview of the Home box's own connection and the zip; never the zip alone. */
  const previewFile = useCallback(
    async (file: HomeMoveFile, signal?: AbortSignal, say?: (stage: HomeFolderStage) => void) => {
      if (!app?.callWithBytes) throw unreachable();
      // Let the page say so before hashing a large file holds the thread.
      await new Promise((done) => setTimeout(done, 0));
      const sha256 = sha256Hex(file.bytes);
      say?.({ step: 'sending', sent: 0 });
      const result = (await app.callWithBytes(
        'import.preview',
        { from: { kind: 'zip', bytes: file.bytes.byteLength, sha256, combineLive: true } },
        file.bytes,
        (sent, total) =>
          say?.(
            sent >= total || total <= 0 ? { step: 'previewing' } : { step: 'sending', sent: sent / total },
          ),
        signal,
      )) as ImportPreview;
      // A changed or downgraded endpoint must never turn this into a silent read of the zip alone.
      if (!(result.sources?.live && result.sources.files)) throw new HomeMoveFileError('failed');
      return result;
    },
    [app],
  );
  const choice = folder.choices.find((c) => c.ready && c.combines) ?? null;
  const readFolder = folder.read.mutateAsync;
  const readLive = folder.live.mutateAsync;
  const read = useMutation<ImportPreview, unknown, void>({
    mutationFn: async () => {
      // The person's own zip, while it is in the preview: read again with it, never quietly without it.
      const own = held.current;
      if (own) return previewFile(own);
      if (choice) {
        try {
          return await readFolder({ device: choice.device, connection: choice.connection, combines: true });
        } catch {
          // The folder couldn't go with it: Home's own connection alone still can.
        }
      }
      return readLive();
    },
    onSuccess: (next) => {
      setPreview(next);
      // Read without the zip: the page names it no more.
      if (!held.current) setHeldName(null);
    },
  });
  const { mutate, isPending, isError, isIdle } = read;
  const looking = options.looking === true;
  // The first read goes by itself, once the person's Whombats are found and it is known whether one reads the folder.
  useEffect(() => {
    if (enabled && isIdle && !preview && !looking && !folder.testing) mutate();
  }, [enabled, isIdle, preview, looking, folder.testing, mutate]);
  const migration = options.migration;
  const commit = useMutation<{ brought: boolean }, unknown, void>({
    mutationFn: async () => {
      if (!app || !preview) throw unreachable();
      // Nothing comes in unseen: a read too old is read again and shown, and the person brings in what they see.
      const readFirst = async () => {
        const again = await read.mutateAsync();
        setFresh(true);
        setPreview(again);
        return { brought: false };
      };
      if (homeMoveStale(preview)) return readFirst();
      const before = await favouritesOf(app);
      try {
        await app.call('import.commit', { preview: preview.preview });
      } catch (error) {
        // The Home box found it too old all the same (this device's clock behind the box's), or forgot it (it restarted).
        if (previewGone(error)) return readFirst();
        throw error;
      }
      const after = await favouritesOf(app);
      if (before && after) FAVOURITES.set(qc, { before, after });
      // Until Take over, Home only reads: Bring in pauses control by itself.
      const now = (qc.getQueryData<Migration>(homeAppQueryKey('migration')) ?? migration)?.state;
      if (now !== 'shadow' && now !== 'taking_over' && now !== 'done') {
        try {
          const moved = await app.call('migration.set', { do: 'shadow' });
          qc.setQueryData(homeAppQueryKey('migration'), moved);
        } catch {
          // The home is in all the same: Brought in shows it, and its Continue pauses control first.
        }
      }
      return { brought: true };
    },
    onSettled: () => {
      qc.removeQueries({ queryKey: [QUERY_ROOT, 'homeBox', { call: 'compare.mapping' }] });
      void qc.invalidateQueries({ queryKey: [QUERY_ROOT, 'homeBox'] });
    },
  });
  const fileRead = useMutation<{ file: HomeMoveFile; preview: ImportPreview }, unknown, HomeMoveFileSource>({
    mutationFn: async (source) => {
      fileRun.current?.abort();
      const run = new AbortController();
      fileRun.current = run;
      const name = homeMoveFileName(source.name);
      // Only the file under way says where it is.
      const say = (stage: HomeFolderStage) => {
        if (!run.signal.aborted) setFileStage({ name, stage });
      };
      try {
        say({ step: 'reading' });
        const file = await homeMoveFileRead(source);
        if (run.signal.aborted) throw new HomeMoveFileError('failed');
        return { file, preview: await previewFile(file, run.signal, say) };
      } finally {
        if (fileRun.current === run) {
          fileRun.current = null;
          setFileStage(null);
        }
      }
    },
    onSuccess: ({ file, preview: next }) => {
      held.current = file;
      setHeldName(file.name);
      setFresh(false);
      setPreview(next);
    },
  });
  const resetFile = fileRead.reset;
  const fileName = fileRead.variables ? homeMoveFileName(fileRead.variables.name) : '';
  const fileState: HomeMoveFileState = fileRead.isPending
    ? { phase: 'busy', ...(fileStage ?? { name: fileName, stage: { step: 'reading' } }) }
    : fileRead.isError
      ? { phase: 'failed', problem: homeMoveFileProblemOf(fileRead.error), held: heldName }
      : heldName
        ? { phase: 'read', name: heldName }
        : { phase: 'idle' };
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
    /** The folder as a zip from this device: choose one (it is read and previewed, never brought in), or leave it out. */
    file: {
      state: fileState,
      busy: fileRead.isPending,
      /** Whether a zip of the person's is in the preview now. */
      held: heldName !== null,
      choose: fileRead.mutate,
      /** Reads again without the zip; the page keeps naming it until that read is in, and keeps it if the read fails. */
      leaveOut: useCallback(() => {
        const was = held.current;
        held.current = null;
        resetFile();
        setFresh(false);
        mutate(undefined, {
          onError: () => {
            held.current ??= was;
          },
        });
      }, [mutate, resetFile]),
    },
  };
}

/** Whether `import.commit` turned the preview away as too old, or no longer had it. */
function previewGone(error: unknown): boolean {
  const e = homeAppError(error);
  return e?.code === 'expired' || (e?.code === 'not_found' && e.what === 'preview');
}

/* Take over ------------------------------------------------------------------------------------------------------ */

const SWITCHING_WAIT_MS = 1500;
const SWITCHING_WAITS = 40;

/** How a step of the run came out: Home's, needs a look, failed, the energy manager waits, still switching, or stop. */
type StepOut = 'taken' | 'look' | 'failed' | 'waits' | 'slow' | 'stop';

/** The call that takes over one step of the run, by its key. */
function takeOverInput(key: string): HomeCallInput<'migration.set'> {
  if (key === 'control') return { do: 'take_over', what: { stage: 'control' } };
  if (key === 'energy') return { do: 'take_over', what: { stage: 'energy' } };
  return { do: 'take_over', what: { stage: 'room', group: key.slice('group:'.length) } };
}

/** Where one step of Take over stands on the Home box, by its key. */
function stepState(m: Migration, key: string): TakeOverState | undefined {
  if (key === 'control') return m.takeOver?.control.state;
  if (key === 'energy') return m.takeOver?.energy.state;
  return m.takeOver?.rooms.groups.find((g) => `group:${g.group}` === key)?.state;
}

/**
 * Take over, run here: control, then each group of rooms, then the energy manager, one after the other. Control that
 * won't switch stops everything; a group Home Assistant didn't switch needs a look and the run goes on, and the energy
 * manager then waits until every room is Home's. A group still switching when the page stops waiting stops the run
 * there, so nothing else starts while Home Assistant is busy with it. What went over stays Home's. `marks` says how
 * each step goes in this run, on top of what the Home box says. Leaving the page stops it after the step it is on.
 * `wait` sets how long and how often it reads while Home Assistant switches (tests make it short).
 */
export function useHomeMoveTakeOver(app: HomeAppApi | null, wait: { ms?: number; times?: number } = {}) {
  const qc = useQueryClient();
  const waitMs = wait.ms ?? SWITCHING_WAIT_MS;
  const waits = wait.times ?? SWITCHING_WAITS;
  const [marks, setMarks] = useState<Record<string, HomeMoveRunMark>>({});
  const [running, setRunning] = useState(false);
  // Set at once, unlike `running`, so two quick taps never start two runs.
  const busy = useRef(false);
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
  /** Every mark of the run anew; only while the page is there. */
  const setAll = useCallback(
    (next: (was: Record<string, HomeMoveRunMark>) => Record<string, HomeMoveRunMark>) => {
      if (alive.current) setMarks(next);
    },
    [],
  );
  const current = useCallback(() => qc.getQueryData<Migration>(homeAppQueryKey('migration')) ?? null, [qc]);
  const keep = useCallback((m: Migration) => qc.setQueryData(homeAppQueryKey('migration'), m), [qc]);

  /** One step: whether it went (taken), needs a look, failed, waits, is still switching, or the run must stop. */
  const one = useCallback(
    async (key: string, input: HomeCallInput<'migration.set'>): Promise<StepOut> => {
      if (!app) return 'failed';
      mark(key, 'switching');
      try {
        let m = await app.call('migration.set', input);
        keep(m);
        const stateOf = (x: Migration) => stepState(x, key);
        // Home Assistant switches in its own time: read until it is done, while the page is there.
        for (let i = 0; i < waits && stateOf(m) === 'switching'; i++) {
          await new Promise((r) => setTimeout(r, waitMs));
          if (!alive.current) return 'stop';
          m = await app.call('migration', {});
          keep(m);
        }
        const state = stateOf(m);
        if (state === 'taken') {
          mark(key, null);
          return 'taken';
        }
        if (state === 'needs_look') {
          mark(key, null);
          return 'look';
        }
        if (state === 'switching') {
          mark(key, 'slow');
          return 'slow';
        }
        // Held back (ready, or waiting): it needs a look, with Try again, and the run goes on.
        mark(key, 'failed');
        return 'failed';
      } catch (error) {
        const e = homeAppError(error);
        if (e?.code === 'migration' && e.problem === 'rooms_first') {
          mark(key, null);
          return 'waits';
        }
        if (e?.code === 'migration' && e.problem === 'control_first') {
          // Control isn't Home's (any more): nothing else can move until it is.
          mark(key, null);
          return 'stop';
        }
        mark(key, 'failed');
        return 'failed';
      }
    },
    [app, keep, mark, waitMs, waits],
  );

  /** Take over, or Take over the rest: every step not taken yet, in order. */
  const run = useCallback(async () => {
    const m = current();
    if (!app || !m || busy.current) return;
    const plan = homeMoveTakePlan(m);
    if (plan.length === 0) return;
    busy.current = true;
    setRunning(true);
    // A new run starts from the Home box's word: marks of an earlier run or a Hand back go.
    setAll(() => Object.fromEntries(plan.map((s) => [s.key, 'queued' as const])));
    const dropQueued = () =>
      setAll((was) => Object.fromEntries(Object.entries(was).filter(([, v]) => v !== 'queued')));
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
        // Without control nothing else can move, and nothing starts while Home Assistant still switches this one.
        if (out === 'stop' || out === 'slow' || (step.key === 'control' && out !== 'taken')) {
          dropQueued();
          break;
        }
      }
    } finally {
      busy.current = false;
      if (alive.current) setRunning(false);
      // A step refused or failed leaves no answer: the move is read again, so Take over the rest starts from its word.
      readAgain(qc, MOVE_AND_READS);
    }
  }, [app, current, mark, one, qc, setAll]);

  /** Try again on one row: that step alone. */
  const retry = useCallback(
    async (key: string) => {
      if (busy.current) return;
      busy.current = true;
      setRunning(true);
      try {
        await one(key, takeOverInput(key));
      } finally {
        busy.current = false;
        if (alive.current) setRunning(false);
        readAgain(qc, MOVE_AND_READS);
      }
    },
    [one, qc],
  );

  /**
   * Hand back one group of rooms, or the energy manager: Home Assistant's automations there go back on. When Home
   * Assistant doesn't take it, the Home box leaves the step needing a look and keeps trying: the row says so (`not_back`)
   * and the page stays on Home runs it, read again from the Home box either way.
   */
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
      // The Home box's word says it went back; Take over the rest takes it over again from there.
      keep(m);
      mark(key, stepState(m, key) === 'needs_look' ? 'not_back' : null);
    },
    onError: (_e, key) => mark(key, 'not_back'),
    // The move too: a hand back that failed has no answer, and the Home box now says the step needs a look.
    onSettled: () => readAgain(qc, MOVE_AND_READS),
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
    },
    // A Hand back everything that failed partway has no answer: the move says what went back.
    onSettled: () => readAgain(qc, MOVE_AND_READS),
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
 * owner checks the new numbers (`stale`). Once cleared every Home box read starts over and `done` runs. `sure` is the
 * “I understand” check, which every new preview clears.
 */
export function useHomeMoveStartOver(app: HomeAppApi | null, done: () => void) {
  const qc = useQueryClient();
  const [shown, setShown] = useState<{ result: HomeClearImport; stale: boolean } | null>(null);
  const [sure, setSure] = useState(false);
  // Every new preview (the numbers may have changed) needs a new yes.
  useEffect(() => {
    if (shown) setSure(false);
  }, [shown]);
  const look = useMutation<HomeClearImport, unknown, void>({
    mutationFn: () => {
      if (!app) throw unreachable();
      return app.call('migration.clearImport', {});
    },
    onSuccess: (result) => setShown({ result, stale: false }),
  });
  // Whether this Start over began handing everything back, which may have gone partway when it fails.
  const handed = useRef(false);
  const clear = useMutation<HomeClearImport | null, unknown, void>({
    mutationFn: async () => {
      if (!app || !shown) throw unreachable();
      let before = shown.result;
      handed.current = before.state === 'hand_back';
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
    // After handing back, the move and what it switched changed, also when Start over then stopped or failed.
    onSettled: (result) => {
      if (handed.current && !result) readAgain(qc, MOVE_AND_READS);
    },
  });
  const preview = look.mutate;
  useEffect(() => {
    if (app) preview();
  }, [app, preview]);
  const state = shown?.result.state ?? null;
  const canClear = state === 'preview' || state === 'hand_back';
  return {
    result: shown?.result ?? null,
    stale: shown?.stale ?? false,
    looking: look.isPending,
    clearing: clear.isPending,
    error: clear.error ?? (shown ? null : look.error),
    sure,
    setSure,
    /** Whether Start over may go: a preview, or one that hands back first. */
    canClear,
    /** Whether Try again stands in its place: the first look failed, or the Home box was busy or in use. */
    canRetry: !canClear && (shown ? state !== 'empty' : !!look.error),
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

/* Where the move stands, Connect, and Brought in's guesses ------------------------------------------------------- */

function useMoveRead<N extends HomeCallName>(
  api: HomeAppApi | null,
  call: N,
  input: HomeCallInput<N>,
  enabled: boolean,
) {
  return useQuery({
    queryKey: homeAppQueryKey(call, input as Record<string, unknown>),
    queryFn: () => {
      if (!api) throw unreachable();
      return api.call(call, input);
    },
    enabled: api !== null && enabled,
    retry: retryReadOnce,
  });
}

/** Where the move stands (owners and admins). */
export function useHomeMigration(api: HomeAppApi | null, enabled = true) {
  return useMoveRead(api, 'migration', {}, enabled);
}

/** Bring in's guesses and merges, guesses first, the first hundred (a home has a handful). */
export function useHomeImportReview(api: HomeAppApi | null, enabled = true) {
  return useMoveRead(api, 'import.review', { limit: 100 }, enabled);
}

/** One step of the move; the Home box's answer is the move as it stands now. */
export function useHomeMigrationSet(api: HomeAppApi | null) {
  const qc = useQueryClient();
  return useMutation<Migration, unknown, HomeCallInput<'migration.set'>>({
    mutationFn: (input) => {
      if (!api) throw unreachable();
      return api.call('migration.set', input);
    },
    onSuccess: (migration) => {
      qc.setQueryData(homeAppQueryKey('migration'), migration);
      readAgain(qc);
    },
  });
}

/** Answering a guess: Right, or for two rooms made one, Keep as one or Keep apart. */
export function useHomeReviewCheck(api: HomeAppApi | null) {
  const qc = useQueryClient();
  return useMutation<HomeCallOutput<'import.review.check'>, unknown, HomeCallInput<'import.review.check'>>({
    mutationFn: (input) => {
      if (!api) throw unreachable();
      return api.call('import.review.check', input);
    },
    onSuccess: () => readAgain(qc, ['import.review', 'migration', 'overview']),
  });
}

/** Putting a device in a room (Change on a guess, which it checks at the same time). */
export function useHomeDevicePlace(api: HomeAppApi | null) {
  const qc = useQueryClient();
  return useMutation<HomeCallOutput<'devices.place'>, unknown, HomeCallInput<'devices.place'>>({
    mutationFn: (input) => {
      if (!api) throw unreachable();
      return api.call('devices.place', input);
    },
    onSuccess: () => readAgain(qc, ['import.review', 'migration', 'overview', 'devices', 'device', 'room']),
  });
}

/** Why connecting the Home box to Home Assistant didn't work. */
export class HomeAssistantConnectError extends Error {
  readonly problem: 'unreachable' | 'refused' | 'not_admin' | 'failed';
  override readonly cause: unknown;
  constructor(problem: 'unreachable' | 'refused' | 'not_admin' | 'failed', cause?: unknown) {
    super(`Home Assistant connect: ${problem}`);
    this.name = 'HomeAssistantConnectError';
    this.problem = problem;
    this.cause = cause;
  }
}

/**
 * Connect the Home box directly to Home Assistant with its address and an administrator's long-lived access token,
 * then record it in `migration.set` and go on to Bring in.
 */
export function useHomeAssistantConnect(api: HomeAppApi | null, home: string) {
  const qc = useQueryClient();
  return useMutation<Migration, unknown, { url: string; token: string }>({
    mutationFn: async ({ url, token }) => {
      if (!api) throw unreachable();
      let set: HomeCallOutput<'homeAssistant.set'>;
      try {
        set = await api.call('homeAssistant.set', { connection: { url, token } });
      } catch (error) {
        throw new HomeAssistantConnectError('failed', error);
      }
      const state = set.connection?.state;
      if (state !== 'ok') {
        throw new HomeAssistantConnectError(
          state === 'unreachable' || state === 'refused' || state === 'not_admin' ? state : 'failed',
        );
      }
      qc.setQueryData(homeAppQueryKey('homeAssistant'), set);
      const moved = await api.call('migration.set', {
        do: 'home_assistant',
        through: home.trim() || 'Home',
        ha: null,
      });
      if (moved.state !== 'not_started' && moved.state !== 'setting_up') return moved;
      return api.call('migration.set', { do: 'step', step: 'bring_in' });
    },
    onSuccess: (migration) => {
      qc.setQueryData(homeAppQueryKey('migration'), migration);
      readAgain(qc, ['overview', 'homeAssistant', 'settings']);
    },
  });
}

/** A Whombat of the person's that answers the move's own calls (`haHandOverWhombats`). */
export interface HomeMigrateWhombat {
  device: string;
  name: string;
  api: WhombatHomeApi;
  /** Home Assistant's folder as a zip, for a Whombat that reads it over its own SSH key (session minor 138). */
  folder?: (connection: string, signal?: AbortSignal) => Promise<Uint8Array>;
}

const candidatesKey = (device: string) =>
  [QUERY_ROOT, 'homeBox', { call: 'ha.candidates' }, { device }] as const;

/**
 * The Home Assistants each of the person's Whombats reaches, each tested live as it is asked. `again` asks every one
 * again (Test again); a Whombat that couldn't answer counts as reaching none.
 */
export function useHomeHaCandidates(whombats: readonly HomeMigrateWhombat[], enabled = true) {
  const qc = useQueryClient();
  const results = useQueries({
    queries: whombats.map((w) => ({
      queryKey: candidatesKey(w.device),
      queryFn: (): Promise<HaCandidates> => w.api.call('ha.candidates', {}) as Promise<HaCandidates>,
      enabled,
      retry: retryReadOnce,
      staleTime: 60_000,
    })),
  });
  const answers: HomeMigrateWhombatAnswer[] = whombats.map((w, i) => {
    const r = results[i];
    return {
      device: w.device,
      name: w.name,
      answer: (r?.data as HaCandidates | undefined) ?? null,
      testing: !!r && (r.isPending || r.isFetching) && enabled,
    };
  });
  const again = useCallback(() => {
    for (const w of whombats) void qc.invalidateQueries({ queryKey: candidatesKey(w.device) });
  }, [qc, whombats]);
  return { answers, again, testing: answers.some((a) => a.testing) };
}

/** Why handing a Home Assistant over didn't work: the Whombat made no token, or the Home box couldn't use it. */
export class HomeHandOverError extends Error {
  readonly step: 'hand_over' | 'set';
  override readonly cause: unknown;
  constructor(step: 'hand_over' | 'set', cause: unknown) {
    super(`Hand over: ${step}`);
    this.name = 'HomeHandOverError';
    this.step = step;
    this.cause = cause;
  }
}

/**
 * Continue on the first step with a Home Assistant one of the person's Whombats reaches: that Whombat mints a token
 * for this Home box named after `home`, the app gives it to the Home box and forgets it, and the Home box notes which
 * one it moves from and goes on to Bring in.
 */
export function useHomeHandOver(
  api: HomeAppApi | null,
  box: string,
  home: string,
  whombats: readonly HomeMigrateWhombat[],
) {
  const qc = useQueryClient();
  return useMutation<Migration, unknown, { via: HomeMigrateVia; ha: string | null }>({
    mutationFn: async ({ via, ha }) => {
      if (!api) throw unreachable();
      const whombat = whombats.find((w) => w.device === via.device);
      if (!whombat) throw new HomeHandOverError('hand_over', null);
      let handed: HomeCallOutput<'ha.handOver'>;
      try {
        handed = await whombat.api.call('ha.handOver', {
          connection: via.connection,
          box,
          ...(home.trim() ? { home: home.trim().slice(0, 80) } : {}),
        } as HomeCallInput<'ha.handOver'>);
      } catch (error) {
        throw new HomeHandOverError('hand_over', error);
      }
      let set: HomeCallOutput<'homeAssistant.set'>;
      try {
        set = await api.call('homeAssistant.set', { connection: handed.connection });
      } catch (error) {
        throw new HomeHandOverError('set', error);
      }
      if (set.connection?.state !== 'ok') throw new HomeHandOverError('set', null);
      qc.setQueryData(homeAppQueryKey('homeAssistant'), set);
      const moved = await api.call('migration.set', {
        do: 'home_assistant',
        through: whombat.name,
        ha: handed.ha ?? ha,
      });
      // Before Bring in it goes on to Bring in; picked again later, the move stays where it is.
      if (moved.state !== 'not_started' && moved.state !== 'setting_up') return moved;
      return api.call('migration.set', { do: 'step', step: 'bring_in' });
    },
    onSuccess: (migration) => {
      qc.setQueryData(homeAppQueryKey('migration'), migration);
      readAgain(qc, ['overview', 'homeAssistant', 'settings']);
    },
  });
}

/* Home Assistant's folder, through the person's own Whombat (HOM-275) ------------------------------------------- */

/**
 * The folder choices of the person's Whombats for this Home box (`boxHa`: the address of the Home Assistant the Home
 * box reads itself, which comes first), and Read for one of them, with where it is while it goes (`stage`).
 */
export function useHomeBringInFolder(
  app: HomeAppApi | null,
  whombats: readonly HomeMigrateWhombat[],
  boxHa: string | null,
  options: {
    enabled?: boolean;
    locale?: string | null;
    /**
     * The Home box's own connection, where it works, so one preview reads both sources. Without it every read is the
     * folder alone.
     */
    combine?: HomeFolderBox | null;
  } = {},
) {
  const enabled = options.enabled ?? true;
  const readers = useMemo(() => whombats.filter((w) => w.folder), [whombats]);
  const asked = useHomeHaCandidates(readers, enabled && readers.length > 0);
  const choices = useMemo(
    () =>
      homeBringInFolderChoices(
        asked.answers.map((a) => ({ ...a, reads: true })),
        boxHa,
        options.locale,
        options.combine,
      ),
    [asked.answers, boxHa, options.locale, options.combine],
  );
  const [stage, setStage] = useState<HomeFolderStage | null>(null);
  /** Whether the last read asked for both sources, so a failure of it offers the one source that can still go. */
  const [readBoth, setReadBoth] = useState(false);
  /** The read under way: stopping it (Cancel, another choice, leaving the page) stops the Whombat's read and the send. */
  const running = useRef<AbortController | null>(null);
  useEffect(() => () => running.current?.abort(), []);
  /**
   * Read a choice's folder: with the Home box's connection too where the choice `combines` (the same Home
   * Assistant), else the folder alone. `combines: false` reads the folder alone all the same (after `retry` said so).
   */
  const read = useMutation<
    ImportPreview,
    unknown,
    Pick<HomeFolderChoice, 'device' | 'connection'> & { combines?: boolean }
  >({
    mutationFn: async ({ device, connection, combines }) => {
      running.current?.abort();
      const run = new AbortController();
      running.current = run;
      const both = combines === true;
      setReadBoth(both);
      const { signal } = run;
      // Only the read under way says where it is.
      const say = (next: HomeFolderStage) => {
        if (!signal.aborted) setStage(next);
      };
      try {
        if (both && !choices.find((c) => c.device === device && c.connection === connection)?.combines)
          throw new HomeHaFolderError('no_server');
        const whombat = readers.find((w) => w.device === device);
        if (!whombat?.folder) throw new HomeHaFolderError('no_server');
        if (!app?.callWithBytes)
          throw new HomeBoxV2Error({ code: 'unreachable', since: new Date().toISOString() });
        say({ step: 'reading' });
        const zip = await whombat.folder(connection, signal);
        if (signal.aborted) throw new HomeHaFolderError('failed');
        say({ step: 'sending', sent: 0 });
        const result = (await app.callWithBytes(
          'import.preview',
          {
            from: {
              kind: 'zip',
              bytes: zip.byteLength,
              sha256: sha256Hex(zip),
              ...(both ? { combineLive: true } : {}),
            },
          },
          zip,
          (sent, total) =>
            say(
              sent >= total || total <= 0 ? { step: 'previewing' } : { step: 'sending', sent: sent / total },
            ),
          signal,
        )) as ImportPreview;
        // A downgraded or changed endpoint must never turn a combined preview into a silent folder-only one.
        if (both && !(result.sources?.live && result.sources.files)) throw new HomeHaFolderError('failed');
        return result;
      } finally {
        if (running.current === run) {
          running.current = null;
          setStage(null);
        }
      }
    },
  });
  /** The Home box's own connection alone (`import.preview` from it): the retry when the folder isn't its Home Assistant. */
  const live = useMutation<ImportPreview, unknown, void>({
    mutationFn: async () => {
      if (!app) throw new HomeBoxV2Error({ code: 'unreachable', since: new Date().toISOString() });
      return (await app.call('import.preview', { from: { kind: 'home_assistant' } })) as ImportPreview;
    },
  });
  const { reset } = read;
  const resetLive = live.reset;
  /** Stops the read under way, if any, and forgets its answer. */
  const stop = useCallback(() => {
    running.current?.abort();
    running.current = null;
    setStage(null);
    reset();
    resetLive();
  }, [reset, resetLive]);
  /** After a read of both sources failed: which one source can still be read, else null. */
  const retry = readBoth && read.error ? homeFolderCombinedRetry(read.error) : null;
  return { choices, testing: asked.testing, again: asked.again, read, stage, stop, live, retry };
}
