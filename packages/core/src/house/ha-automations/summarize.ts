/**
 * Builds language-neutral `HouseHaPlainSummary` structures from translated `HouseAutomationProgram`
 * and `HouseSequenceDefinition` objects so apps and Dusty explain what each automation does in
 * plain English or Dutch without parsing code.
 */
import type {
  HouseHaPlainSummary,
  HouseHaSummaryCondition,
  HouseHaSummaryStep,
  HouseHaSummaryTrigger,
} from '../../domain/house-ha-automations.js';
import { referencedTriggerIds } from '../automations/extended.js';
import type {
  HouseAutomationCondition,
  HouseAutomationProgram,
  HouseAutomationStep,
  HouseAutomationTrigger,
  HouseSequenceDefinition,
} from '../automations/model.js';
import type { HouseHaLookupIndex } from './types.js';

function capabilityLabel(index: HouseHaLookupIndex, deviceId: string, capabilityId: string): string {
  const cap = index.allowlistLookup.getCapability(deviceId, capabilityId);
  if (!cap) return deviceId;
  return cap.roomName ? `${cap.deviceName} (${cap.roomName})` : cap.deviceName;
}

function summarizeTrigger(
  trigger: HouseAutomationTrigger,
  index: HouseHaLookupIndex,
  usedTriggerIds?: ReadonlySet<string>,
): HouseHaSummaryTrigger {
  const idField = trigger.id && usedTriggerIds?.has(trigger.id) ? { triggerId: trigger.id } : {};
  switch (trigger.kind) {
    case 'state':
      return {
        kind: 'state',
        ...idField,
        targetName: capabilityLabel(index, trigger.deviceId, trigger.capabilityId),
        to: trigger.to,
        ...(trigger.from ? { from: trigger.from } : {}),
        ...(trigger.forSeconds ? { forSeconds: trigger.forSeconds } : {}),
      };
    case 'numeric':
      return {
        kind: 'numeric',
        ...idField,
        targetName: capabilityLabel(index, trigger.deviceId, trigger.capabilityId),
        ...(trigger.above !== undefined ? { above: trigger.above } : {}),
        ...(trigger.below !== undefined ? { below: trigger.below } : {}),
        ...(trigger.forSeconds ? { forSeconds: trigger.forSeconds } : {}),
      };
    case 'sun':
      return {
        kind: 'sun',
        ...idField,
        event: trigger.event,
        offsetMinutes: trigger.offsetMinutes,
      };
    case 'schedule':
      return {
        kind: 'schedule',
        ...idField,
        scheduleKind: trigger.schedule.kind,
        ...(trigger.schedule.kind === 'cron'
          ? { expr: trigger.schedule.expr }
          : { everyMinutes: trigger.schedule.everyMinutes }),
      };
    case 'event':
      return {
        kind: 'event',
        ...idField,
        targetName: capabilityLabel(index, trigger.deviceId, trigger.capabilityId),
        ...(trigger.eventKind ? { eventKind: trigger.eventKind } : {}),
      };
    case 'presence':
      return {
        kind: 'presence',
        ...idField,
        event: trigger.event,
        ...(trigger.personId
          ? { personName: index.personById.get(trigger.personId) ?? trigger.personId }
          : {}),
        ...(trigger.forSeconds ? { forSeconds: trigger.forSeconds } : {}),
      };
    case 'helper': {
      const h = index.helperById.get(trigger.helperId);
      const helperName = h?.name ?? trigger.helperId;
      if (trigger.change === 'mode')
        return { kind: 'helper', ...idField, helperName, change: 'mode', to: trigger.to };
      if (trigger.change === 'numeric') {
        return {
          kind: 'helper',
          ...idField,
          helperName,
          change: 'numeric',
          ...(trigger.above !== undefined ? { above: trigger.above } : {}),
          ...(trigger.below !== undefined ? { below: trigger.below } : {}),
        };
      }
      return { kind: 'helper', ...idField, helperName, change: 'timer', event: trigger.event };
    }
  }
}

