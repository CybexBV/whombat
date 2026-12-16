/**
 * Home's dashboards in React (Home API 2.14; docs/decisions/home.md HOM-252): the list and the person's start, one
 * dashboard with everything it names (from 2.15 one page of it at a time, each page kept in the cache, HOM-267), saving
 * with the revision it was edited from, deleting, choosing a start, Home Assistant's dashboards and bringing one in, and
 * what a tap on a dashboard does. A tap is sent once with its own
 * request id (once more with the same id when the answer was lost), and the answer's reading goes straight into every
 * dashboard read; the Home box's live values keep them current after. While the home moves from Home Assistant (2.22)
 * an owner's tap on a light Home can't reach itself goes through Home Assistant by its row's key, sent once: a lost or
 * unconfirmed answer is said, and nothing goes another way. Works in React DOM and React Native.
 */
import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import type { Reading } from '@whombat/home-api';
import {
  type ControlValue,
  type Dashboard,
  type DashboardsBringInInput,
  type DashboardsBringInOutput,
  type DashboardsList,
  type DashboardsSaveInput,
  type DashboardView,
  deviceOfValue,
  type HaDashboards,
  type HomeError,
  isMoveDashboardValue,
  type LightsOffOutput,
  type LightsWhere,
  type MigrationControlOutput,
  type MigrationControlRefusal,
  type MoveInReason,
} from '@whombat/home-api/v2';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { HomeBoxApi } from '../homeBox/api';
import { newControlRequest } from '../homeBox/control';
import { homeBoxQueryKey } from '../homeBox/react';
import type { HomeSceneOutcome } from '../homeBox/rules';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import { homeDay } from '../homeBox/views';
import type { HomeViewOptions } from '../homeBox/when';
import { QUERY_ROOT } from '../query/keys';
import { type HomeAppApi, homeAppError } from './api';
import { dashNames } from './dashboardEdit';
import {
  DASH_SCENE_NOTE_NAMES,
  type DashSceneMissed,
  type DashSpark,
  type DashTarget,
  dashSpark,
} from './dashboards';
import { patchDashboardReadings } from './dashboardsCache';
import { type HomeMoveInTap, homeMoveInTap, homeMoveInTarget } from './moveIn';
import type { HomeMoveInTaps } from './moveInReact';
import { homeAppQueryKey } from './react';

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
 * The names of what a page of the dashboard shows, from that page's own answer, for an editor's item chips: from Home
 * API 2.15 the answer an editor opened with names only its own page's. Null until the page is read, below 2.15 (the
 * opening answer named every page's) and for a page the dashboard doesn't have yet.
 */
