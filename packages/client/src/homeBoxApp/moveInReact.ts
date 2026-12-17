/**
 * The familiar move-in from Home Assistant in React (Home API 2.22, `docs/contracts/home-move-in.md`): each person's
 * start screen copied from Home Assistant in one pass, where each thing of the house stands a page at a time, the
 * owner's compatibility switch and a control through it by a row's key, and the routes a dashboard's taps take while the
 * home moves (`useHomeMoveInTaps`, for `useHomeDashboardAct`). A command through Home Assistant is sent once: an answer
 * that doesn't come is said, never sent again or another way. Works in React DOM and React Native.
 */
import { useInfiniteQuery, useMutation, useQueries, useQueryClient } from '@tanstack/react-query';
import {
  type ControlValue,
  type DashboardsList,
  type HaDashboards,
  type HomeRole,
  isMoveDashboardValue,
  MIGRATION_STATUS_PAGE_MIN,
  type MigrationControlInput,
  type MigrationControlOutput,
  type MigrationStatus,
  type MoveInCompatibility,
  type MoveInKey,
  type MoveInRow,
  type MoveInState,
} from '@whombat/home-api/v2';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { newControlRequest } from '../homeBox/control';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import { QUERY_ROOT } from '../query/keys';
import type { HomeAppApi } from './api';
import { useHomeDashboards, useHomeHaDashboards } from './dashboardsReact';
import {
  HOME_MOVE_IN_START_DEFAULTS,
  type HomeMoveInStartChoices,
  type HomeMoveInStartPlan,
  type HomeMoveInStartStep,
  type HomeMoveInStartsResult,
  type HomeMoveInTap,
  homeMoveInRowsByValue,
  homeMoveInStartPlan,
  homeMoveInTap,
} from './moveIn';
import { homeAppQueryKey } from './reactBase';

const unreachable = () => new HomeBoxV2Error({ code: 'unreachable', since: new Date().toISOString() });

/** Refusals of the Home box are answers: reads try once more only when the session itself failed. */
function retryReadOnce(failureCount: number, error: unknown): boolean {
  return !(error instanceof HomeBoxV2Error) && failureCount < 1;
}

function readAgain(qc: ReturnType<typeof useQueryClient>, calls: readonly string[]): void {
  for (const call of calls) void qc.invalidateQueries({ queryKey: [QUERY_ROOT, 'homeBox', { call }] });
}

const STATUS_READS = [QUERY_ROOT, 'homeBox', { call: 'migration.status' }] as const;

/* Start screens -------------------------------------------------------------------------------------------------- */

/**
 * Copies a plan's dashboards one after another, each once: a copy that fails is said and the rest go on, and nothing is
 * sent again. `onStep` says which one is copying. The asker's start after it is the last answer that says it.
 */
export async function runHomeMoveInStarts(
  api: HomeAppApi,
  plan: Pick<HomeMoveInStartPlan, 'steps'>,
  before: string | null,
  onStep?: (step: HomeMoveInStartStep | null) => void,
): Promise<HomeMoveInStartsResult> {
  const result: HomeMoveInStartsResult = { copied: [], failed: [], before };
  for (const step of plan.steps) {
    onStep?.(step);
    try {
      if (step.kind === 'start') {
        const set = await api.call('dashboards.start.set', { id: step.dashboard });
        result.start = set.start;
        continue;
      }
      const out = await api.call('dashboards.bringIn', step.input);
      if (out.start !== undefined) result.start = out.start;
      // The box can return an empty editable page when every card was skipped.
      // Keep that result out of Open now and the list of successfully copied starts.
      if (!out.dashboard.pages.some((page) => page.sections.length)) {
        result.failed.push({ path: step.path, title: step.title, error: out.notCopied });
        continue;
      }
      result.copied.push({ path: step.path, title: step.title, out });
      if (step.thenStart && out.start === null) {
        const set = await api.call('dashboards.start.set', { id: out.dashboard.id });
        result.start = set.start;
      }
    } catch (error) {
      result.failed.push({ path: step.path, title: step.title, error });
    }
  }
  onStep?.(null);
  return result;
}

/**
 * The start screens' page (owners and admins): Home Assistant's dashboards with who opens which first, the asker's own
 * dashboards and start, their choices (`choose` merges), the plan they make, and Copy (`run`), which copies the plan's
 * dashboards once each. A second Copy while one runs does nothing, and once they are in, `ha.dashboards` says so and the
 * plan leaves them out unless the person explicitly restarts onboarding.
 */
