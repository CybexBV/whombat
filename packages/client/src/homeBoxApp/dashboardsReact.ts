/**
 * Home's dashboards in React (Home API 2.14; docs/decisions/home.md HOM-252): the list and the person's start, one
 * dashboard with everything it names (from 2.15 one page of it at a time, each page kept in the cache, HOM-267), saving
 * with the revision it was edited from, deleting, choosing a start, and what a tap on a dashboard does. A tap is sent
 * once with its own request id and never again by itself, also when its answer was lost; the answer's reading goes
 * straight into every dashboard read, and the Home box's live values keep them current after. Works in React DOM and
 * React Native. From 2.40 a scene's button whose player steps ask the person asks first, as every scene button does
 * (`mediaScenesReact.ts`). From 2.46 one value Home's engine held may open Home's review (`heldReviewReact.ts`).
 */
import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import type { DeviceRow, Reading } from '@whombat/home-api';
import {
  type ControlValue,
  type Dashboard,
  type DashboardsList,
  type DashboardsSaveInput,
  type DashboardView,
  deviceOfValue,
  type HomeError,
  isMoveDashboardValue,
  type LightsOffOutput,
  type LightsWhere,
} from '@whombat/home-api/v2';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { HomeBoxApi } from '../homeBox/api';
import { newControlRequest } from '../homeBox/control';
import { homeSceneApplyInput, homeSceneMediaMissed, type SceneMediaStep } from '../homeBox/mediaScene';
import {
  type HomeTileNotice,
  type HomeTileWatch,
  type HomeWrite,
  homeBoxQueryKey,
  homeTileAnswer,
  homeWriteBegins,
  homeWriteIsLatest,
  useHomeTileNotice,
} from '../homeBox/react';
import type { HomeRoomCardView } from '../homeBox/roomCards';
import type { HomeSceneOutcome } from '../homeBox/rules';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import { homeDay } from '../homeBox/views';
import type { HomeViewOptions } from '../homeBox/when';
import { QUERY_ROOT } from '../query/keys';
import { type HomeAppApi, homeAppError } from './api';
import { dashPickValues } from './dashboardEdit';
import { dashboardEverydayLayout, dashboardWidgetLayout } from './dashboardLayout';
import {
  DASH_SCENE_NOTE_NAMES,
  type DashSceneMissed,
  type DashSectionView,
  type DashSpark,
  type DashTarget,
  dashSpark,
} from './dashboards';
import { patchDashboardReadings } from './dashboardsCache';
import { dashboardClockText } from './dashboardWidgets';
import { useDashDimmers } from './dashDimmers';
import {
  type HomeSceneAnswer,
  type HomeScenePressOptions,
  homeMediaPlayerNamesNow,
  homeScenePressRead,
  useHomeSceneAsk,
} from './mediaScenesReact';
import { homeAppQueryKey } from './reactBase';

const unreachable = () => new HomeBoxV2Error({ code: 'unreachable', since: new Date().toISOString() });

/** Refusals of the Home box are answers: reads try once more only when the session itself failed. */
function retryReadOnce(failureCount: number, error: unknown): boolean {
  return !(error instanceof HomeBoxV2Error) && failureCount < 1;
}

function readAgain(qc: ReturnType<typeof useQueryClient>, call: string): void {
  void qc.invalidateQueries({ queryKey: [QUERY_ROOT, 'homeBox', { call }] });
}

/** The dashboards this person may see, and their own start. */
export function useHomeDashboards(api: HomeAppApi | null, enabled = true) {
  return useQuery<DashboardsList>({
    queryKey: homeAppQueryKey('dashboards'),
    queryFn: async () => {
      if (!api) throw unreachable();
      return (await api.call('dashboards', {})) as DashboardsList;
    },
    enabled: api !== null && enabled,
    retry: retryReadOnce,
  });
}

/**
 * Which page to read, from Home API 2.15 (`homeDashboardPagesSpoken`): `page` is its key, null for the first page.
 * Without it (below 2.15) the Home box answers every page at once.
 */
export interface DashPageAsk {
  page: string | null;
}

const DASHBOARD_READS = [QUERY_ROOT, 'homeBox', { call: 'dashboard' }] as const;

function dashboardKey(id: string | null | undefined, ask: DashPageAsk | null) {
  return homeAppQueryKey('dashboard', ask ? { id: id ?? '', page: ask.page ?? '' } : { id: id ?? '' });
}

