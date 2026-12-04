/**
 * Whombat House step D2 domain model: translating Home Assistant automations, scripts, scenes, and
 * helpers into Whombat's house automation model, proposing what can move, bringing the owner's picks
 * over, and switching off the Home Assistant originals once their replacements are on.
 *
 * Pure Zod schemas shared by the server, web app, and phone app. Language-neutral: all badges,
 * reasons, changes, and plain-words summary nodes are structured data phrased by the apps in EN/NL.
 */
import { z } from 'zod';
import {
  HOUSE_ALLOWLIST_REFUSAL_CODES,
  type HouseAllowlistRefusalCode,
} from '../house/automations/allowlist.js';
import {
  HouseAutomationProgram,
  HouseHelperDefinition,
  HouseHelperOperation,
  HouseHelperState,
  HouseHelperTimerStatus,
  HouseSceneDefinition,
  HouseSequenceDefinition,
} from '../house/automations/model.js';
import { ConnectionId, HouseDeviceId, HouseId, HouseSourceId } from '../ids.js';
import { Count, Cursor, Timestamp } from './common.js';
import { HouseActionCommand } from './house.js';
import { HouseInventoryHelperKind, HouseInventoryMissingPart } from './house-inventory.js';

// ---------------------------------------------------------------------------------------------------------------
// Enums & structured codes
// ---------------------------------------------------------------------------------------------------------------

export const HOUSE_HA_ITEM_KINDS = ['automation', 'script', 'scene', 'helper'] as const;
export const HouseHaItemKind = z.enum(HOUSE_HA_ITEM_KINDS);
export type HouseHaItemKind = z.infer<typeof HouseHaItemKind>;

export const HOUSE_HA_PROPOSAL_STATUSES = ['can_move', 'can_move_with_changes', 'stays_in_ha'] as const;
export const HouseHaProposalStatus = z.enum(HOUSE_HA_PROPOSAL_STATUSES);
export type HouseHaProposalStatus = z.infer<typeof HouseHaProposalStatus>;

export const HOUSE_HA_STATUS_FILTERS = [
  'all',
  'can_move',
  'can_move_with_changes',
  'stays_in_ha',
  'imported',
  'both_on',
] as const;
export const HouseHaStatusFilter = z.enum(HOUSE_HA_STATUS_FILTERS);
export type HouseHaStatusFilter = z.infer<typeof HouseHaStatusFilter>;

export const HOUSE_HA_KIND_FILTERS = ['all', 'automation', 'script', 'scene', 'helper'] as const;
export const HouseHaKindFilter = z.enum(HOUSE_HA_KIND_FILTERS);
export type HouseHaKindFilter = z.infer<typeof HouseHaKindFilter>;

export const HOUSE_HA_REASON_CODES = [
  'config_unreadable',
  'blueprint_not_expandable',
  'empty_triggers',
  'empty_actions',
  'too_many_triggers',
  'too_many_conditions',
  'too_many_steps',
  'condition_depth_exceeded',
  'unmapped_entity',
  'unmapped_device',
  'unmapped_area',
  'unmapped_person',
  'unknown_registry_entry',
  'unsupported_trigger',
  'wildcard_state_trigger',
  'dynamic_time_trigger',
  'sub_minute_time_pattern',
  'dynamic_numeric_threshold',
  'non_home_zone',
  'unsupported_event_trigger',
  'button_press_not_brought_over',
  'unsupported_device_trigger',
  'unsupported_attribute',
  'unsupported_condition',
  'unsupported_condition_trigger_id',
  'unsupported_device_condition',
  'unsupported_action',
  'unsupported_action_choose',
  'choose_option_empty',
  'choose_option_unreadable',
  'unsupported_action_if_else',
  'unsupported_action_repeat',
  'unsupported_action_wait_for_trigger',
  'unsupported_action_wait_template',
  'unsupported_action_stop',
  'unsupported_action_variables',
  'unsupported_action_event',
  'unsupported_action_parallel_with_wait',
  'mid_sequence_condition',
  'script_start_waits',
  'script_start_can_stop',
  'unsupported_service',
  'unsupported_service_option',
  'media_play_media_not_brought_over',
  'unsupported_media_source',
  'wildcard_target_all',
  'unsupported_template',
  'duration_out_of_range',
  'sun_offset_out_of_range',
  'allowlist_refused',
  'dependency_stays_in_ha',
  'helper_select_multi_option',
  'unsupported_helper_kind',
  'invalid_helper_bounds',
  'scene_empty',
  'scene_unsupported_state',
  'scene_model_unsupported',
  'scene_locks_not_allowed',
  'validation_failed',
] as const;
export const HouseHaReasonCode = z.enum(HOUSE_HA_REASON_CODES);
export type HouseHaReasonCode = z.infer<typeof HouseHaReasonCode>;

