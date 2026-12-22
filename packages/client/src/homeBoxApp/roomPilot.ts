/**
 * A room on a Home box that runs the room pilot (Home API 2.13; docs/decisions/home.md,
 * docs/design-handoff/home-room/): Room answers “What’s on now?”, Activity “What happened?” and Good night “What did
 * each light report for this press?”. They can disagree about the same lamp, and each says only what Home reported:
 * the current reading, why when Home said why, the end of a pause from Home, and each light’s result for one press.
 *
 * Pure, so the web and the phone show the same: everything below is built from `targets` pages (checked with the
 * contract's `targetView` at trusted Home time), the person's own `lights.results` reads and their accepted choices
 * (`./roomPilotMemory`). Nothing is inferred from a rule, a name or the phone's clock, a receipt is never a reading,
 * and the legacy `switched` total never counts as confirmation.
 *
 * From Home API 2.46 (native control) there is no policy to pick: every room with a light Home controls gets this page.
 * While Home's calendar clock isn't set an end reads as the time left on Home's own clock, never a time of day; what
 * happened keeps its source and its result but no time of day or date, and nothing that judges the time (Extend) is
 * offered. Local control (a switch, Resume) stays. A light Home marks as safe to set without knowing what it reads (a
 * quiet or write-only light, `manualWithoutState`) gets Turn on and Turn off as two choices, each reviewed like any
 * other; it still reads Unknown or its last reading, and never gets a switch, which would have to guess.
 */
import {
  HOME_NATIVE_CONTROL_MINOR,
  HOME_TARGETS_MINOR,
  type HoldEnd,
  type LightResult,
  LightResults,
  type LogicalTarget,
  type TargetClock,
  type TargetDecision,
  type TargetProblem,
  type TargetRequest,
  type TargetReview,
  TargetsPage,
  targetRequestFits,
  targetView,
} from '@whombat/home-api/v2';
import { elapsedNow } from '../homeBox/elapsed';
import type { HomeViewOptions } from '../homeBox/when';
import { homeClock, homeClockNear, homeDayKey } from '../homeBox/when';
import { HOME_ROOM_WORDS } from '../i18n/messages/homeRoom';
import { clientTree, type ReadTree } from '../i18n/tree';
import type { RoomMemory, RoomPolicy, RoomPress, RoomPressRead } from './roomPilotMemory';

export type RoomWords = ReadTree<typeof HOME_ROOM_WORDS.tree>;

/** The room's words in a locale. */
export function homeRoomWords(locale?: string | null): RoomWords {
  return clientTree(locale, HOME_ROOM_WORDS);
}

/** The most pages of one room read in a row; a room never has this many lights. */
export const ROOM_TARGET_PAGES_MAX = 20;

/** How long Extend asks to add. Home approves the end in its review. */
export const ROOM_EXTEND_SECONDS = 1800;

/* Reading a room ---------------------------------------------------------------------------------------------- */

/**
 * One `targets` page and when this app received it, on the device's steady clock (`elapsedNow`): only to measure time
 * passed since, in this run of the app, so a step of the phone's wall clock moves no end or expiry. Never stored.
 */
export interface RoomTargetsPage {
  page: TargetsPage;
  receivedAt: number;
}

/** A room's targets: every page, in order. */
export interface RoomTargets {
  room: string;
  pages: readonly RoomTargetsPage[];
}

/** Why a room's read can't be used: an invalid or mixed answer, a page of another room's or too many pages. */
export class RoomReadError extends Error {
  constructor(why: string) {
    super(`room read: ${why}`);
    this.name = 'RoomReadError';
  }
}

/**
 * Reads every page of a room's targets with `read` (`targets {room, after}`), checking each against the contract. The
 * pages must agree on the person's permissions and never repeat a target or channel; anything of another room is a
 * broken answer, so nothing of it is kept.
 */
export async function readRoomTargets(
  room: string,
  read: (after: string | undefined) => Promise<unknown>,
  clock: () => number = elapsedNow,
): Promise<RoomTargets> {
  const pages: RoomTargetsPage[] = [];
  const seen = new Set<string>();
  const channels = new Set<string>();
  let after: string | undefined;
  for (let i = 0; i < ROOM_TARGET_PAGES_MAX; i++) {
    const answer = await read(after);
    const parsed = TargetsPage.safeParse(answer);
    if (!parsed.success) throw new RoomReadError('invalid page');
    const page = parsed.data;
    const first = pages[0]?.page;
    if (first && JSON.stringify(first.permissions) !== JSON.stringify(page.permissions))
      throw new RoomReadError('permissions changed between pages');
    for (const t of page.targets) {
      if (t.room !== room) throw new RoomReadError('another room');
      if (seen.has(t.target)) throw new RoomReadError('repeated target');
      seen.add(t.target);
      for (const c of Object.values(t.channels)) {
        if (channels.has(c)) throw new RoomReadError('repeated channel');
        channels.add(c);
      }
    }
    pages.push({ page, receivedAt: clock() });
    if (page.next === null) return { room, pages };
    if (page.next === after) throw new RoomReadError('cursor repeated');
    after = page.next;
  }
  throw new RoomReadError('too many pages');
}

/** Reads every page of a press's results for the person who pressed, checking batch and request on each page. */
export async function readPressResults(
  press: Pick<RoomPress, 'output'>,
  read: (after: string | undefined) => Promise<unknown>,
): Promise<RoomPressRead | null> {
  const report = press.output.report;
  if (!report) return null;
  const results: LightResult[] = [];
  let at: string | null = null;
  let after: string | undefined;
  for (let i = 0; i < ROOM_TARGET_PAGES_MAX; i++) {
    const parsed = LightResults.safeParse(await read(after));
    if (!parsed.success) throw new RoomReadError('invalid results');
    const page = parsed.data;
    if (page.batch !== report.batch || page.request !== report.request)
      throw new RoomReadError('another batch');
    at ??= page.at;
    results.push(...page.results);
    if (page.next === null) return { at, results };
    if (page.next === after) throw new RoomReadError('cursor repeated');
    after = page.next;
  }
  throw new RoomReadError('too many pages');
}

/**
 * Home's clock now: each page's own time plus what passed since it arrived, never the phone's clock itself. `localNow`
 * is read on the same clock as the pages' `receivedAt`.
 */
export function roomHomeNow(targets: RoomTargets, localNow: number): number {
  let now = Number.NEGATIVE_INFINITY;
  for (const { page, receivedAt } of targets.pages)
    now = Math.max(now, Date.parse(page.at) + Math.max(0, localNow - receivedAt));
  return now;
}

/**
 * The policy Home reports for this person on a Home box from 2.13 to 2.45. From 2.46 Home controls every target the
 * same way, so there is no policy: `pilot`, its one way.
 */
export function roomPolicy(minor: number | null, targets: RoomTargets | null): RoomPolicy | null {
  if (minor === null || minor < HOME_TARGETS_MINOR || !targets?.pages[0]) return null;
  if (minor >= HOME_NATIVE_CONTROL_MINOR) return 'pilot';
  return targets.pages[0].page.permissions.policy ?? 'existing';
}

