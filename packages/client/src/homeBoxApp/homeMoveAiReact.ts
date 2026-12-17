/**
 * Home's AI on What still needs Home Assistant, in React (Home API 2.14; `docs/contracts/home-move-in.md`): where it
 * stands (`move.ai`), every page of its suggestions, starting and stopping a run, and deciding. Live `move_ai`
 * messages move the run's step on at once and `changed` with `move_ai` reads both again (`live.ts`); a run that became
 * ready is told once (`useHomeMoveAiDone`). And the Home Assistant automations a suggestion holds back from Take over.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  type HomeCallInput,
  MOVE_AI_PROPOSALS_PAGE_MAX,
  type MoveAi,
  type MoveAiDecided,
  type MoveAiLive,
  type MoveAiProposals,
  type Proposal,
} from '@whombat/home-api/v2';
import { useEffect, useMemo, useRef } from 'react';
import { homeMoveAiHolding } from '../homeBox/ruleChecks';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import { QUERY_ROOT } from '../query/keys';
import type { HomeAppApi } from './api';
import { HOME_MOVE_AI_LIVE_KEY } from './live';
import { homeAppQueryKey } from './reactBase';

/** Refusals of the Home box are answers: reads try once more only when the session itself failed. */
function retryReadOnce(failureCount: number, error: unknown): boolean {
  return !(error instanceof HomeBoxV2Error) && failureCount < 1;
}

const unreachable = () => new HomeBoxV2Error({ code: 'unreachable', since: new Date().toISOString() });

/**
 * The list follows `next` to its end: a page holds up to 100, but the Home box answers fewer when more wouldn't fit one
 * message (a dashboard suggestion is large), and a page can even be empty while more follow. It answers the current
 * run's suggestions first and earlier runs' decisions after, so a long history only adds pages at the end. Fifty pages
 * keep a Home box that never ends its list from reading forever; the review then says that more aren't shown.
 */
const MOST_PAGES = 50;

/** Every suggestion of the run, read page after page, with the run's counts. */
export interface HomeMoveAiAll {
  items: Proposal[];
  counts: MoveAiProposals['counts'];
  /** The list still went on after the most pages the app reads: more suggestions than `items` holds. */
  cut: boolean;
}

function readMoveAgain(qc: ReturnType<typeof useQueryClient>): void {
  void qc.invalidateQueries({ queryKey: [QUERY_ROOT, 'homeBox', { call: 'move.ai' }] });
  void qc.invalidateQueries({ queryKey: [QUERY_ROOT, 'homeBox', { call: 'move.ai.proposals' }] });
}

/** Where the AI move stands (owners and admins, from 2.14). */
export function useHomeMoveAi(api: HomeAppApi | null, enabled = true) {
  return useQuery<MoveAi>({
    queryKey: homeAppQueryKey('move.ai'),
    queryFn: () => {
      if (!api) throw unreachable();
      return api.call('move.ai', {}) as Promise<MoveAi>;
    },
    enabled: api !== null && enabled,
    retry: retryReadOnce,
  });
}

/** Every suggestion of the run, all pages, in the Home box's order: answers, dashboards, rules, then what stays. */
export function useHomeMoveAiProposals(api: HomeAppApi | null, enabled = true) {
  return useQuery<HomeMoveAiAll>({
    queryKey: homeAppQueryKey('move.ai.proposals', { all: true }),
    queryFn: async () => {
      if (!api) throw unreachable();
      const items: Proposal[] = [];
      let counts: MoveAiProposals['counts'] = { proposed: 0, accepted: 0, declined: 0, stale: 0, safe: 0 };
      let after: string | undefined;
      for (let page = 0; page < MOST_PAGES; page++) {
        const out = (await api.call('move.ai.proposals', {
          limit: MOVE_AI_PROPOSALS_PAGE_MAX,
          ...(after ? { after } : {}),
        })) as MoveAiProposals;
        items.push(...out.items);
        counts = out.counts;
        after = out.next ?? undefined;
        if (!after) break;
      }
      return { items, counts, cut: after !== undefined };
    },
    enabled: api !== null && enabled,
    retry: retryReadOnce,
  });
}

/**
 * The Home Assistant automations the AI move holds back from taking over (`homeMoveAiHolding`), from every page of its
 * suggestions: null only while they are read; empty when `enabled` is false (a member, a Home box before the AI move)
 * or they can't be read, so nothing is said to be held by a suggestion then.
 */
export function useHomeMoveAiHolding(api: HomeAppApi | null, enabled = true): ReadonlySet<string> | null {
  const proposals = useHomeMoveAiProposals(api, enabled);
  const data = enabled ? proposals.data : undefined;
  const reading = enabled && api !== null && proposals.isPending && !proposals.isError;
  return useMemo(() => (data ? homeMoveAiHolding(data) : reading ? null : NOTHING_HELD), [data, reading]);
}

const NOTHING_HELD: ReadonlySet<string> = new Set();

