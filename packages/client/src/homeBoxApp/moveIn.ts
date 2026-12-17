/**
 * The familiar move-in from Home Assistant in the apps (Home API 2.22, `docs/contracts/home-move-in.md`): what its
 * screens say and decide, pure and shared by the web and the phone.
 *
 * - Start screens: which Home Assistant dashboards to copy so each person opens Home on what they know
 *   (`homeMoveInStartPlan`), as one of three layouts, with the household's starts only on the asker's explicit yes and
 *   their own copy only theirs unless they share it. A start someone already chose here stays, and a dashboard Home
 *   already brought in is copied again only during an explicit restart.
 * - Bring in: what a preview of both sources read (`homeMoveInSourcesView`).
 * - Compatibility: switching lights through Home Assistant while the home moves, the owner's explicit choice
 *   (`homeMoveInCompatibilityView`), and how one dashboard tap goes (`homeMoveInTap`): Home's own `control`,
 *   `migration.control` by the row's key, or nowhere. A tap has one route; nothing falls back to another.
 * - Where each thing stands (`homeMoveInStatusView`, `homeMoveInRowView`): what keeps working without Home Assistant,
 *   what still blocks switching it off, and what to do about each.
 *
 * After Bring in the Home box reads nothing from Home Assistant by itself, so a reading from Home Assistant is the last
 * one it had, never called live; Shadow shows no score and nothing here waits on one.
 *
 * What copying left out of a dashboard (`homeMoveInNotCopiedView`) is Home Assistant's card types and entity names:
 * the apps show them as plain text, and only the reasons ever go to an assistant.
 */
import {
  type ControlValue,
  DASHBOARD_NOT_COPIED_MAX,
  type DashboardNotCopiedWhy,
  type DashboardsBringInInput,
  type DashboardsBringInOutput,
  type DashboardsList,
  deviceOfValue,
  type HaDashboard,
  type HaDashboards,
  HOME_MOVE_IN_MINOR,
  type HomeApiVersion,
  type HomeRole,
  type ImportPreview,
  isMoveDashboardValue,
  type MigrationControlInput,
  type MigrationControlRefusal,
  type MigrationStatus,
  MOVE_IN_STATES,
  type MoveInBlocker,
  type MoveInCapability,
  type MoveInCompatibility,
  type MoveInKey,
  type MoveInReason,
  type MoveInRow,
  type MoveInState,
  type MoveInUnavailable,
  moveInTapRoute,
} from '@whombat/home-api/v2';
import { formatHomeReading } from '../homeBox/format';
import { formatHomeCount, homeList } from '../homeBox/views';
import { type HomeViewOptions, homeClock, homeDayKey, homeSince } from '../homeBox/when';
import { clientTree } from '../i18n/catalog';
import { HOME_MOVE_IN_WORDS } from '../i18n/messages/homeMoveIn';
import { homeDashboardWords } from './dashboards';
import type { HomeMigrateBringInView } from './migrate';
import { fillWords } from './words';

/** The familiar move-in's words, in the page's language. */
export function homeMoveInWords(locale?: string | null) {
  return clientTree(locale, HOME_MOVE_IN_WORDS);
}

export type HomeMoveInWords = ReturnType<typeof homeMoveInWords>;

type Vars = Record<string, string | number>;
const fill = (text: string, vars: Vars) =>
  fillWords(text, Object.fromEntries(Object.entries(vars).map(([k, v]) => [k, String(v)])));
const words = (o: HomeViewOptions) => homeMoveInWords(o.locale);

/** `at 10:12` today, `on Tuesday` this week, `on 5 December` before. */
export function homeMoveInWhen(iso: string, o: HomeViewOptions = {}): string {
  const w = words(o).when;
  const now = o.now ?? new Date();
  if (homeDayKey(new Date(iso), o) === homeDayKey(now, o)) return fill(w.today, { time: homeClock(iso, o) });
  return fill(w.day, { day: homeSince(iso, o) });
}

/* Who, which version --------------------------------------------------------------------------------------------- */

/** Whether a Home box has the familiar move-in: Home API 2 from the minor that brought it. */
export function homeMoveInSpoken(api: Pick<HomeApiVersion, 'major' | 'minor'> | null | undefined): boolean {
  return !!api && api.major === 2 && api.minor >= HOME_MOVE_IN_MINOR;
}

/** Whether this role reads where each thing stands and copies Home Assistant's dashboards: owners and admins. */
export function homeMoveInMayRead(role: HomeRole | null | undefined): boolean {
  return role === 'owner' || role === 'admin';
}

/** Whether this role switches compatibility and controls through it: the owner alone. */
export function homeMoveInMayControl(role: HomeRole | null | undefined): boolean {
  return role === 'owner';
}

/* Start screens -------------------------------------------------------------------------------------------------- */

/**
 * How Home should look once the dashboards come in: as in Home Assistant, as in Home Assistant and then improved by
 * Home's AI (the AI move's own consent step comes after), or fresh, with nothing copied.
 */
export const HOME_MOVE_IN_LAYOUTS = ['familiar', 'improve', 'fresh'] as const;
export type HomeMoveInLayout = (typeof HOME_MOVE_IN_LAYOUTS)[number];

