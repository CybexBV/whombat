/**
 * The checks on real equipment, the steps to real use and the found values of a setup in React (Home API 2.57 climate,
 * 2.58 water), beside `workflowsReact.ts`: the list of checks, one walkthrough watched every two seconds while its sheet
 * is open, what stands between a rehearsal and real equipment with the owner's switch, and what Home found for a field.
 * Works in React DOM and React Native; `workflowsReady.ts` and `workflowsChecks.ts` turn it into words.
 *
 * Every answer is checked against the contract before anything shows. Writes go one at a time and never again by
 * themselves: after a lost answer the lists are read again and the person decides.
 */
import { useInfiniteQuery, useQueries, useQueryClient } from '@tanstack/react-query';
import {
  type WorkflowCheckRecord,
  type WorkflowCheckSession,
  type WorkflowChecksRefusal,
  type WorkflowKind,
  type WorkflowLiveRefusal,
  type WorkflowReadyKind,
  WorkflowsCandidatesOutput,
  type WorkflowsChecksInput,
  WorkflowsChecksOutput,
  type WorkflowsInput,
  type WorkflowsLiveInput,
  WorkflowsLiveOutput,
  type WorkflowsOutput,
  workflowReadySpoken,
} from '@whombat/home-api/v2';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { HomeAppApi } from './api';
import { homeAppQueryKey } from './reactBase';
import type { HomeWorkflowLiveState } from './workflowsChecks';
import { homeWorkflowRequest } from './workflowsControls';
import {
  HOME_WORKFLOWS_KEY,
  HOME_WORKFLOWS_READ_EVERY_MS,
  HomeWorkflowsUnreadable,
  homeWorkflowAnswerLost,
  homeWorkflowsRead,
} from './workflowsReact';
import { HOME_WORKFLOW_CARD_PARTS, homeWaterPauseAsks } from './workflowsReady';
import type { HomeWorkflowUse } from './workflowsSetup';

/** How often an open walkthrough is asked how it stands. */
export const HOME_WORKFLOW_CHECK_EVERY_MS = 2_000;
const PAGES_MAX = 8;

const checksKey = (kind: WorkflowReadyKind) => homeAppQueryKey('workflows.checks', { kind });
const liveKey = (kind: WorkflowReadyKind) => homeAppQueryKey('workflows.live', { kind });

/** Refusals and unreadable answers are answers: a read tries once more only when the session itself failed. */
const retryOnce = (n: number, error: unknown) =>
  !(error instanceof HomeWorkflowsUnreadable) && homeWorkflowAnswerLost(error) && n < 1;

function useNow(updatedAt: number) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (updatedAt > 0) setNow(Date.now());
  }, [updatedAt]);
  return now;
}

/* The checks ------------------------------------------------------------------------------------------------------ */

type ChecksPage = Extract<WorkflowsChecksOutput, { status: 'checks' }>;

async function askChecks(api: HomeAppApi, input: WorkflowsChecksInput): Promise<WorkflowsChecksOutput> {
  const out = WorkflowsChecksOutput.safeParse(await api.call('workflows.checks', input));
  if (!out.success) throw new HomeWorkflowsUnreadable('workflows.checks');
  return out.data;
}

/** Every check a family needs and how each stands, for everyone, read again while it shows. */
export function useHomeWorkflowChecks(api: HomeAppApi | null, kind: WorkflowReadyKind, enabled: boolean) {
  const read = api !== null && enabled;
  const query = useInfiniteQuery({
    queryKey: checksKey(kind),
    queryFn: async ({ pageParam }): Promise<ChecksPage> => {
      const out = await askChecks(api as HomeAppApi, {
        action: 'list',
        kind,
        ...(pageParam ? { after: pageParam } : {}),
      });
      if (out.status !== 'checks' || out.kind !== kind) throw new HomeWorkflowsUnreadable('workflows.checks');
      return out;
    },
    initialPageParam: null as string | null,
    getNextPageParam: (last, pages) => (pages.length < PAGES_MAX ? last.next : null),
    enabled: read,
    retry: retryOnce,
    refetchInterval: read ? HOME_WORKFLOWS_READ_EVERY_MS : false,
  });
  // The groups are by item, over every page: all of them are read before the list is whole.
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = query;
  useEffect(() => {
    if (read && hasNextPage && !isFetchingNextPage) void fetchNextPage();
  }, [read, hasNextPage, isFetchingNextPage, fetchNextPage]);
  const pages = query.data?.pages ?? null;
  return {
    pages,
    loading: read && query.isPending && query.fetchStatus !== 'idle',
    error: pages === null ? query.error : null,
    readAgain: () => void query.refetch(),
    now: useNow(query.dataUpdatedAt),
  };
}

