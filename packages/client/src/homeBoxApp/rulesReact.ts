/**
 * A shared Home box's automations and scenes in React (Home API 2.1; docs/decisions/home.md): the Automations tab reads
 * every page of `rules` so its groups and counts are whole, a rule's page reads the rule and what its runs sent, the
 * switch acts at once and says it is busy until the Home box answers, and a scene button presses with its own request
 * id. The Home box's live messages (`changed` rules or scenes, `rule_ran`) keep these current (`live.ts`). From 2.40 a
 * press of a scene whose player steps ask the person asks first (`mediaScenesReact.ts`).
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  type EventSourceRow,
  eventSourceShownAt,
  type HelperRow,
  type HomeCallInput,
  type HomeCallOutput,
  type HomeError,
  type RuleDetail,
  type RuleRow,
  type RuleRun,
  type RulesHelperRow,
  rulesHelpersAvailable,
  type SceneRow,
} from '@whombat/home-api/v2';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { newControlRequest } from '../homeBox/control';
import { homeSceneApplyInput, type SceneMediaStep } from '../homeBox/mediaScene';
import {
  type HomeRuleEventSource,
  type HomeRuleHelper,
  type HomeRuleWorkshopReach,
  type HomeRuleWorkshopValues,
  homeRuleWorkshopValues,
} from '../homeBox/ruleWorkshopChoices';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import { QUERY_ROOT } from '../query/keys';
import { type HomeAppApi, homeAppError } from './api';
import {
  type HomeSceneAnswer,
  type HomeScenePressOptions,
  type HomeScenePressTarget,
  homeScenePressRead,
  readHomeScenePages,
  useHomeSceneAsk,
} from './mediaScenesReact';
import type { HomeRuleReviewed } from './operationReview';
import { homeAppQueryKey } from './reactBase';
import { dropHomeRule, type HomeRulesAll, patchHomeRule } from './rulesCache';
import { type HomeRuleOwnershipDoubt, homeRuleGroupDoubt, homeRuleSwitchesWith } from './takeOverOwnership';

export * from './mediaScenesReact';
export type { HomeRulesAll } from './rulesCache';
export * from './takeOverOwnership';

/** The most pages the tab reads: a Home box keeps at most 400 rules, 100 a page. */
const MOST_PAGES = 8;

/** Refusals of the Home box are answers: reads try once more only when the session itself failed. */
function retryReadOnce(failureCount: number, error: unknown): boolean {
  return !(error instanceof HomeBoxV2Error) && failureCount < 1;
}

const unreachable = () => new HomeBoxV2Error({ code: 'unreachable', since: new Date().toISOString() });

/** Every rule the Home box runs, or those of one room, read page after page. */
export function useHomeRules(
  api: HomeAppApi | null,
  options: { room?: string | null; enabled?: boolean } = {},
) {
  const room = options.room ?? undefined;
  return useQuery<HomeRulesAll>({
    queryKey: homeAppQueryKey('rules', room ? { room, all: true } : { all: true }),
    queryFn: async () => {
      if (!api) throw unreachable();
      const rules: RuleRow[] = [];
      let total = 0;
      let after: string | undefined;
      for (let page = 0; page < MOST_PAGES; page++) {
        const out = await api.call('rules', {
          ...(room ? { room } : {}),
          ...(after ? { after } : {}),
          limit: 100,
        });
        rules.push(...(out.rules as RuleRow[]));
        total = out.total;
        if (!out.next) break;
        after = out.next;
      }
      return { rules, total };
    },
    enabled: api !== null && (options.enabled ?? true),
    retry: retryReadOnce,
  });
}

/** One rule in full. */
export function useHomeRule(api: HomeAppApi | null, rule: string | null | undefined, enabled = true) {
  return useQuery<RuleDetail>({
    queryKey: homeAppQueryKey('rule', { rule: rule ?? '' }),
    queryFn: async () => {
      if (!api || !rule) throw unreachable();
      return (await api.call('rule', { rule })) as RuleDetail;
    },
    enabled: api !== null && !!rule && enabled,
    retry: retryReadOnce,
  });
}

