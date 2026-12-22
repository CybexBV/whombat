/**
 * Whombat Home on each screen (Home API 2.13; docs/design-handoff/home-everywhere/): Home answers “What needs me and
 * what happens next?”, Routines “What does the household want?”, Energy “Why did comfort, charging or cost come out
 * this way?”, Activity “What did Home decide, why, and what replied later?”, and Settings keeps the person's own
 * privacy apart from the owner's setup, replacement impact and diagnostics. The shared wall and the phone's snapshot
 * widget get only their own expiring projection, with neutral labels.
 *
 * Pure, so the web and the phone show the same: everything is built from what Home supplied (`targets` read across
 * the house at Home's clock, `plans`, `rules.decisions`, `devices.impact`, `energy.diagnostics`, `targets.shared`).
 * Nothing is inferred from an absent reading, a rule's name or the phone's clock: a missing price, reading or reply
 * stays unknown, a plan never counts as a result, and a preview never appears in Up next. Home API 2.13 has no call
 * that saves a household preference, so every edit here is a preview.
 */
import {
  type DecisionEvidence,
  type EnergyTariff,
  HOME_TARGETS_MINOR,
  type HouseholdGoal,
  type LogicalTarget,
  type PlansPage,
  type RuleDecisions,
  type SourceFreshness,
  type SpecialistPlan,
  type TargetClock,
  type TargetDecision,
  type TargetIntent,
  type TargetPermissions,
  type TargetProblem,
  TargetsPage,
  targetView,
} from '@whombat/home-api/v2';
import { formatHomeNumber, formatHomeWatts } from '../homeBox/format';
import type { HomeViewOptions } from '../homeBox/when';
import { homeClock, homeDayKey } from '../homeBox/when';
import { HOME_BIG_HOME_WORDS } from '../i18n/messages/homeBigHome';
import { HOME_HOUSEHOLD_WORDS } from '../i18n/messages/homeHousehold';
import { clientTree, type ReadTree } from '../i18n/tree';
import {
  homeRoomWords,
  ROOM_TARGET_PAGES_MAX,
  RoomReadError,
  type RoomTargetsPage,
  roomEndLine,
} from './roomPilot';

export type HouseholdWords = ReadTree<typeof HOME_HOUSEHOLD_WORDS.tree>;

/** The household views' words in a locale. */
export function homeHouseholdWords(locale?: string | null): HouseholdWords {
  return clientTree(locale, HOME_HOUSEHOLD_WORDS);
}

/** The five everyday places, in the order the tabs show them. Settings sits apart. */
export const HOUSEHOLD_PLACES = ['home', 'rooms', 'routines', 'energy', 'activity'] as const;
export type HouseholdPlace = (typeof HOUSEHOLD_PLACES)[number];

/** Whether a Home box speaks the household views (Home API 2.13 or later); older ones keep their pages. */
export function householdSpoken(minor: number | null | undefined): boolean {
  return typeof minor === 'number' && Number.isSafeInteger(minor) && minor >= HOME_TARGETS_MINOR;
}

/** Fills `{name}` placeholders; a placeholder without a value stays as it is. */
export function fillHousehold(text: string, vars: Record<string, string | number>): string {
  return text.replace(/\{(\w+)\}/g, (all, key: string) => (key in vars ? String(vars[key]) : all));
}
const fill = fillHousehold;

/* Reading the house ---------------------------------------------------------------------------------------------- */

/** Every room's targets, page by page, as `targets {}` answered them. */
export interface HouseTargets {
  pages: readonly RoomTargetsPage[];
}

/**
 * Reads every page of the person's targets across the house with `read` (`targets {after}`), checking each against
 * the contract. The pages must agree on the person's permissions and never repeat a target or channel.
 */
export async function readHouseTargets(
  read: (after: string | undefined) => Promise<unknown>,
  clock: () => number = () => Date.now(),
): Promise<HouseTargets> {
  const pages: RoomTargetsPage[] = [];
  const seen = new Set<string>();
  const channels = new Set<string>();
  let after: string | undefined;
  for (let i = 0; i < ROOM_TARGET_PAGES_MAX; i++) {
    const parsed = TargetsPage.safeParse(await read(after));
    if (!parsed.success) throw new RoomReadError('invalid page');
    const page = parsed.data;
    const first = pages[0]?.page;
    if (first && JSON.stringify(first.permissions) !== JSON.stringify(page.permissions))
      throw new RoomReadError('permissions changed between pages');
    for (const t of page.targets) {
      if (seen.has(t.target)) throw new RoomReadError('repeated target');
      seen.add(t.target);
      for (const c of Object.values(t.channels)) {
        if (channels.has(c)) throw new RoomReadError('repeated channel');
        channels.add(c);
      }
    }
    pages.push({ page, receivedAt: clock() });
    if (page.next === null) return { pages };
    if (page.next === after) throw new RoomReadError('cursor repeated');
    after = page.next;
  }
  throw new RoomReadError('too many pages');
}

/** Every target of the house read, in Home's order. */
export function houseTargetList(house: HouseTargets | null): LogicalTarget[] {
  return house ? house.pages.flatMap((p) => p.page.targets) : [];
}

/** Whether Home's calendar clock is set (from 2.46; an older box doesn't say, and its times are shown as they are). */
function houseClock(house: HouseTargets | null): TargetClock {
  return house?.pages.some(({ page }) => page.clock === 'untrusted') ? 'untrusted' : 'trusted';
}

/** Home's clock now: each page's own time plus what passed since it arrived, never the phone's clock itself. */
export function houseHomeNow(house: HouseTargets | null, localNow: number): number {
  if (!house?.pages.length) return localNow;
  let now = Number.NEGATIVE_INFINITY;
  for (const { page, receivedAt } of house.pages)
    now = Math.max(now, Date.parse(page.at) + Math.max(0, localNow - receivedAt));
  return now;
}

/** The person's permissions as Home derived them for this session; null before the first read. */
export function housePermissions(house: HouseTargets | null): TargetPermissions | null {
  return house?.pages[0]?.page.permissions ?? null;
}

/** Earliest valid snapshot time (`at`) across the house read's pages; null when the time is unknown. */
export function houseSnapshotAt(house: HouseTargets | null): number | null {
  if (!house?.pages.length || houseClock(house) === 'untrusted') return null;
  let earliest = Number.POSITIVE_INFINITY;
  for (const { page } of house.pages) {
    const at = Date.parse(page.at);
    if (Number.isFinite(at) && at < earliest) earliest = at;
  }
  return Number.isFinite(earliest) ? earliest : null;
}

/** Whether a single source freshness window is valid and fresh at `now` (Home's clock). */
export function sourceFresh(f: SourceFreshness, now: number): boolean {
  if (f.state !== 'fresh') return false;
  const at = Date.parse(f.at);
  const until = Date.parse(f.validUntil);
  return Number.isFinite(at) && Number.isFinite(until) && at <= now && now < until;
}

