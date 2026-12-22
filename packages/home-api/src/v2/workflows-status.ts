/**
 * Home API 2.33: how a Home workflow stands (`workflows`), for everyone on the Home box in their own session; never a
 * linked Whombat's screen or assistant. One family and one part at a time, each a page within the Home answer limit.
 *
 * - `summary`: whether it is set up, switched on or stopped by the box's checks, that its effects are simulated and why,
 *   the last step, the feeds it reads (weather, a tariff) and whether they are granted to it and fresh, counts, the
 *   first gaps with their repair and who makes it, and every configured item a grant can open (`controlItems`): climate's
 *   equipment, water's zones with their names, charging's chargers, each with what the asker holds of it now.
 * - `gaps`, `inputs`, `interlocks`, `holds`: every gap; every input with its freshness (a stale, missing, future,
 *   wrong-kind or contradictory one is listed as such, never as usable); each interlock, active or failing safe; every
 *   override, hold, pause or hand change and until when.
 * - `rehearsal`: what the workflow would have sent on simulated equipment, newest first, and what the gate refused.
 * - The family's own: climate `zones` and `equipment`; water `queue`, `runs`, `faults` and `history`; charging
 *   `chargers` and `supplies`.
 *
 * Nothing here is a reading history, a payment, a secret, an address or the box's own text: payment requests are the
 * owner's, apart (`workflows.payments`).
 */
import { z } from 'zod';
import { Cursor } from '../calls.js';
import { Count, Name, Reading, Timestamp, ValueId } from '../common.js';
import { PersonId } from './people.js';
import { fitsHomePage } from './targets.js';
import {
  ClimateItemId,
  unique,
  WaterItemId,
  WORKFLOW_FEEDS,
  WorkflowDigest,
  WorkflowFeedGrant,
  WorkflowFreshness,
  WorkflowGap,
  WorkflowItemId,
  WorkflowItemRef,
  WorkflowKind,
  WorkflowLive,
  WorkflowRevision,
  WorkflowSetupState,
} from './workflows.js';
import { CHARGING_SETUP_LIMITS, ChargerRow, ChargingSupplyRow } from './workflows-charging.js';
import { CLIMATE_SETUP_LIMITS, ClimateEquipmentRow, ClimateZoneRow } from './workflows-climate.js';
import {
  ClimateCircuitRow,
  ClimateComfortRow,
  ClimateCompareRow,
  ClimateOwnerRow,
} from './workflows-climate-ready.js';
import { WORKFLOW_GRANT_MAX_DAYS, WORKFLOW_GRANT_OPS, WorkflowGrantOp } from './workflows-controls.js';
import { WorkflowCommand } from './workflows-setup.js';
import {
  WATER_SETUP_LIMITS,
  WaterFaultRow,
  WaterHistoryRow,
  WaterQueueRow,
  WaterRunRow,
} from './workflows-water.js';
import { WaterPlanRow, WaterZoneRow } from './workflows-water-ready.js';

/** The most rows one page holds; every page also stops before the answer limit and says where to go on. */
export const WORKFLOW_STATUS_PAGE_MAX = 64;
/** The gaps a summary lists; the rest are counted, and all are in `gaps`. */
export const WORKFLOW_SUMMARY_GAPS_MAX = 8;

const COMMON_PARTS = ['summary', 'gaps', 'inputs', 'interlocks', 'holds', 'rehearsal'] as const;
export const WORKFLOW_STATUS_PARTS = {
  // `circuits` to `compare` from 2.57, `garden` and `plan` from 2.58.
  climate: [...COMMON_PARTS, 'zones', 'equipment', 'circuits', 'comfort', 'owners', 'compare'],
  water: [...COMMON_PARTS, 'queue', 'runs', 'faults', 'history', 'garden', 'plan'],
  charging: [...COMMON_PARTS, 'chargers', 'supplies'],
} as const;

export const WorkflowsInput = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('climate'),
    part: z.enum(WORKFLOW_STATUS_PARTS.climate),
    after: Cursor.optional(),
  }),
  z.strictObject({
    kind: z.literal('water'),
    part: z.enum(WORKFLOW_STATUS_PARTS.water),
    after: Cursor.optional(),
  }),
  z.strictObject({
    kind: z.literal('charging'),
    part: z.enum(WORKFLOW_STATUS_PARTS.charging),
    after: Cursor.optional(),
  }),
]);
export type WorkflowsInput = z.infer<typeof WorkflowsInput>;

