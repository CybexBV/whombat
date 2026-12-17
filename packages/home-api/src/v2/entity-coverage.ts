/**
 * Home API 2.27: entity coverage (`migration.entities`), one call with an `action` in and a `status` out, for the owner
 * and admins of a home moving from Home Assistant.
 *
 * Entity coverage is its own score, apart from the migration ledger's automations (`migration.ledger`): every entry of
 * the frozen Home Assistant inventory (sensors, switches, settings, helpers, templates, app sensors, broker and cloud
 * fields, and entries that are only referenced) is measured by what it needs: its reads, events, writes and freshness.
 * An entry counts once, as `independent`, only when every one of them passed against the Home box's own signed,
 * version-bound independent observation and a live local recheck. An unavailable API, an empty widget, a stale reading,
 * a guessed binding or a control that goes through Home Assistant earns nothing.
 *
 * - **A summary and a queue, for owners and admins, by any route.** The summary is counts only: the frozen baseline's
 *   score with the earlier one beside it, the entries as they are now, the parallel tracks (telemetry, settings, app
 *   sensors, templates, broker and cloud fields), what is unsupported (hardware, accounts, field types and services only
 *   Home Assistant has), each by platform or field type, and the queue's size. The queue is the work left, in buckets:
 *   essential dependencies first, then safety, then the routines still waiting, then what dashboards and independent
 *   routines use, then the rest. Neither names an entry.
 * - **Entries, for the owner alone, on the home network or the box's own Link.** One row per entry, known by the Home
 *   box's own random reference (`ec_…`), with how far it got, why it isn't further and what each requirement still
 *   lacks; never Home Assistant's entity id, unique id or device id, an address, a topic, a formula or a raw unit.
 * - **The baseline, the owner's.** Freezing the inventory, or accepting entries that changed since, starts the next
 *   baseline version and keeps the score of the one before; the proof of every entry it changes starts again. It goes in
 *   two steps, a preview with a token that holds for `SETUP_CONFIRM_SECONDS` and a confirmation naming that token and a
 *   request id, as channel setup does.
 *
 * Nothing here records evidence, raises a stage, binds a value, controls a device or hands control over: proof comes
 * only from the box's own evidence tools and its independent observer, outside the app. A score is worked out, never
 * claimed: the schemas refuse a percentage of an inventory that wasn't read whole, any credit before it was, and a
 * count that doesn't add up. Before a baseline is frozen (a new home, or a move not yet frozen) there is no score and no
 * percentage. A linked Whombat's screen or assistant never asks it. Refusals are answers of the call (`refused`), so no
 * new error reaches an older app, and the call is unknown below 2.27. Changes reach owners and admins as `changed` with
 * `migration` (2.4's).
 */
import { z } from 'zod';
import { Count, Name, Timestamp, Unit, ValueId } from '../common.js';
import { RequestId } from '../control.js';
import { SETUP_CONFIRM_SECONDS, SetupConfirm, setupConfirmCheck } from './device-channels.js';
import { HaRelease } from './migration-ledger.js';
import { MoveInCursor } from './move-in.js';
import type { HomeRole } from './people.js';
import { fitsHomePage } from './targets.js';
import type { HomeRoute } from './tunnel.js';

/** The minor of major 2 that brings entity coverage (`migration.entities`). */
export const HOME_ENTITY_COVERAGE_MINOR = 27;

export { SETUP_CONFIRM_SECONDS as ENTITY_BASELINE_CONFIRM_SECONDS };

/* References and words ------------------------------------------------------------------------------------------- */

/** The Home box's own reference for one entry: random, made once and kept, naming nothing of Home Assistant's. */
export const EntityRef = z.string().regex(/^ec_[a-z2-7]{16}$/);
export type EntityRef = z.infer<typeof EntityRef>;

/** The coverage's revision: it goes up with anything in it. 0 while the Home box has recorded nothing yet. */
export const EntityRevision = z.int().min(0).max(1_000_000_000);
export type EntityRevision = z.infer<typeof EntityRevision>;
/** An inventory's, a baseline's or an entry's version: each only goes up. */
export const EntityVersion = z.int().min(1).max(1_000_000_000);
export type EntityVersion = z.infer<typeof EntityVersion>;

/**
 * A platform as aggregate reports name it: an integration Home knows by name (`hue`, `mqtt`, `mobile_app`),
 * `custom_other` for every other, or `none`. A domain likewise: one Home knows, or `other`.
 */
export const EntityPlatform = z.string().regex(/^[a-z0-9][a-z0-9_]{0,47}$/);
export const EntityDomain = z.string().regex(/^[a-z][a-z0-9_]{0,47}$/);
/** A requirement's capability (`power`, `brightness`, `availability`…). */
export const EntityCapability = z.string().regex(/^[a-z][a-z_]{0,31}$/);

/** The primary family of an entry: each entry has one, so the families add up to the total. */
export const ENTITY_FAMILIES = [
  'routine_origin',
  'template',
  'group_alias',
  'helper',
  'app_sensor',
  'broker',
  'cloud',
  'settings',
  'diagnostic',
  'control',
  'event_input',
  'telemetry',
  'service_context',
  'other',
] as const;
export const EntityFamily = z.enum(ENTITY_FAMILIES);
export type EntityFamily = z.infer<typeof EntityFamily>;

/**
 * The tracks that run in parallel. They overlap: an MQTT setting is in both `broker` and `settings`, so they never add
 * up to the total. `other` holds what is in none of the six.
 */
export const ENTITY_TRACKS = [
  'telemetry',
  'settings',
  'app_sensor',
  'template',
  'broker',
  'cloud',
  'other',
] as const;
export const EntityTrack = z.enum(ENTITY_TRACKS);
export type EntityTrack = z.infer<typeof EntityTrack>;

/** What kind of value an entry carries, in Home's terms. */
export const ENTITY_FIELD_TYPES = [
  'boolean',
  'number',
  'state',
  'colour',
  'event',
  'text',
  'datetime',
  'duration',
  'json',
  'media',
  'location',
  'weather',
  'calendar',
  'notification',
  'security',
  'routine',
  'unknown',
] as const;
export const EntityFieldType = z.enum(ENTITY_FIELD_TYPES);
export type EntityFieldType = z.infer<typeof EntityFieldType>;