async function readDashboard(api: HomeAppApi, id: string, ask: DashPageAsk | null): Promise<DashboardView> {
  return (await api.call('dashboard', { id, ...(ask?.page ? { page: ask.page } : {}) })) as DashboardView;
}

/**
 * One dashboard with what it names resolved: every page below 2.15, the page `ask` names from it. Each page is its own
 * entry in the cache, so a page read before opens at once and is read again behind it. While a page is read for the
 * first time, the answer of the page before, or of another page of the dashboard, stands in (its `page` names it,
 * `dashResolves` tells): the dashboard's frame stays and only the page's sections wait.
 */
export function useHomeDashboard(
  api: HomeAppApi | null,
  id: string | null | undefined,
  enabled = true,
  ask: DashPageAsk | null = null,
) {
  const qc = useQueryClient();
  return useQuery<DashboardView>({
    queryKey: dashboardKey(id, ask),
    queryFn: async () => {
      if (!api || !id) throw unreachable();
      return readDashboard(api, id, ask);
    },
    enabled: api !== null && !!id && enabled,
    retry: retryReadOnce,
    // Contact freshness can expire and a local forecast can change without a live value event.
    refetchInterval: (query) => {
      const current = query.state.data;
      const page = current?.dashboard.pages.find((p) => p.key === current.page);
      if (
        page?.sections.some(
          (s) =>
            s.kind === 'open_now' ||
            s.kind === 'alerts' ||
            s.kind === 'power_filter' ||
            s.kind === 'distribution' ||
            s.kind === 'tile',
        )
      )
        return 30_000;
      if (page?.sections.some((s) => s.kind === 'weather')) return 300_000;
      return false;
    },
    placeholderData: (before) => {
      if (!ask) return undefined;
      if (before?.dashboard.id === id) return before;
      return qc
        .getQueriesData<DashboardView>({ queryKey: DASHBOARD_READS })
        .map(([, read]) => read)
        .find((read) => read?.dashboard.id === id);
    },
  });
}

/**
 * Reads a page of a dashboard ahead (from 2.15), so it opens at once: the bar's pages when the dashboard shows, and a
 * page a finger or the pointer is on its way to. A page read in the last half minute isn't read again; below 2.15 every
 * page came with the first answer and this does nothing.
 */
export function useHomeDashboardPrefetch(api: HomeAppApi | null, id: string, paged: boolean) {
  const qc = useQueryClient();
  return useCallback(
    (page: string | null) => {
      if (!api || !paged) return;
      void qc.prefetchQuery({
        queryKey: dashboardKey(id, { page }),
        queryFn: () => readDashboard(api, id, { page }),
        staleTime: 30_000,
        retry: retryReadOnce,
      });
    },
    [api, id, paged, qc],
  );
}

/**
 * The dashboard an editor opens, and the key the editor stays mounted on. A live change of the dashboard reads it again,
 * but the editor keeps the person's unsaved edits and the revision they opened it at, so their save answers `conflict`
 * rather than losing their work without a word. Only that conflict opens the newer version (HOM-256): `reopen` with the
 * revision the refusal names gives a new key once the read has it, and the editor starts again from it.
 */
export function useHomeDashboardEditing(api: HomeAppApi | null, id: string, ask: DashPageAsk | null = null) {
  const read = useHomeDashboard(api, id, true, ask);
  const [opened, setOpened] = useState({ times: 0, atLeast: 0 });
  const data = read.data;
  const view = data && data.dashboard.revision >= opened.atLeast ? data : undefined;
  const reopen = useCallback(
    (revision: number) => setOpened((o) => ({ times: o.times + 1, atLeast: revision })),
    [],
  );
  return { read, view, key: `${id}:${opened.times}`, reopen };
}

/**
 * A section's title field in the editor: what the person types, kept until they leave the field and it is saved into
 * the draft. Sections have no id, so the editor keys them by their place; when a move or a removal puts another section
 * at that place, the field shows that section's title, never the one typed for the section that was there.
 */
export function useDashTitleField(title: string): [string, (text: string) => void] {
  const [text, setText] = useState(title);
  const [shown, setShown] = useState(title);
  if (shown !== title) {
    setShown(title);
    setText(title);
  }
  return [text, setText];
}