/**
 * Milliseconds until the next page expiry or fresh reading/dependency expiry on Home's clock, or null when nothing
 * currently valid is scheduled to expire. Used by screens to flip immediately to cached/stale at the exact boundary.
 */
export function houseNextTransitionMs(house: HouseTargets | null, localNow: number): number | null {
  if (!house?.pages.length) return null;
  const now = houseHomeNow(house, localNow);
  let next = Number.POSITIVE_INFINITY;
  const consider = (iso: string) => {
    const at = Date.parse(iso);
    if (Number.isFinite(at) && at > now && at < next) next = at;
  };
  for (const { page } of house.pages) {
    consider(page.expires);
    for (const t of page.targets) {
      if (t.state.basis !== 'unknown' && t.state.freshness.state === 'fresh')
        consider(t.state.freshness.validUntil);
      for (const d of t.dependencies)
        if (d.required && d.freshness.state === 'fresh') consider(d.freshness.validUntil);
    }
  }
  return Number.isFinite(next) ? Math.max(50, next - now + 20) : null;
}

/** Whether the house read can still be acted on: every page valid, not ahead of Home's clock and not expired. */
export function houseCurrent(minor: number, house: HouseTargets | null, localNow: number): boolean {
  if (!house?.pages.length) return false;
  const now = houseHomeNow(house, localNow);
  return house.pages.every(({ page }) => targetView(minor, page, now).view === 'targets');
}

/* Shared pieces -------------------------------------------------------------------------------------------------- */

export type HouseholdGlyph =
  | 'house'
  | 'armchair'
  | 'calendar'
  | 'zap'
  | 'history'
  | 'settings'
  | 'lamp'
  | 'blinds'
  | 'thermometer'
  | 'car'
  | 'battery'
  | 'gauge'
  | 'plug'
  | 'clock'
  | 'moon'
  | 'sliders'
  | 'users'
  | 'shield'
  | 'activity'
  | 'lock'
  | 'wifiOff'
  | 'pause'
  | 'help'
  | 'check'
  | 'alert'
  | 'fan';

export type HouseholdTone = 'amber' | 'sage' | 'lilac' | null;

/** Where a row or notice leads: a place, a room, the existing rules, or nowhere. */
export type HouseholdLink =
  | { kind: 'place'; place: HouseholdPlace | 'settings' }
  | { kind: 'room'; room: string }
  | { kind: 'advanced' }
  | null;

export interface HouseholdRow {
  id: string;
  glyph: HouseholdGlyph;
  tone: HouseholdTone;
  title: string;
  detail: string;
  to: HouseholdLink;
}

/** Something that needs the person, with the next action that helps. */
export interface HouseholdNotice {
  id: string;
  glyph: HouseholdGlyph;
  title: string;
  detail: string;
  action: { label: string; to: Exclude<HouseholdLink, null> } | null;
}

/** What the household views read. Each part is optional: a missing one shows as unknown, never as a guess. */
export interface HouseholdInput {
  minor: number;
  house: HouseTargets | null;
  plans: PlansPage | null;
  decisions?: RuleDecisions | null;
  /** Room id → name, from the Home box's rooms. */
  rooms: ReadonlyMap<string, string>;
  /** Rule id → name, from the Home box's rules. */
  rules?: ReadonlyMap<string, string>;
  /** Device id → name, for replies to a routine's decision. */
  devices?: ReadonlyMap<string, string>;
  /** This app's own clock (only to measure the time since each page arrived). */
  localNow: number;
  o: HomeViewOptions;
  /** The battery's last reported charge, when Home supplied one; null when it said it has none. */
  battery?: { percent: number; freshness?: SourceFreshness } | null;
  /** The person's tariff when Home answered `energy.tariff`; undefined while unknown. */
  tariff?: EnergyTariff | null;
  /** Home is being asked for the tariff now (a refresh waits for the session): the price says so, not “isn't set”. */
  tariffAsking?: boolean;
}

interface Ctx {
  w: HouseholdWords;
  o: HomeViewOptions;
  now: number;
  /** While `untrusted`, an end reads as the time left on Home's clock and nothing that happened has a time of day. */
  clock: TargetClock;
  targets: readonly LogicalTarget[];
  byId: ReadonlyMap<string, LogicalTarget>;
  rooms: ReadonlyMap<string, string>;
  goals: readonly HouseholdGoal[];
}

function ctxOf(input: HouseholdInput): Ctx {
  const targets = houseTargetList(input.house);
  return {
    w: homeHouseholdWords(input.o.locale),
    o: input.o,
    now: houseHomeNow(input.house, input.localNow),
    clock: houseClock(input.house),
    targets,
    byId: new Map(targets.map((t) => [t.target, t])),
    rooms: input.rooms,
    goals: input.plans?.goals ?? [],
  };
}

function clock(c: Pick<Ctx, 'o'>, at: string | number): string {
  return homeClock(typeof at === 'number' ? new Date(at).toISOString() : at, c.o);
}

/** A time in Home's clock: today's time, or the day and time further away. */
function whenText(c: Pick<Ctx, 'o' | 'now'>, at: string): string {
  if (homeDayKey(new Date(at), c.o) === homeDayKey(new Date(c.now), c.o)) return homeClock(at, c.o);
  return dayAndTime(c, at);
}

/** The day and the time (“Tue 22 Dec 15:45”), also today. */
function dayAndTime(c: Pick<Ctx, 'o'>, at: string): string {
  const day = new Intl.DateTimeFormat(c.o.locale ?? undefined, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    ...(c.o.timeZone ? { timeZone: c.o.timeZone } : {}),
  }).format(new Date(at));
  return `${day} ${homeClock(at, c.o)}`;
}

/** “As of 12 Dec, 22:01” for a saved read. */
export function householdAsOf(at: number, o: HomeViewOptions): string {
  const w = homeHouseholdWords(o.locale);
  const date = new Intl.DateTimeFormat(o.locale ?? undefined, {
    day: 'numeric',
    month: 'short',
    ...(o.timeZone ? { timeZone: o.timeZone } : {}),
  })
    .format(new Date(at))
    .replace(/\.$/, '');
  return fill(w.stamp.asOf, { date, time: homeClock(new Date(at), o) });
}

/** A number with at most one decimal, trailing zero dropped (21 °C, 21.1 °C; 21,1 °C in Dutch). */
function short(value: number, locale?: string | null): string {
  return formatHomeNumber(value, Number.isInteger(value) ? 0 : 1, locale);
}

function degrees(value: number, c: Pick<Ctx, 'o'>): string {
  return `${short(value, c.o.locale)} °C`;
}

/** A reading in words: “On”, “21.1 °C”, “60%”, “7 A”, “1.4 kW”. */
function readingText(
  reading: { kind: string; value?: number; unit?: string; on?: boolean; open?: boolean; state?: string },
  c: Pick<Ctx, 'o' | 'w'>,
): string {
  if (reading.kind === 'on') return reading.on ? c.w.shared.on : c.w.shared.off;
  if (reading.kind === 'open') return reading.open ? c.w.act.open : c.w.act.close;
  if (reading.kind === 'number' && typeof reading.value === 'number') {
    if (reading.unit === 'W') return formatHomeWatts(reading.value, c.o.locale);
    const unit = reading.unit === '%' ? '%' : reading.unit ? ` ${reading.unit}` : '';
    return `${short(reading.value, c.o.locale)}${unit}`;
  }
  if (reading.kind === 'state' && reading.state) return reading.state;
  return c.w.comfort.unknown;
}