/** Where an entry works from: the home itself, the internet, a vendor's account, only Home Assistant, or unknown. */
export const ENTITY_LOCALITIES = [
  'local',
  'internet',
  'vendor_account',
  'home_assistant',
  'unknown',
] as const;
export const EntityLocality = z.enum(ENTITY_LOCALITIES);
export type EntityLocality = z.infer<typeof EntityLocality>;
/** Where it runs now: as above, or `none` when nothing in Home stands for it. */
export const EntityOperating = z.enum([...ENTITY_LOCALITIES, 'none']);
export type EntityOperating = z.infer<typeof EntityOperating>;

/**
 * Why an entry is unsupported, each reported apart: hardware Home can't reach, an account Home has no access to, a
 * field type or unit Home can't represent, or a service only Home Assistant has. An entry may have more than one.
 */
export const ENTITY_UNSUPPORTED = ['hardware', 'account', 'field_type', 'ha_only'] as const;
export const EntityUnsupportedKind = z.enum(ENTITY_UNSUPPORTED);
export type EntityUnsupportedKind = z.infer<typeof EntityUnsupportedKind>;

/** What about a field type Home can't use: its unit, its device class, its whole domain, a helper's type, or else. */
export const EntityFieldGap = z.enum(['unit', 'device_class', 'domain', 'helper', 'other']);

/**
 * The gap that holds an uncredited entry back, one per entry: an inventory not read whole, evidence still to come, an
 * unhealthy or unavailable binding, a source issue (missing, conflicting, changed, not in the baseline), a missing
 * binding, a capability Home lacks, credentials, a field type, hardware, or a service only Home Assistant has. `none`
 * only for an independent entry.
 */
export const ENTITY_GAPS = [
  'none',
  'blocked_by_inventory',
  'awaiting_independent_evidence',
  'unhealthy_or_unavailable',
  'source_issue',
  'missing_binding',
  'new_capability',
  'missing_credentials',
  'unsupported_field_type',
  'unavailable_hardware',
  'ha_only_service',
] as const;
export const EntityGap = z.enum(ENTITY_GAPS);
export type EntityGap = z.infer<typeof EntityGap>;

/** Providers in order: their required fields first, then reads and events, then verified controls. */
export const ENTITY_PHASES = ['required_fields', 'read_and_event', 'verified_control'] as const;
export const EntityPhase = z.enum(ENTITY_PHASES);

/** The queue's tiers, most urgent first. */
export const ENTITY_TIERS = [
  'essential_dependency',
  'safety_dependency',
  'remaining_routine_dependency',
  'dashboard_or_routine',
  'broad_inventory',
] as const;
export const EntityTier = z.enum(ENTITY_TIERS);
export type EntityTier = z.infer<typeof EntityTier>;

/** The four kinds of requirement. */
export const ENTITY_CLASSES = ['read', 'event', 'write', 'freshness'] as const;
export const EntityClass = z.enum(ENTITY_CLASSES);
export type EntityClass = z.infer<typeof EntityClass>;

/**
 * How far an entry got. `identified`: in the inventory. `bound`: something in Home stands for it. `locally_ready`: its
 * binding passes every local check now. `verified`: every requirement passed independent observation. `independent`:
 * verified, in the baseline as it is now, with nothing through Home Assistant and nothing left in the way. Only
 * `independent` counts.
 */
export const ENTITY_STAGES = ['identified', 'bound', 'locally_ready', 'verified', 'independent'] as const;
export const EntityStage = z.enum(ENTITY_STAGES);
export type EntityStage = z.infer<typeof EntityStage>;
const STAGE_RANK: Record<EntityStage, number> = {
  identified: 0,
  bound: 1,
  locally_ready: 2,
  verified: 3,
  independent: 4,
};

/** How complete Home's copy of an entry is. A conflicting or missing entry stays in the count and earns nothing. */
export const ENTITY_COMPLETENESS = [
  'complete',
  'missing_entry',
  'conflicting_identity',
  'conflicting_definition',
  'invalid_entry',
  'incomplete',
] as const;
export const EntityCompleteness = z.enum(ENTITY_COMPLETENESS);

/** Where Bring in found the entry. */
export const ENTITY_ORIGINS = [
  'entity_registry',
  'knx_yaml',
  'modbus_yaml',
  'helper_definition',
  'template_definition',
  'group_definition',
  'switch_as_x',
  'person_definition',
  'missing_referenced',
  'store_only',
] as const;
export const EntityOrigin = z.enum(ENTITY_ORIGINS);

/** Every reason an entry isn't further, as fixed codes for the apps' plain words. */
export const ENTITY_BLOCKERS = [
  'missing_entry',
  'conflicting_identity',
  'conflicting_definition',
  'invalid_entry',
  'incomplete_inventory',
  'truncated_inventory',
  'include_problems',
  'source_changed',
  'not_in_baseline',
  'unknown_enabled_state',
  'unsupported_hardware',
  'unsupported_account',
  'unsupported_field_type',
  'ha_only_service',
  'unbound',
  'compatibility_only',
  'ha_dependent',
  'ambiguous_binding',
  'secondary_radio',
  'ambiguous_route',
  'contested_output',
  'review_open',
  'missing_capability',
  'read_only',
  'permission_off',
  'permission_ask_only',
  'api_unavailable',
  'driver_unavailable',
  'device_not_responding',
  'empty_reading',
  'empty_widget',
  'stale_reading',
  'future_timestamp',
  'compare_differs',
  'write_unconfirmed',
  'helper_missing',
  'helper_conflicted',
  'helper_spec_mismatch',
  'helper_unknown',
  'no_evidence',
  'evidence_untrusted',
  'evidence_version_mismatch',
  'evidence_binding_mismatch',
  'evidence_requirements_mismatch',
  'evidence_enabled_mismatch',
  'evidence_stale',
  'evidence_failed',
  'evidence_gap',
  'evidence_incomplete',
  'read_unverified',
  'event_unverified',
  'write_unverified',
  'freshness_unverified',
  'unexplained',
] as const;
export const EntityBlocker = z.enum(ENTITY_BLOCKERS);
export type EntityBlocker = z.infer<typeof EntityBlocker>;

const unique = <T>(all: readonly T[]) => new Set(all).size === all.length;
const sum = (all: readonly number[]) => all.reduce((a, b) => a + b, 0);

/** The share a home needs independent: 95 %, rounded up, in whole numbers. */
export function entityIndependentNeeded(total: number): number {
  if (!Number.isSafeInteger(total) || total <= 0) return 0;
  return Math.floor((total * 95 + 99) / 100);
}

/**
 * The share independent in hundredths of a percent, rounded down, so 94,999 of 100,000 is 9,499 and never 9,500. Null
 * when there is nothing to count or the inventory wasn't read whole: a percentage of part of a home says nothing.
 */