export function useHomeMoveInStarts(api: HomeAppApi | null, enabled = true, restart = false) {
  const qc = useQueryClient();
  const ha = useHomeHaDashboards(api, enabled);
  const mine = useHomeDashboards(api, enabled);
  const [choices, setChoices] = useState<HomeMoveInStartChoices>(HOME_MOVE_IN_START_DEFAULTS);
  const choose = useCallback(
    (next: Partial<HomeMoveInStartChoices>) => setChoices((c) => ({ ...c, ...next })),
    [],
  );
  const plan = useMemo(
    () => (ha.data && mine.data ? homeMoveInStartPlan(ha.data, mine.data, choices, restart) : null),
    [ha.data, mine.data, choices, restart],
  );
  const [copying, setCopying] = useState<HomeMoveInStartStep | null>(null);
  /** The copying under way: Copy again while it runs answers with it, so nothing is copied twice. */
  const running = useRef<Promise<HomeMoveInStartsResult> | null>(null);
  const run = useMutation<HomeMoveInStartsResult, unknown, void>({
    mutationFn: async () => {
      if (running.current) return running.current;
      if (!api) throw unreachable();
      if (!plan) throw new Error('Home Assistant’s dashboards aren’t read yet');
      const going = runHomeMoveInStarts(api, plan, mine.data?.start ?? null, setCopying);
      running.current = going;
      try {
        return await going;
      } finally {
        running.current = null;
      }
    },
    onSuccess: (result) => {
      // What was copied is brought in now. Said here rather than read again: reading Home Assistant's dashboards makes
      // the Home box read Home Assistant, which it does only when someone asks.
      const copied = new Map(result.copied.map((c) => [c.path, c.out.dashboard.changed]));
      qc.setQueryData<HaDashboards>(homeAppQueryKey('ha.dashboards'), (old) =>
        old
          ? {
              ...old,
              dashboards: old.dashboards.map((d) =>
                copied.has(d.path) ? { ...d, broughtIn: copied.get(d.path) ?? d.broughtIn } : d,
              ),
            }
          : old,
      );
    },
    onSettled: () => readAgain(qc, ['dashboards', 'dashboard']),
  });
  /** The names of the dashboards the asker sees and those just copied, for what the page says when it's done. */
  const names = useMemo(() => {
    const out: Record<string, string> = {};
    for (const d of (mine.data as DashboardsList | undefined)?.dashboards ?? []) out[d.id] = d.name;
    for (const c of run.data?.copied ?? []) out[c.out.dashboard.id] = c.out.dashboard.name;
    return out;
  }, [mine.data, run.data]);
  return { ha, mine, choices, choose, plan, run, copying, names };
}

/* Where each thing stands ---------------------------------------------------------------------------------------- */

export interface HomeMoveInStatusFilter {
  state?: MoveInState;
  room?: string;
}

/**
 * Where each thing of the house stands (owners and admins), a page at a time: `fetchNextPage` reads on while
 * `hasNextPage`. Every page carries the whole house's totals, readiness and compatibility.
 */
export function useHomeMoveInStatus(
  api: HomeAppApi | null,
  filter: HomeMoveInStatusFilter = {},
  enabled = true,
) {
  const input: Record<string, unknown> = {};
  if (filter.state) input.state = filter.state;
  if (filter.room) input.room = filter.room;
  return useInfiniteQuery({
    queryKey: homeAppQueryKey('migration.status', input),
    queryFn: async ({ pageParam }): Promise<MigrationStatus> => {
      if (!api) throw unreachable();
      return api.call('migration.status', {
        ...(input as { state?: MoveInState; room?: string }),
        ...(pageParam ? { after: pageParam } : {}),
      });
    },
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.next,
    enabled: api !== null && enabled,
    retry: retryReadOnce,
  });
}

/** Puts compatibility as the Home box answered it into every page of `migration.status` read. */
function patchCompatibility(qc: ReturnType<typeof useQueryClient>, compatibility: MoveInCompatibility): void {
  qc.setQueriesData<unknown>({ queryKey: STATUS_READS }, (old: unknown) => {
    if (!old || typeof old !== 'object') return old;
    if ('pages' in old) {
      const paged = old as { pages: MigrationStatus[]; pageParams: unknown[] };
      return { ...paged, pages: paged.pages.map((p) => ({ ...p, compatibility })) };
    }
    return { ...(old as MigrationStatus), compatibility };
  });
}

/**
 * The owner switches compatibility on or off. On is their explicit yes (the page asks first): Home may then switch
 * lights it can't reach itself through Home Assistant while the home moves.
 */
export function useHomeMoveInCompatibility(api: HomeAppApi | null) {
  const qc = useQueryClient();
  return useMutation<MoveInCompatibility, unknown, boolean>({
    mutationFn: async (enabled) => {
      if (!api) throw unreachable();
      return api.call('migration.compatibility', { enabled });
    },
    onSuccess: (compatibility) => patchCompatibility(qc, compatibility),
    onSettled: () => readAgain(qc, ['migration.status', 'migration']),
  });
}

/**
 * The owner switches one thing through Home Assistant by its row's key: power or brightness, nothing else. Each call is
 * its own request, sent once; `confirmed`, `unconfirmed` and `refused` are answers, and a lost answer is an error the
 * page says as not knowing (`homeMoveInPressNote` with `unconfirmed`), never sent again.
 */