const KIND_GLYPH: Record<LogicalTarget['kind'], HouseholdGlyph> = {
  light: 'lamp',
  blind: 'blinds',
  climate: 'thermometer',
  charging: 'car',
  plug: 'plug',
  ventilation: 'fan',
  sensor: 'gauge',
  unknown: 'help',
};

function fresh(t: LogicalTarget, now: number): boolean {
  if (t.state.basis === 'unknown') return false;
  return sourceFresh(t.state.freshness, now);
}

function dependenciesFresh(t: LogicalTarget, now: number): boolean {
  return t.dependencies.every((d) => !d.required || sourceFresh(d.freshness, now));
}

function planCurrent(p: SpecialistPlan, now: number): boolean {
  const at = Date.parse(p.at);
  const exp = Date.parse(p.expires);
  return Number.isFinite(at) && Number.isFinite(exp) && at <= now && now < exp;
}

/** A light's power now: from a fresh switch or brightness (%) reading only; a stale or non-% one is unknown. */
function powerNow(t: LogicalTarget, now: number): 'on' | 'off' | 'unknown' {
  if (!fresh(t, now) || t.state.basis === 'unknown') return 'unknown';
  const r = t.state.reading;
  if (r.kind === 'on') return r.on ? 'on' : 'off';
  if (r.kind === 'number' && r.unit === '%') return r.value > 0 ? 'on' : 'off';
  return 'unknown';
}

/** A climate target's measured temperature, only from a fresh reading in °C. */
function temperatureNow(t: LogicalTarget, now: number): number | null {
  if (t.kind !== 'climate' || !fresh(t, now) || t.state.basis === 'unknown') return null;
  const r = t.state.reading;
  return r.kind === 'number' && r.unit === '°C' ? r.value : null;
}

function roomName(c: Ctx, room: string | null): string | null {
  return room === null ? null : (c.rooms.get(room) ?? null);
}

/** The comfort goal for a room: its own, else the whole home's. */
export function householdComfortGoal(
  goals: readonly HouseholdGoal[],
  room: string | null,
): { minC: number; maxC: number } | null {
  const comfort = goals.filter((g) => g.wanted.kind === 'comfort');
  const pick =
    comfort.filter((g) => g.room === room).sort((a, b) => a.priority - b.priority)[0] ??
    comfort.filter((g) => g.room === null).sort((a, b) => a.priority - b.priority)[0];
  return pick && pick.wanted.kind === 'comfort' ? { minC: pick.wanted.minC, maxC: pick.wanted.maxC } : null;
}

function band(c: Pick<Ctx, 'o'>, goal: { minC: number; maxC: number }): string {
  return `${short(goal.minC, c.o.locale)}–${short(goal.maxC, c.o.locale)} °C`;
}

/** “Within the 20–22 °C goal”, below, above, no goal, or unknown without a fresh reading. */
function comfortText(c: Ctx, t: LogicalTarget): { text: string; tone: HouseholdTone } {
  const value = temperatureNow(t, c.now);
  if (value === null) return { text: c.w.comfort.unknown, tone: null };
  const goal = householdComfortGoal(c.goals, t.room);
  if (!goal) return { text: c.w.comfort.noGoal, tone: null };
  const b = band(c, goal);
  if (value < goal.minC) return { text: fill(c.w.comfort.below, { band: b }), tone: 'amber' };
  if (value > goal.maxC) return { text: fill(c.w.comfort.above, { band: b }), tone: 'amber' };
  return { text: fill(c.w.comfort.within, { band: b }), tone: 'sage' };
}

function climateRow(c: Ctx, t: LogicalTarget): HouseholdRow {
  const value = temperatureNow(t, c.now);
  const comfort = comfortText(c, t);
  const room = roomName(c, t.room) ?? t.name;
  // A thermostat's reading is often what it is set to, which is no measurement of the room.
  const words =
    t.state.basis !== 'unknown' && t.state.source === t.channels.setpoint
      ? clientTree(c.o.locale, HOME_BIG_HOME_WORDS).comfort.setTo
      : c.w.comfort.measured;
  return {
    id: `climate:${t.target}`,
    glyph: 'thermometer',
    tone: comfort.tone,
    title: value === null ? room : fill(words, { room, value: degrees(value, c) }),
    detail: comfort.text,
    to: { kind: 'place', place: 'energy' },
  };
}

/**
 * Comfort at home: a row for each room with a comfort goal of its own or a temperature Home knows now. The thermostats
 * that haven't said what they're set to are one line together, instead of a row each that says nothing.
 */
function comfortAtHome(c: Ctx): { rows: HouseholdRow[]; rest: string | null } {
  const w = clientTree(c.o.locale, HOME_BIG_HOME_WORDS).comfort;
  const rows: HouseholdRow[] = [];
  let unsaid = 0;
  // Said once, but too long ago to go by.
  let old = false;
  for (const t of c.targets) {
    if (t.kind !== 'climate') continue;
    const row = climateRow(c, t);
    const goal = c.goals.some((g) => g.wanted.kind === 'comfort' && g.room !== null && g.room === t.room)
      ? householdComfortGoal(c.goals, t.room)
      : null;
    if (temperatureNow(t, c.now) !== null) rows.push(row);
    else if (goal)
      // Nothing was measured here to be out of date: only what the thermostat is set to is missing.
      rows.push(
        t.state.basis === 'unknown' || t.state.source === t.channels.setpoint
          ? { ...row, detail: fill(w.goalUnsaid, { band: band(c, goal) }) }
          : row,
      );
    // A valve or a fan that can't be set to a temperature has nothing to say about one.
    else if (t.channels.setpoint !== undefined) {
      unsaid++;
      old ||= t.state.basis !== 'unknown';
    }
  }
  return { rows, rest: unsaid ? (old ? w.unsaidLately(unsaid) : w.unsaid(unsaid)) : null };
}

/** What an intent asks, in words: “turn Reading lamp off”, “set Living room to 21 °C”. */
function intentText(c: Pick<Ctx, 'w' | 'o'>, intent: TargetIntent, name: string): string {
  switch (intent.action) {
    case 'power':
      return fill(intent.value ? c.w.intent.on : c.w.intent.off, { name });
    case 'stop':
      return fill(c.w.intent.stop, { name });
    case 'setpoint':
      return fill(c.w.intent.setpoint, { name, value: degrees(intent.value, c) });
    case 'current':
      return fill(c.w.intent.current, { name, value: short(intent.value, c.o.locale) });
    default:
      return fill(c.w.intent.level, { name, value: short(intent.value, c.o.locale) });
  }
}

const capital = (s: string) => (s ? s.charAt(0).toLocaleUpperCase() + s.slice(1) : s);