export function entityPercentBp(total: number, independent: number, complete: boolean): number | null {
  if (!complete || !Number.isSafeInteger(total) || total <= 0) return null;
  const credited = Math.min(Math.max(0, Math.trunc(independent)), total);
  return Math.floor((credited * 10_000) / total);
}

/* The score ------------------------------------------------------------------------------------------------------ */

export const EntityStageCounts = z.strictObject({
  identified: Count,
  bound: Count,
  locally_ready: Count,
  verified: Count,
  independent: Count,
});
export type EntityStageCounts = z.infer<typeof EntityStageCounts>;
const stagesTotal = (s: EntityStageCounts) => sum(ENTITY_STAGES.map((k) => s[k]));

/** Entries with at least one unsupported kind (`any`) and with each kind; kinds overlap. */
export const EntityUnsupportedCounts = z
  .strictObject({ any: Count, hardware: Count, account: Count, field_type: Count, ha_only: Count })
  .refine((u) => {
    const kinds = ENTITY_UNSUPPORTED.map((k) => u[k]);
    return kinds.every((n) => n <= u.any) && (u.any === 0 || sum(kinds) >= u.any);
  }, 'each kind within the entries unsupported');
export type EntityUnsupportedCounts = z.infer<typeof EntityUnsupportedCounts>;

/**
 * What blocks entries, each blocking credit: missing, conflicting or invalid entries, changed since the baseline, not
 * in it, only through Home Assistant, an empty widget, a stale reading, an API that didn't answer.
 */
export const EntityQuality = z.strictObject({
  missing: Count,
  conflicting: Count,
  invalid: Count,
  changed: Count,
  notInBaseline: Count,
  compatibilityOnly: Count,
  emptyWidget: Count,
  staleReading: Count,
  unavailableApi: Count,
});
export type EntityQuality = z.infer<typeof EntityQuality>;

/** Independent entries by where they run; none runs through Home Assistant. */
export const EntityIndependentBy = z.strictObject({
  local: Count,
  internet: Count,
  vendor_account: Count,
  unknown: Count,
});

/** The counts every score has, kept or current: what it counts and what it worked out from them. */
interface EntityTally {
  readonly complete: boolean;
  readonly total: number;
  readonly present: number;
  readonly absent: number;
  readonly independent: number;
  readonly needed: number;
  readonly remaining: number;
  readonly percentBp: number | null;
  readonly met: boolean;
  readonly stages: EntityStageCounts;
  readonly unsupported: EntityUnsupportedCounts;
}

/**
 * Whether a score's counts add up and its result is worked out from them: the stages make the total, credit only on an
 * inventory read whole, 95 % rounded up, the percentage rounded down and none for a partial inventory, and nothing
 * unsupported counted as independent.
 */
export function entityTallyHolds(s: EntityTally): boolean {
  return (
    stagesTotal(s.stages) === s.total &&
    s.stages.independent === s.independent &&
    s.present + s.absent === s.total &&
    (s.complete || s.independent === 0) &&
    s.needed === entityIndependentNeeded(s.total) &&
    s.remaining === Math.max(0, s.needed - s.independent) &&
    s.percentBp === entityPercentBp(s.total, s.independent, s.complete) &&
    s.met === (s.complete && s.total > 0 && s.independent >= s.needed) &&
    s.unsupported.any <= s.total - s.independent
  );
}

/**
 * A frozen baseline's score holds when its tally does, a cut-off read is never whole, the independent entries by where
 * they run make the independent count, and nothing of unknown enabled state or blocked counts as independent.
 * `notInBaseline` counts entries outside the baseline, so it is the one quality count not bound by it.
 */
export function entityScoreHolds(
  s: EntityTally & {
    readonly truncated: boolean;
    readonly includeProblems: number;
    readonly independentBy: z.infer<typeof EntityIndependentBy>;
    readonly enabled: {
      readonly enabled: number;
      readonly disabled: number;
      readonly unknown: number;
      readonly disabledIndependent: number;
    };
    readonly quality: EntityQuality;
  },
): boolean {
  const open = s.total - s.independent;
  const { notInBaseline: _outside, ...blocking } = s.quality;
  return (
    entityTallyHolds(s) &&
    (!s.truncated || !s.complete) &&
    (s.includeProblems === 0 || !s.complete) &&
    sum(Object.values(s.independentBy)) === s.independent &&
    s.enabled.enabled + s.enabled.disabled + s.enabled.unknown === s.total &&
    s.enabled.unknown <= open &&
    s.enabled.disabledIndependent <= Math.min(s.enabled.disabled, s.independent) &&
    Object.values(blocking).every((n) => n <= open)
  );
}

const TallyFields = {
  /** Whether the inventory was read whole: nothing cut off at a limit and no include left unread. */
  complete: z.boolean(),
  /** Every entry in the baseline: disabled, missing, conflicting and unsupported ones too. */
  total: Count,
  present: Count,
  absent: Count,
  independent: Count,
  needed: Count,
  remaining: Count,
  /** Hundredths of a percent, rounded down; null for an inventory not read whole. */
  percentBp: z.int().min(0).max(10_000).nullable(),
  met: z.boolean(),
  stages: EntityStageCounts,
  unsupported: EntityUnsupportedCounts,
};

/** A frozen baseline's score. */
export const EntityScore = z
  .strictObject({
    baseline: z.strictObject({
      version: EntityVersion,
      frozen: Timestamp,
      /** Bring in froze the first one by itself; later ones are the owner's. */
      by: z.enum(['import', 'owner']),
      /** The inventory version it froze. */
      inventory: EntityVersion,
    }),
    ...TallyFields,
    truncated: z.boolean(),
    includeProblems: Count,
    independentBy: EntityIndependentBy,
    enabled: z.strictObject({ enabled: Count, disabled: Count, unknown: Count, disabledIndependent: Count }),
    quality: EntityQuality,
  })
  .refine(entityScoreHolds, 'the score is worked out, not claimed');
export type EntityScore = z.infer<typeof EntityScore>;

/** The score of the baseline before, as it stood when the owner moved the baseline on. */
export const EntityEarlierScore = z
  .strictObject({
    baseline: z.strictObject({
      version: EntityVersion,
      frozen: Timestamp,
      superseded: Timestamp,
      inventory: EntityVersion,
    }),
    ...TallyFields,
  })
  .refine(entityTallyHolds, 'the score is worked out, not claimed')
  .refine(
    (s) => Date.parse(s.baseline.frozen) <= Date.parse(s.baseline.superseded),
    'frozen before superseded',
  );
