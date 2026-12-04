/**
 * Safety allowlist and idempotency rules for house automations (docs/decisions/house.md,
 * docs/decisions/house-automations.md). Checked at save time and right before every action executes.
 * Sequence checks are memoised in O(V + E) and enforce the expanded-step ceiling.
 */
import type {
  HouseActionCommand,
  HouseCapabilityKind,
  HouseClimateLimits,
  HouseTempUnit,
} from '../../domain/house.js';
import type { HouseSceneId } from '../../ids.js';
import {
  houseClassOf,
  isOwnerOnlyHaDomain,
  READ_ONLY_ENGINES,
  reportsADoor,
  resolveClimateTarget,
} from '../classify.js';
import {
  type HouseAlarmStatus,
  type HouseAutomationCapabilityInfo,
  type HouseAutomationProgram,
  type HouseAutomationStep,
  type HouseBlockStep,
  type HouseHelperDefinition,
  type HouseHelperId,
  type HouseHelperOperation,
  type HouseSceneDefinition,
  type HouseSceneTargetAction,
  type HouseSequenceDefinition,
  type HouseSequenceId,
  isValidHelperDatetimeValue,
  MAX_EXPANDED_STEPS,
  MAX_SEQUENCE_DEPTH,
  nestedStepLists,
  SIREN_MAX_RUN_SECONDS,
} from './model.js';

export const HOUSE_ALLOWLIST_REFUSAL_CODES = [
  'capability_not_found',
  'read_only_capability',
  'owner_only_capability',
  'door_not_allowed',
  'unlock_not_allowed',
  'disarm_not_allowed',
  'needs_code',
  'switch_unmarked',
  'cover_unmarked',
  'button_not_allowed',
  'ha_scene_or_script_not_allowed',
  'valve_not_watering',
  'watering_limit_not_set',
  'watering_duration_required',
  'watering_duration_exceeds_limit',
  'siren_requires_alarm_trigger',
  'siren_alarm_not_armed',
  'siren_alarm_not_firing',
  'siren_duration_exceeds_limit',
  'siren_firing_limit_reached',
  'climate_mode_not_allowed',
  'climate_out_of_limits',
  'climate_out_of_range',
  'command_not_allowed',
  'scene_not_found',
  'scene_action_not_allowed',
  'sequence_not_found',
  'sequence_cycle',
  'sequence_depth_exceeded',
  'sequence_action_not_allowed',
  'expanded_steps_exceeded',
  'helper_not_found',
  'helper_action_mismatch',
  'helper_out_of_range',
  'foreign_step_unsupported',
  'foreign_house_action_refused',
] as const;
export type HouseAllowlistRefusalCode = (typeof HOUSE_ALLOWLIST_REFUSAL_CODES)[number];

export type HouseAllowlistResult =
  | {
      allowed: true;
      effectiveDurationSeconds?: number;
      deadlineKind?: 'watering' | 'siren';
      resolvedTemperature?: number;
    }
  | {
      allowed: false;
      code: HouseAllowlistRefusalCode;
      nestedCode?: HouseAllowlistRefusalCode;
      actionIndex?: number;
    };

export interface HouseAllowlistLookup {
  getCapability(deviceId: string, capabilityId: string): HouseAutomationCapabilityInfo | undefined;
  getScene?(sceneId: HouseSceneId): HouseSceneDefinition | undefined;
  getSequence?(sequenceId: HouseSequenceId): HouseSequenceDefinition | undefined;
  getHelper?(helperId: HouseHelperId): HouseHelperDefinition | undefined;
  houseClimateLimits?: HouseClimateLimits | null;
  houseTempUnit?: HouseTempUnit;
}

export interface HouseAllowlistCheckContext extends HouseAllowlistLookup {
  phase: 'save' | 'run';
  /** True only when every trigger of the enclosing automation is an alarm-firing trigger. */
  triggeredByAlarm?: boolean;
  /** Current live alarm state (required when `phase === 'run'` for sounding a siren). */
  alarmStatus?: HouseAlarmStatus | null;
  /** Current epoch ms (used to bound remaining siren time within the current alarm firing). */
  nowMs?: number;
}

const WATERING_VALVE_CLASSES: ReadonlySet<string> = new Set(['watering', 'irrigation']);

