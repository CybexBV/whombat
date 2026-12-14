/**
 * Home's dashboards in React (Home API 2.14; docs/decisions/home.md HOM-252): the list and the person's start, one
 * dashboard with everything it names, saving with the revision it was edited from, deleting, choosing a start, Home
 * Assistant's dashboards and bringing one in, and what a tap on a dashboard does. A tap is sent once with its own
 * request id (once more with the same id when the answer was lost), and the answer's reading goes straight into every
 * dashboard read; the Home box's live values keep them current after. Works in React DOM and React Native.
 */
import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import type { Reading } from '@whombat/home-api';
import type {
  ControlValue,
  Dashboard,
  DashboardsBringInInput,
  DashboardsBringInOutput,
  DashboardsList,
  DashboardsSaveInput,
  DashboardView,
  HaDashboards,
  HomeError,
  LightsWhere,
} from '@whombat/home-api/v2';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { HomeBoxApi } from '../homeBox/api';
import { newControlRequest } from '../homeBox/control';
import { homeBoxQueryKey } from '../homeBox/react';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import { homeDay } from '../homeBox/views';
import type { HomeViewOptions } from '../homeBox/when';
import { QUERY_ROOT } from '../query/keys';
import { type HomeAppApi, homeAppError } from './api';
import { type DashSpark, type DashTarget, dashSpark } from './dashboards';
import { patchDashboardReadings } from './dashboardsCache';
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

/** One dashboard with everything it names resolved. */
export function useHomeDashboard(api: HomeAppApi | null, id: string | null | undefined, enabled = true) {
  return useQuery<DashboardView>({
    queryKey: homeAppQueryKey('dashboard', { id: id ?? '' }),
    queryFn: async () => {
      if (!api || !id) throw unreachable();
      return (await api.call('dashboard', { id })) as DashboardView;
    },
    enabled: api !== null && !!id && enabled,
    retry: retryReadOnce,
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
  | { key: string; state: 'done' }
  | { key: string; state: 'paused' }
  | { key: string; state: 'failed'; error: HomeError | null };

/** What one tap does. */
export type DashAct =
  | { kind: 'control'; target: DashTarget; value: ControlValue }
  /** Several values at once (All lights): each its own request. */
  | { kind: 'controls'; targets: readonly { target: DashTarget; value: ControlValue }[] }
  | { kind: 'scene'; scene: string }
  | { kind: 'lightsOff'; where: LightsWhere };

/** How long “done” stays on a scene's button. */
const DONE_MS = 2000;

/**
 * Taps on a dashboard: a control, several at once, a scene or All lights off. The answer's readings go into every
 * dashboard read in the cache; a lost answer is asked once more with the same request id, so nothing is sent twice.
 */
export function useHomeDashboardAct(api: HomeAppApi | null) {
  const qc = useQueryClient();
  const [press, setPress] = useState<DashPress | null>(null);
  const apiRef = useRef(api);
  apiRef.current = api;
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
      const control = async (target: DashTarget, value: ControlValue) => {
        if (!current) throw unreachable();
        const request = newControlRequest();
        const out = (await once(() =>
          current.call('control', { device: target.device, control: target.control, value, request }),
        )) as { value: string; reading: Reading | null };
        if (out.reading) patchDashboardReadings(qc, [{ value: out.value, reading: out.reading }]);
      };
      try {
        if (what.kind === 'control') await control(what.target, what.value);
        else if (what.kind === 'controls') {
          const results = await Promise.allSettled(what.targets.map((t) => control(t.target, t.value)));
          const failed = results.find((r): r is PromiseRejectedResult => r.status === 'rejected');
          if (failed) throw failed.reason;
        } else if (what.kind === 'scene') {
          if (!current) throw unreachable();
          const request = newControlRequest();
          await once(() => current.call('scenes.apply', { scene: what.scene, request }));
        } else {
          if (!current) throw unreachable();
          const request = newControlRequest();
          await once(() => current.call('lights.off', { where: what.where, request }));
        }
        // A scene or All lights off sets many values at once: read the dashboards again for all of them.
        if (what.kind === 'scene' || what.kind === 'lightsOff') readAgain(qc, 'dashboard');
        if (!mounted.current) return;
        setPress({ key, state: 'done' });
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