/* Rows ------------------------------------------------------------------------------------------------------------ */

/** What an input is to the workflow. */
export const WORKFLOW_INPUT_ROLES = [
  'temperature',
  'humidity',
  'surface',
  'outdoor',
  'feedback',
  'interlock',
  'meter',
  'pump_power',
  'rain',
  'phase_current',
  'charger_power',
  'charger_energy',
  'charger_state',
  'meter_power',
  'weather',
  'tariff',
  // From 2.57: a circuit's mode and supply water, a room's setting. Only for setups that name them.
  'mode',
  'supply_temperature',
  'setpoint',
] as const;
export const WorkflowInputRole = z.enum(WORKFLOW_INPUT_ROLES);

/**
 * One input: a device value, or a feed (weather, tariff) which has none; what it is to the workflow and which items
 * read it; how fresh it is and when it was observed; what it reads, only while fresh (never whether someone is home).
 */
export const WorkflowInputRow = z
  .strictObject({
    valueId: ValueId.nullable(),
    feed: z.enum(['weather', 'tariff']).nullable(),
    role: WorkflowInputRole,
    usedBy: z.array(WorkflowItemRef).min(1).max(8),
    freshness: WorkflowFreshness,
    at: Timestamp.nullable(),
    reading: Reading.nullable(),
  })
  .refine((r) => (r.valueId === null) !== (r.feed === null), 'a value or a feed')
  .refine(
    (r) => (r.feed === null) === (r.role !== 'weather' && r.role !== 'tariff'),
    'a feed is weather or a tariff',
  )
  .refine((r) => r.reading === null || r.freshness === 'fresh', 'a reading only while fresh')
  .refine((r) => r.reading?.kind !== 'presence', 'presence stays private');
export type WorkflowInputRow = z.infer<typeof WorkflowInputRow>;

/**
 * One interlock: clear, active, or failing safe because its input is missing, stale or of the wrong kind (which acts as
 * active). It acts only on what it names, and no control lifts it.
 */
export const WorkflowInterlockRow = z.strictObject({
  interlock: WorkflowItemId,
  state: z.enum(['clear', 'active', 'fails_safe']),
  effect: z.enum(['block', 'stop', 'block_start']),
  scope: z.array(WorkflowItemRef).min(1).max(32),
  freshness: WorkflowFreshness,
});
export type WorkflowInterlockRow = z.infer<typeof WorkflowInterlockRow>;

/**
 * Something holding one item, and until when: a person's override (`override`), a change by hand Home noticed
 * (`hand`), an owner's or admin's water hold (`owner_hold`), a charger's pause or `charge_now`, or a person who took a
 * charger over (`yielded`, until its session ends). Who set it, when a person did.
 */
export const WorkflowHoldRow = z
  .strictObject({
    item: WorkflowItemRef,
    hold: z.enum(['override', 'hand', 'owner_hold', 'pause', 'charge_now', 'yielded']),
    until: Timestamp.nullable(),
    by: PersonId.nullable(),
  })
  .refine((h) => (h.until === null) === (h.hold === 'yielded'), 'a time, unless until the session ends')
  .refine((h) => h.hold !== 'hand' || h.by === null, 'nobody named for a change by hand');
export type WorkflowHoldRow = z.infer<typeof WorkflowHoldRow>;

/**
 * What a step would have sent, on simulated equipment: recorded as sent there (`recorded`) or refused by the gate first
 * (`refused`, with the gate's word). The gate is the one live commands would pass.
 */
export const WorkflowRehearsalRow = z
  .strictObject({
    at: Timestamp,
    item: WorkflowItemRef,
    valueId: ValueId,
    command: WorkflowCommand,
    reason: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/),
    protective: z.boolean(),
    /** `sent` only on a box that went live. */
    outcome: z.enum(['recorded', 'refused', 'sent']),
    refusal: z
      .string()
      .regex(/^[a-z][a-z0-9_]{0,39}$/)
      .nullable(),
    simulated: z.boolean(),
  })
  .refine((r) => r.outcome !== 'sent' || !r.simulated, 'sent only for real')
  .refine((r) => (r.refusal !== null) === (r.outcome === 'refused'), 'a refusal says why');
