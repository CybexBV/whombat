/**
 * Detects house automation features added in the extended house automation model (trigger ids and `trigger`
 * conditions, calendar `months` on time checks, live reading `parts` on notify steps, `white` on lights, and
 * `source` on `set_media`) so the server can hide definitions that older apps cannot parse or render cleanly.
 */
import type {
  HouseAutomationCondition,
  HouseAutomationProgram,
  HouseAutomationStep,
  HouseAutomationTrigger,
} from './model.js';
import { nestedStepLists, stepOwnConditions } from './model.js';

function triggerUsesExtended(trigger: HouseAutomationTrigger): boolean {
  return trigger.id !== undefined;
}

function conditionUsesExtended(cond: HouseAutomationCondition): boolean {
  if (cond.kind === 'trigger') return true;
  if (cond.kind === 'time') return cond.months !== undefined;
  if (cond.kind === 'not') return conditionUsesExtended(cond.condition);
  if (cond.kind === 'all' || cond.kind === 'any') return cond.conditions.some(conditionUsesExtended);
  return false;
}

function stepUsesExtended(step: HouseAutomationStep): boolean {
  if (step.kind === 'notify' && step.parts !== undefined) return true;
  if (step.kind === 'capability') {
    const cmd = step.command;
    if ((cmd.kind === 'turn_on' || cmd.kind === 'set_color') && cmd.white !== undefined) return true;
    if (cmd.kind === 'set_media' && cmd.source !== undefined) return true;
  }
  if (step.kind === 'wait_for' && step.triggers?.some(triggerUsesExtended)) return true;
  if (stepOwnConditions(step).some(({ condition }) => conditionUsesExtended(condition))) return true;
  return nestedStepLists(step).some(({ steps }) => steps.some(stepUsesExtended));
}

/** True when a house automation program uses fields or condition kinds added after minor 60. */
export function usesExtendedHouseAutomationModel(program: HouseAutomationProgram): boolean {
  return (
    program.triggers.some(triggerUsesExtended) ||
    program.conditions.some(conditionUsesExtended) ||
    program.steps.some(stepUsesExtended)
  );
}

/** True when an `AutomationDefinition` carries a house program using extended features older apps can't read. */
export function hasExtendedHouseAutomationParts(definition: unknown): boolean {
  const house = (definition as { house?: HouseAutomationProgram | null } | null)?.house;
  if (!house || typeof house !== 'object') return false;
  if (!Array.isArray(house.triggers) || !Array.isArray(house.steps)) return false;
  return usesExtendedHouseAutomationModel({
    ...house,
    conditions: Array.isArray(house.conditions) ? house.conditions : [],
  });
}