export function useHomeDashboardPageNames(
  api: HomeAppApi | null,
  view: DashboardView,
  key: string | undefined,
): Record<string, string> | null {
  const paged = view.page !== undefined;
  const pages = view.dashboard.pages;
  const stored = pages.some((p) => p.key === key);
  const read = useHomeDashboard(
    api,
    view.dashboard.id,
    paged && stored,
    paged ? { page: key === pages[0]?.key ? null : (key ?? null) } : null,
  );
  const answer = paged && stored ? read.data : undefined;
  return useMemo(() => (answer ? dashNames(answer) : null), [answer]);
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
    onSettled: () => {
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
    onSettled: () => readAgain(qc, 'dashboards'),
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

/** Home Assistant's dashboards, as the Home box reads them (owners and admins). */
export function useHomeHaDashboards(api: HomeAppApi | null, enabled = true) {
  return useQuery<HaDashboards>({
    queryKey: homeAppQueryKey('ha.dashboards'),
    queryFn: async () => {
      if (!api) throw unreachable();
      return (await api.call('ha.dashboards', {})) as HaDashboards;
    },
    enabled: api !== null && enabled,
    retry: retryReadOnce,
  });
}

export function useHomeDashboardBringIn(api: HomeAppApi | null) {
  const qc = useQueryClient();
  return useMutation<DashboardsBringInOutput, unknown, DashboardsBringInInput>({
    mutationFn: async (input) => {
      if (!api) throw unreachable();
      return (await api.call('dashboards.bringIn', input)) as DashboardsBringInOutput;
    },
    onSettled: () => {
      readAgain(qc, 'dashboards');
      readAgain(qc, 'ha.dashboards');
    },
  });
}

/* What a tap does ------------------------------------------------------------------------------------------------ */

/** How a tap on the dashboard is going, by the key of what was tapped. */
export type DashPress =
  | { key: string; state: 'sending' }
  /**
   * Done; All lights off and “All off” say what came of it, also which lights didn't switch off, and a scene that
   * didn't all go what it didn't set or didn't hear back from.
   */
  | { key: string; state: 'done'; lightsOff?: LightsOffOutput; scene?: DashSceneMissed }
  | { key: string; state: 'paused' }
  | { key: string; state: 'failed'; error: HomeError | null }
  /**
   * From 2.22: sent through Home Assistant, and it didn't confirm in time, or its answer was lost: nobody knows, so the
   * person checks the light (`homeMoveInPressNote`). It isn't sent again.
   */
  | { key: string; state: 'unconfirmed' }
  /** From 2.22: nothing was sent through Home Assistant, and why. */
  | { key: string; state: 'refused'; why: MigrationControlRefusal }
  /** From 2.22: nothing was sent: the light is only shown here, and its row's reasons say why. */
  | { key: string; state: 'read_only'; name: string; reasons: readonly MoveInReason[] };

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

/** How one control of a tap went: done, or one of the move-in's answers (2.22). */
type ControlWent =
  | 'done'
  | 'unconfirmed'
  | { refused: MigrationControlRefusal }
  | { readOnly: Extract<HomeMoveInTap, { call: 'none' }> };

/**
 * Taps on a dashboard: a control, several at once, a scene or All lights off. The answer's readings go into every
 * dashboard read in the cache; a lost answer of Home's own `control` is asked once more with the same request id, so
 * nothing is sent twice. `names` names the values the page shows (`dashValueNames`), for the note of a scene that didn't
 * all go; a value it doesn't name is named by its device's page.
 *
 * `moveIn` (the owner's, at 2.22: `useHomeMoveInTaps`) routes each control: Home's own `control`, `migration.control`
 * with the row's key for a light Home reaches only through Home Assistant, or nothing for one only shown here
 * (`read_only`). A command through Home Assistant goes once with its own request id: `unconfirmed` and a lost answer
 * both say so (`unconfirmed`), a refusal says why (`refused`), and none of them is sent again or another way.
 */
export function useHomeDashboardAct(
  api: HomeAppApi | null,
  names?: (value: string) => string | null,
  moveIn?: HomeMoveInTaps | null,
) {
  const qc = useQueryClient();
  const [press, setPress] = useState<DashPress | null>(null);
  const apiRef = useRef(api);
  apiRef.current = api;
  const namesRef = useRef(names);
  namesRef.current = names;
  const moveInRef = useRef(moveIn);
  moveInRef.current = moveIn;
  const mounted = useRef(true);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (timer.current) clearTimeout(timer.current);
    };
  }, []);

  const act = useCallback(
    async (key: string, what: DashAct) => {
      const current = apiRef.current;
      if (timer.current) clearTimeout(timer.current);
      setPress({ key, state: 'sending' });
      const once = async <T>(send: () => Promise<T>): Promise<T> => {
        try {
          return await send();
        } catch (e) {
          if (homeAppError(e) && homeAppError(e)?.code !== 'unreachable') throw e;
          return send();
        }
      };
      const routes = moveInRef.current;
      const control = async (target: DashTarget, value: ControlValue): Promise<ControlWent> => {
        if (!current) throw unreachable();
        // Without routes a brought-in light's dashboard reference is never sent: only its row's route may be.
        const tap: HomeMoveInTap = routes
          ? await routes.route(target.value, value)
          : homeMoveInTap(null, value, null, target.value);
        if (tap.call === 'none')
          return { readOnly: { ...tap, name: tap.name || namesRef.current?.(target.value) || '' } };
        // A group tap may only use native controls, even if a stale target now has a compatibility route.
        if (
          what.kind === 'controls' &&
          (tap.call === 'migration.control' || isMoveDashboardValue(target.value))
        )
          return {
            readOnly: {
              call: 'none',
              name: namesRef.current?.(target.value) || '',
              reasons: ['control_unsupported'],
            },
          };
        if (tap.call === 'migration.control') {
          let out: MigrationControlOutput;
          try {
            out = await current.call('migration.control', {
              key: tap.key,
              set: tap.set,
              request: newControlRequest(),
            });
          } catch (e) {
            // The answer was lost: it may have gone. Said so, never sent again or another way.
            const error = homeAppError(e);
            if (!error || error.code === 'unreachable') return 'unconfirmed';
            throw e;
          }
          if (out.outcome === 'unconfirmed') return 'unconfirmed';
          if (out.outcome === 'refused') {
            routes?.stale();
            return { refused: out.why };
          }
          const fits =
            out.reading &&
            ((tap.set.control === 'power' && out.reading.kind === 'on') ||
              (tap.set.control === 'brightness' && out.reading.kind === 'number'));
          if (fits && out.reading)
            patchDashboardReadings(qc, [{ value: target.value, reading: out.reading }]);
          return 'done';
        }
        const to = tap.value && tap.value !== target.value ? homeMoveInTarget(tap.value) : target;
        // Never a dashboard reference: only a native value goes to Home's own control.
        if (isMoveDashboardValue(to.value)) return { readOnly: { call: 'none', name: '', reasons: [] } };
        const request = newControlRequest();
        const out = (await once(() =>
          current.call('control', { device: to.device, control: to.control, value, request }),
        )) as { value: string; reading: Reading | null };
        if (out.reading) patchDashboardReadings(qc, [{ value: out.value, reading: out.reading }]);
        return 'done';
      };
      let lightsOff: LightsOffOutput | undefined;
      let scene: DashSceneMissed | undefined;
      let went: ControlWent = 'done';
      try {
        if (what.kind === 'control') went = await control(what.target, what.value);
        else if (what.kind === 'controls') {
          const results = await Promise.allSettled(what.targets.map((t) => control(t.target, t.value)));
          const failed = results.find((r): r is PromiseRejectedResult => r.status === 'rejected');
          if (failed) throw failed.reason;
          went = worstWent(results.map((r) => (r as PromiseFulfilledResult<ControlWent>).value));
        } else if (what.kind === 'scene') {
          if (!current) throw unreachable();
          const request = newControlRequest();
          const out = await once(() => current.call('scenes.apply', { scene: what.scene, request }));
          // Some of it was refused or didn't report back: the note names those, not a plain “done”.
          if (out.outcome === 'partly')
            scene = {
              name: what.name,
              output: out,
              names: await sceneMissedNames(current, out, namesRef.current),
            };
        } else {
          if (!current) throw unreachable();
          const request = newControlRequest();
          lightsOff = (await once(() =>
            current.call('lights.off', { where: what.where, request }),
          )) as LightsOffOutput;
        }
        // A scene or All lights off sets many values at once: read the dashboards again for all of them.
        if (what.kind === 'scene' || what.kind === 'lightsOff') readAgain(qc, 'dashboard');
        if (!mounted.current) return;
        if (went !== 'done') {
          setPress(
            went === 'unconfirmed'
              ? { key, state: 'unconfirmed' }
              : 'refused' in went
                ? went.refused === 'paused'
                  ? { key, state: 'paused' }
                  : { key, state: 'refused', why: went.refused }
                : { key, state: 'read_only', name: went.readOnly.name, reasons: went.readOnly.reasons },
          );
          return;
        }
        setPress({ key, state: 'done', ...(lightsOff ? { lightsOff } : {}), ...(scene ? { scene } : {}) });
        timer.current = setTimeout(() => {
          if (mounted.current) setPress((p) => (p?.key === key && p.state === 'done' ? null : p));
        }, DONE_MS);
      } catch (e) {
        const error = homeAppError(e);
        if (!mounted.current) return;
        if (error?.code === 'paused') setPress({ key, state: 'paused' });
        else if (error?.code === 'not_confirmed') setPress(null);
        else setPress({ key, state: 'failed', error });
      }
    },
    [qc],
  );
  const clear = useCallback(() => setPress(null), []);
  return { press, act, clear };
}

/** Of several controls at once, the one the press says: a refusal, then a light only shown, then no confirmation. */
function worstWent(all: readonly ControlWent[]): ControlWent {
  return (
    all.find((w) => typeof w === 'object' && 'refused' in w) ??
    all.find((w) => typeof w === 'object' && 'readOnly' in w) ??
    all.find((w) => w === 'unconfirmed') ??
    'done'
  );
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
