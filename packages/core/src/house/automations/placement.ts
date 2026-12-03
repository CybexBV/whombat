/**
 * Runner placement for house automations: decides whether an automation runs in the house service
 * (`house`) or in the server's direct-automation path (`server`), and refuses anything needing
 * Dusty, mail, or an approval for the house (docs/decisions/house.md, docs/decisions/house-automations.md).
 */
import { directActionAsksEachTime } from '../../automations/direct.js';
import type { AutomationDefinition } from '../../domain/automation.js';
import type { HouseSceneId } from '../../ids.js';
import type {
  HouseAutomationAction,
  HouseAutomationCapabilityInfo,
  HouseAutomationCondition,
  HouseAutomationDefinition,
  HouseSceneDefinition,
  HouseSequenceDefinition,
  HouseSequenceId,
} from './model.js';
import { MAX_SEQUENCE_DEPTH } from './model.js';

export type HouseAutomationRunner = 'house' | 'server';

export const HOUSE_PLACEMENT_REASONS = [
  'all_native',
  'uses_bridge',
  'uses_victron',
  'uses_protect',
  'uses_server_device',
  'uses_server_feature',
  'house_service_unavailable',
] as const;
export type HousePlacementReasonCode = (typeof HOUSE_PLACEMENT_REASONS)[number];

export const HOUSE_PLACEMENT_REFUSALS = [
  'needs_dusty',
  'needs_mail',
  'needs_approval',
  'unknown_capability',
  'unknown_scene',
  'unknown_sequence',
  'sequence_cycle',
  'sequence_depth_exceeded',
] as const;
export type HousePlacementRefusalCode = (typeof HOUSE_PLACEMENT_REFUSALS)[number];

export type HousePlacementResult =
  | {
      ok: true;
      runner: HouseAutomationRunner;
      reasons: HousePlacementReasonCode[];
    }
  | {
      ok: false;
      code: HousePlacementRefusalCode;
      reasons: (HousePlacementRefusalCode | HousePlacementReasonCode)[];
    };

/** Server-side features present alongside a house automation in Whombat's unified Automations list. */
export interface HouseAutomationServerFeatures {
  needsDusty?: boolean;
  needsMail?: boolean;
  needsApproval?: boolean;
  usesBridge?: boolean;
  usesVictron?: boolean;
  usesProtect?: boolean;
  usesServerDevice?: boolean;
  usesServerFeature?: boolean;
}

export interface HousePlacementLookup {
  getCapability(
    deviceId: string,
    capabilityId: string,
  ): Pick<HouseAutomationCapabilityInfo, 'engine'> | undefined;
  getScene?(sceneId: HouseSceneId): HouseSceneDefinition | undefined;
  getSequence?(sequenceId: HouseSequenceId): HouseSequenceDefinition | undefined;
  /** False on boxes that do not have a running house service yet (defaults to true). */
  houseServiceAvailable?: boolean;
}

/**
 * Inspects a unified Whombat `AutomationDefinition` for features that keep an automation out of the
 * house service (Dusty, mail, approvals) or require the server's engines (bridge, Protect, server).
 */
export function inspectServerAutomationFeatures(
  definition: Pick<AutomationDefinition, 'triggers' | 'steps'>,
): HouseAutomationServerFeatures {
  const out: HouseAutomationServerFeatures = {};

  for (const trigger of definition.triggers) {
    if (trigger.kind === 'mail') out.needsMail = true;
    else if (trigger.kind === 'home_state') out.usesBridge = true;
    else if (trigger.kind === 'protect') out.usesProtect = true;
    else if (trigger.kind !== 'schedule' && trigger.kind !== 'manual') {
      out.usesServerFeature = true;
    }
  }

  for (const step of definition.steps) {
    if (step.kind === 'dispatch_agent') out.needsDusty = true;
    else if (step.kind === 'request_approval' || step.kind === 'connection_actions') {
      out.needsApproval = true;
    } else if (step.kind === 'run_action') {
      if (directActionAsksEachTime(step)) out.needsApproval = true;
      if (step.thing.startsWith('connection:')) out.usesBridge = true;
      else out.usesServerFeature = true;
    } else {
      out.usesServerFeature = true;
    }
  }

  return out;
}

interface CapabilityRef {
  deviceId: string;
  capabilityId: string;
}

function collectConditionCapabilities(cond: HouseAutomationCondition, refs: CapabilityRef[]): void {
  if (cond.kind === 'state' || cond.kind === 'numeric') {
    refs.push({ deviceId: cond.deviceId, capabilityId: cond.capabilityId });
    return;
  }
  if (cond.kind === 'not') {
    collectConditionCapabilities(cond.condition, refs);
    return;
  }
  if (cond.kind === 'all' || cond.kind === 'any') {
    for (const c of cond.conditions) collectConditionCapabilities(c, refs);
  }
}