/**
 * Home Assistant bridge integrations whose `media_player.select_source` launches Android/Fire TV package ids
 * directly even when unlisted in `source_list`. (`androidtv_remote` launches apps via `play_media`, not
 * `select_source`, so it is excluded.)
 */
export const HA_BRIDGE_APP_ID_MEDIA_PLATFORMS: ReadonlySet<string> = new Set(['androidtv']);

/** Reverse-domain Android package name (`com.example.app`), two or more identifier segments. */
const ANDROID_APP_ID_RE = /^[a-z][a-z0-9_]*(?:\.[a-zA-Z][a-zA-Z0-9_]*)+$/;

/** True when `source` is a reverse-domain app id that a bridged Home Assistant integration launches via `select_source`. */
export function isHaBridgeMediaAppId(haPlatform: string | null | undefined, source: string): boolean {
  if (!haPlatform) return false;
  if (!HA_BRIDGE_APP_ID_MEDIA_PLATFORMS.has(haPlatform.trim().toLowerCase())) return false;
  return ANDROID_APP_ID_RE.test(source);
}

/**
 * Whether `source` is allowed on a media capability: listed in its `mediaSources`, or (for a player staying on the
 * Home Assistant bridge whose integration launches app ids) a reverse-domain package name.
 */
export function isAllowedMediaSource(
  cap: Pick<HouseAutomationCapabilityInfo, 'engine' | 'meta'>,
  source: string,
): boolean {
  if (cap.meta.mediaSources?.includes(source)) return true;
  return cap.engine === 'homeassistant' && isHaBridgeMediaAppId(cap.meta.haPlatform, source);
}

/** True when a capability represents a siren (explicit flag, Home Assistant siren domain, or siren class). */
export function isSirenCapability(cap: Pick<HouseAutomationCapabilityInfo, 'isSiren' | 'meta'>): boolean {
  if (cap.isSiren) return true;
  if (cap.meta.haDomain?.toLowerCase() === 'siren') return true;
  if (cap.meta.deviceClass?.toLowerCase() === 'siren') return true;
  return false;
}

/** True when a valve capability is explicitly marked as a watering/irrigation valve. */
export function isWateringValveCapability(
  cap: Pick<HouseAutomationCapabilityInfo, 'kind' | 'isWateringValve' | 'meta'>,
): boolean {
  if (cap.kind !== 'valve') return false;
  if (cap.isWateringValve === true) return true;
  const dc = cap.meta.deviceClass?.toLowerCase() ?? null;
  return Boolean(dc && WATERING_VALVE_CLASSES.has(dc));
}

/** True when a capability represents a Home Assistant scene or script (always refused for automations). */
export function isHaSceneOrScriptCapability(
  cap: Pick<HouseAutomationCapabilityInfo, 'kind' | 'meta'>,
): boolean {
  if (cap.kind === 'scene') return true;
  const domain = cap.meta.haDomain?.toLowerCase() ?? null;
  return domain === 'scene' || domain === 'script';
}

type ClassPart = Pick<
  HouseAutomationCapabilityInfo,
  | 'kind'
  | 'deviceClass'
  | 'ownerSetClass'
  | 'readOnly'
  | 'deviceName'
  | 'capabilityName'
  | 'roomName'
  | 'entityId'
  | 'meta'
>;

/** A capability's class by the one rule (`houseClassOf`), with every name that may hold a door word. */
function automationClassOf(cap: ClassPart) {
  return houseClassOf({
    kind: cap.kind,
    deviceClass: cap.deviceClass,
    ownerSetClass: cap.ownerSetClass,
    entityDeviceClass: cap.meta.deviceClass,
    doorKind: cap.meta.doorKind,
    isContact: cap.meta.isContact,
    haDomain: cap.meta.haDomain,
    entityCategory: cap.meta.entityCategory,
    readOnly: cap.readOnly,
    names: [cap.deviceName, cap.capabilityName, cap.roomName, cap.entityId],
  });
}