export const HouseAllowlistRefusalCodeSchema = z.enum(HOUSE_ALLOWLIST_REFUSAL_CODES);

export const HouseHaReason = z.object({
  code: HouseHaReasonCode,
  allowlistCode: HouseAllowlistRefusalCodeSchema.optional(),
  entityId: z.string().max(256).optional(),
  /**
   * The House device a safety refusal is about, so the owner can place it in a room or mark it right where the
   * reason shows, and the automation is checked again.
   */
  deviceId: HouseDeviceId.optional(),
  targetName: z.string().max(160).optional(),
  service: z.string().max(160).optional(),
  platform: z.string().max(80).optional(),
  blueprintPath: z.string().max(256).optional(),
  detail: z.string().max(240).optional(),
});
export type HouseHaReason = z.infer<typeof HouseHaReason>;

export const HOUSE_HA_CHANGE_CODES = [
  'mode_simplified',
  'presence_uses_whombat_sharing',
  'notify_routed_to_house_alerts',
  'time_seconds_rounded',
  'delay_rounded',
  'light_transition_omitted',
  'single_branch_flattened',
  'repeat_unrolled',
  'parallel_serialized',
  'area_target_expanded',
  'floor_target_expanded',
  'label_target_expanded',
  'input_select_to_mode',
  'unavailable_guard_built_in',
  'comparison_boundary_strict',
  'helper_current_value_clamped',
  'helper_min_length_lowered',
  'timer_idle_mapped_to_finished',
  'scene_attribute_omitted',
  'scene_locks_to_steps',
  'ha_turns_it_back_on',
  'ha_starts_it_off',
  'helper_copied',
  'script_started_in_line',
  'brightness_rounded',
  'notify_detail_omitted',
  'repeat_rounds_limited',
  'wait_limited_to_a_day',
] as const;
export const HouseHaChangeCode = z.enum(HOUSE_HA_CHANGE_CODES);
export type HouseHaChangeCode = z.infer<typeof HouseHaChangeCode>;

export const HouseHaChange = z.object({
  code: HouseHaChangeCode,
  entityId: z.string().max(256).optional(),
  targetName: z.string().max(160).optional(),
  from: z.string().max(120).optional(),
  to: z.string().max(120).optional(),
  count: z.number().int().min(0).optional(),
  /** Names a change is about beyond its target, such as what in Home Assistant keeps using a copied helper. */
  names: z.array(z.string().max(160)).max(12).optional(),
});
export type HouseHaChange = z.infer<typeof HouseHaChange>;

// ---------------------------------------------------------------------------------------------------------------
// Language-neutral plain-words breakdown (triggers, conditions, steps, helpers, scenes)
// ---------------------------------------------------------------------------------------------------------------

