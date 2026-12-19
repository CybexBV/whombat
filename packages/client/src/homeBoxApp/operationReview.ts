/**
 * What an automation or scene sends, in the apps (Home API 2.28, `rules.operations`,
 * `docs/contracts/home-operation-reviews.md`): reading a review page after page, its steps in order with what Home
 * checks for each, the approval it holds and the one a save or switch would give, scenes that can't run whole, why a
 * save or switch was refused, and the calls Bring in left with Home Assistant. Pure and shared by the web and the phone;
 * `operationReviewReact.ts` reads.
 *
 * Owners and admins ask, in their own session, by any route; a member's app never does. A review names the digest the
 * person saw only once every page of it was read, and only to a Home box at 2.28 or later (`homeBoxTakesReviews`).
 * Nothing here shows a value an operation would set, a message or a Home Assistant id.
 */

import {
  type HeldOperationGrant,
  HOME_OPERATION_REVIEWS_MINOR,
  type HomeApiVersion,
  type HomeError,
  type HomeRole,
  homeBoxTakesReviews,
  IMPORT_GAPS_PAGE_MAX,
  type ImportOperationCounts,
  type ImportOperationGap,
  type ImportOperationGaps,
  OPERATION_EFFECTS_MAX,
  OPERATION_PAGE_MAX,
  type OperationCounts,
  type OperationEffect,
  type OperationGrant,
  type OperationGuard,
  type OperationIssue,
  type OperationPartialScene,
  type OperationRange,
  type OperationRefusal,
  type OperationReview,
  type OperationReviewOf,
  type OperationTerms,
  type RulesOperationsOutput,
} from '@whombat/home-api/v2';
import { formatHomeNumber } from '../homeBox/format';
import { formatHomeCount, homeList } from '../homeBox/views';
import type { HomeViewOptions } from '../homeBox/when';
import { clientTree } from '../i18n/catalog';
import { HOME_OPERATION_WORDS } from '../i18n/messages/homeOperations';
import type { HomeAppApi } from './api';
import { homeMoveInWhen } from './homeMove';
import { fillWords } from './words';

// The contract's shapes the screens draw, so an app needs no dependency of its own on the contract.
export type {
  HeldOperationGrant,
  ImportOperationCounts,
  ImportOperationGap,
  ImportOperationGaps,
  OperationEffect,
  OperationGrant,
  OperationRefusal,
  OperationReview,
  OperationReviewOf,
} from '@whombat/home-api/v2';
export { HOME_OPERATION_REVIEWS_MINOR, homeBoxTakesReviews };

/** The words of reviews, approvals and Bring in's gaps, in the page's language. */
export function homeOperationWords(locale?: string | null) {
  return clientTree(locale, HOME_OPERATION_WORDS);
}
export type HomeOperationWords = ReturnType<typeof homeOperationWords>;

type Vars = Record<string, string | number>;
const fill = (text: string, vars: Vars) =>
  fillWords(text, Object.fromEntries(Object.entries(vars).map(([k, v]) => [k, String(v)])));
const words = (o: HomeViewOptions) => homeOperationWords(o.locale);
const count = (n: number, o: HomeViewOptions) => formatHomeCount(n, o.locale);

/* Who asks, and when ---------------------------------------------------------------------------------------------- */

/** Whether a Home box reviews operations: Home API 2 from the minor that brought them. */
export function homeOperationReviewsSpoken(
  api: Pick<HomeApiVersion, 'major' | 'minor'> | null | undefined,
): boolean {
  return !!api && homeBoxTakesReviews({ major: api.major, minor: api.minor });
}

/** Whether this role reads reviews and gaps: owners and admins, who save and switch. A member's app never asks. */
export function homeOperationReviewsMay(role: HomeRole | null | undefined): boolean {
  return role === 'owner' || role === 'admin';
}

/* Reading a review ------------------------------------------------------------------------------------------------ */

/** A review with every page read so far: the latest page's account of the whole list, and its steps in order. */
export interface HomeOperationReviewWhole {
  of: OperationReviewOf;
  /** The other saved rules that switch on with this one; empty when it switches alone. */
  together: readonly string[];
  at: string;
  catalogue: number;
  digest: string;
  complete: boolean;
  accepts: boolean;
  counts: OperationCounts;
  partialScenes: readonly OperationPartialScene[];
  partialScenesMore: number;
  held: HeldOperationGrant | null;
  grant: OperationGrant | null;
  effects: readonly OperationEffect[];
}