/** True when a capability is a door, gate, garage, or door pulse control (excludes locks and alarms). */
export function isDoorControlCapability(
  cap: ClassPart & Pick<HouseAutomationCapabilityInfo, 'actedWith'>,
): boolean {
  if (cap.kind === 'lock' || cap.kind === 'alarm') return false;
  if (cap.meta.doorKind === 'cover' || cap.meta.doorKind === 'pulse') return true;
  if (cap.actedWith === 'doors') return true;
  if (cap.ownerSetClass && cap.deviceClass === 'door') return true;
  // A cover of a door, gate or garage class stays a door for automations even if marked everyday.
  if (reportsADoor({ kind: cap.kind, entityDeviceClass: cap.meta.deviceClass })) return true;
  return (
    (cap.kind === 'switch' || cap.kind === 'cover' || cap.kind === 'button') &&
    automationClassOf(cap) === 'door'
  );
}

/**
 * Whether automations may use a switch or cover by themselves: it is everyday (every switch and cover nobody marked
 * is), in a room, and not a door, a siren, a setting or the owner's.
 */
function isEverydayControl(cap: HouseAutomationCapabilityInfo): boolean {
  if (isSirenCapability(cap)) return false;
  if (isDoorControlCapability(cap)) return false;
  if (isOwnerOnlyHaDomain(cap.meta.haDomain)) return false;
  if (cap.placement === 'unplaced' || cap.placement === 'technical') return false;
  if (cap.actedWith !== 'use') return false;
  return automationClassOf(cap) === 'everyday';
}

/** True when a switch capability is everyday and not a door, siren, setting or the owner's. */
export function isEverydaySwitchCapability(cap: HouseAutomationCapabilityInfo): boolean {
  return cap.kind === 'switch' && isEverydayControl(cap);
}

/** True when a cover capability is everyday (a blind, a curtain, a window, any cover nobody marked), never a door. */
export function isEverydayCoverCapability(cap: HouseAutomationCapabilityInfo): boolean {
  return cap.kind === 'cover' && isEverydayControl(cap);
}

/** True when every trigger in the program is a state trigger on an `alarm` capability entering `triggered`. */
export function automationHasOnlyAlarmTriggers(
  program: Pick<HouseAutomationProgram, 'triggers'>,
  lookup: Pick<HouseAllowlistLookup, 'getCapability'>,
): boolean {
  if (program.triggers.length === 0) return false;
  for (const trigger of program.triggers) {
    if (trigger.kind !== 'state') return false;
    if (trigger.to.trim().toLowerCase() !== 'triggered') return false;
    const cap = lookup.getCapability(trigger.deviceId, trigger.capabilityId);
    if (cap?.kind !== 'alarm') return false;
  }
  return true;
}