/** A rule's runs with what each sent: its five newest, or all it keeps (90 days) once the person asks. */
export function useHomeRuleRuns(
  api: HomeAppApi | null,
  rule: string | null | undefined,
  options: { all?: boolean; enabled?: boolean } = {},
) {
  const all = options.all ?? false;
  return useQuery<{ runs: RuleRun[]; more: boolean }>({
    queryKey: homeAppQueryKey('rules.runs', { rule: rule ?? '', all }),
    queryFn: async () => {
      if (!api || !rule) throw unreachable();
      if (!all) {
        const out = await api.call('rules.runs', { rule, limit: 5 });
        return { runs: out.runs as RuleRun[], more: out.next !== null };
      }
      const runs: RuleRun[] = [];
      let after: string | undefined;
      for (let page = 0; page < 40; page++) {
        const out = await api.call('rules.runs', { rule, limit: 50, ...(after ? { after } : {}) });
        runs.push(...(out.runs as RuleRun[]));
        if (!out.next) break;
        after = out.next;
      }
      return { runs, more: false };
    },
    enabled: api !== null && !!rule && (options.enabled ?? true),
    retry: retryReadOnce,
  });
}

/** The scenes of a room, or of the whole home (`room: null`), or every scene (`room` left out). */
export function useHomeScenes(api: HomeAppApi | null, room: string | null | undefined, enabled = true) {
  return useQuery<SceneRow[]>({
    queryKey: homeAppQueryKey('scenes', { room: room === undefined ? '*' : room }),
    queryFn: async () => {
      if (!api) throw unreachable();
      const out = await readHomeScenePages(api, room);
      // The whole home's scenes are those without a room.
      return room === null ? out.filter((s) => s.room === null) : out;
    },
    enabled: api !== null && enabled,
    retry: retryReadOnce,
  });
}

/** From 2.14, a rule that couldn't take over before its check: which one the person switched, and how the check stands. */
export interface HomeRuleCheckNeeded {
  /** The rule switched. */
  asked: string;
  /** The first of its group whose check isn't matched. */
  rule: string;
  state: Extract<HomeError, { code: 'check_needed' }>['state'];
}

/**
 * From 2.28, a switch on waiting for the person to look at what the rule and every rule that switches with it send
 * (`rules.operations`). `approve`: the rule is on already and its approval is given again.
 */
export interface HomeRuleSwitchReview {
  rule: string;
  anyway: boolean;
  approve: boolean;
  /**
   * From 2.45: the owner takes it over though Home Assistant may still run this counterpart; the review says so beside
   * what it sends.
   */
  ownership?: HomeRuleOwnershipDoubt;
}

/**
 * What a Take over anyway says yes to. `check`: taking over before the check is done, or past a hold (`check_needed`).
 * `ownership` (from 2.45): taking over though Home Assistant may still run a counterpart, once Home showed it. Each is
 * its own yes; `true` is `check` alone, as before 2.45.
 */
export interface HomeRuleAnyway {
  check?: boolean;
  ownership?: boolean;
}

/** From 2.45, a Take over anyway waiting for the owner's yes that Home Assistant may still run the counterpart. */
export interface HomeRuleOwnershipNeeded extends HomeRuleOwnershipDoubt {
  /** The rule switched. */
  asked: string;
  /** The person already said yes to taking it over before its check. */
  check: boolean;
}

