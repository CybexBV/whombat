/**
 * Climate, water and charging in the apps (Home API 2.33, `docs/contracts/home-workflows.md`): who sees and may do what
 * on which route, each family's state and gaps with the repair the person can make (or who makes it), the rows of each
 * part as Home and its cards draw them, the controls each person is offered and the input each sends, the owner's dry
 * run, grants and payment requests. Pure and shared by the web and the phone; `workflowsReact.ts` reads and asks, and
 * `workflowsSetup.ts` holds the setup forms.
 *
 * Everything here rehearses: the contract has no word for live effects, and every view says so. Names come from what
 * the person can read (water's own names in the owner's setup, people by their names); an item without a name is
 * shown by the owner's own id, made readable, never by a device's or value's id.
 */
import { formatLocaleOf } from '@whombat/core/i18n';
import {
  type ChargerRow,
  type ChargingSupplyRow,
  type ClimateEquipmentRow,
  type ClimateZoneRow,
  HOME_WORKFLOWS_MINOR,
  type HomeApiVersion,
  type HomeRole,
  type HomeRoute,
  type Reading,
  type WaterFaultRow,
  type WaterHistoryRow,
  type WaterQueueRow,
  type WaterRunRow,
  type WaterScope,
  WORKFLOW_GAP_REPAIR,
  type WORKFLOW_GRANT_REFUSALS,
  type WorkflowCommand,
  type WorkflowControlAction,
  type WorkflowFeedGrant,
  type WorkflowFreshness,
  type WorkflowGap,
  type WorkflowGrantOp,
  type WorkflowHoldRow,
  type WorkflowInputRow,
  type WorkflowInterlockRow,
  type WorkflowItemRef,
  type WorkflowKind,
  type WorkflowLive,
  type WorkflowRehearsalRow,
  type WorkflowsOutput,
  type WorkflowsSummary,
  workflowControlRouteAllowed,
  workflowLocalRoute,
  workflowRepairMine,
  workflowsView,
} from '@whombat/home-api/v2';
import { formatHomeNumber } from '../homeBox/format';
import { type HomeViewOptions, homeClock, homeDayKey } from '../homeBox/when';
import { clientTree } from '../i18n/catalog';
import { HOME_WORKFLOWS_WORDS } from '../i18n/messages/homeWorkflows';
import { fillWords } from './words';
import {
  HOME_WORKFLOW_SECTION_ITEM,
  type HomeWorkflowSetupItem,
  homeWorkflowItemId,
  homeWorkflowItemName,
  homeWorkflowPathField,
  homeWorkflowPathPlace,
} from './workflowsSetup';

// The contract's shapes the screens draw, so an app needs no dependency of its own on the contract.
export type {
  ChargerRow,
  ChargingSupplyRow,
  ClimateEquipmentRow,
  ClimateZoneRow,
  PaymentRequestRow,
  PaymentStatus,
  WaterFaultRow,
  WaterHistoryRow,
  WaterQueueRow,
  WaterRunRow,
  WorkflowControlAction,
  WorkflowControlRefusal,
  WorkflowGap,
  WorkflowGrantOp,
  WorkflowGrantRow,
  WorkflowItemRef,
  WorkflowKind,
  WorkflowPaymentRefusal,
  WorkflowPreview,
  WorkflowSetupRefusal,
  WorkflowSetupState,
  WorkflowsOutput,
  WorkflowsSummary,
} from '@whombat/home-api/v2';
export {
  HOME_WORKFLOWS_MINOR,
  WORKFLOW_GRANT_OPS,
  WORKFLOW_KINDS,
  WORKFLOW_STATUS_PARTS,
} from '@whombat/home-api/v2';

/** Why Home refused the owner's grant change (the contract names only the list). */
export type WorkflowGrantRefusal = (typeof WORKFLOW_GRANT_REFUSALS)[number];

export function homeWorkflowsWords(locale?: string | null) {
  return clientTree(locale, HOME_WORKFLOWS_WORDS);
}
export type HomeWorkflowsWords = ReturnType<typeof homeWorkflowsWords>;

/* Who sees what ------------------------------------------------------------------------------------------------- */

/** Whether the Home box speaks Home workflows: Home API 2.33 or later. */
export function homeWorkflowsSpoken(
  api: Pick<HomeApiVersion, 'major' | 'minor'> | null | undefined,
): boolean {
  return !!api && api.major === 2 && api.minor >= HOME_WORKFLOWS_MINOR;
}

/** Who asks, and how: their role, the route of their session, and whether it is open now. */
export interface HomeWorkflowsAsker {
  role: HomeRole | null | undefined;
  /** The route of the session open now; null while it isn't. */
  route: HomeRoute | null | undefined;
  connected: boolean;
}

export type HomeWorkflowsAccess =
  /** Below 2.33: nothing of it anywhere. */
  | { view: 'older' }
  | {
      view: 'shown';
      kind: WorkflowKind;
      role: HomeRole;
      route: HomeRoute;
      /** On the home network or the box's own Link. */
      local: boolean;
      connected: boolean;
      /** The owner may set up, grant and close payment requests now (local and connected). */
      setup: boolean;
      grants: boolean;
      payments: boolean;
      /** The controls the person's role opens by this route; a member's grants open more per item. */
      controls: readonly WorkflowControlAction[];
    };

/**
 * What a page offers about one family now, as the contract's `workflowsView` decides: a role the app doesn't know yet
 * counts as a member and a session that isn't open as a Whombat's route, so nothing is offered that Home would refuse.
 * Nothing changes while the session is away.
 */
export function homeWorkflowsAccess(
  api: Pick<HomeApiVersion, 'major' | 'minor'> | null | undefined,
  kind: WorkflowKind,
  asker: HomeWorkflowsAsker,
): HomeWorkflowsAccess {
  const minor = api && api.major === 2 ? api.minor : -1;
  const role: HomeRole = asker.role ?? 'member';
  const route: HomeRoute = asker.connected && asker.route ? asker.route : 'whombat';
  const seen = workflowsView(minor, kind, { role, route, connected: asker.connected });
  if (seen.view === 'older') return { view: 'older' };
  const change = seen.change;
  return {
    view: 'shown',
    kind,
    role,
    route,
    local: workflowLocalRoute(route),
    connected: asker.connected,
    setup: seen.setup && change,
    grants: seen.grants && change,
    payments: seen.payments && change,
    controls: change ? seen.controls : [],
  };
}

/** The operations a grant may open for a control: the ones a member is offered per item. */
export type HomeWorkflowGrantedOp = WorkflowGrantOp;