/** Whether every step of the review has been read: only then may a save or switch name it. */
export function homeOperationReviewRead(review: HomeOperationReviewWhole): boolean {
  return review.effects.length === review.counts.effects;
}

export type HomeOperationRead =
  | { status: 'review'; review: HomeOperationReviewWhole; restarted: boolean }
  /** The rule, scene or draft is gone, or not this Home box's. */
  | { status: 'gone' }
  /** It kept changing while it was read, so no whole list could be read. */
  | { status: 'changing' }
  /** The page asking for it went away, or the session it was read in closed. */
  | { status: 'stopped' };

export interface HomeOperationReadOptions {
  /** Steps a page asks for; the most a page holds unless said. */
  limit?: number;
  /** After every page: the list so far, and whether it started again because the review changed. */
  onPage?: (review: HomeOperationReviewWhole, restarted: boolean) => void;
  /** False once the reading should stop: the page closed, or the session it began in closed or changed. */
  stillCurrent?: () => boolean;
  /** How often it starts again when the review changes while it is read. */
  restarts?: number;
}

/** A page's account of the whole review, with the steps read so far. */
export function homeOperationReviewWhole(
  page: OperationReview,
  effects: readonly OperationEffect[],
): HomeOperationReviewWhole {
  return {
    of: page.of,
    together: page.together ?? [],
    at: page.at,
    catalogue: page.catalogue,
    digest: page.digest,
    complete: page.complete,
    accepts: page.accepts,
    counts: page.counts,
    partialScenes: page.partialScenes,
    partialScenesMore: page.partialScenesMore,
    held: page.held,
    grant: page.grant,
    effects,
  };
}

/** The same review, by what it is of. */
function sameOf(a: OperationReviewOf, b: OperationReviewOf): boolean {
  if (a.of !== b.of) return false;
  if (a.of === 'rule') return a.rule === (b as typeof a).rule;
  if (a.of === 'scene') return a.scene === (b as typeof a).scene;
  return a.draft === (b as typeof a).draft;
}

/**
 * Reads a whole review, page after page (`next`), from its first page. When it changes meanwhile (`refused
 * changed`, or a page bound to another digest) it starts again, a few times at most. A refusal of the Home box itself
 * (the session, a role) is thrown, as every call's is.
 */
export async function readHomeOperationReview(
  api: Pick<HomeAppApi, 'call'>,
  of: OperationReviewOf,
  options: HomeOperationReadOptions = {},
): Promise<HomeOperationRead> {
  const limit = Math.max(1, Math.min(options.limit ?? OPERATION_PAGE_MAX, OPERATION_PAGE_MAX));
  const most = Math.ceil(OPERATION_EFFECTS_MAX / limit) + 1;
  const current = options.stillCurrent ?? (() => true);
  let restarted = false;
  for (let attempt = 0; attempt <= (options.restarts ?? 3); attempt++) {
    let first: OperationReview | null = null;
    let effects: OperationEffect[] = [];
    let changed = false;
    for (let n = 0; n < most; n++) {
      if (!current()) return { status: 'stopped' };
      const page: OperationReview | null = first;
      const out = (await api.call('rules.operations', {
        view: 'review',
        of,
        ...(page ? { page: { digest: page.digest, from: effects.length } } : {}),
        limit,
      })) as RulesOperationsOutput;
      if (!current()) return { status: 'stopped' };
      if (out.status === 'refused') {
        if (out.why === 'not_found') return { status: 'gone' };
        changed = true;
        break;
      }
      if (out.status !== 'review') throw new Error(`rules.operations answered ${out.status}`);
      const got = out.review;
      // A page of another review, or one that doesn't go on from what was read, is a list that changed.
      if (
        !sameOf(got.of, of) ||
        got.from !== effects.length ||
        (first !== null && got.digest !== first.digest)
      ) {
        changed = true;
        break;
      }
      first ??= got;
      effects = [...effects, ...got.effects];
      const whole = homeOperationReviewWhole(got, effects);
      options.onPage?.(whole, restarted);
      if (!got.next) return { status: 'review', review: whole, restarted };
    }
    if (!changed) return { status: 'changing' };
    restarted = true;
  }
  return { status: 'changing' };
}

