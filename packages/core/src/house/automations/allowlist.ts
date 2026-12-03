/**
 * Safety allowlist and idempotency rules for house automations (docs/decisions/house.md,
 * docs/decisions/house-automations.md). Checked both when an automation is saved and right before
 * every action runs. Every refusal carries a structured code (no prose in core).
 */
import type {
  HouseActionCommand,
  HouseCapabilityKind,
  HouseClimateLimits,
  HouseTempUnit,
} from '../../domain/house.js';
import type { HouseSceneId } from '../../ids.js';
import {
  DOOR_COVER_CLASSES,
  EVERYDAY_COVER_CLASSES,
  isOwnerOnlyHaDomain,
  matchesDoorWords,
  READ_ONLY_ENGINES,
  resolveClimateTarget,
} from '../classify.js';
import {
  type HouseAlarmStatus,
  type HouseAutomationAction,
  type HouseAutomationCapabilityInfo,
  type HouseAutomationDefinition,
  type HouseHelperDefinition,
  type HouseHelperId,
  type HouseHelperOperation,
  type HouseSceneDefinition,
  type HouseSceneTargetAction,
  type HouseSequenceDefinition,
  type HouseSequenceId,
  MAX_SEQUENCE_DEPTH,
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
  'helper_not_found',
  'helper_action_mismatch',
  'helper_out_of_range',
] as const;
export type HouseAllowlistRefusalCode = (typeof HOUSE_ALLOWLIST_REFUSAL_CODES)[number];

export type HouseAllowlistResult =
  | {
      allowed: true;
      /** Set when a watering valve or siren action carries a bounded run duration. */
      effectiveDurationSeconds?: number;
      deadlineKind?: 'watering' | 'siren';
      /** Resolved device-unit target temperature for climate `set_temperature` commands. */
      resolvedTemperature?: number;
    }
  | {
      allowed: false;
      code: HouseAllowlistRefusalCode;
      /** Underlying refusal code when a scene or named sequence contains a refused action. */
      nestedCode?: HouseAllowlistRefusalCode;
      /** Index of the first failing action inside an automation, scene, or sequence. */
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
  /** `save`: checked when saving/publishing an automation; `run`: checked right before executing an action. */
  phase: 'save' | 'run';
  /** True when the enclosing automation starts exclusively from an alarm-firing trigger. */
  triggeredByAlarm?: boolean;
  /** Current live alarm state (required when `phase === 'run'` for sounding a siren). */
  alarmStatus?: HouseAlarmStatus | null;
}

const WATERING_VALVE_CLASSES: ReadonlySet<string> = new Set(['watering', 'irrigation']);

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

/**
 * True when a capability is a door, gate, garage, or door pulse control (excludes locks and alarms,
 * which have their own safe-direction rules).
 */
export function isDoorControlCapability(
  cap: Pick<
    HouseAutomationCapabilityInfo,
    | 'kind'
    | 'deviceClass'
    | 'ownerSetClass'
    | 'actedWith'
    | 'deviceName'
    | 'capabilityName'
    | 'roomName'
    | 'entityId'
    | 'meta'
  >,
): boolean {
  if (cap.kind === 'lock' || cap.kind === 'alarm') return false;
  if (cap.meta.doorKind === 'cover' || cap.meta.doorKind === 'pulse') return true;
  if (cap.actedWith === 'doors') return true;
  if (cap.ownerSetClass && cap.deviceClass === 'door') return true;
  const dc = cap.meta.deviceClass?.toLowerCase() ?? null;
  if (cap.kind === 'cover' && dc && DOOR_COVER_CLASSES.has(dc)) return true;
  // Door words classify switches, buttons and covers as doors unless the owner explicitly marked them everyday.
  if (
    (cap.kind === 'switch' || cap.kind === 'cover' || cap.kind === 'button') &&
    !(cap.ownerSetClass && cap.deviceClass === 'everyday') &&
    matchesDoorWords(cap.deviceName, cap.capabilityName, cap.roomName, cap.entityId)
  ) {
    return true;
  }
  return false;
}

/** True when a switch capability is explicitly marked everyday (or an outlet) and not a door, siren, or owner-only. */
export function isEverydaySwitchCapability(cap: HouseAutomationCapabilityInfo): boolean {
  if (cap.kind !== 'switch') return false;
  if (isSirenCapability(cap)) return false;
  if (isDoorControlCapability(cap)) return false;
  if (cap.meta.needsClass) return false;
  if (isOwnerOnlyHaDomain(cap.meta.haDomain)) return false;
  if (cap.placement === 'unplaced' || cap.placement === 'technical') return false;
  if (cap.ownerSetClass && cap.deviceClass === 'owner') return false;
  if (cap.actedWith !== 'use') return false;
  const dc = cap.meta.deviceClass?.toLowerCase() ?? null;
  return dc === 'outlet' || (cap.ownerSetClass && cap.deviceClass === 'everyday');
}