/** What the asker chose on the start screens' page. Everything shared starts off. */
export interface HomeMoveInStartChoices {
  layout: HomeMoveInLayout;
  /** A dashboard the person picked instead of the recommendation, or when the source has none. */
  dashboard?: string;
  /**
   * The asker's explicit yes to copying the starts of others here as dashboards everyone sees, each the start of whoever
   * opened it first in Home Assistant and has chosen none here.
   */
  household: boolean;
  /** Their own start copied as a dashboard everyone sees, instead of only theirs. */
  shareYours: boolean;
  /** One more Home Assistant dashboard for a wall tablet: shared, nobody's start. Null for none. */
  tablet: string | null;
}

export const HOME_MOVE_IN_START_DEFAULTS: HomeMoveInStartChoices = {
  layout: 'familiar',
  household: false,
  shareYours: false,
  tablet: null,
};

/** One call of the plan, in order. */
export type HomeMoveInStartStep =
  | {
      kind: 'bring_in';
      path: string;
      title: string;
      /** Why it is copied: the asker's start, another's start here, or the wall tablet. */
      for: 'yours' | 'household' | 'tablet';
      input: DashboardsBringInInput;
      /**
       * Make the copy the asker's start after it is saved, when `startFor` can't: Home Assistant's start for everyone,
       * copied as one of the household's, for an asker Bring in didn't match to a Home Assistant person.
       */
      thenStart: boolean;
    }
  /** Home brought the asker's start in before (`when`): that copy becomes their start (`dashboards.start.set`). */
  | { kind: 'start'; path: string; title: string; dashboard: string; when: string };

/** A Home Assistant dashboard the plan leaves alone, and why. */
export interface HomeMoveInStartSkip {
  path: string;
  title: string;
  /** `already`: Home brought it in before (`when`), and copying it again would make a second one. */
  why: 'already';
  when: string;
}

export interface HomeMoveInStartPlan {
  steps: HomeMoveInStartStep[];
  skipped: HomeMoveInStartSkip[];
  /** The asker's Home Assistant start: their own, or Home Assistant's for everyone; null when there's none. */
  yours: { path: string; title: string; from: 'yours' | 'home' } | null;
  /** The asker already starts on a dashboard here, which stays. */
  keepsStart: boolean;
  currentStart?: string;
  /** The household's starts besides the asker's that the household choice would copy. */
  household: string[];
  /** Dashboards a wall tablet could show: those no start takes and Home hasn't brought in. */
  tablets: { path: string; title: string }[];
  /** After the copies, the AI move's consent step with Home Assistant's dashboards ticked. */
  ai: boolean;
}

/**
 * The calls that make each start screen again: every start of the household as a shared copy that becomes the start of
 * whoever opened it first (`startFor: 'matched'`, with the asker's explicit yes), then the asker's own (`startFor:
 * 'me'`) when it wasn't among them, then the tablet's. Nobody's start changes where they chose one here: the Home box
 * keeps others', and the asker's own is sent only while they have none. Unless restarting, a dashboard isn't copied
 * again; when it is the asker's start, that copy becomes their start if the box can identify a single visible copy by source path.
 */
export function homeMoveInStartPlan(
  ha: Pick<HaDashboards, 'dashboards' | 'recommended'>,
  mine: Pick<DashboardsList, 'dashboards' | 'start'>,
  choices: HomeMoveInStartChoices,
  restart = false,
): HomeMoveInStartPlan {
  const byPath = new Map<string, HaDashboard>(ha.dashboards.map((d) => [d.path, d]));
  const rec = ha.recommended ?? null;
  const keepsStart = mine.start !== null;
  const currentStart = mine.dashboards.find((d) => d.id === mine.start)?.name;
  const yoursPath =
    choices.dashboard && byPath.has(choices.dashboard)
      ? choices.dashboard
      : (rec?.yours ?? rec?.home ?? null);
  const yoursHa = yoursPath ? byPath.get(yoursPath) : undefined;
  const yours = yoursHa
    ? {
        path: yoursHa.path,
        title: yoursHa.title,
        from: choices.dashboard || rec?.yours ? ('yours' as const) : ('home' as const),
      }
    : null;
  const matched = [...new Set(rec?.matched ?? [])].filter((p) => byPath.has(p));
  const household = matched.filter((p) => p !== yours?.path);
  const steps: HomeMoveInStartStep[] = [];
  const skipped: HomeMoveInStartSkip[] = [];
  const taken = new Set<string>();
  // A title can be renamed, translated or reused by a different dashboard.
  const copyOf = (d: HaDashboard) => {
    const ids = rec?.copies?.filter((c) => c.path === d.path) ?? [];
    if (ids.length !== 1) return null;
    return mine.dashboards.find((c) => c.id === ids[0]?.id)?.id ?? null;
  };
  const already = (d: HaDashboard, isYours: boolean): boolean => {
    if (restart || d.broughtIn === null) return false;
    const copy = isYours && !keepsStart ? copyOf(d) : null;
    if (copy) steps.push({ kind: 'start', path: d.path, title: d.title, dashboard: copy, when: d.broughtIn });
    else skipped.push({ path: d.path, title: d.title, why: 'already', when: d.broughtIn });
    return true;
  };
  const copying = choices.layout !== 'fresh';
  if (copying && choices.household)
    for (const path of matched) {
      const d = byPath.get(path) as HaDashboard;
      const isYours = path === yours?.path;
      taken.add(path);
      if (already(d, isYours)) continue;
      steps.push({
        kind: 'bring_in',
        path,
        title: d.title,
        for: isYours ? 'yours' : 'household',
        input: { dashboard: path, shared: true, startFor: 'matched' },
        // Home Assistant's start for everyone, for an asker it didn't match: `matched` leaves their start alone.
        thenStart: isYours && (yours?.from === 'home' || !!choices.dashboard) && !keepsStart,
      });
    }
  if (copying && yours && !taken.has(yours.path)) {
    taken.add(yours.path);
    const d = byPath.get(yours.path) as HaDashboard;
    if (!already(d, true))
      steps.push({
        kind: 'bring_in',
        path: yours.path,
        title: yours.title,
        for: 'yours',
        input: {
          dashboard: yours.path,
          shared: choices.shareYours,
          ...(keepsStart ? {} : { startFor: 'me' as const }),
        },
        thenStart: false,
      });
  }
  const starts = new Set([...matched, ...(yours ? [yours.path] : [])]);
  const tablets = ha.dashboards
    .filter((d) => !starts.has(d.path) && (restart || d.broughtIn === null))
    .map((d) => ({ path: d.path, title: d.title }));
  if (copying && choices.tablet && !taken.has(choices.tablet)) {
    const d = byPath.get(choices.tablet);
    if (d && !already(d, false))
      steps.push({
        kind: 'bring_in',
        path: d.path,
        title: d.title,
        for: 'tablet',
        input: { dashboard: d.path, shared: true },
        thenStart: false,
      });
  }
  // Apply the chosen start first, before a matched copy can fill that slot with the previous default.
  if (choices.dashboard && yours)
    steps.sort((a, b) => Number(b.path === yours.path) - Number(a.path === yours.path));
  return {
    steps,
    skipped,
    yours,
    keepsStart,
    currentStart,
    household,
    tablets,
    ai: choices.layout === 'improve',
  };
}