/**
 * Which page a room gets. From 2.13 to 2.45: the pilot's when Home reports the pilot policy and the room has lights (or
 * nothing at all, which the pilot says plainly); the existing policy, and a pilot room with only other things in it,
 * keep the existing room page. From 2.46: this page when the room has a light Home controls itself; any other room
 * keeps its existing page, whose controls Home's engine checks (a `held` answer opens Home's review there).
 */
export function roomPage(minor: number | null, targets: RoomTargets | null): RoomPolicy | null {
  const policy = roomPolicy(minor, targets);
  if (policy !== 'pilot' || !targets || minor === null) return policy;
  const all = targets.pages.flatMap((p) => p.page.targets);
  if (minor >= HOME_NATIVE_CONTROL_MINOR)
    return all.some((t) => t.kind === 'light' && t.unavailable !== 'unsupported') ? 'pilot' : 'existing';
  return all.length === 0 || all.some((t) => t.kind === 'light') ? 'pilot' : 'existing';
}

/** Whether Home's calendar clock is set, from 2.46; an older box doesn't say, and its times are shown as they are. */
export function roomClock(targets: RoomTargets): TargetClock {
  return targets.pages.some(({ page }) => page.clock === 'untrusted') ? 'untrusted' : 'trusted';
}

/** Whether the room read is current: no page expired or ahead of Home's clock. */
export function roomTargetsCurrent(minor: number, targets: RoomTargets, localNow: number): boolean {
  const now = roomHomeNow(targets, localNow);
  return targets.pages.every(({ page }) => targetView(minor, page, now).view === 'targets');
}

/* Lights ------------------------------------------------------------------------------------------------------ */

export type RoomGlyph = 'floor' | 'ceiling' | 'desk' | 'bulb';
export type RoomTone = 'lit' | 'ok' | 'warn' | null;
export type RoomPower = 'on' | 'off' | 'unknown';

/** Turn on or Turn off: the light's power after the change, and its button's words. */
export interface RoomTurn {
  on: boolean;
  label: string;
}

export interface RoomLightView {
  target: string;
  revision: number;
  name: string;
  /** A picture only; every state is in the words. */
  glyph: RoomGlyph;
  power: RoomPower;
  /** On, Off or Unknown. */
  value: string;
  /** The short line under its name in Lights. */
  detail: string | null;
  /** Why it is as it is, for “Right now”. */
  why: string;
  /** When routines resume, or until when a choice lasts. */
  end: string | null;
  /** Turn off or Turn on, the light's switch, when Home offers it now and the light's reading is current. */
  set: RoomTurn | null;
  /**
   * Turn on and Turn off, each a choice of its own, when Home lets the person set the light without knowing what it
   * reads now (from 2.46); empty otherwise. Never a switch: one would have to guess which way it goes.
   */
  turn: readonly RoomTurn[];
  resume: boolean;
  extend: boolean;
  /** Check again reads Home again (never sends anything). */
  check: boolean;
}

export interface RoomPilotInput {
  room: string;
  roomName: string;
  /** The Home API minor both sides speak. */
  minor: number;
  targets: RoomTargets;
  memory: RoomMemory;
  /** This app's steady clock (`elapsedNow`), as the pages' `receivedAt`: only to know how much time passed since. */
  localNow: number;
  o: HomeViewOptions;
}

interface Ctx {
  w: RoomWords;
  o: HomeViewOptions;
  now: number;
  current: boolean;
  minor: number;
  targets: readonly LogicalTarget[];
  controls: ReadonlySet<string>;
  memory: RoomMemory;
  results: ReadonlyMap<string, LightResult>;
  /** Whether the visit's Good night press report has not expired yet at Home's clock. */
  pressOpen: boolean;
  /** Home timestamp of the visit's Good night press, or null when none. */
  pressAtMs: number | null;
  commands: ReadonlySet<string>;
  own: ReadonlySet<string>;
  /** While `untrusted`, an end reads as the time left on Home's clock and nothing past has a time of day. */
  clock: TargetClock;
}

const iso = (ms: number) => new Date(ms).toISOString();

function glyphOf(name: string): RoomGlyph {
  const n = name.toLowerCase();
  if (/ceiling|plafond|pendant|hanglamp/.test(n)) return 'ceiling';
  if (/desk|bureau/.test(n)) return 'desk';
  if (/reading|floor|lees|staande|vloer/.test(n)) return 'floor';
  return 'bulb';
}

function fresh(t: LogicalTarget, now: number): boolean {
  if (t.state.basis === 'unknown' || t.state.freshness.state !== 'fresh') return false;
  return Date.parse(t.state.freshness.at) <= now && now < Date.parse(t.state.freshness.validUntil);
}

/** What the light reads: from its switch, or its level on a dimmer-only bulb; unknown without a reading. */
function readingPower(t: LogicalTarget): RoomPower {
  if (t.state.basis === 'unknown') return 'unknown';
  const r = t.state.reading;
  if (r.kind === 'on') return r.on ? 'on' : 'off';
  if (r.kind === 'number' && r.unit === '%') return r.value > 0 ? 'on' : 'off';
  return 'unknown';
}

/** What the room shows: a fresh reading's power; a stale or missing one is unknown, with its last value said apart. */
function shownPower(t: LogicalTarget, now: number): RoomPower {
  return fresh(t, now) ? readingPower(t) : 'unknown';
}

function numberWord(w: RoomWords, n: number, capital = false): string {
  const words = w.numbers as Record<string, string>;
  const word = n >= 1 && n <= 12 ? (words[`n${n}`] ?? String(n)) : String(n);
  if (!capital) return word;
  if (word === 'één') return 'Eén';
  return word.charAt(0).toUpperCase() + word.slice(1);
}

function count(
  leaf: (count: number, vars?: Record<string, string | number>) => string,
  w: RoomWords,
  n: number,
  vars: Record<string, string | number> = {},
): string {
  return leaf(n, { n: numberWord(w, n), N: numberWord(w, n, true), count: n, ...vars });
}

function clock(c: Ctx, at: string | number): string {
  return homeClock(typeof at === 'number' ? iso(at) : at, c.o);
}

/**
 * Something that happened, in one of the room's lines: `timed` with its time of day (`{time}`), or, while Home's clock
 * isn't set, `untimed`, the same fact without one. Home can't vouch for a time of day then, and no “minutes ago” is made
 * up in its place. A time from another day than `near` (now, or the row it stands in) says its day: a quiet lamp's last
 * word can be days old and still hold.
 */
function pastLine(
  c: Ctx,
  at: string | number,
  timed: string,
  untimed: string,
  near: string | number = c.now,
): string {
  const when = typeof at === 'number' ? iso(at) : at;
  return c.clock === 'untrusted' ? untimed : timed.replace('{time}', homeClockNear(when, near, c.o));
}

/** What an end's words need: the room's words, how to show a time, Home's time now and whether its clock is set. */
export interface RoomEndContext {
  w: RoomWords;
  o: HomeViewOptions;
  now: number;
  clock: TargetClock;
}

/** The time left until `at` on Home's clock, in whole minutes. An overdue hold stays in place until the clock can be trusted. */
function roomTimeLeft(c: Pick<RoomEndContext, 'w' | 'now'>, at: string): string | null {
  const minutes = Math.ceil((Date.parse(at) - c.now) / 60_000);
  if (!Number.isFinite(minutes) || minutes <= 0) return null;
  return c.w.end.left(minutes, { count: minutes });
}