/** The newer revision a save's `conflict` names; null for any other answer. */
export function homeDashboardConflict(error: unknown): number | null {
  const e = homeAppError(error);
  return e?.code === 'conflict' ? e.revision : null;
}

/** Resolve the layout only on request, from the same device list as the editor. */
export function useDashboardLayout(here: { app: HomeAppApi; api: HomeBoxApi }, locale?: string | null) {
  const save = useHomeDashboardSave(here.app);
  return useMutation({
    mutationFn: async (style: undefined | 'everyday') => {
      const rows: DeviceRow[] = [];
      let after: string | undefined;
      do {
        const out = await here.api.call('devices', { limit: 200, ...(after ? { after } : {}) });
        rows.push(...out.rows);
        after = out.next ?? undefined;
      } while (after && rows.length < 1600);
      return save.mutateAsync({
        dashboard: (style === 'everyday' ? dashboardEverydayLayout : dashboardWidgetLayout)(
          dashPickValues(rows),
          locale,
        ),
      });
    },
  });
}

/** Save a whole dashboard; `conflict` and `too_big` come back as the Home box's refusal for the editor to word. */
export function useHomeDashboardSave(api: HomeAppApi | null) {
  const qc = useQueryClient();
  return useMutation<Dashboard, unknown, DashboardsSaveInput>({
    mutationFn: async (input) => {
      if (!api) throw unreachable();
      return (await api.call('dashboards.save', input)) as Dashboard;
    },
    onSettled: () => {
      readAgain(qc, 'dashboards');
      readAgain(qc, 'dashboard');
    },
  });
}

/**
 * Rename a dashboard or change who sees it, from the list: the whole dashboard read and saved again with its revision,
 * so a change someone else made meanwhile isn't lost (the save is a `conflict` then).
 */
export function useHomeDashboardChange(api: HomeAppApi | null) {
  const qc = useQueryClient();
  return useMutation<Dashboard, unknown, { id: string; name?: string; shared?: boolean }>({
    mutationFn: async ({ id, name, shared }) => {
      if (!api) throw unreachable();
      const view = (await api.call('dashboard', { id })) as DashboardView;
      const d = view.dashboard;
      return (await api.call('dashboards.save', {
        dashboard: { id: d.id, name: name ?? d.name, shared: shared ?? d.shared, pages: d.pages },
        revision: d.revision,
      })) as Dashboard;
    },
    onSettled: (_result, _error, vars) => {
      if (vars.shared !== undefined)
        qc.removeQueries({ queryKey: homeAppQueryKey('dashboard.planner', { dashboard: vars.id }) });
      readAgain(qc, 'dashboards');
      readAgain(qc, 'dashboard');
    },
  });
}

export function useHomeDashboardDelete(api: HomeAppApi | null) {
  const qc = useQueryClient();
  return useMutation<unknown, unknown, string>({
    mutationFn: async (id) => {
      if (!api) throw unreachable();
      return api.call('dashboards.delete', { id });
    },
    onSettled: (_result, _error, id) => {
      qc.removeQueries({ queryKey: homeAppQueryKey('dashboard.planner', { dashboard: id }) });
      readAgain(qc, 'dashboards');
    },
  });
}

/** Choose the person's own start dashboard (null: Home opens on Rooms). */
export function useHomeDashboardStart(api: HomeAppApi | null) {
  const qc = useQueryClient();
  return useMutation<{ start: string | null }, unknown, string | null>({
    mutationFn: async (id) => {
      if (!api) throw unreachable();
      return (await api.call('dashboards.start.set', { id })) as { start: string | null };
    },
    onSuccess: (out) => {
      qc.setQueryData<DashboardsList>(homeAppQueryKey('dashboards'), (old) =>
        old ? { ...old, start: out.start } : old,
      );
    },
    onSettled: () => readAgain(qc, 'dashboards'),
  });
}

/* What a tap does ------------------------------------------------------------------------------------------------ */

