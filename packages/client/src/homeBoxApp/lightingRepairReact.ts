/**
 * Lighting routines in React (Home API 2.32, `rules.lighting`; the words and views are `lightingRepair.ts`'s): a
 * routine read and checked against the home, the person's choices of other equipment, a repair checked by the Home box
 * and by the app, its review read whole, and Save naming that review. Two routines compared, and Bring in's lights on
 * movement a page at a time. Works in React DOM and React Native.
 *
 * Everything is bound to the session it was read in: when that session closes or changes (another person, role or
 * route, another Home box), what was read is dropped and the person checks again, so nothing seen in one session is
 * saved in another. A repair never saves or switches by itself: only Save does, and only with the review the person
 * read whole. The rule keeps its switch.
 */

import type {
  LightingImports,
  LightingReplace,
  LightingRoutine,
  OperationReviewOf,
  RuleDetail,
  RulesLightingOutput,
} from '@whombat/home-api/v2';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { type HomeAppApi, homeAppError } from './api';
import {
  type HomeLightingFailure,
  type HomeLightingNotice,
  type HomeLightingNotLighting,
  type HomeLightingRepairOutput,
  homeLightingDraftProblem,
  homeLightingFailure,
  homeLightingImportsMerge,
  homeLightingKeepPicks,
  homeLightingReplace,
  homeLightingReplaceable,
} from './lightingRepair';
import { homeOperationLookAgain, homeOperationRefusal } from './operationReview';
import { type HomeOperationReviewState, useHomeOperationReview } from './operationReviewReact';
import { useHomeRuleSave } from './rulesReact';

export type HomeLightingPhase =
  | 'idle'
  | 'reading'
  | 'routine'
  | 'not_lighting'
  | 'checking'
  | 'draft'
  | 'saving'
  | 'failed';

interface State {
  phase: HomeLightingPhase;
  routine: LightingRoutine | null;
  gaps: HomeLightingNotLighting | null;
  picks: ReadonlyMap<string, string>;
  repair: HomeLightingRepairOutput | null;
  notice: HomeLightingNotice | null;
  failure: HomeLightingFailure | null;
  /** The switch the rule kept when the last repair was saved. */
  saved: 'on' | 'off' | null;
}

const EMPTY: State = {
  phase: 'idle',
  routine: null,
  gaps: null,
  picks: new Map(),
  repair: null,
  notice: null,
  failure: null,
  saved: null,
};

/** How often a routine on the screen checks that its session is still the one it was read in. */
const SESSION_CHECK_MS = 1000;

/** The name the Home box gave a value it offered, for a refusal that names it; null for one of the routine's own. */
function offeredName(routine: LightingRoutine, value: string | null): string | null {
  if (!value) return null;
  for (const x of homeLightingReplaceable(routine)) {
    const c = x.choices.find((choice) => choice.value === value);
    if (c) return c.name;
  }
  return null;
}

/** A session check: the one a read began in, or always current where the app can't tell (a stand-in). */
function sessionOf(app: HomeAppApi): (() => boolean) | null {
  if (!app.reviewSession) return () => true;
  return app.reviewSession();
}

/**
 * One rule's lighting check and repair, read once `enabled` (an owner or admin, a Home box at 2.32 or later). Reading
 * again keeps the picks that still hold. Nothing is read without `app`.
 */