/**
 * How a person may use a control now: by their role (`role`), only by a grant the owner may have given them (`grant`,
 * a member on a local route: Home checks the grant), or not at all (null).
 */
export function homeWorkflowMay(
  access: HomeWorkflowsAccess,
  action: WorkflowControlAction,
  grantable: boolean,
): 'role' | 'grant' | null {
  if (access.view !== 'shown' || !access.connected) return null;
  if (access.controls.includes(action)) return 'role';
  if (!grantable || access.role !== 'member') return null;
  return workflowControlRouteAllowed(action, access.route) ? 'grant' : null;
}

/* What a member holds ------------------------------------------------------------------------------------------ */

/** The item kind a family's grants are for: climate's equipment, water's zones, charging's chargers. */
export const HOME_WORKFLOW_GRANT_ITEM = {
  climate: 'equipment',
  water: 'zone',
  charging: 'charger',
} as const satisfies Readonly<Record<WorkflowKind, WorkflowItemRef['item']>>;

/** One configured item a grant can open, with its saved name (water's) and what the asker holds of it now. */
export interface HomeWorkflowHeldItem {
  readonly ref: WorkflowItemRef;
  readonly name: string | null;
  /** The operations the asker's own grant opens now; empty without one, or once it ended. */
  readonly ops: readonly WorkflowGrantOp[];
  /** When the asker's grant ends, while it opens. */
  readonly until: string | null;
}

/** A family's configured items a grant can open, as its summary listed them, told against the clock at `now`. */
export interface HomeWorkflowHeld {
  readonly kind: WorkflowKind;
  readonly items: readonly HomeWorkflowHeldItem[];
  readonly now: number;
}

/**
 * What the summary says about the family's configured items and the asker's own grants on them, or null when the Home
 * box doesn't list them: a member is then offered no item's controls. A grant counts only from its start until it ends
 * at `now`, so one that ended since Home answered opens nothing here either.
 */
export function homeWorkflowHeld(
  summary: Pick<WorkflowsSummary, 'kind' | 'controlItems'> | null | undefined,
  now: number,
): HomeWorkflowHeld | null {
  if (!summary?.controlItems) return null;
  const item = HOME_WORKFLOW_GRANT_ITEM[summary.kind];
  return {
    kind: summary.kind,
    now,
    items: summary.controlItems.map((i) => {
      const open =
        i.mine !== null &&
        Number.isFinite(now) &&
        Date.parse(i.mine.from) <= now &&
        now < Date.parse(i.mine.until);
      return {
        ref: { item, id: i.id },
        name: i.name,
        ops: open && i.mine ? i.mine.ops : [],
        until: open && i.mine ? i.mine.until : null,
      };
    }),
  };
}

/**
 * Whether what the asker holds opens one item's operation now: the item is configured in this family and the asker's
 * own grant on it opens any of `ops`.
 */
export function homeWorkflowHeldOpens(
  held: HomeWorkflowHeld | null | undefined,
  kind: WorkflowKind,
  want: { readonly item: WorkflowItemRef; readonly ops: readonly WorkflowGrantOp[] },
): boolean {
  if (!held || held.kind !== kind || want.item.item !== HOME_WORKFLOW_GRANT_ITEM[kind]) return false;
  const found = held.items.find((i) => i.ref.id === want.item.id);
  return !!found && want.ops.some((op) => found.ops.includes(op));
}

/* Names --------------------------------------------------------------------------------------------------------- */

/** The names the app knows: items by `item:id` (water's own names), people by id. */
export interface HomeWorkflowNames {
  readonly items: ReadonlyMap<string, string>;
  readonly people: ReadonlyMap<string, string>;
}

export const HOME_WORKFLOW_NO_NAMES: HomeWorkflowNames = { items: new Map(), people: new Map() };

/** The key of one item: its kind and the owner's id. */
export function homeWorkflowItemKey(ref: { readonly item: string; readonly id: string | null }): string {
  return `${ref.item}:${ref.id ?? ''}`;
}

/**
 * The names of the setup's items and of the people on the box: the saved names the summary lists for everyone (water's),
 * from 2.57 and 2.58 the names the rows of rooms, floors, valves and places carry, and the owner's draft names over them
 * while the owner's draft is open.
 */
export function homeWorkflowNamesOf(input: {
  setup?: readonly HomeWorkflowSetupItem[] | null;
  people?: { readonly people: readonly { readonly person: string; readonly name: string }[] } | null;
  held?: HomeWorkflowHeld | null;
  pages?: readonly WorkflowsOutput[] | null;
}): HomeWorkflowNames {
  const items = new Map<string, string>();
  const name = (ref: { item: string; id: string | null } | null, text: string | null | undefined) => {
    if (ref && text) items.set(homeWorkflowItemKey(ref), text);
  };
  for (const p of input.pages ?? []) {
    if (p.part === 'owners') for (const r of (p as Page<'owners'>).owners) name(r.item, r.device);
    if (p.part === 'comfort')
      for (const r of (p as Page<'comfort'>).comfort) name({ item: 'zone', id: r.zone }, r.name ?? r.room);
    if (p.part === 'circuits')
      for (const r of (p as Page<'circuits'>).circuits) name({ item: 'circuit', id: r.circuit }, r.name);
    if (p.part === 'garden')
      for (const r of (p as Page<'garden'>).garden) name({ item: 'zone', id: r.zone }, r.name);
    if (p.part === 'plan')
      for (const r of (p as Page<'plan'>).plan) name({ item: 'program', id: r.program }, r.name);
  }
  for (const i of input.held?.items ?? []) if (i.name) items.set(homeWorkflowItemKey(i.ref), i.name);
  for (const s of input.setup ?? []) {
    const name = homeWorkflowItemName(s.item);
    const item = HOME_WORKFLOW_SECTION_ITEM[s.section];
    if (!name || !item) continue;
    items.set(homeWorkflowItemKey({ item, id: item === 'system' ? null : homeWorkflowItemId(s.item) }), name);
  }
  const people = new Map<string, string>();
  for (const p of input.people?.people ?? []) people.set(p.person, p.name);
  return { items, people };
}

/** The owner's own id made readable (`bedroom-valve` is “Bedroom valve”): it is their name for it. */
export function homeWorkflowIdLabel(id: string): string {
  const words = id.replace(/[-_]+/g, ' ').trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : id;
}