function problemText(c: Pick<Ctx, 'w'>, problem: TargetProblem): string {
  return c.w.problem[problem];
}

function goalName(c: Ctx, goal: HouseholdGoal | undefined): string {
  if (!goal) return c.w.goal.otherGoal;
  switch (goal.wanted.kind) {
    case 'charge':
      return c.w.goal.chargeShort;
    case 'comfort': {
      const room = roomName(c, goal.room);
      return room ? fill(c.w.goal.roomGoal, { room }) : c.w.goal.homeGoal;
    }
    case 'power_limit':
      return c.w.goal.limitGoal;
    default:
      return c.w.goal.otherGoal;
  }
}

/** Every goal a plan can't reach now, once each, with why in Home's own terms. */
function blockedGoals(c: Ctx, plans: PlansPage | null): HouseholdNotice[] {
  if (!plans) return [];
  const out = new Map<string, HouseholdNotice>();
  for (const plan of plans.plans) {
    if (!planCurrent(plan, c.now)) continue;
    const problems = [
      ...new Set(
        plan.steps
          .map((s) => s.blocked)
          // A pause has its own banner; it isn't the goal's problem.
          .filter((p): p is TargetProblem => p !== null && p !== 'paused' && p !== 'restore'),
      ),
    ];
    if (!problems.length) continue;
    for (const id of plan.goals) {
      if (out.has(id)) continue;
      const goal = c.goals.find((g) => g.goal === id);
      // A limit is kept by not acting, so a step Home can't take never puts it out of reach.
      if (goal && (goal.wanted.kind === 'power_limit' || goal.wanted.kind === 'quiet')) continue;
      const why = problems.map((p) => problemText(c, p)).join(' ');
      out.set(id, {
        id: `goal:${id}`,
        glyph: plan.specialist === 'charging' ? 'car' : plan.specialist === 'climate' ? 'thermometer' : 'zap',
        title: fill(c.w.home.goalBlocked, { goal: goalName(c, goal) }),
        detail: fill(c.w.home.goalBlockedDetail, { why }),
        action: { label: c.w.act.seeEnergy, to: { kind: 'place', place: 'energy' } },
      });
    }
  }
  return [...out.values()];
}

/** The pause that holds the whole home, if Home reports one. */
export function householdPause(house: HouseTargets | null): 'paused' | 'restore' | null {
  const targets = houseTargetList(house);
  if (targets.some((t) => t.unavailable === 'restore')) return 'restore';
  if (targets.length && targets.some((t) => t.unavailable === 'paused' || t.handover.state === 'paused'))
    return 'paused';
  return null;
}

/* Home ------------------------------------------------------------------------------------------------------------ */

export interface HouseholdHomeView {
  /** Live and Home's time, or “As of” once the house read expired. */
  stamp: string;
  /** Whether the house read is still current at Home's clock. */
  current: boolean;
  pause: 'paused' | 'restore' | null;
  /** The first needs the person most; empty when nothing does. */
  attention: HouseholdNotice[];
  around: HouseholdRow[];
  /** Home's own next changes and pause ends. Never a preview or proposal. */
  upNext: HouseholdRow[];
  lastReply: HouseholdRow | null;
}

function targetNotices(c: Ctx): HouseholdNotice[] {
  const out: HouseholdNotice[] = [];
  for (const t of c.targets) {
    const to = t.room
      ? ({ kind: 'room', room: t.room } as const)
      : ({ kind: 'place', place: 'rooms' } as const);
    const action = { label: c.w.act.openRoom, to };
    if (t.unavailable === 'offline')
      out.push({
        id: `offline:${t.target}`,
        glyph: 'wifiOff',
        title: fill(c.w.home.notReplying, { name: t.name }),
        detail: c.w.home.notReplyingDetail,
        action,
      });
    else if (t.unavailable === 'other_writer' || t.handover.state === 'interrupted')
      out.push({
        id: `writer:${t.target}`,
        glyph: 'shield',
        title: fill(c.w.home.otherWriter, { name: t.name }),
        detail: c.w.home.otherWriterDetail,
        action,
      });
    else if (
      t.kind !== 'unknown' &&
      t.unavailable !== 'paused' &&
      t.unavailable !== 'restore' &&
      t.unavailable !== 'unsupported' &&
      (t.unavailable === 'stale' ||
        t.unavailable === 'missing' ||
        (t.state.basis !== 'unknown' && !fresh(t, c.now)) ||
        !dependenciesFresh(t, c.now))
    )
      out.push({
        id: `stale:${t.target}`,
        glyph: 'clock',
        title: fill(c.w.home.oldReading, { name: t.name }),
        detail: c.w.home.oldReadingDetail,
        action,
      });
  }
  return out;
}

function roomRows(c: Ctx): HouseholdRow[] {
  const rows: HouseholdRow[] = [];
  const order: string[] = [];
  const lights = new Map<string, LogicalTarget[]>();
  for (const t of c.targets) {
    if (t.room === null) continue;
    if (!lights.has(t.room)) {
      lights.set(t.room, []);
      order.push(t.room);
    }
    if (t.kind === 'light') lights.get(t.room)?.push(t);
  }
  for (const room of order) {
    const list = lights.get(room) ?? [];
    if (!list.length) continue;
    const powers = list.map((t) => powerNow(t, c.now));
    const on = powers.filter((p) => p === 'on').length;
    const unknown = powers.filter((p) => p === 'unknown').length;
    rows.push({
      id: `room:${room}`,
      glyph: 'armchair',
      tone: on > 0 ? 'amber' : null,
      title: roomName(c, room) ?? room,
      detail: unknown
        ? fill(c.w.home.lightsUnknown, { on, unknown })
        : fill(c.w.home.lightsOn, { on, total: list.length }),
      to: { kind: 'room', room },
    });
  }
  return rows;
}

/**
 * While Home's clock isn't set, show time left or an unknown end. Only a trusted end can expire a pause here.
 */
function holdRows(c: Ctx): HouseholdRow[] {
  const rows: { at: number; row: HouseholdRow }[] = [];
  for (const t of c.targets) {
    const hold = t.hold;
    if (!hold || hold.origin === 'protection') continue;
    const end = hold.end;
    if ('at' in end) {
      const at = Date.parse(end.at);
      if (!Number.isFinite(at)) continue;
      const untrusted = c.clock === 'untrusted';
      if (!untrusted && at <= c.now) continue;
      const room = homeRoomWords(c.o.locale);
      rows.push({
        at: untrusted && at <= c.now ? Number.POSITIVE_INFINITY : at,
        row: {
          id: `hold:${t.target}`,
          glyph: 'clock',
          tone: null,
          title: t.name,
          detail: untrusted
            ? roomEndLine(
                { w: room, o: c.o, now: c.now, clock: c.clock },
                end.at,
                c.w.home.resumes,
                room.end.resumeIn,
              )
            : fill(c.w.home.resumes, { time: whenText(c, end.at) }),
          to: t.room ? { kind: 'room', room: t.room } : null,
        },
      });
    } else if (end.kind === 'session')
      rows.push({
        at: Number.POSITIVE_INFINITY,
        row: {
          id: `hold:${t.target}`,
          glyph: 'clock',
          tone: null,
          title: t.name,
          detail: c.w.home.resumesSession,
          to: t.room ? { kind: 'room', room: t.room } : null,
        },
      });
  }
  return rows.sort((a, b) => a.at - b.at).map((r) => r.row);
}