export type EntityEarlierScore = z.infer<typeof EntityEarlierScore>;

/** Every entry as it is now, baseline or not: counts only, never a percentage. */
export const EntityCurrent = z
  .strictObject({
    total: Count,
    present: Count,
    absent: Count,
    independent: Count,
    stages: EntityStageCounts,
    unsupported: EntityUnsupportedCounts,
    /** Entries added since the baseline, and entries in it that changed: what a `baseline.preview` would take in. */
    notInBaseline: Count,
    changed: Count,
  })
  .refine(
    (c) =>
      stagesTotal(c.stages) === c.total &&
      c.stages.independent === c.independent &&
      c.present + c.absent === c.total &&
      c.unsupported.any <= c.total - c.independent &&
      c.notInBaseline + c.changed <= c.total - c.independent,
    'counts add up',
  );
export type EntityCurrent = z.infer<typeof EntityCurrent>;

/** One parallel track: its entries, independent and left, how they are held back, and its most common blockers. */
export const ENTITY_TRACK_BLOCKERS_MAX = 8;
export const EntityTrackSummary = z
  .strictObject({
    track: EntityTrack,
    total: Count,
    independent: Count,
    remaining: Count,
    essential: Count,
    routines: Count,
    unsupported: Count,
    gaps: z.partialRecord(EntityGap, z.int().min(1).max(1_000_000)),
    blockers: z
      .array(z.strictObject({ blocker: EntityBlocker, entries: z.int().min(1).max(1_000_000) }))
      .max(ENTITY_TRACK_BLOCKERS_MAX),
  })
  .refine(
    (t) =>
      t.remaining === t.total - t.independent &&
      Math.max(t.essential, t.routines) <= t.total &&
      t.unsupported <= t.remaining &&
      t.gaps.none === undefined &&
      sum(Object.values(t.gaps)) === t.remaining &&
      unique(t.blockers.map((b) => b.blocker)) &&
      t.blockers.every((b) => b.entries <= t.remaining),
    'counts add up',
  );
export type EntityTrackSummary = z.infer<typeof EntityTrackSummary>;

/** The most platforms the summary lists per unsupported kind together; the rest are counted. */
export const ENTITY_UNSUPPORTED_PLATFORMS_MAX = 48;

/**
 * What is unsupported, reported apart: entries with any kind, each by its first kind (`primary`, adding up to `any`)
 * and by every kind (`overlapping`); hardware, accounts and services only Home Assistant has by platform, field types
 * by type and why. Never a raw unit or a custom integration's name.
 */
export const EntityUnsupported = z
  .strictObject({
    any: Count,
    primary: z.strictObject({ hardware: Count, account: Count, field_type: Count, ha_only: Count }),
    overlapping: z.strictObject({ hardware: Count, account: Count, field_type: Count, ha_only: Count }),
    platforms: z
      .array(
        z.strictObject({
          kind: z.enum(['hardware', 'account', 'ha_only']),
          platform: EntityPlatform,
          entries: z.int().min(1).max(1_000_000),
        }),
      )
      .max(ENTITY_UNSUPPORTED_PLATFORMS_MAX),
    platformsMore: Count,
    fieldTypes: z
      .array(
        z.strictObject({
          fieldType: EntityFieldType,
          why: EntityFieldGap,
          entries: z.int().min(1).max(1_000_000),
        }),
      )
      .max(ENTITY_FIELD_TYPES.length * EntityFieldGap.options.length),
  })
  .refine((u) => {
    const primary = ENTITY_UNSUPPORTED.map((k) => u.primary[k]);
    if (sum(primary) !== u.any) return false;
    if (!ENTITY_UNSUPPORTED.every((k) => u.primary[k] <= u.overlapping[k] && u.overlapping[k] <= u.any))
      return false;
    if (!unique(u.platforms.map((p) => `${p.kind}:${p.platform}`))) return false;
    if (!unique(u.fieldTypes.map((f) => `${f.fieldType}:${f.why}`))) return false;
    for (const kind of ['hardware', 'account', 'ha_only'] as const) {
      const listed = sum(u.platforms.filter((p) => p.kind === kind).map((p) => p.entries));
      if (u.platformsMore === 0 ? listed !== u.overlapping[kind] : listed > u.overlapping[kind]) return false;
    }
    return sum(u.fieldTypes.map((f) => f.entries)) === u.overlapping.field_type;
  }, 'counts add up');
export type EntityUnsupported = z.infer<typeof EntityUnsupported>;

/** Whether an entry's gap and unsupported kinds agree: each unsupported gap names its kind, in Home's order. */
export function entityGapHolds(gap: EntityGap, unsupported: readonly EntityUnsupportedKind[]): boolean {
  const has = (k: EntityUnsupportedKind) => unsupported.includes(k);
  switch (gap) {
    case 'ha_only_service':
      return has('ha_only');
    case 'missing_credentials':
      return has('account') && !has('ha_only');
    case 'unavailable_hardware':
      return has('hardware') && !has('ha_only') && !has('account');
    case 'unsupported_field_type':
      return has('field_type') && !has('ha_only') && !has('account') && !has('hardware');
    case 'source_issue':
      return true;
    default:
      return unsupported.length === 0;
  }
}

export const EntityInventory = z
  .strictObject({
    version: EntityVersion,
    /** When Home read it from Home Assistant. */
    read: Timestamp,
    release: HaRelease.nullable(),
    complete: z.boolean(),
    truncated: z.boolean(),
    includeProblems: Count,
    /** Read from Home Assistant's live connection, its configuration folder, or both. */
    live: z.boolean(),
    files: z.boolean(),
  })
  .refine((i) => (!i.truncated && i.includeProblems === 0) || !i.complete, 'a cut-off read is not whole')
  .refine((i) => i.live || i.files, 'read from somewhere');