/** One item by its name: water's own, else the owner's id made readable; the system, ventilation and exercise by word. */
export function homeWorkflowItemLabel(
  ref: { readonly item: string; readonly id: string | null },
  kind: WorkflowKind,
  names: HomeWorkflowNames,
  o: HomeViewOptions,
): string {
  const w = homeWorkflowsWords(o.locale).item;
  if (ref.item === 'system') return names.items.get('system:') ?? w.system[kind];
  if (ref.item === 'ventilation') return w.ventilation;
  if (ref.item === 'exercise') return w.exercise;
  return names.items.get(homeWorkflowItemKey(ref)) ?? (ref.id ? homeWorkflowIdLabel(ref.id) : w.kinds.system);
}

/** A person by name, never by id. */
export function homeWorkflowPersonLabel(
  person: string | null,
  names: HomeWorkflowNames,
  o: HomeViewOptions,
): string {
  return (person && names.people.get(person)) || homeWorkflowsWords(o.locale).item.someone;
}

/** A list said in the person's language (`Beds, Lawn and Hedge`). */
export function homeWorkflowList(items: readonly string[], o: HomeViewOptions): string {
  try {
    return new Intl.ListFormat(formatLocaleOf(o.locale), { type: 'conjunction' }).format(items);
  } catch {
    return items.join(', ');
  }
}

/** A word Home reads that the app has no words for, as it comes, with the underscores as spaces. */
export function homeWorkflowWord(word: string): string {
  return word.replace(/_/g, ' ');
}

/* Figures and times --------------------------------------------------------------------------------------------- */

/** A length of time: `45 s`, `10 min`, `2 h`, `1 h 30 min`, `3 days`. */
export function homeWorkflowDuration(seconds: number, o: HomeViewOptions): string {
  const w = homeWorkflowsWords(o.locale).duration;
  const s = Math.max(0, Math.round(seconds));
  if (s < 60) return fillWords(w.s, { n: String(s) });
  if (s < 3600) return fillWords(w.min, { n: String(Math.round(s / 60)) });
  if (s >= 2 * 86_400 && s % 86_400 === 0) return w.days(s / 86_400, { count: String(s / 86_400) });
  const h = Math.floor(s / 3600);
  const m = Math.round((s % 3600) / 60);
  return m ? fillWords(w.hmin, { h: String(h), m: String(m) }) : fillWords(w.h, { n: String(h) });
}

const num = (value: number, decimals: number, o: HomeViewOptions) =>
  formatHomeNumber(value, decimals, o.locale);

/** A time today as the home's clock says it, another day with its date. */
export function homeWorkflowWhen(iso: string, now: number, o: HomeViewOptions): string {
  const at = new Date(iso);
  if (homeDayKey(at, o) === homeDayKey(new Date(now), o)) return homeClock(at, o);
  return new Intl.DateTimeFormat(formatLocaleOf(o.locale), {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    ...(o.timeZone ? { timeZone: o.timeZone } : {}),
  }).format(at);
}

/** A day: `16 January`, with the year when it isn't this one. */
export function homeWorkflowDay(iso: string, now: number, o: HomeViewOptions): string {
  const at = new Date(iso);
  const tz = o.timeZone ? { timeZone: o.timeZone } : {};
  const year = (d: Date) => new Intl.DateTimeFormat('en-CA', { year: 'numeric', ...tz }).format(d);
  return new Intl.DateTimeFormat(formatLocaleOf(o.locale), {
    day: 'numeric',
    month: 'long',
    ...(year(at) !== year(new Date(now)) ? { year: 'numeric' } : {}),
    ...tz,
  }).format(at);
}

/** A reading as people say it: `6.5 °C`, `on`, `open`. */
export function homeWorkflowReading(reading: Reading, o: HomeViewOptions): string {
  const w = homeWorkflowsWords(o.locale).input;
  switch (reading.kind) {
    case 'number':
      return `${num(reading.value, Number.isInteger(reading.value) ? 0 : 1, o)} ${reading.unit}`;
    case 'on':
      return reading.on ? w.on : w.off;
    case 'open':
      return reading.open ? w.open : w.closed;
    case 'state':
      return homeWorkflowWord(reading.state);
    case 'colour':
      return `${Math.round(reading.hue)}° · ${Math.round(reading.saturation)} %`;
    default:
      // Presence never comes in a workflow's answer; nothing private is said even if it did.
      return '—';
  }
}

/** Weekdays in order from Monday, short and long, in the person's language. */
export function homeWorkflowWeekdays(
  o: HomeViewOptions,
): readonly { day: 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat' | 'sun'; short: string; long: string }[] {
  const days = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;
  const loc = formatLocaleOf(o.locale);
  // 5 January 2026 was a Monday; noon in UTC keeps every time zone on the same day.
  return days.map((day, i) => {
    const at = new Date(Date.UTC(2026, 0, 5 + i, 12));
    return {
      day,
      short: new Intl.DateTimeFormat(loc, { weekday: 'short', timeZone: 'UTC' }).format(at),
      long: new Intl.DateTimeFormat(loc, { weekday: 'long', timeZone: 'UTC' }).format(at),
    };
  });
}

/** Money in whole minor units, as the currency writes it (`€5.14`). */
export function homeWorkflowMoney(minor: number, currency: string, o: HomeViewOptions): string {
  try {
    const f = new Intl.NumberFormat(formatLocaleOf(o.locale), { style: 'currency', currency });
    const digits = f.resolvedOptions().maximumFractionDigits ?? 2;
    return f.format(minor / 10 ** digits);
  } catch {
    return `${num(minor / 100, 2, o)} ${currency}`;
  }
}

/* Rehearsal only ------------------------------------------------------------------------------------------------ */

/** Whether real equipment is used and, when it isn't, what is outstanding, in words. */
export function homeWorkflowLiveText(live: WorkflowLive, o: HomeViewOptions): string {
  const w = homeWorkflowsWords(o.locale).rehearsal;
  if (live.effects === 'real') return w.real;
  if (!live.outstanding.length) return w.ready;
  const parts = live.outstanding.map((x) => w.outstanding[x]);
  const list =
    parts.length === 2 ? fillWords(w.both, { a: parts[0] ?? '', b: parts[1] ?? '' }) : (parts[0] ?? '');
  return fillWords(w.waiting, { list });
}

/* The summary ----------------------------------------------------------------------------------------------- */

export type HomeWorkflowTone = 'calm' | 'good' | 'warn' | 'alert';

/** What a gap's button does: opens setup, starts the review, shows a part, or hands a charger back. */
export type HomeWorkflowGapAction =
  | { kind: 'setup'; label: string }
  | { kind: 'review'; label: string }
  | { kind: 'part'; part: 'inputs' | 'faults' | 'equipment' | 'chargers'; label: string }
  | { kind: 'resume'; charger: string; label: string };