const SPECIALIST_GLYPH: Record<string, HouseholdGlyph> = {
  climate: 'thermometer',
  charging: 'car',
  energy: 'zap',
  lighting: 'lamp',
  ventilation: 'fan',
};

/** Home's own coming steps (never a proposal), soonest first. */
function planRows(c: Ctx, plans: PlansPage | null, limit: number): HouseholdRow[] {
  if (!plans) return [];
  const steps = plans.plans
    .filter((p) => planCurrent(p, c.now))
    .flatMap((p) =>
      p.steps
        .filter((s) => s.blocked === null && Date.parse(s.at) >= c.now)
        .map((s) => ({ s, specialist: p.specialist })),
    )
    .sort((a, b) => Date.parse(a.s.at) - Date.parse(b.s.at))
    .slice(0, limit);
  return steps.map(({ s, specialist }) => {
    const name = c.byId.get(s.target)?.name ?? c.w.specialist[specialist];
    return {
      id: `step:${s.target}:${s.at}`,
      glyph: SPECIALIST_GLYPH[specialist] ?? 'calendar',
      tone: 'lilac',
      title: capital(intentText(c, s.intent, name)),
      detail: whenText(c, s.at),
      to: { kind: 'place', place: 'routines' },
    };
  });
}

function readingMatchesIntent(
  chosen: TargetIntent,
  reading: { kind: string; on?: boolean; state?: string; value?: number; unit?: string },
): boolean {
  if (chosen.action === 'power') return reading.kind === 'on' && reading.on === chosen.value;
  if (chosen.action === 'stop') return reading.kind === 'state' && reading.state === 'stop';
  const unit = chosen.action === 'setpoint' ? '°C' : chosen.action === 'current' ? 'A' : '%';
  return reading.kind === 'number' && reading.unit === unit && reading.value === chosen.value;
}

function decisionFeedback(
  d: TargetDecision,
  now: number,
):
  | {
      status: 'confirmed';
      at: string;
      reading: { kind: string; value?: number; unit?: string; on?: boolean; open?: boolean; state?: string };
    }
  | { status: 'held' | 'pending' | 'not_confirmed' | 'failed' | 'superseded' | 'unknown' | 'no_feedback' } {
  if (d.result.kind === 'held') return { status: 'held' };
  const f = d.result.feedback;
  if (f.status === 'confirmed') {
    const fAt = Date.parse(f.at);
    const dAt = Date.parse(d.at);
    if (
      !Number.isFinite(fAt) ||
      !Number.isFinite(dAt) ||
      fAt < dAt ||
      fAt > now ||
      !readingMatchesIntent(d.result.chosen, f.reading)
    )
      return { status: 'unknown' };
    return { status: 'confirmed', at: f.at, reading: f.reading };
  }
  return { status: f.status };
}

/** An answer this long after the request came by itself later: nothing answered at the time. */
const LATE_ANSWER_MS = 10 * 60_000;

/**
 * How a confirmed answer came: at once, some seconds later, later that day, or so late (ten minutes or more, or on
 * another day) that it says what happened instead, always with its day. While Home's clock isn't set nothing has a time.
 */
function confirmation(
  c: Ctx,
  t: LogicalTarget,
  d: TargetDecision,
  f: Extract<ReturnType<typeof decisionFeedback>, { status: 'confirmed' }>,
): { came: 'now' } | { came: 'after'; seconds: number } | { came: 'at' } | { came: 'late'; text: string } {
  const ms = Date.parse(f.at) - Date.parse(d.at);
  const seconds = Math.round(ms / 1000);
  if (seconds > 0 && seconds < 120) return { came: 'after', seconds };
  if (seconds === 0 || c.clock === 'untrusted') return { came: 'now' };
  const sameDay = homeDayKey(new Date(f.at), c.o) === homeDayKey(new Date(d.at), c.o);
  if (ms < LATE_ANSWER_MS && sameDay) return { came: 'at' };
  const w = clientTree(c.o.locale, HOME_BIG_HOME_WORDS).late;
  const value = readingText(f.reading, c);
  // “Since” only while nothing newer from the same setting says otherwise.
  const changed =
    d.result.kind === 'chosen' &&
    fresh(t, c.now) &&
    t.state.basis !== 'unknown' &&
    t.state.source === d.result.channel &&
    !readingMatchesIntent(d.result.chosen, t.state.reading);
  return {
    came: 'late',
    text: fill(changed ? w.at : w.since, {
      value: f.reading.kind === 'number' ? value : value.toLocaleLowerCase(),
      when: dayAndTime(c, f.at),
    }),
  };
}

function lastReplyRow(c: Ctx): HouseholdRow | null {
  const latest = c.targets
    .filter((t) => t.decision && t.decision.result.kind === 'chosen')
    .sort((a, b) => {
      const at = (t: LogicalTarget) => {
        const d = t.decision as TargetDecision;
        const f = decisionFeedback(d, c.now);
        return f.status === 'confirmed' ? Date.parse(f.at) : Date.parse(d.at);
      };
      return at(b) - at(a);
    })[0];
  if (latest?.decision?.result.kind !== 'chosen') return null;
  const d = latest.decision;
  const f = decisionFeedback(d, c.now);
  let detail: string;
  let tone: HouseholdTone = 'amber';
  if (f.status === 'confirmed') {
    const value = readingText(f.reading, c);
    const how = confirmation(c, latest, d, f);
    detail =
      how.came === 'after'
        ? fill(c.w.home.replyAfter, { value, seconds: how.seconds })
        : how.came === 'now'
          ? fill(c.w.home.replyNow, { value })
          : how.came === 'at'
            ? fill(c.w.home.replyAt, { value, time: whenText(c, f.at) })
            : how.text;
    tone = 'sage';
  } else if (f.status === 'pending') detail = c.w.home.replyWaiting;
  // Home API 2.46: sent to a device that never reports back, so no reading will come.
  else if (f.status === 'no_feedback') {
    detail = c.w.home.replyNone;
    tone = 'sage';
  } else detail = c.w.home.replyMissed;
  return {
    id: `reply:${latest.target}`,
    glyph: KIND_GLYPH[latest.kind],
    tone,
    title: latest.name,
    detail,
    to: { kind: 'place', place: 'activity' },
  };
}