/** Start a run, with the person's consent to what goes to the AI; the answer is the move as it stands now. */
export function useHomeMoveAiStart(api: HomeAppApi | null) {
  const qc = useQueryClient();
  return useMutation<MoveAi, unknown, Omit<HomeCallInput<'move.ai.start'>, 'consent'>>({
    mutationFn: (input) => {
      if (!api) throw unreachable();
      return api.call('move.ai.start', { ...input, consent: true }) as Promise<MoveAi>;
    },
    onSuccess: (ai) => {
      qc.setQueryData(homeAppQueryKey('move.ai'), ai);
      void qc.invalidateQueries({ queryKey: [QUERY_ROOT, 'homeBox', { call: 'move.ai.proposals' }] });
    },
  });
}

/** Stop the run that goes; what it suggested so far stays. */
export function useHomeMoveAiCancel(api: HomeAppApi | null) {
  const qc = useQueryClient();
  return useMutation<MoveAi, unknown, string>({
    mutationFn: (run) => {
      if (!api) throw unreachable();
      return api.call('move.ai.cancel', { run }) as Promise<MoveAi>;
    },
    onSuccess: (ai) => {
      qc.setQueryData(homeAppQueryKey('move.ai'), ai);
      void qc.invalidateQueries({ queryKey: [QUERY_ROOT, 'homeBox', { call: 'move.ai.proposals' }] });
    },
  });
}

/** What an accepted suggestion may change: the move's questions, rooms and devices, dashboards and rules. */
const DECIDED_READS = [
  'import.review',
  'migration',
  'overview',
  'devices',
  'device',
  'room',
  'rules',
  'rule',
  'dashboards',
  'dashboard',
] as const;

/**
 * Accept or decline suggestions. Each answered one changes state in the list at once; the Home box's answer says which
 * were applied, declined or had gone stale, and which wait as safety items now. Several accepts at once (Accept all
 * safe ones) decide nothing when one of them became a safety item since the list was read: those wait for the owner's
 * own call, and the rest go again without them.
 */
export function useHomeMoveAiDecide(api: HomeAppApi | null) {
  const qc = useQueryClient();
  return useMutation<MoveAiDecided, unknown, HomeCallInput<'move.ai.decide'>>({
    mutationFn: async (input) => {
      if (!api) throw unreachable();
      const out = (await api.call('move.ai.decide', input)) as MoveAiDecided;
      const waits = new Set(out.safety ?? []);
      const rest = input.accept.filter((id) => !waits.has(id));
      const decided = out.applied.length + out.declined.length + out.stale.length > 0;
      // Only several accepts that decided nothing because some of them wait go again, once, without those.
      if (decided || rest.length === input.accept.length || (rest.length === 0 && input.decline.length === 0))
        return out;
      const again = (await api.call('move.ai.decide', { ...input, accept: rest })) as MoveAiDecided;
      return { ...again, safety: [...new Set([...waits, ...(again.safety ?? [])])] };
    },
    // A refusal (a safety suggestion with anything else, or one gone meanwhile) reads the list again as it is.
    onError: () => readMoveAgain(qc),
    onSuccess: (out) => {
      const state = new Map<string, Proposal['state']>();
      for (const id of out.applied) state.set(id, 'accepted');
      for (const id of out.declined) state.set(id, 'declined');
      for (const id of out.stale) state.set(id, 'stale');
      // A safety item now stays proposed, as the Home box lists it from now on: the owner's, on a call of its own.
      const safety = new Set(out.safety ?? []);
      qc.setQueriesData<HomeMoveAiAll>(
        { queryKey: [QUERY_ROOT, 'homeBox', { call: 'move.ai.proposals' }] },
        (old) =>
          old
            ? {
                ...old,
                items: old.items.map((p) => {
                  const next = state.get(p.id);
                  if (next) return { ...p, state: next } as Proposal;
                  return safety.has(p.id) && !p.safety ? ({ ...p, safety: true } as Proposal) : p;
                }),
              }
            : old,
      );
      readMoveAgain(qc);
      for (const call of DECIDED_READS)
        void qc.invalidateQueries({ queryKey: [QUERY_ROOT, 'homeBox', { call }] });
    },
  });
}

/**
 * Tells once when a run becomes ready, from the Home box's live message, wherever the person is in the app: the notice
 * that Home sorted out the move.
 */
export function useHomeMoveAiDone(onDone: (message: MoveAiLive) => void) {
  const live = useQuery<MoveAiLive | null>({
    queryKey: HOME_MOVE_AI_LIVE_KEY,
    queryFn: () => null,
    enabled: false,
    staleTime: Number.POSITIVE_INFINITY,
  });
  const told = useRef<MoveAiLive | null | undefined>(live.data);
  const say = useRef(onDone);
  say.current = onDone;
  useEffect(() => {
    const message = live.data;
    if (!message || message === told.current) return;
    told.current = message;
    if (message.state === 'ready') say.current(message);
  }, [live.data]);
}