export function useHomeMoveInControl(api: HomeAppApi | null) {
  const qc = useQueryClient();
  return useMutation<MigrationControlOutput, unknown, { key: MoveInKey; set: MigrationControlInput['set'] }>({
    mutationFn: async ({ key, set }) => {
      if (!api) throw unreachable();
      return api.call('migration.control', { key, set, request: newControlRequest() });
    },
    retry: false,
    onSettled: () => readAgain(qc, ['migration.status']),
  });
}

/* A dashboard's taps during the move ----------------------------------------------------------------------------- */

/** How a dashboard's taps find their way while the home moves; `useHomeDashboardAct` asks it before each control. */
export interface HomeMoveInTaps {
  readonly rows: ReadonlyMap<string, MoveInRow>;
  /** How a tap setting `value` on this native value goes, once the page's rows are read. */
  route(value: string, set: ControlValue): Promise<HomeMoveInTap>;
  /** Refresh local evidence and routing after a command. */
  stale(): void;
}

/**
 * The routes of a dashboard page's taps for the owner on a Home box at 2.22 (`enabled`): the page's values are asked in
 * pages small enough to come back whole (`migration.status` with `values`), read ahead as the page shows. Null for
 * anyone else, or with nothing to ask: every tap is Home's own `control`, as before.
 */
export function useHomeMoveInTaps(
  api: HomeAppApi | null,
  values: readonly string[],
  role: HomeRole | null | undefined,
  enabled = true,
): HomeMoveInTaps | null {
  const qc = useQueryClient();
  const active = enabled && api !== null && role === 'owner' && values.length > 0;
  const chunks = useMemo(() => {
    const sorted = [...new Set(values)].sort();
    const out: string[][] = [];
    for (let i = 0; i < sorted.length; i += MIGRATION_STATUS_PAGE_MIN)
      out.push(sorted.slice(i, i + MIGRATION_STATUS_PAGE_MIN));
    return out;
  }, [values]);
  const chunksKey = chunks.map((c) => c.join(' ')).join('|');
  const apiRef = useRef(api);
  apiRef.current = api;
  const options = useCallback(
    (chunk: string[]) => ({
      queryKey: homeAppQueryKey('migration.status', { values: chunk }),
      queryFn: async (): Promise<MigrationStatus> => {
        const current = apiRef.current;
        if (!current) throw unreachable();
        return current.call('migration.status', { values: chunk });
      },
      staleTime: 30_000,
      retry: retryReadOnce,
    }),
    [],
  );
  const rows = useQueries({
    queries: chunks.map((chunk) => ({ ...options(chunk), enabled: active })),
  });
  // Age a tap response out on an open page too. The box supplies both timestamps, so a phone whose
  // clock differs still sees the same interval. Expiry never fetches a fresh reading.
  const [, refresh] = useState(0);
  let expiry = Infinity;
  const now = Date.now();
  const shown = rows.flatMap(({ data, dataUpdatedAt, isError }) => {
    if (!data || isError) return [];
    return data.rows.map((row) => {
      if (row.reading?.from !== 'home_assistant') return row;
      const age = Math.max(0, Date.parse(data.checked) - Date.parse(row.reading.at));
      const until = dataUpdatedAt + 60_000 - age;
      if (until <= now) return { ...row, reading: null };
      expiry = Math.min(expiry, until);
      return row;
    });
  });
  useEffect(() => {
    if (!active || !Number.isFinite(expiry)) return;
    const timer = setTimeout(() => refresh((n) => n + 1), Math.max(0, expiry - Date.now()));
    return () => clearTimeout(timer);
  }, [active, expiry]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the chunks change only when their values do (chunksKey)
  return useMemo(() => {
    if (!active) return null;
    return {
      rows: homeMoveInRowsByValue(shown),
      async route(value, set) {
        // An imported lamp has only its power reference on the page. Its status row supplies
        // the dimmer. Locate that page, then still require the exact level id on the fresh row.
        const power =
          isMoveDashboardValue(value) && value.endsWith('.level') ? value.replace(/\.level$/, '.on') : null;
        const chunk =
          chunks.find((c) => c.includes(value)) ?? (power && chunks.find((c) => c.includes(power)));
        // Rows unknown: a native value is Home's own, as before the move-in; a dashboard reference goes nowhere.
        if (!chunk) return homeMoveInTap(null, set, role, value);
        let status: MigrationStatus;
        try {
          // The rows as read, or as read again after a refusal said they changed.
          status = await qc.fetchQuery(options(chunk));
        } catch {
          return homeMoveInTap(null, set, role, value);
        }
        const row = homeMoveInRowsByValue(status.rows).get(value);
        return homeMoveInTap(row, set, role, value);
      },
      stale() {
        void qc.invalidateQueries({ queryKey: STATUS_READS });
      },
    } satisfies HomeMoveInTaps;
  }, [active, chunksKey, qc, options, role, shown]);
}