export interface HomeRuleSwitching {
  /** The rules whose switch waits for the Home box, and which way. */
  pending: ReadonlyMap<string, 'on' | 'off'>;
  /** The rules whose switching on Home Assistant refused: the note stays until the next try. */
  failed: ReadonlySet<string>;
  /** Another refusal (a role, the session), in the Home box's words. */
  error: HomeError | null;
  /** From 2.14: the last switch on was refused until its check matches; null otherwise. */
  checkNeeded: HomeRuleCheckNeeded | null;
  /**
   * Switches a rule (from 2.14 with its whole group). `anyway`: the owner takes it over before its check is done; only
   * said to a Home box at 2.14 or later. From 2.28 switching on first shows what it sends (`review`). From 2.45 a Home
   * box checks `confirmOwnership` separately. The app asks about each outstanding decision
   * (`ownershipNeeded`, or `checkNeeded` for a check the rows show isn't matched) and sends nothing.
   */
  set(rule: string, on: boolean, anyway?: boolean | HomeRuleAnyway): Promise<void>;
  /** Forgets the refusal until the check matches (the person kept checking, or took it over anyway). */
  clearCheckNeeded(): void;
  /**
   * From 2.45: the Take over anyway asking the owner first whether to take it over though Home Assistant may still run
   * the counterpart Home showed; null otherwise.
   */
  ownershipNeeded: HomeRuleOwnershipNeeded | null;
  /** From 2.45: the owner's Take over anyway on a rule whose Take over Home paused: asks first (`ownershipNeeded`). */
  askOwnership(rule: string): void;
  /** Forgets that ask without switching anything. */
  clearOwnershipNeeded(): void;
  /** From 2.28: the switch on the person is looking at; null when none waits. */
  review: HomeRuleSwitchReview | null;
  /** From 2.28: looks at what an automation that is on sends, to approve it again. */
  approve(rule: string): void;
  /**
   * From 2.28: switches the rule under review on, naming what the person saw (its digest and each other rule's). The
   * review closes once it switched; a refusal stays with it (the Home box's error, with why) so the person sees it.
   */
  confirm(reviewed: HomeRuleReviewed): Promise<HomeError | null>;
  /** From 2.28: closes the review without switching anything. */
  cancelReview(): void;
}

export interface HomeRuleSwitchOptions {
  /** The Home box takes reviews (2.28 or later, `homeOperationReviewsSpoken`): switching on shows them first. */
  reviews?: boolean;
  /** The Home box's minor: from 2.45 a Take over anyway also asks about what Home Assistant may still run. */
  minor?: number | null;
}

const RULES_KEY = [QUERY_ROOT, 'homeBox', { call: 'rules' }] as const;

/**
 * The rule and every rule that switches with it as the screens last read them: the newest read of each rule, from the
 * lists and the rule's own page.
 */
function cachedSwitchRows(qc: ReturnType<typeof useQueryClient>, rule: string): RuleRow[] {
  const newest = new Map<string, { row: RuleRow; at: number }>();
  const keep = (row: RuleRow, at: number) => {
    const had = newest.get(row.rule);
    if (!had || had.at < at) newest.set(row.rule, { row, at });
  };
  for (const q of qc.getQueryCache().findAll({ queryKey: RULES_KEY })) {
    const data = q.state.data as HomeRulesAll | undefined;
    for (const row of data?.rules ?? []) keep(row, q.state.dataUpdatedAt);
  }
  const page = qc.getQueryCache().find({ queryKey: homeAppQueryKey('rule', { rule }), exact: true });
  const detail = page?.state.data as RuleDetail | undefined;
  if (detail?.rule === rule) keep(detail, page?.state.dataUpdatedAt ?? 0);
  return homeRuleSwitchesWith(
    [...newest.values()].map((v) => v.row),
    rule,
  );
}

const sameDoubt = (a: HomeRuleOwnershipDoubt, b: HomeRuleOwnershipDoubt) =>
  a.rule === b.rule && a.entity === b.entity && a.why === b.why;

/**
 * The automation's switch: off acts at once; on acts at once below 2.28 and, from 2.28, once the person saw what it
 * sends. On switches Home Assistant's version off first; when Home Assistant refuses, the switch goes back off with its
 * note. Off hands it back.
 */