export type HomeWorkflowCheckNote =
  | { status: 'idle' }
  | { status: 'busy' }
  | { status: 'refused'; why: WorkflowChecksRefusal }
  /** No answer came: the list is read again and says how it stands. */
  | { status: 'lost' }
  | { status: 'failed'; error: unknown }
  | { status: 'saved'; verdict: 'passed' | 'failed' };

/**
 * One walkthrough at a time: begin it or go on with the one open on Home, say a step, keep the result or stop. While it
 * is open Home is asked every two seconds what it sees; an answer older than the person's last step is dropped.
 */
export function useHomeWorkflowCheck(
  api: HomeAppApi | null,
  kind: WorkflowReadyKind,
  o: { box: string; session: string | null; enabled: boolean },
) {
  const qc = useQueryClient();
  const [walk, setWalk] = useState<WorkflowCheckSession | null>(null);
  const [note, setNote] = useState<HomeWorkflowCheckNote>({ status: 'idle' });
  const [now, setNow] = useState(() => Date.now());
  const inFlight = useRef(false);
  const turn = useRef(0);
  const scope = `${o.box}|${o.session ?? ''}|${kind}`;
  const scopeRef = useRef(scope);
  useEffect(() => {
    if (scopeRef.current === scope) return;
    scopeRef.current = scope;
    turn.current += 1;
    setWalk(null);
    setNote({ status: 'idle' });
  }, [scope]);

  const refresh = useCallback(() => {
    void qc.invalidateQueries({ queryKey: checksKey(kind) });
    void qc.invalidateQueries({ queryKey: liveKey(kind) });
  }, [qc, kind]);

  /** Takes one answer about the walkthrough; false when Home no longer has it. */
  const take = useCallback(
    (out: WorkflowsChecksOutput): void => {
      setNow(Date.now());
      if (out.status === 'session' && out.session.kind === kind) {
        setWalk(out.session);
        setNote({ status: 'idle' });
      } else if (out.status === 'recorded') {
        setWalk(null);
        setNote({ status: 'saved', verdict: out.record.verdict });
        refresh();
      } else if (out.status === 'left') {
        setWalk(null);
        setNote({ status: 'idle' });
        refresh();
      } else if (out.status === 'refused') {
        if (out.why === 'no_session') {
          setWalk(null);
          refresh();
        }
        setNote({ status: 'refused', why: out.why });
      } else throw new HomeWorkflowsUnreadable('workflows.checks');
    },
    [kind, refresh],
  );

  const send = useCallback(
    async (input: WorkflowsChecksInput): Promise<void> => {
      if (!api || !o.enabled || inFlight.current) return;
      const from = scopeRef.current;
      inFlight.current = true;
      turn.current += 1;
      setNote({ status: 'busy' });
      try {
        const out = await askChecks(api, input);
        if (scopeRef.current === from) take(out);
      } catch (error) {
        if (scopeRef.current !== from) return;
        setNote(homeWorkflowAnswerLost(error) ? { status: 'lost' } : { status: 'failed', error });
        refresh();
      } finally {
        inFlight.current = false;
      }
    },
    [api, o.enabled, take, refresh],
  );

  const id = walk?.session ?? null;
  const expires = walk ? Date.parse(walk.expires) : 0;
  useEffect(() => {
    if (!api || !o.enabled || !id) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      setNow(Date.now());
      if (!inFlight.current && Date.now() < expires) {
        const asked = turn.current;
        try {
          const out = await askChecks(api, { action: 'watch', kind, session: id });
          if (!stopped && asked === turn.current && !inFlight.current) {
            if (out.status === 'session') {
              setWalk(out.session);
              // What went wrong with a step stays until the person acts; a lost answer is found again here.
              setNote((n) => (n.status === 'lost' ? { status: 'idle' } : n));
            } else take(out);
          }
        } catch {
          // The next question comes in two seconds: a watch that fails changes nothing.
        }
      }
      if (!stopped) timer = setTimeout(() => void tick(), HOME_WORKFLOW_CHECK_EVERY_MS);
    };
    timer = setTimeout(() => void tick(), HOME_WORKFLOW_CHECK_EVERY_MS);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [api, o.enabled, id, expires, kind, take]);

  return {
    walk,
    note,
    now,
    busy: note.status === 'busy',
    /** Begins a check, says a step or keeps the result, as `workflowsChecks.ts` built it. */
    send,
    /** Goes on with the walkthrough Home has open. */
    resume: useCallback((session: string) => send({ action: 'watch', kind, session }), [send, kind]),
    /** Stops without keeping anything; the sheet closes even when no answer comes. */
    leave: useCallback(async () => {
      const session = walk?.session;
      if (session) await send({ action: 'leave', kind, session });
      turn.current += 1;
      setWalk(null);
      setNote({ status: 'idle' });
    }, [send, kind, walk?.session]),
    dismiss: useCallback(() => setNote((n) => (n.status === 'busy' ? n : { status: 'idle' })), []),
  };
}