/** What a save or switch names when the person saw a review: its digest, and each other rule's for a group. */
export interface HomeRuleReviewed {
  reviewed: string;
  together?: readonly { rule: string; reviewed: string }[];
}

/**
 * The digests a switch on names for a rule and the rules that switch with it, once every list was read whole and each
 * would be accepted; null otherwise, so nothing is switched on that the person didn't see whole. Each other rule of the
 * group must have been reviewed, exactly once.
 */
export function homeSwitchReviewed(
  main: HomeOperationReviewWhole,
  peers: ReadonlyMap<string, HomeOperationReviewWhole>,
): HomeRuleReviewed | null {
  if (main.of.of !== 'rule' || !main.accepts || !homeOperationReviewRead(main)) return null;
  const together: { rule: string; reviewed: string }[] = [];
  for (const rule of main.together) {
    const peer = peers.get(rule);
    if (peer?.of.of !== 'rule' || peer.of.rule !== rule) return null;
    if (!peer.accepts || !homeOperationReviewRead(peer)) return null;
    together.push({ rule, reviewed: peer.digest });
  }
  return together.length ? { reviewed: main.digest, together } : { reviewed: main.digest };
}

/* What a review shows --------------------------------------------------------------------------------------------- */

/** Names the rows use: each device, scene and rule by its own name; null for one the app doesn't know. */
export interface HomeOperationNames {
  device(id: string): string | null;
  scene(id: string): string | null;
  rule?(id: string): string | null;
}

export const NO_OPERATION_NAMES: HomeOperationNames = {
  device: () => null,
  scene: () => null,
  rule: () => null,
};

/** Why the person looks: before switching a rule on, before saving, or to see what a saved one sends. */
export type HomeOperationPurpose = 'switch' | 'save' | 'look';

export interface HomeOperationViewOptions extends HomeViewOptions {
  names?: HomeOperationNames;
  purpose?: HomeOperationPurpose;
  /** A saved rule can exceed its command limit even when each operation is valid on its own. */
  burstEffect?: string | null;
  /** Home Assistant may still run the same routine. Keep any other notes, but omit the all-clear. */
  ownershipInDoubt?: boolean;
}

export interface HomeOperationIssueView {
  text: string;
  /** A save or switch refuses it. */
  blocks: boolean;
  label: string;
}

export interface HomeOperationRowView {
  key: string;
  /** Its place in the whole list, from 1. */
  n: number;
  kind: OperationEffect['kind'];
  /** How far in it sits: each guard it depends on, and one more for a scene's step. */
  depth: number;
  title: string;
  /** What Home checks for it: its permission, how it is confirmed, whether it is ever sent again by itself. */
  detail: string | null;
  /** The guard it depends on most closely, and the whole chain, outermost first. */
  guard: string | null;
  guards: readonly string[];
  /** Where it is among the saved steps, in words (“step 2, branch 1, scene step 3”). */
  place: string;
  issue: HomeOperationIssueView | null;
}

export interface HomeOperationReviewView {
  /** “11 steps in order · 6 device changes · 1 scene · …”. */
  counts: string;
  tone: 'ok' | 'warn' | 'bad';
  /** Whether a save or switch would accept it now, and why not. */
  verdict: readonly string[];
  partial: { title: string; lines: readonly string[]; fix: string } | null;
  grant: { held: string | null; changed: string | null; will: string | null };
  rows: readonly HomeOperationRowView[];
  /** While pages are still read: how far. */
  progress: string | null;
  read: boolean;
  accepts: boolean;
}

/** A word of the catalogue (`brightness`) in the page's language, or its own words where the app has none. */
export function homeOperationWord(word: string, o: HomeViewOptions = {}): string {
  const known = (words(o).operations as Record<string, string>)[word];
  return known ?? word.replace(/_/g, ' ');
}

/** “5 minutes”, “1 hour and 30 minutes”: a wait's longest time. */
export function homeOperationTime(seconds: number, o: HomeViewOptions = {}): string {
  const t = words(o).time;
  const s = Math.max(0, Math.round(seconds));
  const two = (a: string, b: string | null) => (b ? fill(t.and, { a, b }) : a);
  if (s < 60) return t.seconds(s);
  if (s < 3600) {
    const m = Math.floor(s / 60);
    return two(t.minutes(m), s % 60 ? t.seconds(s % 60) : null);
  }
  if (s < 86_400) {
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    return two(t.hours(h), m ? t.minutes(m) : null);
  }
  const d = Math.floor(s / 86_400);
  const h = Math.floor((s % 86_400) / 3600);
  return two(t.days(d), h ? t.hours(h) : null);
}