/** Checks a single capability target + command against the house automation allowlist. */
export function checkCapabilityActionAllowed(
  input: {
    deviceId: string;
    capabilityId: string;
    command: HouseActionCommand;
    durationSeconds?: number;
  },
  ctx: HouseAllowlistCheckContext,
): HouseAllowlistResult {
  const { command, durationSeconds } = input;
  const cap = ctx.getCapability(input.deviceId, input.capabilityId);
  if (!cap) return { allowed: false, code: 'capability_not_found' };

  if (isHaSceneOrScriptCapability(cap) || command.kind === 'activate_scene') {
    return { allowed: false, code: 'ha_scene_or_script_not_allowed' };
  }

  if (
    cap.readOnly ||
    READ_ONLY_ENGINES.has(cap.engine) ||
    cap.kind === 'sensor' ||
    cap.kind === 'binary' ||
    cap.kind === 'energy' ||
    cap.kind === 'camera'
  ) {
    return { allowed: false, code: 'read_only_capability' };
  }

  // Locks: safe direction (lock) only; never unlock.
  if (cap.kind === 'lock') {
    if (command.kind === 'door' && command.command === 'unlock') {
      return { allowed: false, code: 'unlock_not_allowed' };
    }
    if (command.kind !== 'door' || command.command !== 'lock') {
      return { allowed: false, code: 'command_not_allowed' };
    }
    if (cap.meta.needsCode) return { allowed: false, code: 'needs_code' };
    if (cap.placement === 'unplaced' || (cap.ownerSetClass && cap.deviceClass === 'owner')) {
      return { allowed: false, code: 'owner_only_capability' };
    }
    return { allowed: true };
  }

  // Alarms: arm and disarm, as Home Assistant's automations do, so the owner's own can come over. Saving one that
  // disarms says so plainly, and the alarm's log names the automation that did it.
  if (cap.kind === 'alarm') {
    if (
      command.kind !== 'door' ||
      (command.command !== 'arm_home' &&
        command.command !== 'arm_away' &&
        command.command !== 'arm_night' &&
        command.command !== 'disarm')
    ) {
      return { allowed: false, code: 'command_not_allowed' };
    }
    if (cap.meta.needsCode) return { allowed: false, code: 'needs_code' };
    if (cap.placement === 'unplaced' || (cap.ownerSetClass && cap.deviceClass === 'owner')) {
      return { allowed: false, code: 'owner_only_capability' };
    }
    return { allowed: true };
  }

  // Sirens: allowed to sound only from alarm-triggered automations while armed & firing, <= 5 min per firing.
  if (isSirenCapability(cap)) {
    if (command.kind === 'turn_off') return { allowed: true };
    if (command.kind !== 'turn_on') return { allowed: false, code: 'command_not_allowed' };
    const requested = durationSeconds ?? SIREN_MAX_RUN_SECONDS;
    if (!Number.isInteger(requested) || requested <= 0 || requested > SIREN_MAX_RUN_SECONDS) {
      return { allowed: false, code: 'siren_duration_exceeds_limit' };
    }
    // Both save time AND run time require the enclosing automation to be alarm-triggered only.
    if (!ctx.triggeredByAlarm) {
      return { allowed: false, code: 'siren_requires_alarm_trigger' };
    }
    if (ctx.phase === 'save') {
      return { allowed: true, effectiveDurationSeconds: requested, deadlineKind: 'siren' };
    }
    if (!ctx.alarmStatus?.armed) return { allowed: false, code: 'siren_alarm_not_armed' };
    if (!ctx.alarmStatus.firing) return { allowed: false, code: 'siren_alarm_not_firing' };

    let effective = requested;
    if (ctx.alarmStatus.firingStartedAt != null && ctx.nowMs !== undefined) {
      const remainingMs = ctx.alarmStatus.firingStartedAt + SIREN_MAX_RUN_SECONDS * 1000 - ctx.nowMs;
      const remainingSeconds = Math.floor(remainingMs / 1000);
      if (remainingSeconds <= 0) {
        return { allowed: false, code: 'siren_firing_limit_reached' };
      }
      effective = Math.min(requested, remainingSeconds);
    }
    return { allowed: true, effectiveDurationSeconds: effective, deadlineKind: 'siren' };
  }

  if (isDoorControlCapability(cap) || command.kind === 'door') {
    return { allowed: false, code: 'door_not_allowed' };
  }

  if (cap.kind === 'button' || command.kind === 'press') {
    return { allowed: false, code: 'button_not_allowed' };
  }

  if (cap.kind === 'valve') {
    if (!isWateringValveCapability(cap)) return { allowed: false, code: 'valve_not_watering' };
    if (command.kind === 'turn_off') return { allowed: true };
    if (command.kind !== 'turn_on') return { allowed: false, code: 'command_not_allowed' };
    const limit = cap.wateringMaxRunSeconds;
    if (typeof limit !== 'number' || !Number.isFinite(limit) || limit <= 0) {
      return { allowed: false, code: 'watering_limit_not_set' };
    }
    if (typeof durationSeconds !== 'number' || !Number.isFinite(durationSeconds) || durationSeconds <= 0) {
      return { allowed: false, code: 'watering_duration_required' };
    }
    if (durationSeconds > limit) return { allowed: false, code: 'watering_duration_exceeds_limit' };
    return { allowed: true, effectiveDurationSeconds: durationSeconds, deadlineKind: 'watering' };
  }

  if (cap.kind === 'switch') {
    if (!isEverydaySwitchCapability(cap)) return { allowed: false, code: 'owner_only_capability' };
    if (command.kind !== 'turn_on' && command.kind !== 'turn_off' && command.kind !== 'toggle') {
      return { allowed: false, code: 'command_not_allowed' };
    }
    return { allowed: true };
  }

  if (cap.kind === 'cover') {
    if (!isEverydayCoverCapability(cap)) return { allowed: false, code: 'owner_only_capability' };
    if (
      command.kind !== 'set_cover' ||
      (command.position === undefined && command.tilt === undefined && command.command === undefined)
    ) {
      return { allowed: false, code: 'command_not_allowed' };
    }
    return { allowed: true };
  }

  if (
    isOwnerOnlyHaDomain(cap.meta.haDomain) ||
    cap.placement === 'unplaced' ||
    cap.placement === 'technical' ||
    (cap.ownerSetClass && cap.deviceClass === 'owner') ||
    cap.actedWith !== 'use'
  ) {
    return { allowed: false, code: 'owner_only_capability' };
  }

  if (cap.kind === 'climate') {
    if (command.kind === 'set_climate_mode') return { allowed: false, code: 'climate_mode_not_allowed' };
    if (command.kind !== 'set_temperature') return { allowed: false, code: 'command_not_allowed' };
    const houseUnit = ctx.houseTempUnit ?? 'C';
    const sourceUnit = cap.sourceTempUnit ?? houseUnit;
    const resolved = resolveClimateTarget({
      target: command.temperature,
      targetUnit: command.unit ?? houseUnit,
      sourceUnit,
      deviceMin: cap.meta.min,
      deviceMax: cap.meta.max,
      step: cap.meta.step,
      deviceLimits: cap.deviceClimateLimits ?? null,
      houseLimits: ctx.houseClimateLimits ?? null,
      isOwner: false,
    });
    if (!resolved.ok) {
      return {
        allowed: false,
        code: resolved.reason === 'member_limits' ? 'climate_out_of_limits' : 'climate_out_of_range',
      };
    }
    return { allowed: true, resolvedTemperature: resolved.temperature };
  }

  if (cap.kind === 'light') {
    if (
      command.kind !== 'turn_on' &&
      command.kind !== 'turn_off' &&
      command.kind !== 'toggle' &&
      command.kind !== 'set_brightness' &&
      command.kind !== 'set_color_temp' &&
      command.kind !== 'set_color'
    ) {
      return { allowed: false, code: 'command_not_allowed' };
    }
    return { allowed: true };
  }

  if (cap.kind === 'fan') {
    if (command.kind !== 'turn_on' && command.kind !== 'turn_off' && command.kind !== 'toggle') {
      return { allowed: false, code: 'command_not_allowed' };
    }
    return { allowed: true };
  }

  if (cap.kind === 'media') {
    if (
      command.kind !== 'turn_on' &&
      command.kind !== 'turn_off' &&
      command.kind !== 'toggle' &&
      command.kind !== 'set_media'
    ) {
      return { allowed: false, code: 'command_not_allowed' };
    }
    if (command.kind === 'set_media' && command.source !== undefined) {
      if (!isAllowedMediaSource(cap, command.source)) {
        return { allowed: false, code: 'command_not_allowed' };
      }
    }
    return { allowed: true };
  }

  return { allowed: false, code: 'command_not_allowed' };
}