export interface HomeMoveInLayoutView {
  layout: HomeMoveInLayout;
  label: string;
  line: string;
  chosen: boolean;
}

export interface HomeMoveInStartRowView {
  path: string;
  name: string;
  /** `Only you` or `Everyone`. */
  who: string;
  shared: boolean;
  /** `Becomes your start`, `Becomes the start of whoever opened it first`, `Nobody’s start changes`. */
  start: string;
}

export interface HomeMoveInStartsView {
  title: string;
  lead: string;
  layoutTitle: string;
  layouts: HomeMoveInLayoutView[];
  /** The asker's start in Home Assistant, and what becomes of it; null line when it is simply copied. */
  yours: { label: string; name: string; line: string | null } | null;
  /** `Home Assistant has no start dashboard for you.`; null when there is one. */
  yoursNone: string | null;
  /** The household's starts: offered only when there are others' to copy. */
  household: { title: string; line: string; on: boolean } | null;
  /**
   * `Only your own start is copied.`, while the household's starts are offered and left off and the asker's own copy is
   * made apart; who sees that copy is the share choice's own line, so this doesn't say it again.
   */
  privateNote: string | null;
  /** Shown while a layout copies anything and there's a dashboard left for a tablet. */
  tablet: {
    title: string;
    line: string;
    none: string;
    options: { path: string; title: string; chosen: boolean }[];
  } | null;
  rows: HomeMoveInStartRowView[];
  /** What isn't copied again, each a line. */
  skipped: string[];
  /** `Copy 2 dashboards`, or `Continue` when nothing is copied. */
  submit: string;
  /** `There’s nothing to copy. Your start stays as it is.`; null when something is. */
  nothing: string | null;
  /** `Next, choose what Home’s AI may look at.` with Improve it with AI. */
  aiNext: string | null;
}