export type WorkflowRehearsalRow = z.infer<typeof WorkflowRehearsalRow>;

/* What a grant can open ------------------------------------------------------------------------------------------ */

/**
 * The configured items a grant can open, per family, and the most a summary lists: every piece of climate equipment,
 * every water zone, every charger the saved setup has.
 */
export const WORKFLOW_CONTROL_ITEMS_MAX = {
  climate: CLIMATE_SETUP_LIMITS.equipment,
  water: WATER_SETUP_LIMITS.zones,
  charging: CHARGING_SETUP_LIMITS.chargers,
} as const satisfies Record<WorkflowKind, number>;

const DAY_MS = 86_400_000;

/**
 * What the asker holds of one item now: the operations the owner granted them, from when until when. Only the asker's
 * own grant, and only while it opens a control at `checked`: never its id, who gave it, or anyone else's.
 */
export const WorkflowMyGrant = z
  .strictObject({
    ops: z.array(WorkflowGrantOp).min(1).max(2).refine(unique, 'each once'),
    from: Timestamp,
    until: Timestamp,
  })
  .refine((g) => Date.parse(g.from) < Date.parse(g.until), 'it ends after it starts')
  .refine(
    (g) => Date.parse(g.until) - Date.parse(g.from) <= WORKFLOW_GRANT_MAX_DAYS * DAY_MS,
    'at most 90 days',
  );
export type WorkflowMyGrant = z.infer<typeof WorkflowMyGrant>;

/**
 * One configured item a grant can open: the owner's id, the name the owner gave it (water's zones have one; climate's
 * equipment and charging's chargers none), and what the asker holds of it now (null: nothing, and always for owners
 * and admins, who have its controls by role).
 */
export const WorkflowControlItem = z.strictObject({
  id: WorkflowItemId,
  name: Name.max(60).nullable(),
  mine: WorkflowMyGrant.nullable(),
});
export type WorkflowControlItem = z.infer<typeof WorkflowControlItem>;

const itemIdOf = (kind: WorkflowKind, id: string) =>
  (kind === 'climate' ? ClimateItemId : WaterItemId).safeParse(id).success;
const opsOf = (kind: WorkflowKind, ops: readonly string[]) =>
  ops.every((op) => (WORKFLOW_GRANT_OPS[kind] as readonly string[]).includes(op));
/** Whether a grant listed as the asker's opens a control at `at`: started, and not ended. */
const holdsAt = (mine: WorkflowMyGrant, at: string) =>
  Date.parse(mine.from) <= Date.parse(at) && Date.parse(at) < Date.parse(mine.until);

/* The answer ------------------------------------------------------------------------------------------------------ */

const ALL_KINDS = ['climate', 'water', 'charging'] as const;

const page = <P extends string, K extends string, R extends z.ZodType>(
  part: P,
  key: K,
  row: R,
  kinds: readonly WorkflowKind[] = ALL_KINDS,
) =>
  z
    .strictObject({
      part: z.literal(part),
      kind: WorkflowKind,
      revision: WorkflowRevision,
      checked: Timestamp,
      ...({ [key]: z.array(row).max(WORKFLOW_STATUS_PAGE_MAX) } as Record<K, z.ZodArray<R>>),
      next: Cursor.nullable(),
    })
    .refine((p) => kinds.includes((p as { readonly kind: WorkflowKind }).kind), 'a part of its family')
    .refine(fitsHomePage);

const Counts = z.strictObject({
  gaps: Count,
  staleInputs: Count,
  activeInterlocks: Count,
  holds: Count,
  /** Water: faults latched; charging: chargers whose feedback was lost or that report a fault. */
  faults: Count,
  /** Water: runs waiting and under way; charging: chargers charging. Simulated, every one. */
  queued: Count,
  running: Count,
});