export function useHomeLightingRepair(app: HomeAppApi | null, rule: string, enabled = true) {
  const [s, set] = useState<State>(EMPTY);
  const live = useRef(s);
  const turn = useRef(0);
  const session = useRef<(() => boolean) | null>(null);
  const saver = useHomeRuleSave(app);
  const put = useCallback((next: State) => {
    live.current = next;
    set(next);
  }, []);

  const fail = useCallback(
    (failure: HomeLightingFailure) => {
      turn.current++;
      session.current = null;
      put({ ...EMPTY, phase: 'failed', failure });
    },
    [put],
  );

  /** Whether the answer to read `id` still belongs on the screen: the same read, in the same session. */
  const current = useCallback(
    (id: number) => {
      if (id !== turn.current) return false;
      if (session.current?.()) return true;
      fail('session');
      return false;
    },
    [fail],
  );

  const read = useCallback(
    async (extra: Partial<Pick<State, 'notice' | 'saved' | 'picks'>> = {}) => {
      if (!app) return;
      const id = ++turn.current;
      session.current = sessionOf(app);
      if (!session.current) return fail('offline');
      const was = live.current;
      put({ ...was, phase: 'reading', repair: null, failure: null, notice: null, saved: null, ...extra });
      try {
        const out: RulesLightingOutput = await app.call('rules.lighting', { action: 'routine', rule });
        if (!current(id)) return;
        const now = live.current;
        if (out.status === 'routine') {
          if (out.routine.rule !== rule) return fail('failed');
          put({
            ...now,
            phase: 'routine',
            routine: out.routine,
            gaps: null,
            picks: homeLightingKeepPicks(out.routine, now.picks),
          });
        } else if (out.status === 'not_lighting') {
          put({ ...now, phase: 'not_lighting', routine: null, gaps: out, picks: new Map() });
        } else fail(out.status === 'refused' && out.why === 'not_found' ? 'gone' : 'failed');
      } catch (e) {
        if (id === turn.current) fail(homeLightingFailure(homeAppError(e)));
      }
    },
    [app, rule, put, fail, current],
  );

  // A new session, Home box or rule starts over; leaving drops everything read.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the session, the rule and `enabled` define what is read.
  useEffect(() => {
    turn.current++;
    session.current = null;
    put(EMPTY);
    if (app && enabled) void read();
    return () => {
      turn.current++;
      session.current = null;
    };
  }, [app, rule, enabled]);

  // A session that closes or changes while the routine is on the screen drops it, and any draft with it.
  useEffect(() => {
    if (s.phase === 'idle' || s.phase === 'failed' || s.phase === 'reading') return;
    const clock = setInterval(() => {
      if (session.current && !session.current()) fail('session');
    }, SESSION_CHECK_MS);
    return () => clearInterval(clock);
  }, [s.phase, fail]);

  const pick = useCallback(
    (value: string, to: string | null) => {
      const now = live.current;
      if (now.phase !== 'routine' || !now.routine) return;
      const offered = homeLightingReplaceable(now.routine).find((x) => x.value === value);
      if (!offered || (to !== null && !offered.choices.some((c) => c.value === to))) return;
      const picks = new Map(now.picks);
      if (to === null) picks.delete(value);
      else picks.set(value, to);
      put({ ...now, picks, notice: null, saved: null });
    },
    [put],
  );

  const replace = useMemo(
    () => (s.phase === 'routine' && s.routine ? homeLightingReplace(s.routine, s.picks) : null),
    [s.phase, s.routine, s.picks],
  );

  const check = useCallback(async () => {
    const now = live.current;
    if (!app || now.phase !== 'routine' || !now.routine) return;
    const asked: LightingReplace[] | null = homeLightingReplace(now.routine, now.picks);
    if (!asked) return;
    const id = ++turn.current;
    if (!current(id)) return;
    const routine = now.routine;
    put({ ...now, phase: 'checking', notice: null, saved: null });
    try {
      const detail = (await app.call('rule', { rule })) as RuleDetail;
      if (!current(id)) return;
      const out = await app.call('rules.lighting', {
        action: 'repair',
        rule,
        seen: routine.digest,
        replace: asked,
      });
      if (!current(id)) return;
      if (out.status === 'repair') {
        let problem = homeLightingDraftProblem(out, { rule, replace: asked }, detail);
        if (problem && problem !== 'rule' && problem !== 'replaced') {
          // The rule may have changed between reading it and the repair: read it once more before refusing.
          const again = (await app.call('rule', { rule })) as RuleDetail;
          if (!current(id)) return;
          problem = homeLightingDraftProblem(out, { rule, replace: asked }, again);
        }
        if (problem) return put({ ...live.current, phase: 'routine', notice: { code: 'mismatch' } });
        return put({ ...live.current, phase: 'draft', repair: out });
      }
      if (out.status === 'refused') {
        if (out.why === 'not_found') return fail('gone');
        if (out.why === 'not_editable')
          return put({ ...live.current, phase: 'routine', notice: { code: 'not_editable' } });
        if (out.why === 'changed') return void read({ notice: { code: 'changed' } });
        if (out.why === 'not_in_routine' || out.why === 'in_use' || out.why === 'not_candidate') {
          const name = offeredName(routine, out.value);
          const picks = new Map(
            [...live.current.picks].filter(([from, to]) => from !== out.value && to !== out.value),
          );
          return void read({ notice: { code: out.why, value: out.value, name }, picks });
        }
        return fail('failed');
      }
      if (out.status === 'not_lighting')
        return put({ ...live.current, phase: 'not_lighting', routine: null, gaps: out, picks: new Map() });
      fail('failed');
    } catch (e) {
      if (id === turn.current) fail(homeLightingFailure(homeAppError(e)));
    }
  }, [app, rule, put, fail, current, read]);

  const back = useCallback(() => {
    const now = live.current;
    if (now.phase !== 'draft') return;
    turn.current++;
    put({ ...now, phase: 'routine', repair: null, notice: null });
  }, [put]);

  // The draft's review, read whole: Save names it, and only once every step was read and Home would accept it.
  const draftId = s.repair && (s.phase === 'draft' || s.phase === 'saving') ? s.repair.draft.draft : null;
  const of = useMemo<OperationReviewOf | null>(
    () => (draftId ? { of: 'draft', draft: draftId } : null),
    [draftId],
  );
  const { review, again: reviewAgain } = useHomeOperationReview(app, of);
  const reviewed =
    review.state === 'ready' &&
    review.review.of.of === 'draft' &&
    review.review.of.draft === draftId &&
    review.review.accepts &&
    review.review.effects.length === review.review.counts.effects
      ? review.review.digest
      : null;

  const save = useCallback(async () => {
    const now = live.current;
    if (!app || now.phase !== 'draft' || !now.repair || !reviewed) return;
    const id = ++turn.current;
    if (!current(id)) return;
    if (Date.parse(now.repair.draft.until) <= Date.now()) return void read({ notice: { code: 'expired' } });
    const repair = now.repair;
    put({ ...now, phase: 'saving', notice: null });
    try {
      const saved = await saver.mutateAsync({ draft: repair.draft.draft, reviewed });
      // A save that went through is said even when the page moved on: read the routine again for what it is now.
      if (id !== turn.current) return;
      const kept = saved.on === (repair.draft.willBe === 'on');
      void read({
        saved: saved.on ? 'on' : 'off',
        notice: kept ? null : { code: 'switchChanged' },
        picks: new Map(),
      });
    } catch (e) {
      if (id !== turn.current) return;
      const error = homeAppError(e);
      const back = { ...live.current, phase: 'draft' as const };
      if (error && homeOperationLookAgain(error)) {
        reviewAgain();
        return put({ ...back, notice: { code: 'refusal', error } });
      }
      if (error && homeOperationRefusal(error)) return put({ ...back, notice: { code: 'refusal', error } });
      if (error?.code === 'not_allowed' || error?.code === 'only_owner' || error?.code === 'removed')
        return fail('notAllowed');
      if (error?.code === 'expired' || error?.code === 'not_found')
        return void read({ notice: { code: 'expired' } });
      // Whether a save that got no answer went through isn't known: the person checks again, from what is there now.
      if (!error || error.code === 'unreachable')
        return put({ ...live.current, phase: 'routine', repair: null, notice: { code: 'saveUnsure' } });
      put({ ...back, notice: { code: 'saveFailed' } });
    }
  }, [app, reviewed, put, fail, current, read, saver, reviewAgain]);

  return {
    phase: s.phase,
    routine: s.routine,
    gaps: s.gaps,
    picks: s.picks,
    repair: s.repair,
    notice: s.notice,
    failure: s.failure,
    saved: s.saved,
    /** What a check would ask for; null until something valid is picked. */
    replace,
    canCheck: s.phase === 'routine' && replace !== null,
    review,
    reviewAgain,
    reviewed,
    canSave: s.phase === 'draft' && reviewed !== null,
    read: () => void read(),
    pick,
    check: () => void check(),
    back,
    save: () => void save(),
  };
}