/** How a tap on the dashboard is going, by the key of what was tapped. */
export type DashPress =
  | HomeTileNotice
  | { key: string; state: 'sending' }
  /**
   * Done; All lights off and “All off” say what came of it, also which lights didn't switch off, and a scene that
   * didn't all go what it didn't set or didn't hear back from.
   */
  | {
      key: string;
      state: 'done';
      lightsOff?: LightsOffOutput;
      scene?: DashSceneMissed;
      /** From 2.40: the scene's player steps as the press had them, to say each step's outcome. */
      steps?: readonly SceneMediaStep[];
    }
  | { key: string; state: 'paused' }
  | { key: string; state: 'failed'; error: HomeError | null }
  /** Nothing was sent: a light brought in from Home Assistant's dashboards (`move-…`) is only shown here. */
  | { key: string; state: 'read_only'; name: string };

/** What one tap does. */
export type DashAct =
  | { kind: 'control'; target: DashTarget; value: ControlValue }
  /** Several values at once (All lights): each its own request. */
  | { kind: 'controls'; targets: readonly { target: DashTarget; value: ControlValue }[] }
  /** A scene's button, with the name it shows. */
  | { kind: 'scene'; scene: string; name: string }
  | { kind: 'lightsOff'; where: LightsWhere };

/** How long “done” stays on a scene's button. */
const DONE_MS = 2000;

/**
 * How one control of a tap went: done, held by Home's engine and shown in Home's review (`review`, only ever for one
 * value), or not sent because the light is only shown (its name).
 */
type ControlWent = 'done' | 'silent' | { readOnly: string };

/**
 * Taps on a dashboard: a control, several at once, a scene or All lights off. The answer's readings go into every
 * dashboard read in the cache. Each is sent once and never again by itself: a lost answer reads the dashboards again and
 * says it didn't go, and the person decides. Only the newest tap says how it went. `names` names the values the page
 * shows (`dashValueNames`), for the note of a scene that didn't all go; a value it doesn't name is named by its device's
 * page. A light brought in from Home Assistant's dashboards (`move-…`) is never sent: it is only shown (`read_only`).
 * From 2.40 (`options.minor`) a scene whose player steps ask the person opens `ask` first; `answer` sends it with their
 * yes, without those steps, or not at all. Without `options` a tap never asks and never says yes, as below 2.40. From
 * 2.46 a single value Home's engine held is offered to Home's review, and the tap says nothing more; several values, a
 * scene and All lights off never ask for a review and never confirm anything.
 */
