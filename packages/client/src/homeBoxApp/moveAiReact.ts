/**
 * The AI move from Home Assistant in React (Home API 2.14, `move-ai.ts`): where it stands (`move.ai`), every page of its
 * suggestions, starting and stopping a run, and deciding. Live `move_ai` messages move the run's step on at once and
 * `changed` with `move_ai` reads both again (`live.ts`); a run that became ready is told once (`useHomeMoveAiDone`).
 * And a rule's check against what Home Assistant did (`rules.check`).
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  HaDashboards,
  HomeCallInput,
  ImportReview,
  Migration,
  MoveAi,
  MoveAiDecided,
  MoveAiLive,
  MoveAiProposals,
  Proposal,
  RuleCheckDetail,
} from '@whombat/home-api/v2';
import { useEffect, useRef } from 'react';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import { QUERY_ROOT } from '../query/keys';
import type { HomeAppApi } from './api';
import { HOME_MOVE_AI_LIVE_KEY } from './live';
import { homeMigrateHaAutomations } from './migrate';
import type { HomeMoveAiFacts } from './moveAi';
import { homeAppQueryKey } from './react';

/** Refusals of the Home box are answers: reads try once more only when the session itself failed. */
function retryReadOnce(failureCount: number, error: unknown): boolean {
  return !(error instanceof HomeBoxV2Error) && failureCount < 1;
}

const unreachable = () => new HomeBoxV2Error({ code: 'unreachable', since: new Date().toISOString() });

/** A run makes at most 400 suggestions, 100 a page. */
const MOST_PAGES = 4;

/** Every suggestion of the run, read page after page, with the run's counts. */
export interface HomeMoveAiAll {
  items: Proposal[];
  counts: MoveAiProposals['counts'];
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
          limit: 100,
          ...(after ? { after } : {}),
        })) as MoveAiProposals;
        items.push(...out.items);
        counts = out.counts;
        if (!out.next) break;
        after = out.next;
      }
      return { items, counts };
    },
    enabled: api !== null && enabled,
    retry: retryReadOnce,
  });
}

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
 * were applied, declined or had gone stale.
 */
export function useHomeMoveAiDecide(api: HomeAppApi | null) {
  const qc = useQueryClient();
  return useMutation<MoveAiDecided, unknown, HomeCallInput<'move.ai.decide'>>({
    mutationFn: (input) => {
      if (!api) throw unreachable();
      return api.call('move.ai.decide', input) as Promise<MoveAiDecided>;
    },
    onSuccess: (out) => {
      const state = new Map<string, Proposal['state']>();
      for (const id of out.applied) state.set(id, 'accepted');
      for (const id of out.declined) state.set(id, 'declined');
      for (const id of out.stale) state.set(id, 'stale');
      qc.setQueriesData<HomeMoveAiAll>(
        { queryKey: [QUERY_ROOT, 'homeBox', { call: 'move.ai.proposals' }] },
        (old) =>
          old
            ? {
                ...old,
                items: old.items.map((p) => {
                  const next = state.get(p.id);
                  return next ? ({ ...p, state: next } as Proposal) : p;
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
 * What the AI move's parts count before it starts: Bring in's open questions (the same read as Rooms and devices),
 * Home Assistant's dashboards and their custom cards, the automations the move knows, and who the owner is (who signed
 * the AI in). Each is null until read, and the lines say it without a figure.
 */
export function useHomeMoveAiFacts(
  api: HomeAppApi | null,
  migration: Pick<Migration, 'takeOver'> | null | undefined,
  enabled = true,
): HomeMoveAiFacts {
  const on = api !== null && enabled;
  const review = useQuery({
    queryKey: homeAppQueryKey('import.review', { limit: 100 }),
    queryFn: () => (api as HomeAppApi).call('import.review', { limit: 100 }) as Promise<ImportReview>,
    enabled: on,
    retry: retryReadOnce,
  });
  const dashboards = useQuery({
    queryKey: homeAppQueryKey('ha.dashboards'),
    queryFn: () => (api as HomeAppApi).call('ha.dashboards', {}) as Promise<HaDashboards>,
    enabled: on,
    retry: retryReadOnce,
    staleTime: 5 * 60_000,
  });
  const people = useQuery({
    queryKey: homeAppQueryKey('people'),
    queryFn: () => (api as HomeAppApi).call('people', {}),
    enabled: on,
    retry: retryReadOnce,
  });
  const ha = dashboards.data?.dashboards;
  return {
    open: review.data?.counts.open ?? null,
    dashboards: ha ? { count: ha.length, cards: ha.reduce((n, d) => n + d.customCards, 0) } : null,
    automations: migration ? homeMigrateHaAutomations(migration) : null,
    owner: people.data?.people.find((p) => p.role === 'owner')?.name ?? null,
  };
}

/** A rule's check and its latest comparisons with Home Assistant (admins, from 2.14). */
export function useHomeRuleCheck(api: HomeAppApi | null, rule: string | null | undefined, enabled = true) {
  return useQuery<RuleCheckDetail>({
    queryKey: homeAppQueryKey('rules.check', { rule: rule ?? '' }),
    queryFn: () => {
      if (!api || !rule) throw unreachable();
      return api.call('rules.check', { rule }) as Promise<RuleCheckDetail>;
    },
    enabled: api !== null && !!rule && enabled,
    retry: retryReadOnce,
    staleTime: 60_000,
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
