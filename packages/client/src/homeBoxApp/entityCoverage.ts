/**
 * Entity coverage of the move from Home Assistant in the apps (Home API 2.27, `migration.entities`,
 * `docs/contracts/home-move-in.md`): who sees it and whether they may open entries or move the fixed list, the score of
 * the fixed list worked out from its counts with the one before beside it, the entries as they are now, the parallel
 * tracks, what Home can't support kept apart by kind, the queue of work left, one entry with each check it needs, and
 * the owner's preview of the next fixed list. Pure and shared by the web and the phone; `entityCoverageReact.ts` reads.
 *
 * Nothing claims more than the counts prove: the percentage is worked out here from the fixed list's own counts, with
 * two decimals rounded down, and only for an inventory read whole; a row's stage stands only when `entityRowHolds` says
 * so, so an entry Home Assistant still switches, a stale reading or a changed entry never shows as on Home alone.
 * Nothing here records proof, links a value or switches a device. Below 2.27 the call doesn't exist and the move's
 * pages stay as they were.
 */

import { formatLocaleOf } from '@whombat/core/i18n';
import {
  ENTITY_ACCEPT_MAX,
  ENTITY_CLASSES,
  ENTITY_FAMILIES,
  ENTITY_GAPS,
  ENTITY_STAGES,
  ENTITY_TIERS,
  ENTITY_TRACKS,
  ENTITY_UNSUPPORTED,
  type EntityBaselineAccept,
  type EntityBaselinePreview,
  type EntityBlocker,
  type EntityClass,
  type EntityEarlierScore,
  type EntityFamily,
  type EntityGap,
  type EntityQueueBucket,
  type EntityRefusal,
  type EntityRequirement,
  type EntityRow,
  type EntityScore,
  type EntityStage,
  type EntitySummary,
  type EntityTier,
  type EntityTrack,
  type EntityTrackSummary,
  type EntityUnsupported,
  type EntityUnsupportedKind,
  entityIndependentNeeded,
  entityPercentBp,
  entityRowHolds,
  HOME_ENTITY_COVERAGE_MINOR,
  type HomeApiVersion,
  type HomeRole,
  type HomeRoute,
  MIGRATION_ENTITIES_FRESH_SECONDS,
  MIGRATION_ENTITIES_LOCAL_ROUTES,
  type MigrationEntitiesInput,
  MigrationEntitiesInput as MigrationEntitiesInputSchema,
  type MigrationEntitiesOutput,
  migrationEntitiesView,
} from '@whombat/home-api/v2';
import { formatHomeCount } from '../homeBox/views';
import { type HomeViewOptions, homeClock } from '../homeBox/when';
import { clientTree } from '../i18n/catalog';
import { HOME_ENTITIES_WORDS } from '../i18n/messages/homeEntities';
import { homeMoveInWhen } from './homeMove';
import { fillWords } from './words';

// The contract's shapes the screens draw, so an app needs no dependency of its own on the contract.
export type {
  EntityBaselineAccept,
  EntityBaselinePreview,
  EntityFamily,
  EntityGap,
  EntityQueueBucket,
  EntityRefusal,
  EntityRow,
  EntityStage,
  EntitySummary,
  EntityTier,
  EntityTrack,
  EntityUnsupportedKind,
} from '@whombat/home-api/v2';
export {
  ENTITY_ACCEPT_MAX,
  ENTITY_FAMILIES,
  ENTITY_GAPS,
  ENTITY_STAGES,
  ENTITY_TIERS,
  ENTITY_TRACKS,
  ENTITY_UNSUPPORTED,
};

/** The coverage's words, in the page's language. */
export function homeEntitiesWords(locale?: string | null) {
  return clientTree(locale, HOME_ENTITIES_WORDS);
}
export type HomeEntitiesWords = ReturnType<typeof homeEntitiesWords>;

type Vars = Record<string, string | number>;
const fill = (text: string, vars: Vars) =>
  fillWords(text, Object.fromEntries(Object.entries(vars).map(([k, v]) => [k, String(v)])));
const words = (o: HomeViewOptions) => homeEntitiesWords(o.locale);
const count = (n: number, o: HomeViewOptions) => formatHomeCount(n, o.locale);
const present = <T>(x: T | null | undefined | false): x is T => x !== null && x !== undefined && x !== false;

/* Numbers -------------------------------------------------------------------------------------------------------- */

/**
 * A share in hundredths of a percent as the page writes it, exactly: `12,00 %`, and 9,499 as `94,99 %`, never rounded
 * up to the target. Built from the whole number and its remainder, so no floating point can round it.
 */
export function formatEntityPercent(bp: number, locale?: string | null): string {
  const safe = Math.max(0, Math.min(10_000, Math.trunc(bp)));
  // The decimal mark of the language, read off a number that has one (the phone's engine has no `formatToParts`).
  const mark = new Intl.NumberFormat(formatLocaleOf(locale)).format(1.5).replace(/\d/g, '') || '.';
  return `${formatHomeCount(Math.floor(safe / 100), locale)}${mark}${String(safe % 100).padStart(2, '0')} %`;
}

/* Who sees it, and who chooses ----------------------------------------------------------------------------------- */

/** Whether a Home box has entity coverage: Home API 2 from the minor that brought it. Below it the move stays as was. */
export function homeEntitiesSpoken(api: Pick<HomeApiVersion, 'major' | 'minor'> | null | undefined): boolean {
  return !!api && api.major === 2 && api.minor >= HOME_ENTITY_COVERAGE_MINOR;
}