/** Home: what needs the person, the house now, what happens next and the last reply. */
export function householdHomeView(input: HouseholdInput): HouseholdHomeView {
  const c = ctxOf(input);
  const current = houseCurrent(input.minor, input.house, input.localNow);
  const snapAt = houseSnapshotAt(input.house);
  const attention = [...blockedGoals(c, input.plans), ...targetNotices(c)];
  const climate = c.targets.filter((t) => t.kind === 'climate').map((t) => climateRow(c, t));
  return {
    stamp:
      c.clock === 'untrusted'
        ? c.w.problem.untrusted_clock
        : current || snapAt === null
          ? fill(c.w.stamp.live, { time: clock(c, c.now) })
          : householdAsOf(snapAt, input.o),
    current,
    pause: householdPause(input.house),
    attention,
    around: [...roomRows(c), ...climate],
    upNext: [...holdRows(c), ...planRows(c, input.plans, 3)].slice(0, 4),
    lastReply: lastReplyRow(c),
  };
}

/* Routines -------------------------------------------------------------------------------------------------------- */

/**
 * Whether this app may save a household edit. Home API 2.13 has no such call, and neither an owner role nor a plan
 * implies one, so every edit is a preview that sends nothing.
 */
export function householdEditing(minor: number | null | undefined, locale?: string | null) {
  void minor;
  return { save: false as const, note: homeHouseholdWords(locale).routines.cantSave };
}

function goalRow(c: Ctx, g: HouseholdGoal): HouseholdRow {
  const wanted = g.wanted;
  const id = `goal:${g.goal}`;
  switch (wanted.kind) {
    case 'comfort': {
      const room = roomName(c, g.room);
      const min = short(wanted.minC, c.o.locale);
      const max = short(wanted.maxC, c.o.locale);
      return {
        id,
        glyph: 'armchair',
        tone: 'sage',
        title: room ? fill(c.w.goal.comfort, { room, min, max }) : fill(c.w.goal.comfortHome, { min, max }),
        detail: c.w.goal.comfortDetail,
        to: null,
      };
    }
    case 'charge':
      return {
        id,
        glyph: 'car',
        tone: null,
        title: fill(c.w.goal.charge, { percent: short(wanted.percent, c.o.locale) }),
        detail: fill(c.w.goal.chargeDetail, { time: whenText(c, wanted.by) }),
        to: { kind: 'place', place: 'energy' },
      };
    case 'power_limit':
      return {
        id,
        glyph: 'zap',
        tone: null,
        title: c.w.goal.limit,
        detail: fill(c.w.goal.limitDetail, { kw: short(Math.round(wanted.watts / 100) / 10, c.o.locale) }),
        to: null,
      };
    case 'use_surplus':
      return {
        id,
        glyph: 'zap',
        tone: null,
        title: c.w.goal.surplus,
        detail: c.w.goal.surplusDetail,
        to: null,
      };
    case 'reduce_cost':
      return { id, glyph: 'gauge', tone: null, title: c.w.goal.cost, detail: c.w.goal.costDetail, to: null };
    default:
      return { id, glyph: 'moon', tone: null, title: c.w.goal.quiet, detail: c.w.goal.quietDetail, to: null };
  }
}

export interface HouseholdRoutinesView {
  /** The person's own preference: 2.13 has no personal read, so the card invites a preview. */
  preference: string;
  goals: HouseholdRow[];
  plans: HouseholdRow[];
  editing: ReturnType<typeof householdEditing>;
}

/** Routines: the person's preference and the household's goals before the schedule and the advanced rules. */
export function householdRoutinesView(input: HouseholdInput): HouseholdRoutinesView {
  const c = ctxOf(input);
  const goals = [...c.goals].sort((a, b) => a.priority - b.priority).map((g) => goalRow(c, g));
  const plans = (input.plans?.plans ?? [])
    .filter((p) => planCurrent(p, c.now))
    .map((p) => {
      const blocked = p.steps.filter((s) => s.blocked !== null).length;
      const steps =
        p.steps.length === 1
          ? fill(c.w.routines.planStep, { time: whenText(c, p.expires) })
          : fill(c.w.routines.planSteps, { n: p.steps.length, time: whenText(c, p.expires) });
      return {
        id: `plan:${p.plan}`,
        glyph: SPECIALIST_GLYPH[p.specialist] ?? 'calendar',
        tone: blocked ? ('amber' as const) : ('lilac' as const),
        title: c.w.specialist[p.specialist],
        detail: blocked ? `${steps} · ${fill(c.w.routines.planBlocked, { n: blocked })}` : steps,
        to: null,
      };
    });
  return {
    preference: c.w.routines.tryPreview,
    goals,
    plans,
    editing: householdEditing(input.minor, input.o.locale),
  };
}

/** One of the Home box's routines (a rule), as the Routines card lists it. */
export function householdRoutineRow(
  rule: { id: string; name: string; enabled: boolean },
  locale?: string | null,
): HouseholdRow {
  const w = homeHouseholdWords(locale);
  return {
    id: `rule:${rule.id}`,
    glyph: 'calendar',
    tone: rule.enabled ? 'lilac' : null,
    title: rule.name,
    detail: rule.enabled ? w.routines.on : w.routines.off,
    to: { kind: 'advanced' },
  };
}

export interface HouseholdPreferencePreview {
  title: string;
  unsaved: string;
  row: HouseholdRow;
  /** Said when the preference lies outside the household's comfort goal. */
  conflict: string | null;
  /** Why there is no Save. */
  note: string;
}

/** A preview of the person's preferred temperature for a room. It sends nothing and changes no thermostat. */
export function householdPreferencePreview(
  input: Pick<HouseholdInput, 'plans' | 'rooms' | 'o' | 'minor'>,
  room: string | null,
  celsius: number,
): HouseholdPreferencePreview {
  const w = homeHouseholdWords(input.o.locale);
  const c = { o: input.o, w };
  const name = (room && input.rooms.get(room)) || '';
  const goal = householdComfortGoal(input.plans?.goals ?? [], room);
  const value = degrees(celsius, c);
  return {
    title: w.routines.previewTitle,
    unsaved: w.routines.unsaved,
    row: {
      id: 'preference',
      glyph: 'thermometer',
      tone: 'amber',
      title: name ? fill(w.routines.previewRow, { room: name, value }) : value,
      detail: w.routines.previewDetail,
      to: null,
    },
    conflict:
      goal && (celsius < goal.minC || celsius > goal.maxC)
        ? fill(w.routines.outside, { band: band(c, goal) })
        : null,
    note: householdEditing(input.minor, input.o.locale).note,
  };
}

/** The preference picker's bounds: whole degrees from 7 to 28 °C. */
export function householdPreferenceStep(celsius: number, by: 1 | -1): number {
  return Math.max(7, Math.min(28, Math.round(celsius) + by));
}

/* Energy ---------------------------------------------------------------------------------------------------------- */

export interface HouseholdEnergyView {
  charging: {
    state: 'none' | 'unknown' | 'ok' | 'blocked';
    headline: string;
    detail: string;
    /** Why the goal is out of reach, in Home's terms; empty unless blocked. */
    reasons: string[];
    facts: HouseholdRow[];
  };
  comfort: HouseholdRow[];
  /** “22 thermostats haven’t said what they’re set to.”; null when each has a row. */
  comfortRest: string | null;
  headroom: HouseholdRow;
  reserve: HouseholdRow;
  cost: { headline: string; detail: string };
  blocked: HouseholdNotice[];
}