export const HouseHaSummaryTrigger = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('state'),
    triggerId: z.string().max(64).optional(),
    targetName: z.string().max(160),
    to: z.string().max(64),
    from: z.string().max(64).optional(),
    forSeconds: z.number().int().positive().optional(),
  }),
  z.object({
    kind: z.literal('numeric'),
    triggerId: z.string().max(64).optional(),
    targetName: z.string().max(160),
    above: z.number().optional(),
    below: z.number().optional(),
    forSeconds: z.number().int().positive().optional(),
  }),
  z.object({
    kind: z.literal('sun'),
    triggerId: z.string().max(64).optional(),
    event: z.enum(['sunrise', 'sunset']),
    offsetMinutes: z.number().int(),
  }),
  z.object({
    kind: z.literal('schedule'),
    triggerId: z.string().max(64).optional(),
    scheduleKind: z.enum(['cron', 'interval']),
    expr: z.string().max(120).optional(),
    everyMinutes: z.number().int().positive().optional(),
  }),
  z.object({
    kind: z.literal('event'),
    triggerId: z.string().max(64).optional(),
    targetName: z.string().max(160),
    eventKind: z.string().max(64).optional(),
  }),
  z.object({
    kind: z.literal('presence'),
    triggerId: z.string().max(64).optional(),
    event: z.enum(['arrives', 'leaves', 'everyone_away', 'first_home']),
    personName: z.string().max(120).optional(),
    forSeconds: z.number().int().positive().optional(),
  }),
  z.object({
    kind: z.literal('helper'),
    triggerId: z.string().max(64).optional(),
    helperName: z.string().max(160),
    change: z.enum(['mode', 'numeric', 'timer', 'select', 'text', 'datetime', 'datetime_at', 'schedule']),
    to: z.boolean().optional(),
    toText: z.string().max(255).optional(),
    equals: z.number().optional(),
    above: z.number().optional(),
    below: z.number().optional(),
    event: z.enum(['started', 'finished', 'cancelled', 'paused', 'resumed']).optional(),
    days: z.array(z.number().int().min(0).max(6)).optional(),
    forSeconds: z.number().int().positive().optional(),
  }),
]);
export type HouseHaSummaryTrigger = z.infer<typeof HouseHaSummaryTrigger>;

const HouseHaSummaryConditionBase = [
  z.object({
    kind: z.literal('state'),
    targetName: z.string().max(160),
    values: z.array(z.string().max(64)).max(16),
    negated: z.boolean().optional(),
  }),
  z.object({
    kind: z.literal('numeric'),
    targetName: z.string().max(160),
    above: z.number().optional(),
    below: z.number().optional(),
    negated: z.boolean().optional(),
  }),
  z.object({
    kind: z.literal('presence'),
    match: z.enum(['person_home', 'person_away', 'anyone_home', 'everyone_away']),
    personName: z.string().max(120).optional(),
  }),
  z.object({
    kind: z.literal('time'),
    after: z.string().max(16).optional(),
    before: z.string().max(16).optional(),
    afterHelperName: z.string().max(160).optional(),
    beforeHelperName: z.string().max(160).optional(),
    days: z.array(z.number().int().min(0).max(6)).optional(),
    months: z.array(z.number().int().min(1).max(12)).optional(),
    negated: z.boolean().optional(),
  }),
  z.object({
    kind: z.literal('sun'),
    is: z.enum(['day', 'night']).optional(),
    after: z.enum(['sunrise', 'sunset']).optional(),
    afterOffsetMinutes: z.number().int().optional(),
    before: z.enum(['sunrise', 'sunset']).optional(),
    beforeOffsetMinutes: z.number().int().optional(),
  }),
  z.object({
    kind: z.literal('helper'),
    helperName: z.string().max(160),
    check: z.enum(['mode', 'number', 'timer', 'select', 'text', 'datetime', 'schedule']),
    is: z.boolean().optional(),
    equals: z.number().optional(),
    above: z.number().optional(),
    below: z.number().optional(),
    status: HouseHelperTimerStatus.optional(),
    values: z.array(z.string().max(255)).max(16).optional(),
    negated: z.boolean().optional(),
    relation: z.enum(['after', 'before']).optional(),
  }),
  /** The run's latest wait ran out of time (`negated`: what it waited for came). */
  z.object({
    kind: z.literal('wait_timed_out'),
    negated: z.boolean().optional(),
  }),
  /** Which starting trigger fired the run (`negated`: started by a different trigger). */
  z.object({
    kind: z.literal('trigger'),
    ids: z.array(z.string().max(64)).min(1).max(16),
    negated: z.boolean().optional(),
  }),
] as const;