export type HomeLightingRepair = ReturnType<typeof useHomeLightingRepair>;
export type { HomeOperationReviewState };

/* Two routines compared ------------------------------------------------------------------------------------------- */

export type HomeLightingCompareState =
  | { state: 'idle' }
  | { state: 'comparing'; other: string }
  | { state: 'same' | 'differs'; other: string; differences: readonly string[] }
  | { state: 'not_lighting'; other: string; rule: string }
  | { state: 'gone'; other: string }
  | { state: 'failed'; other: string; failure: HomeLightingFailure };

/** This rule compared with another, read when asked; an answer from a session that changed meanwhile is dropped. */
export function useHomeLightingCompare(app: HomeAppApi | null, rule: string) {
  const [state, setState] = useState<HomeLightingCompareState>({ state: 'idle' });
  const turn = useRef(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new session or rule forgets the last comparison.
  useEffect(() => {
    turn.current++;
    setState({ state: 'idle' });
  }, [app, rule]);
  const compare = useCallback(
    async (other: string) => {
      if (!app || !other || other === rule) return;
      const id = ++turn.current;
      const valid = sessionOf(app);
      if (!valid) return setState({ state: 'failed', other, failure: 'offline' });
      setState({ state: 'comparing', other });
      try {
        const out = await app.call('rules.lighting', { action: 'compare', a: other, b: rule });
        if (id !== turn.current) return;
        if (!valid()) return setState({ state: 'failed', other, failure: 'session' });
        if (out.status === 'compare' && out.a === other && out.b === rule)
          setState({ state: out.same ? 'same' : 'differs', other, differences: out.differences });
        else if (out.status === 'not_lighting') setState({ state: 'not_lighting', other, rule: out.rule });
        else if (out.status === 'refused' && out.why === 'not_found') setState({ state: 'gone', other });
        else if (out.status === 'refused' && out.why === 'not_lighting')
          setState({ state: 'not_lighting', other, rule: out.rule ?? other });
        else setState({ state: 'failed', other, failure: 'failed' });
      } catch (e) {
        if (id === turn.current)
          setState({ state: 'failed', other, failure: homeLightingFailure(homeAppError(e)) });
      }
    },
    [app, rule],
  );
  const reset = useCallback(() => {
    turn.current++;
    setState({ state: 'idle' });
  }, []);
  return { compare: (other: string) => void compare(other), reset, state };
}

/* Bring in's lights on movement ----------------------------------------------------------------------------------- */

export type HomeLightingImportsState =
  | { state: 'idle' }
  | { state: 'reading'; imports: LightingImports | null }
  | { state: 'ready'; imports: LightingImports }
  /** No Bring in read any lights on movement. */
  | { state: 'none' }
  | { state: 'failed'; failure: HomeLightingFailure; imports: LightingImports | null };

/**
 * What the last Bring in did with Home Assistant's lights on movement (`imports`): the first page once enabled, the
 * next with `more`. When Bring in ran again meanwhile the list starts over from its first page, and `restarted` says so.
 */
export function useHomeLightingImports(app: HomeAppApi | null, enabled = true) {
  const [state, setState] = useState<HomeLightingImportsState>({ state: 'idle' });
  const [restarted, setRestarted] = useState(false);
  const [nonce, setNonce] = useState(0);
  const stateRef = useRef(state);
  stateRef.current = state;
  const turn = useRef(0);

  const read = useCallback(
    async (from: LightingImports | null) => {
      if (!app) return;
      const id = ++turn.current;
      const valid = sessionOf(app);
      if (!valid) return setState({ state: 'failed', failure: 'offline', imports: from });
      setState({ state: 'reading', imports: from });
      try {
        let had = from;
        // Twice at most: once more from the start when Bring in ran again meanwhile.
        for (let attempt = 0; attempt < 2; attempt++) {
          const out = await app.call('rules.lighting', {
            action: 'imports',
            ...(had?.next ? { after: had.next } : {}),
          });
          if (id !== turn.current) return;
          if (!valid()) return setState({ state: 'failed', failure: 'session', imports: null });
          if (out.status === 'imports') {
            if (!out.imports) return setState({ state: 'none' });
            const merged = homeLightingImportsMerge(had, out.imports);
            if (merged) return setState({ state: 'ready', imports: merged });
          } else if (out.status !== 'refused' || out.why !== 'not_found') {
            return setState({ state: 'failed', failure: 'failed', imports: from });
          }
          // Bring in ran again, or the page's cursor is gone: start over.
          had = null;
          setRestarted(true);
        }
        setState({ state: 'failed', failure: 'failed', imports: null });
      } catch (e) {
        if (id === turn.current)
          setState({ state: 'failed', failure: homeLightingFailure(homeAppError(e)), imports: from });
      }
    },
    [app],
  );

  // biome-ignore lint/correctness/useExhaustiveDependencies: `nonce` reads again from the start.
  useEffect(() => {
    setRestarted(false);
    if (!app || !enabled) {
      turn.current++;
      setState({ state: 'idle' });
      return;
    }
    void read(null);
    return () => {
      turn.current++;
    };
  }, [app, enabled, nonce, read]);

  const more = useCallback(() => {
    const now = stateRef.current;
    if (now.state === 'ready' && now.imports.next) void read(now.imports);
  }, [read]);
  const again = useCallback(() => setNonce((n) => n + 1), []);
  return { imports: state, restarted, more, again };
}