function chargingFacts(c: Ctx, chargers: readonly LogicalTarget[]): HouseholdRow[] {
  return chargers.map((t) => {
    const current =
      fresh(t, c.now) && t.state.basis !== 'unknown' && t.state.reading.kind === 'number'
        ? t.state.reading.value
        : null;
    return {
      id: `charger:${t.target}`,
      glyph: 'gauge',
      tone: null,
      title: current === null ? t.name : current > 0 ? c.w.energy.now : c.w.energy.notCharging,
      detail:
        current === null
          ? c.w.comfort.unknown
          : current > 0
            ? fill(c.w.energy.nowValue, { value: short(current, c.o.locale) })
            : t.name,
      to: null,
    };
  });
}

/** Energy: the car's goal and why it can or can't be reached, comfort, headroom, reserve and price. */
export function householdEnergyView(input: HouseholdInput): HouseholdEnergyView {
  const c = ctxOf(input);
  const blocked = blockedGoals(c, input.plans);
  const chargers = c.targets.filter((t) => t.kind === 'charging');
  const goal = c.goals.filter((g) => g.wanted.kind === 'charge').sort((a, b) => a.priority - b.priority)[0];
  const plan = (input.plans?.plans ?? []).find(
    (p) => p.specialist === 'charging' && planCurrent(p, c.now) && (!goal || p.goals.includes(goal.goal)),
  );
  const problems = plan
    ? [...new Set(plan.steps.map((s) => s.blocked).filter((p): p is TargetProblem => p !== null))]
    : [];
  const planInputsFresh = Boolean(plan?.inputs.every((i) => sourceFresh(i.freshness, c.now)));
  const planChargers = plan?.steps.length
    ? plan.steps
        .map((s) => c.byId.get(s.target))
        .filter((t): t is LogicalTarget => t !== undefined && t.kind === 'charging')
    : chargers;
  const chargersFresh =
    planChargers.length > 0 && planChargers.every((t) => fresh(t, c.now) && dependenciesFresh(t, c.now));
  const facts = chargingFacts(c, chargers);
  const comfort = comfortAtHome(c);
  let charging: HouseholdEnergyView['charging'];
  if (goal?.wanted.kind !== 'charge')
    charging = {
      state: 'none',
      headline: c.w.energy.noCharge,
      detail: c.w.energy.noChargeDetail,
      reasons: [],
      facts,
    };
  else {
    const headline = fill(c.w.energy.chargeGoal, {
      percent: short(goal.wanted.percent, c.o.locale),
      time: whenText(c, goal.wanted.by),
    });
    if (problems.length)
      charging = {
        state: 'blocked',
        headline,
        detail: c.w.energy.outOfReach,
        reasons: problems.map((p) => problemText(c, p)),
        facts: [
          ...facts,
          {
            id: 'next-time',
            glyph: 'calendar',
            tone: null,
            title: c.w.energy.nextTime,
            detail: c.w.energy.nextTimeDetail,
            to: null,
          },
        ],
      };
    else if (plan && planInputsFresh && chargersFresh)
      charging = { state: 'ok', headline, detail: c.w.energy.onTrack, reasons: [], facts };
    else charging = { state: 'unknown', headline, detail: c.w.energy.unknown, reasons: [], facts };
  }
  const limit = c.goals.find((g) => g.wanted.kind === 'power_limit');
  const headroom: HouseholdRow =
    limit && limit.wanted.kind === 'power_limit'
      ? { ...goalRow(c, limit), title: c.w.energy.headroom }
      : {
          id: 'headroom',
          glyph: 'gauge',
          tone: null,
          title: c.w.energy.headroom,
          detail: c.w.energy.noLimit,
          to: null,
        };
  const battery =
    input.battery && (!input.battery.freshness || sourceFresh(input.battery.freshness, c.now))
      ? input.battery
      : null;
  const reserve: HouseholdRow = {
    id: 'reserve',
    glyph: 'battery',
    tone: null,
    title: battery
      ? fill(c.w.energy.reserveAt, { percent: short(battery.percent, c.o.locale) })
      : c.w.energy.reserveUnknown,
    detail: c.w.energy.reserveDetail,
    to: null,
  };
  return {
    charging,
    comfort: comfort.rows,
    comfortRest: comfort.rest,
    headroom,
    reserve,
    cost: householdPrice(input.tariff, input.o, input.tariffAsking === true),
    blocked,
  };
}

/**
 * The price Home uses: the person's own tariff, or unknown. Never a guess at a live price. `asking`: Home is being asked
 * for it now, so an unanswered tariff says that rather than that the price isn't set.
 */
export function householdPrice(
  tariff: EnergyTariff | null | undefined,
  o: HomeViewOptions,
  asking = false,
): { headline: string; detail: string } {
  const w = homeHouseholdWords(o.locale);
  if (tariff === undefined && asking) return { headline: '…', detail: w.energy.costAsking };
  if (!tariff) return { headline: w.energy.costUnknown, detail: w.energy.costMissing };
  const euro = (n: number) =>
    new Intl.NumberFormat(o.locale ?? undefined, {
      style: 'currency',
      currency: 'EUR',
      maximumFractionDigits: 2,
    }).format(n);
  const low = tariff.low
    ? ` ${fill(w.energy.costLow, { price: euro(tariff.low.importPerKwh), start: tariff.low.start, end: tariff.low.end })}`
    : '';
  return {
    headline: fill(w.energy.costPerKwh, { price: euro(tariff.importPerKwh) }),
    detail: `${w.energy.costFixed}${low}`,
  };
}

/* Activity -------------------------------------------------------------------------------------------------------- */

export interface HouseholdEvent {
  id: string;
  atMs: number;
  time: string;
  glyph: HouseholdGlyph;
  tone: HouseholdTone;
  title: string;
  lines: string[];
  to: HouseholdLink;
}

export interface HouseholdReason {
  id: string;
  atMs: number;
  time: string;
  title: string;
  /** The decision's own evidence, as it was then; never rebuilt from today's rule. */
  evidence: string;
  replies: string[];
  notes: string[];
}

export interface HouseholdActivityView {
  events: HouseholdEvent[];
  reasons: HouseholdReason[];
}

function choiceLine(c: Ctx, t: LogicalTarget, d: TargetDecision): string {
  const what = intentText(c, d.requested, t.name);
  if (d.reason === 'manual')
    return t.hold?.origin === 'another'
      ? fill(c.w.activity.choice.hold, { what })
      : fill(c.w.activity.choice.you, { what });
  if (d.reason === 'wall') return c.w.activity.choice.wall;
  if (d.reason === 'unknown') return c.w.activity.choice.unknown;
  return fill(c.w.activity.choice[d.reason], { what });
}