export type HomeWorkflowReport =
  | { status: 'idle' }
  | { status: 'gathering' }
  | { status: 'failed' }
  | { status: 'ready'; name: string; text: string };

/**
 * Every result Home keeps, in order and as Home gives it, as one file for a reviewer. Whether the box still finds the
 * whole chain unbroken is part of it; nothing here says a review happened.
 */
export function useHomeWorkflowReport(api: HomeAppApi | null, kind: WorkflowReadyKind) {
  const [state, setState] = useState<HomeWorkflowReport>({ status: 'idle' });
  const inFlight = useRef(false);
  const gather = useCallback(async (): Promise<HomeWorkflowReport> => {
    if (!api || inFlight.current) return { status: 'idle' };
    inFlight.current = true;
    setState({ status: 'gathering' });
    let next: HomeWorkflowReport;
    try {
      const records: WorkflowCheckRecord[] = [];
      let whole = true;
      let after: string | null = null;
      do {
        const out = await askChecks(api, { action: 'evidence', kind, ...(after ? { after } : {}) });
        if (out.status !== 'evidence' || out.kind !== kind)
          throw new HomeWorkflowsUnreadable('workflows.checks');
        records.push(...out.records);
        whole &&= out.whole;
        after = out.next;
      } while (after !== null);
      const made = new Date().toISOString();
      next = {
        status: 'ready',
        name: `home-${kind}-checks-${made.slice(0, 10)}.json`,
        text: `${JSON.stringify({ kind, made, whole, records }, null, 2)}\n`,
      };
    } catch {
      next = { status: 'failed' };
    } finally {
      inFlight.current = false;
    }
    setState(next);
    return next;
  }, [api, kind]);
  return { state, gather, dismiss: useCallback(() => setState({ status: 'idle' }), []) };
}

/* Real equipment -------------------------------------------------------------------------------------------------- */

export type HomeWorkflowLiveNote =
  | { status: 'idle' }
  | { status: 'busy' }
  | { status: 'refused'; why: WorkflowLiveRefusal }
  | { status: 'lost' }
  | { status: 'failed'; error: unknown }
  | { status: 'done'; now: 'rehearsal' | 'live'; again: boolean };