export const WorkflowsSummary = z
  .strictObject({
    part: z.literal('summary'),
    kind: WorkflowKind,
    revision: WorkflowRevision,
    checked: Timestamp,
    setup: WorkflowSetupState,
    /** The digest of the saved setup, for the owner to review and switch on; null with nothing saved. */
    digest: WorkflowDigest.nullable(),
    live: WorkflowLive,
    /** The last step: it ran, was busy, found the box's checks failing, or was off. */
    step: z.strictObject({ at: Timestamp, outcome: z.enum(['ran', 'busy', 'invalid', 'off']) }).nullable(),
    feeds: z.array(WorkflowFeedGrant).max(2),
    counts: Counts,
    gaps: z.array(WorkflowGap).max(WORKFLOW_SUMMARY_GAPS_MAX),
    /**
     * Every configured item of the saved setup a grant can open, idle or not. Absent from a Home box that doesn't list
     * them: an app then offers a member no item's controls.
     */
    controlItems: z.array(WorkflowControlItem).max(WORKFLOW_CONTROL_ITEMS_MAX.climate).optional(),
  })
  .refine((s) => unique(s.feeds.map((f) => f.feed)), 'each feed once')
  .refine(
    (s) => s.feeds.every((f) => (WORKFLOW_FEEDS[s.kind] as readonly string[]).includes(f.feed)),
    'feeds it reads',
  )
  .refine((s) => s.gaps.length <= s.counts.gaps, 'counted gaps')
  .refine((s) => (s.setup === 'none') === (s.digest === null), 'a digest exactly when something is saved')
  .refine(
    (s) =>
      s.live.outstanding.length === 0 ||
      s.gaps.some((g) => g.gap === 'live_blocked') ||
      s.counts.gaps > s.gaps.length,
    'live effects are always a gap',
  )
  .refine(
    (s) => (s.controlItems?.length ?? 0) <= WORKFLOW_CONTROL_ITEMS_MAX[s.kind],
    'at most the items the family may have',
  )
  .refine(
    (s) => (s.setup !== 'none' && s.setup !== 'unreadable') || !s.controlItems?.length,
    'items only of a setup the box can read',
  )
  .refine((s) => unique((s.controlItems ?? []).map((i) => i.id)), 'each item once')
  .refine((s) => (s.controlItems ?? []).every((i) => itemIdOf(s.kind, i.id)), 'items of the family')
  .refine(
    (s) => s.kind === 'water' || (s.controlItems ?? []).every((i) => i.name === null),
    'only water’s zones have names',
  )
  .refine(
    (s) => (s.controlItems ?? []).every((i) => i.mine === null || opsOf(s.kind, i.mine.ops)),
    'operations of the family',
  )
  .refine(
    (s) => (s.controlItems ?? []).every((i) => i.mine === null || holdsAt(i.mine, s.checked)),
    'a grant only while it opens',
  )
  .refine(fitsHomePage);
export type WorkflowsSummary = z.infer<typeof WorkflowsSummary>;

export const WorkflowsOutput = z.discriminatedUnion('part', [
  WorkflowsSummary,
  page('gaps', 'gaps', WorkflowGap),
  page('inputs', 'inputs', WorkflowInputRow),
  page('interlocks', 'interlocks', WorkflowInterlockRow),
  page('holds', 'holds', WorkflowHoldRow),
  page('rehearsal', 'records', WorkflowRehearsalRow),
  page('zones', 'zones', ClimateZoneRow, ['climate']),
  page('equipment', 'equipment', ClimateEquipmentRow, ['climate']),
  page('circuits', 'circuits', ClimateCircuitRow, ['climate']),
  page('comfort', 'comfort', ClimateComfortRow, ['climate']),
  page('owners', 'owners', ClimateOwnerRow, ['climate']),
  page('compare', 'compare', ClimateCompareRow, ['climate']),
  page('queue', 'queue', WaterQueueRow, ['water']),
  page('runs', 'runs', WaterRunRow, ['water']),
  page('faults', 'faults', WaterFaultRow, ['water']),
  page('history', 'history', WaterHistoryRow, ['water']),
  page('garden', 'garden', WaterZoneRow, ['water']),
  page('plan', 'plan', WaterPlanRow, ['water']),
  page('chargers', 'chargers', ChargerRow, ['charging']),
  page('supplies', 'supplies', ChargingSupplyRow, ['charging']),
]);
export type WorkflowsOutput = z.infer<typeof WorkflowsOutput>;

/** Whether an answer is of the family and part asked: an app shows nothing else. */
export function workflowsAnswerFits(input: WorkflowsInput, output: WorkflowsOutput): boolean {
  return input.kind === output.kind && input.part === output.part;
}