export function useHomeRuleSwitch(
  api: HomeAppApi | null,
  options: HomeRuleSwitchOptions = {},
): HomeRuleSwitching {
  const qc = useQueryClient();
  const [pending, setPending] = useState<ReadonlyMap<string, 'on' | 'off'>>(new Map());
  const [failed, setFailed] = useState<ReadonlySet<string>>(new Set());
  const [error, setError] = useState<HomeError | null>(null);
  const [checkNeeded, setCheckNeeded] = useState<HomeRuleCheckNeeded | null>(null);
  const [review, setReview] = useState<HomeRuleSwitchReview | null>(null);
  const [ownershipNeeded, setOwnershipNeeded] = useState<HomeRuleOwnershipNeeded | null>(null);
  const apiRef = useRef(api);
  apiRef.current = api;
  const reviews = options.reviews ?? false;
  const reviewsRef = useRef(reviews);
  reviewsRef.current = reviews;
  const minorRef = useRef(options.minor);
  minorRef.current = options.minor;
  // The owner's yes about what Home Assistant may still run, kept while they are asked about the check it would also
  // pass: the next switch alone may use it.
  const ownershipYes = useRef<{ rules: ReadonlySet<string>; doubt: HomeRuleOwnershipDoubt } | null>(null);
  const reviewRef = useRef(review);
  reviewRef.current = review;
  // A reviewed switch on the Home box held back only for its check: Switch on anyway names what the person just saw.
  const heldForCheck = useRef<{ rule: string; reviewed: HomeRuleReviewed } | null>(null);
  const send = useCallback(
    async (
      rule: string,
      on: boolean,
      anyway: boolean,
      reviewed: HomeRuleReviewed | null,
      confirmOwnership = false,
    ): Promise<HomeError | null> => {
      const current = apiRef.current;
      if (!current) {
        const err: HomeError = { code: 'unreachable', since: new Date().toISOString() };
        setError(err);
        return err;
      }
      setError(null);
      setCheckNeeded(null);
      setFailed((f) => {
        if (!f.has(rule)) return f;
        const next = new Set(f);
        next.delete(rule);
        return next;
      });
      setPending((p) => new Map(p).set(rule, on ? 'on' : 'off'));
      try {
        const row = (await current.call('rules.switch', {
          rule,
          on,
          ...(anyway ? { anyway: true } : {}),
          ...(confirmOwnership ? { confirmOwnership: true as const } : {}),
          ...(reviewed ? { reviewed: reviewed.reviewed } : {}),
          ...(reviewed?.together?.length ? { together: [...reviewed.together] } : {}),
        })) as RuleRow;
        patchHomeRule(qc, row);
        return null;
      } catch (e) {
        const err = homeAppError(e) ?? { code: 'unreachable', since: new Date().toISOString() };
        // A refusal of what the person reviewed stays with the review, which says why and reads again.
        if (reviewed && homeOperationRefused(err)) return err;
        if (err.code === 'home_assistant') setFailed((f) => new Set(f).add(rule));
        else if (err.code === 'check_needed') {
          setCheckNeeded({ asked: rule, rule: err.rule, state: err.state });
          if (reviewed) heldForCheck.current = { rule, reviewed };
        } else setError(err);
        return err;
      } finally {
        setPending((p) => {
          const next = new Map(p);
          next.delete(rule);
          return next;
        });
        // A group switches together, and a check may have moved on: every rule's row and page read again.
        void qc.invalidateQueries({ queryKey: [QUERY_ROOT, 'homeBox', { call: 'rules' }] });
        void qc.invalidateQueries({ queryKey: [QUERY_ROOT, 'homeBox', { call: 'rule' }] });
      }
    },
    [qc],
  );
  const set = useCallback(
    async (rule: string, on: boolean, said: boolean | HomeRuleAnyway = false) => {
      const yes: HomeRuleAnyway = said === true ? { check: true } : said || {};
      const kept = ownershipYes.current;
      ownershipYes.current = null;
      const anyway = on && yes.check === true;
      let ownership: HomeRuleOwnershipDoubt | undefined;
      if (on && (yes.check || yes.ownership)) {
        // Keep both decisions distinct even when the owner reviews both on this screen.
        const rows = cachedSwitchRows(qc, rule);
        const doubt = homeRuleGroupDoubt(rows, rule, minorRef.current);
        if (doubt) {
          const owned =
            yes.ownership === true || (!!kept && kept.rules.has(rule) && sameDoubt(kept.doubt, doubt));
          if (!owned) {
            heldForCheck.current = null;
            setError(null);
            setOwnershipNeeded({ asked: rule, check: yes.check === true, ...doubt });
            return;
          }
          const unmatched = yes.check ? undefined : rows.find((r) => r.check && r.check.state !== 'matched');
          const state = unmatched?.check?.state;
          if (unmatched && state && state !== 'matched') {
            heldForCheck.current = null;
            ownershipYes.current = { rules: new Set(rows.map((r) => r.rule)), doubt };
            setError(null);
            setOwnershipNeeded(null);
            setCheckNeeded({ asked: rule, rule: unmatched.rule, state });
            return;
          }
          ownership = doubt;
        }
      }
      setOwnershipNeeded(null);
      const held = heldForCheck.current;
      heldForCheck.current = null;
      // What the person reviewed before didn't say Home Assistant may still run it: that review opens again.
      if (on && reviewsRef.current && anyway && !ownership && held?.rule === rule) {
        // The Home box checks the digest again: what changed since opens the review once more.
        const err = await send(rule, true, true, held.reviewed);
        if (err && homeOperationRefused(err)) setReview({ rule, anyway: true, approve: false });
        return;
      }
      if (on && reviewsRef.current) {
        setError(null);
        setCheckNeeded(null);
        setReview({ rule, anyway, approve: false, ...(ownership ? { ownership } : {}) });
        return;
      }
      await send(rule, on, anyway, null, !!ownership);
    },
    [qc, send],
  );
  const askOwnership = useCallback(
    (rule: string) => {
      const doubt = homeRuleGroupDoubt(cachedSwitchRows(qc, rule), rule, minorRef.current);
      if (!doubt) return;
      setError(null);
      setOwnershipNeeded({ asked: rule, check: false, ...doubt });
    },
    [qc],
  );
  const clearOwnershipNeeded = useCallback(() => setOwnershipNeeded(null), []);
  const approve = useCallback((rule: string) => {
    if (!reviewsRef.current) return;
    setError(null);
    setReview({ rule, anyway: false, approve: true });
  }, []);
  const confirm = useCallback(
    async (reviewed: HomeRuleReviewed) => {
      const asked = reviewRef.current;
      if (!asked) return null;
      const err = await send(asked.rule, true, asked.anyway, reviewed, !!asked.ownership);
      // Closed when it switched, and when the refusal belongs elsewhere (a check, Home Assistant, the session).
      if (!err || !homeOperationRefused(err)) setReview((r) => (r === asked ? null : r));
      return err;
    },
    [send],
  );
  const cancelReview = useCallback(() => setReview(null), []);
  const clearCheckNeeded = useCallback(() => {
    heldForCheck.current = null;
    ownershipYes.current = null;
    setCheckNeeded(null);
  }, []);
  return {
    pending,
    failed,
    error,
    checkNeeded,
    set,
    clearCheckNeeded,
    ownershipNeeded,
    askOwnership,
    clearOwnershipNeeded,
    review,
    approve,
    confirm,
    cancelReview,
  };
}