export function useHomeDashboardAct(
  api: HomeAppApi | null,
  names?: (value: string) => string | null,
  options?: HomeScenePressOptions,
  sections?: readonly DashSectionView[],
) {
  const qc = useQueryClient();
  const minorRef = useRef(options?.minor);
  minorRef.current = options?.minor;
  const asking = useHomeSceneAsk(api, options ?? { minor: null });
  const [press, setPress] = useState<DashPress | HomeTileWatch | null>(null);
  const notice = useHomeTileNotice(press?.state === 'watching' ? press : null);
  const apiRef = useRef(api);
  apiRef.current = api;
  const namesRef = useRef(names);
  namesRef.current = names;
  const mounted = useRef(true);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const runs = useRef(0);
  const timedOut = useCallback(
    (key: string, run: number) => {
      readAgain(qc, 'dashboard');
      if (runs.current === run) setPress({ key, state: 'not_confirmed' });
    },
    [qc],
  );
  const { dimmers, begin: beginDimming, finish: finishDimming } = useDashDimmers(sections, timedOut);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (timer.current) clearTimeout(timer.current);
    };
  }, []);

  const run = useCallback(
    async (key: string, what: DashAct, confirm: string | null, steps?: readonly SceneMediaStep[]) => {
      const current = apiRef.current;
      const mine = ++runs.current;
      // Only the newest tap says how it went: an older tap's late answer never covers it.
      const newest = () => mounted.current && runs.current === mine;
      if (timer.current) clearTimeout(timer.current);
      setPress({ key, state: 'sending' });
      beginDimming(key, what, mine);
      // One value may open Home's review when Home's engine held it; several at once never do.
      const watches: HomeWrite[] = [];
      const control = async (
        target: DashTarget,
        value: ControlValue,
        review: boolean,
      ): Promise<ControlWent> => {
        if (!current || isMoveDashboardValue(target.value)) {
          finishDimming(target.value, mine, false);
          if (!current) throw unreachable();
          return { readOnly: namesRef.current?.(target.value) || '' };
        }
        const request = newControlRequest();
        const write = homeWriteBegins(qc, current, { value: target.value, request, set: value });
        let out: { value: string; reading: Reading | null };
        try {
          out = (await current.call('control', {
            device: target.device,
            control: target.control,
            value,
            request,
          })) as typeof out;
        } catch (e) {
          finishDimming(target.value, mine, false);
          if (write.session && !write.session()) return 'silent';
          if (homeTileAnswer(qc, homeAppError(e), write, review)) {
            watches.push(write);
            return 'silent';
          }
          throw e;
        }
        const active = !write.session || write.session();
        const latest = homeWriteIsLatest(qc, write);
        finishDimming(target.value, mine, active && latest);
        if (!active || !latest) return 'silent';
        if (out.reading) patchDashboardReadings(qc, [{ value: out.value, reading: out.reading }]);
        return 'done';
      };
      let lightsOff: LightsOffOutput | undefined;
      let scene: DashSceneMissed | undefined;
      let went: ControlWent = 'done';
      try {
        if (what.kind === 'control') went = await control(what.target, what.value, true);
        else if (what.kind === 'controls') {
          const results = await Promise.allSettled(
            what.targets.map((t) => control(t.target, t.value, false)),
          );
          const failed = results.find((r): r is PromiseRejectedResult => r.status === 'rejected');
          // A refusal of one value doesn't mean the others did nothing. Warn about any uncertain send first.
          if (watches.length) went = 'silent';
          else {
            if (failed) throw failed.reason;
            went =
              results.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : [])).find((x) => x !== 'done') ??
              'done';
          }
        } else if (what.kind === 'scene') {
          if (!current) throw unreachable();
          const request = newControlRequest();
          const input = homeSceneApplyInput(what.scene, request, confirm, minorRef.current);
          const out = await current.call('scenes.apply', input);
          homeScenePressRead(qc, out);
          // Some of it was refused or didn't report back: the note names those, not a plain “done”.
          if (out.outcome === 'partly') {
            const missed = homeSceneMediaMissed(out.media);
            const [values, players] = await Promise.all([
              sceneMissedNames(current, out, namesRef.current),
              homeMediaPlayerNamesNow(current, qc, [...missed.notDone, ...missed.unsure]),
            ]);
            // A player's key has no dot, a value's always has one: the note finds each by its own.
            scene = { name: what.name, output: out, names: { ...players, ...values } };
          }
        } else {
          if (!current) throw unreachable();
          const request = newControlRequest();
          lightsOff = (await current.call('lights.off', { where: what.where, request })) as LightsOffOutput;
        }
        // A scene or All lights off sets many values at once: read the dashboards again for all of them.
        if (what.kind === 'scene' || what.kind === 'lightsOff') {
          readAgain(qc, 'dashboard');
          // The total and room names come from the whole home, even when the page shows only a few lights.
          readAgain(qc, 'overview');
        }
        if (!newest()) return;
        // A review is open, the send is uncertain, or the session has ended.
        if (went === 'silent') {
          setPress(watches.length ? { key, state: 'watching', writes: watches } : null);
          return;
        }
        if (went !== 'done') {
          setPress({ key, state: 'read_only', name: went.readOnly });
          return;
        }
        setPress({
          key,
          state: 'done',
          ...(lightsOff ? { lightsOff } : {}),
          ...(scene ? { scene } : {}),
          ...(scene?.output.media && steps ? { steps } : {}),
        });
        timer.current = setTimeout(() => {
          if (mounted.current) setPress((p) => (p?.key === key && p.state === 'done' ? null : p));
        }, DONE_MS);
      } catch (e) {
        const error = homeAppError(e);
        // The answer was lost, or the Home box didn't answer: Home may have it or not, so it is never sent again by
        // itself. The dashboards read what Home has, and the tap says it didn't go.
        if (!error || error.code === 'unreachable') {
          readAgain(qc, 'dashboard');
          readAgain(qc, 'overview');
        }
        if (!newest()) return;
        if (error?.code === 'paused') setPress({ key, state: 'paused' });
        else setPress({ key, state: 'failed', error });
      }
    },
    [qc, beginDimming, finishDimming],
  );
  const begin = asking.begin;
  const act = useCallback(
    async (key: string, what: DashAct) => {
      if (what.kind !== 'scene') return run(key, what, null);
      await begin(key, { scene: what.scene, name: what.name }, (confirm, steps) =>
        run(key, what, confirm, steps),
      );
    },
    [begin, run],
  );
  const clear = useCallback(() => setPress(null), []);
  return {
    dimmers,
    press: press?.state === 'watching' ? notice : press,
    act,
    clear,
    /** From 2.40: the question open before a scene's press; null while none is. */
    ask: asking.ask,
    /** From 2.40: the person's answer to `ask`. */
    answer: asking.answer as (a: HomeSceneAnswer) => Promise<void>,
  };
}