/** True when a cover capability is an everyday blind/shade/curtain/shutter/awning/window (never a door/gate/garage). */
export function isEverydayCoverCapability(cap: HouseAutomationCapabilityInfo): boolean {
  if (cap.kind !== 'cover') return false;
  if (isDoorControlCapability(cap)) return false;
  if (cap.meta.needsClass) return false;
  if (isOwnerOnlyHaDomain(cap.meta.haDomain)) return false;
  if (cap.placement === 'unplaced' || cap.placement === 'technical') return false;
  if (cap.ownerSetClass && cap.deviceClass === 'owner') return false;
  if (cap.actedWith !== 'use') return false;
  const dc = cap.meta.deviceClass?.toLowerCase() ?? null;
  return (
    Boolean(dc && EVERYDAY_COVER_CLASSES.has(dc)) || (cap.ownerSetClass && cap.deviceClass === 'everyday')
  );
}

/**
 * True when every trigger in the automation is a state trigger on an `alarm` capability entering the
 * `triggered` (firing) state. Used at save time so only alarm-triggered automations may sound a siren.
 */
export function automationHasOnlyAlarmTriggers(
  automation: Pick<HouseAutomationDefinition, 'triggers'>,
  lookup: Pick<HouseAllowlistLookup, 'getCapability'>,
): boolean {
  if (automation.triggers.length === 0) return false;
  for (const trigger of automation.triggers) {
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

  // Home Assistant scenes and scripts are opaque and never allowed for automations.
  if (isHaSceneOrScriptCapability(cap) || command.kind === 'activate_scene') {
    return { allowed: false, code: 'ha_scene_or_script_not_allowed' };
  }

  // Read-only capabilities, readings, and read-only engines can never be acted on.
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

  // Locks: locking only; never unlocking.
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

  // Alarms: arming only; never disarming.
  if (cap.kind === 'alarm') {
    if (command.kind === 'door' && command.command === 'disarm') {
      return { allowed: false, code: 'disarm_not_allowed' };
    }
    if (
      command.kind !== 'door' ||
      (command.command !== 'arm_home' && command.command !== 'arm_away' && command.command !== 'arm_night')
    ) {
      return { allowed: false, code: 'command_not_allowed' };
    }
    if (cap.meta.needsCode) return { allowed: false, code: 'needs_code' };
    if (cap.placement === 'unplaced' || (cap.ownerSetClass && cap.deviceClass === 'owner')) {
      return { allowed: false, code: 'owner_only_capability' };
    }
    return { allowed: true };
  }

  // Sirens: checked before switches/doors because HA maps sirens onto switch + siren domain/word.
  if (isSirenCapability(cap)) {
    if (command.kind === 'turn_off') {
      return { allowed: true };
    }
    if (command.kind !== 'turn_on') {
      return { allowed: false, code: 'command_not_allowed' };
    }
    const requested = durationSeconds ?? SIREN_MAX_RUN_SECONDS;
    if (!Number.isInteger(requested) || requested <= 0 || requested > SIREN_MAX_RUN_SECONDS) {
      return { allowed: false, code: 'siren_duration_exceeds_limit' };
    }
    if (ctx.phase === 'save') {
      if (!ctx.triggeredByAlarm) {
        return { allowed: false, code: 'siren_requires_alarm_trigger' };
      }
      return { allowed: true, effectiveDurationSeconds: requested, deadlineKind: 'siren' };
    }
    // Run-time gate: the alarm mode must currently be armed AND actively firing.
    if (!ctx.alarmStatus?.armed) {
      return { allowed: false, code: 'siren_alarm_not_armed' };
    }
    if (!ctx.alarmStatus.firing) {
      return { allowed: false, code: 'siren_alarm_not_firing' };
    }
    return { allowed: true, effectiveDurationSeconds: requested, deadlineKind: 'siren' };
  }

  // Doors, gates, garages, and door pulse controls are never operated by automations (open OR close).
  if (isDoorControlCapability(cap) || command.kind === 'door') {
    return { allowed: false, code: 'door_not_allowed' };
  }

  // Buttons (and owner settings mapped to buttons) are never operated by automations.
  if (cap.kind === 'button' || command.kind === 'press') {
    return { allowed: false, code: 'button_not_allowed' };
  }

  // Valves: only owner-marked watering valves with an explicit run time <= the owner's limit.
  if (cap.kind === 'valve') {
    if (!isWateringValveCapability(cap)) {
      return { allowed: false, code: 'valve_not_watering' };
    }
    if (command.kind === 'turn_off') {
      return { allowed: true };
    }
    if (command.kind !== 'turn_on') {
      return { allowed: false, code: 'command_not_allowed' };
    }
    const limit = cap.wateringMaxRunSeconds;
    if (typeof limit !== 'number' || !Number.isFinite(limit) || limit <= 0) {
      return { allowed: false, code: 'watering_limit_not_set' };
    }
    if (typeof durationSeconds !== 'number' || !Number.isFinite(durationSeconds) || durationSeconds <= 0) {
      return { allowed: false, code: 'watering_duration_required' };
    }
    if (durationSeconds > limit) {
      return { allowed: false, code: 'watering_duration_exceeds_limit' };
    }
    return { allowed: true, effectiveDurationSeconds: durationSeconds, deadlineKind: 'watering' };
  }

  // Switches: everyday switches only; unmarked, door, or owner-only switches are refused.
  if (cap.kind === 'switch') {
    if (cap.meta.needsClass) return { allowed: false, code: 'switch_unmarked' };
    if (!isEverydaySwitchCapability(cap)) return { allowed: false, code: 'owner_only_capability' };
    if (command.kind !== 'turn_on' && command.kind !== 'turn_off' && command.kind !== 'toggle') {
      return { allowed: false, code: 'command_not_allowed' };
    }
    return { allowed: true };
  }

  // Covers: everyday blinds/shades/curtains/shutters/awnings/windows only.
  if (cap.kind === 'cover') {
    if (cap.meta.needsClass) return { allowed: false, code: 'cover_unmarked' };
    if (!isEverydayCoverCapability(cap)) return { allowed: false, code: 'owner_only_capability' };
    if (
      command.kind !== 'set_cover' ||
      (command.position === undefined && command.tilt === undefined && command.command === undefined)
    ) {
      return { allowed: false, code: 'command_not_allowed' };
    }
    return { allowed: true };
  }

  // Owner-only or unplaced/technical restriction on remaining everyday kinds (light, fan, media, climate).
  if (
    isOwnerOnlyHaDomain(cap.meta.haDomain) ||
    cap.placement === 'unplaced' ||
    cap.placement === 'technical' ||
    (cap.ownerSetClass && cap.deviceClass === 'owner') ||
    cap.actedWith !== 'use'
  ) {
    return { allowed: false, code: 'owner_only_capability' };
  }

  // Climate: target temperature within limits only; mode changes are owner-only.
  if (cap.kind === 'climate') {
    if (command.kind === 'set_climate_mode') {
      return { allowed: false, code: 'climate_mode_not_allowed' };
    }
    if (command.kind !== 'set_temperature') {
      return { allowed: false, code: 'command_not_allowed' };
    }
    const houseUnit = ctx.houseTempUnit ?? 'C';
    const sourceUnit = cap.sourceTempUnit ?? houseUnit;
    const resolved = resolveClimateTarget({
      target: command.temperature,
      targetUnit: houseUnit,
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

  // Lights.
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

  // Fans and media players.
  if (cap.kind === 'fan' || cap.kind === 'media') {
    if (command.kind !== 'turn_on' && command.kind !== 'turn_off' && command.kind !== 'toggle') {
      return { allowed: false, code: 'command_not_allowed' };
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
    if (operation.op === 'mode_on' || operation.op === 'mode_off' || operation.op === 'mode_toggle') {
      return { allowed: true };
    }
    return { allowed: false, code: 'helper_action_mismatch' };
  }
  if (helper.kind === 'number') {
    if (operation.op === 'number_set') {
      if (operation.value < helper.min || operation.value > helper.max) {
        return { allowed: false, code: 'helper_out_of_range' };
      }
      return { allowed: true };
    }
    if (operation.op === 'number_increment' || operation.op === 'number_decrement') {
      return { allowed: true };
    }
    return { allowed: false, code: 'helper_action_mismatch' };
  }
  // Timer helper.
  if (
    operation.op === 'timer_start' ||
    operation.op === 'timer_pause' ||
    operation.op === 'timer_resume' ||
    operation.op === 'timer_cancel' ||
    operation.op === 'timer_finish'
  ) {
    return { allowed: true };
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

function checkActionWithStack(
  action: HouseAutomationAction,
  ctx: HouseAllowlistCheckContext,
  sequenceStack: readonly HouseSequenceId[],
): HouseAllowlistResult {
  switch (action.kind) {
    case 'capability':
      return checkCapabilityActionAllowed(action, ctx);
    case 'scene': {
      const scene = ctx.getScene?.(action.sceneId);
      if (!scene) return { allowed: false, code: 'scene_not_found' };
      return checkSceneAllowed(scene, ctx);
    }
    case 'helper': {
      const helper = ctx.getHelper?.(action.helperId);
      if (!helper) return { allowed: false, code: 'helper_not_found' };
      return checkHelperOperationAllowed(helper, action.operation);
    }
    case 'wait':
    case 'notify':
      return { allowed: true };
    case 'sequence': {
      if (sequenceStack.includes(action.sequenceId)) {
        return { allowed: false, code: 'sequence_cycle' };
      }
      if (sequenceStack.length + 1 > MAX_SEQUENCE_DEPTH) {
        return { allowed: false, code: 'sequence_depth_exceeded' };
      }
      const seq = ctx.getSequence?.(action.sequenceId);
      if (!seq) return { allowed: false, code: 'sequence_not_found' };
      const nextStack = [...sequenceStack, seq.id];
      for (let i = 0; i < seq.steps.length; i++) {
        const res = checkActionWithStack(seq.steps[i] as HouseAutomationAction, ctx, nextStack);
        if (!res.allowed) {
          return {
            allowed: false,
            code:
              res.code === 'sequence_cycle' || res.code === 'sequence_depth_exceeded'
                ? res.code
                : 'sequence_action_not_allowed',
            nestedCode: res.nestedCode ?? res.code,
            actionIndex: i,
          };
        }
      }
      return { allowed: true };
    }
  }
}

/** Checks a single house automation action against the allowlist (at save time or right before running). */
export function checkHouseAutomationAction(
  action: HouseAutomationAction,
  ctx: HouseAllowlistCheckContext,
): HouseAllowlistResult {
  return checkActionWithStack(action, ctx, []);
}

/** Checks every action of a house automation at save time, including referenced scenes and sequences. */
export function checkHouseAutomationAllowed(
  automation: HouseAutomationDefinition,
  lookup: HouseAllowlistLookup,
): HouseAllowlistResult {
  const ctx: HouseAllowlistCheckContext = {
    ...lookup,
    phase: 'save',
    triggeredByAlarm: automationHasOnlyAlarmTriggers(automation, lookup),
  };
  for (let i = 0; i < automation.actions.length; i++) {
    const res = checkActionWithStack(automation.actions[i] as HouseAutomationAction, ctx, []);
    if (!res.allowed) {
      return { ...res, actionIndex: res.actionIndex ?? i };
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
  for (let i = 0; i < sequence.steps.length; i++) {
    const res = checkActionWithStack(sequence.steps[i] as HouseAutomationAction, ctx, [sequence.id]);
    if (!res.allowed) {
      return { ...res, actionIndex: res.actionIndex ?? i };
    }
  }
  return { allowed: true };
}

// ---------------------------------------------------------------------------------------------------------------
// Idempotency (for crash-interrupted actions)
// ---------------------------------------------------------------------------------------------------------------

/**
 * Whether an interrupted capability command comes out the same when sent twice and may safely be
 * replayed after a crash. Toggles, button presses, opaque HA scenes/scripts, watering valve opens,
 * siren activations, and unsafe door actions are never replayed.
 */
export function isHouseActionIdempotent(
  command: HouseActionCommand,
  capabilityKind?: HouseCapabilityKind,
  opts?: { isSiren?: boolean },
): boolean {
  if (command.kind === 'toggle' || command.kind === 'press' || command.kind === 'activate_scene') {
    return false;
  }
  if (command.kind === 'door') {
    return (
      command.command === 'lock' ||
      command.command === 'arm_home' ||
      command.command === 'arm_away' ||
      command.command === 'arm_night'
    );
  }
  if (command.kind === 'turn_on') {
    if (capabilityKind === 'valve' || opts?.isSiren) return false;
    return true;
  }
  // `turn_off`, `set_brightness`, `set_color_temp`, `set_color`, `set_cover`, `set_temperature`,
  // `set_climate_mode`, `set_value` converge to the same end state when repeated.
  return true;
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