/** The start screens' page: the three layouts, the asker's start, the household's and the tablet, and what is copied. */
export function homeMoveInStartsView(
  plan: HomeMoveInStartPlan,
  choices: HomeMoveInStartChoices,
  o: HomeViewOptions = {},
): HomeMoveInStartsView {
  const w = words(o).starts;
  const copying = choices.layout !== 'fresh';
  const yoursStep = plan.steps.find((s) => s.path === plan.yours?.path);
  const yoursSkip = plan.skipped.find((s) => s.path === plan.yours?.path);
  const yoursLine = !plan.yours
    ? null
    : plan.keepsStart
      ? plan.currentStart
        ? fill(w.keep, { name: plan.currentStart })
        : w.doneKept
      : yoursStep?.kind === 'start'
        ? fill(w.alreadyStart, { name: plan.yours.title, when: homeMoveInWhen(yoursStep.when, o) })
        : yoursSkip
          ? fill(w.already, { name: yoursSkip.title, when: homeMoveInWhen(yoursSkip.when, o) })
          : null;
  const rows: HomeMoveInStartRowView[] = plan.steps.flatMap((s) => {
    if (s.kind !== 'bring_in') return [];
    const start =
      s.input.startFor === 'matched'
        ? w.becomesTheirs
        : s.input.startFor === 'me' || s.thenStart
          ? w.becomesYours
          : w.staysAsIs;
    return [
      {
        path: s.path,
        name: s.title,
        who: s.input.shared ? w.everyone : w.onlyYou,
        shared: s.input.shared,
        start,
      },
    ];
  });
  const copies = rows.length;
  const ownCopy = plan.steps.some(
    (s) => s.kind === 'bring_in' && s.path === plan.yours?.path && s.input.startFor !== 'matched',
  );
  return {
    title: w.title,
    lead: w.lead,
    layoutTitle: w.layout.title,
    layouts: HOME_MOVE_IN_LAYOUTS.map((layout) => ({
      layout,
      label: w.layout[layout],
      line: w.layout[`${layout}Line`],
      chosen: choices.layout === layout,
    })),
    yours: plan.yours
      ? {
          label: plan.yours.from === 'yours' ? w.yours : w.yoursHome,
          name: plan.yours.title,
          line: copying ? yoursLine : null,
        }
      : null,
    yoursNone: plan.yours ? null : w.yoursNone,
    household:
      copying && plan.household.length > 0
        ? { title: w.share.title, line: w.share.line(plan.household.length), on: choices.household }
        : null,
    privateNote: copying && plan.household.length > 0 && !choices.household && ownCopy ? w.share.off : null,
    tablet:
      copying && (plan.tablets.length > 0 || choices.tablet)
        ? {
            title: w.tablet.title,
            line: w.tablet.line,
            none: w.tablet.none,
            options: plan.tablets.map((t) => ({ ...t, chosen: choices.tablet === t.path })),
          }
        : null,
    rows,
    skipped: copying
      ? plan.skipped
          .filter((s) => s.path !== plan.yours?.path)
          .map((s) => fill(w.already, { name: s.title, when: homeMoveInWhen(s.when, o) }))
      : [],
    submit: copies > 0 ? w.submit(copies) : w.submitFresh,
    nothing: copying && plan.steps.length === 0 ? w.nothing : null,
    aiNext: plan.ai ? w.aiNext : null,
  };
}

/** How copying went: each copy and what it left out, each that failed, and the asker's start after it. */
export interface HomeMoveInStartsResult {
  copied: { path: string; title: string; out: DashboardsBringInOutput }[];
  failed: { path: string; title: string; error: unknown }[];
  /** The asker's start after the last call that said it; undefined when no call did (below 2.22, or none made). */
  start?: string | null;
  /** The asker's start before. */
  before: string | null;
}

/** The most parts of one copy the done page lists; those past it are counted, never dropped silently. */
export const HOME_MOVE_IN_NOT_COPIED_SHOWN = 30;

/** The Home box's own last entry of a full list, `12 more`: how many it didn't list (its fixed words, not prose). */
const UNLISTED = /^(\d{1,6}) more$/;

/** What one copy left out: who sees the copy, how much stayed behind and why, the first parts by name. */
export interface HomeMoveInNotCopiedView {
  /** The copy's id. */
  dashboard: string;
  /** The copy's name: the home's own data, shown as text. */
  name: string;
  /** `Only you` or `Everyone`: who sees the copy. */
  who: string;
  shared: boolean;
  /** Every part left out, those the Home box only counted too. */
  count: number;
  /** `7 parts weren’t copied`, or `At least 64 …` when the Home box listed its most and didn't say how many more. */
  summary: string;
  /** The parts shown, in the Home box's order: Home Assistant's card type or entity, and why in plain words. */
  items: { what: string; why: DashboardNotCopiedWhy; reason: string }[];
  /** `And 12 more.` for the parts not shown; null when every part is. */
  more: string | null;
}

/**
 * What one copy left out, for the done page's disclosure. The Home box lists at most `DASHBOARD_NOT_COPIED_MAX` parts;
 * when there were more, its last entry counts the rest (`12 more`), which goes into the total instead of being shown as a
 * part. Null when nothing was left out.
 */
export function homeMoveInNotCopiedView(
  copy: { out: Pick<DashboardsBringInOutput, 'dashboard' | 'notCopied'> },
  o: HomeViewOptions = {},
): HomeMoveInNotCopiedView | null {
  const list = copy.out.notCopied;
  if (list.length === 0) return null;
  const w = words(o).starts;
  const why = homeDashboardWords(o.locale).bringIn.why;
  const last = list[list.length - 1];
  const full = list.length >= DASHBOARD_NOT_COPIED_MAX;
  const unlisted = list.length > 1 && last?.why === 'too_many' ? UNLISTED.exec(last.what) : null;
  const parts = unlisted ? list.slice(0, -1) : list;
  const count = parts.length + (unlisted ? Number(unlisted[1]) : 0);
  const shown = parts.slice(0, HOME_MOVE_IN_NOT_COPIED_SHOWN);
  const rest = count - shown.length;
  const d = copy.out.dashboard;
  return {
    dashboard: d.id,
    name: d.name,
    who: d.shared ? w.everyone : w.onlyYou,
    shared: d.shared,
    count,
    summary:
      full && !unlisted
        ? fill(w.leftOut.atLeast, { count: formatHomeCount(count, o.locale) })
        : w.leftOut.count(count),
    items: shown.map((p) => ({ what: p.what, why: p.why, reason: why[p.why] })),
    more: rest > 0 ? w.leftOut.more(rest) : null,
  };
}