/** What stands between a rehearsal and real equipment, for everyone, and the owner's switch between the two. */
export function useHomeWorkflowLive(
  api: HomeAppApi | null,
  kind: WorkflowReadyKind,
  o: { box: string; enabled: boolean },
) {
  const qc = useQueryClient();
  const read = api !== null && o.enabled;
  const query = useInfiniteQuery({
    queryKey: liveKey(kind),
    queryFn: async ({ pageParam }): Promise<HomeWorkflowLiveState> => {
      const out = WorkflowsLiveOutput.safeParse(
        await (api as HomeAppApi).call('workflows.live', {
          action: 'read',
          kind,
          ...(pageParam ? { after: pageParam } : {}),
        }),
      );
      if (!out.success || out.data.status !== 'live_state' || out.data.kind !== kind)
        throw new HomeWorkflowsUnreadable('workflows.live');
      return out.data;
    },
    initialPageParam: null as string | null,
    getNextPageParam: (last, pages) => (pages.length < PAGES_MAX ? last.next : null),
    enabled: read,
    retry: retryOnce,
    refetchInterval: read ? HOME_WORKFLOWS_READ_EVERY_MS : false,
  });
  // Every limit has to be accepted by name, so none may stay on a page nobody read.
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = query;
  useEffect(() => {
    if (read && hasNextPage && !isFetchingNextPage) void fetchNextPage();
  }, [read, hasNextPage, isFetchingNextPage, fetchNextPage]);
  const [note, setNote] = useState<HomeWorkflowLiveNote>({ status: 'idle' });
  const inFlight = useRef(false);
  const scope = `${o.box}|${kind}`;
  const scopeRef = useRef(scope);
  useEffect(() => {
    if (scopeRef.current === scope) return;
    scopeRef.current = scope;
    setNote({ status: 'idle' });
  }, [scope]);
  const send = useCallback(
    async (input: WorkflowsLiveInput): Promise<HomeWorkflowLiveNote> => {
      if (!api || inFlight.current || input.action === 'read') return { status: 'idle' };
      const from = scopeRef.current;
      inFlight.current = true;
      setNote({ status: 'busy' });
      let next: HomeWorkflowLiveNote;
      try {
        const out = WorkflowsLiveOutput.safeParse(await api.call('workflows.live', input));
        if (!out.success) throw new HomeWorkflowsUnreadable('workflows.live');
        if (out.data.status === 'refused') next = { status: 'refused', why: out.data.why };
        else if (out.data.status === 'switched' && out.data.kind === kind)
          next = { status: 'done', now: out.data.now, again: out.data.again };
        else throw new HomeWorkflowsUnreadable('workflows.live');
      } catch (error) {
        next = homeWorkflowAnswerLost(error) ? { status: 'lost' } : { status: 'failed', error };
      } finally {
        inFlight.current = false;
      }
      if (scopeRef.current !== from) return { status: 'idle' };
      void qc.invalidateQueries({ queryKey: liveKey(kind) });
      void qc.invalidateQueries({ queryKey: HOME_WORKFLOWS_KEY });
      setNote(next);
      return next;
    },
    [api, kind, qc],
  );
  const pages = query.data?.pages ?? null;
  return {
    pages: hasNextPage ? null : pages,
    loading: read && (query.isPending || hasNextPage) && query.fetchStatus !== 'idle',
    error: pages === null ? query.error : null,
    readAgain: () => void query.refetch(),
    now: useNow(query.dataUpdatedAt),
    note,
    busy: note.status === 'busy',
    send,
    dismiss: useCallback(() => setNote((n) => (n.status === 'busy' ? n : { status: 'idle' })), []),
  };
}

/* What Home found ------------------------------------------------------------------------------------------------- */

type FoundPage = Extract<WorkflowsCandidatesOutput, { status: 'candidates' }>;

/** What on this Home box could be used so (a valve, a thermometer), nearest the item's own room first; the owner's. */
export function useHomeWorkflowCandidates(
  api: HomeAppApi | null,
  kind: WorkflowKind,
  use: HomeWorkflowUse | null,
  o: { near?: string | null; enabled: boolean },
) {
  const near = o.near || null;
  const read = api !== null && o.enabled && use !== null && kind !== 'charging';
  const query = useInfiniteQuery({
    queryKey: homeAppQueryKey('workflows.candidates', { kind, use, near }),
    queryFn: async ({ pageParam }): Promise<FoundPage> => {
      const out = WorkflowsCandidatesOutput.safeParse(
        await (api as HomeAppApi).call('workflows.candidates', {
          kind: kind as WorkflowReadyKind,
          for: use as string,
          ...(near ? { near } : {}),
          ...(pageParam ? { after: pageParam } : {}),
        }),
      );
      if (!out.success || out.data.status !== 'candidates' || out.data.kind !== kind || out.data.for !== use)
        throw new HomeWorkflowsUnreadable('workflows.candidates');
      return out.data;
    },
    initialPageParam: null as string | null,
    getNextPageParam: (last, pages) => (pages.length < PAGES_MAX ? last.next : null),
    enabled: read,
    retry: retryOnce,
    // A form asks for the same list per field: once a minute is often enough while the owner is choosing.
    staleTime: 60_000,
  });
  const pages = query.data?.pages ?? null;
  return {
    candidates: useMemo(() => {
      const seen = new Set<string>();
      return (
        pages?.flatMap((p) => p.candidates).filter((c) => !seen.has(c.valueId) && !!seen.add(c.valueId)) ??
        null
      );
    }, [pages]),
    loading: read && query.isPending && query.fetchStatus !== 'idle',
    failed: pages === null && query.isError,
    hasMore: read && query.hasNextPage,
    more: () => {
      if (read && query.hasNextPage && !query.isFetchingNextPage) void query.fetchNextPage();
    },
    readAgain: () => void query.refetch(),
  };
}