/** Whether this role reads the summary and the queue: owners and admins. */
export function homeEntitiesMayRead(role: HomeRole | null | undefined): boolean {
  return role === 'owner' || role === 'admin';
}

/** Whether a page offers entity coverage at all: a Home box that has it, to its owner or an admin. */
export function homeEntitiesOffered(
  api: Pick<HomeApiVersion, 'major' | 'minor'> | null | undefined,
  role: HomeRole | null | undefined,
): boolean {
  return homeEntitiesSpoken(api) && homeEntitiesMayRead(role);
}

/** Whether the owner's part (entries and the fixed list) may be asked on this route: home network or own Link. */
export function homeEntitiesLocalRoute(route: HomeRoute | null | undefined): boolean {
  return !!route && (MIGRATION_ENTITIES_LOCAL_ROUTES as readonly HomeRoute[]).includes(route);
}

/** Who asks, and how: their role, the route of their session, and whether it is open now. */
export interface HomeEntitiesAsker {
  role: HomeRole | null | undefined;
  /** The route of the session open now; null while it isn't. */
  route: HomeRoute | null | undefined;
  connected: boolean;
}

/** Why coverage the person may read is only shown: offline, read too long ago, through a Whombat, or an admin. */
export type HomeEntitiesReadOnly = 'offline' | 'stale' | 'relay' | 'admin';

export type HomeEntitiesAccess =
  /** Below 2.27: nothing new; the move's pages show what they did. */
  | { view: 'older' }
  /** Nothing to show: a member, an answer that doesn't read, or one from this device's future. */
  | { view: 'unavailable'; why: 'member' | 'answer' | 'future' }
  | {
      view: 'coverage';
      summary: EntitySummary;
      /** Worked out from the fixed list's counts; null without a fixed list or for one not read whole. */
      percentBp: number | null;
      /** Connected and worked out within the last two minutes. */
      current: boolean;
      /** The owner, on the home network or the box's own Link: entries open. */
      entries: boolean;
      /** The owner may move the fixed list now: entries open, and current. */
      accept: boolean;
      readOnly: HomeEntitiesReadOnly | null;
    };

/**
 * What a page shows from the summary it holds, as the contract's `migrationEntitiesView` decides, with why it is only
 * read: a role the app doesn't know yet counts as a member, and a session that isn't open as a Whombat's route.
 */
export function homeEntitiesAccess(
  api: Pick<HomeApiVersion, 'major' | 'minor'> | null | undefined,
  data: unknown,
  now: number,
  asker: HomeEntitiesAsker,
): HomeEntitiesAccess {
  const minor = api && api.major === 2 ? api.minor : -1;
  const role: HomeRole = asker.role ?? 'member';
  const route: HomeRoute = asker.connected && asker.route ? asker.route : 'whombat';
  const seen = migrationEntitiesView(minor, data, now, { role, route, connected: asker.connected });
  if (seen.view === 'older') return { view: 'older' };
  if (seen.view === 'unavailable') {
    if (role === 'member') return { view: 'unavailable', why: 'member' };
    const summary = (data as { summary?: { checked?: unknown } } | null)?.summary;
    const checked = typeof summary?.checked === 'string' ? Date.parse(summary.checked) : Number.NaN;
    return { view: 'unavailable', why: Number.isFinite(checked) && checked > now ? 'future' : 'answer' };
  }
  const readOnly: HomeEntitiesReadOnly | null = !asker.connected
    ? 'offline'
    : !seen.current
      ? 'stale'
      : role !== 'owner'
        ? 'admin'
        : !homeEntitiesLocalRoute(route)
          ? 'relay'
          : null;
  const score = seen.summary.score;
  return {
    view: 'coverage',
    summary: seen.summary,
    // Worked out again here from the counts: the app shows a percentage, it never takes one on trust.
    percentBp: score ? entityPercentBp(score.total, score.independent, score.complete) : null,
    current: seen.current,
    entries: seen.entries,
    accept: seen.accept,
    readOnly,
  };
}

/** When a summary stops counting as current (ms), so a page stops offering choices on time. */
export function homeEntitiesFreshUntil(summary: Pick<EntitySummary, 'checked'>): number {
  return Date.parse(summary.checked) + MIGRATION_ENTITIES_FRESH_SECONDS * 1000;
}

/** The line saying why the page only shows the coverage now; null when the owner may choose. */
export function homeEntitiesReadOnlyText(
  access: Extract<HomeEntitiesAccess, { view: 'coverage' }>,
  o: HomeViewOptions = {},
): string | null {
  const w = words(o).access;
  const when = homeMoveInWhen(access.summary.checked, o);
  switch (access.readOnly) {
    case 'offline':
      return fill(w.offline, { when });
    case 'stale':
      return fill(w.stale, { when });
    case 'relay':
      return w.relay;
    case 'admin':
      return w.admin;
    default:
      return null;
  }
}

/** What a page says when there is no coverage to show (`unavailable`). */
export function homeEntitiesUnavailableText(
  why: 'member' | 'answer' | 'future',
  o: HomeViewOptions = {},
): string {
  const w = words(o).access;
  return why === 'member' ? w.member : why === 'future' ? w.future : w.unavailable;
}

/* The summary ---------------------------------------------------------------------------------------------------- */