/** A refusal of what was reviewed: the Home box said why beside the error (2.28), or the review changed. */
function homeOperationRefused(error: HomeError): boolean {
  if (error.code !== 'invalid_input' && error.code !== 'not_controllable' && error.code !== 'expired')
    return false;
  return error.operation !== undefined || error.code === 'expired';
}

/** Deleting a rule: the one thing about automations that asks first (the screen asks; this deletes). */
export function useHomeRuleDelete(api: HomeAppApi | null) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (rule: string) => {
      if (!api) throw unreachable();
      return api.call('rules.delete', { rule });
    },
    onSuccess: (_out, rule) => {
      dropHomeRule(qc, rule);
      void qc.invalidateQueries({ queryKey: [QUERY_ROOT, 'homeBox', { call: 'rules' }] });
    },
  });
}

/** How a press went, for the line under the buttons. */
export type HomeScenePress =
  | { scene: string; state: 'sending' }
  | {
      scene: string;
      state: 'done';
      output: HomeCallOutput<'scenes.apply'>;
      /** From 2.40: the scene's player steps as the press had them, to say each step's outcome. */
      steps?: readonly SceneMediaStep[];
    }
  | { scene: string; state: 'paused' }
  | { scene: string; state: 'failed'; error: HomeError | null };

/**
 * Pressing a scene: `scenes.apply` with a new request id, sent once and never again by itself, also when its answer was
 * lost: Home may have set the scene or not, and a repeat could undo what someone changed since. A lost answer reads the
 * rooms and the players again and says the press didn't go; the person decides. Only the newest press says how it went,
 * and it is kept until the next.
 *
 * From 2.40 (`options.minor`), a press of a scene whose player steps ask the person opens `ask` first; `answer` sends
 * it with their yes, without those steps, or not at all. Pass the scene's row (`apply({ scene, name, row })`) so the
 * question shows what the button shows; a bare id reads the row from the cache. Without `options` a press never asks
 * and never says yes, as below 2.40.
 */