const SEGMENT_RE = /^(actions|branches|otherwise|scene)(?:\[(\d{1,4})\])?$/;

/** Where an effect is among the saved steps, in words: `actions[1].branches[0].actions[0]` is “step 2, branch 1, step 1”. */
export function homeOperationPlace(path: string, o: HomeViewOptions = {}): string {
  const p = words(o).place;
  const parts: string[] = [];
  for (const segment of path.split('.')) {
    const m = SEGMENT_RE.exec(segment);
    if (!m) continue;
    const [, word, index] = m;
    const n = index === undefined ? null : Number(index) + 1;
    if (word === 'actions' && n !== null) parts.push(fill(p.step, { n }));
    else if (word === 'branches' && n !== null) parts.push(fill(p.branch, { n }));
    else if (word === 'otherwise') parts.push(p.otherwise);
    else if (word === 'scene') parts.push(n === null ? p.scene : fill(p.sceneStep, { n }));
  }
  return parts.join(p.join) || p.scene;
}

function guardWords(g: OperationGuard, o: HomeViewOptions): string {
  const w = words(o).guards;
  if (g.guard === 'branch') return fill(w.branch, { n: (g.index ?? 0) + 1 });
  if (g.guard === 'parallel') return fill(w.parallel, { n: (g.index ?? 0) + 1 });
  return w[g.guard];
}

function termsWords(terms: OperationTerms | null, o: HomeViewOptions): string | null {
  if (!terms) return null;
  const t = words(o).terms;
  const parts = [t.privilege[terms.privilege], t.feedback[terms.feedback]];
  if (terms.retry === 'never') parts.push(t.once);
  return parts.join(' · ');
}

/** An option by its word, as people say it (`transition_ms` is “fade”); else its word with spaces. */
const option = (name: string | null, o: HomeViewOptions) => (name ? homeOperationWord(name, o) : '');

function rangeIssue(problemOption: string | null, range: OperationRange | null, o: HomeViewOptions): string {
  const w = words(o).issue;
  const name = option(problemOption, o);
  if (!range || !problemOption) return w.outOfRangeAny;
  if (range.kind === 'choice')
    return fill(w.outOfChoice, { option: name, values: homeList(range.values, o.locale) });
  if (range.kind === 'word') return fill(w.outOfWord, { option: name });
  const digits = (n: number) => (Number.isInteger(n) ? 0 : Math.min(3, String(n).split('.')[1]?.length ?? 0));
  const num = (n: number) => formatHomeNumber(n, digits(n), o.locale);
  const vars = { option: name, min: num(range.min), max: num(range.max), unit: range.unit };
  return range.step === undefined
    ? fill(w.out_of_range, vars)
    : fill(w.outOfRangeStep, { ...vars, step: num(range.step) });
}

/** A step's problem in plain words: what's wrong, and the option and its range where they are why. */
export function homeOperationProblemText(
  problem: OperationRefusal['problem'],
  detail: { option: string | null; range: OperationRange | null; blocks?: boolean },
  o: HomeOperationViewOptions = {},
): string {
  const w = words(o).issue;
  const r = words(o).refusal;
  switch (problem) {
    case 'missing_option':
      return detail.option ? fill(w.missing_option, { option: option(detail.option, o) }) : w.missingAny;
    case 'unknown_option':
    case 'wrong_type':
      return detail.option ? fill(w[problem], { option: option(detail.option, o) }) : w.outOfRangeAny;
    // From 2.32: a light that doesn't take a fade or a lowest level now, or options that can't go together.
    case 'unsupported_option': {
      if (!detail.option) return w.unsupportedAny;
      const light = (w.lightOption as Record<string, string>)[detail.option];
      return fill(w.unsupported_option, { option: light ?? option(detail.option, o) });
    }
    case 'conflicting_options':
      return detail.option
        ? fill(w.conflicting_options, { option: option(detail.option, o) })
        : w.conflictingAny;
    case 'out_of_range':
      return rangeIssue(detail.option, detail.range, o);
    case 'unapproved_destination':
      return detail.blocks === false ? w.unapprovedPasses : w.unapproved_destination;
    case 'stale_grant':
      return o.purpose === 'save' ? w.staleSave : w.stale_grant;
    case 'review_changed':
      return r.review_changed;
    case 'incomplete':
      return r.incomplete;
    default:
      return w[problem];
  }
}