/** A platform as aggregate reports name it: Home's name for it, or words for every other and for none. */
export function homeEntityPlatformLabel(platform: string, o: HomeViewOptions = {}): string {
  const w = words(o).unsupported;
  return platform === 'custom_other' ? w.customOther : platform === 'none' ? w.platformNone : platform;
}

export interface HomeEntitiesScoreView {
  /** `24 of 200 entries work on Home alone`. */
  headline: string;
  independent: number;
  total: number;
  /** `12,00 % on Home alone`; null for a fixed list not read whole, which has no percentage. */
  percent: string | null;
  /** The percentage, or why there is none. */
  percentLine: string;
  /** The share on Home alone and the share needed, 0 to 100, for a bar; null without a percentage. */
  share: number | null;
  neededShare: number | null;
  /** `190 needed, 95 % rounded up`. */
  needed: string;
  /** `166 more needed`; null once met. */
  remaining: string | null;
  met: boolean;
  target: string;
  targetLine: string | null;
  /** `Fixed list, version 2, since Wednesday · Fixed by the owner`. */
  baseline: string;
  /** Where those on Home alone work from, the ones that aren't 0. */
  where: string | null;
}

export interface HomeEntitiesStageCount {
  stage: EntityStage;
  label: string;
  count: number;
  countText: string;
}

export interface HomeEntitiesTrackView {
  track: EntityTrack;
  name: string;
  line: string;
  /** 0 to 100, for a bar; null for an empty track. */
  share: number | null;
  extra: string | null;
  /** The commonest gaps, most first. */
  gaps: string[];
  /** Its commonest blockers, as the Home box ranked them. */
  blockers: string[];
}

export interface HomeEntitiesUnsupportedKindView {
  kind: EntityUnsupportedKind;
  label: string;
  /** Entries with this kind, any of their kinds. */
  count: number;
  countText: string;
  /** For how many it is the first reason. */
  first: string;
  /** Hardware, accounts and services by integration; field types by kind of value and why. */
  items: { key: string; label: string; countText: string }[];
}

export interface HomeEntitiesUnsupportedView {
  /** `30 entries unsupported`, or that none is. */
  line: string;
  any: number;
  kinds: HomeEntitiesUnsupportedKindView[];
  platformsMore: string | null;
}

export interface HomeEntitiesSummaryView {
  title: string;
  lead: string;
  revision: number;
  /** `Coverage version 41 · worked out on the Home box today at 09:30`. */
  checked: string;
  /** Which inventory it was read from, when, and whether whole. */
  inventory: string;
  score: HomeEntitiesScoreView | null;
  /** Without a fixed list there is no score, and this says so. */
  none: string | null;
  /** The fixed list before, kept beside the score when it moved on. */
  earlier: { title: string; line: string } | null;
  /** The fixed list's entries by stage (every entry before there is one). */
  stages: HomeEntitiesStageCount[];
  /** The entries in Home Assistant now: how many, and what isn't in the fixed list. */
  now: string;
  /** What holds entries back, those that aren't 0. */
  quality: string[];
  /** That a compatibility control, a stale reading or an empty widget never counts. */
  compatibility: string;
  /** Without a trusted observer nothing can count, and this says so. */
  observer: string | null;
  tracks: HomeEntitiesTrackView[];
  unsupported: HomeEntitiesUnsupportedView;
  nothingChanges: string;
  /** The queue's size and the entries of the fixed list now, for the parts' counts. */
  queue: number;
  total: number;
  /** Entries changed or added since the fixed list, which the owner may accept. */
  waiting: number;
  hasBaseline: boolean;
}

function inventoryLine(summary: EntitySummary, o: HomeViewOptions): string {
  const w = words(o).inventory;
  const inv = summary.inventory;
  if (!inv) return w.none;
  const when = homeMoveInWhen(inv.read, o);
  const read = inv.release
    ? fill(w.read, { version: inv.version, release: inv.release, when })
    : fill(w.readNoRelease, { version: inv.version, when });
  return [
    read,
    inv.complete ? w.whole : w.partial,
    inv.truncated ? w.truncated : null,
    inv.includeProblems > 0
      ? w.includes(inv.includeProblems, { count: count(inv.includeProblems, o) })
      : null,
  ]
    .filter(present)
    .join(' ');
}

function scoreView(s: EntityScore, o: HomeViewOptions): HomeEntitiesScoreView {
  const w = words(o);
  // Worked out from the counts, never taken from the answer: 95 % rounded up, the share rounded down.
  const needed = entityIndependentNeeded(s.total);
  const bp = entityPercentBp(s.total, s.independent, s.complete);
  const met = s.complete && s.total > 0 && s.independent >= needed;
  const remaining = Math.max(0, needed - s.independent);
  const percent = bp === null ? null : formatEntityPercent(bp, o.locale);
  const where = (['local', 'internet', 'vendor_account', 'unknown'] as const)
    .filter((k) => s.independentBy[k] > 0)
    .map((k) => w.where[k](s.independentBy[k], { count: count(s.independentBy[k], o) }));
  return {
    headline: fill(w.score.independent, { n: count(s.independent, o), total: count(s.total, o) }),
    independent: s.independent,
    total: s.total,
    percent: percent === null ? null : fill(w.score.percent, { percent }),
    percentLine: percent === null ? w.score.noPercent : fill(w.score.percent, { percent }),
    share: bp === null ? null : Math.min(100, bp / 100),
    neededShare: bp === null || s.total === 0 ? null : Math.min(100, (needed / s.total) * 100),
    needed: fill(w.score.needed, { needed: count(needed, o) }),
    remaining: met ? null : w.score.remaining(remaining, { count: count(remaining, o) }),
    met,
    target: met ? w.score.met : w.score.notMet,
    targetLine: met ? w.score.metLine : null,
    baseline: [
      fill(w.score.baseline, { version: s.baseline.version, when: homeMoveInWhen(s.baseline.frozen, o) }),
      s.baseline.by === 'owner' ? w.score.byOwner : w.score.byImport,
    ].join(' · '),
    where: where.length > 0 ? `${w.where.label}: ${where.join(' · ')}` : null,
  };
}