export const HouseHaSummaryConditionLeaf = z.discriminatedUnion('kind', [
  ...HouseHaSummaryConditionBase,
  z.object({
    kind: z.literal('logic'),
    operator: z.enum(['all', 'any', 'not']),
    count: z.number().int().min(1),
  }),
]);
export type HouseHaSummaryConditionLeaf = z.infer<typeof HouseHaSummaryConditionLeaf>;

export const HouseHaSummaryCondition = z.discriminatedUnion('kind', [
  ...HouseHaSummaryConditionBase,
  z.object({
    kind: z.literal('logic'),
    operator: z.enum(['all', 'any', 'not']),
    count: z.number().int().min(1),
    /** Checks inside an `any` (`or`) group when they fit, so apps list each check instead of only a count. */
    checks: z.array(HouseHaSummaryConditionLeaf).min(1).max(16).optional(),
  }),
]);
export type HouseHaSummaryCondition = z.infer<typeof HouseHaSummaryCondition>;

/** How far inside branches and loops a step sits (absent at the top); the apps indent by it. */
const SummaryDepth = z.number().int().min(0).max(8).optional();
const SummaryChecks = z.array(HouseHaSummaryCondition).max(32);

/**
 * One line of what an automation does, in order. Branches and loops are a head line (`branch`, `otherwise`,
 * `repeat`) followed by their steps one `depth` deeper.
 */
/** Structured part of a summarized alert message so apps phrase `trigger_device` in the viewer's language. */
export const HouseHaSummaryNotifyPart = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('text'), text: z.string().max(240) }),
  z.object({
    kind: z.literal('trigger_device'),
    field: z.enum(['name', 'room', 'name_and_room']),
  }),
]);
export type HouseHaSummaryNotifyPart = z.infer<typeof HouseHaSummaryNotifyPart>;

export const HouseHaSummaryStep = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('capability'),
    depth: SummaryDepth,
    targetName: z.string().max(160),
    command: HouseActionCommand,
    durationSeconds: z.number().int().positive().optional(),
  }),
  z.object({
    kind: z.literal('scene'),
    depth: SummaryDepth,
    sceneName: z.string().max(160),
  }),
  z.object({
    kind: z.literal('sequence'),
    depth: SummaryDepth,
    sequenceName: z.string().max(160),
  }),
  z.object({
    kind: z.literal('helper'),
    depth: SummaryDepth,
    helperName: z.string().max(160),
    operation: HouseHelperOperation,
  }),
  z.object({
    kind: z.literal('wait'),
    depth: SummaryDepth,
    seconds: z.number().int().positive(),
  }),
  z.object({
    kind: z.literal('notify'),
    depth: SummaryDepth,
    title: z.string().max(120).optional(),
    message: z.string().max(240),
    parts: z.array(HouseHaSummaryNotifyPart).max(24).optional(),
  }),
  /** “Only go on if …”: the run (or the script it is in) ends quietly here when a check doesn't hold. */
  z.object({
    kind: z.literal('condition'),
    depth: SummaryDepth,
    conditions: SummaryChecks,
  }),
  /** Waits up to `timeoutSeconds` for one of `triggers` or for `condition` to hold. */
  z.object({
    kind: z.literal('wait_for'),
    depth: SummaryDepth,
    triggers: z.array(HouseHaSummaryTrigger).max(16).default([]),
    condition: HouseHaSummaryCondition.optional(),
    timeoutSeconds: z.number().int().positive(),
    continueOnTimeout: z.boolean(),
  }),
  /** The head of an `if`'s path or a `choose` option (`first` false: the ones after the first). */
  z.object({
    kind: z.literal('branch'),
    depth: SummaryDepth,
    first: z.boolean(),
    conditions: SummaryChecks,
  }),
  /** The head of an `if`'s `else` or a `choose` default. */
  z.object({
    kind: z.literal('otherwise'),
    depth: SummaryDepth,
  }),
  /** The head of a loop: a count, or the check it repeats `while` or `until`. */
  z.object({
    kind: z.literal('repeat'),
    depth: SummaryDepth,
    count: z.number().int().positive().optional(),
    while: SummaryChecks.optional(),
    until: SummaryChecks.optional(),
  }),
]);
export type HouseHaSummaryStep = z.infer<typeof HouseHaSummaryStep>;

