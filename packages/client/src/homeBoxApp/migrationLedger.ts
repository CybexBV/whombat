/**
 * The move from Home Assistant as a ledger in the apps (Home API 2.24, `migration.ledger`,
 * `docs/contracts/home-move-in.md`): who sees it and whether they may choose, the versioned summary with the score of the
 * fixed list and the one before it, one row per Home Assistant automation with its reasons, what it does grouped by
 * kind, its proposed Home values and the safe next steps, the household's essential tasks, the groups that move
 * together, and the owner's three changes. Pure and shared by the web and the phone; `migrationLedgerReact.ts` reads.
 *
 * What a row shows never goes further than the row itself proves: a stage stands only when `ledgerStageHolds` says so,
 * so something done through Home Assistant on Home's behalf never shows as on Home alone. Nothing here switches a rule,
 * a device or who runs the home, and no next step does: each opens a page that already exists, with its own checks.
 * Below 2.24 the call doesn't exist and an app keeps showing `migration.status` as before.
 */
import {
  HOME_MIGRATION_LEDGER_MINOR,
  type HomeApiVersion,
  type HomeRole,
  type HomeRoute,
  LEDGER_NEXT,
  LEDGER_REASONS,
  LEDGER_STAGES,
  LEDGER_TASK_KINDS,
  LEDGER_TASK_ORIGINALS_MAX,
  type LedgerBinding,
  type LedgerEffectGroup,
  type LedgerGroup,
  type LedgerGroupRef,
  type LedgerNextAction,
  type LedgerOriginal,
  type LedgerOriginalRef,
  type LedgerPart,
  type LedgerReasonCode,
  type LedgerRefusal,
  type LedgerScore,
  type LedgerStage,
  type LedgerSummary,
  type LedgerTask,
  type LedgerTaskRef,
  ledgerNextFor,
  ledgerStageHolds,
  MIGRATION_LEDGER_CHANGE_ROUTES,
  MIGRATION_LEDGER_CHOICES_MAX,
  MIGRATION_LEDGER_FRESH_SECONDS,
  type MigrationLedgerInput,
  MigrationLedgerInput as MigrationLedgerInputSchema,
  type MigrationLedgerOutput,
  migrationLedgerView,
  type RequestId,
} from '@whombat/home-api/v2';
import { formatHomeCount, homeList } from '../homeBox/views';
import type { HomeViewOptions } from '../homeBox/when';
import { clientTree } from '../i18n/catalog';
import { HOME_LEDGER_WORDS } from '../i18n/messages/homeLedger';
import { homeMoveInWhen } from './homeMove';
import { fillWords } from './words';

// The contract's shapes the screens draw, so an app needs no dependency of its own on the contract.
export type {
  LedgerGroup,
  LedgerGroupRef,
  LedgerNextAction,
  LedgerOriginal,
  LedgerOriginalRef,
  LedgerReasonCode,
  LedgerRefusal,
  LedgerStage,
  LedgerSummary,
  LedgerTask,
  LedgerTaskRef,
} from '@whombat/home-api/v2';
export { LEDGER_STAGES, LEDGER_TASK_KINDS, LEDGER_TASK_ORIGINALS_MAX, MIGRATION_LEDGER_CHOICES_MAX };

/** The ledger's words, in the page's language. */
export function homeLedgerWords(locale?: string | null) {
  return clientTree(locale, HOME_LEDGER_WORDS);
}
export type HomeLedgerWords = ReturnType<typeof homeLedgerWords>;

type Vars = Record<string, string | number>;
const fill = (text: string, vars: Vars) =>
  fillWords(text, Object.fromEntries(Object.entries(vars).map(([k, v]) => [k, String(v)])));
const words = (o: HomeViewOptions) => homeLedgerWords(o.locale);
const count = (n: number, o: HomeViewOptions) => formatHomeCount(n, o.locale);

/* Who sees it, and who chooses ----------------------------------------------------------------------------------- */

/** Whether a Home box has the ledger: Home API 2 from the minor that brought it. Below it, `migration.status` stays. */
export function homeLedgerSpoken(api: Pick<HomeApiVersion, 'major' | 'minor'> | null | undefined): boolean {
  return !!api && api.major === 2 && api.minor >= HOME_MIGRATION_LEDGER_MINOR;
}

