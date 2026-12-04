/**
 * Runner placement for house automations: decides whether an automation runs in the house service
 * (`house`) or in the server (`server`, including when it touches bridge/Victron/Protect/server
 * devices, foreign steps, Dusty, mail, or approvals). Sequence inspection is memoised in O(V + E).
 */
import { directActionAsksEachTime } from '../../automations/direct.js';
import type { AutomationDefinition } from '../../domain/automation.js';
import type { HouseSceneId } from '../../ids.js';
import {
  type HouseAutomationCapabilityInfo,
  type HouseAutomationCondition,
  type HouseAutomationProgram,
  type HouseAutomationStep,
  type HouseSceneDefinition,
  type HouseSequenceDefinition,
  type HouseSequenceId,
  MAX_EXPANDED_STEPS,
  MAX_SEQUENCE_DEPTH,
  nestedStepLists,
  stepOwnConditions,
} from './model.js';

export type HouseAutomationRunner = 'house' | 'server';

export const HOUSE_PLACEMENT_REASONS = [
  'all_native',
  'uses_bridge',
  'uses_victron',
  'uses_protect',
  'uses_server_device',
  'uses_server_feature',
  'needs_dusty',
  'needs_mail',
  'needs_approval',
  'house_service_unavailable',
] as const;
export type HousePlacementReasonCode = (typeof HOUSE_PLACEMENT_REASONS)[number];

export const HOUSE_PLACEMENT_REFUSALS = [
  'unknown_capability',
  'unknown_scene',
  'unknown_sequence',
  'sequence_cycle',
  'sequence_depth_exceeded',
  'expanded_steps_exceeded',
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
  ): (Pick<HouseAutomationCapabilityInfo, 'engine'> & { meta?: { isWhombatAlarm?: boolean } }) | undefined;
  getScene?(sceneId: HouseSceneId): HouseSceneDefinition | undefined;
  getSequence?(sequenceId: HouseSequenceId): HouseSequenceDefinition | undefined;
  /** False on boxes that do not have a running house service yet (defaults to true). */
  houseServiceAvailable?: boolean;
}