export interface HomeWorkflowGapView {
  key: string;
  gap: WorkflowGap['gap'];
  title: string;
  /** The repair, and who makes it (or that nobody can in the app). */
  repair: string;
  by: string;
  /** Whether the person makes this repair by their role. */
  mine: boolean;
  /** Why the person can't make their repair here now: not on a local route, or not connected. */
  away: string | null;
  action: HomeWorkflowGapAction | null;
  tone: HomeWorkflowTone;
  /** Where the box's checks found it, for the owner: the setup field, as readable as it can be said. */
  path: string | null;
}

/** One gap with its repair: the person's own with its button, someone else's with who makes it. */
export function homeWorkflowGapView(
  gap: WorkflowGap,
  kind: WorkflowKind,
  access: HomeWorkflowsAccess,
  names: HomeWorkflowNames,
  o: HomeViewOptions,
): HomeWorkflowGapView {
  const w = homeWorkflowsWords(o.locale);
  const g = w.gaps;
  const role: HomeRole = access.view === 'shown' ? access.role : 'member';
  const fixed = WORKFLOW_GAP_REPAIR[gap.gap];
  const mine = workflowRepairMine(gap, role);
  const title = gap.item
    ? fillWords(g.at, { gap: g.gap[gap.gap], item: homeWorkflowItemLabel(gap.item, kind, names, o) })
    : g.gap[gap.gap];
  const shown = access.view === 'shown';
  const local = shown && access.local && access.connected;
  let action: HomeWorkflowGapAction | null = null;
  let away: string | null = null;
  if (mine) {
    switch (fixed.repair) {
      case 'set_up':
        action = local ? { kind: 'setup', label: g.action.setup } : null;
        break;
      case 'edit_setup':
      case 'commission_again':
        action = local ? { kind: 'setup', label: g.action.fix } : null;
        break;
      case 'switch_on':
        action = local ? { kind: 'review', label: g.action.review } : null;
        break;
      case 'check_input':
        action = { kind: 'part', part: 'inputs', label: g.action.inputs };
        break;
      case 'clear_fault':
        action =
          kind === 'water'
            ? { kind: 'part', part: 'faults', label: g.action.faults }
            : kind === 'climate'
              ? { kind: 'part', part: 'equipment', label: g.action.equipment }
              : { kind: 'part', part: 'chargers', label: g.action.chargers };
        break;
      case 'resume':
        action =
          local && kind === 'charging' && gap.item?.item === 'charger' && gap.item.id
            ? { kind: 'resume', charger: gap.item.id, label: g.action.resume }
            : null;
        break;
      default:
        action = null;
    }
    const needsLocal = fixed.repair !== 'check_input' && fixed.repair !== 'clear_fault';
    if (needsLocal && !local) away = shown && !access.connected ? g.offline : g.notHere;
  }
  const path =
    gap.path && role === 'owner' ? homeWorkflowIssueWhere(gap.path, kind, null, names, o) || gap.path : null;
  return {
    key: `${gap.gap}|${gap.item ? homeWorkflowItemKey(gap.item) : ''}|${gap.path ?? ''}`,
    gap: gap.gap,
    title,
    repair: g.repair[fixed.repair],
    by: mine ? '' : g.by[fixed.by],
    mine,
    away,
    action,
    tone:
      gap.gap === 'live_blocked'
        ? 'calm'
        : gap.gap === 'fault_latched' || gap.gap === 'feedback_lost' || gap.gap === 'box_check'
          ? 'alert'
          : 'warn',
    path,
  };
}

export interface HomeWorkflowFeedView {
  feed: 'weather' | 'tariff';
  title: string;
  detail: string;
  tone: HomeWorkflowTone;
}

/** A feed the family reads: whether it is granted to it, how many sources, and how fresh. */
export function homeWorkflowFeedView(
  feed: WorkflowFeedGrant,
  now: number,
  o: HomeViewOptions,
): HomeWorkflowFeedView {
  const w = homeWorkflowsWords(o.locale);
  const fresh = w.freshness[feed.freshness];
  const parts: string[] = [];
  if (!feed.granted) parts.push(w.feed.notGranted);
  else {
    parts.push(feed.at ? `${fresh} · ${homeWorkflowWhen(feed.at, now, o)}` : fresh);
    parts.push(w.feed.sources(feed.sources, { count: String(feed.sources) }));
  }
  if (!feed.needed) parts.push(w.feed.unused);
  return {
    feed: feed.feed,
    title: w.feed[feed.feed],
    detail: parts.join(' · '),
    tone: !feed.needed ? 'calm' : feed.granted && feed.freshness === 'fresh' ? 'good' : 'warn',
  };
}

export interface HomeWorkflowSummaryView {
  kind: WorkflowKind;
  state: WorkflowsSummary['setup'];
  stateLabel: string;
  stateLine: string;
  tone: HomeWorkflowTone;
  step: string;
  /** Why real equipment isn't used, always. */
  live: string;
  feeds: readonly HomeWorkflowFeedView[];
  /** The counts that aren't zero, in words. */
  counts: readonly string[];
  gaps: readonly HomeWorkflowGapView[];
  /** Gaps the summary doesn't list. */
  gapsMore: number;
  /** Gaps besides real equipment's own, which is always there. */
  needs: number;
  revision: number;
  digest: string | null;
}

/** How a family stands, in a word: never “rehearsing” where it works with real equipment. */
export function homeWorkflowStateText(
  summary: Pick<WorkflowsSummary, 'setup' | 'live'>,
  o: HomeViewOptions,
): string {
  const w = homeWorkflowsWords(o.locale);
  return summary.setup === 'on' && summary.live.effects === 'real'
    ? w.rehearsal.inUse
    : w.state[summary.setup];
}