/** A helper's value when it was read, as data the apps phrase (an `input_select` option keeps its own text). */
export const HouseHaHelperCurrent = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('mode'), on: z.boolean(), option: z.string().max(120).optional() }),
  z.object({ kind: z.literal('number'), value: z.number(), unit: z.string().max(32).optional() }),
  z.object({
    kind: z.literal('timer'),
    status: HouseHelperTimerStatus,
    durationSeconds: z.number().int().positive(),
  }),
  z.object({ kind: z.literal('select'), option: z.string().max(120) }),
  z.object({ kind: z.literal('text'), value: z.string().max(255) }),
  z.object({ kind: z.literal('datetime'), value: z.string().max(32).nullable() }),
  z.object({ kind: z.literal('schedule'), on: z.boolean(), blockCount: z.number().int().min(0) }),
  z.object({ kind: z.literal('state'), state: z.string().max(200) }),
]);
export type HouseHaHelperCurrent = z.infer<typeof HouseHaHelperCurrent>;

export const HouseHaPlainSummary = z.object({
  triggers: z.array(HouseHaSummaryTrigger).default([]),
  conditions: z.array(HouseHaSummaryCondition).default([]),
  steps: z.array(HouseHaSummaryStep).default([]),
  helperKind: z
    .enum(['mode', 'number', 'timer', 'select', 'text', 'datetime', 'schedule'])
    .nullable()
    .optional(),
  helperCurrent: HouseHaHelperCurrent.nullable().optional(),
  sceneActionCount: Count.optional(),
});
export type HouseHaPlainSummary = z.infer<typeof HouseHaPlainSummary>;

// ---------------------------------------------------------------------------------------------------------------
// Stored raw Home Assistant automation/script/scene/helper snapshot
// ---------------------------------------------------------------------------------------------------------------

export const RawHaStoredAutomation = z.object({
  entityId: z.string().min(1).max(256),
  /** Home Assistant's own config id (`config.id` or `attributes.id`), stored as provenance on import. */
  haAutomationId: z.string().max(256).nullable(),
  alias: z.string().min(1).max(160),
  enabled: z.boolean(),
  configReadable: z.boolean(),
  config: z.record(z.string(), z.unknown()).nullable(),
});
export type RawHaStoredAutomation = z.infer<typeof RawHaStoredAutomation>;

export const RawHaStoredScript = z.object({
  entityId: z.string().min(1).max(256),
  alias: z.string().min(1).max(160),
  configReadable: z.boolean(),
  config: z.record(z.string(), z.unknown()).nullable(),
});
export type RawHaStoredScript = z.infer<typeof RawHaStoredScript>;

export const RawHaStoredScene = z.object({
  entityId: z.string().min(1).max(256),
  haSceneId: z.string().max(256).nullable(),
  name: z.string().min(1).max(160),
  configReadable: z.boolean(),
  stateEntityIds: z.array(z.string().min(1).max(256)).default([]),
  config: z.record(z.string(), z.unknown()).nullable(),
});
export type RawHaStoredScene = z.infer<typeof RawHaStoredScene>;