/** Whether this role reads the ledger: owners and admins. */
export function homeLedgerMayRead(role: HomeRole | null | undefined): boolean {
  return role === 'owner' || role === 'admin';
}

/** Who asks, and how: their role, the route of their session, and whether it is open now. */
export interface HomeLedgerAsker {
  role: HomeRole | null | undefined;
  /** The route of the session open now; null while it isn't. */
  route: HomeRoute | null | undefined;
  connected: boolean;
}

/** Why a ledger the person may read is only shown: offline, read too long ago, through a Whombat, or an admin. */
export type HomeLedgerReadOnly = 'offline' | 'stale' | 'relay' | 'admin';

export type HomeLedgerAccess =
  /** Below 2.24: no ledger; the page shows `migration.status` as before. */
  | { view: 'older' }
  /** Nothing to show: a member, an answer that doesn't read, or one from this device's future. */
  | { view: 'unavailable'; why: 'member' | 'answer' | 'future' }
  | {
      view: 'ledger';
      summary: LedgerSummary;
      /** Connected and read within the last two minutes. */
      current: boolean;
      /** The owner may choose now: current, and on the home network or the box's own Link. */
      choose: boolean;
      readOnly: HomeLedgerReadOnly | null;
    };

/**
 * What a page shows from the summary it holds, as the contract's `migrationLedgerView` decides, with why a ledger is only
 * read: a role the app doesn't know yet counts as a member, and a session that isn't open as a Whombat's route.
 */
export function homeLedgerAccess(
  api: Pick<HomeApiVersion, 'major' | 'minor'> | null | undefined,
  data: unknown,
  now: number,
  asker: HomeLedgerAsker,
): HomeLedgerAccess {
  const minor = api && api.major === 2 ? api.minor : -1;
  const role: HomeRole = asker.role ?? 'member';
  const route: HomeRoute = asker.connected && asker.route ? asker.route : 'whombat';
  const seen = migrationLedgerView(minor, data, now, { role, route, connected: asker.connected });
  if (seen.view === 'older') return { view: 'older' };
  if (seen.view === 'unavailable') {
    if (role === 'member') return { view: 'unavailable', why: 'member' };
    const summary = (data as { summary?: { checked?: unknown } } | null)?.summary;
    const checked = typeof summary?.checked === 'string' ? Date.parse(summary.checked) : Number.NaN;
    return { view: 'unavailable', why: Number.isFinite(checked) && checked > now ? 'future' : 'answer' };
  }
  const readOnly: HomeLedgerReadOnly | null = !asker.connected
    ? 'offline'
    : !seen.current
      ? 'stale'
      : role !== 'owner'
        ? 'admin'
        : !(MIGRATION_LEDGER_CHANGE_ROUTES as readonly HomeRoute[]).includes(route)
          ? 'relay'
          : null;
  return { view: 'ledger', summary: seen.summary, current: seen.current, choose: seen.choose, readOnly };
}

/** When a summary stops counting as current (ms), so a page can read again or stop offering choices on time. */
export function homeLedgerFreshUntil(summary: Pick<LedgerSummary, 'checked'>): number {
  return Date.parse(summary.checked) + MIGRATION_LEDGER_FRESH_SECONDS * 1000;
}