/**
 * An end in one of the room's lines: `timed` with the time (`{time}`), or, while Home's clock isn't set, `left` with
 * the time left (`{left}`).
 */
export function roomEndLine(c: RoomEndContext, at: string, timed: string, left: string): string {
  if (c.clock === 'untrusted') {
    const remaining = roomTimeLeft(c, at);
    return remaining === null ? c.w.end.unknown : left.replace('{left}', remaining);
  }
  return timed.replace('{time}', roomEndAt(c, at));
}

/** A hold's end in one of the room's lines; null for an end without a time. */
function holdEndLine(c: Ctx, end: HoldEnd, timed: string, left: string): string | null {
  return 'at' in end ? roomEndLine(c, end.at, timed, left) : null;
}

/**
 * An end in Home's time: the time today, “tomorrow 07:00”, or the day and time further away; while Home's clock isn't
 * set, “In 25 minutes”.
 */
export function roomEndAt(c: RoomEndContext, at: string): string {
  if (c.clock === 'untrusted') {
    const remaining = roomTimeLeft(c, at);
    return remaining === null ? c.w.end.notKnown : c.w.end.fromNow.replace('{left}', remaining);
  }
  const when = new Date(at);
  const time = homeClock(when, c.o);
  const today = homeDayKey(new Date(c.now), c.o);
  const day = homeDayKey(when, c.o);
  if (day === today) return time;
  if (day === homeDayKey(new Date(c.now + 86_400_000), c.o)) return c.w.end.tomorrow.replace('{time}', time);
  const date = new Intl.DateTimeFormat(c.o.locale ?? undefined, {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    ...(c.o.timeZone ? { timeZone: c.o.timeZone } : {}),
  }).format(when);
  return c.w.end.day.replace('{day}', date).replace('{time}', time);
}

function valueWord(c: Ctx, on: boolean): string {
  return on ? c.w.value.on : c.w.value.off;
}

function pendingDecision(t: LogicalTarget): TargetDecision | null {
  const d = t.decision;
  return d?.result.kind === 'chosen' && d.result.feedback.status === 'pending' ? d : null;
}

function chosenPower(d: TargetDecision): boolean | null {
  return d.result.kind === 'chosen' && d.result.chosen.action === 'power' ? d.result.chosen.value : null;
}

function requestedPower(d: TargetDecision): boolean | null {
  return d.requested.action === 'power' ? d.requested.value : null;
}

function isMine(c: Ctx, t: LogicalTarget, d: TargetDecision): boolean {
  return c.own.has(d.request) || (d.reason === 'manual' && t.hold?.origin === 'yours');
}

function originUnknown(c: Ctx, t: LogicalTarget): boolean {
  if (t.hold?.origin === 'unknown') return true;
  const d = t.decision;
  return Boolean(d && d.reason === 'unknown' && !c.commands.has(d.request));
}

/** Since the press, has the light reported off now? Then the press's own wait or silence no longer explains it. */
function offNow(c: Ctx, t: LogicalTarget): boolean {
  return fresh(t, c.now) && readingPower(t) === 'off';
}

function problemDetail(c: Ctx, problem: TargetProblem | null): string | null {
  const d = c.w.detail;
  switch (problem) {
    case 'offline':
      return d.offline;
    case 'missing':
      return d.noReading;
    case 'other_writer':
      return d.otherWriter;
    case 'changed':
      return d.changed;
    case 'unsupported':
      return d.unsupported;
    case 'not_allowed':
      return d.notAllowed;
    case 'protection':
      return d.protection;
    case 'untrusted_clock':
      return d.clock;
    case 'waiting':
    case 'needs_plan':
      return d.waitingHome;
    default:
      return null;
  }
}

/**
 * A Good night result still relevant to live room controls and explanations: only while its report hasn't expired and
 * no newer decision after the press superseded it. Historical results stay in `c.results` for Activity and the report.
 */
function activePressResult(c: Ctx, t: LogicalTarget): LightResult | undefined {
  if (!c.pressOpen) return undefined;
  const r = c.results.get(t.target);
  if (!r) return undefined;
  const d = t.decision;
  if (d && !c.commands.has(d.request) && c.pressAtMs !== null) {
    const dAt = Date.parse(d.at);
    if (Number.isFinite(dAt) && dAt > c.pressAtMs) return undefined;
  }
  return r;
}

function feedbackConfirmedAt(d: TargetDecision, now: number): string | null {
  if (d.result.kind !== 'chosen' || d.result.feedback.status !== 'confirmed') return null;
  const fAt = Date.parse(d.result.feedback.at);
  const dAt = Date.parse(d.at);
  return Number.isFinite(fAt) && Number.isFinite(dAt) && fAt >= dAt && fAt <= now
    ? d.result.feedback.at
    : null;
}

/** Why the light is as it is, in the order a resident needs it (the design's “Which fact goes where”). */
function whyOf(c: Ctx, t: LogicalTarget): string {
  const w = c.w.why;
  const r = activePressResult(c, t);
  const pending = pendingDecision(t);
  const isFresh = fresh(t, c.now);
  const power = readingPower(t);
  if (pending && !c.commands.has(pending.request)) {
    const off = requestedPower(pending) === false;
    if (isMine(c, t, pending)) return off ? w.youAskedOff : w.youAskedOn;
    if (t.hold?.origin === 'another') return off ? w.otherAskedOff : w.otherAskedOn;
    if (pending.reason === 'manual') return off ? w.askedOff : w.askedOn;
  }
  if (originUnknown(c, t)) {
    if (!isFresh || t.unavailable === 'waiting') return w.unknownWaiting;
    return power === 'off' ? w.unknownCheckedOff : w.unknownCheckedOn;
  }
  if (!isFresh && (t.unavailable === 'offline' || r?.status === 'unreachable'))
    return r?.status === 'unreachable' ? w.offlineNight : w.offline;
  if (r?.status === 'not_confirmed' && !offNow(c, t)) return w.nightTimeout;
  if (r?.status === 'pending' && !offNow(c, t)) return w.nightWaiting;
  if (!isFresh) {
    if (t.state.basis !== 'unknown') return lastSeen(c, t) ?? w.noReading;
    return problemWhy(c, t) ?? w.noReading;
  }
  const said = holdWhy(c, t) ?? decisionWhy(c, t);
  if (said) return said;
  if (r && power === 'off') {
    if (r.status === 'already_off') return w.nightAlready;
    if (r.status === 'confirmed') return w.nightOff;
  }
  if (t.state.basis === 'inferred') return w.estimated;
  const problem = problemWhy(c, t);
  if (problem) return problem;
  // Without a set clock Home can't say when the reading came, nor how long ago: only that it is current.
  if (c.clock === 'untrusted') return c.w.untimed.reported;
  const f = t.state.basis === 'unknown' ? null : t.state.freshness;
  const at = f && 'at' in f ? Date.parse(f.at) : null;
  if (at !== null && c.now - at <= 120_000) return w.justReported;
  return at !== null ? w.reportedAt.replace('{time}', homeClockNear(iso(at), c.now, c.o)) : w.justReported;
}

function problemWhy(c: Ctx, t: LogicalTarget): string | null {
  if (t.unavailable === 'other_writer' || t.handover.writer === 'external') return c.w.why.otherWriter;
  if (t.unavailable === 'changed') return c.w.why.changed;
  if (t.unavailable === 'protection') return c.w.why.protection;
  return null;
}