/** A family's summary as its page and the Home card draw it. */
export function homeWorkflowSummaryView(
  summary: WorkflowsSummary,
  access: HomeWorkflowsAccess,
  names: HomeWorkflowNames,
  now: number,
  o: HomeViewOptions,
): HomeWorkflowSummaryView {
  const w = homeWorkflowsWords(o.locale);
  const step = summary.step
    ? fillWords(w.step[summary.step.outcome], { time: homeWorkflowWhen(summary.step.at, now, o) })
    : w.step.none;
  const c = summary.counts;
  const counts: string[] = [];
  const count = (n: number, words: (n: number, v?: Record<string, string>) => string) => {
    if (n > 0) counts.push(words(n, { count: String(n) }));
  };
  count(c.faults, w.counts.faults);
  count(c.activeInterlocks, w.counts.activeInterlocks);
  count(c.staleInputs, w.counts.staleInputs);
  count(c.holds, w.counts.holds);
  count(c.running, w.counts.running);
  count(c.queued, w.counts.queued);
  const gaps = summary.gaps.map((g) => homeWorkflowGapView(g, summary.kind, access, names, o));
  // Real equipment's own gap is always there: what needs a person is everything else.
  const needs = Math.max(0, c.gaps - (summary.gaps.some((g) => g.gap === 'live_blocked') ? 1 : 0));
  return {
    kind: summary.kind,
    state: summary.setup,
    stateLabel: homeWorkflowStateText(summary, o),
    stateLine:
      summary.setup === 'on' && summary.live.effects === 'real'
        ? w.rehearsal.real
        : w.stateLine[summary.setup],
    tone:
      summary.setup === 'on'
        ? needs > 0
          ? 'warn'
          : 'good'
        : summary.setup === 'invalid' || summary.setup === 'unreadable'
          ? 'alert'
          : 'calm',
    step,
    live: homeWorkflowLiveText(summary.live, o),
    feeds: summary.feeds.map((f) => homeWorkflowFeedView(f, now, o)),
    counts,
    gaps,
    gapsMore: Math.max(0, c.gaps - summary.gaps.length),
    needs,
    revision: summary.revision,
    digest: summary.digest,
  };
}

/* The rows of each part ------------------------------------------------------------------------------------- */

/** The picture a row draws: apps map each to their own icon. */
export type HomeWorkflowGlyph =
  | 'gauge'
  | 'shield'
  | 'pause'
  | 'hand'
  | 'send'
  | 'thermometer'
  | 'valve'
  | 'flame'
  | 'pump'
  | 'fan'
  | 'droplets'
  | 'alert'
  | 'history'
  | 'plug'
  | 'zap'
  | 'cloud'
  | 'euro';

export interface HomeWorkflowRowView {
  key: string;
  glyph: HomeWorkflowGlyph;
  tone: HomeWorkflowTone;
  title: string;
  detail: string;
  /** Short words beside the title: Simulated, Protective, a state. */
  tags: readonly { text: string; tone: HomeWorkflowTone }[];
  /** The item the row is about, for its controls. */
  item: WorkflowItemRef | null;
}

type Page<P extends WorkflowsOutput['part']> = Extract<WorkflowsOutput, { part: P }>;

function itemsText(
  refs: readonly WorkflowItemRef[],
  kind: WorkflowKind,
  names: HomeWorkflowNames,
  o: HomeViewOptions,
) {
  return homeWorkflowList(
    refs.map((r) => homeWorkflowItemLabel(r, kind, names, o)),
    o,
  );
}

const FRESH_TONE: Readonly<Record<WorkflowFreshness, HomeWorkflowTone>> = {
  fresh: 'good',
  stale: 'warn',
  missing: 'alert',
  future: 'warn',
  wrong_kind: 'alert',
  contradictory: 'alert',
  not_granted: 'warn',
};

function inputRow(
  r: WorkflowInputRow,
  kind: WorkflowKind,
  names: HomeWorkflowNames,
  now: number,
  o: HomeViewOptions,
) {
  const w = homeWorkflowsWords(o.locale);
  const bits = [fillWords(w.input.usedBy, { items: itemsText(r.usedBy, kind, names, o) })];
  if (r.reading) bits.push(fillWords(w.input.reads, { reading: homeWorkflowReading(r.reading, o) }));
  if (r.at) bits.push(homeWorkflowWhen(r.at, now, o));
  return {
    key: `input:${r.valueId ?? r.feed}:${r.role}`,
    glyph: r.feed ? 'cloud' : 'gauge',
    tone: FRESH_TONE[r.freshness],
    title: w.input.roles[r.role],
    detail: bits.join(' · '),
    tags: [{ text: w.freshness[r.freshness], tone: FRESH_TONE[r.freshness] }],
    item: r.usedBy[0] ?? null,
  } satisfies HomeWorkflowRowView;
}

function interlockRow(
  r: WorkflowInterlockRow,
  kind: WorkflowKind,
  names: HomeWorkflowNames,
  o: HomeViewOptions,
) {
  const w = homeWorkflowsWords(o.locale);
  const tone: HomeWorkflowTone = r.state === 'clear' ? 'good' : r.state === 'active' ? 'warn' : 'alert';
  const detail = [fillWords(w.interlock.effect[r.effect], { items: itemsText(r.scope, kind, names, o) })];
  if (r.state === 'fails_safe') detail.push(w.interlock.failsSafe);
  const ref: WorkflowItemRef = { item: 'interlock', id: r.interlock };
  return {
    key: `interlock:${r.interlock}`,
    glyph: 'shield',
    tone,
    title: homeWorkflowItemLabel(ref, kind, names, o),
    detail: detail.join(' · '),
    tags: [{ text: w.interlock.state[r.state], tone }],
    item: ref,
  } satisfies HomeWorkflowRowView;
}

function holdRow(
  r: WorkflowHoldRow,
  kind: WorkflowKind,
  names: HomeWorkflowNames,
  now: number,
  o: HomeViewOptions,
) {
  const w = homeWorkflowsWords(o.locale);
  const bits = [
    r.until ? fillWords(w.hold.until, { time: homeWorkflowWhen(r.until, now, o) }) : w.hold.untilSession,
  ];
  if (r.by) bits.push(fillWords(w.hold.by, { name: homeWorkflowPersonLabel(r.by, names, o) }));
  return {
    key: `hold:${homeWorkflowItemKey(r.item)}:${r.hold}`,
    glyph: r.hold === 'hand' ? 'hand' : 'pause',
    tone: 'warn',
    title: homeWorkflowItemLabel(r.item, kind, names, o),
    detail: bits.join(' · '),
    tags: [{ text: w.hold.kinds[r.hold], tone: 'warn' }],
    item: r.item,
  } satisfies HomeWorkflowRowView;
}

/** What a command would set, in words. */
export function homeWorkflowCommandText(command: WorkflowCommand, o: HomeViewOptions): string {
  const w = homeWorkflowsWords(o.locale).command;
  switch (command.op) {
    case 'switch':
      return command.on ? w.on : w.off;
    case 'level':
      return fillWords(w.level, { percent: `${num(command.percent, 0, o)} %` });
    case 'current':
      return fillWords(w.current, {
        amps: `${num(command.amps, Number.isInteger(command.amps) ? 0 : 1, o)} A`,
      });
    case 'mode':
      return w.mode[command.mode];
  }
}