/**
 * Inspects a unified Whombat `AutomationDefinition` for features that keep an automation on the
 * server (Dusty, mail, approvals, bridge, Protect, or other server triggers/steps).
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

function classifyCapabilityEngine(
  deviceId: string,
  capabilityId: string,
  lookup: HousePlacementLookup,
  serverReasons: Set<HousePlacementReasonCode>,
  refusals: Set<HousePlacementRefusalCode>,
): void {
  const cap = lookup.getCapability(deviceId, capabilityId);
  if (!cap) {
    refusals.add('unknown_capability');
    return;
  }
  // Whombat's own alarm runs in the server, not the house service: an automation that uses it runs there too.
  if (cap.meta?.isWhombatAlarm) {
    serverReasons.add('uses_server_device');
    return;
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

function inspectCondition(
  cond: HouseAutomationCondition,
  lookup: HousePlacementLookup,
  serverReasons: Set<HousePlacementReasonCode>,
  refusals: Set<HousePlacementRefusalCode>,
): void {
  if (cond.kind === 'state' || cond.kind === 'numeric') {
    classifyCapabilityEngine(cond.deviceId, cond.capabilityId, lookup, serverReasons, refusals);
    return;
  }
  if (cond.kind === 'not') {
    inspectCondition(cond.condition, lookup, serverReasons, refusals);
    return;
  }
  if (cond.kind === 'all' || cond.kind === 'any') {
    for (const c of cond.conditions) inspectCondition(c, lookup, serverReasons, refusals);
  }
}

interface SeqPlacementMemo {
  serverReasons: HousePlacementReasonCode[];
  refusals: HousePlacementRefusalCode[];
  expandedSteps: number;
  maxSubDepth: number;
}

function inspectSequenceMemoised(
  seqId: HouseSequenceId,
  lookup: HousePlacementLookup,
  visiting: Set<HouseSequenceId>,
  memo: Map<HouseSequenceId, SeqPlacementMemo>,
): SeqPlacementMemo {
  if (visiting.has(seqId)) {
    return { serverReasons: [], refusals: ['sequence_cycle'], expandedSteps: 0, maxSubDepth: 0 };
  }
  const cached = memo.get(seqId);
  if (cached) return cached;

  const seq = lookup.getSequence?.(seqId);
  if (!seq) {
    return { serverReasons: [], refusals: ['unknown_sequence'], expandedSteps: 0, maxSubDepth: 0 };
  }

  visiting.add(seqId);
  const serverReasons = new Set<HousePlacementReasonCode>();
  const refusals = new Set<HousePlacementRefusalCode>();
  let totalSteps = 0;
  let maxSubDepth = 0;

  for (const step of seq.steps) {
    const res = inspectStep(step, lookup, visiting, memo, visiting.size);
    for (const r of res.serverReasons) serverReasons.add(r);
    for (const f of res.refusals) refusals.add(f);
    totalSteps = Math.min(MAX_EXPANDED_STEPS + 1, totalSteps + res.expandedSteps);
    if (res.subDepth > maxSubDepth) maxSubDepth = res.subDepth;
  }

  visiting.delete(seqId);
  const entry: SeqPlacementMemo = {
    serverReasons: [...serverReasons],
    refusals: [...refusals],
    expandedSteps: totalSteps,
    maxSubDepth,
  };
  if (!refusals.has('sequence_cycle')) memo.set(seqId, entry);
  return entry;
}

function inspectStep(
  step: HouseAutomationStep,
  lookup: HousePlacementLookup,
  visiting: Set<HouseSequenceId>,
  memo: Map<HouseSequenceId, SeqPlacementMemo>,
  currentDepth: number,
): {
  serverReasons: HousePlacementReasonCode[];
  refusals: HousePlacementRefusalCode[];
  expandedSteps: number;
  subDepth: number;
} {
  if (step.kind === 'capability') {
    const sr = new Set<HousePlacementReasonCode>();
    const rf = new Set<HousePlacementRefusalCode>();
    classifyCapabilityEngine(step.deviceId, step.capabilityId, lookup, sr, rf);
    return { serverReasons: [...sr], refusals: [...rf], expandedSteps: 1, subDepth: 0 };
  }
  if (step.kind === 'scene') {
    const scene = lookup.getScene?.(step.sceneId);
    if (!scene) {
      return { serverReasons: [], refusals: ['unknown_scene'], expandedSteps: 1, subDepth: 0 };
    }
    const sr = new Set<HousePlacementReasonCode>();
    const rf = new Set<HousePlacementRefusalCode>();
    for (const a of scene.actions) classifyCapabilityEngine(a.deviceId, a.capabilityId, lookup, sr, rf);
    return { serverReasons: [...sr], refusals: [...rf], expandedSteps: 1, subDepth: 0 };
  }
  if (step.kind === 'notify' && step.parts) {
    const sr = new Set<HousePlacementReasonCode>();
    const rf = new Set<HousePlacementRefusalCode>();
    for (const part of step.parts) {
      if (part.kind === 'reading') {
        classifyCapabilityEngine(part.deviceId, part.capabilityId, lookup, sr, rf);
      }
    }
    return { serverReasons: [...sr], refusals: [...rf], expandedSteps: 1, subDepth: 0 };
  }
  if (step.kind === 'foreign') {
    return { serverReasons: ['uses_server_feature'], refusals: [], expandedSteps: 1, subDepth: 0 };
  }
  if (step.kind === 'wait_for' || step.kind === 'condition') {
    // What a step checks or waits on runs where its devices are, like an automation's own triggers and conditions.
    const sr = new Set<HousePlacementReasonCode>();
    const rf = new Set<HousePlacementRefusalCode>();
    for (const { condition } of stepOwnConditions(step)) inspectCondition(condition, lookup, sr, rf);
    if (step.kind === 'wait_for') {
      for (const t of step.triggers ?? []) {
        if (t.kind === 'state' || t.kind === 'numeric' || t.kind === 'event') {
          classifyCapabilityEngine(t.deviceId, t.capabilityId, lookup, sr, rf);
        }
      }
    }
    return { serverReasons: [...sr], refusals: [...rf], expandedSteps: 1, subDepth: 0 };
  }
  if (step.kind === 'if' || step.kind === 'choose' || step.kind === 'repeat') {
    const sr = new Set<HousePlacementReasonCode>();
    const rf = new Set<HousePlacementRefusalCode>();
    if (currentDepth + 1 > MAX_SEQUENCE_DEPTH) rf.add('sequence_depth_exceeded');
    for (const { condition } of stepOwnConditions(step)) inspectCondition(condition, lookup, sr, rf);
    let inner = 0;
    let subDepth = 1;
    for (const list of nestedStepLists(step)) {
      for (const child of list.steps) {
        const res = inspectStep(child, lookup, visiting, memo, currentDepth + 1);
        for (const r of res.serverReasons) sr.add(r);
        for (const f of res.refusals) rf.add(f);
        inner = Math.min(MAX_EXPANDED_STEPS + 1, inner + res.expandedSteps);
        if (res.subDepth + 1 > subDepth) subDepth = res.subDepth + 1;
      }
    }
    const rounds = step.kind === 'repeat' && step.count !== undefined ? step.count : 1;
    return {
      serverReasons: [...sr],
      refusals: [...rf],
      expandedSteps: Math.min(MAX_EXPANDED_STEPS + 1, 1 + inner * rounds),
      subDepth,
    };
  }
  if (step.kind === 'sequence') {
    if (visiting.has(step.sequenceId)) {
      return { serverReasons: [], refusals: ['sequence_cycle'], expandedSteps: 0, subDepth: 0 };
    }
    if (currentDepth + 1 > MAX_SEQUENCE_DEPTH) {
      return { serverReasons: [], refusals: ['sequence_depth_exceeded'], expandedSteps: 0, subDepth: 0 };
    }
    const sub = inspectSequenceMemoised(step.sequenceId, lookup, visiting, memo);
    const rf = [...sub.refusals];
    if (currentDepth + 1 + sub.maxSubDepth > MAX_SEQUENCE_DEPTH && !rf.includes('sequence_depth_exceeded')) {
      rf.push('sequence_depth_exceeded');
    }
    return {
      serverReasons: sub.serverReasons,
      refusals: rf,
      expandedSteps: sub.expandedSteps,
      subDepth: sub.maxSubDepth + 1,
    };
  }
  return { serverReasons: [], refusals: [], expandedSteps: 1, subDepth: 0 };
}

/**
 * Pure placement decision for a house automation:
 * - Returns `ok: false` only for broken/unresolvable definitions (unknown targets, cycles, depth/step overflow).
 * - Returns `runner: 'server'` when anything needs Dusty, mail, an approval, foreign steps,
 *   the Home Assistant bridge, Victron, Protect, server devices, or when the house service is unavailable.
 * - Returns `runner: 'house'` when every referenced device is native (plus presence, sun, schedule, helpers, waits, notices).
 */