function checkHelperOperationAllowed(
  helper: HouseHelperDefinition,
  operation: HouseHelperOperation,
): HouseAllowlistResult {
  if (helper.kind === 'mode') {
    return operation.op === 'mode_on' || operation.op === 'mode_off' || operation.op === 'mode_toggle'
      ? { allowed: true }
      : { allowed: false, code: 'helper_action_mismatch' };
  }
  if (helper.kind === 'number') {
    if (operation.op === 'number_set') {
      return operation.value < helper.min || operation.value > helper.max
        ? { allowed: false, code: 'helper_out_of_range' }
        : { allowed: true };
    }
    return operation.op === 'number_increment' ||
      operation.op === 'number_decrement' ||
      operation.op === 'number_reset'
      ? { allowed: true }
      : { allowed: false, code: 'helper_action_mismatch' };
  }
  if (helper.kind === 'timer') {
    return operation.op === 'timer_start' ||
      operation.op === 'timer_pause' ||
      operation.op === 'timer_resume' ||
      operation.op === 'timer_cancel' ||
      operation.op === 'timer_finish'
      ? { allowed: true }
      : { allowed: false, code: 'helper_action_mismatch' };
  }
  if (helper.kind === 'select') {
    if (operation.op === 'select_option') {
      const want = operation.option.trim().toLowerCase();
      return helper.options.some((o) => o.toLowerCase() === want)
        ? { allowed: true }
        : { allowed: false, code: 'helper_out_of_range' };
    }
    return operation.op === 'select_next' ||
      operation.op === 'select_previous' ||
      operation.op === 'select_first' ||
      operation.op === 'select_last'
      ? { allowed: true }
      : { allowed: false, code: 'helper_action_mismatch' };
  }
  if (helper.kind === 'text') {
    if (operation.op !== 'text_set') return { allowed: false, code: 'helper_action_mismatch' };
    return operation.value.length < helper.minLength || operation.value.length > helper.maxLength
      ? { allowed: false, code: 'helper_out_of_range' }
      : { allowed: true };
  }
  if (helper.kind === 'datetime') {
    if (operation.op !== 'datetime_set') return { allowed: false, code: 'helper_action_mismatch' };
    return isValidHelperDatetimeValue(helper.mode, operation.value)
      ? { allowed: true }
      : { allowed: false, code: 'helper_out_of_range' };
  }
  return { allowed: false, code: 'helper_action_mismatch' };
}