export const RawHaStoredHelper = z.object({
  entityId: z.string().min(1).max(256),
  entryId: z.string().max(256).nullable(),
  kind: HouseInventoryHelperKind,
  name: z.string().min(1).max(160),
  state: z.string().max(200).nullable(),
  attributes: z.record(z.string(), z.unknown()).default({}),
});
export type RawHaStoredHelper = z.infer<typeof RawHaStoredHelper>;

export const HouseHaMigrationSnapshot = z.object({
  haVersion: z.string().max(64).nullable(),
  readWithAdminToken: z.boolean(),
  missingParts: z.array(HouseInventoryMissingPart),
  automations: z.array(RawHaStoredAutomation),
  scripts: z.array(RawHaStoredScript),
  scenes: z.array(RawHaStoredScene),
  helpers: z.array(RawHaStoredHelper),
  areaNames: z.record(z.string(), z.string()).default({}),
  areaFloorIds: z.record(z.string(), z.string()).default({}),
  areaLabels: z.record(z.string(), z.array(z.string())).default({}),
  entityNames: z.record(z.string(), z.string()).default({}),
  entityAreaIds: z.record(z.string(), z.string()).default({}),
  entityLabels: z.record(z.string(), z.array(z.string())).default({}),
  deviceLabels: z.record(z.string(), z.array(z.string())).default({}),
  /**
   * Entity registry id -> entity id. Automations made in Home Assistant's editor name a device's entity by its
   * registry id, so a device trigger, condition or action is resolved through this map (never guessed).
   */
  entityRegistryIds: z.record(z.string(), z.string()).default({}),
});
export type HouseHaMigrationSnapshot = z.infer<typeof HouseHaMigrationSnapshot>;

// ---------------------------------------------------------------------------------------------------------------
// Proposal views, import state, and counts
// ---------------------------------------------------------------------------------------------------------------

export const HouseHaImportRecord = z.object({
  whombatId: z.string().min(1).max(80),
  itemKind: HouseHaItemKind,
  haEntityId: z.string().min(1).max(256),
  haSourceId: z.string().max(256).nullable(),
  name: z.string().min(1).max(160),
  enabled: z.boolean(),
  revision: z.number().int().min(1),
  haStillEnabled: z.boolean(),
  bothOn: z.boolean(),
  bothOnSince: Timestamp.nullable(),
  haSwitchedOffAt: Timestamp.nullable(),
  importedAt: Timestamp,
  updatedAt: Timestamp,
});
export type HouseHaImportRecord = z.infer<typeof HouseHaImportRecord>;

export const HouseHaDependencyRef = z.object({
  kind: HouseHaItemKind,
  haEntityId: z.string().min(1).max(256),
  name: z.string().min(1).max(160),
  status: HouseHaProposalStatus,
  imported: z.boolean(),
});
export type HouseHaDependencyRef = z.infer<typeof HouseHaDependencyRef>;

export const HouseHaProposalItemSummary = z.object({
  kind: HouseHaItemKind,
  haEntityId: z.string().min(1).max(256),
  haSourceId: z.string().max(256).nullable(),
  name: z.string().min(1).max(160),
  haEnabled: z.boolean().nullable(),
  status: HouseHaProposalStatus,
  changeCount: Count,
  reasonCount: Count,
  topReasonCode: HouseHaReasonCode.nullable(),
  topAllowlistCode: HouseAllowlistRefusalCodeSchema.nullable(),
  summary: HouseHaPlainSummary,
  dependencies: z.array(HouseHaDependencyRef),
  imported: HouseHaImportRecord.nullable(),
});
export type HouseHaProposalItemSummary = z.infer<typeof HouseHaProposalItemSummary>;

