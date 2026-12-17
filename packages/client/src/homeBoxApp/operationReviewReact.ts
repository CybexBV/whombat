/**
 * What an automation or scene sends, in React (Home API 2.28, `rules.operations`; the words and views are
 * `operationReview.ts`'s): a review read page after page as the person looks, the reviews of every rule that switches on
 * with one before a group switch, and the calls Bring in left with Home Assistant, a page at a time. A review read in a
 * session that closed or changed meanwhile is dropped, so what the person saw is always from the session that sends.
 * Works in React DOM and React Native.
 */

import type { HomeError, OperationReviewOf, RulesOperationsOutput } from '@whombat/home-api/v2';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { homeRuleBurstView } from '../homeBox/ruleBurst';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import { type HomeAppApi, homeAppError } from './api';
import {
  type HomeImportGapsWhole,
  type HomeOperationReviewWhole,
  type HomeRuleReviewed,
  homeImportGapsMerge,
  homeOperationReviewWhole,
  homeSwitchReviewed,
  IMPORT_GAPS_LIMIT,
  readHomeOperationReview,
} from './operationReview';
import { useHomeRules } from './rulesReact';

/** How a review stands: being read (with the steps so far), read whole, gone, changing all the time, or not read. */
export type HomeOperationReviewState =
  | { state: 'idle' }
  | { state: 'reading'; review: HomeOperationReviewWhole | null; restarted: boolean }
  | { state: 'ready'; review: HomeOperationReviewWhole; restarted: boolean }
  | { state: 'gone' }
  | { state: 'changing' }
  | { state: 'failed'; error: HomeError | null };

const IDLE: HomeOperationReviewState = { state: 'idle' };

const unreachable = (): HomeError => ({ code: 'unreachable', since: new Date().toISOString() });

/** The key a review is read again under: what it is of. */
function ofKey(of: OperationReviewOf | null): string | null {
  if (!of) return null;
  return of.of === 'rule' ? `rule:${of.rule}` : of.of === 'scene' ? `scene:${of.scene}` : `draft:${of.draft}`;
}

/**
 * Whether the reading still belongs to this page (`page`) and to the session it began in (`current`, both). A review
 * read in a session that closed or changed meanwhile is never shown as read.
 */
function liveCheck(
  api: HomeAppApi,
  stopped: { current: boolean },
): { page: () => boolean; current: () => boolean } {
  const session = api.reviewSession?.() ?? null;
  const page = () => !stopped.current;
  return { page, current: () => page() && (session === null || session()) };
}

/** Reads one review into `set`, page after page; a session refusal, or a session that closed, as a state. */
async function readInto(
  api: HomeAppApi,
  of: OperationReviewOf,
  live: { page: () => boolean; current: () => boolean },
  set: (state: HomeOperationReviewState) => void,
  limit?: number,
): Promise<HomeOperationReviewState> {
  const put = (state: HomeOperationReviewState) => {
    if (live.page()) set(state);
  };
  let last: HomeOperationReviewState = { state: 'reading', review: null, restarted: false };
  put(last);
  try {
    const out = await readHomeOperationReview(api, of, {
      ...(limit ? { limit } : {}),
      stillCurrent: live.current,
      onPage: (review, restarted) => {
        last = { state: 'reading', review, restarted };
        put(last);
      },
    });
    if (out.status === 'review') last = { state: 'ready', review: out.review, restarted: out.restarted };
    else if (out.status === 'gone') last = { state: 'gone' };
    else if (out.status === 'changing') last = { state: 'changing' };
    else last = { state: 'failed', error: unreachable() };
  } catch (e) {
    last = { state: 'failed', error: homeAppError(e) ?? (e instanceof HomeBoxV2Error ? e.error : null) };
  }
  put(last);
  return last;
}

/**
 * One review, read whole as soon as `of` names one (a saved rule, a saved scene, or the draft on the screen), and read
 * again when `of` changes or `again` is pressed. `limit` is for a glance that needs only the first page (a scene's
 * approval). Nothing is read without `api` or `of`.
 */