/** Checks every action of a Whombat scene against the allowlist. */
export function checkSceneAllowed(
  scene: HouseSceneDefinition,
  ctx: HouseAllowlistCheckContext,
): HouseAllowlistResult {
  for (let i = 0; i < scene.actions.length; i++) {
    const target = scene.actions[i] as HouseSceneTargetAction;
    const res = checkCapabilityActionAllowed(target, ctx);
    if (!res.allowed) {
      return { allowed: false, code: 'scene_action_not_allowed', nestedCode: res.code, actionIndex: i };
    }
  }
  return { allowed: true };
}

type SeqMemoEntry =
  | { allowed: true; expandedSteps: number; maxSubDepth: number }
  | { allowed: false; result: Extract<HouseAllowlistResult, { allowed: false }> };

function checkSequenceMemoised(
  seqId: HouseSequenceId,
  ctx: HouseAllowlistCheckContext,
  visiting: Set<HouseSequenceId>,
  memo: Map<HouseSequenceId, SeqMemoEntry>,
): SeqMemoEntry {
  if (visiting.has(seqId)) {
    return { allowed: false, result: { allowed: false, code: 'sequence_cycle' } };
  }
  const cached = memo.get(seqId);
  if (cached) return cached;

  const seq = ctx.getSequence?.(seqId);
  if (!seq) {
    return { allowed: false, result: { allowed: false, code: 'sequence_not_found' } };
  }

  visiting.add(seqId);
  let totalSteps = 0;
  let maxSubDepth = 0;

  for (let i = 0; i < seq.steps.length; i++) {
    const step = seq.steps[i] as HouseAutomationStep;
    const res = checkStepMemoised(step, ctx, visiting, memo, visiting.size);
    if (!res.allowed) {
      visiting.delete(seqId);
      const failure: SeqMemoEntry = {
        allowed: false,
        result:
          res.code === 'sequence_cycle' ||
          res.code === 'sequence_depth_exceeded' ||
          res.code === 'expanded_steps_exceeded'
            ? res
            : {
                allowed: false,
                code: 'sequence_action_not_allowed',
                nestedCode: res.nestedCode ?? res.code,
                actionIndex: i,
              },
      };
      if (failure.result.code !== 'sequence_cycle') memo.set(seqId, failure);
      return failure;
    }
    totalSteps = Math.min(MAX_EXPANDED_STEPS + 1, totalSteps + res.expandedSteps);
    if (res.subDepth > maxSubDepth) maxSubDepth = res.subDepth;
    if (totalSteps > MAX_EXPANDED_STEPS) {
      visiting.delete(seqId);
      const fail: SeqMemoEntry = {
        allowed: false,
        result: { allowed: false, code: 'expanded_steps_exceeded' },
      };
      memo.set(seqId, fail);
      return fail;
    }
  }

  visiting.delete(seqId);
  const ok: SeqMemoEntry = { allowed: true, expandedSteps: totalSteps, maxSubDepth };
  memo.set(seqId, ok);
  return ok;
}

type StepCheck =
  | ({ allowed: true; expandedSteps: number; subDepth: number } & Extract<
      HouseAllowlistResult,
      { allowed: true }
    >)
  | Extract<HouseAllowlistResult, { allowed: false }>;

/**
 * Checks every step inside a branch or loop as if it stood at the top: a branch that could unlock is refused with
 * the same code as an unlock step. A `count` repeat counts its steps as often as it repeats.
 */