export const EntitySummary = z
  .strictObject({
    revision: EntityRevision,
    /** When the Home box worked this out: every read works the score out again. */
    checked: Timestamp,
    /** The inventory as Home read it last; null before Bring in. */
    inventory: EntityInventory.nullable(),
    /** The frozen baseline's score; null while there is none, so there is no percentage yet. */
    score: EntityScore.nullable(),
    /** The score of the baseline before it, kept when the baseline moved on; null when there was none. */
    earlier: EntityEarlierScore.nullable(),
    current: EntityCurrent,
    /** The parallel tracks, each once, in `ENTITY_TRACKS`' order, over the baseline (or every entry before one). */
    tracks: z.array(EntityTrackSummary).length(ENTITY_TRACKS.length),
    unsupported: EntityUnsupported,
    /** The queue: its buckets, and the entries in them (every entry of the baseline not yet independent). */
    queue: z.strictObject({ buckets: Count, entries: Count }),
    /** Whether the household trusts an independent observer; without one nothing can earn credit. Never its name. */
    observer: z.strictObject({ trusted: z.boolean() }),
  })
  .refine(
    (s) =>
      s.inventory !== null ||
      (s.score === null && s.earlier === null && s.current.total === 0 && s.queue.entries === 0),
    'nothing before Bring in',
  )
  .refine(
    (s) => s.earlier === null || (s.score !== null && s.earlier.baseline.version < s.score.baseline.version),
    'an earlier score comes before the current one',
  )
  .refine(
    (s) => s.score === null || s.inventory === null || s.score.baseline.inventory <= s.inventory.version,
    'a baseline freezes an inventory Home read',
  )
  .refine(
    (s) => s.score !== null || s.current.notInBaseline + s.current.changed === 0,
    'nothing waits before a baseline',
  )
  .refine((s) => {
    const scope = s.score ?? s.current;
    return (
      s.queue.entries === scope.total - scope.independent &&
      s.queue.buckets <= s.queue.entries &&
      s.tracks.every((t, i) => t.track === ENTITY_TRACKS[i] && t.total <= scope.total) &&
      s.unsupported.any === scope.unsupported.any
    );
  }, 'the queue, tracks and unsupported count the scored entries');
export type EntitySummary = z.infer<typeof EntitySummary>;

/* The queue ------------------------------------------------------------------------------------------------------ */

/**
 * One bucket of the work left: entries alike in tier, family, track, platform, domain, gap, phase, first blocker,
 * locality and unsupported kinds. It says how many essential tasks they hold back, how many remaining routines it
 * would free entirely (`routinesUnblocked`, when nothing else holds them) and touch, how many dashboards use them, and
 * how many lack each kind of requirement. Entries only, never which.
 */
export const EntityQueueBucket = z
  .strictObject({
    tier: EntityTier,
    family: EntityFamily,
    track: EntityTrack,
    platform: EntityPlatform,
    domain: EntityDomain,
    gap: EntityGap.exclude(['none']),
    phase: EntityPhase,
    blocker: EntityBlocker,
    locality: EntityLocality,
    unsupported: z
      .array(EntityUnsupportedKind)
      .max(ENTITY_UNSUPPORTED.length)
      .refine(unique, 'each kind once'),
    entries: z.int().min(1).max(1_000_000),
    enabled: Count,
    disabled: Count,
    essentialTasks: Count,
    routinesUnblocked: Count,
    routinesTouched: Count,
    dashboards: Count,
    missing: z.strictObject({ read: Count, event: Count, write: Count, freshness: Count }),
  })
  .refine(
    (b) =>
      b.enabled + b.disabled === b.entries &&
      ENTITY_CLASSES.every((c) => b.missing[c] <= b.entries) &&
      b.routinesUnblocked <= b.routinesTouched &&
      (b.tier === 'essential_dependency') === b.essentialTasks > 0 &&
      entityGapHolds(b.gap, b.unsupported),
    'counts add up',
  );
export type EntityQueueBucket = z.infer<typeof EntityQueueBucket>;

/* An entry: the owner's ------------------------------------------------------------------------------------------ */

/** A name shaped as Home Assistant's entity id (`sensor.hall_temperature`) is an id, and never crosses. */
const HA_ID_SHAPE = /^[a-z_]+\.[a-z0-9_]+$/;
export const EntityName = Name.refine((n) => !HA_ID_SHAPE.test(n), 'a name, not an id');

/** How many of an entry's requirements of one kind it has, pass the local recheck now, and passed observation. */
export const EntityRequirementCounts = z
  .strictObject({ required: Count, ready: Count, proven: Count })
  .refine((r) => r.ready <= r.required && r.proven <= r.required, 'counts add up');
export type EntityRequirementCounts = z.infer<typeof EntityRequirementCounts>;

/** The most blockers and Home values one row names; the rest are counted. */
export const ENTITY_ROW_BLOCKERS_MAX = 8;
export const ENTITY_ROW_VALUES_MAX = 8;

/**
 * Whether a row's stage stands on what the row itself says. Verified needs a whole, present entry unchanged since the
 * baseline, supported, with every requirement passing now and proven. Independent needs that, the entry in the baseline
 * as it is, a known enabled state, fresh proof, nothing left in the way, and nothing through Home Assistant. So a
 * compatibility control, a stale reading or a changed entry can never show as independent.
 */
export function entityRowHolds(row: {
  readonly stage: EntityStage;
  readonly gap: EntityGap;
  readonly present: boolean;
  readonly completeness: z.infer<typeof EntityCompleteness>;
  readonly version: number;
  readonly baseline: number | null;
  readonly enabled: { readonly frozen: boolean | null };
  readonly unsupported: readonly EntityUnsupportedKind[];
  readonly blockers: readonly EntityBlocker[];
  readonly blockersMore: number;
  readonly locality: { readonly inherent: EntityLocality; readonly operating: EntityOperating };
  readonly requirements: Readonly<Record<EntityClass, EntityRequirementCounts>>;
  readonly proof: { readonly at: string | null; readonly fresh: boolean };
}): boolean {
  if ((row.stage === 'independent') !== (row.gap === 'none')) return false;
  if (!entityGapHolds(row.gap, row.unsupported)) return false;
  if (
    row.locality.operating === 'home_assistant' &&
    !row.blockers.includes('compatibility_only') &&
    row.blockersMore === 0
  )
    return false;
  if (row.proof.fresh && row.proof.at === null) return false;
  if (STAGE_RANK[row.stage] < STAGE_RANK.verified) return true;
  const reqs = ENTITY_CLASSES.map((c) => row.requirements[c]);
  const verified =
    row.present &&
    row.completeness === 'complete' &&
    (row.baseline === null || row.baseline === row.version) &&
    row.unsupported.length === 0 &&
    sum(reqs.map((r) => r.required)) > 0 &&
    reqs.every((r) => r.ready === r.required && r.proven === r.required) &&
    row.proof.at !== null;
  if (!verified) return false;
  if (row.stage !== 'independent') return true;
  return (
    row.baseline === row.version &&
    row.enabled.frozen !== null &&
    row.proof.fresh &&
    row.blockers.length === 0 &&
    row.blockersMore === 0 &&
    row.locality.operating !== 'home_assistant' &&
    row.locality.operating !== 'none'
  );
}