function earlierView(e: EntityEarlierScore, o: HomeViewOptions): { title: string; line: string } {
  const w = words(o).score;
  const bp = entityPercentBp(e.total, e.independent, e.complete);
  const vars = { independent: count(e.independent, o), total: count(e.total, o) };
  return {
    title: fill(w.earlier, { version: e.baseline.version, when: homeMoveInWhen(e.baseline.frozen, o) }),
    line:
      bp === null
        ? fill(w.earlierNoPercent, vars)
        : fill(w.earlierLine, { ...vars, percent: formatEntityPercent(bp, o.locale) }),
  };
}

/** One parallel track: its entries on Home alone, what holds the rest back and its commonest blockers. */
export function homeEntitiesTrackView(t: EntityTrackSummary, o: HomeViewOptions = {}): HomeEntitiesTrackView {
  const w = words(o);
  const gaps = (Object.entries(t.gaps) as [EntityGap, number][])
    .filter(([, n]) => n > 0)
    .sort((a, b) => b[1] - a[1] || ENTITY_GAPS.indexOf(a[0]) - ENTITY_GAPS.indexOf(b[0]))
    .slice(0, 3)
    .map(([gap, n]) => `${w.gaps[gap]} · ${count(n, o)}`);
  const extra = [
    t.essential > 0 ? w.tracks.essential(t.essential, { count: count(t.essential, o) }) : null,
    t.routines > 0 ? w.tracks.routines(t.routines, { count: count(t.routines, o) }) : null,
    t.unsupported > 0 ? w.tracks.unsupported(t.unsupported, { count: count(t.unsupported, o) }) : null,
  ].filter(present);
  return {
    track: t.track,
    name: w.tracks.names[t.track],
    line:
      t.total === 0
        ? w.tracks.empty
        : fill(w.tracks.line, { independent: count(t.independent, o), total: count(t.total, o) }),
    share: t.total > 0 ? Math.min(100, (t.independent / t.total) * 100) : null,
    extra: extra.length > 0 ? extra.join(' · ') : null,
    gaps,
    blockers: t.blockers.slice(0, 3).map((b) => `${w.blockers[b.blocker]} (${count(b.entries, o)})`),
  };
}

/**
 * What Home can't support, each reason apart: entries with any reason, then hardware, accounts and services only Home
 * Assistant has by integration, and kinds of value by type and why. An entry with two reasons is counted under both.
 */
export function homeEntitiesUnsupportedView(
  u: EntityUnsupported,
  o: HomeViewOptions = {},
): HomeEntitiesUnsupportedView {
  const w = words(o).unsupported;
  const fw = words(o).fieldTypes;
  const kinds = ENTITY_UNSUPPORTED.filter((k) => u.overlapping[k] > 0).map(
    (kind): HomeEntitiesUnsupportedKindView => ({
      kind,
      label: w.kinds[kind],
      count: u.overlapping[kind],
      countText: w.kindCount(u.overlapping[kind], { count: count(u.overlapping[kind], o) }),
      first: w.firstOf(u.primary[kind], { count: count(u.primary[kind], o) }),
      items:
        kind === 'field_type'
          ? u.fieldTypes.map((f) => ({
              key: `${f.fieldType}:${f.why}`,
              label: fill(w.fieldLine, { fieldType: fw[f.fieldType], why: w.why[f.why] }),
              countText: count(f.entries, o),
            }))
          : u.platforms
              .filter((p) => p.kind === kind)
              .map((p) => ({
                key: `${p.kind}:${p.platform}`,
                label: homeEntityPlatformLabel(p.platform, o),
                countText: count(p.entries, o),
              })),
    }),
  );
  return {
    line: u.any > 0 ? w.any(u.any, { count: count(u.any, o) }) : w.none,
    any: u.any,
    kinds,
    platformsMore:
      u.platformsMore > 0 ? w.platformsMore(u.platformsMore, { count: count(u.platformsMore, o) }) : null,
  };
}