export function useHomeSceneApply(api: HomeAppApi | null, options?: HomeScenePressOptions) {
  const qc = useQueryClient();
  const [press, setPress] = useState<HomeScenePress | null>(null);
  const apiRef = useRef(api);
  apiRef.current = api;
  const minorRef = useRef(options?.minor);
  minorRef.current = options?.minor;
  const asking = useHomeSceneAsk(api, options ?? { minor: null });
  const mounted = useRef(true);
  const presses = useRef(0);
  // Set again on every mount: React's development mode mounts twice, and a press must still say how it went.
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const send = useCallback(
    async (scene: string, confirm: string | null, steps: readonly SceneMediaStep[] | undefined) => {
      const current = apiRef.current;
      const mine = ++presses.current;
      // Only the newest press says how it went: an older press's late answer never covers it.
      const newest = () => mounted.current && presses.current === mine;
      setPress({ scene, state: 'sending' });
      const request = newControlRequest();
      const input = homeSceneApplyInput(scene, request, confirm, minorRef.current);
      try {
        if (!current) throw unreachable();
        const output = (await current.call('scenes.apply', input)) as HomeCallOutput<'scenes.apply'>;
        homeScenePressRead(qc, output);
        if (newest()) setPress({ scene, state: 'done', output, ...(output.media && steps ? { steps } : {}) });
      } catch (e) {
        const err = homeAppError(e);
        // The answer was lost, or the Home box didn't answer: Home may have set the scene or not, so it is never sent
        // again by itself. The rooms and the players read what Home has, and the press says it didn't go.
        if (current && (!err || err.code === 'unreachable')) {
          for (const call of ['room', 'overview'] as const)
            void qc.invalidateQueries({ queryKey: [QUERY_ROOT, 'homeBox', { call }] });
          homeScenePressRead(qc, { media: steps });
        }
        if (!newest()) return;
        if (err?.code === 'paused') setPress({ scene, state: 'paused' });
        else setPress({ scene, state: 'failed', error: err });
      }
    },
    [qc],
  );
  const begin = asking.begin;
  const apply = useCallback(
    async (target: string | HomeScenePressTarget) => {
      const t = typeof target === 'string' ? { scene: target } : target;
      await begin(t.scene, t, (confirm, steps) => send(t.scene, confirm, steps));
    },
    [begin, send],
  );
  const clear = useCallback(() => setPress(null), []);
  return {
    press,
    apply,
    clear,
    /** From 2.40: the question open before a press; null while none is. */
    ask: asking.ask,
    /** From 2.40: the person's answer to `ask`. */
    answer: asking.answer as (a: HomeSceneAnswer) => Promise<void>,
  };
}

/* Making and changing automations and scenes --------------------------------------------------------------------- */

/** How the Home box read the editor's latest form: checking, its draft, or its refusal. */
export type HomeDraftState<D> =
  | { state: 'idle' }
  | { state: 'checking'; draft: D | null }
  | { state: 'ready'; draft: D }
  | { state: 'refused'; error: HomeError | null };

/** How long the editor waits after a change before it asks the Home box again. */
export const HOME_DRAFT_DELAY_MS = 600;