/** What the page says when copying is done: how many, what didn't go, and where Home opens for the asker now. */
export function homeMoveInStartsDone(
  result: HomeMoveInStartsResult,
  names: Readonly<Record<string, string>>,
  o: HomeViewOptions = {},
): {
  done: string;
  lines: string[];
  /** Each copy that left something out, in the order they were made. */
  notCopied: HomeMoveInNotCopiedView[];
} {
  const w = words(o).starts;
  const lines: string[] = [];
  for (const f of result.failed) lines.push(fill(w.failed, { name: f.title }));
  const start = result.start === undefined ? result.before : result.start;
  if (start && start !== result.before) lines.push(fill(w.doneStart, { name: names[start] ?? '' }));
  else if (result.before) lines.push(w.doneKept);
  const notCopied = result.copied.flatMap((c) => homeMoveInNotCopiedView(c, o) ?? []);
  return { done: w.done(result.copied.length), lines, notCopied };
}

/**
 * Only the reasons of what a copy left out, for an assistant: Home Assistant's card types and entity names stay on
 * the page.
 */
export function homeMoveInNotCopiedForAsk(
  notCopied: readonly { why: DashboardNotCopiedWhy }[],
): { why: DashboardNotCopiedWhy }[] {
  return notCopied.map(({ why }) => ({ why }));
}

/* Bring in from both sources ------------------------------------------------------------------------------------- */

export interface HomeMoveInSourcesView {
  /** `Read from Home Assistant and its folder at 10:12`. */
  sub: string;
  /** What the folder added: things set up in YAML, and that it found people's starts. */
  lines: string[];
}

/** What a 2.22 preview read; null for an older Home box's, which doesn't say. */
export function homeMoveInSourcesView(
  p: Pick<ImportPreview, 'readAt' | 'sources'>,
  o: HomeViewOptions = {},
): HomeMoveInSourcesView | null {
  const s = p.sources;
  if (!s) return null;
  const w = words(o).sources;
  const time = homeSince(p.readAt, o);
  const sub = fill(s.live && s.files ? w.both : s.files ? w.files : w.live, { time });
  const lines: string[] = [];
  if (s.fromFiles && s.fromFiles.yamlEntities > 0) lines.push(w.yaml(s.fromFiles.yamlEntities));
  if (s.fromFiles?.starts) lines.push(w.starts);
  return { sub, lines };
}

/**
 * Bring in's preview where the start screens follow it: dashboards aren't left behind in Home Assistant, the person
 * chooses which to copy after Bring in, so the row of what stays there names only history and add-ons.
 */
export function homeMoveInBringInView(
  view: HomeMigrateBringInView,
  o: HomeViewOptions = {},
): HomeMigrateBringInView {
  const w = words(o).sources;
  return {
    ...view,
    groups: view.groups.map((g) => ({
      ...g,
      rows: g.rows.map((r) => (r.key === 'rest' ? { ...r, title: w.rest, lines: [w.restLine] } : r)),
    })),
  };
}

/* Compatibility -------------------------------------------------------------------------------------------------- */

export interface HomeMoveInCompatibilityView {
  title: string;
  line: string;
  on: boolean;
  /** `On` or `Off`. */
  label: string;
  /** `On since Tuesday, switched by Mara Okafor.` or `Off until you switch it on.` */
  state: string;
  /**
   * The owner's yes holds for one connection, one Bring in and one holder of control, and asks again after: said while
   * it is on or has been switched before; null before anybody switched it.
   */
  renew: string | null;
  /** Why nothing goes through Home Assistant now; null while it can. */
  why: string | null;
  whyCode: MoveInUnavailable | null;
  /** The owner may switch it on: never once the move is done or before anything is brought in. */
  mayTurnOn: boolean;
  mayTurnOff: boolean;
  /** `Only the owner switches this.` for everyone else. */
  ownerNote: string | null;
  /** What the owner agrees to before it goes on, and when they're asked again. */
  ask: { title: string; line: string; renew: string; yes: string; no: string };
}

/** Switching lights through Home Assistant while the home moves: off until the owner says yes. */
export function homeMoveInCompatibilityView(
  c: MoveInCompatibility,
  role: HomeRole | null | undefined,
  o: HomeViewOptions = {},
): HomeMoveInCompatibilityView {
  const w = words(o).compatibility;
  const owner = homeMoveInMayControl(role);
  const why = c.available ? null : c.why;
  return {
    title: w.title,
    line: w.line,
    on: c.enabled,
    label: c.enabled ? w.on : w.off,
    state:
      c.enabled && c.since && c.by
        ? fill(w.onLine, { when: homeSince(c.since, o), name: c.by })
        : c.enabled
          ? w.on
          : w.offLine,
    renew: c.enabled || c.since ? w.renew : null,
    why: why ? w.why[why] : null,
    whyCode: why,
    mayTurnOn: owner && !c.enabled && c.available,
    mayTurnOff: owner && c.enabled,
    ownerNote: owner ? null : w.owner,
    ask: { title: w.ask.title, line: w.ask.line, renew: w.renew, yes: w.ask.yes, no: w.ask.no },
  };
}

/* A dashboard tap during the move -------------------------------------------------------------------------------- */