export function decideHouseAutomationPlacement(input: {
  program: Pick<HouseAutomationProgram, 'triggers' | 'conditions' | 'steps'>;
  lookup: HousePlacementLookup;
  serverFeatures?: HouseAutomationServerFeatures;
}): HousePlacementResult {
  const { program, lookup, serverFeatures } = input;
  const refusals = new Set<HousePlacementRefusalCode>();
  const serverReasons = new Set<HousePlacementReasonCode>();

  if (serverFeatures?.needsDusty) serverReasons.add('needs_dusty');
  if (serverFeatures?.needsMail) serverReasons.add('needs_mail');
  if (serverFeatures?.needsApproval) serverReasons.add('needs_approval');
  if (serverFeatures?.usesBridge) serverReasons.add('uses_bridge');
  if (serverFeatures?.usesVictron) serverReasons.add('uses_victron');
  if (serverFeatures?.usesProtect) serverReasons.add('uses_protect');
  if (serverFeatures?.usesServerDevice) serverReasons.add('uses_server_device');
  if (serverFeatures?.usesServerFeature) serverReasons.add('uses_server_feature');

  for (const trigger of program.triggers) {
    if (trigger.kind === 'state' || trigger.kind === 'numeric' || trigger.kind === 'event') {
      classifyCapabilityEngine(trigger.deviceId, trigger.capabilityId, lookup, serverReasons, refusals);
    }
  }
  for (const cond of program.conditions) {
    inspectCondition(cond, lookup, serverReasons, refusals);
  }

  const memo = new Map<HouseSequenceId, SeqPlacementMemo>();
  let totalSteps = 0;
  for (const step of program.steps) {
    const res = inspectStep(step, lookup, new Set(), memo, 0);
    for (const r of res.serverReasons) serverReasons.add(r);
    for (const f of res.refusals) refusals.add(f);
    totalSteps = Math.min(MAX_EXPANDED_STEPS + 1, totalSteps + res.expandedSteps);
  }
  if (totalSteps > MAX_EXPANDED_STEPS) refusals.add('expanded_steps_exceeded');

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