/**
 * The live preview: sends the form as a draft (`rules.draft` or `scenes.draft`) once the person stops changing it for a
 * moment, and only when it differs from what was sent last. An answer to an older form is dropped. `input` null (a
 * half-filled form) sends nothing and forgets the draft, so Save waits for a draft of what is on the screen.
 */
export function useHomeDraft<C extends 'rules.draft' | 'scenes.draft'>(
  api: HomeAppApi | null,
  call: C,
  input: HomeCallInput<C> | null,
  delayMs: number = HOME_DRAFT_DELAY_MS,
): HomeDraftState<HomeCallOutput<C>> {
  const [state, setState] = useState<HomeDraftState<HomeCallOutput<C>>>({ state: 'idle' });
  const key = input ? JSON.stringify(input) : null;
  const latest = useRef<string | null>(null);
  const apiRef = useRef(api);
  apiRef.current = api;
  useEffect(() => {
    latest.current = key;
    if (key === null) {
      setState({ state: 'idle' });
      return;
    }
    setState((s) => ({ state: 'checking', draft: s.state === 'ready' ? s.draft : null }));
    const timer = setTimeout(async () => {
      const current = apiRef.current;
      try {
        if (!current) throw unreachable();
        const draft = (await current.call(call, JSON.parse(key))) as HomeCallOutput<C>;
        if (latest.current === key) setState({ state: 'ready', draft });
      } catch (e) {
        if (latest.current === key) setState({ state: 'refused', error: homeAppError(e) });
      }
    }, delayMs);
    return () => clearTimeout(timer);
  }, [call, key, delayMs]);
  return state;
}

/* Helpers and events in the automation editor (2.21) ------------------------------------------------------------ */

/** The most pages the editor reads: helpers come 50 a page (a Home box keeps 128), event sources 32 a page. */
const HELPER_PAGES = 4;
const SOURCE_PAGES = 16;

/** Every page of 2.29's helpers (`rules.helpers`), which has counters and numbers without a unit too. */
async function readRulesHelperPages(api: HomeAppApi, most: number): Promise<RulesHelperRow[]> {
  const rows: RulesHelperRow[] = [];
  let after: string | undefined;
  for (let page = 0; page < most; page++) {
    const out = await api.call('rules.helpers', { action: 'helpers', ...(after ? { after } : {}) });
    if (out.status !== 'helpers') throw new Error(`rules.helpers helpers answered ${out.status}`);
    rows.push(...out.helpers);
    if (!out.next || out.next === after) break;
    after = out.next;
  }
  return rows;
}

/** Every page of the workshop's helpers or sources, read one after the other. */
async function readWorkshopPages<A extends 'helpers' | 'sources'>(
  api: HomeAppApi,
  action: A,
  most: number,
): Promise<A extends 'helpers' ? HelperRow[] : EventSourceRow[]> {
  const rows: unknown[] = [];
  let after: string | undefined;
  for (let page = 0; page < most; page++) {
    const out = await api.call('rules.workshop', { action, ...(after ? { after } : {}) });
    if (out.status === 'helpers' && action === 'helpers') rows.push(...out.helpers);
    else if (out.status === 'sources' && action === 'sources') rows.push(...out.sources);
    else throw new Error(`rules.workshop ${action} answered ${out.status}`);
    // A cursor that doesn't move would read the same page again.
    if (!out.next || out.next === after) break;
    after = out.next;
  }
  return rows as A extends 'helpers' ? HelperRow[] : EventSourceRow[];
}

/**
 * The helpers and event sources the automation editor offers (`rules.workshop`), every page, while `reach` is `read`:
 * an owner or admin, live on the home network or the box's own Link, at 2.21 or later (`homeRuleWorkshopReach`).
 * From 2.29 (`minor`) the helpers come from `rules.helpers`, so a counter and a number without a unit are choices too.
 * While the session is away for a moment (`keep`) what was read stays; elsewhere (`none`) there is none. Only names,
 * value ids and shapes are kept, never a helper's text or a source's payload, keyed by who reads them (`scope`).
 */