function lastSeen(c: Ctx, t: LogicalTarget): string | null {
  if (t.state.basis === 'unknown' || !('at' in t.state.freshness)) return null;
  const power = readingPower(t);
  if (power === 'unknown') return null;
  return pastLine(c, t.state.freshness.at, c.w.detail.lastSeen, c.w.untimed.lastSeen).replace(
    '{value}',
    power === 'on' ? c.w.lower.on : c.w.lower.off,
  );
}

/** A pause's own reason: the wall switch, another resident, the person, protection. */
function holdWhy(c: Ctx, t: LogicalTarget): string | null {
  const h = t.hold;
  if (!h) return null;
  const w = c.w.why;
  const u = c.w.untimed;
  const d = t.decision;
  const power = readingPower(t);
  const on = power === 'on';
  switch (h.origin) {
    case 'wall': {
      if (d?.reason !== 'wall' || (chosenPower(d) !== null && chosenPower(d) !== on))
        return on ? w.wallOnNow : w.wallOffNow;
      const at = confirmedAt(d, c.now);
      if (!at) return on ? w.wallOnNow : w.wallOffNow;
      const r = c.results.get(t.target);
      const afterPress = c.pressAtMs !== null && Date.parse(d.at) >= c.pressAtMs;
      const back = on && r?.status === 'confirmed' && afterPress;
      return back
        ? pastLine(c, at, w.wallBackOn, u.wallBackOn)
        : pastLine(c, at, on ? w.wallOn : w.wallOff, on ? w.wallOnNow : w.wallOffNow);
    }
    case 'another': {
      const value = valueWord(c, on);
      const chosen = d ? chosenPower(d) : null;
      const conflicts = chosen !== null && chosen !== on;
      if (d && d.reason === 'manual' && !isMine(c, t, d) && !conflicts)
        return pastLine(c, d.at, w.other, w.otherNow).replace('{value}', value);
      return w.otherNow.replace('{value}', value);
    }
    case 'yours': {
      if (d && isMine(c, t, d) && feedbackConfirmedAt(d, c.now) !== null && chosenPower(d) === on)
        return pastLine(c, d.at, w.yours, u.yours).replace('{value}', valueWord(c, on));
      return null;
    }
    case 'protection':
      return w.protection;
    default:
      return null;
  }
}

function confirmedAt(d: TargetDecision, now: number): string | null {
  if (d.result.kind !== 'chosen') return null;
  if (d.result.feedback.status === 'confirmed') return feedbackConfirmedAt(d, now);
  return d.at;
}

/** Home's own reason for its last decision, used only while the light still reads what that decision chose. */
function decisionWhy(c: Ctx, t: LogicalTarget): string | null {
  const d = t.decision;
  if (d?.result.kind !== 'chosen' || c.commands.has(d.request)) return null;
  if (feedbackConfirmedAt(d, c.now) === null) return null;
  const chosen = chosenPower(d);
  const power = readingPower(t);
  if (chosen === null || power === 'unknown' || chosen !== (power === 'on')) return null;
  const w = c.w.why;
  const u = c.w.untimed;
  const value = valueWord(c, chosen);
  const fill = (timed: string, untimed: string) =>
    pastLine(c, d.at, timed, untimed).replace('{value}', value);
  switch (d.reason) {
    case 'wall':
      return pastLine(
        c,
        confirmedAt(d, c.now) ?? d.at,
        chosen ? w.wallOn : w.wallOff,
        chosen ? w.wallOnNow : w.wallOffNow,
      );
    case 'manual':
      return isMine(c, t, d) ? fill(w.yours, u.yours) : fill(w.someone, u.someone);
    case 'rule':
    case 'schedule':
      return fill(w.routine, u.routine);
    case 'goal':
      return fill(w.plan, u.plan);
    case 'safety':
      return fill(w.safety, u.safety);
    default:
      return null;
  }
}

function detailOf(c: Ctx, t: LogicalTarget): string | null {
  const d = c.w.detail;
  const r = activePressResult(c, t);
  const pending = pendingDecision(t);
  if (pending && !c.commands.has(pending.request) && (isMine(c, t, pending) || pending.reason === 'manual'))
    return d.waiting;
  if (r?.status === 'pending' && !offNow(c, t)) return d.waiting;
  if (!fresh(t, c.now) && (t.unavailable === 'offline' || r?.status === 'unreachable')) return d.offline;
  if (r?.status === 'not_confirmed' && !offNow(c, t)) return d.notConfirmed;
  if (originUnknown(c, t)) return d.originUnknown;
  if (!fresh(t, c.now)) return lastSeen(c, t) ?? problemDetail(c, t.unavailable) ?? d.noReading;
  if (t.hold) {
    const until = holdEndLine(c, t.hold.end, c.w.end.until, c.w.end.untilIn);
    if (until) return until;
    if (t.hold.end.kind === 'session') return c.w.end.sessionUntil;
  }
  const problem =
    t.unavailable === 'paused' || t.unavailable === 'restore' || t.unavailable === 'unsupported'
      ? null
      : problemDetail(c, t.unavailable);
  if (problem) return problem;
  if (t.state.basis === 'inferred') return d.estimated;
  return null;
}

/**
 * Whether Home offers Extend for this light's pause. A later end is judged against Home's calendar time, so while that
 * clock isn't set Home doesn't extend; a switch and Resume need only its own order and stay.
 */
function extendable(c: Pick<Ctx, 'clock'>, t: LogicalTarget): boolean {
  return Boolean(t.hold?.extend) && c.clock !== 'untrusted';
}

/**
 * Whether Home lets the person set this light although it doesn't know what the light reads now: Home's own mark
 * (`manualWithoutState`, from 2.46) on a light whose reading isn't current. A reading that went old on this device
 * never says so by itself, and an older app never acts on the mark.
 */
function setsWithoutState(c: Pick<Ctx, 'minor' | 'now'>, t: LogicalTarget): boolean {
  return t.manualWithoutState === true && c.minor >= HOME_NATIVE_CONTROL_MINOR && !fresh(t, c.now);
}

function preflight(t: LogicalTarget, choice: TargetRequest['choice']): TargetRequest {
  return { target: t.target, revision: t.revision, request: 'preflight-only', choice };
}