/** What a tap's value asks of a light: its power for true or false, its brightness for a percent; null for anything else. */
export function homeMoveInSet(value: ControlValue): MigrationControlInput['set'] | null {
  if (typeof value === 'boolean') return { control: 'power', on: value };
  if (typeof value === 'number' && Number.isFinite(value))
    return { control: 'brightness', percent: Math.round(Math.min(100, Math.max(0, value))) };
  return null;
}

/**
 * How one tap goes: Home's own `control` (on `value`, the native value the row's way names when it isn't the one
 * tapped), `migration.control` with the row's key and what to set, or nowhere (`none`: shown read only, with the row's
 * reasons; none for a light Home doesn't know how to switch yet). A native value no row names is Home's own, and so is
 * anything on a row Home reaches itself. Only the owner taps through Home Assistant; for anyone else such a light is
 * read only.
 *
 * A dashboard reference of a brought-in light (`move-….on`, `.level`) is never sent itself: it goes only by its row's
 * route, to the row's key or its native value, and without a row nowhere.
 */
export type HomeMoveInTap =
  | { call: 'control'; value: string | null }
  | { call: 'migration.control'; key: MoveInKey; set: MigrationControlInput['set'] }
  | { call: 'none'; name: string; reasons: readonly MoveInReason[] };

export function homeMoveInTap(
  row: Pick<MoveInRow, 'key' | 'name' | 'state' | 'controls' | 'reasons'> | null | undefined,
  value: ControlValue,
  role: HomeRole | null | undefined,
  /** The value the tap names: a native value, or a brought-in light's dashboard reference. */
  tapped?: string,
): HomeMoveInTap {
  const reference = tapped !== undefined && isMoveDashboardValue(tapped);
  if (!row) return reference ? { call: 'none', name: '', reasons: [] } : { call: 'control', value: null };
  if (row.state === 'native' && !reference) return { call: 'control', value: null };
  const set = homeMoveInSet(value);
  const none = { call: 'none' as const, name: row.name, reasons: row.reasons };
  if (!set) return none;
  const route = moveInTapRoute(row, set.control as MoveInCapability, role ?? 'member');
  if (!route) return none;
  if (route.call === 'control') return { call: 'control', value: route.value };
  return { call: 'migration.control', key: route.key, set };
}

/**
 * Each native value and dashboard reference the rows name, to its row: how a dashboard finds the row of a value it
 * shows.
 */
export function homeMoveInRowsByValue(rows: readonly MoveInRow[]): Map<string, MoveInRow> {
  const out = new Map<string, MoveInRow>();
  for (const row of rows)
    for (const v of [...(row.native?.values ?? []), ...(row.dashboardValues ?? [])]) out.set(v, row);
  return out;
}

/** The value a native value of the same device names by its word (`bedroom-lamp.level` from `bedroom-lamp.on`). */
export function homeMoveInTarget(value: string): { device: string; control: string; value: string } {
  const device = deviceOfValue(value);
  return { device, control: value.slice(device.length + 1), value };
}

/** The reason that says best why a thing is only shown: safety first, then what it is, then what's wrong now. */
const READ_ONLY_FIRST: readonly MoveInReason[] = [
  'safety',
  'sensor_only',
  'control_unsupported',
  'compatibility_off',
  'unavailable',
  'ha_unreachable',
  'no_match',
  'differs',
  'review_open',
  'through_home_assistant',
  'cloud',
  'yaml_only',
];

export function moveInReadOnlyReason(reasons: readonly MoveInReason[]) {
  return READ_ONLY_FIRST.find((r) => reasons.includes(r)) ?? reasons[0];
}

/**
 * The note a tap that didn't simply go leaves (a toast): sent through Home Assistant without its confirmation, refused
 * and why, or only shown here and why. Null for any other press.
 */
export function homeMoveInPressNote(
  press:
    | { state: 'unconfirmed' }
    | { state: 'refused'; why: MigrationControlRefusal }
    | { state: 'read_only'; name: string; reasons: readonly MoveInReason[] }
    | { state: string },
  o: HomeViewOptions = {},
): string | null {
  const w = words(o);
  if (press.state === 'unconfirmed') return w.tap.unconfirmed;
  if (press.state === 'refused' && 'why' in press) return w.tap.refused[press.why];
  if (press.state === 'read_only' && 'reasons' in press) {
    if (press.reasons.length === 0) return w.tap.unknown;
    const reason = moveInReadOnlyReason(press.reasons);
    return fill(w.tap.readOnly, { name: press.name, why: reason ? w.status.reasons[reason] : '' }).trim();
  }
  return null;
}

/* Where each thing stands ---------------------------------------------------------------------------------------- */

/** What a person can do about a blocker or a row; the app takes each to its own screen or call. */
export type HomeMoveInAction =
  | { kind: 'bring_in' }
  /** Show the rows in this state (`migration.status` with `state`). */
  | { kind: 'filter'; state: MoveInState }
  /** Show what stops without Home Assistant (`homeMoveInStops` over the pages read). */
  | { kind: 'stops' }
  /** Bring in's guesses (`import.review`). */
  | { kind: 'review' }
  /** The move's Take over: routines and control. */
  | { kind: 'take_over' }
  /** Routines whose check isn't matched (`rules.check`). */
  | { kind: 'check' }
  /** Let Home reach it itself: the device it found (`discovery.add`); the row's key and values stay. */
  | { kind: 'replace'; discovered: string }
  | { kind: 'connector' }
  /** Switch compatibility on (the owner's). */
  | { kind: 'compatibility' };