function collectActionCapabilities(
  actions: readonly HouseAutomationAction[],
  lookup: HousePlacementLookup,
  refs: CapabilityRef[],
  refusals: Set<HousePlacementRefusalCode>,
  sequenceStack: readonly HouseSequenceId[],
): void {
  for (const action of actions) {
    if (action.kind === 'capability') {
      refs.push({ deviceId: action.deviceId, capabilityId: action.capabilityId });
      continue;
    }
    if (action.kind === 'scene') {
      const scene = lookup.getScene?.(action.sceneId);
      if (!scene) {
        refusals.add('unknown_scene');
        continue;
      }
      for (const a of scene.actions) {
        refs.push({ deviceId: a.deviceId, capabilityId: a.capabilityId });
      }
      continue;
    }
    if (action.kind === 'sequence') {
      if (sequenceStack.includes(action.sequenceId)) {
        refusals.add('sequence_cycle');
        continue;
      }
      if (sequenceStack.length + 1 > MAX_SEQUENCE_DEPTH) {
        refusals.add('sequence_depth_exceeded');
        continue;
      }
      const seq = lookup.getSequence?.(action.sequenceId);
      if (!seq) {
        refusals.add('unknown_sequence');
        continue;
      }
      collectActionCapabilities(seq.steps, lookup, refs, refusals, [...sequenceStack, seq.id]);
    }
  }
}

/**
 * Pure placement decision for a house automation:
 * - Refuses anything that needs Dusty, mail, or an approval for the house (and missing/cyclic targets).
 * - Returns `server` when any trigger, condition, or action (including scenes and named sequences)
 *   touches the Home Assistant bridge, Victron, Protect, server device descriptions, or server features.
 * - Returns `house` when every referenced device is native (and presence/sun/schedule/helpers/notices/waits).
 */
export function decideHouseAutomationPlacement(input: {
  automation: Pick<HouseAutomationDefinition, 'triggers' | 'conditions' | 'actions'>;
  lookup: HousePlacementLookup;
  serverFeatures?: HouseAutomationServerFeatures;
}): HousePlacementResult {
  const { automation, lookup, serverFeatures } = input;
  const refusals = new Set<HousePlacementRefusalCode>();
  const serverReasons = new Set<HousePlacementReasonCode>();

  if (serverFeatures?.needsDusty) refusals.add('needs_dusty');
  if (serverFeatures?.needsMail) refusals.add('needs_mail');
  if (serverFeatures?.needsApproval) refusals.add('needs_approval');

  if (serverFeatures?.usesBridge) serverReasons.add('uses_bridge');
  if (serverFeatures?.usesVictron) serverReasons.add('uses_victron');
  if (serverFeatures?.usesProtect) serverReasons.add('uses_protect');
  if (serverFeatures?.usesServerDevice) serverReasons.add('uses_server_device');
  if (serverFeatures?.usesServerFeature) serverReasons.add('uses_server_feature');

  // If the automation already needs Dusty, mail, or an approval, refuse it for the house immediately.
  if (refusals.size > 0) {
    const ordered = [...refusals];
    return {
      ok: false,
      code: ordered[0] as HousePlacementRefusalCode,
      reasons: [...ordered, ...serverReasons],
    };
  }

  const refs: CapabilityRef[] = [];
  for (const trigger of automation.triggers) {
    if (trigger.kind === 'state' || trigger.kind === 'numeric' || trigger.kind === 'event') {
      refs.push({ deviceId: trigger.deviceId, capabilityId: trigger.capabilityId });
    }
  }
  for (const cond of automation.conditions) {
    collectConditionCapabilities(cond, refs);
  }
  collectActionCapabilities(automation.actions, lookup, refs, refusals, []);

  for (const ref of refs) {
    const cap = lookup.getCapability(ref.deviceId, ref.capabilityId);
    if (!cap) {
      refusals.add('unknown_capability');
      continue;
    }
    switch (cap.engine) {
      case 'native':
        break;
      case 'homeassistant':
        serverReasons.add('uses_bridge');
        break;
      case 'victron':
        serverReasons.add('uses_victron');
        break;
      case 'protect':
        serverReasons.add('uses_protect');
        break;
      case 'device':
        serverReasons.add('uses_server_device');
        break;
    }
  }

  if (refusals.size > 0) {
    const ordered = [...refusals];
    return {
      ok: false,
      code: ordered[0] as HousePlacementRefusalCode,
      reasons: [...ordered, ...serverReasons],
    };
  }

  if (serverReasons.size > 0) {
    return { ok: true, runner: 'server', reasons: [...serverReasons] };
  }

  if (lookup.houseServiceAvailable === false) {
    return { ok: true, runner: 'server', reasons: ['house_service_unavailable'] };
  }

  return { ok: true, runner: 'house', reasons: ['all_native'] };
}