export function homeEntitiesSummaryView(
  summary: EntitySummary,
  o: HomeViewOptions = {},
): HomeEntitiesSummaryView {
  const w = words(o);
  const s = summary.score;
  const c = summary.current;
  const stages = s?.stages ?? c.stages;
  const q = s?.quality;
  const quality = q
    ? (
        [
          'missing',
          'conflicting',
          'invalid',
          'changed',
          'notInBaseline',
          'compatibilityOnly',
          'emptyWidget',
          'staleReading',
          'unavailableApi',
        ] as const
      )
        .filter((k) => q[k] > 0)
        .map((k) => w.quality[k](q[k], { count: count(q[k], o) }))
    : [];
  if (s && s.enabled.disabled > 0)
    quality.push(w.enabled.disabled(s.enabled.disabled, { count: count(s.enabled.disabled, o) }));
  if (s && s.enabled.unknown > 0)
    quality.push(w.enabled.unknown(s.enabled.unknown, { count: count(s.enabled.unknown, o) }));
  const now = [
    fill(w.now.line, { total: count(c.total, o) }),
    c.notInBaseline > 0 ? w.now.notInBaseline(c.notInBaseline, { count: count(c.notInBaseline, o) }) : null,
    c.changed > 0 ? w.now.changed(c.changed, { count: count(c.changed, o) }) : null,
    c.absent > 0 ? w.now.absent(c.absent, { count: count(c.absent, o) }) : null,
  ].filter(present);
  return {
    title: w.title,
    lead: w.lead,
    revision: summary.revision,
    checked: fill(w.checked, { revision: summary.revision, when: homeMoveInWhen(summary.checked, o) }),
    inventory: inventoryLine(summary, o),
    score: s ? scoreView(s, o) : null,
    none: s ? null : summary.inventory ? w.score.none : w.score.nothing,
    earlier: summary.earlier ? earlierView(summary.earlier, o) : null,
    stages: ENTITY_STAGES.map((stage) => ({
      stage,
      label: w.stages[stage],
      count: stages[stage],
      countText: count(stages[stage], o),
    })),
    now: now.join(' · '),
    quality,
    compatibility: w.score.compatibility,
    observer: summary.observer.trusted ? null : w.score.observer,
    tracks: summary.tracks.map((t) => homeEntitiesTrackView(t, o)),
    unsupported: homeEntitiesUnsupportedView(summary.unsupported, o),
    nothingChanges: w.nothingChanges,
    queue: summary.queue.entries,
    total: s?.total ?? c.total,
    waiting: s ? c.notInBaseline + c.changed : 0,
    hasBaseline: s !== null,
  };
}

/** The line on the move's own pages: `Entries: 24 of 200 on Home alone · 12,00 %`, or how many before a score. */
export function homeEntitiesEntryLine(summary: EntitySummary, o: HomeViewOptions = {}): string {
  const w = words(o).entry;
  const s = summary.score;
  if (!s) return fill(w.lineNone, { total: count(summary.current.total, o) });
  const bp = entityPercentBp(s.total, s.independent, s.complete);
  const vars = { n: count(s.independent, o), total: count(s.total, o) };
  return bp === null
    ? fill(w.lineNoPercent, vars)
    : fill(w.line, { ...vars, percent: formatEntityPercent(bp, o.locale) });
}

/* The queue ------------------------------------------------------------------------------------------------------ */

export interface HomeEntitiesBucketView {
  key: string;
  tier: EntityTier;
  tierLabel: string;
  /** `Reading · knx sensor`. */
  title: string;
  /** `6 entries`. */
  entries: string;
  gap: string;
  blocker: string;
  /** The phase and where it works from. */
  meta: string;
  /** Unsupported reasons, each named. */
  unsupported: string[];
  /** What it holds back and touches, those that aren't 0. */
  reach: string[];
  /** `Readings 6 · Freshness 6`: how many lack each kind of check. */
  missing: string | null;
  safety: boolean;
  essential: boolean;
}

export function homeEntitiesBucketView(
  b: EntityQueueBucket,
  o: HomeViewOptions = {},
): HomeEntitiesBucketView {
  const w = words(o);
  const missing = ENTITY_CLASSES.filter((k) => b.missing[k] > 0).map(
    (k) => `${w.classes[k]} ${count(b.missing[k], o)}`,
  );
  return {
    key: JSON.stringify([
      b.tier,
      b.family,
      b.track,
      b.platform,
      b.domain,
      b.gap,
      b.phase,
      b.blocker,
      b.locality,
      b.unsupported,
    ]),
    tier: b.tier,
    tierLabel: w.tiers[b.tier],
    title: `${w.families[b.family]} · ${homeEntityPlatformLabel(b.platform, o)} ${b.domain}`,
    entries: w.queue.line(b.entries, { count: count(b.entries, o) }),
    gap: w.gaps[b.gap],
    blocker: w.blockers[b.blocker],
    meta: [w.phases[b.phase], w.localities[b.locality]].join(' · '),
    unsupported: b.unsupported.map((k) => w.unsupported.kinds[k]),
    reach: [
      b.essentialTasks > 0
        ? w.queue.essential(b.essentialTasks, { count: count(b.essentialTasks, o) })
        : null,
      b.routinesUnblocked > 0
        ? w.queue.frees(b.routinesUnblocked, { count: count(b.routinesUnblocked, o) })
        : null,
      b.routinesTouched > 0
        ? w.queue.touches(b.routinesTouched, { count: count(b.routinesTouched, o) })
        : null,
      b.dashboards > 0 ? w.queue.dashboards(b.dashboards, { count: count(b.dashboards, o) }) : null,
      b.disabled > 0 ? w.queue.disabled(b.disabled, { count: count(b.disabled, o) }) : null,
    ].filter(present),
    missing: missing.length > 0 ? `${w.queue.missing}: ${missing.join(' · ')}` : null,
    safety: b.tier === 'safety_dependency',
    essential: b.tier === 'essential_dependency',
  };
}

/* One entry ------------------------------------------------------------------------------------------------------ */

/**
 * The stage a row may show: its own when the row proves it (`entityRowHolds`), else the highest one below that the row
 * does prove. The contract refuses such a row already; an app never shows more than the row says, whatever reached it.
 */