export const HouseHaProposalItemDetail = HouseHaProposalItemSummary.extend({
  configReadable: z.boolean(),
  sourceMode: z.string().max(40).nullable(),
  changes: z.array(HouseHaChange),
  reasons: z.array(HouseHaReason),
  program: HouseAutomationProgram.nullable(),
  sequence: HouseSequenceDefinition.nullable(),
  helper: z
    .object({
      definition: HouseHelperDefinition,
      initialState: HouseHelperState,
      selectOptionMap: z
        .object({ off: z.string(), on: z.string(), first: z.string().optional() })
        .nullable()
        .optional(),
    })
    .nullable(),
  scene: HouseSceneDefinition.nullable(),
  /** True when the house scene model on this runtime stores imported scenes in migration storage pending scenes wiring. */
  scenePendingRuntimeWiring: z.boolean().optional(),
});
export type HouseHaProposalItemDetail = z.infer<typeof HouseHaProposalItemDetail>;

export const HouseHaProposalCounts = z.object({
  canMove: Count,
  canMoveWithChanges: Count,
  staysInHa: Count,
  imported: Count,
  enabled: Count,
  bothOn: Count,
  total: Count,
});
export type HouseHaProposalCounts = z.infer<typeof HouseHaProposalCounts>;

export const HouseHaProposalSummaryCounts = z.object({
  overall: HouseHaProposalCounts,
  automations: HouseHaProposalCounts,
  scripts: HouseHaProposalCounts,
  scenes: HouseHaProposalCounts,
  helpers: HouseHaProposalCounts,
});
export type HouseHaProposalSummaryCounts = z.infer<typeof HouseHaProposalSummaryCounts>;

export const HouseHaSourceInfo = z.object({
  sourceId: HouseSourceId,
  name: z.string().min(1).max(120),
  connectionId: ConnectionId.nullable(),
  haWritable: z.boolean(),
  readAt: Timestamp.nullable(),
  hasAdminToken: z.boolean(),
  adminTokenExpiresAt: Timestamp.nullable(),
});
export type HouseHaSourceInfo = z.infer<typeof HouseHaSourceInfo>;

/**
 * A Home Assistant alarm panel on the source (Alarmo, `manual`, a panel's integration), and whether the owner said
 * Whombat's alarm stands in for it: brought-over automations that use it then use Whombat's alarm.
 */
export const HouseHaAlarmPanel = z.object({
  entityId: z.string().min(1).max(255),
  name: z.string().min(1).max(120),
  usesWhombatAlarm: z.boolean(),
});
export type HouseHaAlarmPanel = z.infer<typeof HouseHaAlarmPanel>;

export const HouseHaAutomationsReadResponse = z.object({
  houseId: HouseId,
  sources: z.array(HouseHaSourceInfo),
  sourceId: HouseSourceId.nullable(),
  hasRead: z.boolean(),
  readAt: Timestamp.nullable(),
  haVersion: z.string().max(64).nullable(),
  readWithAdminToken: z.boolean(),
  hasAdminToken: z.boolean(),
  adminTokenExpiresAt: Timestamp.nullable(),
  missingParts: z.array(HouseInventoryMissingPart),
  counts: HouseHaProposalSummaryCounts.nullable(),
  items: z.array(HouseHaProposalItemSummary),
  nextCursor: Cursor.nullable(),
  total: Count,
  /** The source's alarm panels (from minor 82, `HOUSE_ALARM_MOVE_MINOR`). */
  alarmPanels: z.array(HouseHaAlarmPanel).max(16).optional(),
  /** Whombat's own alarm is set up and switched on, so a panel can move onto it (from minor 82). */
  whombatAlarmOn: z.boolean().optional(),
});
export type HouseHaAutomationsReadResponse = z.infer<typeof HouseHaAutomationsReadResponse>;

export const HouseHaAutomationDetailResponse = z.object({
  houseId: HouseId,
  sourceId: HouseSourceId,
  haWritable: z.boolean(),
  readAt: Timestamp.nullable(),
  readWithAdminToken: z.boolean(),
  hasAdminToken: z.boolean(),
  item: HouseHaProposalItemDetail,
});
export type HouseHaAutomationDetailResponse = z.infer<typeof HouseHaAutomationDetailResponse>;

export type { HouseAllowlistRefusalCode };