export interface HomeMoveInActionView {
  action: HomeMoveInAction;
  label: string;
}

const BLOCKER_ACTION: Record<MoveInBlocker, HomeMoveInAction> = {
  not_brought_in: { kind: 'bring_in' },
  home_assistant_needed: { kind: 'stops' },
  attention: { kind: 'filter', state: 'attention' },
  review_open: { kind: 'review' },
  routines_in_home_assistant: { kind: 'take_over' },
  routines_to_check: { kind: 'check' },
  control_not_taken: { kind: 'take_over' },
};

function actionLabel(a: HomeMoveInAction, o: HomeViewOptions): string {
  const w = words(o).status.actions;
  switch (a.kind) {
    case 'filter':
      return w.attention;
    case 'stops':
      return w.show_stops;
    default:
      return w[a.kind];
  }
}

/** Rows that stop, or stop partly, without Home Assistant: what `home_assistant_needed` counts. */
export function homeMoveInStops<T extends Pick<MoveInRow, 'withoutHomeAssistant'>>(rows: readonly T[]): T[] {
  return rows.filter((r) => r.withoutHomeAssistant !== 'keeps_working');
}

export interface HomeMoveInControlView {
  control: MoveInCapability;
  /** `On and off` or `Brightness`. */
  label: string;
  via: 'home' | 'home_assistant';
  now: boolean;
  /** `Home switches it`, `Switches through Home Assistant`, or `Can’t be switched now`. */
  line: string;
}

export interface HomeMoveInRowView {
  key: MoveInKey;
  name: string;
  room: string;
  state: MoveInState;
  /** `Home’s own`, `Through Home Assistant`, `Shown only`, `Needs a look`. */
  stateLabel: string;
  stateLine: string;
  /** Each reason in plain words, in the row's order. */
  reasons: string[];
  without: string;
  withoutTone: 'keeps' | 'partly' | 'stops';
  /** `On`, `40 %`; with where it came from and when. */
  reading: { value: string; line: string } | null;
  controls: HomeMoveInControlView[];
  verification: string | null;
  usedBy: string;
  review: string | null;
  actions: HomeMoveInActionView[];
}

/** One thing of the house, where it stands and what can be done about it. */
export function homeMoveInRowView(
  row: MoveInRow,
  role: HomeRole | null | undefined,
  o: HomeViewOptions = {},
): HomeMoveInRowView {
  const w = words(o).status;
  const reading = row.reading
    ? {
        value: formatHomeReading(row.reading.reading, o.locale),
        line: fill(w.reading[row.reading.from], { when: homeMoveInWhen(row.reading.at, o) }),
      }
    : null;
  const v = row.verification;
  const verification =
    v.control === 'confirmed' && v.at
      ? fill(w.verification.confirmed, { when: homeMoveInWhen(v.at, o) })
      : v.control === 'unconfirmed'
        ? w.verification.unconfirmed
        : v.reading === 'matches'
          ? w.verification.matches
          : v.reading === 'differs'
            ? w.verification.differs
            : null;
  const used = [
    row.usedBy.routines > 0 ? w.usedBy.routines(row.usedBy.routines) : null,
    row.usedBy.dashboards > 0 ? w.usedBy.dashboards(row.usedBy.dashboards) : null,
  ].filter((x): x is string => x !== null);
  const actions: HomeMoveInAction[] = [];
  if (homeMoveInMayRead(role)) {
    if (row.replace) actions.push({ kind: 'replace', discovered: row.replace.discovered });
    if (row.review > 0) actions.push({ kind: 'review' });
    if (!row.replace && row.reasons.includes('connector_possible')) actions.push({ kind: 'connector' });
  }
  if (homeMoveInMayControl(role) && row.reasons.includes('compatibility_off'))
    actions.push({ kind: 'compatibility' });
  return {
    key: row.key,
    name: row.name,
    room: row.room?.name ?? w.noRoom,
    state: row.state,
    stateLabel: w.states[row.state],
    stateLine: w.stateLines[row.state],
    reasons: [...new Set(row.reasons)].map((r) => w.reasons[r]),
    without: w.without[row.withoutHomeAssistant],
    withoutTone:
      row.withoutHomeAssistant === 'keeps_working'
        ? 'keeps'
        : row.withoutHomeAssistant === 'partly'
          ? 'partly'
          : 'stops',
    reading,
    controls: row.controls.map((c) => ({
      control: c.control,
      label: w.control[c.control],
      via: c.via,
      now: c.now,
      line: c.now ? w.control[c.via] : w.control.notNow,
    })),
    verification,
    usedBy: used.length > 0 ? used.join(' ') : w.usedBy.nothing,
    review: row.review > 0 ? w.review(row.review) : null,
    actions: actions.map((action) => ({ action, label: actionLabel(action, o) })),
  };
}

export interface HomeMoveInBlockerView {
  blocker: MoveInBlocker;
  count: number;
  text: string;
  action: HomeMoveInActionView;
}