export function homeEntityStage(row: EntityRow): EntityStage {
  if (entityRowHolds(row)) return row.stage;
  const at = ENTITY_STAGES.indexOf(row.stage);
  for (let i = at - 1; i >= 0; i--) {
    const stage = ENTITY_STAGES[i] as EntityStage;
    if (entityRowHolds({ ...row, stage })) return stage;
  }
  return 'identified';
}

/** Whether a row counts toward the score as shown: on Home alone, proven by the row, nothing through Home Assistant. */
export function homeEntityCounts(row: EntityRow): boolean {
  return (
    homeEntityStage(row) === 'independent' &&
    row.locality.operating !== 'home_assistant' &&
    row.locality.operating !== 'none'
  );
}

/** Whether the owner may take a row into the next fixed list: it changed since, or is new, and there is a fixed list. */
export function homeEntityPickable(
  row: Pick<EntityRow, 'version' | 'baseline'>,
  hasBaseline: boolean,
): boolean {
  return hasBaseline && row.baseline !== row.version;
}

export interface HomeEntityRowView {
  entry: string;
  name: string;
  stage: EntityStage;
  stageLabel: string;
  stageLine: string;
  tone: 'ok' | 'warn' | 'plain';
  /** Counts toward the score as shown. */
  counts: boolean;
  /** `Reading · Number · Essential tasks need it`. */
  kind: string;
  /** Marks beside the name: safety, changed, new, gone. */
  marks: string[];
  changedSince: boolean;
  isNew: boolean;
  version: number;
  /** Completeness, origin and version. */
  source: string;
  enabled: string;
  gap: string;
  blockers: string[];
  blockersMore: string | null;
  unsupported: string[];
  /** Where it works from, and where it runs now. */
  works: string;
  runs: string;
  /** Each kind of check it needs: proven and ready of required. */
  needs: { cls: EntityClass; line: string; done: boolean }[];
  reach: string | null;
  values: string[];
  valuesMore: string | null;
  noValues: string | null;
  proof: string;
}

function enabledLine(row: EntityRow, o: HomeViewOptions): string {
  const w = words(o).row.enabled;
  const e = row.enabled;
  const frozen = row.baseline === null ? w.notFixed : e.frozen === null ? w.unknown : e.frozen ? w.on : w.off;
  return [
    frozen,
    e.live === 'on'
      ? w.liveOn
      : e.live === 'off'
        ? w.liveOff
        : e.live === 'unavailable'
          ? w.liveUnavailable
          : null,
    e.registryDisabled ? w.registryOff : null,
    e.hidden ? w.hidden : null,
  ]
    .filter(present)
    .join(' · ');
}

/**
 * One entry: how far it got and whether that counts, its kind and source, whether it was on, what holds it back, what
 * it can't be supported for, where it works from and runs now, how many of each check it needs passed and were proven,
 * what it reaches, the values on Home that stand for it, and when it was last proven.
 */
export function homeEntityRowView(row: EntityRow, o: HomeViewOptions = {}): HomeEntityRowView {
  const w = words(o);
  const stage = homeEntityStage(row);
  const counted = homeEntityCounts(row);
  const changedSince = row.baseline !== null && row.baseline !== row.version;
  const isNew = row.baseline === null;
  const blocked =
    row.completeness !== 'complete' ||
    row.unsupported.length > 0 ||
    row.locality.operating === 'home_assistant' ||
    row.gap === 'unhealthy_or_unavailable' ||
    row.gap === 'source_issue';
  const r = w.row;
  return {
    entry: row.entry,
    name: row.name ?? r.unnamed,
    stage,
    stageLabel: w.stages[stage],
    stageLine: w.stageLines[stage],
    tone: counted ? 'ok' : blocked ? 'warn' : 'plain',
    counts: counted,
    kind: [w.families[row.family], w.fieldTypes[row.fieldType], w.tiers[row.tier]].join(' · '),
    marks: [
      row.safety ? r.safety : null,
      changedSince ? r.changed : null,
      isNew ? r.new : null,
      row.present ? null : r.absent,
    ].filter(present),
    changedSince,
    isNew,
    version: row.version,
    source: [
      w.completeness[row.completeness],
      w.origins[row.origin],
      changedSince && row.baseline !== null
        ? fill(r.versionChanged, { version: row.version, baseline: row.baseline })
        : isNew
          ? fill(r.versionNew, { version: row.version })
          : fill(r.version, { version: row.version }),
    ].join(' · '),
    enabled: enabledLine(row, o),
    gap: w.gaps[row.gap],
    blockers: row.blockers.map((b) => w.blockers[b]),
    blockersMore:
      row.blockersMore > 0 ? r.blockersMore(row.blockersMore, { count: count(row.blockersMore, o) }) : null,
    unsupported: row.unsupported.map((k) => w.unsupported.kinds[k]),
    works: `${r.works}: ${w.localities[row.locality.inherent]}`,
    runs: `${r.runs}: ${w.localities[row.locality.operating]}`,
    needs: ENTITY_CLASSES.filter((cls) => row.requirements[cls].required > 0).map((cls) => {
      const q = row.requirements[cls];
      return {
        cls,
        line: fill(w.classLine, {
          label: w.classes[cls],
          proven: count(q.proven, o),
          required: count(q.required, o),
          ready: count(q.ready, o),
        }),
        done: q.proven === q.required && q.ready === q.required,
      };
    }),
    reach:
      [
        row.essentialTasks > 0
          ? r.essential(row.essentialTasks, { count: count(row.essentialTasks, o) })
          : null,
        row.routines > 0 ? r.routines(row.routines, { count: count(row.routines, o) }) : null,
        row.dashboards > 0 ? r.dashboards(row.dashboards, { count: count(row.dashboards, o) }) : null,
      ]
        .filter(present)
        .join(' · ') || null,
    values: [...row.values],
    valuesMore: row.valuesMore > 0 ? r.valuesMore(row.valuesMore, { count: count(row.valuesMore, o) }) : null,
    noValues: row.values.length === 0 && row.valuesMore === 0 ? r.noValues : null,
    proof:
      row.proof.at === null
        ? r.proofNone
        : fill(row.proof.fresh ? r.proof : r.proofOld, { when: homeMoveInWhen(row.proof.at, o) }),
  };
}