function issueView(issue: OperationIssue | null, o: HomeOperationViewOptions): HomeOperationIssueView | null {
  if (!issue) return null;
  const w = words(o).issue;
  return {
    text: homeOperationProblemText(issue.problem, issue, o),
    blocks: issue.blocks,
    label: issue.blocks ? w.blocks : w.passes,
  };
}

function otherWords(action: string | null, o: HomeViewOptions): string {
  const w = words(o).other as Record<string, string>;
  if (action === null) return w.unknown as string;
  return w[action] ?? (w.any as string);
}

function sceneName(scene: string | null, names: HomeOperationNames, o: HomeViewOptions): string | null {
  if (scene === null) return null;
  return names.scene(scene) ?? words(o).partial.unknownScene;
}

function rowTitle(e: OperationEffect, names: HomeOperationNames, o: HomeOperationViewOptions): string {
  const w = words(o).row;
  switch (e.kind) {
    case 'write': {
      const device = (e.device ? names.device(e.device) : null) ?? w.unknownDevice;
      const op = e.operation ? homeOperationWord(e.operation, o) : w.unknownOperation;
      const unit = e.terms?.unit ? ` (${e.terms.unit})` : '';
      return fill(w.device, { device, operation: `${op}${unit}` });
    }
    case 'scene': {
      const name = sceneName(e.scene, names, o);
      if (!name) return w.sceneUnknown;
      // A scene's own review starts with the scene itself.
      return e.path === 'scene' ? fill(w.sceneSelf, { scene: name }) : fill(w.scene, { scene: name });
    }
    case 'quiet':
      return w.quiet;
    case 'wait':
      return fill(e.for === 'time' ? w.waitTime : w.waitCondition, { time: homeOperationTime(e.seconds, o) });
    case 'other':
      return otherWords(e.action, o);
  }
}

/** One row per effect, in order. */
export function homeOperationRows(
  effects: readonly OperationEffect[],
  o: HomeOperationViewOptions = {},
): HomeOperationRowView[] {
  const names = o.names ?? NO_OPERATION_NAMES;
  return effects.map((e) => {
    const guards = e.when.map((g) => guardWords(g, o));
    const inScene = e.kind === 'write' && e.inScene !== null;
    return {
      key: String(e.order),
      n: e.order + 1,
      kind: e.kind,
      depth: e.when.length + (inScene ? 1 : 0),
      title: rowTitle(e, names, o),
      detail: e.kind === 'write' ? termsWords(e.terms, o) : null,
      guard: guards.at(-1) ?? null,
      guards,
      place: homeOperationPlace(e.path, o),
      issue: issueView(e.issue, o),
    };
  });
}

function partialLine(p: OperationPartialScene, names: HomeOperationNames, o: HomeViewOptions): string {
  const w = words(o).partial;
  const scene = sceneName(p.scene, names, o) ?? w.unknownScene;
  switch (p.why) {
    case 'bring_in':
      return fill(w.bring_in, { scene });
    case 'empty':
      return fill(w.empty, { scene });
    case 'gone':
      return w.gone;
    case 'unreadable':
    case 'steps':
    case 'too_many_steps':
      return w[p.why](p.leftOut, { scene, steps: count(p.steps, o) });
  }
}

function operationList(ops: readonly string[], o: HomeViewOptions): string {
  return homeList([...new Set(ops.map((op) => homeOperationWord(op, o)))], o.locale);
}

function grantView(
  review: HomeOperationReviewWhole,
  o: HomeOperationViewOptions,
): HomeOperationReviewView['grant'] {
  const w = words(o).grant;
  const held = review.held;
  let heldLine: string | null = null;
  let changed: string | null = null;
  if (review.of.of !== 'draft') {
    if (!held) heldLine = w.none;
    else if (held.state === 'unreadable') heldLine = w.unreadable;
    else {
      heldLine = w[held.state](held.operations.length);
      if (held.changed.length) changed = fill(w.changed, { operations: operationList(held.changed, o) });
    }
  }
  let will: string | null = null;
  if (o.purpose !== 'look' && review.grant) {
    const ops = review.grant.operations.map((g) => g.operation);
    will = ops.length
      ? fill(o.purpose === 'save' ? w.willSave : w.willSwitch, { operations: operationList(ops, o) })
      : w.nothing;
  }
  return { held: heldLine, changed, will };
}