export const EntityRow = z
  .strictObject({
    entry: EntityRef,
    /**
     * A name to show: Home's name for the value it is bound to, else the name Bring in read; text to show, never an
     * instruction. Null when there is none.
     */
    name: EntityName.nullable(),
    domain: EntityDomain,
    platform: EntityPlatform,
    family: EntityFamily,
    track: EntityTrack,
    fieldType: EntityFieldType,
    origin: EntityOrigin,
    completeness: EntityCompleteness,
    /** Still in Home Assistant's inventory; an entry gone from it stays here, absent. */
    present: z.boolean(),
    /** A lock, an alarm, a siren, a valve, an opening cover or another protection. */
    safety: z.boolean(),
    /** Its registry's disabled and hidden flags, whether it was on when Home last read it, and the frozen state. */
    enabled: z.strictObject({
      registryDisabled: z.boolean().nullable(),
      hidden: z.boolean().nullable(),
      live: z.enum(['on', 'off', 'unavailable']).nullable(),
      frozen: z.boolean().nullable(),
    }),
    /** Its version now, and the version the baseline froze (null when it isn't in the baseline, or there is none). */
    version: EntityVersion,
    baseline: EntityVersion.nullable(),
    stage: EntityStage,
    tier: EntityTier,
    gap: EntityGap,
    phase: EntityPhase,
    blockers: z.array(EntityBlocker).max(ENTITY_ROW_BLOCKERS_MAX).refine(unique, 'each blocker once'),
    blockersMore: Count,
    unsupported: z
      .array(EntityUnsupportedKind)
      .max(ENTITY_UNSUPPORTED.length)
      .refine(unique, 'each kind once'),
    locality: z.strictObject({ inherent: EntityLocality, operating: EntityOperating }),
    requirements: z.strictObject({
      read: EntityRequirementCounts,
      event: EntityRequirementCounts,
      write: EntityRequirementCounts,
      freshness: EntityRequirementCounts,
    }),
    /** Essential tasks, routines still waiting and dashboards that depend on it. */
    essentialTasks: Count,
    routines: Count,
    dashboards: Count,
    /** Home's own values that stand for it. */
    values: z.array(ValueId).max(ENTITY_ROW_VALUES_MAX).refine(unique, 'each value once'),
    valuesMore: Count,
    /** When its last independent observation was recorded, and whether that still holds now. */
    proof: z.strictObject({ at: Timestamp.nullable(), fresh: z.boolean() }),
  })
  .refine(
    (r) => (r.tier === 'essential_dependency') === r.essentialTasks > 0,
    'essential when a task depends on it',
  )
  .refine(entityRowHolds, 'the stage stands on the row');
export type EntityRow = z.infer<typeof EntityRow>;

/** How a requirement does in the live local recheck now. */
export const ENTITY_LOCAL_STATUSES = [
  'ok',
  'missing',
  'read_only',
  'permission_blocked',
  'unsupported',
  'unavailable',
  'stale',
  'empty',
  'unconfirmed',
  'differs',
  'unknown',
] as const;
/** How it did in independent observation: passed, failed, a gap in the observation, too old, or none yet. */
export const ENTITY_PROOF_STATUSES = ['passed', 'failed', 'gap', 'stale', 'missing'] as const;

/** The most requirements one entry's page lists; the rest are counted. */
export const ENTITY_DETAIL_REQUIREMENTS_MAX = 24;

/**
 * One requirement: its kind and capability, the value type and Home unit it needs (null when Home has none for it),
 * the most age a reading may have and the most delay an event or a write's feedback may take, and how it does now.
 */
export const EntityRequirement = z.strictObject({
  class: EntityClass,
  capability: EntityCapability,
  valueType: EntityFieldType,
  unit: Unit.nullable(),
  maxAgeSeconds: z.int().min(1).max(2_592_000).nullable(),
  maxLatencyMs: z.int().min(1).max(3_600_000).nullable(),
  local: z.enum(ENTITY_LOCAL_STATUSES),
  proof: z.enum(ENTITY_PROOF_STATUSES),
});
export type EntityRequirement = z.infer<typeof EntityRequirement>;

/* The call ------------------------------------------------------------------------------------------------------- */

/** The most queue buckets and entries one page holds; fewer when more wouldn't fit one message. */
export const ENTITY_PAGE_MAX = 40;
/** The fewest one page holds while more are left. */
export const ENTITY_PAGE_MIN = 12;
/** The most changed entries one acceptance names. */
export const ENTITY_ACCEPT_MAX = 32;

const Limit = z.int().min(1).max(ENTITY_PAGE_MAX).default(ENTITY_PAGE_MAX);

/**
 * What the owner makes the next baseline of: everything as it is now (`freeze`; the first baseline, or every change
 * since the last), or only these changed or added entries at the version the owner saw (`changes`).
 */
export const EntityBaselineAccept = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('freeze') }),
  z.strictObject({
    kind: z.literal('changes'),
    entries: z
      .array(z.strictObject({ entry: EntityRef, version: EntityVersion }))
      .min(1)
      .max(ENTITY_ACCEPT_MAX)
      .refine((e) => unique(e.map((x) => x.entry)), 'each entry once'),
  }),
]);
export type EntityBaselineAccept = z.infer<typeof EntityBaselineAccept>;

export const MigrationEntitiesInput = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('summary') }),
  /** The queue's buckets, most urgent first. Filters narrow it, never widen it. */
  z.strictObject({
    action: z.literal('queue'),
    tier: EntityTier.optional(),
    track: EntityTrack.optional(),
    limit: Limit,
    after: MoveInCursor.optional(),
  }),
  /** The owner's: entries in the queue's order, independent ones last. Filters narrow it, never widen it. */
  z.strictObject({
    action: z.literal('entries'),
    stage: EntityStage.optional(),
    tier: EntityTier.optional(),
    track: EntityTrack.optional(),
    family: EntityFamily.optional(),
    gap: EntityGap.optional(),
    unsupported: EntityUnsupportedKind.optional(),
    changed: z.literal(true).optional(),
    essential: z.literal(true).optional(),
    limit: Limit,
    after: MoveInCursor.optional(),
  }),
  /** The owner's: one entry with each requirement. */
  z.strictObject({ action: z.literal('entry'), entry: EntityRef }),
  /** The owner's: what the next baseline would be, and its token. Changes nothing. */
  z.strictObject({
    action: z.literal('baseline.preview'),
    revision: EntityRevision,
    accept: EntityBaselineAccept,
  }),
  /** The owner's: make the baseline a preview showed, once, while its token holds and nothing changed since. */
  z.strictObject({ action: z.literal('baseline.confirm'), confirm: SetupConfirm, request: RequestId }),
]);
export type MigrationEntitiesInput = z.infer<typeof MigrationEntitiesInput>;
export type EntityBaselinePreviewInput = Extract<MigrationEntitiesInput, { action: 'baseline.preview' }>;