/** Why a step did something: the catalog's words, or Home's word with spaces. */
export function homeWorkflowReasonText(reason: string, o: HomeViewOptions): string {
  const w = homeWorkflowsWords(o.locale).reasons as Readonly<Record<string, string>>;
  return Object.hasOwn(w, reason) ? (w[reason] as string) : homeWorkflowWord(reason);
}

/** “Simulated”, on every record that is: nothing real ever wears it, and nothing simulated goes without. */
function simulatedTag(simulated: boolean, o: HomeViewOptions): { text: string; tone: HomeWorkflowTone }[] {
  return simulated ? [{ text: homeWorkflowsWords(o.locale).rehearsal.simulated, tone: 'calm' }] : [];
}

function recordRow(
  r: WorkflowRehearsalRow,
  kind: WorkflowKind,
  names: HomeWorkflowNames,
  now: number,
  o: HomeViewOptions,
) {
  const w = homeWorkflowsWords(o.locale);
  const refused = r.outcome === 'refused';
  const bits = [
    homeWorkflowCommandText(r.command, o),
    fillWords(w.record.because, { reason: homeWorkflowReasonText(r.reason, o) }),
    homeWorkflowWhen(r.at, now, o),
  ];
  if (refused && r.refusal) bits.push(fillWords(w.record.refused, { why: homeWorkflowWord(r.refusal) }));
  const tags: { text: string; tone: HomeWorkflowTone }[] = simulatedTag(r.simulated, o);
  if (r.protective) tags.push({ text: w.record.protective, tone: 'good' });
  tags.push(
    refused
      ? { text: w.record.refusedTag, tone: 'warn' }
      : { text: r.outcome === 'sent' ? w.record.sent : w.record.recorded, tone: 'calm' },
  );
  return {
    key: `record:${r.at}:${homeWorkflowItemKey(r.item)}:${r.valueId}`,
    glyph: 'send',
    tone: refused ? 'warn' : 'calm',
    title: homeWorkflowItemLabel(r.item, kind, names, o),
    detail: bits.join(' · '),
    tags,
    item: r.item,
  } satisfies HomeWorkflowRowView;
}

function zoneRow(r: ClimateZoneRow, names: HomeWorkflowNames, o: HomeViewOptions) {
  const w = homeWorkflowsWords(o.locale).zone;
  const doing = r.heat ? w.heat : r.cool ? w.cool : w.idle;
  const bits = [doing, w.sensors[r.sensors]];
  const tags: { text: string; tone: HomeWorkflowTone }[] = [];
  if (r.frost) tags.push({ text: w.frost, tone: 'warn' });
  if (r.overheat) tags.push({ text: w.overheat, tone: 'warn' });
  if (r.dewBlocked) tags.push({ text: w.dewBlocked, tone: 'warn' });
  const ref: WorkflowItemRef = { item: 'zone', id: r.zone };
  return {
    key: `zone:${r.zone}`,
    glyph: 'thermometer',
    tone: r.sensors === 'ok' ? (tags.length ? 'warn' : 'calm') : 'warn',
    title: homeWorkflowItemLabel(ref, 'climate', names, o),
    detail: bits.join(' · '),
    tags,
    item: ref,
  } satisfies HomeWorkflowRowView;
}

/** A circuit's mode as a word in a sentence. */
function modeWord(mode: 'heating' | 'cooling', o: HomeViewOptions): string {
  const w = homeWorkflowsWords(o.locale).zone;
  return (mode === 'heating' ? w.heat : w.cool).toLocaleLowerCase(formatLocaleOf(o.locale));
}

function equipmentRow(r: ClimateEquipmentRow, names: HomeWorkflowNames, now: number, o: HomeViewOptions) {
  const w = homeWorkflowsWords(o.locale).equipment;
  const bits = [w.roles[r.role], w.status[r.status]];
  if (r.target !== null)
    bits.push(
      fillWords(w.target, {
        target:
          typeof r.target === 'number'
            ? `${num(r.target, 0, o)} %`
            : r.role === 'selector'
              ? modeWord(r.target ? 'cooling' : 'heating', o)
              : r.target
                ? w.on
                : w.off,
      }),
    );
  if (r.override)
    bits.push(fillWords(w.override[r.override.by], { time: homeWorkflowWhen(r.override.until, now, o) }));
  if (r.interlock !== 'none') bits.push(w.interlock[r.interlock]);
  const tags: { text: string; tone: HomeWorkflowTone }[] = [];
  if (r.protective) tags.push({ text: homeWorkflowsWords(o.locale).record.protective, tone: 'good' });
  const ref: WorkflowItemRef = { item: 'equipment', id: r.equipment };
  return {
    key: `equipment:${r.equipment}`,
    glyph: r.role === 'valve' ? 'valve' : r.role === 'source' ? 'flame' : r.role === 'fan' ? 'fan' : 'pump',
    tone: r.status === 'lost' ? 'alert' : r.override || r.interlock !== 'none' ? 'warn' : 'calm',
    title: homeWorkflowItemLabel(ref, 'climate', names, o),
    detail: bits.join(' · '),
    tags,
    item: ref,
  } satisfies HomeWorkflowRowView;
}

function queueRow(r: WaterQueueRow, names: HomeWorkflowNames, now: number, o: HomeViewOptions) {
  const w = homeWorkflowsWords(o.locale);
  const who =
    r.source === 'program' && r.program
      ? fillWords(w.queue.program, {
          name: homeWorkflowItemLabel({ item: 'program', id: r.program }, 'water', names, o),
        })
      : fillWords(w.queue.manual, { name: homeWorkflowPersonLabel(r.by, names, o) });
  const ref: WorkflowItemRef = { item: 'zone', id: r.zone };
  return {
    key: `queue:${r.entry}`,
    glyph: 'droplets',
    tone: 'calm',
    title: homeWorkflowItemLabel(ref, 'water', names, o),
    detail: [
      homeWorkflowDuration(r.seconds, o),
      who,
      fillWords(w.queue.queued, { time: homeWorkflowWhen(r.queued, now, o) }),
    ].join(' · '),
    tags: [{ text: w.rehearsal.simulated, tone: 'calm' }],
    item: ref,
  } satisfies HomeWorkflowRowView;
}

/** Why a run stopped, in words. */
export function homeWorkflowStopText(reason: string, o: HomeViewOptions): string {
  const w = homeWorkflowsWords(o.locale).stopReasons as Readonly<Record<string, string>>;
  return Object.hasOwn(w, reason) ? (w[reason] as string) : homeWorkflowWord(reason);
}