/** What a review shows: its counts, whether a save or switch would accept it and why not, its approval and its rows. */
export function homeOperationReviewView(
  review: HomeOperationReviewWhole,
  o: HomeOperationViewOptions = {},
): HomeOperationReviewView {
  const w = words(o);
  const s = w.summary;
  const c = review.counts;
  const names = o.names ?? NO_OPERATION_NAMES;
  const parts = [s.effects(c.effects)];
  if (c.writes) parts.push(s.writes(c.writes));
  if (c.scenes) parts.push(s.scenes(c.scenes));
  if (c.waits) parts.push(s.waits(c.waits));
  if (c.quiet) parts.push(s.quiet(c.quiet));
  if (c.other) parts.push(s.other(c.other));
  const read = homeOperationReviewRead(review);
  const partialCount = review.partialScenes.length + review.partialScenesMore;
  const verdict: string[] = [];
  if (!review.complete) verdict.push(s.incomplete);
  if (c.blocking) verdict.push(s.blocks(c.blocking));
  if (partialCount && !c.blocking) verdict.push(s.partial(partialCount));
  const accepts = review.accepts && !o.burstEffect;
  if (o.burstEffect) verdict.push(o.burstEffect);
  if (accepts) {
    if (!o.ownershipInDoubt) verdict.push(s.ok);
    if (c.issues > c.blocking) verdict.push(s.passes(c.issues - c.blocking));
  } else if (!review.accepts && o.purpose === 'save' && review.complete) verdict.push(s.saveBlocked);
  else if (!review.accepts && o.purpose === 'switch' && review.complete) verdict.push(w.sheet.cant);
  const tone: HomeOperationReviewView['tone'] = !accepts
    ? 'bad'
    : c.issues || o.ownershipInDoubt
      ? 'warn'
      : 'ok';
  const partial =
    partialCount > 0
      ? {
          title: w.partial.title,
          lines: [
            ...review.partialScenes.map((p) => partialLine(p, names, o)),
            ...(review.partialScenesMore ? [w.partial.more(review.partialScenesMore)] : []),
          ],
          fix: w.partial.fix,
        }
      : null;
  return {
    counts: parts.join(' · '),
    tone,
    verdict,
    partial,
    grant: grantView(review, o),
    rows: homeOperationRows(review.effects, o),
    progress: read
      ? null
      : fill(w.sheet.progress, { read: count(review.effects.length, o), total: count(c.effects, o) }),
    read,
    accepts,
  };
}

/* Refusals of a save or switch ------------------------------------------------------------------------------------ */

/** The operation refusal beside an error a save or switch answered (2.28); null for any other error. */
export function homeOperationRefusal(error: HomeError | null | undefined): OperationRefusal | null {
  if (!error) return null;
  if (error.code !== 'invalid_input' && error.code !== 'not_controllable' && error.code !== 'expired')
    return null;
  return error.operation ?? null;
}

/**
 * Why a save or switch was refused, in plain words, from the refusal beside the error: the place, the scene it is in
 * and the problem with its option and range. Never the value it would have set. Null when the error says no more than
 * older Home boxes did, so the caller words it as before.
 */
export function homeOperationRefusalText(
  error: HomeError | null | undefined,
  o: HomeOperationViewOptions = {},
): string | null {
  const refusal = homeOperationRefusal(error);
  if (!refusal) return null;
  const w = words(o).refusal;
  if (refusal.problem === 'review_changed') return w.review_changed;
  if (refusal.problem === 'stale_grant') return w.stale_grant;
  if (refusal.problem === 'incomplete') return w.incomplete;
  const problem = homeOperationProblemText(refusal.problem, { ...refusal, blocks: true }, o);
  const place = refusal.at ? homeOperationPlace(refusal.at, o) : null;
  if (!place) return problem;
  const scene = sceneName(refusal.scene, o.names ?? NO_OPERATION_NAMES, o);
  return scene ? fill(w.inScene, { scene, place, problem }) : fill(w.at, { place, problem });
}