const ENTITY_READS_ANYWHERE: ReadonlySet<string> = new Set(['summary', 'queue']);

/**
 * Who may ask: the summary and the queue, counts only, owners and admins; an entry's details and the baseline, the
 * owner alone. An input that doesn't read needs the owner.
 */
export function migrationEntitiesNeed(input: unknown): 'owner' | 'admin' {
  const read = MigrationEntitiesInput.safeParse(input ?? {});
  return read.success && ENTITY_READS_ANYWHERE.has(read.data.action) ? 'admin' : 'owner';
}

/**
 * The routes the owner's part may come by, reads of an entry included: the home network and the box's own Link,
 * never through a Whombat's relay. The summary and the queue come by any route of the person's session.
 */
export const MIGRATION_ENTITIES_LOCAL_ROUTES = [
  'home_network',
  'own_link',
] as const satisfies readonly HomeRoute[];
export function migrationEntitiesRouteAllowed(route: HomeRoute, input: unknown): boolean {
  if (migrationEntitiesNeed(input) === 'admin') return true;
  return (MIGRATION_ENTITIES_LOCAL_ROUTES as readonly HomeRoute[]).includes(route);
}

/**
 * Why the call didn't answer or change: the coverage changed since the revision named, or since a page's cursor was
 * made, or since a preview (`stale`); a token that holds no more (`expired`), that this box never gave this owner, or
 * that was used (`unknown_confirm`); a request id that already made a different change (`request_reused`); a route it
 * may not come by (`route`); an entry this Home box doesn't hold, as one from another home (`unknown_ref`); an entry
 * that changed again since the version named (`version_changed`); an entry, or a whole inventory, with nothing new
 * since the baseline (`not_changed`); nothing read from Home Assistant yet (`no_inventory`) or nothing in what was
 * read (`empty`); accepting changes before a first baseline (`no_baseline`). Nothing was changed; `revision` is the
 * one now, and the app reads again before the owner chooses again.
 */
export const ENTITY_REFUSALS = [
  'stale',
  'expired',
  'unknown_confirm',
  'request_reused',
  'route',
  'unknown_ref',
  'version_changed',
  'not_changed',
  'no_inventory',
  'empty',
  'no_baseline',
] as const;
export const EntityRefusal = z.enum(ENTITY_REFUSALS);
export type EntityRefusal = z.infer<typeof EntityRefusal>;

/**
 * A preview of the next baseline: the version it replaces and becomes, the entries it holds, the entries whose proof
 * it discards (they must be observed again), how it differs from the baseline before, whether the inventory it freezes
 * was read whole (one that wasn't gets no percentage and can't meet the target), and the score it keeps as `earlier`.
 */
export function entityBaselinePreviewHolds(p: {
  readonly accept: EntityBaselineAccept;
  readonly baseline: { readonly from: number | null; readonly to: number };
  readonly entries: number;
  readonly restart: number;
  readonly keeps: EntityScore | null;
}): boolean {
  if (p.restart > p.entries) return false;
  if (p.accept.kind === 'changes' && p.restart !== p.accept.entries.length) return false;
  if (p.baseline.from === null)
    return p.baseline.to === 1 && p.keeps === null && p.accept.kind === 'freeze' && p.restart === 0;
  return (
    p.baseline.to === p.baseline.from + 1 && p.keeps !== null && p.keeps.baseline.version === p.baseline.from
  );
}

export const MigrationEntitiesOutput = z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('summary'), summary: EntitySummary }),
  z
    .strictObject({
      status: z.literal('queue'),
      revision: EntityRevision,
      buckets: z.array(EntityQueueBucket).max(ENTITY_PAGE_MAX),
      next: MoveInCursor.nullable(),
    })
    .refine(fitsHomePage),
  z
    .strictObject({
      status: z.literal('entries'),
      revision: EntityRevision,
      rows: z.array(EntityRow).max(ENTITY_PAGE_MAX),
      next: MoveInCursor.nullable(),
    })
    .refine((p) => unique(p.rows.map((r) => r.entry)), 'each entry once')
    .refine(fitsHomePage),
  z
    .strictObject({
      status: z.literal('entry'),
      revision: EntityRevision,
      row: EntityRow,
      /** Every blocker, the row's first ones included. */
      blockers: z.array(EntityBlocker).max(ENTITY_BLOCKERS.length),
      requirements: z.array(EntityRequirement).max(ENTITY_DETAIL_REQUIREMENTS_MAX),
      requirementsMore: Count,
    })
    .refine(
      (d) =>
        unique(d.blockers) &&
        d.row.blockers.every((b, i) => d.blockers[i] === b) &&
        d.blockers.length === d.row.blockers.length + d.row.blockersMore,
      'every blocker of the row',
    )
    .refine(
      (d) =>
        d.requirementsMore > 0 ||
        ENTITY_CLASSES.every((c) => {
          const listed = d.requirements.filter((r) => r.class === c);
          const counts = d.row.requirements[c];
          return (
            listed.length === counts.required &&
            listed.filter((r) => r.local === 'ok').length === counts.ready &&
            listed.filter((r) => r.proof === 'passed').length === counts.proven
          );
        }),
      'the requirements are the row’s',
    )
    .refine(fitsHomePage),
  z
    .strictObject({
      status: z.literal('preview'),
      revision: EntityRevision,
      accept: EntityBaselineAccept,
      confirm: SetupConfirm,
      expires: Timestamp,
      baseline: z.strictObject({ from: EntityVersion.nullable(), to: EntityVersion }),
      entries: Count,
      restart: Count,
      differences: z.strictObject({ added: Count, removed: Count, changed: Count, enabledChanged: Count }),
      complete: z.boolean(),
      keeps: EntityScore.nullable(),
    })
    .refine(entityBaselinePreviewHolds, 'the preview says what the baseline becomes')
    .refine(fitsHomePage),
  /** The owner's baseline was made (or, `again`, already was by this request), and the coverage now. */
  z
    .strictObject({
      status: z.literal('saved'),
      request: RequestId,
      again: z.boolean(),
      baseline: EntityVersion,
      summary: EntitySummary,
    })
    .refine(
      (s) => s.summary.score !== null && s.summary.score.baseline.version >= s.baseline,
      'the summary holds the baseline made',
    ),
  z.strictObject({ status: z.literal('refused'), why: EntityRefusal, revision: EntityRevision }),
]);
export type MigrationEntitiesOutput = z.infer<typeof MigrationEntitiesOutput>;
export type EntityBaselinePreview = Extract<MigrationEntitiesOutput, { status: 'preview' }>;