/** The line under the summary saying why the page only shows the ledger now; null when the owner may choose. */
export function homeLedgerReadOnlyText(
  access: Extract<HomeLedgerAccess, { view: 'ledger' }>,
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

/** What a page says when there is no ledger to show (`unavailable`). */
export function homeLedgerUnavailableText(
  why: 'member' | 'answer' | 'future',
  o: HomeViewOptions = {},
): string {
  const w = words(o).access;
  return why === 'member' ? w.member : why === 'future' ? w.future : w.unavailable;
}

/* The summary ---------------------------------------------------------------------------------------------------- */

export interface HomeLedgerStageCount {
  stage: LedgerStage;
  label: string;
  count: number;
  countText: string;
}

export interface HomeLedgerScoreView {
  /** `4 of 42 run on Home alone`. */
  headline: string;
  independent: number;
  total: number;
  /** The share on Home alone and the share needed, 0 to 100, for a bar. */
  share: number;
  neededShare: number;
  /** `40 needed, 95 % rounded up`. */
  needed: string;
  /** `2 of 5 essential tasks passed`, or that none is chosen. */
  essentials: string;
  met: boolean;
  target: string;
  targetLine: string | null;
  /** `Fixed list, version 2, since Wednesday`. */
  baseline: string;
}

export interface HomeLedgerSummaryView {
  title: string;
  lead: string;
  revision: number;
  /** `List version 7 · checked on the Home box at 09:30`. */
  checked: string;
  /** Which Home Assistant release it was read from, and when. */
  homeAssistant: string;
  score: HomeLedgerScoreView | null;
  /** Without a fixed list there is no score, and this says so. */
  none: string | null;
  /** The list before, kept beside the score when it changed: so a change can't hide an earlier failure. */
  earlier: { title: string; line: string; failed: boolean; met: boolean } | null;
  /** Every automation the ledger holds now, by stage. */
  stages: HomeLedgerStageCount[];
  /** Off, changed, not whole, through Home Assistant and needed by essential tasks, those that aren't 0. */
  counts: string[];
  /** That something done through Home Assistant never counts; shown while any automation does. */
  compatibility: string | null;
  nothingSwitches: string;
  total: number;
  changes: number;
  groups: number;
  tasks: number;
}

function scoreView(s: LedgerScore, o: HomeViewOptions): HomeLedgerScoreView {
  const w = words(o).score;
  const total = s.originals.total;
  const independent = s.originals.stages.independent;
  const e = s.essentials;
  return {
    headline: fill(w.independent, { n: count(independent, o), total: count(total, o) }),
    independent,
    total,
    share: total > 0 ? Math.min(100, (independent / total) * 100) : 0,
    neededShare: total > 0 ? Math.min(100, (s.needed / total) * 100) : 100,
    needed: fill(w.needed, { needed: count(s.needed, o) }),
    essentials:
      e.total > 0
        ? fill(w.essentials, { passed: count(e.passed, o), total: count(e.total, o) })
        : w.essentialsNone,
    // The contract worked it out from the counts; the app shows it, never decides it.
    met: s.met,
    target: s.met ? w.met : w.notMet,
    targetLine: s.met ? w.metLine : null,
    baseline: fill(w.baseline, { version: s.baseline.version, when: homeMoveInWhen(s.baseline.frozen, o) }),
  };
}

export function homeLedgerSummaryView(
  summary: LedgerSummary,
  o: HomeViewOptions = {},
): HomeLedgerSummaryView {
  const w = words(o);
  const ha = summary.homeAssistant;
  const c = summary.originals;
  const counts = [
    c.disabled > 0 ? w.counts.disabled(c.disabled, { count: count(c.disabled, o) }) : null,
    c.changed > 0 ? w.counts.changed(c.changed, { count: count(c.changed, o) }) : null,
    c.incomplete > 0 ? w.counts.incomplete(c.incomplete, { count: count(c.incomplete, o) }) : null,
    c.compatibility > 0
      ? w.counts.compatibility(c.compatibility, { count: count(c.compatibility, o) })
      : null,
    c.essential > 0 ? w.counts.essential(c.essential, { count: count(c.essential, o) }) : null,
  ].filter((x): x is string => x !== null);
  const earlier = summary.earlier;
  const failed = earlier ? earlier.essentials.failed : 0;
  return {
    title: w.title,
    lead: w.lead,
    revision: summary.revision,
    checked: fill(w.checked, { revision: summary.revision, when: homeMoveInWhen(summary.checked, o) }),
    homeAssistant: !ha
      ? w.haNone
      : ha.release
        ? fill(w.haRead, { release: ha.release, when: homeMoveInWhen(ha.read, o) })
        : fill(w.haReadNoRelease, { when: homeMoveInWhen(ha.read, o) }),
    score: summary.score ? scoreView(summary.score, o) : null,
    none: summary.score ? null : w.score.none,
    earlier: earlier
      ? {
          title: fill(w.score.earlier, {
            version: earlier.baseline.version,
            when: homeMoveInWhen(earlier.baseline.frozen, o),
          }),
          line: fill(w.score.earlierLine, {
            independent: count(earlier.originals.stages.independent, o),
            total: count(earlier.originals.total, o),
            essentials:
              failed > 0
                ? w.score.earlierFailed(failed, { count: count(failed, o) })
                : earlier.essentials.total > 0
                  ? fill(w.score.essentials, {
                      passed: count(earlier.essentials.passed, o),
                      total: count(earlier.essentials.total, o),
                    })
                  : w.score.essentialsNone,
          }),
          failed: failed > 0,
          met: earlier.met,
        }
      : null,
    stages: LEDGER_STAGES.map((stage) => ({
      stage,
      label: w.stages[stage],
      count: c.stages[stage],
      countText: count(c.stages[stage], o),
    })),
    counts,
    compatibility: c.compatibility > 0 ? w.score.compatibility : null,
    nothingSwitches: w.nothingSwitches,
    total: c.total,
    changes: summary.changes,
    groups: summary.groups,
    tasks: summary.essentials.total,
  };
}

/** The line on the move's own pages: `Automations: 4 of 42 on Home alone`, or how many there are before a score. */
export function homeLedgerEntryLine(summary: LedgerSummary, o: HomeViewOptions = {}): string {
  const w = words(o).entry;
  const s = summary.score;
  return s
    ? fill(w.line, { n: count(s.originals.stages.independent, o), total: count(s.originals.total, o) })
    : fill(w.lineNone, { total: count(summary.originals.total, o) });
}

/* One automation ------------------------------------------------------------------------------------------------- */

/**
 * The stage a row may show: its own when the row proves it (`ledgerStageHolds`), else the highest one below that the
 * row does prove. The contract refuses such a row already; an app never shows more than the row says, whatever reached it.
 */
export function homeLedgerStage(row: LedgerOriginal): LedgerStage {
  if (ledgerStageHolds(row)) return row.stage;
  const at = LEDGER_STAGES.indexOf(row.stage);
  for (let i = at - 1; i >= 0; i--) {
    const stage = LEDGER_STAGES[i] as LedgerStage;
    if (ledgerStageHolds({ ...row, stage })) return stage;
  }
  return 'identified';
}

/** Whether a row counts toward the score as shown: on Home alone, proven by the row, nothing through Home Assistant. */
export function homeLedgerCounts(row: LedgerOriginal): boolean {
  return homeLedgerStage(row) === 'independent' && row.effects.every((e) => e.via === 'home');
}

/** A next step as an app offers it: open a page that already exists, the owner's, or only words. */
export type HomeLedgerNextView =
  | { action: LedgerNextAction; kind: 'open'; label: string; call: string }
  | { action: LedgerNextAction; kind: 'owner'; label: string }
  | { action: LedgerNextAction; kind: 'text'; label: string };

/** The next steps of a row for this person: what their role may open, what waits for the owner, and what's done elsewhere. */
export function homeLedgerNextView(
  next: readonly LedgerNextAction[],
  role: HomeRole | null | undefined,
  o: HomeViewOptions = {},
): HomeLedgerNextView[] {
  const w = words(o).next;
  if (!homeLedgerMayRead(role)) return [];
  const allowed = new Map(ledgerNextFor(next, role ?? 'member').map((n) => [n.action, n.call]));
  return next.flatMap((action): HomeLedgerNextView[] => {
    const spec = LEDGER_NEXT[action];
    if (spec.call === null) return [{ action, kind: 'text', label: w[action as 'record_trial'] }];
    const call = allowed.get(action);
    if (call) return [{ action, kind: 'open', label: w[action], call }];
    if (spec.need === 'owner')
      return [{ action, kind: 'owner', label: w.owner[action as 'review_change' | 'choose_essential'] }];
    return [];
  });
}

export interface HomeLedgerReasonView {
  reason: LedgerReasonCode;
  text: string;
  /** Where it sits: a part of the source the row reaches, by its name and kind; null for the automation itself. */
  at: string | null;
  /** How many references there it covers, when more than one. */
  places: string | null;
}

export interface HomeLedgerEffectView {
  key: string;
  effect: LedgerEffectGroup['effect'];
  via: LedgerEffectGroup['via'];
  label: string;
  viaText: string;
  /** Through Home Assistant on Home's behalf: shown as not counting. */
  compatibility: boolean;
  /** `3 matched · 1 only guessed`, and for messages how many people on Home and others. */
  counts: string;
  writers: string | null;
}

export interface HomeLedgerRowView {
  ref: LedgerOriginalRef;
  name: string;
  group: LedgerGroupRef | null;
  stage: LedgerStage;
  stageLabel: string;
  stageLine: string;
  tone: 'ok' | 'warn' | 'plain';
  /** Counts toward the score as shown. */
  counts: boolean;
  controller: string;
  essential: string | null;
  changed: string | null;
  /** The source's version now, which the owner names to accept a change. */
  version: number;
  changedSince: boolean;
  source: string;
  enabled: string;
  reasons: HomeLedgerReasonView[];
  reasonsMore: string | null;
  effects: HomeLedgerEffectView[];
  trials: string;
  rules: string;
  next: HomeLedgerNextView[];
}

function partLabel(part: LedgerPart | undefined, o: HomeViewOptions): string | null {
  if (!part) return null;
  const w = words(o);
  const kind = w.detail.partKinds[part.kind];
  return part.name ? fill(w.row.at, { part: part.name, kind }) : fill(w.row.atUnnamed, { kind });
}

function effectView(e: LedgerEffectGroup, o: HomeViewOptions): HomeLedgerEffectView {
  const w = words(o);
  const t = e.targets;
  const counts = [
    t.exact > 0 ? w.targets.exact(t.exact, { count: count(t.exact, o) }) : null,
    t.inferred > 0 ? w.targets.inferred(t.inferred, { count: count(t.inferred, o) }) : null,
    t.unresolved > 0 ? w.targets.unresolved(t.unresolved, { count: count(t.unresolved, o) }) : null,
    e.recipients && e.recipients.people > 0
      ? w.recipients.people(e.recipients.people, { count: count(e.recipients.people, o) })
      : null,
    e.recipients && e.recipients.others > 0
      ? w.recipients.others(e.recipients.others, { count: count(e.recipients.others, o) })
      : null,
  ].filter((x): x is string => x !== null);
  return {
    key: `${e.effect}:${e.via}`,
    effect: e.effect,
    via: e.via,
    label: w.effects[e.effect],
    viaText: w.via[e.via],
    compatibility: e.via === 'compatibility',
    counts: counts.join(' · '),
    writers: e.writers === 'alone' ? null : w.writers[e.writers],
  };
}

function enabledLine(row: LedgerOriginal, o: HomeViewOptions): string {
  const w = words(o).enabled;
  const e = row.enabled;
  const frozen = e.frozen === null ? w.notFrozen : e.frozen ? w.frozenOn : w.frozenOff;
  const more = [
    e.live === 'on'
      ? w.liveOn
      : e.live === 'off'
        ? w.liveOff
        : e.live === 'unavailable'
          ? w.liveUnavailable
          : null,
    e.registryDisabled ? w.registryOff : null,
  ].filter((x): x is string => x !== null);
  return [frozen, ...more].join(' · ');
}

/**
 * One automation: how far it got and whether that counts, who runs it, its source and on-or-off state, why it isn't
 * further (with where, once its parts are read), what it does grouped by kind and how Home would do it, its trials and
 * routines, and the next steps this person may take.
 */
export function homeLedgerRowView(
  row: LedgerOriginal,
  role: HomeRole | null | undefined,
  o: HomeViewOptions & { parts?: readonly LedgerPart[] | null } = {},
): HomeLedgerRowView {
  const w = words(o);
  const stage = homeLedgerStage(row);
  const counted = homeLedgerCounts(row);
  const s = row.source;
  const changedSince = s.baseline !== null && s.version !== s.baseline;
  const parts = new Map((o.parts ?? []).map((p) => [p.ref, p]));
  const blocked =
    s.completeness !== 'complete' ||
    row.controller === 'neither' ||
    row.reasons.some((r) => r.reason === 'trial_failed' || r.reason === 'cycle');
  const t = row.trials;
  const trials =
    t.pinned === 0
      ? w.trials.none
      : [
          fill(w.trials.matched, { matched: count(t.matched, o), pinned: count(t.pinned, o) }),
          t.differed > 0 ? w.trials.differed(t.differed, { count: count(t.differed, o) }) : null,
          t.unobserved > 0 ? w.trials.unobserved(t.unobserved, { count: count(t.unobserved, o) }) : null,
        ]
          .filter((x): x is string => x !== null)
          .join(' · ');
  return {
    ref: row.ref,
    name: row.name,
    group: row.group,
    stage,
    stageLabel: w.stages[stage],
    stageLine: w.stageLines[stage],
    tone: counted ? 'ok' : blocked ? 'warn' : 'plain',
    counts: counted,
    controller: w.row.controller[row.controller],
    essential: row.essential ? w.row.essential : null,
    changed: changedSince ? w.row.changed : null,
    version: s.version,
    changedSince,
    source: [
      w.completeness[s.completeness],
      w.origin[s.origin],
      changedSince && s.baseline !== null
        ? fill(w.versionChanged, { version: s.version, baseline: s.baseline })
        : fill(w.version, { version: s.version }),
    ].join(' · '),
    enabled: enabledLine(row, o),
    reasons: row.reasons.map((r) => ({
      reason: r.reason,
      text: w.reasons[r.reason],
      at: r.at ? partLabel(parts.get(r.at), o) : null,
      places: r.count > 1 ? w.row.places(r.count, { count: count(r.count, o) }) : null,
    })),
    reasonsMore:
      row.reasonsMore > 0 ? w.row.reasonsMore(row.reasonsMore, { count: count(row.reasonsMore, o) }) : null,
    effects: row.effects.map((e) => effectView(e, o)),
    trials,
    rules: row.rules > 0 ? w.rules.some(row.rules, { count: count(row.rules, o) }) : w.rules.none,
    next: homeLedgerNextView(row.next, role, o),
  };
}

/* One automation's details --------------------------------------------------------------------------------------- */

export interface HomeLedgerDetailView {
  parts: { ref: string; kind: string; name: string; changed: string | null }[];
  partsMore: string | null;
  bindings: {
    key: string;
    value: string;
    /** What the value is for: an effect's kind, or that it is read. */
    use: string;
    match: LedgerBinding['match'];
    matchText: string;
    state: string;
  }[];
  bindingsMore: string | null;
  noBindings: string | null;
  rules: { rule: string; label: string }[];
  /** The essential tasks that need it, by name where the tasks read say it. */
  tasks: string[];
}

export function homeLedgerDetailView(
  detail: Extract<MigrationLedgerOutput, { status: 'original' }>,
  o: HomeViewOptions & { taskNames?: ReadonlyMap<string, string> } = {},
): HomeLedgerDetailView {
  const w = words(o);
  const d = w.detail;
  return {
    parts: detail.parts.map((p) => ({
      ref: p.ref,
      kind: d.partKinds[p.kind],
      name: p.name ?? d.unnamed,
      changed: p.changed ? d.partChanged[p.changed] : null,
    })),
    partsMore: detail.partsMore > 0 ? d.more(detail.partsMore, { count: count(detail.partsMore, o) }) : null,
    bindings: detail.bindings.map((b, i) => ({
      key: `${b.value}:${b.effect ?? 'read'}:${i}`,
      value: b.value,
      use: b.effect ? w.effects[b.effect] : d.forInputs,
      match: b.match,
      matchText: b.match === 'exact' ? d.exact : d.inferred,
      // A guess never allows a write, whatever else it says.
      state: [
        b.fresh ? d.fresh : d.notFresh,
        b.match === 'exact' && b.writable ? d.writable : d.readOnly,
      ].join(' · '),
    })),
    bindingsMore:
      detail.bindingsMore > 0 ? d.more(detail.bindingsMore, { count: count(detail.bindingsMore, o) }) : null,
    noBindings: detail.bindings.length === 0 && detail.bindingsMore === 0 ? d.noBindings : null,
    rules: detail.rules.map((rule, i) => ({ rule, label: fill(w.rules.open, { n: i + 1 }) })),
    tasks: detail.tasks.flatMap((t) => {
      const name = o.taskNames?.get(t);
      return name ? [name] : [];
    }),
  };
}

/* Essential tasks and groups ------------------------------------------------------------------------------------- */

export interface HomeLedgerTaskView {
  ref: LedgerTaskRef;
  name: string;
  kind: string;
  from: string;
  /** The owner added it (`task.add`). */
  added: boolean;
  essential: boolean;
  result: LedgerTask['result'];
  resultText: string;
  tone: 'ok' | 'warn' | 'plain';
  chosen: string | null;
  /** The automations it needs, by name where the rows read say them. */
  needs: string;
}

export function homeLedgerTaskView(
  task: LedgerTask,
  o: HomeViewOptions & { names?: ReadonlyMap<string, string> } = {},
): HomeLedgerTaskView {
  const w = words(o).tasks;
  const result = w.result[task.result];
  const named = task.originals.flatMap((ref) => {
    const name = o.names?.get(ref);
    return name ? [name] : [];
  });
  const all = task.originals.length + task.originalsMore;
  const unnamed = all - named.length;
  const needs =
    all === 0
      ? w.needsNone
      : named.length === 0
        ? w.needsCount(all, { count: count(all, o) })
        : fill(w.needs, {
            names: homeList(
              unnamed > 0 ? [...named, w.needsMore(unnamed, { count: count(unnamed, o) })] : named,
              o.locale,
            ),
          });
  return {
    ref: task.ref,
    name: task.name,
    kind: w.kinds[task.kind],
    from: w.from[task.from],
    added: task.from === 'owner',
    essential: task.essential,
    result: task.result,
    resultText: task.at ? fill(w.resultAt, { result, when: homeMoveInWhen(task.at, o) }) : result,
    tone:
      task.result === 'passed'
        ? 'ok'
        : task.result === 'failed' || task.result === 'stale'
          ? 'warn'
          : 'plain',
    chosen: task.chosen
      ? fill(w.chosen, { name: task.chosen.by, when: homeMoveInWhen(task.chosen.at, o) })
      : null,
    needs,
  };
}

export interface HomeLedgerGroupView {
  ref: LedgerGroupRef;
  name: string;
  line: string;
  controller: string;
  extra: string;
}

export function homeLedgerGroupView(group: LedgerGroup, o: HomeViewOptions = {}): HomeLedgerGroupView {
  const w = words(o).groups;
  return {
    ref: group.ref,
    name: group.name,
    line: fill(w.line, {
      originals: w.originals(group.originals, { count: count(group.originals, o) }),
      independent: count(group.stages.independent, o),
    }),
    controller: w.controller[group.controller],
    extra: [
      group.essential > 0 ? w.essential(group.essential, { count: count(group.essential, o) }) : null,
      group.sharedTargets > 0
        ? w.shared(group.sharedTargets, { count: count(group.sharedTargets, o) })
        : null,
    ]
      .filter((x): x is string => x !== null)
      .join(' · '),
  };
}

/* Filters -------------------------------------------------------------------------------------------------------- */

/** What the automations are narrowed to; each filter only narrows. */
export interface HomeLedgerFilter {
  stage?: LedgerStage;
  group?: LedgerGroupRef;
  essential?: true;
  changed?: true;
  reason?: LedgerReasonCode;
}

/** The read of one page of automations with these filters, after a page's cursor. */
export function homeLedgerOriginalsInput(
  filter: HomeLedgerFilter,
  after?: string | null,
): Extract<MigrationLedgerInput, { action: 'originals' }> {
  return MigrationLedgerInputSchema.parse({
    action: 'originals',
    ...(filter.stage && { stage: filter.stage }),
    ...(filter.group && { group: filter.group }),
    ...(filter.essential && { essential: true }),
    ...(filter.changed && { changed: true }),
    ...(filter.reason && { reason: filter.reason }),
    ...(after && { after }),
  }) as Extract<MigrationLedgerInput, { action: 'originals' }>;
}

export function homeLedgerFiltered(filter: HomeLedgerFilter): boolean {
  return !!(filter.stage || filter.group || filter.essential || filter.changed || filter.reason);
}

/** Every reason, by its short name, for the filter's list. */
export function homeLedgerReasonOptions(
  o: HomeViewOptions = {},
): { reason: LedgerReasonCode; label: string }[] {
  const w = words(o).reasonNames;
  return LEDGER_REASONS.map((reason) => ({ reason, label: w[reason] }));
}

/* The owner's changes -------------------------------------------------------------------------------------------- */

export type HomeLedgerChange =
  | Omit<Extract<MigrationLedgerInput, { action: 'essential.set' }>, 'request'>
  | Omit<Extract<MigrationLedgerInput, { action: 'changes.accept' }>, 'request'>
  | Omit<Extract<MigrationLedgerInput, { action: 'task.add' }>, 'request'>;

/** The same change, whatever the order it was chosen in: a lost answer's Try again sends the same request with it. */
export function homeLedgerChangeKey(change: HomeLedgerChange): string {
  switch (change.action) {
    case 'essential.set':
      return JSON.stringify([
        change.action,
        change.revision,
        [...change.tasks].sort((a, b) => a.task.localeCompare(b.task)).map((t) => [t.task, t.essential]),
      ]);
    case 'changes.accept':
      return JSON.stringify([
        change.action,
        change.revision,
        [...change.originals]
          .sort((a, b) => a.original.localeCompare(b.original))
          .map((c) => [c.original, c.version]),
      ]);
    default:
      return JSON.stringify([
        change.action,
        change.revision,
        change.name,
        change.kind,
        [...change.originals].sort(),
      ]);
  }
}

/** The change as sent: with its request id, checked against the contract, so nothing else rides along. */
export function homeLedgerChangeInput(change: HomeLedgerChange, request: RequestId): MigrationLedgerInput {
  return MigrationLedgerInputSchema.parse({ ...change, request });
}

/** The owner's essential choices that differ from the tasks as read, at most as many as one change carries. */
export function homeLedgerEssentialChange(
  revision: number,
  tasks: readonly Pick<LedgerTask, 'ref' | 'essential'>[],
  draft: ReadonlyMap<string, boolean>,
): { change: HomeLedgerChange | null; chosen: number; tooMany: boolean } {
  const choices = tasks.flatMap((t) => {
    const want = draft.get(t.ref);
    return want === undefined || want === t.essential ? [] : [{ task: t.ref, essential: want }];
  });
  const tooMany = choices.length > MIGRATION_LEDGER_CHOICES_MAX;
  return {
    change: choices.length > 0 && !tooMany ? { action: 'essential.set', revision, tasks: choices } : null,
    chosen: choices.length,
    tooMany,
  };
}

/** The owner's accepted changes: each changed automation at the version they saw. */
export function homeLedgerAcceptChange(
  revision: number,
  rows: readonly Pick<LedgerOriginal, 'ref' | 'source'>[],
  picked: ReadonlySet<string>,
): HomeLedgerChange | null {
  const originals = rows
    .filter((r) => picked.has(r.ref) && r.source.baseline !== null && r.source.version !== r.source.baseline)
    .slice(0, MIGRATION_LEDGER_CHOICES_MAX)
    .map((r) => ({ original: r.ref, version: r.source.version }));
  return originals.length > 0 ? { action: 'changes.accept', revision, originals } : null;
}

/** What the owner typed to add an essential task Bring in couldn't find. */
export interface HomeLedgerTaskDraft {
  name: string;
  kind: LedgerTask['kind'];
  originals: readonly LedgerOriginalRef[];
}

/**
 * The owner's new essential task as the contract takes it: a name, a kind and up to 16 automations, each once. It
 * carries no essential flag, result or stage: the Home box makes it essential and untested.
 */
export function homeLedgerTaskAdd(
  revision: number,
  draft: HomeLedgerTaskDraft,
): { ok: true; change: HomeLedgerChange } | { ok: false; problem: 'name' | 'originals' } {
  const originals = [...new Set(draft.originals)];
  if (originals.length > LEDGER_TASK_ORIGINALS_MAX) return { ok: false, problem: 'originals' };
  const read = MigrationLedgerInputSchema.safeParse({
    action: 'task.add',
    revision,
    request: 'checkonly',
    name: draft.name,
    kind: draft.kind,
    originals,
  });
  if (!read.success || read.data.action !== 'task.add') return { ok: false, problem: 'name' };
  const { request: _request, ...change } = read.data;
  return { ok: true, change };
}

/** A refusal of the owner's change, in words. */
export function homeLedgerRefusalText(why: LedgerRefusal, o: HomeViewOptions = {}): string {
  return words(o).refused[why];
}