/** Whether the refusal means the person must look again: what it does changed, or its approval is out of date. */
export function homeOperationLookAgain(error: HomeError | null | undefined): boolean {
  if (error?.code !== 'expired') return false;
  const p = homeOperationRefusal(error)?.problem;
  return p === 'review_changed' || p === 'stale_grant';
}

/* Bring in's gaps ------------------------------------------------------------------------------------------------- */

/** Bring in's operation counts as lines, for its preview and its commit; null below 2.28 or when there is nothing to say. */
export function homeImportOperationLines(
  counts: ImportOperationCounts | null | undefined,
  o: HomeViewOptions = {},
): { lines: readonly { key: string; text: string; warn: boolean }[]; gaps: number } | null {
  if (!counts) return null;
  const w = words(o).bringIn;
  const lines: { key: string; text: string; warn: boolean }[] = [];
  if (counts.gaps) lines.push({ key: 'gaps', text: w.gaps(counts.gaps), warn: true });
  if (counts.skipped) lines.push({ key: 'skipped', text: w.skipped(counts.skipped), warn: true });
  if (counts.partialScenes)
    lines.push({ key: 'partial', text: w.partialScenes(counts.partialScenes), warn: true });
  if (!lines.length) lines.push({ key: 'exact', text: w.exact, warn: false });
  return { lines, gaps: counts.gaps };
}

/** Bring in's gaps read so far: the latest page's account and every gap read. */
export interface HomeImportGapsWhole {
  catalogue: number;
  at: string;
  total: number;
  skipped: number;
  codes: ImportOperationGaps['codes'];
  families: ImportOperationGaps['families'];
  gaps: readonly ImportOperationGap[];
  next: ImportOperationGaps['next'];
}

/** Adds a page to those read; null when it doesn't go on from them (Bring in ran again), so reading starts over. */
export function homeImportGapsMerge(
  had: HomeImportGapsWhole | null,
  page: ImportOperationGaps,
): HomeImportGapsWhole | null {
  if (had && (page.at !== had.at || page.from !== had.gaps.length)) return null;
  if (!had && page.from !== 0) return null;
  return {
    catalogue: page.catalogue,
    at: page.at,
    total: page.total,
    skipped: page.skipped,
    codes: page.codes,
    families: page.families,
    gaps: [...(had?.gaps ?? []), ...page.gaps],
    next: page.next,
  };
}

export interface HomeImportGapRowView {
  key: string;
  /** What kind and which call: “Devices · light.turn_on”, or the domain alone where the household named the call. */
  title: string;
  source: string;
  place: string;
  reason: string;
}

export interface HomeImportGapsView {
  total: string;
  kept: string;
  skipped: string | null;
  reasons: readonly { key: string; label: string; count: string }[];
  families: readonly { key: string; label: string; count: string }[];
  rows: readonly HomeImportGapRowView[];
  more: boolean;
}

/** The page a gap list reads next, and how many at most. */
export const IMPORT_GAPS_LIMIT = IMPORT_GAPS_PAGE_MAX;

/** Bring in's gaps as the card shows them: counts by reason and kind, then each call. No Home Assistant id or value. */
export function homeImportGapsView(gaps: HomeImportGapsWhole, o: HomeViewOptions = {}): HomeImportGapsView {
  const w = words(o).gaps;
  const rows = gaps.gaps.map((g, i) => {
    const call = g.domain ? (g.service ? `${g.domain}.${g.service}` : g.domain) : w.templated;
    const reason = w.codes[g.code];
    return {
      key: `${i}:${g.at}`,
      title: `${w.families[g.family]} · ${call}`,
      source: g.source === 'automation' ? w.automation : w.script,
      place: fill(w.at, { place: g.at }),
      reason: g.option ? `${reason} · ${fill(w.option, { option: option(g.option, o) })}` : reason,
    };
  });
  return {
    total: w.total(gaps.total),
    kept: fill(w.kept, { when: homeMoveInWhen(gaps.at, o) }),
    skipped: gaps.skipped ? w.skipped(gaps.skipped) : null,
    reasons: gaps.codes.map((c) => ({ key: c.code, label: w.codes[c.code], count: count(c.count, o) })),
    families: gaps.families.map((f) => ({
      key: f.family,
      label: w.families[f.family],
      count: count(f.count, o),
    })),
    rows,
    more: gaps.next !== null,
  };
}