/* One entry's checks --------------------------------------------------------------------------------------------- */

function duration(seconds: number, o: HomeViewOptions): string {
  const d = words(o).detail;
  if (seconds % 86_400 === 0) return d.days(seconds / 86_400, { count: count(seconds / 86_400, o) });
  if (seconds % 3_600 === 0) return d.hours(seconds / 3_600, { count: count(seconds / 3_600, o) });
  if (seconds % 60 === 0) return d.minutes(seconds / 60, { count: count(seconds / 60, o) });
  return d.seconds(seconds, { count: count(seconds, o) });
}

function latency(ms: number, o: HomeViewOptions): string {
  return ms % 1000 === 0 ? duration(ms / 1000, o) : fill(words(o).detail.ms, { count: count(ms, o) });
}

export interface HomeEntityRequirementView {
  key: string;
  cls: EntityClass;
  classLabel: string;
  /** `state change · On or off`. */
  what: string;
  /** Its unit and limits, the ones it has. */
  limits: string | null;
  local: string;
  localOk: boolean;
  proof: string;
  proven: boolean;
}

export interface HomeEntityDetailView {
  blockers: string[];
  requirements: HomeEntityRequirementView[];
  requirementsMore: string | null;
}

function requirementView(r: EntityRequirement, i: number, o: HomeViewOptions): HomeEntityRequirementView {
  const w = words(o);
  const d = w.detail;
  const limits = [
    r.unit ? fill(d.unit, { unit: r.unit }) : null,
    r.maxAgeSeconds !== null ? fill(d.maxAge, { age: duration(r.maxAgeSeconds, o) }) : null,
    r.maxLatencyMs !== null ? fill(d.maxLatency, { latency: latency(r.maxLatencyMs, o) }) : null,
  ].filter(present);
  return {
    key: `${r.class}:${r.capability}:${i}`,
    cls: r.class,
    classLabel: w.classes[r.class],
    what: fill(d.requirementLine, {
      capability: r.capability.replace(/_/g, ' '),
      valueType: w.fieldTypes[r.valueType],
    }),
    limits: limits.length > 0 ? limits.join(' · ') : null,
    local: w.localStatus[r.local],
    localOk: r.local === 'ok',
    proof: w.proofStatus[r.proof],
    proven: r.proof === 'passed',
  };
}

export function homeEntityDetailView(
  detail: Extract<MigrationEntitiesOutput, { status: 'entry' }>,
  o: HomeViewOptions = {},
): HomeEntityDetailView {
  const w = words(o);
  return {
    blockers: detail.blockers.map((b: EntityBlocker) => w.blockers[b]),
    requirements: detail.requirements.map((r, i) => requirementView(r, i, o)),
    requirementsMore:
      detail.requirementsMore > 0
        ? w.detail.requirementsMore(detail.requirementsMore, { count: count(detail.requirementsMore, o) })
        : null,
  };
}

/* Filters -------------------------------------------------------------------------------------------------------- */

/** What the entries are narrowed to; each filter only narrows. */
export interface HomeEntityFilter {
  stage?: EntityStage;
  tier?: EntityTier;
  track?: EntityTrack;
  family?: EntityFamily;
  gap?: EntityGap;
  unsupported?: EntityUnsupportedKind;
  changed?: true;
  essential?: true;
}

/** The read of one page of entries with these filters, after a page's cursor. */
export function homeEntitiesEntriesInput(
  filter: HomeEntityFilter,
  after?: string | null,
): Extract<MigrationEntitiesInput, { action: 'entries' }> {
  return MigrationEntitiesInputSchema.parse({
    action: 'entries',
    ...(filter.stage && { stage: filter.stage }),
    ...(filter.tier && { tier: filter.tier }),
    ...(filter.track && { track: filter.track }),
    ...(filter.family && { family: filter.family }),
    ...(filter.gap && { gap: filter.gap }),
    ...(filter.unsupported && { unsupported: filter.unsupported }),
    ...(filter.changed && { changed: true }),
    ...(filter.essential && { essential: true }),
    ...(after && { after }),
  }) as Extract<MigrationEntitiesInput, { action: 'entries' }>;
}

/** What the queue is narrowed to. */
export interface HomeEntityQueueFilter {
  tier?: EntityTier;
  track?: EntityTrack;
}

/** The read of one page of the queue, after a page's cursor. */
export function homeEntitiesQueueInput(
  filter: HomeEntityQueueFilter,
  after?: string | null,
): Extract<MigrationEntitiesInput, { action: 'queue' }> {
  return MigrationEntitiesInputSchema.parse({
    action: 'queue',
    ...(filter.tier && { tier: filter.tier }),
    ...(filter.track && { track: filter.track }),
    ...(after && { after }),
  }) as Extract<MigrationEntitiesInput, { action: 'queue' }>;
}