function checkBlockMemoised(
  step: HouseBlockStep,
  ctx: HouseAllowlistCheckContext,
  visiting: Set<HouseSequenceId>,
  memo: Map<HouseSequenceId, SeqMemoEntry>,
  currentDepth: number,
): StepCheck {
  if (currentDepth + 1 > MAX_SEQUENCE_DEPTH) return { allowed: false, code: 'sequence_depth_exceeded' };
  let inner = 0;
  let subDepth = 1;
  for (const list of nestedStepLists(step)) {
    for (const child of list.steps) {
      const res = checkStepMemoised(child, ctx, visiting, memo, currentDepth + 1);
      // The index a scene gives names its own action; the caller names the step this block is.
      if (!res.allowed) return { ...res, actionIndex: undefined };
      inner = Math.min(MAX_EXPANDED_STEPS + 1, inner + res.expandedSteps);
      if (res.subDepth + 1 > subDepth) subDepth = res.subDepth + 1;
    }
  }
  const rounds = step.kind === 'repeat' && step.count !== undefined ? step.count : 1;
  const expandedSteps = Math.min(MAX_EXPANDED_STEPS + 1, 1 + inner * rounds);
  return { allowed: true, expandedSteps, subDepth };
}

function checkStepMemoised(
  step: HouseAutomationStep,
  ctx: HouseAllowlistCheckContext,
  visiting: Set<HouseSequenceId>,
  memo: Map<HouseSequenceId, SeqMemoEntry>,
  currentDepth: number,
): StepCheck {
  switch (step.kind) {
    case 'capability': {
      const res = checkCapabilityActionAllowed(step, ctx);
      return res.allowed ? { ...res, expandedSteps: 1, subDepth: 0 } : res;
    }
    case 'scene': {
      const scene = ctx.getScene?.(step.sceneId);
      if (!scene) return { allowed: false, code: 'scene_not_found' };
      const res = checkSceneAllowed(scene, ctx);
      return res.allowed ? { ...res, expandedSteps: 1, subDepth: 0 } : res;
    }
    case 'helper': {
      const helper = ctx.getHelper?.(step.helperId);
      if (!helper) return { allowed: false, code: 'helper_not_found' };
      const res = checkHelperOperationAllowed(helper, step.operation);
      return res.allowed ? { ...res, expandedSteps: 1, subDepth: 0 } : res;
    }
    case 'notify': {
      if (step.parts) {
        for (const part of step.parts) {
          if (part.kind === 'reading') {
            if (!ctx.getCapability(part.deviceId, part.capabilityId)) {
              return { allowed: false, code: 'capability_not_found' };
            }
          } else if (part.kind === 'reading_helper') {
            if (!ctx.getHelper?.(part.helperId)) {
              return { allowed: false, code: 'helper_not_found' };
            }
          }
        }
      }
      return { allowed: true, expandedSteps: 1, subDepth: 0 };
    }
    case 'wait':
    case 'foreign':
    case 'condition':
    case 'wait_for':
      return { allowed: true, expandedSteps: 1, subDepth: 0 };
    case 'if':
    case 'choose':
    case 'repeat':
      return checkBlockMemoised(step, ctx, visiting, memo, currentDepth);
    case 'sequence': {
      if (visiting.has(step.sequenceId)) return { allowed: false, code: 'sequence_cycle' };
      if (currentDepth + 1 > MAX_SEQUENCE_DEPTH) return { allowed: false, code: 'sequence_depth_exceeded' };
      const sub = checkSequenceMemoised(step.sequenceId, ctx, visiting, memo);
      if (!sub.allowed) return sub.result;
      if (currentDepth + 1 + sub.maxSubDepth > MAX_SEQUENCE_DEPTH) {
        return { allowed: false, code: 'sequence_depth_exceeded' };
      }
      return { allowed: true, expandedSteps: sub.expandedSteps, subDepth: sub.maxSubDepth + 1 };
    }
  }
}

/** Checks a single house automation step against the allowlist (at save time or right before running). */
export function checkHouseAutomationAction(
  step: HouseAutomationStep,
  ctx: HouseAllowlistCheckContext,
): HouseAllowlistResult {
  const res = checkStepMemoised(step, ctx, new Set(), new Map(), 0);
  if (!res.allowed) return res;
  if (res.expandedSteps > MAX_EXPANDED_STEPS) return { allowed: false, code: 'expanded_steps_exceeded' };
  const { expandedSteps: _e, subDepth: _d, ...clean } = res;
  return clean;
}

