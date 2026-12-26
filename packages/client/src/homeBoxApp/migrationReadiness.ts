/** What the household still needs from Home Assistant. The fixed score and the current list can differ. */
import {
  type LedgerGroup,
  type LedgerOriginal,
  type LedgerReasonCode,
  type LedgerSummary,
  type LedgerTask,
  type Migration,
  type MigrationStatus,
  type MoveInRow,
  TAKE_OVER_LIST_MAX,
} from '@whombat/home-api/v2';
import { formatHomeCount } from '../homeBox/views';
import type { HomeViewOptions } from '../homeBox/when';
import { clientTree } from '../i18n/catalog';
import { HOME_MIGRATION_READINESS_WORDS } from '../i18n/messages/homeMigrationReadiness';
import { homeMoveFill as fill, homeMoveWords } from './homeMove';
import { homeLedgerCounts, homeLedgerWords } from './migrationLedger';

export const migrationReadinessWords = (locale?: string | null) =>
  clientTree(locale, HOME_MIGRATION_READINESS_WORDS);

type Words = ReturnType<typeof migrationReadinessWords>;

export interface MigrationInventory {
  originals: LedgerOriginal[];
  tasks: LedgerTask[];
  groups: LedgerGroup[];
}

export interface MigrationPriority {
  key: string;
  title: string;
  impact: string;
  check: string;
  names: string;
  rows: LedgerOriginal[];
}

/** A check can affect many originals and a single original can need several checks. Never add the buckets. */
const checkFor = {
  missing_definition: 'source',
  conflicting_id: 'source',
  incomplete_source: 'source',
  source_changed: 'change',
  cycle: 'cycle',
  trigger: 'logic',
  condition: 'logic',
  action: 'logic',
  flow: 'logic',
  script: 'logic',
  script_inputs: 'logic',
  scene: 'logic',
  template: 'logic',
  helper: 'logic',
  dynamic_target: 'logic',
  unbound: 'binding',
  inferred_binding: 'binding',
  stale_binding: 'binding',
  read_only: 'binding',
  unsupported_device: 'device',
  messages: 'messages',
  presence: 'outside',
  outside_service: 'outside',
  energy_manager: 'writer',
  mqtt: 'outside',
  calendar: 'outside',
  webhook: 'outside',
  group: 'writer',
  two_writers: 'writer',
  omitted_target: 'binding',
  not_verified: 'trial',
  trial_failed: 'trial',
  observation_gap: 'trial',
  compatibility: 'writer',
  home_assistant_runs: 'writer',
  unexplained: 'unknown',
} as const satisfies Record<LedgerReasonCode, keyof Words['checks']>;

function needsAssistant(row: LedgerOriginal) {
  return (
    row.controller === 'home_assistant' ||
    row.effects.some((e) => e.via === 'home_assistant' || e.via === 'compatibility') ||
    row.reasons.some(
      (r) => r.reason === 'two_writers' || r.reason === 'home_assistant_runs' || r.reason === 'compatibility',
    )
  );
}

// An older box may name only the outcome. Keep missing definitions and gaps in proof separate from known dependencies.
function fallback(row: LedgerOriginal): LedgerReasonCode {
  const s = row.source;
  if (s.completeness === 'missing_definition' || s.completeness === 'conflicting_id') return s.completeness;
  if (s.completeness !== 'complete') return 'incomplete_source';
  if (s.baseline !== null && s.version !== s.baseline) return 'source_changed';
  if (row.effects.some((e) => e.targets.inferred)) return 'inferred_binding';
  if (row.effects.some((e) => e.targets.unresolved)) return 'unbound';
  if (row.trials.differed) return 'trial_failed';
  if (row.trials.unobserved) return 'not_verified';
  if (row.effects.some((e) => e.via === 'compatibility')) return 'compatibility';
  return needsAssistant(row) ? 'home_assistant_runs' : 'unexplained';
}

// Prefer the reason that can be investigated over an outcome common to most unfinished work.
function causes(row: LedgerOriginal) {
  const specific = row.reasons.filter(
    (r) => r.at || !['group', 'home_assistant_runs', 'not_verified'].includes(r.reason),
  );
  if (specific.length) return specific;
  const proof = row.reasons.find((r) => r.reason === 'not_verified');
  return [proof ?? row.reasons[0] ?? { reason: fallback(row), at: null }];
}

export function migrationOriginalCheck(row: LedgerOriginal, o: HomeViewOptions = {}) {
  const cause = !homeLedgerCounts(row) && causes(row)[0];
  return cause ? migrationReadinessWords(o.locale).checks[checkFor[cause.reason]] : null;
}