export function homeEntitiesFiltered(filter: HomeEntityFilter): boolean {
  return Object.values(filter).some((v) => v !== undefined);
}

/** Every choice of each filter, by its name, for the filters' lists. */
export function homeEntityFilterOptions(o: HomeViewOptions = {}) {
  const w = words(o);
  return {
    stages: ENTITY_STAGES.map((value) => ({ value, label: w.stages[value] })),
    tiers: ENTITY_TIERS.map((value) => ({ value, label: w.tiers[value] })),
    tracks: ENTITY_TRACKS.map((value) => ({ value, label: w.tracks.names[value] })),
    families: ENTITY_FAMILIES.map((value) => ({ value, label: w.families[value] })),
    gaps: ENTITY_GAPS.filter((g) => g !== 'none').map((value) => ({ value, label: w.gaps[value] })),
    unsupported: ENTITY_UNSUPPORTED.map((value) => ({ value, label: w.unsupported.kinds[value] })),
  };
}

/* The owner's fixed list ------------------------------------------------------------------------------------------ */

/**
 * The owner's picked entries as an acceptance: each changed or new entry at the version they saw, at most 32. Rows that
 * aren't pickable any more (accepted meanwhile) drop out; too many picked takes none, so nothing is cut off unseen.
 */
export function homeEntityAcceptChoice(
  rows: readonly Pick<EntityRow, 'entry' | 'version' | 'baseline'>[],
  picked: ReadonlySet<string>,
  hasBaseline: boolean,
): { accept: EntityBaselineAccept | null; picked: number; tooMany: boolean } {
  const entries = rows
    .filter((r) => picked.has(r.entry) && homeEntityPickable(r, hasBaseline))
    .map((r) => ({ entry: r.entry, version: r.version }));
  const tooMany = entries.length > ENTITY_ACCEPT_MAX;
  return {
    accept: entries.length > 0 && !tooMany ? { kind: 'changes', entries } : null,
    picked: entries.length,
    tooMany,
  };
}

/** The preview read for the next fixed list, checked against the contract so nothing else rides along. */
export function homeEntityPreviewInput(
  revision: number,
  accept: EntityBaselineAccept,
): Extract<MigrationEntitiesInput, { action: 'baseline.preview' }> {
  return MigrationEntitiesInputSchema.parse({ action: 'baseline.preview', revision, accept }) as Extract<
    MigrationEntitiesInput,
    { action: 'baseline.preview' }
  >;
}

/** The same choice whatever order it was picked in, at the same revision. */
export function homeEntityChoiceKey(revision: number, accept: EntityBaselineAccept): string {
  return JSON.stringify([
    revision,
    accept.kind,
    accept.kind === 'changes'
      ? [...accept.entries].sort((a, b) => a.entry.localeCompare(b.entry)).map((e) => [e.entry, e.version])
      : [],
  ]);
}

export interface HomeEntityPreviewView {
  /** `Fixed list 2 becomes 3`, or that this becomes the first. */
  title: string;
  lines: string[];
  /** Whether the inventory it fixes was read whole; one that wasn't gets no percentage. */
  whole: boolean;
  wholeLine: string;
  /** The score kept beside it; null for the first. */
  keeps: string | null;
  holds: string;
}

export function homeEntityPreviewView(
  p: EntityBaselinePreview,
  o: HomeViewOptions = {},
): HomeEntityPreviewView {
  const w = words(o).baseline;
  const d = p.differences;
  const k = p.keeps;
  const kept = k ? entityPercentBp(k.total, k.independent, k.complete) : null;
  return {
    title:
      p.baseline.from === null
        ? fill(w.firstTo, { to: p.baseline.to })
        : fill(w.from, { from: p.baseline.from, to: p.baseline.to }),
    lines: [
      w.entries(p.entries, { count: count(p.entries, o) }),
      // restart counts changed records. Every observation is tied to the previous list version.
      p.baseline.from !== null && p.entries > 0 ? w.restart(p.entries, { count: count(p.entries, o) }) : null,
      d.added > 0 ? w.added(d.added, { count: count(d.added, o) }) : null,
      d.removed > 0 ? w.removed(d.removed, { count: count(d.removed, o) }) : null,
      d.changed > 0 ? w.changed(d.changed, { count: count(d.changed, o) }) : null,
      d.enabledChanged > 0 ? w.enabledChanged(d.enabledChanged, { count: count(d.enabledChanged, o) }) : null,
    ].filter(present),
    whole: p.complete,
    wholeLine: p.complete ? w.whole : w.partial,
    keeps: k
      ? kept === null
        ? fill(w.keepsNoPercent, {
            version: k.baseline.version,
            independent: count(k.independent, o),
            total: count(k.total, o),
          })
        : fill(w.keeps, {
            version: k.baseline.version,
            independent: count(k.independent, o),
            total: count(k.total, o),
            percent: formatEntityPercent(kept, o.locale),
          })
      : null,
    holds: fill(w.holds, { time: homeClock(p.expires, o) }),
  };
}

/** A refusal of a read or a change, in words. */
export function homeEntityRefusalText(why: EntityRefusal, o: HomeViewOptions = {}): string {
  return words(o).refused[why];
}