/** Checks every step of a `HouseAutomationProgram` at save time, memoising sequences and capping expanded steps. */
export function checkHouseAutomationAllowed(
  program: HouseAutomationProgram,
  lookup: HouseAllowlistLookup,
): HouseAllowlistResult {
  const ctx: HouseAllowlistCheckContext = {
    ...lookup,
    phase: 'save',
    triggeredByAlarm: automationHasOnlyAlarmTriggers(program, lookup),
  };
  const memo = new Map<HouseSequenceId, SeqMemoEntry>();
  let totalSteps = 0;

  for (let i = 0; i < program.steps.length; i++) {
    const res = checkStepMemoised(program.steps[i] as HouseAutomationStep, ctx, new Set(), memo, 0);
    if (!res.allowed) {
      return { ...res, actionIndex: res.actionIndex ?? i };
    }
    totalSteps = Math.min(MAX_EXPANDED_STEPS + 1, totalSteps + res.expandedSteps);
    if (totalSteps > MAX_EXPANDED_STEPS) {
      return { allowed: false, code: 'expanded_steps_exceeded', actionIndex: i };
    }
  }
  return { allowed: true };
}

/** Checks every step of a named sequence at save time (standalone sequences are not alarm-triggered). */
export function checkHouseSequenceAllowed(
  sequence: HouseSequenceDefinition,
  lookup: HouseAllowlistLookup,
): HouseAllowlistResult {
  const ctx: HouseAllowlistCheckContext = {
    ...lookup,
    phase: 'save',
    triggeredByAlarm: false,
  };
  const memo = new Map<HouseSequenceId, SeqMemoEntry>();
  const visiting = new Set<HouseSequenceId>([sequence.id]);
  let totalSteps = 0;

  for (let i = 0; i < sequence.steps.length; i++) {
    const res = checkStepMemoised(sequence.steps[i] as HouseAutomationStep, ctx, visiting, memo, 1);
    if (!res.allowed) {
      return { ...res, actionIndex: res.actionIndex ?? i };
    }
    totalSteps = Math.min(MAX_EXPANDED_STEPS + 1, totalSteps + res.expandedSteps);
    if (totalSteps > MAX_EXPANDED_STEPS) {
      return { allowed: false, code: 'expanded_steps_exceeded', actionIndex: i };
    }
  }
  return { allowed: true };
}

// ---------------------------------------------------------------------------------------------------------------
// Idempotency (for crash-interrupted actions)
// ---------------------------------------------------------------------------------------------------------------

/**
 * Whether an interrupted capability command comes out the same when sent twice and may safely replay.
 * Fails closed: any unlisted action kind returns `false` so new commands are never replayed blindly.
 */
export function isHouseActionIdempotent(
  command: HouseActionCommand,
  capabilityKind?: HouseCapabilityKind,
  opts?: { isSiren?: boolean },
): boolean {
  const raw = command as { kind: string; command?: unknown; volume?: unknown; source?: unknown };
  switch (raw.kind) {
    case 'turn_off':
    case 'set_brightness':
    case 'set_color_temp':
    case 'set_color':
    case 'set_cover':
    case 'set_temperature':
    case 'set_climate_mode':
    case 'set_value':
      return true;
    case 'turn_on':
      return capabilityKind !== 'valve' && !opts?.isSiren;
    case 'door':
      return (
        raw.command === 'lock' ||
        raw.command === 'arm_home' ||
        raw.command === 'arm_away' ||
        raw.command === 'arm_night'
      );
    case 'set_media':
      if (raw.command === undefined) {
        return (
          (typeof raw.volume === 'number' && Number.isFinite(raw.volume)) ||
          (typeof raw.source === 'string' && raw.source.length > 0)
        );
      }
      return (
        raw.command === 'play' ||
        raw.command === 'pause' ||
        raw.command === 'mute' ||
        raw.command === 'unmute' ||
        raw.command === 'volume'
      );
    default:
      return false;
  }
}

/** Whether a helper operation comes out the same when applied twice. */
export function isHelperOperationIdempotent(operation: HouseHelperOperation): boolean {
  return (
    operation.op === 'mode_on' ||
    operation.op === 'mode_off' ||
    operation.op === 'number_set' ||
    operation.op === 'timer_cancel' ||
    operation.op === 'timer_finish'
  );
}