function lightView(c: Ctx, t: LogicalTarget): RoomLightView {
  const power = shownPower(t, c.now);
  const r = activePressResult(c, t);
  const pending = pendingDecision(t);
  const waiting = Boolean(
    pending && !c.commands.has(pending.request) && (isMine(c, t, pending) || pending.reason === 'manual'),
  );
  // While Good night's request for it waits or went unconfirmed, the light is only checked, never asked again.
  const nightOpen = (r?.status === 'pending' || r?.status === 'not_confirmed') && !offNow(c, t);
  const fits = (choice: TargetRequest['choice']) =>
    c.current && !waiting && !nightOpen && targetRequestFits(t, preflight(t, choice), c.now, c.clock);
  const on = readingPower(t) === 'on';
  const switchable = c.controls.has(`${t.target}:power`);
  const turnTo = (value: boolean): RoomTurn => ({
    on: value,
    label: value ? c.w.act.turnOn : c.w.act.turnOff,
  });
  const canSet =
    power !== 'unknown' && switchable && fits({ kind: 'set', intent: { action: 'power', value: !on } });
  const set = canSet ? turnTo(!on) : null;
  // Without a current reading, Turn on and Turn off are two separate choices: the last reading never picks one.
  const turn =
    power === 'unknown' && switchable && setsWithoutState(c, t)
      ? [true, false].filter((value) => fits({ kind: 'set', intent: { action: 'power', value } })).map(turnTo)
      : [];
  const resume = Boolean(t.hold?.resume) && fits({ kind: 'resume' });
  const extend = extendable(c, t) && fits({ kind: 'extend', seconds: ROOM_EXTEND_SECONDS });
  const active = Boolean(set || turn.length || resume || extend);
  let end: string | null = null;
  if (t.hold) {
    const line = active
      ? holdEndLine(c, t.hold.end, c.w.end.resume, c.w.end.resumeIn)
      : holdEndLine(c, t.hold.end, c.w.end.choice, c.w.end.choiceIn);
    if (line) end = line;
    else if (t.hold.end.kind === 'session') end = active ? c.w.end.sessionResume : c.w.end.sessionChoice;
    else end = c.w.end.unknown;
  }
  const check =
    waiting ||
    !fresh(t, c.now) ||
    (originUnknown(c, t) && t.unavailable === 'waiting') ||
    ((r?.status === 'pending' || r?.status === 'not_confirmed' || r?.status === 'unreachable') &&
      !offNow(c, t));
  return {
    target: t.target,
    revision: t.revision,
    name: t.name,
    glyph: glyphOf(t.name),
    power,
    value: power === 'unknown' ? c.w.value.unknown : valueWord(c, power === 'on'),
    detail: detailOf(c, t),
    why: whyOf(c, t),
    end,
    set,
    turn,
    resume,
    extend,
    check,
  };
}

/** Which light “Right now” shows when the person hasn't picked one: the one that most needs a look. */
function attention(c: Ctx, t: LogicalTarget, v: RoomLightView): number {
  const r = activePressResult(c, t);
  const pending = pendingDecision(t);
  if (pending && isMine(c, t, pending)) return 8;
  if (r?.status === 'pending' && !offNow(c, t)) return 7;
  if ((r?.status === 'not_confirmed' || r?.status === 'unreachable') && !offNow(c, t)) return 6;
  if (originUnknown(c, t)) return 5;
  if (v.power === 'unknown') return 4;
  if (v.power === 'on' && t.hold) return 3;
  if (v.power === 'on') return 2;
  return 0;
}

/* The room ---------------------------------------------------------------------------------------------------- */

export type RoomActivityGlyph =
  | 'moon'
  | 'check'
  | 'alert'
  | 'offline'
  | 'help'
  | 'toggle'
  | 'bulb'
  | 'clock'
  | 'play'
  | 'clockPlus';

export interface RoomActivityRow {
  key: string;
  at: string;
  /** `22:01`, or `22:00:25` when another row shares its minute; empty while Home's clock isn't set. */
  time: string;
  glyph: RoomActivityGlyph;
  title: string;
  detail: string;
  tone: RoomTone;
  /** Opens Good night's results. */
  results: boolean;
}

export interface RoomActivityDay {
  key: string;
  /** Today, or the day; Recent activity while Home's clock isn't set, when there is one list without days. */
  title: string;
  /** The date, beside it; empty without days. */
  date: string;
  rows: readonly RoomActivityRow[];
}

export interface RoomPilotView {
  /** The room's lights; blinds, heating and the rest stay on the room's existing rows. */
  lights: readonly RoomLightView[];
  /** The light “Right now” shows. */
  focus: RoomLightView | null;
  /** `1 of 3 on`. */
  count: string;
  /** The owner's pause or a paused restore: shown above the room, nothing is sent while it lasts. */
  notice: string | null;
  /** From 2.46, while Home's clock isn't set: why ends read as the time left (and nothing past has a time). */
  clock: string | null;
  paused: boolean;
  /** Whether the room's read is current: actions are offered only then. */
  current: boolean;
  /** Whether the room shows Live: its read is current and no light's reading has gone old. */
  live: boolean;
  /** Good night's button: hidden while paused or without lights; `results` while this visit's press is open. */
  night: { label: string; results: boolean } | null;
  activity: readonly RoomActivityRow[];
  days: readonly RoomActivityDay[];
  /** Home's clock now. */
  homeNow: number;
}

function context(input: RoomPilotInput): Ctx {
  const w = homeRoomWords(input.o.locale);
  const now = roomHomeNow(input.targets, input.localNow);
  const targets = input.targets.pages.flatMap((p) => p.page.targets);
  const controls = new Set<string>();
  let current = true;
  for (const { page } of input.targets.pages) {
    const v = targetView(input.minor, page, now);
    if (v.view !== 'targets') current = false;
    for (const ctl of v.controls) controls.add(`${ctl.target}:${ctl.action}`);
  }
  const press = input.memory.press;
  const results = new Map<string, LightResult>();
  const commands = new Set<string>();
  const latest = press?.reads.at(-1);
  if (latest)
    for (const r of latest.results) {
      const t = targets.find((x) => x.target === r.target);
      // Correlate by target, device and channel: a result for anything else is not this room's.
      if (!t || t.device !== r.device) continue;
      if (r.value !== null && r.value !== t.channels.power && r.value !== t.channels.brightness) continue;
      results.set(r.target, r);
    }
  for (const read of press?.reads ?? []) for (const r of read.results) if (r.command) commands.add(r.command);
  const pressAtMs = press ? Date.parse(press.at) : Number.NaN;
  const pressReportExpires = press?.output.report ? Date.parse(press.output.report.expires) : Number.NaN;
  return {
    clock: roomClock(input.targets),
    w,
    o: input.o,
    now,
    current,
    minor: input.minor,
    targets,
    controls: current ? controls : new Set(),
    memory: input.memory,
    results,
    pressOpen: Number.isFinite(pressReportExpires) && pressReportExpires > now,
    pressAtMs: Number.isFinite(pressAtMs) ? pressAtMs : null,
    commands,
    own: new Set(input.memory.own.map((o) => o.request)),
  };
}

function lightsOf(c: Ctx): LogicalTarget[] {
  return c.targets.filter((t) => t.kind === 'light');
}

/** The room as the person sees it now. */
export function roomPilotView(input: RoomPilotInput): RoomPilotView {
  const c = context(input);
  const targets = lightsOf(c);
  const lights = targets.map((t) => lightView(c, t));
  let focus = lights.find((l) => l.target === input.memory.focus) ?? null;
  if (!focus && lights.length) {
    let best = -1;
    targets.forEach((t, i) => {
      const v = lights[i] as RoomLightView;
      const score = attention(c, t, v);
      if (score > best) {
        best = score;
        focus = v;
      }
    });
  }
  const restore = c.targets.some((t) => t.unavailable === 'restore');
  const paused =
    restore || c.targets.some((t) => t.unavailable === 'paused' || t.handover.state === 'paused');
  const on = lights.filter((l) => l.power === 'on').length;
  const unknown = lights.filter((l) => l.power === 'unknown').length;
  const countText = unknown
    ? c.w.count.unknown.replace('{on}', String(on)).replace('{unknown}', String(unknown))
    : c.w.count.of.replace('{on}', String(on)).replace('{total}', String(lights.length));
  const openPress = pressOpen(c);
  const activity = activityRows(c);
  return {
    lights,
    focus,
    count: countText,
    notice: restore ? c.w.notice.restore : paused ? c.w.notice.paused : null,
    clock: c.clock === 'untrusted' ? c.w.notice.clock : null,
    paused,
    current: c.current,
    // Live only while no light's last reading has gone old; an offline light has none to go old.
    live: c.current && targets.every((t) => t.state.basis === 'unknown' || fresh(t, c.now)),
    night:
      paused || !lights.length
        ? null
        : { label: openPress ? c.w.night.results : c.w.night.title, results: openPress },
    activity,
    days: activityDays(c, activity),
    homeNow: c.now,
  };
}