export interface HomeMoveInStatusView {
  title: string;
  lead: string;
  /** `Checked on the Home box at 09:30`: when the Home box worked this out from what it holds, not a read of Home Assistant. */
  checked: string;
  /** After Bring in nothing here is read from Home Assistant: what it says of Home Assistant is Bring in's, or a tap's. */
  evidence: string;
  /** `Brought in on Tuesday from Home Assistant and its folder.` */
  broughtIn: string;
  /** `151 things`. */
  things: string;
  /** `118 keep working without Home Assistant`, with what works partly and what stops beside it. */
  keepsWorking: string;
  partly: string | null;
  stops: string | null;
  /** The share that keeps working, 0 to 100, for a bar. */
  keepsShare: number;
  byState: { state: MoveInState; label: string; count: number; countText: string }[];
  ready: boolean;
  /** `Home keeps working with Home Assistant switched off.` or `Before you switch Home Assistant off`. */
  readiness: string;
  blockers: HomeMoveInBlockerView[];
  /** `Routines: 3 run by Home · 5 still run in Home Assistant · 34 stay in Home Assistant`. */
  routines: string;
  /** `4 guesses to check · 1 AI suggestion to decide on`, or `Nothing left to check`. */
  review: string;
  compatibility: HomeMoveInCompatibilityView;
  rows: HomeMoveInRowView[];
  /** The filters a page offers, the one read marked. */
  filters: { state: MoveInState | null; label: string; chosen: boolean }[];
  /** `Show more` while another page is left; null otherwise. */
  more: string | null;
  /** `Nothing here.` for a filter with no rows. */
  empty: string | null;
}

/**
 * Where the move stands, from the pages of `migration.status` read so far (their totals are the whole house's, the same
 * on each, so the newest page's count). `state` is the filter they were read with.
 */
export function homeMoveInStatusView(
  pages: readonly MigrationStatus[],
  role: HomeRole | null | undefined,
  o: HomeViewOptions = {},
  state: MoveInState | null = null,
): HomeMoveInStatusView | null {
  const last = pages[pages.length - 1];
  if (!last) return null;
  const w = words(o).status;
  const t = last.totals;
  const count = (n: number) => formatHomeCount(n, o.locale);
  const b = last.broughtIn;
  const broughtIn = !b
    ? w.broughtIn.none
    : fill(b.live && b.files ? w.broughtIn.both : b.files ? w.broughtIn.files : w.broughtIn.live, {
        when: homeMoveInWhen(b.at, o),
      });
  const rows = pages.flatMap((p) => p.rows);
  // A row that moved to another page between two reads is shown once.
  const unique = [...new Map(rows.map((r) => [r.key, r])).values()];
  const compatibility = homeMoveInCompatibilityView(last.compatibility, role, o);
  const toReview = [
    t.review.guesses > 0 ? w.review(t.review.guesses) : null,
    t.review.suggestions > 0 ? w.suggestions(t.review.suggestions) : null,
  ].filter((x): x is string => x !== null);
  return {
    title: w.title,
    lead: w.lead,
    checked: fill(w.checked, { when: homeMoveInWhen(last.checked, o) }),
    evidence: w.evidence,
    broughtIn,
    things: w.things(t.things),
    keepsWorking: w.keepsWorking(t.withoutHomeAssistant.keepsWorking),
    partly: t.withoutHomeAssistant.partly > 0 ? w.partly(t.withoutHomeAssistant.partly) : null,
    stops: t.withoutHomeAssistant.stops > 0 ? w.stops(t.withoutHomeAssistant.stops) : null,
    keepsShare: t.things > 0 ? Math.round((t.withoutHomeAssistant.keepsWorking / t.things) * 100) : 100,
    byState: MOVE_IN_STATES.map((s) => ({
      state: s,
      label: w.states[s],
      count: t.byState[s],
      countText: count(t.byState[s]),
    })),
    ready: last.readiness.ready,
    readiness: last.readiness.ready ? w.ready : w.notReady,
    blockers: last.readiness.blockers.map(({ blocker, count: n }) => {
      const text = w.blockers[blocker];
      const action = BLOCKER_ACTION[blocker];
      return {
        blocker,
        count: n,
        text: typeof text === 'string' ? text : text(n),
        action: { action, label: actionLabel(action, o) },
      };
    }),
    routines: fill(w.routines.list, {
      list: [
        w.routines.home(t.routines.home),
        w.routines.ha(t.routines.homeAssistant),
        w.routines.stay(t.routines.stay),
      ].join(' · '),
    }),
    review: toReview.length > 0 ? toReview.join(' · ') : w.nothingToReview,
    compatibility,
    rows: unique.map((r) => {
      const row = homeMoveInRowView(r, role, o);
      if (!compatibility.mayTurnOn)
        row.actions = row.actions.filter((a) => a.action.kind !== 'compatibility');
      return row;
    }),
    filters: [null, ...MOVE_IN_STATES].map((s) => ({
      state: s,
      label: s ? w.filters[s] : w.filters.all,
      chosen: s === state,
    })),
    more: last.next ? w.more : null,
    empty: unique.length === 0 ? w.empty : null,
  };
}

/** `Kitchen ceiling, Bedside lamp and Garden gate`: the rows' names in a sentence, for a note. */
export function homeMoveInNames(rows: readonly Pick<MoveInRow, 'name'>[], o: HomeViewOptions = {}): string {
  return homeList(
    rows.map((r) => r.name),
    o.locale,
  );
}