function priorities(
  inventory: MigrationInventory,
  pending: LedgerOriginal[],
  o: HomeViewOptions,
): MigrationPriority[] {
  const w = migrationReadinessWords(o.locale);
  const lw = homeLedgerWords(o.locale);
  const count = (n: number) => formatHomeCount(n, o.locale);
  const groups = new Map(inventory.groups.map((g) => [g.ref, g]));
  // Only an identical part reference proves the same dependency. A shared reason alone is a type of check.
  const parts = new Map<string, { refs: Set<string>; reasons: Set<LedgerReasonCode> }>();
  for (const row of pending) {
    for (const { at, reason } of row.reasons) {
      if (!at) continue;
      const part = parts.get(at) ?? { refs: new Set<string>(), reasons: new Set<LedgerReasonCode>() };
      part.refs.add(row.ref);
      part.reasons.add(reason);
      parts.set(at, part);
    }
  }
  const buckets = new Map<string, { title: string; check: string; members: Map<string, LedgerOriginal> }>();
  function add(key: string, title: string, check: string, row: LedgerOriginal) {
    const bucket = buckets.get(key) ?? { title, check, members: new Map<string, LedgerOriginal>() };
    bucket.members.set(row.ref, row);
    buckets.set(key, bucket);
  }
  for (const row of pending) {
    const group = row.group ? groups.get(row.group) : null;
    if (group && group.originals > 1) add(group.ref, group.name, w.together, row);
    for (const { reason, at } of causes(row)) {
      const part = at && parts.get(at);
      const label = lw.reasonNames[reason];
      if (at && part && part.refs.size > 1) {
        if (part.reasons.size > 1) add(at, w.mixed, w.trace, row);
        else add(at, fill(w.shared, { reason: label }), w.checks[checkFor[reason]], row);
      } else add(reason, label, w.checks[checkFor[reason]], row);
    }
  }
  return [...buckets]
    .map(([key, bucket]) => {
      const rows = [...bucket.members.values()];
      const n = rows.length;
      const essential = rows.filter((r) => r.essential).length;
      const first = rows[0]?.name ?? '';
      return {
        key,
        title: n > 1 && key in checkFor ? fill(w.similar, { reason: bucket.title }) : bucket.title,
        check: bucket.check,
        impact: [
          lw.groups.originals(n, { count: count(n) }),
          essential ? lw.groups.essential(essential, { count: count(essential) }) : null,
        ]
          .filter(Boolean)
          .join(' · '),
        names: n === 1 ? first : fill(w.examples, { first, count: count(n - 1) }),
        rows,
        essential,
      };
    })
    .sort((a, b) => b.rows.length - a.rows.length || b.essential - a.essential);
}

export function migrationTaskCheck(task: LedgerTask, o: HomeViewOptions = {}) {
  if (!task.essential || task.result === 'passed') return null;
  const w = migrationReadinessWords(o.locale);
  return [w.task[task.result], w.byKind[task.kind]].join(' ');
}

/** Never reconstruct a score from pages, or treat a count of current automations as the frozen denominator. */
export function migrationReadiness(
  summary: LedgerSummary,
  inventory: MigrationInventory | null,
  o: HomeViewOptions = {},
) {
  const w = migrationReadinessWords(o.locale);
  const count = (n: number) => formatHomeCount(n, o.locale);
  const s = summary.score;
  const e = summary.essentials;
  const gap = s ? Math.max(0, s.needed - s.originals.stages.independent) : null;
  const goal = !s
    ? w.noBaseline
    : !s.originals.total
      ? w.noOriginals
      : gap
        ? w.need(gap, { count: count(gap) })
        : null;
  const tasks = !e.total
    ? w.choose
    : e.total === e.passed
      ? null
      : fill(w.results, {
          failed: count(e.failed),
          stale: count(e.stale),
          untested: count(e.untested),
        });
  const pending = inventory?.originals.filter((row) => !homeLedgerCounts(row)) ?? [];
  const dependent = pending.filter(needsAssistant).length;
  const unproven = pending.length - dependent;
  const order = { failed: 0, stale: 1, untested: 2, passed: 3 };
  const task = inventory?.tasks
    .filter((t) => t.essential && t.result !== 'passed')
    .sort((a, b) => order[a.result] - order[b.result])[0];
  const nextTask = task
    ? [task.name, homeLedgerWords(o.locale).tasks.result[task.result], migrationTaskCheck(task, o)].join(
        ' · ',
      )
    : null;
  return {
    goal,
    tasks,
    nextTask,
    reliance: inventory?.originals.length
      ? [
          w.blocked(dependent, { count: count(dependent) }),
          unproven ? fill(w.unproven, { count: count(unproven) }) : null,
        ]
          .filter(Boolean)
          .join(' ')
      : null,
    limited:
      pending.some((row) => row.reasonsMore > 0) ||
      !!inventory?.tasks.some((t) => t.essential && t.originalsMore > 0),
    priorities: inventory ? priorities(inventory, pending, o) : [],
  };
}