/** Whether this visit's press is still open: its results can be read until its report expires. */
function pressOpen(c: Ctx): boolean {
  const press = c.memory.press;
  if (!press) return false;
  const report = press.output.report;
  return report ? Date.parse(report.expires) > c.now : false;
}

/* Activity ---------------------------------------------------------------------------------------------------- */

interface Row extends Omit<RoomActivityRow, 'time'> {
  ms: number;
  seq: number;
}

/** The read in which a light first had a result, and the result. */
function firstRead(press: RoomPress, target: string, status: LightResult['status']): RoomPressRead | null {
  return (
    press.reads.find((read) => read.results.some((r) => r.target === target && r.status === status)) ?? null
  );
}

/** Seconds from the press to the read that first had this light confirmed, when it wasn't in the first read. */
function lateSeconds(press: RoomPress, target: string): number | null {
  const read = firstRead(press, target, 'confirmed');
  if (!read || read === press.reads[0]) return null;
  return Math.max(1, Math.round((Date.parse(read.at) - Date.parse(press.at)) / 1000));
}

function activityRows(c: Ctx): RoomActivityRow[] {
  const rows: Row[] = [];
  let seq = 0;
  const add = (row: Omit<Row, 'seq' | 'ms'>) => {
    const ms = Date.parse(row.at);
    if (Number.isFinite(ms)) rows.push({ ...row, ms, seq: seq++ });
  };
  const w = c.w;
  const lights = lightsOf(c);
  const byTarget = new Map(lights.map((t) => [t.target, t] as const));
  const press = c.memory.press;
  if (press) {
    const latest = press.reads.at(-1);
    let detail: string;
    if (!press.output.report || !latest) detail = w.night.summary.noReport;
    else {
      const room = latest.results.filter((r) => byTarget.has(r.target));
      // A light Home tried and couldn't reach was asked all the same.
      const asked = room.filter((r) => r.command !== null || r.status === 'unreachable').length;
      const already = room.filter((r) => r.status === 'already_off').length;
      detail = asked ? count(w.activity.asked, w, asked) : w.activity.askedNone;
      if (asked && already) detail += ` ${count(w.night.summary.already, w, already)}`;
    }
    add({
      key: `press:${press.request}`,
      at: press.at,
      glyph: 'moon',
      title: w.night.title,
      detail,
      tone: null,
      results: Boolean(press.output.report),
    });
    for (const r of c.results.values()) {
      const t = byTarget.get(r.target);
      if (!t) continue;
      const first = firstRead(press, r.target, r.status);
      if (r.status === 'confirmed') {
        const d = t.decision;
        const exact =
          d &&
          d.request === r.command &&
          d.result.kind === 'chosen' &&
          d.result.feedback.status === 'confirmed'
            ? d.result.feedback.at
            : null;
        const late = lateSeconds(press, r.target);
        add({
          key: `result:${r.target}`,
          at: exact ?? first?.at ?? press.at,
          glyph: 'check',
          title: t.name,
          detail: late ? count(w.night.line.late, w, late) : w.night.line.confirmed,
          tone: 'ok',
          results: false,
        });
      } else if (r.status === 'unreachable' || r.status === 'not_confirmed' || r.status === 'refused') {
        add({
          key: `result:${r.target}`,
          at: first?.at ?? press.at,
          glyph: r.status === 'unreachable' ? 'offline' : 'alert',
          title: t.name,
          detail:
            r.status === 'unreachable'
              ? w.detail.offline
              : r.status === 'refused'
                ? w.night.line.refused
                : w.night.line.notConfirmed,
          tone: 'warn',
          results: false,
        });
      }
    }
  }
  const decided = new Set<string>();
  for (const t of lights) {
    const d = t.decision;
    if (!d || c.commands.has(d.request)) continue;
    decided.add(d.request);
    const requested = requestedPower(d);
    if (d.result.kind === 'held') {
      add({
        key: `decision:${d.request}`,
        at: d.at,
        glyph: 'alert',
        title: t.name,
        detail: w.activity.held.replace('{why}', problemDetail(c, d.result.problem) ?? w.detail.waitingHome),
        tone: null,
        results: false,
      });
      continue;
    }
    const feedback = d.result.feedback;
    const mine = isMine(c, t, d);
    const requestedText =
      requested === false ? w.activity.offRequested : requested === true ? w.activity.onRequested : null;
    if (feedback.status === 'pending') {
      if (requestedText)
        add({
          key: `decision:${d.request}`,
          at: d.at,
          glyph: 'clock',
          title: t.name,
          detail: requestedText,
          tone: 'warn',
          results: false,
        });
      continue;
    }
    if (feedback.status === 'no_feedback') {
      // Sent to a light that never reports back: nothing to confirm, and nothing went wrong.
      add({
        key: `decision:${d.request}`,
        at: d.at,
        glyph: 'bulb',
        title: t.name,
        detail: w.activity.noFeedback,
        tone: null,
        results: false,
      });
      continue;
    }
    if (feedback.status !== 'confirmed') {
      add({
        key: `decision:${d.request}`,
        at: d.at,
        glyph: 'alert',
        title: t.name,
        detail: requested === false ? w.night.line.notConfirmed : w.activity.didntChange,
        tone: 'warn',
        results: false,
      });
      continue;
    }
    const chosen = chosenPower(d);
    if (mine && requestedText) {
      add({
        key: `decision:${d.request}:asked`,
        at: d.at,
        glyph: 'clock',
        title: t.name,
        detail: requestedText,
        tone: 'warn',
        results: false,
      });
      add({
        key: `decision:${d.request}`,
        at: feedback.at,
        glyph: 'check',
        title: t.name,
        detail: pastLine(c, d.at, w.why.yours, w.untimed.yours, feedback.at).replace(
          '{value}',
          valueWord(c, chosen ?? false),
        ),
        tone: 'ok',
        results: false,
      });
      continue;
    }
    const value = valueWord(c, chosen ?? false);
    const u = w.untimed;
    const fill = (timed: string, untimed: string) =>
      pastLine(c, d.at, timed, untimed, feedback.at).replace('{value}', value);
    let detail: string;
    let glyph: RoomActivityGlyph = 'bulb';
    switch (d.reason) {
      case 'wall': {
        glyph = 'toggle';
        const r = c.results.get(t.target);
        const back = chosen === true && r?.status === 'confirmed';
        detail = back
          ? pastLine(c, feedback.at, w.why.wallBackOn, u.wallBackOn, feedback.at)
          : pastLine(
              c,
              feedback.at,
              chosen ? w.why.wallOn : w.why.wallOff,
              chosen ? w.why.wallOnNow : w.why.wallOffNow,
              feedback.at,
            );
        break;
      }
      case 'manual':
        detail =
          t.hold?.origin === 'another' ? fill(w.why.other, w.why.otherNow) : fill(w.why.someone, u.someone);
        break;
      case 'rule':
      case 'schedule':
        detail = fill(w.why.routine, u.routine);
        break;
      case 'goal':
        detail = fill(w.why.plan, u.plan);
        break;
      case 'safety':
        detail = fill(w.why.safety, u.safety);
        break;
      default:
        glyph = 'help';
        detail =
          fresh(t, c.now) && t.unavailable !== 'waiting'
            ? readingPower(t) === 'off'
              ? w.why.unknownCheckedOff
              : w.why.unknownCheckedOn
            : w.why.unknownWaiting;
    }
    add({
      key: `decision:${d.request}`,
      at: feedback.at,
      glyph,
      title: t.name,
      detail,
      tone: d.reason === 'unknown' || d.reason === 'hold' ? 'warn' : chosen ? 'lit' : null,
      results: false,
    });
  }
  for (const own of c.memory.own) {
    const t = byTarget.get(own.target);
    if (!t) continue;
    if (own.kind === 'set') {
      if (decided.has(own.request) || own.intent?.action !== 'power') continue;
      add({
        key: `own:${own.request}`,
        at: own.at,
        glyph: 'clock',
        title: t.name,
        detail: own.intent.value ? w.activity.onRequested : w.activity.offRequested,
        tone: 'warn',
        results: false,
      });
      continue;
    }
    const end =
      own.hold && own.kind === 'extend' ? holdEndLine(c, own.hold.end, w.end.resume, w.end.resumeIn) : null;
    add({
      key: `own:${own.request}`,
      at: own.at,
      glyph: own.kind === 'resume' ? 'play' : 'clockPlus',
      title: t.name,
      detail: own.kind === 'resume' ? w.activity.resumed : (end ?? w.end.unknown),
      tone: null,
      results: false,
    });
  }
  // Home's clock still orders what happened when it isn't set; it just can't say at what time of day.
  rows.sort((a, b) => b.ms - a.ms || b.seq - a.seq);
  if (c.clock === 'untrusted') return rows.map(({ ms: _ms, seq: _seq, ...row }) => ({ ...row, time: '' }));
  const minute = (ms: number) => Math.floor(ms / 60_000);
  const minutes = new Map<number, number>();
  for (const r of rows) minutes.set(minute(r.ms), (minutes.get(minute(r.ms)) ?? 0) + 1);
  return rows.map(({ ms, seq: _seq, ...row }) => {
    const shared = (minutes.get(minute(ms)) ?? 0) > 1;
    const seconds = Math.floor(ms / 1000) % 60;
    let time = homeClock(new Date(ms), c.o);
    if (shared && seconds) time += `:${String(seconds).padStart(2, '0')}`;
    return { ...row, time };
  });
}