function summarizeCondition(
  cond: HouseAutomationCondition,
  index: HouseHaLookupIndex,
): HouseHaSummaryCondition {
  switch (cond.kind) {
    case 'state': {
      const isVals = cond.is !== undefined ? (Array.isArray(cond.is) ? cond.is : [cond.is]) : null;
      const notVals =
        cond.isNot !== undefined ? (Array.isArray(cond.isNot) ? cond.isNot : [cond.isNot]) : null;
      return {
        kind: 'state',
        targetName: capabilityLabel(index, cond.deviceId, cond.capabilityId),
        values: (isVals ?? notVals ?? []).slice(0, 16),
        ...(isVals === null && notVals !== null ? { negated: true } : {}),
      };
    }
    case 'numeric':
      return {
        kind: 'numeric',
        targetName: capabilityLabel(index, cond.deviceId, cond.capabilityId),
        ...(cond.above !== undefined ? { above: cond.above } : {}),
        ...(cond.below !== undefined ? { below: cond.below } : {}),
      };
    case 'presence':
      return {
        kind: 'presence',
        match: cond.match,
        ...(cond.personId ? { personName: index.personById.get(cond.personId) ?? cond.personId } : {}),
      };
    case 'time':
      return {
        kind: 'time',
        ...(cond.after ? { after: cond.after } : {}),
        ...(cond.before ? { before: cond.before } : {}),
        ...(cond.days ? { days: cond.days } : {}),
        ...(cond.months ? { months: cond.months } : {}),
      };
    case 'sun': {
      if ('is' in cond) return { kind: 'sun', is: cond.is };
      return {
        kind: 'sun',
        ...(cond.after ? { after: cond.after, afterOffsetMinutes: cond.afterOffsetMinutes } : {}),
        ...(cond.before ? { before: cond.before, beforeOffsetMinutes: cond.beforeOffsetMinutes } : {}),
      };
    }
    case 'helper': {
      const h = index.helperById.get(cond.helperId);
      const helperName = h?.name ?? cond.helperId;
      if (cond.check === 'mode') return { kind: 'helper', helperName, check: 'mode', is: cond.is };
      if (cond.check === 'timer') return { kind: 'helper', helperName, check: 'timer', status: cond.status };
      return {
        kind: 'helper',
        helperName,
        check: 'number',
        ...(cond.equals !== undefined ? { equals: cond.equals } : {}),
        ...(cond.above !== undefined ? { above: cond.above } : {}),
        ...(cond.below !== undefined ? { below: cond.below } : {}),
      };
    }
    case 'wait_timed_out':
      return { kind: 'wait_timed_out' };
    case 'trigger':
      return { kind: 'trigger', ids: cond.ids };
    case 'all':
      return { kind: 'logic', operator: 'all', count: cond.conditions.length };
    case 'any':
      return { kind: 'logic', operator: 'any', count: cond.conditions.length };
    case 'not': {
      if (cond.condition.kind === 'wait_timed_out') return { kind: 'wait_timed_out', negated: true };
      // One device, trigger or months-only time check turned round reads as that check turned round.
      // Other negated time checks (such as "not between 22:00 and 06:00") stay as a negated logic node.
      const check = summarizeCondition(cond.condition, index);
      if (
        check.kind === 'state' ||
        check.kind === 'numeric' ||
        check.kind === 'trigger' ||
        (check.kind === 'time' &&
          Boolean(check.months?.length) &&
          !check.after &&
          !check.before &&
          !check.days?.length)
      ) {
        return { ...check, negated: !check.negated };
      }
      return { kind: 'logic', operator: 'not', count: 1 };
    }
  }
}