/** Keep only what the status page needs. Names are for display and never used to join records to automations. */
export type MigrationThing = Pick<
  MoveInRow,
  'key' | 'name' | 'reasons' | 'withoutHomeAssistant' | 'usedBy'
> & {
  room: string | null;
};
export type MigrationDependencies = Pick<MigrationStatus, 'broughtIn' | 'readiness' | 'totals'> & {
  items: MigrationThing[];
  devices: number;
  cloud: number;
  connector: boolean;
};

function deviceCheck(r: MigrationThing, w: Words) {
  const has = (why: MoveInRow['reasons'][number]) => r.reasons.includes(why);
  if (has('safety')) return w.device.safety;
  if (has('unavailable') || has('ha_unreachable')) return w.device.unavailable;
  if (has('differs')) return w.device.differs;
  if (has('review_open')) return w.device.review;
  if (has('native_possible')) return w.device.native;
  if (has('cloud')) return w.device.cloud;
  return w.device.missing;
}

export function migrationDependencies(
  move: Pick<Migration, 'takeOver'>,
  data: MigrationDependencies | null,
  o: HomeViewOptions = {},
) {
  const w = migrationReadinessWords(o.locale);
  const count = (n: number) => formatHomeCount(n, o.locale);
  const stay = move.takeOver?.rooms.stay;
  const staysNote = !stay
    ? w.staysUnknown
    : stay.length >= TAKE_OVER_LIST_MAX
      ? w.capped
      : !stay.length
        ? homeMoveWords(o.locale).still.haNone
        : null;
  if (!data) return { staysNote, lines: [], items: [] };
  const { readiness, totals } = data;
  const has = (key: MigrationStatus['readiness']['blockers'][number]['blocker']) =>
    readiness.blockers.some((b) => b.blocker === key);
  if (!data.broughtIn || has('not_brought_in')) return { staysNote, lines: [w.missing], items: [] };
  const { stops, partly, keepsWorking } = totals.withoutHomeAssistant;
  const routines = totals.routines.homeAssistant + totals.routines.stay;
  const lines = [
    totals.things
      ? fill(w.impact, { stops: count(stops), partly: count(partly), keeps: count(keepsWorking) })
      : w.noDevices,
    routines ? fill(w.routines, { count: count(routines) }) : null,
    has('control_not_taken') ? w.control : null,
    !data.broughtIn.live ? w.noLive : null,
    !data.broughtIn.files ? w.noFiles : null,
    totals.review.guesses || (has('review_open') && !totals.review.suggestions) ? w.review : null,
    totals.review.suggestions ? w.suggestions : null,
    totals.routines.toCheck || has('routines_to_check') ? w.check : null,
    totals.byState.attention || has('attention') ? w.attention : null,
  ].filter((line): line is string => !!line);
  if (
    (!readiness.ready && !readiness.blockers.length) ||
    (has('home_assistant_needed') && !stops && !partly) ||
    (has('routines_in_home_assistant') && !routines)
  )
    lines.push(w.unknown);
  if (
    readiness.ready &&
    !readiness.blockers.length &&
    !stops &&
    !partly &&
    !routines &&
    stay?.length === 0 &&
    !data.items.length &&
    lines.length === 1 &&
    totals.things
  )
    lines.push(w.noBlockers);
  const items = data.items.map((r) => ({
    key: r.key,
    cloud: r.reasons.includes('cloud'),
    connector: r.reasons.includes('native_possible') || r.reasons.includes('connector_possible'),
    review: r.reasons.includes('review_open'),
    name: [r.name, r.room].filter(Boolean).join(' · '),
    line: [
      r.withoutHomeAssistant === 'keeps_working' ? w.inspect : w[r.withoutHomeAssistant],
      deviceCheck(r, w),
      r.usedBy.routines || r.usedBy.dashboards
        ? fill(w.used, { routines: count(r.usedBy.routines), dashboards: count(r.usedBy.dashboards) })
        : null,
    ]
      .filter(Boolean)
      .join(' · '),
  }));
  return { staysNote, lines, items };
}