function activityDays(c: Ctx, rows: readonly RoomActivityRow[]): RoomActivityDay[] {
  // Without a set clock no row's day is known: one list, newest first, under no date.
  if (c.clock === 'untrusted')
    return rows.length ? [{ key: 'recent', title: c.w.recent, date: '', rows: [...rows] }] : [];
  const days: RoomActivityDay[] = [];
  const today = homeDayKey(new Date(c.now), c.o);
  const date = (at: string) =>
    new Intl.DateTimeFormat(c.o.locale ?? undefined, {
      day: 'numeric',
      month: 'long',
      ...(c.o.timeZone ? { timeZone: c.o.timeZone } : {}),
    }).format(new Date(at));
  for (const row of rows) {
    const key = homeDayKey(new Date(row.at), c.o);
    let day = days.find((d) => d.key === key);
    if (!day) {
      const shown = date(row.at);
      day = { key, title: key === today ? c.w.today : shown, date: shown, rows: [] };
      days.push(day);
    }
    (day.rows as RoomActivityRow[]).push(row);
  }
  return days;
}

/* Good night -------------------------------------------------------------------------------------------------- */

export interface RoomReportLine {
  target: string;
  name: string;
  glyph: RoomGlyph;
  value: string;
  detail: string;
  tone: RoomTone;
}

export interface RoomNightPreview {
  message: string;
  lines: readonly RoomReportLine[];
  /** The group action is offered only when nothing would be replaced or repeated. */
  canStart: boolean;
  hint: string;
}

/** What Good night would ask of each light. A preview sends nothing. */
export function roomNightPreview(input: RoomPilotInput): RoomNightPreview {
  const c = context(input);
  const view = roomPilotView(input);
  const targets = lightsOf(c);
  const w = c.w.night;
  const busy = targets.some((t, i) => {
    const v = view.lights[i] as RoomLightView;
    return Boolean(t.hold) || v.check || v.power === 'unknown' || (v.power === 'on' && !v.set);
  });
  const blocked = view.paused || busy || !c.current;
  const n = view.lights.filter((l) => l.power === 'on').length;
  const lines = targets.map((t, i): RoomReportLine => {
    const v = view.lights[i] as RoomLightView;
    let detail: string;
    if (v.check && v.detail) detail = v.detail;
    else if (t.hold) {
      detail = holdEndLine(c, t.hold.end, c.w.end.choice, c.w.end.choiceIn) ?? v.detail ?? w.plan.noChange;
    } else if (v.power === 'off') detail = w.plan.already;
    else if (blocked) detail = w.plan.noChange;
    else detail = w.plan.turnOff;
    return {
      target: t.target,
      name: t.name,
      glyph: v.glyph,
      value: v.value,
      detail,
      tone: v.power === 'on' ? 'lit' : null,
    };
  });
  const message = !targets.length
    ? w.none
    : view.paused
      ? w.paused
      : blocked
        ? w.blocked
        : n === 0
          ? count(w.allOff, c.w, targets.length)
          : count(w.ask, c.w, n, { room: input.roomName });
  return { message, lines, canStart: !blocked && n > 0, hint: w.hint };
}

export interface RoomNightResults {
  summary: string;
  /** `Living room · 22:00`; only the room while Home's clock isn't set. */
  when: string;
  lines: readonly RoomReportLine[];
  /** A light that reported off for this press and is on again now, with why. */
  changed: readonly string[];
  /** Every light confirmed or was already off: nothing left to check. */
  complete: boolean;
}