export function useHomeRuleWorkshopValues(
  api: HomeAppApi | null,
  at: { reach: HomeRuleWorkshopReach; scope: string | null; minor?: number | null },
): HomeRuleWorkshopValues | null {
  const read = api !== null && at.reach === 'read' && !!at.scope;
  const scope = at.scope ?? '';
  const every = rulesHelpersAvailable(at.minor ?? 0);
  const helpers = useQuery<readonly HomeRuleHelper[]>({
    queryKey: homeAppQueryKey(every ? 'rules.helpers' : 'rules.workshop', { editor: 'helpers', scope }),
    queryFn: async () => {
      if (!api) throw unreachable();
      const rows = every
        ? await readRulesHelperPages(api, HELPER_PAGES)
        : await readWorkshopPages(api, 'helpers', HELPER_PAGES);
      return homeRuleWorkshopValues(rows, []).helpers;
    },
    enabled: read,
    retry: retryReadOnce,
  });
  const sources = useQuery<readonly HomeRuleEventSource[]>({
    queryKey: homeAppQueryKey('rules.workshop', { editor: 'sources', scope }),
    queryFn: async () => {
      if (!api) throw unreachable();
      // A camera row only at the minor that knows it (2.31), as the workshop's own card shows it.
      const rows = (await readWorkshopPages(api, 'sources', SOURCE_PAGES)).filter((s) =>
        eventSourceShownAt(s.kind, at.minor ?? 0),
      );
      return homeRuleWorkshopValues([], rows).sources;
    },
    enabled: read,
    retry: retryReadOnce,
  });
  const shown = at.reach !== 'none' && !!at.scope;
  return useMemo(
    () =>
      shown && (helpers.data || sources.data)
        ? { helpers: helpers.data ?? [], sources: sources.data ?? [] }
        : null,
    [shown, helpers.data, sources.data],
  );
}

/**
 * What a save sends: the draft, and from 2.28 the digest of its review when the person saw it whole (only to a Home box
 * that takes reviews, `homeOperationReviewsSpoken`).
 */
export type HomeDraftSave = string | { draft: string; reviewed?: string | null };

function saveInput(input: HomeDraftSave): { draft: string; reviewed?: string } {
  if (typeof input === 'string') return { draft: input };
  return input.reviewed ? { draft: input.draft, reviewed: input.reviewed } : { draft: input.draft };
}

/** Saving a draft the person sees: a new rule arrives off, a changed one keeps its switch. */
export function useHomeRuleSave(api: HomeAppApi | null) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: HomeDraftSave) => {
      if (!api) throw unreachable();
      return (await api.call('rules.save', saveInput(input))) as HomeCallOutput<'rules.save'>;
    },
    onSuccess: (detail) => {
      qc.setQueryData(homeAppQueryKey('rule', { rule: detail.rule }), detail);
      for (const call of ['rules', 'rules.runs', 'scenes'] as const)
        void qc.invalidateQueries({ queryKey: [QUERY_ROOT, 'homeBox', { call }] });
    },
  });
}

/**
 * What a scene change reads again: the scenes, the rooms' buttons, the automations that apply them, and from 2.40 the
 * reviews of player steps, since changed steps are reviewed again.
 */
function scenesChanged(qc: ReturnType<typeof useQueryClient>) {
  for (const call of ['scenes', 'room', 'rules', 'rule', 'media.review'] as const)
    void qc.invalidateQueries({ queryKey: [QUERY_ROOT, 'homeBox', { call }] });
}

/** Saving a scene's draft: it works this way from the next press. */
export function useHomeSceneSave(api: HomeAppApi | null) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: HomeDraftSave) => {
      if (!api) throw unreachable();
      return (await api.call('scenes.save', saveInput(input))) as HomeCallOutput<'scenes.save'>;
    },
    onSuccess: () => scenesChanged(qc),
  });
}

/** Deleting a scene (the editor asks first); the automations that applied it say so. */
export function useHomeSceneDelete(api: HomeAppApi | null) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (scene: string) => {
      if (!api) throw unreachable();
      return api.call('scenes.delete', { scene });
    },
    onSuccess: () => scenesChanged(qc),
  });
}