export function useHomeOperationReview(
  api: HomeAppApi | null,
  of: OperationReviewOf | null,
  options: { enabled?: boolean; limit?: number; firstPageOnly?: boolean } = {},
): { review: HomeOperationReviewState; again: () => void } {
  const [state, setState] = useState<HomeOperationReviewState>(IDLE);
  const [nonce, setNonce] = useState(0);
  const key = ofKey(of);
  const enabled = options.enabled ?? true;
  const ofRef = useRef(of);
  ofRef.current = of;
  const limit = options.limit;
  const firstOnly = options.firstPageOnly ?? false;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` stands for `of`, `nonce` reads again.
  useEffect(() => {
    const target = ofRef.current;
    if (!api || !target || !enabled) {
      setState(IDLE);
      return;
    }
    const stopped = { current: false };
    const live = liveCheck(api, stopped);
    if (firstOnly) {
      setState({ state: 'reading', review: null, restarted: false });
      void (async () => {
        try {
          const out = (await api.call('rules.operations', {
            view: 'review',
            of: target,
            limit: limit ?? 1,
          })) as RulesOperationsOutput;
          if (!live.page()) return;
          if (!live.current()) return setState({ state: 'failed', error: unreachable() });
          if (out.status === 'review') {
            const r = out.review;
            setState({ state: 'reading', review: homeOperationReviewWhole(r, r.effects), restarted: false });
          } else setState(out.status === 'refused' && out.why === 'not_found' ? { state: 'gone' } : IDLE);
        } catch (e) {
          if (live.page()) setState({ state: 'failed', error: homeAppError(e) });
        }
      })();
    } else {
      void readInto(api, target, live, setState, limit);
    }
    return () => {
      stopped.current = true;
    };
  }, [api, key, enabled, nonce, limit, firstOnly]);
  const again = useCallback(() => setNonce((n) => n + 1), []);
  return { review: state, again };
}

/* A switch on: the rule and every rule that switches with it ------------------------------------------------------ */

export interface HomeSwitchReviewState {
  /** The rule switched on. */
  main: HomeOperationReviewState;
  /** Every other rule of its group, in the order the review names them, each read after the rule itself. */
  peers: readonly { rule: string; review: HomeOperationReviewState }[];
  /** Reasons a rule cannot switch on even though its individual operations may be valid. */
  burstEffects: ReadonlyMap<string, string>;
  /** What the switch names: set once every list was read whole and each would be accepted. */
  reviewed: HomeRuleReviewed | null;
  /** Still reading: the rule, or one of the others. */
  reading: boolean;
  /** How many of the group's reviews were read whole, and how many there are. */
  read: number;
  total: number;
  again: () => void;
}

/**
 * The reviews a switch on shows (`rule` null: none): the rule's own, then one per other rule that switches on with it
 * (`together`), each read whole. Once all are read and each would be accepted, `reviewed` is what `rules.switch` names:
 * the rule's digest and one `{ rule, reviewed }` per other rule.
 */
export function useHomeSwitchReview(
  api: HomeAppApi | null,
  rule: string | null,
  locale?: string | null,
): HomeSwitchReviewState {
  // Both screens already read every rule for names. Follow the same cache as edits and live updates arrive.
  const rows = useHomeRules(api, { enabled: false }).data?.rules;
  const burstEffects = useMemo(() => {
    const effects = new Map<string, string>();
    for (const row of rows ?? []) {
      if (!row.burst) continue;
      const burst = homeRuleBurstView(row, { locale, may: true });
      if (burst) effects.set(row.rule, [burst.over, burst.effect, burst.repairLine].join(' '));
    }
    return effects;
  }, [rows, locale]);
  const of = useMemo<OperationReviewOf | null>(() => (rule ? { of: 'rule', rule } : null), [rule]);
  const { review: main, again: againMain } = useHomeOperationReview(api, of);
  const [peers, setPeers] = useState<readonly { rule: string; review: HomeOperationReviewState }[]>([]);
  const together = main.state === 'ready' ? main.review.together : null;
  const groupKey = main.state === 'ready' ? `${main.review.digest}:${together?.join(',')}` : null;
  const togetherRef = useRef(together);
  togetherRef.current = together;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `groupKey` stands for the group read.
  useEffect(() => {
    const list = togetherRef.current;
    if (!api || !list || list.length === 0) {
      setPeers([]);
      return;
    }
    const stopped = { current: false };
    const live = liveCheck(api, stopped);
    const states = list.map((r) => ({ rule: r, review: IDLE as HomeOperationReviewState }));
    setPeers(states);
    void (async () => {
      for (let i = 0; i < list.length; i++) {
        if (!live.page()) return;
        const peer = list[i] as string;
        const out = await readInto(api, { of: 'rule', rule: peer }, live, (s) => {
          states[i] = { rule: peer, review: s };
          setPeers([...states]);
        });
        // A group can't switch without each of its rules: stop at the first that can't be read whole.
        if (out.state !== 'ready') return;
      }
    })();
    return () => {
      stopped.current = true;
    };
  }, [api, groupKey]);
  const reviewed = useMemo(() => {
    if (
      main.state !== 'ready' ||
      !rule ||
      burstEffects.has(rule) ||
      peers.some((p) => burstEffects.has(p.rule))
    )
      return null;
    const whole = new Map<string, HomeOperationReviewWhole>();
    for (const p of peers) if (p.review.state === 'ready') whole.set(p.rule, p.review.review);
    if (peers.length !== main.review.together.length) return null;
    return homeSwitchReviewed(main.review, whole);
  }, [main, peers, rule, burstEffects]);
  const total = 1 + (together?.length ?? 0);
  const read = (main.state === 'ready' ? 1 : 0) + peers.filter((p) => p.review.state === 'ready').length;
  const stuck = (s: HomeOperationReviewState) =>
    s.state === 'gone' || s.state === 'changing' || s.state === 'failed';
  const reading =
    main.state !== 'idle' && !stuck(main) && !peers.some((p) => stuck(p.review)) && read < total;
  return { main, peers, burstEffects, reviewed, reading, read, total, again: againMain };
}

/* Bring in's gaps ------------------------------------------------------------------------------------------------- */

export type HomeImportGapsState =
  | { state: 'idle' }
  | { state: 'reading'; gaps: HomeImportGapsWhole | null }
  | { state: 'ready'; gaps: HomeImportGapsWhole }
  /** No Bring in kept a list. */
  | { state: 'none' }
  | { state: 'failed'; error: HomeError | null; gaps: HomeImportGapsWhole | null };

/**
 * The calls the last Bring in left with Home Assistant (`rules.operations`, `view: 'gaps'`): the first page once
 * enabled, the next with `more`. When Bring in ran again meanwhile the list starts over from its first page, and
 * `restarted` says so.
 */
export function useHomeImportGaps(
  api: HomeAppApi | null,
  enabled = true,
): { gaps: HomeImportGapsState; restarted: boolean; more: () => void; again: () => void } {
  const [state, setState] = useState<HomeImportGapsState>({ state: 'idle' });
  const [restarted, setRestarted] = useState(false);
  const [nonce, setNonce] = useState(0);
  const stateRef = useRef(state);
  stateRef.current = state;
  const busy = useRef(false);
  const stopped = useRef({ current: false });

  const read = useCallback(
    async (from: HomeImportGapsWhole | null, startOver: boolean) => {
      if (!api || busy.current) return;
      busy.current = true;
      const live = liveCheck(api, stopped.current);
      setState({ state: 'reading', gaps: from });
      try {
        let had = from;
        // Twice at most: once more from the start when Bring in ran again meanwhile.
        for (let attempt = 0; attempt < 2; attempt++) {
          const out = (await api.call('rules.operations', {
            view: 'gaps',
            ...(had?.next ? { page: had.next } : {}),
            limit: IMPORT_GAPS_LIMIT,
          })) as RulesOperationsOutput;
          if (!live.page()) return;
          if (!live.current()) return setState({ state: 'failed', error: unreachable(), gaps: from });
          if (out.status === 'gaps') {
            if (!out.gaps) return setState({ state: 'none' });
            const merged = homeImportGapsMerge(had, out.gaps);
            if (merged) {
              if (startOver) setRestarted(false);
              return setState({ state: 'ready', gaps: merged });
            }
          } else if (out.status !== 'refused' || out.why !== 'changed') {
            return setState({ state: 'none' });
          }
          had = null;
          setRestarted(true);
        }
        setState({ state: 'failed', error: null, gaps: null });
      } catch (e) {
        if (live.page()) setState({ state: 'failed', error: homeAppError(e), gaps: from });
      } finally {
        busy.current = false;
      }
    },
    [api],
  );

  // biome-ignore lint/correctness/useExhaustiveDependencies: `nonce` reads again from the start.
  useEffect(() => {
    const stop = { current: false };
    stopped.current = stop;
    busy.current = false;
    if (!api || !enabled) {
      setState({ state: 'idle' });
      return;
    }
    void read(null, true);
    return () => {
      stop.current = true;
    };
  }, [api, enabled, nonce, read]);

  const more = useCallback(() => {
    const s = stateRef.current;
    if (s.state === 'ready' && s.gaps.next) void read(s.gaps, false);
  }, [read]);
  const again = useCallback(() => setNonce((n) => n + 1), []);
  return { gaps: state, restarted, more, again };
}