function runRow(r: WaterRunRow, names: HomeWorkflowNames, o: HomeViewOptions) {
  const w = homeWorkflowsWords(o.locale);
  const ref: WorkflowItemRef = { item: 'zone', id: r.zone };
  return {
    key: `run:${r.run}`,
    glyph: 'droplets',
    tone: r.phase === 'stopping' ? 'warn' : 'good',
    title: homeWorkflowItemLabel(ref, 'water', names, o),
    detail: r.stopReason
      ? fillWords(w.run.stopping, { reason: homeWorkflowStopText(r.stopReason, o) })
      : w.run.phase[r.phase],
    tags: simulatedTag(r.simulated, o),
    item: ref,
  } satisfies HomeWorkflowRowView;
}

/** A water scope as an item reference. */
export function homeWorkflowScopeRef(scope: WaterScope): WorkflowItemRef {
  return scope.kind === 'system' ? { item: 'system', id: null } : { item: scope.kind, id: scope.id };
}

function faultRow(r: WaterFaultRow, names: HomeWorkflowNames, now: number, o: HomeViewOptions) {
  const w = homeWorkflowsWords(o.locale).fault;
  const ref = homeWorkflowScopeRef(r.scope);
  return {
    key: `fault:${r.fault}`,
    glyph: 'alert',
    tone: r.latched ? 'alert' : 'warn',
    title: `${w.kinds[r.kind]} · ${homeWorkflowItemLabel(ref, 'water', names, o)}`,
    detail: [
      r.latched ? w.latched : w.passing,
      fillWords(w.since, { time: homeWorkflowWhen(r.opened, now, o) }),
    ].join(' · '),
    tags: [],
    item: ref,
  } satisfies HomeWorkflowRowView;
}

function historyRow(r: WaterHistoryRow, names: HomeWorkflowNames, now: number, o: HomeViewOptions) {
  const w = homeWorkflowsWords(o.locale);
  const ref: WorkflowItemRef | null = r.zone
    ? { item: 'zone', id: r.zone }
    : r.program
      ? { item: 'program', id: r.program }
      : null;
  const bits = [w.history.source[r.source], homeWorkflowStopText(r.reason, o)];
  if (r.ranS > 0) bits.push(fillWords(w.history.ran, { duration: homeWorkflowDuration(r.ranS, o) }));
  bits.push(homeWorkflowWhen(r.at, now, o));
  const bad = r.outcome === 'stop_unconfirmed' || r.outcome === 'refused';
  return {
    key: `history:${r.at}:${r.run ?? ''}:${r.zone ?? ''}:${r.program ?? ''}`,
    glyph: 'history',
    tone: bad ? 'warn' : 'calm',
    title: `${w.history.outcome[r.outcome]} · ${ref ? homeWorkflowItemLabel(ref, 'water', names, o) : w.item.system.water}`,
    detail: bits.join(' · '),
    tags: simulatedTag(r.simulated, o),
    item: ref,
  } satisfies HomeWorkflowRowView;
}

function chargerRow(r: ChargerRow, names: HomeWorkflowNames, now: number, o: HomeViewOptions) {
  const w = homeWorkflowsWords(o.locale);
  const c = w.charger;
  const bits: string[] = [r.enabled ? c.phase[r.phase] : c.off];
  if (r.session)
    bits.push(
      r.session.measured && r.session.energyKwh !== null
        ? fillWords(c.session, { energy: `${num(r.session.energyKwh, 1, o)} kWh` })
        : c.unmeasured,
    );
  if (r.confirmedCurrentA !== null)
    bits.push(
      fillWords(c.current, {
        amps: `${num(r.confirmedCurrentA, Number.isInteger(r.confirmedCurrentA) ? 0 : 1, o)} A`,
      }),
    );
  if (r.override)
    bits.push(fillWords(c.override[r.override.kind], { time: homeWorkflowWhen(r.override.until, now, o) }));
  if (r.blocks.length)
    bits.push(
      fillWords(c.waiting, {
        words: homeWorkflowList(
          r.blocks.map((b) => homeWorkflowReasonText(b, o)),
          o,
        ),
      }),
    );
  if (r.stopReason) bits.push(fillWords(c.stopped, { reason: homeWorkflowStopText(r.stopReason, o) }));
  const ref: WorkflowItemRef = { item: 'charger', id: r.charger };
  return {
    key: `charger:${r.charger}`,
    glyph: 'plug',
    tone:
      r.phase === 'yielded' || r.phase === 'interrupted' ? 'warn' : r.phase === 'active' ? 'good' : 'calm',
    title: homeWorkflowItemLabel(ref, 'charging', names, o),
    detail: bits.join(' · '),
    tags: [{ text: w.rehearsal.simulated, tone: 'calm' }],
    item: ref,
  } satisfies HomeWorkflowRowView;
}

function supplyRow(r: ChargingSupplyRow, names: HomeWorkflowNames, o: HomeViewOptions) {
  const w = homeWorkflowsWords(o.locale).supply;
  const amps = (a: number) => `${num(a, Number.isInteger(a) ? 0 : 1, o)} A`;
  const bits = [
    r.fresh && r.highestA !== null
      ? fillWords(w.line, { amps: amps(r.highestA), limit: amps(r.limitA) })
      : w.unknown,
    fillWords(w.feeds, {
      items: itemsText(
        r.chargers.map((id) => ({ item: 'charger', id })),
        'charging',
        names,
        o,
      ),
    }),
  ];
  if (r.lowering) bits.push(w.lowering);
  const ref: WorkflowItemRef = { item: 'supply', id: r.supply };
  return {
    key: `supply:${r.supply}`,
    glyph: 'zap',
    tone: !r.fresh ? 'warn' : r.lowering ? 'warn' : 'calm',
    title: homeWorkflowItemLabel(ref, 'charging', names, o),
    detail: bits.join(' · '),
    tags: [],
    item: ref,
  } satisfies HomeWorkflowRowView;
}