/** One step's own line, without its depth (null for a step the apps don't show, a foreign one). */
function stepLine(step: HouseAutomationStep, index: HouseHaLookupIndex): HouseHaSummaryStep | null {
  const checks = (conds: readonly HouseAutomationCondition[]) =>
    conds.map((c) => summarizeCondition(c, index));
  switch (step.kind) {
    case 'capability':
      return {
        kind: 'capability',
        targetName: capabilityLabel(index, step.deviceId, step.capabilityId),
        command: step.command,
        ...(step.durationSeconds ? { durationSeconds: step.durationSeconds } : {}),
      };
    case 'scene': {
      const sc = index.sceneById.get(step.sceneId);
      return { kind: 'scene', sceneName: sc?.name ?? step.sceneId };
    }
    case 'sequence': {
      const sq = index.scriptById.get(step.sequenceId);
      return { kind: 'sequence', sequenceName: sq?.name ?? step.sequenceId };
    }
    case 'helper': {
      const h = index.helperById.get(step.helperId);
      return { kind: 'helper', helperName: h?.name ?? step.helperId, operation: step.operation };
    }
    case 'wait':
      return { kind: 'wait', seconds: step.seconds };
    case 'notify':
      return {
        kind: 'notify',
        ...(step.title ? { title: step.title } : {}),
        message: step.message.slice(0, 240),
      };
    case 'condition':
      return { kind: 'condition', conditions: checks(step.conditions) };
    case 'wait_for':
      return {
        kind: 'wait_for',
        triggers: (step.triggers ?? []).map((t) => summarizeTrigger(t, index)),
        ...(step.condition ? { condition: summarizeCondition(step.condition, index) } : {}),
        timeoutSeconds: step.timeoutSeconds,
        continueOnTimeout: step.continueOnTimeout,
      };
    case 'repeat':
      return {
        kind: 'repeat',
        ...(step.count !== undefined ? { count: step.count } : {}),
        ...(step.while ? { while: checks(step.while) } : {}),
        ...(step.until ? { until: checks(step.until) } : {}),
      };
    case 'if':
    case 'choose':
    case 'foreign':
      return null;
  }
}

/** The lines of a step list in order, a branch's or loop's steps one level deeper than its head. */
function summarizeSteps(
  steps: readonly HouseAutomationStep[],
  index: HouseHaLookupIndex,
  depth = 0,
): HouseHaSummaryStep[] {
  const out: HouseHaSummaryStep[] = [];
  const at = (line: HouseHaSummaryStep): HouseHaSummaryStep => (depth > 0 ? { ...line, depth } : line);
  const head = (line: HouseHaSummaryStep, inner: readonly HouseAutomationStep[]) => {
    out.push(at(line));
    out.push(...summarizeSteps(inner, index, depth + 1));
  };
  const checks = (conds: readonly HouseAutomationCondition[]) =>
    conds.map((c) => summarizeCondition(c, index));
  for (const step of steps) {
    if (step.kind === 'if') {
      head({ kind: 'branch', first: true, conditions: checks(step.conditions) }, step.then);
      if (step.else) head({ kind: 'otherwise' }, step.else);
    } else if (step.kind === 'choose') {
      step.options.forEach((o, i) => {
        head({ kind: 'branch', first: i === 0, conditions: checks(o.conditions) }, o.steps);
      });
      if (step.default) head({ kind: 'otherwise' }, step.default);
    } else if (step.kind === 'repeat') {
      const line = stepLine(step, index);
      if (line) head(line, step.steps);
    } else {
      const line = stepLine(step, index);
      if (line) out.push(at(line));
    }
  }
  return out;
}

export function summarizeHouseProgram(
  program: HouseAutomationProgram,
  index: HouseHaLookupIndex,
): HouseHaPlainSummary {
  const usedTriggerIds = referencedTriggerIds(program);
  return {
    triggers: program.triggers.map((t) => summarizeTrigger(t, index, usedTriggerIds)),
    conditions: program.conditions.map((c) => summarizeCondition(c, index)),
    steps: summarizeSteps(program.steps, index),
  };
}

export function summarizeHouseSequence(
  sequence: HouseSequenceDefinition,
  index: HouseHaLookupIndex,
): HouseHaPlainSummary {
  return {
    triggers: [],
    conditions: [],
    steps: summarizeSteps(sequence.steps, index),
  };
}