function feedbackLine(c: Ctx, t: LogicalTarget, d: TargetDecision): string {
  if (d.result.kind === 'held')
    return fill(c.w.activity.feedback.held, { why: problemText(c, d.result.problem) }).trim();
  const f = decisionFeedback(d, c.now);
  if (f.status === 'confirmed') {
    const how = confirmation(c, t, d, f);
    if (how.came === 'now') return c.w.activity.feedback.confirmedNow;
    if (how.came === 'late') return how.text;
    return how.came === 'after'
      ? fill(c.w.activity.feedback.confirmed, { seconds: how.seconds })
      : // The day is the request's own, which stands above the line.
        fill(c.w.activity.feedback.confirmedAt, { time: clock(c, f.at) });
  }
  return c.w.activity.feedback[f.status === 'held' ? 'unknown' : f.status];
}

type Check = {
  kind: string;
  value: string | null;
  operator?: string;
  threshold?: number | boolean | string;
  otherValue?: string;
  offset?: number;
  min?: number;
  max?: number;
  alternatives?: Check[];
};

/** A check in words, with the units of the readings the decision kept. */
function checkText(
  c: Ctx,
  check: Check,
  units: ReadonlyMap<string, { value: number; unit: string }>,
): string {
  const unit = (check.value && units.get(check.value)?.unit) ?? '';
  const amount = (n: number) =>
    unit === '°C' ? degrees(n, c) : `${short(n, c.o.locale)}${unit ? ` ${unit}` : ''}`;
  const value = (v: unknown) =>
    typeof v === 'number'
      ? amount(v)
      : typeof v === 'boolean'
        ? v
          ? c.w.shared.on
          : c.w.shared.off
        : String(v ?? '');
  const ops = c.w.activity.check;
  const word = (v: string) => {
    switch (check.operator) {
      case 'gte':
        return fill(ops.atLeast, { value: v });
      case 'gt':
        return fill(ops.above, { value: v });
      case 'lte':
        return fill(ops.atMost, { value: v });
      case 'lt':
        return fill(ops.below, { value: v });
      case 'neq':
        return fill(ops.notEqual, { value: v });
      default:
        return fill(ops.equal, { value: v });
    }
  };
  if (check.operator === 'between' && typeof check.min === 'number' && typeof check.max === 'number')
    return fill(ops.between, { min: amount(check.min), max: amount(check.max) });
  if (check.kind === 'value_compare' && check.otherValue) {
    const base = units.get(check.otherValue)?.value;
    const offset = check.offset ?? 0;
    const target =
      typeof check.threshold === 'number' ? check.threshold : typeof base === 'number' ? base + offset : null;
    if (target === null) return ops.other;
    if (typeof base === 'number' && offset !== 0)
      return word(fill(ops.offset, { value: amount(target), base: amount(base), offset: amount(offset) }));
    return word(amount(target));
  }
  if (check.kind === 'value' && check.threshold !== undefined) return word(value(check.threshold));
  return ops.other;
}

/** The decision's evidence in words: the readings then, what was needed, and whether Home sent anything. */
export function householdEvidenceText(
  evidence: DecisionEvidence | null,
  replies: readonly unknown[] | null,
  at: string,
  input: Pick<HouseholdInput, 'o' | 'localNow'>,
): { evidence: string; notes: string[] } {
  const w = homeHouseholdWords(input.o.locale);
  if (evidence === null) return { evidence: w.activity.missing, notes: [] };
  if (evidence.trigger === 'private') return { evidence: w.activity.private, notes: [] };
  const c = { w, o: input.o, now: input.localNow } as Ctx;
  const units = new Map<string, { value: number; unit: string }>();
  for (const r of evidence.readings)
    if (r.reading?.kind === 'number') units.set(r.value, { value: r.reading.value, unit: r.reading.unit });
  const parts: string[] = [];
  const shown = evidence.readings.filter((r) => r.reading !== null);
  const trigger = shown.find((r) => r.value === evidence.triggerValue) ?? shown[0];
  if (trigger?.reading)
    parts.push(fill(w.activity.reading, { time: clock(c, at), value: readingText(trigger.reading, c) }));
  for (const failed of evidence.failed) {
    const alternatives = (failed.alternatives ?? []) as Check[];
    if (failed.kind === 'any' && alternatives.length) {
      const checks = alternatives.map((a) => checkText(c, a, units));
      parts.push(fill(w.activity.needed, { checks: checks.join(w.activity.or) }));
      parts.push(alternatives.length > 1 ? w.activity.neither : w.activity.notTrue);
    } else {
      const text = checkText(c, failed as Check, units);
      if (text !== w.activity.check.other) {
        parts.push(fill(w.activity.neededOne, { check: text }));
        parts.push(w.activity.notTrue);
      }
    }
  }
  if (evidence.hold && evidence.hold !== 'condition_false') parts.push(w.activity.held[evidence.hold]);
  else if (evidence.hold === 'condition_false' && !evidence.failed.length)
    parts.push(w.activity.held.condition_false);
  if (evidence.hold && (replies === null || replies.length === 0)) parts.push(w.activity.sentNothing);
  return { evidence: parts.join(' '), notes: evidence.truncated ? [w.activity.clipped] : [] };
}

/** Activity: each target's latest choice and its reply, and each routine decision with its original reason. */
export function householdActivityView(input: HouseholdInput): HouseholdActivityView {
  const c = ctxOf(input);
  const events: HouseholdEvent[] = c.targets
    .filter((t): t is LogicalTarget & { decision: TargetDecision } => t.decision !== null)
    .map((t) => {
      const d = t.decision;
      const f = decisionFeedback(d, c.now);
      return {
        id: `decision:${t.target}:${d.request}`,
        atMs: Date.parse(d.at),
        time: whenText(c, d.at),
        glyph: KIND_GLYPH[t.kind],
        tone:
          f.status === 'confirmed' ? ('sage' as const) : f.status === 'pending' ? ('amber' as const) : null,
        title: t.name,
        lines: [choiceLine(c, t, d), feedbackLine(c, t, d)],
        to: t.room ? ({ kind: 'room', room: t.room } as const) : null,
      };
    })
    .sort((a, b) => b.atMs - a.atMs);
  const reasons: HouseholdReason[] = (input.decisions?.decisions ?? [])
    .map((d) => {
      const text = householdEvidenceText(d.evidence, d.replies, d.at, input);
      const replies = (d.replies ?? []).map((r) => {
        const device = input.devices?.get(r.device) ?? r.device;
        const said =
          r.status === 'confirmed'
            ? r.confirmed
              ? fill(c.w.activity.reply.confirmed, { value: readingText(r.confirmed, c) })
              : c.w.activity.reply.not_confirmed
            : c.w.activity.reply[r.status];
        return `${device} · ${said}`;
      });
      return {
        id: `run:${d.run}`,
        atMs: Date.parse(d.at),
        time: whenText(c, d.at),
        title: input.rules?.get(d.rule) ?? c.w.activity.routine,
        evidence: text.evidence,
        replies,
        notes: [...text.notes, ...(d.repliesTruncated ? [c.w.activity.repliesClipped] : [])],
      };
    })
    .sort((a, b) => b.atMs - a.atMs);
  return { events, reasons };
}