/** The rows of one page of a part, as cards draw them; a summary has none (its view is `homeWorkflowSummaryView`). */
export function homeWorkflowPartRows(
  page: WorkflowsOutput,
  names: HomeWorkflowNames,
  now: number,
  o: HomeViewOptions,
): HomeWorkflowRowView[] {
  const kind = page.kind;
  switch (page.part) {
    case 'summary':
      return [];
    case 'gaps':
      return [];
    case 'inputs':
      return (page as Page<'inputs'>).inputs.map((r) => inputRow(r, kind, names, now, o));
    case 'interlocks':
      return (page as Page<'interlocks'>).interlocks.map((r) => interlockRow(r, kind, names, o));
    case 'holds':
      return (page as Page<'holds'>).holds.map((r) => holdRow(r, kind, names, now, o));
    case 'rehearsal':
      return (page as Page<'rehearsal'>).records.map((r) => recordRow(r, kind, names, now, o));
    case 'zones':
      return (page as Page<'zones'>).zones.map((r) => zoneRow(r, names, o));
    case 'equipment':
      return (page as Page<'equipment'>).equipment.map((r) => equipmentRow(r, names, now, o));
    case 'queue':
      return (page as Page<'queue'>).queue.map((r) => queueRow(r, names, now, o));
    case 'runs':
      return (page as Page<'runs'>).runs.map((r) => runRow(r, names, o));
    case 'faults':
      return (page as Page<'faults'>).faults.map((r) => faultRow(r, names, now, o));
    case 'history':
      return (page as Page<'history'>).history.map((r) => historyRow(r, names, now, o));
    case 'chargers':
      return (page as Page<'chargers'>).chargers.map((r) => chargerRow(r, names, now, o));
    case 'supplies':
      return (page as Page<'supplies'>).supplies.map((r) => supplyRow(r, names, o));
    // From 2.57 and 2.58: these have cards of their own (`workflowsReady.ts`), not rows.
    case 'circuits':
    case 'comfort':
    case 'owners':
    case 'compare':
    case 'garden':
    case 'plan':
      return [];
  }
}

/** The items each page's rows name, by key: zones water lists nowhere else, chargers, equipment, supplies. */
export function homeWorkflowItemsOf(pages: readonly WorkflowsOutput[]): Map<string, WorkflowItemRef> {
  const out = new Map<string, WorkflowItemRef>();
  const add = (ref: WorkflowItemRef | null | undefined) => {
    if (ref?.id) out.set(homeWorkflowItemKey(ref), ref);
  };
  for (const page of pages)
    switch (page.part) {
      case 'summary':
        for (const g of page.gaps) add(g.item);
        break;
      case 'gaps':
        for (const g of (page as Page<'gaps'>).gaps) add(g.item);
        break;
      case 'inputs':
        for (const r of (page as Page<'inputs'>).inputs) for (const u of r.usedBy) add(u);
        break;
      case 'interlocks':
        for (const r of (page as Page<'interlocks'>).interlocks) for (const u of r.scope) add(u);
        break;
      case 'holds':
        for (const r of (page as Page<'holds'>).holds) add(r.item);
        break;
      case 'rehearsal':
        for (const r of (page as Page<'rehearsal'>).records) add(r.item);
        break;
      case 'zones':
        for (const r of (page as Page<'zones'>).zones) add({ item: 'zone', id: r.zone });
        break;
      case 'equipment':
        for (const r of (page as Page<'equipment'>).equipment) add({ item: 'equipment', id: r.equipment });
        break;
      case 'queue':
        for (const r of (page as Page<'queue'>).queue) {
          add({ item: 'zone', id: r.zone });
          add({ item: 'supply', id: r.supply });
        }
        break;
      case 'runs':
        for (const r of (page as Page<'runs'>).runs) add({ item: 'zone', id: r.zone });
        break;
      case 'faults':
        for (const r of (page as Page<'faults'>).faults) add(homeWorkflowScopeRef(r.scope));
        break;
      case 'history':
        for (const r of (page as Page<'history'>).history) if (r.zone) add({ item: 'zone', id: r.zone });
        break;
      case 'chargers':
        for (const r of (page as Page<'chargers'>).chargers) add({ item: 'charger', id: r.charger });
        break;
      case 'supplies':
        for (const r of (page as Page<'supplies'>).supplies) {
          add({ item: 'supply', id: r.supply });
          for (const id of r.chargers) add({ item: 'charger', id });
        }
        break;
      case 'circuits':
        for (const r of (page as Page<'circuits'>).circuits) add({ item: 'circuit', id: r.circuit });
        break;
      case 'comfort':
        for (const r of (page as Page<'comfort'>).comfort) add({ item: 'zone', id: r.zone });
        break;
      case 'owners':
        for (const r of (page as Page<'owners'>).owners) add(r.item);
        break;
      case 'compare':
        for (const r of (page as Page<'compare'>).compare) add({ item: 'equipment', id: r.equipment });
        break;
      case 'garden':
        for (const r of (page as Page<'garden'>).garden) {
          add({ item: 'zone', id: r.zone });
          add({ item: 'supply', id: r.supply });
        }
        break;
      case 'plan':
        for (const r of (page as Page<'plan'>).plan) add({ item: 'program', id: r.program });
        break;
    }
  return out;
}

/**
 * Where a setup path is, in words: the section and the item there (by its name or id when the draft's items are known,
 * else by its place) and the field's label. Empty when the path names nothing the app knows.
 */
export function homeWorkflowIssueWhere(
  path: string,
  kind: WorkflowKind,
  items: Readonly<Record<string, readonly HomeWorkflowSetupItem[]>> | null,
  names: HomeWorkflowNames,
  o: HomeViewOptions,
  /** The plainer names of a setup's parts from 2.57 and 2.58. */
  plain: Readonly<Record<string, string>> | null = null,
): string {
  const w = homeWorkflowsWords(o.locale);
  const place = homeWorkflowPathPlace(kind, path);
  if (!place) return '';
  const sections: Readonly<Record<string, string>> = { ...w.setup.sections, ...plain };
  const sectionText = sections[place.section] ?? place.section;
  let where = sectionText;
  if (place.index !== null) {
    const item = items?.[place.section]?.[place.index]?.item;
    const id = homeWorkflowItemId(item);
    const ref = { item: HOME_WORKFLOW_SECTION_ITEM[place.section] ?? place.section, id };
    where = id
      ? homeWorkflowItemLabel(ref, kind, names, o)
      : fillWords(w.setup.check.item, { section: sectionText, n: String(place.index + 1) });
  }
  const key = homeWorkflowPathField(place.rest);
  const fields = w.field as Readonly<Record<string, string>>;
  const label = key
    ? (fields[key] ?? fields[`word${key.charAt(0).toUpperCase()}${key.slice(1)}`] ?? null)
    : null;
  if (!label) return where;
  // Those forms are typed in minutes: the unit belongs to the field, not to where it is.
  return fillWords(w.setup.check.at, { where, field: plain ? label.replace(/ \(\w+\)$/, '') : label });
}
