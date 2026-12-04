/**
 * Detects house automation features added in later session minors:
 * - minor 69 (`HOUSE_AUTOMATIONS_EXTENDED_MINOR`): trigger ids and `trigger` conditions, calendar `months` on time
 *   checks, live reading `parts` on notify steps, `white` on lights, and `source` on `set_media`;
 * - minor 82 (`HOUSE_IMPORT_LEFTOVERS_MINOR`): `trigger_device` notify parts, `lastEventKind` state attribute,
 *   dynamic `afterHelperId`/`beforeHelperId` time bounds, `number_reset` / `select_*` / `text_set` / `datetime_set`
 *   helper operations, and `select` / `text` / `datetime` / `datetime_at` / `schedule` helper triggers/conditions
 *   (plus `equals` on numeric helper triggers).
 */
import type {
  HouseAutomationCondition,
  HouseAutomationProgram,
  HouseAutomationStep,
  HouseAutomationTrigger,
  HouseHelperDefinition,
  HouseHelperOperation,
} from './model.js';
import { nestedStepLists, stepOwnConditions } from './model.js';

const IMPORT_LEFTOVERS_HELPER_KINDS = new Set(['select', 'text', 'datetime', 'schedule']);

const IMPORT_LEFTOVERS_HELPER_OPS = new Set<HouseHelperOperation['op']>([
  'number_reset',
  'select_option',
  'select_next',
  'select_previous',
  'select_first',
  'select_last',
  'text_set',
  'datetime_set',
]);

/** True when a helper kind was added in `HOUSE_IMPORT_LEFTOVERS_MINOR` (apps below it only know mode/number/timer). */
export function isImportLeftoversHelperKind(kind: HouseHelperDefinition['kind'] | string): boolean {
  return IMPORT_LEFTOVERS_HELPER_KINDS.has(kind);
}

function triggerUsesImportLeftovers(trigger: HouseAutomationTrigger): boolean {
  if (trigger.kind === 'state' && trigger.attribute === 'lastEventKind') return true;
  if (trigger.kind === 'helper') {
    if (trigger.change === 'numeric' && trigger.equals !== undefined) return true;
    if (
      trigger.change === 'select' ||
      trigger.change === 'text' ||
      trigger.change === 'datetime' ||
      trigger.change === 'datetime_at' ||
      trigger.change === 'schedule'
    ) {
      return true;
    }
  }
  return false;
}

function conditionUsesImportLeftovers(cond: HouseAutomationCondition): boolean {
  if (cond.kind === 'state' && cond.attribute === 'lastEventKind') return true;
  if (cond.kind === 'time' && (cond.afterHelperId !== undefined || cond.beforeHelperId !== undefined)) {
    return true;
  }
  if (
    cond.kind === 'helper' &&
    (cond.check === 'select' ||
      cond.check === 'text' ||
      cond.check === 'datetime' ||
      cond.check === 'schedule')
  ) {
    return true;
  }
  if (cond.kind === 'not') return conditionUsesImportLeftovers(cond.condition);
  if (cond.kind === 'all' || cond.kind === 'any') return cond.conditions.some(conditionUsesImportLeftovers);
  return false;
}

function stepUsesImportLeftovers(step: HouseAutomationStep): boolean {
  if (step.kind === 'notify' && step.parts?.some((p) => p.kind === 'trigger_device')) return true;
  if (step.kind === 'helper' && IMPORT_LEFTOVERS_HELPER_OPS.has(step.operation.op)) return true;
  if (step.kind === 'wait_for' && step.triggers?.some(triggerUsesImportLeftovers)) return true;
  if (stepOwnConditions(step).some(({ condition }) => conditionUsesImportLeftovers(condition))) return true;
  return nestedStepLists(step).some(({ steps }) => steps.some(stepUsesImportLeftovers));
}

/** True when a house automation program uses additions introduced in `HOUSE_IMPORT_LEFTOVERS_MINOR`. */
export function usesImportLeftoversHouseAutomationModel(program: HouseAutomationProgram): boolean {
  return (
    program.triggers.some(triggerUsesImportLeftovers) ||
    program.conditions.some(conditionUsesImportLeftovers) ||
    program.steps.some(stepUsesImportLeftovers)
  );
}

/** True when an `AutomationDefinition` carries a house program using `HOUSE_IMPORT_LEFTOVERS_MINOR` features. */
export function hasImportLeftoversHouseAutomationParts(definition: unknown): boolean {
  const house = (definition as { house?: HouseAutomationProgram | null } | null)?.house;
  if (!house || typeof house !== 'object') return false;
  if (!Array.isArray(house.triggers) || !Array.isArray(house.steps)) return false;
  return usesImportLeftoversHouseAutomationModel({
    ...house,
    conditions: Array.isArray(house.conditions) ? house.conditions : [],
  });
}

function triggerUsesExtended(trigger: HouseAutomationTrigger): boolean {
  return trigger.id !== undefined || triggerUsesImportLeftovers(trigger);
}

function conditionUsesExtended(cond: HouseAutomationCondition): boolean {
  if (cond.kind === 'trigger') return true;
  if (cond.kind === 'time') {
    return cond.months !== undefined || cond.afterHelperId !== undefined || cond.beforeHelperId !== undefined;
  }
  if (conditionUsesImportLeftovers(cond)) return true;
  if (cond.kind === 'not') return conditionUsesExtended(cond.condition);
  if (cond.kind === 'all' || cond.kind === 'any') return cond.conditions.some(conditionUsesExtended);
  return false;
}

function stepUsesExtended(step: HouseAutomationStep): boolean {
  if (step.kind === 'notify' && step.parts !== undefined) return true;
  if (stepUsesImportLeftovers(step)) return true;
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

function collectConditionTriggerIds(cond: HouseAutomationCondition, out: Set<string>): void {
  if (cond.kind === 'trigger') {
    for (const id of cond.ids) out.add(id);
    return;
  }
  if (cond.kind === 'not') {
    collectConditionTriggerIds(cond.condition, out);
    return;
  }
  if (cond.kind === 'all' || cond.kind === 'any') {
    for (const child of cond.conditions) collectConditionTriggerIds(child, out);
  }
}

function collectStepTriggerIds(step: HouseAutomationStep, out: Set<string>): void {
  for (const { condition } of stepOwnConditions(step)) {
    collectConditionTriggerIds(condition, out);
  }
  for (const { steps } of nestedStepLists(step)) {
    for (const child of steps) collectStepTriggerIds(child, out);
  }
}

/** Collects every trigger id referenced by a `trigger` condition anywhere in `program`. */
export function referencedTriggerIds(
  program: Pick<HouseAutomationProgram, 'conditions' | 'steps'>,
): Set<string> {
  const out = new Set<string>();
  for (const c of program.conditions) collectConditionTriggerIds(c, out);
  for (const s of program.steps) collectStepTriggerIds(s, out);
  return out;
}

/** Drops `id` from triggers not referenced by any condition in the program. */
export function stripUnusedTriggerIds<T extends HouseAutomationTrigger>(
  triggers: readonly T[],
  referenced: ReadonlySet<string>,
): T[] {
  return triggers.map((t) => {
    if (t.id === undefined || referenced.has(t.id)) return t;
    const { id: _unused, ...rest } = t;
    return rest as T;
  });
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