/* Checks the Home box makes, in order -------------------------------------------------------------------------- */

/**
 * What the Home box does with a preview of the next baseline, checked in this order: a revision changed since
 * (`stale`); nothing read from Home Assistant (`no_inventory`) or nothing in it (`empty`); for `freeze` with a baseline,
 * nothing changed since it (`not_changed`); for `changes`, no baseline yet (`no_baseline`), an entry it doesn't hold
 * (`unknown_ref`), an entry that moved on since the version named (`version_changed`), an entry the same as in the
 * baseline (`not_changed`). A preview changes nothing either way.
 */
export function entityBaselinePreviewCheck(
  input: {
    readonly revision: number;
    readonly accept:
      | { readonly kind: 'freeze' }
      | {
          readonly kind: 'changes';
          readonly entries: readonly { readonly entry: EntityRef; readonly version: number }[];
        };
  },
  box: {
    readonly revision: number;
    /** Entries in the inventory as Home read it last; null before Bring in. */
    readonly entries: number | null;
    /** The current baseline's version; null while there is none. */
    readonly baseline: number | null;
    /** Entries added, changed or gone since the baseline. */
    readonly waiting: number;
    /** An entry as the Home box holds it: its version now and the baseline's; null for one it doesn't hold. */
    readonly entry: (ref: EntityRef) => { readonly version: number; readonly baseline: number | null } | null;
  },
): { readonly do: 'preview' } | { readonly do: 'refuse'; readonly why: EntityRefusal } {
  if (input.revision !== box.revision) return { do: 'refuse', why: 'stale' };
  if (box.entries === null) return { do: 'refuse', why: 'no_inventory' };
  if (box.entries === 0) return { do: 'refuse', why: 'empty' };
  const { accept } = input;
  if (accept.kind === 'freeze')
    return box.baseline !== null && box.waiting === 0
      ? { do: 'refuse', why: 'not_changed' }
      : { do: 'preview' };
  if (box.baseline === null) return { do: 'refuse', why: 'no_baseline' };
  const held = accept.entries.map((e) => ({ named: e.version, now: box.entry(e.entry) }));
  if (held.some((h) => h.now === null)) return { do: 'refuse', why: 'unknown_ref' };
  if (held.some((h) => h.now?.version !== h.named)) return { do: 'refuse', why: 'version_changed' };
  if (held.some((h) => h.now?.baseline === h.named)) return { do: 'refuse', why: 'not_changed' };
  return { do: 'preview' };
}

/**
 * What the Home box does with the owner's `baseline.confirm`: the order channel setup's confirmations keep
 * (`setupConfirmCheck`), so a lost answer is safe to ask again and a token works once.
 */
export const entityBaselineConfirmCheck = setupConfirmCheck;

/* For the apps --------------------------------------------------------------------------------------------------- */

/** How long a summary counts as current for offering the owner's baseline choice. */
export const MIGRATION_ENTITIES_FRESH_SECONDS = 120;

/** Who looks, on this Home box: their role there, the route their session takes, and whether it is connected now. */
export interface EntityCoverageAsker {
  readonly role: HomeRole;
  readonly route: HomeRoute;
  readonly connected: boolean;
}

/**
 * What an app shows from an answer it holds for one Home box, at the minor agreed with it. Below 2.27 nothing new
 * (`older`: the migration ledger and `migration.status` as before). For a member, or an answer that doesn't read or
 * comes from the future, nothing (`unavailable`). Otherwise the summary, read only while offline or older than
 * `MIGRATION_ENTITIES_FRESH_SECONDS`; the percentage only from a frozen baseline of an inventory read whole; entries
 * only for the owner on a route they may come by; and the baseline choice only then, while connected and current. A
 * choice is never sent again by itself.
 */
export function migrationEntitiesView(
  minor: number,
  data: unknown,
  now: number,
  asker: EntityCoverageAsker,
):
  | { readonly view: 'older' }
  | { readonly view: 'unavailable' }
  | {
      readonly view: 'coverage';
      readonly summary: EntitySummary;
      readonly percentBp: number | null;
      readonly current: boolean;
      readonly entries: boolean;
      readonly accept: boolean;
    } {
  if (!Number.isSafeInteger(minor) || minor < HOME_ENTITY_COVERAGE_MINOR) return { view: 'older' };
  const read = MigrationEntitiesOutput.safeParse(data);
  if (!read.success || !Number.isFinite(now) || asker.role === 'member') return { view: 'unavailable' };
  const summary = read.data.status === 'summary' || read.data.status === 'saved' ? read.data.summary : null;
  if (summary === null) return { view: 'unavailable' };
  const checked = Date.parse(summary.checked);
  if (!(checked <= now)) return { view: 'unavailable' };
  const current = asker.connected && now - checked <= MIGRATION_ENTITIES_FRESH_SECONDS * 1000;
  const entries =
    asker.role === 'owner' && (MIGRATION_ENTITIES_LOCAL_ROUTES as readonly HomeRoute[]).includes(asker.route);
  return {
    view: 'coverage',
    summary,
    percentBp: summary.score?.percentBp ?? null,
    current,
    entries,
    accept: entries && current,
  };
}

/**
 * A preview an app keeps until the owner confirms it. Its token only ever goes back to the box that gave it, once,
 * while it holds: `entityBaselineConfirmInput` gives the input to send, or null. After `stale`, `expired` or
 * `unknown_confirm` the app reads again and the owner previews again; nothing is sent again by itself.
 */
export interface HeldEntityBaselinePreview {
  readonly box: string;
  readonly confirm: SetupConfirm;
  readonly expires: string;
}

export function entityBaselineConfirmInput(
  held: HeldEntityBaselinePreview | null,
  box: string,
  now: number,
  request: RequestId,
): {
  readonly action: 'baseline.confirm';
  readonly confirm: SetupConfirm;
  readonly request: RequestId;
} | null {
  if (held === null || held.box !== box) return null;
  if (!SetupConfirm.safeParse(held.confirm).success || !RequestId.safeParse(request).success) return null;
  const expires = Date.parse(held.expires);
  if (!Number.isFinite(now) || !(now < expires)) return null;
  return { action: 'baseline.confirm', confirm: held.confirm, request };
}