/**
 * Names for the values of a scene's press that were refused or didn't report back: the page's own names first, then
 * the device's page for those it doesn't name, only as many devices as the note names. A page that can't be read
 * leaves its values unnamed; the note counts them.
 */
async function sceneMissedNames(
  api: HomeAppApi,
  out: HomeSceneOutcome,
  names: ((value: string) => string | null) | undefined,
): Promise<Record<string, string>> {
  const named: Record<string, string> = {};
  const unnamed = new Map<string, string[]>();
  for (const v of out.values) {
    if (v.outcome !== 'refused' && v.outcome !== 'not_confirmed') continue;
    const name = names?.(v.value);
    if (name) named[v.value] = name;
    else {
      const device = deviceOfValue(v.value);
      unnamed.set(device, [...(unnamed.get(device) ?? []), v.value]);
    }
  }
  // The note names a few of what wasn't set and a few of what didn't report back.
  const read = [...unnamed.keys()].slice(0, DASH_SCENE_NOTE_NAMES * 2);
  await Promise.all(
    read.map(async (device) => {
      try {
        const page = await api.call('device', { device });
        for (const value of unnamed.get(device) ?? []) named[value] = page.device.name;
      } catch {
        // Unnamed: the note counts it with the rest.
      }
    }),
  );
  return named;
}

/* Today's lines ------------------------------------------------------------------------------------------------- */

/** A room shares the dashboard's history cache. Only meters with a reading have a line. */
export function useHomeRoomSparks(
  api: HomeBoxApi | null,
  cards: readonly HomeRoomCardView[] | undefined,
  o: HomeViewOptions,
) {
  const values = useMemo(
    () => cards?.flatMap((card) => card.rows.flatMap((row) => row.meter ?? [])) ?? [],
    [cards],
  );
  return useHomeDashboardSparks(api, values, o);
}

/** Today's lines for some values, read four at a time as `history` takes them, by value. */
export function useHomeDashboardSparks(
  api: HomeBoxApi | null,
  values: readonly string[],
  o: HomeViewOptions,
): Map<string, DashSpark> {
  const day = homeDay(o);
  const chunks = useMemo(() => {
    const out: string[][] = [];
    for (let i = 0; i < values.length; i += 4) out.push(values.slice(i, i + 4));
    return out;
  }, [values]);
  const histories = useQueries({
    queries: chunks.map((chunk) => ({
      queryKey: homeBoxQueryKey('history', { values: chunk, day }),
      queryFn: () => (api as HomeBoxApi).call('history', { values: chunk, day }),
      enabled: api !== null,
      staleTime: 60_000,
      retry: false,
    })),
    combine: historiesOf,
  });
  return useMemo(() => {
    const sparks = new Map<string, DashSpark>();
    for (const h of histories) {
      if (!h) continue;
      const length = Math.max(2, Math.round(86_400 / Math.max(1, h.step)));
      for (const series of h.series) {
        const spark = dashSpark(series.home, length);
        if (spark) sparks.set(series.value, spark);
      }
    }
    return sparks;
  }, [histories]);
}

/** Kept outside the hook: a combine function that stays the same lets the reads' result stay the same too. */
function historiesOf<T>(results: readonly { data?: T }[]): (T | undefined)[] {
  return results.map((r) => r.data);
}

/** Refresh at the next minute, also after the screen or browser resumes from sleep. */
export function useDashboardClock(o: HomeViewOptions, defaultHour12 = false) {
  const [hour12, set] = useState(defaultHour12);
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    function tick() {
      const date = new Date();
      setNow(date);
      timer = setTimeout(tick, 60000 - (date.getTime() % 60000));
    }
    tick();
    return () => clearTimeout(timer);
  }, []);
  useEffect(() => set(defaultHour12), [defaultHour12]);
  return { ...dashboardClockText(now, o, hour12), hour12, toggle: () => set((v) => !v) };
}