/** The result for each light of this visit's press, kept apart from what each light reads now. */
export function roomNightResults(input: RoomPilotInput): RoomNightResults | null {
  const press = input.memory.press;
  if (!press) return null;
  const c = context(input);
  const w = c.w.night;
  const view = roomPilotView(input);
  const targets = lightsOf(c);
  const when =
    c.clock === 'untrusted'
      ? input.roomName
      : w.when.replace('{room}', input.roomName).replace('{time}', clock(c, press.at));
  if (!press.output.report || !press.reads.length)
    return { summary: w.summary.noReport, when, lines: [], changed: [], complete: true };
  const lines: RoomReportLine[] = [];
  const counts = { confirmed: 0, already: 0, pending: 0, problem: 0 };
  for (const t of targets) {
    const r = c.results.get(t.target);
    const status = r?.status ?? 'unknown';
    const glyph = glyphOf(t.name);
    const line = (value: string, detail: string, tone: RoomTone) =>
      lines.push({ target: t.target, name: t.name, glyph, value, detail, tone });
    switch (status) {
      case 'confirmed': {
        counts.confirmed++;
        const late = lateSeconds(press, t.target);
        line(w.outcome.off, late ? count(w.line.late, c.w, late) : w.line.confirmed, 'ok');
        break;
      }
      case 'already_off':
        counts.already++;
        line(c.w.value.off, w.line.already, null);
        break;
      case 'pending':
        counts.pending++;
        line(w.outcome.pending, w.line.waiting, 'warn');
        break;
      case 'not_confirmed':
        counts.problem++;
        line(w.outcome.unconfirmed, w.line.notConfirmed, 'warn');
        break;
      case 'unreachable':
        counts.problem++;
        line(w.outcome.offline, w.line.unreachable, 'warn');
        break;
      case 'refused':
        counts.problem++;
        line(w.outcome.refused, w.line.refused, 'warn');
        break;
      case 'held':
        counts.problem++;
        line(w.outcome.skipped, w.line.held, null);
        break;
      case 'unsupported':
        counts.problem++;
        line(w.outcome.unavailable, w.line.unsupported, null);
        break;
      default:
        counts.problem++;
        line(w.outcome.unknown, w.line.unknown, 'warn');
    }
  }
  const s = w.summary;
  const off = counts.confirmed + counts.already;
  let summary: string;
  if (counts.pending) {
    const parts: string[] = [];
    if (counts.confirmed) parts.push(count(s.confirmed, c.w, counts.confirmed));
    if (counts.already) parts.push(count(s.alreadyBrief, c.w, counts.already));
    parts.push(count(s.waiting, c.w, counts.pending));
    summary = parts.join(' ');
  } else if (counts.problem) {
    summary = off
      ? `${count(s.reported, c.w, off)} ${count(s.needsLook, c.w, counts.problem)}`
      : count(s.needsLook, c.w, counts.problem);
  } else if (!counts.already) summary = count(s.allReported, c.w, counts.confirmed);
  else if (!counts.confirmed) summary = count(s.allAlready, c.w, counts.already);
  else summary = `${count(s.confirmed, c.w, counts.confirmed)} ${count(s.already, c.w, counts.already)}`;
  const changed = targets.flatMap((t, i) => {
    const r = c.results.get(t.target);
    const v = view.lights[i] as RoomLightView;
    if (v.power !== 'on' || (r?.status !== 'confirmed' && r?.status !== 'already_off')) return [];
    return [w.onNow.replace('{name}', t.name).replace('{why}', v.why)];
  });
  return {
    summary,
    when,
    lines,
    changed,
    complete: targets.length > 0 && counts.pending === 0 && counts.problem === 0,
  };
}

/* Choices ----------------------------------------------------------------------------------------------------- */

export type RoomChoiceKind = 'set' | 'resume' | 'extend';

/**
 * The request a choice sends for review: Home resolves the duration and approves the end. `on` picks Turn on or Turn
 * off where the light offers them apart (`turn`); without it a set is the light's switch, and none without one.
 */
export function roomChoiceRequest(
  light: Pick<RoomLightView, 'target' | 'revision' | 'set'> & Partial<Pick<RoomLightView, 'turn'>>,
  kind: RoomChoiceKind,
  request: string,
  on?: boolean,
): TargetRequest | null {
  if (kind === 'set') {
    const set =
      on === undefined ? light.set : ([light.set, ...(light.turn ?? [])].find((t) => t?.on === on) ?? null);
    if (!set) return null;
    return {
      target: light.target as TargetRequest['target'],
      revision: light.revision,
      request,
      choice: { kind: 'set', intent: { action: 'power', value: set.on } },
    };
  }
  return {
    target: light.target as TargetRequest['target'],
    revision: light.revision,
    request,
    choice: kind === 'resume' ? { kind: 'resume' } : { kind: 'extend', seconds: ROOM_EXTEND_SECONDS },
  };
}

/** Whether the room read still allows this request now (a preflight; Home checks again). */
export function roomChoiceFits(input: RoomPilotInput, request: TargetRequest): boolean {
  const c = context(input);
  if (!c.current) return false;
  const t = c.targets.find((x) => x.target === request.target);
  if (!t || (request.choice.kind === 'extend' && !extendable(c, t))) return false;
  // Home's mark for a light it can set without its state is for apps from 2.46 only.
  if (t.manualWithoutState && c.minor < HOME_NATIVE_CONTROL_MINOR) return false;
  return targetRequestFits(t, request, c.now, c.clock);
}

export interface RoomReviewView {
  title: string;
  /** `Now · On. The wall switch turned it back on at 22:01.`, without the time while Home's clock isn't set. */
  sub: string;
  current: string;
  proposed: string;
  hint: string;
  confirm: string;
  /** Whether the review has expired at Home's clock: then it must be asked again. */
  expired: boolean;
}

/** A review Home answered, in words: the current and proposed ends are Home's own, never the app's. */
export function roomReviewView(
  input: RoomPilotInput,
  review: Extract<TargetReview, { status: 'review' }>,
  kind: RoomChoiceKind,
): RoomReviewView | null {
  const c = context(input);
  const view = roomPilotView(input);
  const light = view.lights.find((l) => l.target === review.request.target);
  if (!light) return null;
  const w = c.w;
  const action =
    kind === 'resume'
      ? w.act.resume
      : kind === 'extend'
        ? w.act.extend
        : review.request.choice.kind === 'set' &&
            review.request.choice.intent.action === 'power' &&
            review.request.choice.intent.value
          ? w.act.turnOn
          : w.act.turnOff;
  const endWord = (end: HoldEnd | null, none: string) => {
    if (!end) return none;
    if ('at' in end) return roomEndAt(c, end.at);
    return end.kind === 'session' ? w.end.session : w.end.notKnown;
  };
  let hint: string;
  if (kind === 'resume') hint = w.review.resume;
  else if (kind === 'extend') hint = w.review.extend;
  else if (!review.proposed) hint = w.review.setNone;
  else if ('at' in review.proposed)
    hint = roomEndLine(c, review.proposed.at, w.review.setUntil, w.review.setFor);
  else hint = review.proposed.kind === 'session' ? w.review.setSession : w.review.setLater;
  return {
    title: `${action} · ${light.name}`,
    sub: `${w.review.now} · ${light.value}. ${light.why}`,
    current: endWord(review.current, w.review.noPause),
    proposed: endWord(review.proposed, w.review.now),
    hint,
    confirm: action,
    expired: Date.parse(review.expires) <= c.now,
  };
}

/** Why Home refused a review or a choice, in words; nothing was sent. */
export function roomRefusalText(problem: TargetProblem, locale?: string | null): string {
  const w = homeRoomWords(locale).notice;
  switch (problem) {
    case 'changed':
    case 'expired':
      return w.changed;
    case 'paused':
    case 'restore':
      return w.pausedNothing;
    case 'not_allowed':
      return w.notAllowed;
    case 'stale':
    case 'missing':
      return w.stale;
    case 'untrusted_clock':
      return w.clockNothing;
    default:
      return w.nothingSent;
  }
}