/* A pause while water runs ----------------------------------------------------------------------------------------- */

/** How long stopping may take before the person is told to look at the valve themselves. */
export const HOME_WATER_STOP_WAIT_MS = 60_000;

export type HomeWaterPauseAsk =
  | { ask: 'no' }
  /** Real water runs: the person chooses. `stuck`: it was told to stop and still runs. */
  | { ask: 'asking'; stuck: boolean }
  | { ask: 'stopping' };

/**
 * Asked before Home is paused: when a real watering run is under way it holds the pause back, so the person can stop the
 * water first (a pause also holds back Home's own stop). Anything that can't be read pauses at once: a pause is the stop
 * for when something goes wrong and never waits for an answer that may not come. A rehearsal never asks.
 */
export function useHomeWaterPause(api: HomeAppApi | null, minor: number, pause: () => void) {
  const [state, setState] = useState<HomeWaterPauseAsk>({ ask: 'no' });
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const real = useCallback(async (): Promise<boolean> => {
    if (!api || !workflowReadySpoken('water', minor)) return false;
    const read = homeWorkflowsRead(api, { kind: 'water', part: 'summary' });
    const late = new Promise<null>((resolve) => setTimeout(() => resolve(null), 1_500));
    try {
      const out = await Promise.race([read, late]);
      return out?.part === 'summary' && homeWaterPauseAsks(out);
    } catch {
      return false;
    }
  }, [api, minor]);
  const set = (next: HomeWaterPauseAsk) => {
    if (alive.current) setState(next);
  };
  return {
    state,
    /** Pauses, or asks about the water first. */
    ask: async () => {
      if (await real()) set({ ask: 'asking', stuck: false });
      else pause();
    },
    pauseOnly: () => {
      set({ ask: 'no' });
      pause();
    },
    cancel: () => set({ ask: 'no' }),
    /** Stops the water, waits until nothing runs, measured, and only then pauses. */
    stopAndPause: async () => {
      set({ ask: 'stopping' });
      try {
        await api?.call('workflows.control', { action: 'water.stop_all', request: homeWorkflowRequest() });
      } catch {
        // Whether it stopped shows below, by what is measured.
      }
      const until = Date.now() + HOME_WATER_STOP_WAIT_MS;
      while (alive.current && Date.now() < until) {
        await new Promise((resolve) => setTimeout(resolve, 1_000));
        try {
          const out = api ? await homeWorkflowsRead(api, { kind: 'water', part: 'summary' }) : null;
          if (out?.part === 'summary' && !homeWaterPauseAsks(out)) {
            set({ ask: 'no' });
            pause();
            return;
          }
        } catch {
          // Asked again until its time is over.
        }
      }
      set({ ask: 'asking', stuck: true });
    },
  };
}

/* Home's card ----------------------------------------------------------------------------------------------------- */

/** The first page of the parts Home's card says a line from, for each family that has them and is switched on. */
export function useHomeWorkflowCardPages(
  api: HomeAppApi | null,
  kinds: readonly WorkflowReadyKind[],
): Readonly<Partial<Record<WorkflowKind, readonly WorkflowsOutput[]>>> {
  const asks = kinds.flatMap((kind) => HOME_WORKFLOW_CARD_PARTS[kind].map((part) => ({ kind, part })));
  const queries = useQueries({
    queries: asks.map((ask) => ({
      queryKey: homeAppQueryKey('workflows', { ...ask, card: true }),
      queryFn: () => homeWorkflowsRead(api as HomeAppApi, ask as WorkflowsInput),
      enabled: api !== null,
      retry: retryOnce,
      refetchInterval: HOME_WORKFLOWS_READ_EVERY_MS,
    })),
  });
  const out: Partial<Record<WorkflowKind, WorkflowsOutput[]>> = {};
  asks.forEach((ask, i) => {
    const data = queries[i]?.data;
    if (data) out[ask.kind] = [...(out[ask.kind] ?? []), data];
  });
  return out;
}
