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
import type {
  HouseAutomationCondition,
  HouseAutomationProgram,
  HouseAutomationStep,
  HouseAutomationTrigger,
  HouseSequenceDefinition,
} from '../automations/model.js';
import { formatCommandDetail } from './scenes-translator.js';
import type { HouseHaLookupIndex } from './types.js';

function capabilityLabel(index: HouseHaLookupIndex, deviceId: string, capabilityId: string): string {
  const cap = index.allowlistLookup.getCapability(deviceId, capabilityId);
  if (!cap) return deviceId;
  return cap.roomName ? `${cap.deviceName} (${cap.roomName})` : cap.deviceName;
}

function summarizeTrigger(trigger: HouseAutomationTrigger, index: HouseHaLookupIndex): HouseHaSummaryTrigger {
  switch (trigger.kind) {
    case 'state':
      return {
        kind: 'state',
        targetName: capabilityLabel(index, trigger.deviceId, trigger.capabilityId),
        to: trigger.to,
        ...(trigger.from ? { from: trigger.from } : {}),
        ...(trigger.forSeconds ? { forSeconds: trigger.forSeconds } : {}),
      };
    case 'numeric':
      return {
        kind: 'numeric',
        targetName: capabilityLabel(index, trigger.deviceId, trigger.capabilityId),
        ...(trigger.above !== undefined ? { above: trigger.above } : {}),
        ...(trigger.below !== undefined ? { below: trigger.below } : {}),
        ...(trigger.forSeconds ? { forSeconds: trigger.forSeconds } : {}),
      };
    case 'sun':
      return {
        kind: 'sun',
        event: trigger.event,
        offsetMinutes: trigger.offsetMinutes,
      };
    case 'schedule':
      return {
        kind: 'schedule',
        scheduleKind: trigger.schedule.kind,
        ...(trigger.schedule.kind === 'cron'
          ? { expr: trigger.schedule.expr }
          : { everyMinutes: trigger.schedule.everyMinutes }),
      };
    case 'event':
      return {
        kind: 'event',
        targetName: capabilityLabel(index, trigger.deviceId, trigger.capabilityId),
        ...(trigger.eventKind ? { eventKind: trigger.eventKind } : {}),
      };
    case 'presence':
      return {
        kind: 'presence',
        event: trigger.event,
        ...(trigger.personId
          ? { personName: index.personById.get(trigger.personId) ?? trigger.personId }
          : {}),
        ...(trigger.forSeconds ? { forSeconds: trigger.forSeconds } : {}),
      };
    case 'helper': {
      const h = index.helperById.get(trigger.helperId);
      const helperName = h?.name ?? trigger.helperId;
      let detail = '';
      if (trigger.change === 'mode') detail = trigger.to ? 'on' : 'off';
      else if (trigger.change === 'numeric') {
        const parts: string[] = [];
        if (trigger.above !== undefined) parts.push(`> ${trigger.above}`);
        if (trigger.below !== undefined) parts.push(`< ${trigger.below}`);
        detail = parts.join(' & ');
      } else {
        detail = trigger.event;
      }
      return { kind: 'helper', helperName, change: trigger.change, detail };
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
        value: (isVals ?? notVals ?? []).join(', ').slice(0, 120),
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
      };
    case 'sun': {
      if ('is' in cond) {
        return { kind: 'sun', detail: cond.is };
      }
      const parts: string[] = [];
      if (cond.after) {
        parts.push(
          cond.afterOffsetMinutes
            ? `after ${cond.after} (${cond.afterOffsetMinutes > 0 ? '+' : ''}${cond.afterOffsetMinutes}m)`
            : `after ${cond.after}`,
        );
      }
      if (cond.before) {
        parts.push(
          cond.beforeOffsetMinutes
            ? `before ${cond.before} (${cond.beforeOffsetMinutes > 0 ? '+' : ''}${cond.beforeOffsetMinutes}m)`
            : `before ${cond.before}`,
        );
      }
      return { kind: 'sun', detail: parts.join(' · ').slice(0, 80) };
    }
    case 'helper': {
      const h = index.helperById.get(cond.helperId);
      const helperName = h?.name ?? cond.helperId;
      let detail = '';
      if (cond.check === 'mode') detail = cond.is ? 'on' : 'off';
      else if (cond.check === 'timer') detail = cond.status;
      else {
        const parts: string[] = [];
        if (cond.equals !== undefined) parts.push(`= ${cond.equals}`);
        if (cond.above !== undefined) parts.push(`> ${cond.above}`);
        if (cond.below !== undefined) parts.push(`< ${cond.below}`);
        detail = parts.join(' & ');
      }
      return { kind: 'helper', helperName, detail };
    }
    case 'all':
      return { kind: 'logic', operator: 'all', count: cond.conditions.length };
    case 'any':
      return { kind: 'logic', operator: 'any', count: cond.conditions.length };
    case 'not':
      return { kind: 'logic', operator: 'not', count: 1 };
  }
}

function summarizeStep(step: HouseAutomationStep, index: HouseHaLookupIndex): HouseHaSummaryStep | null {
  switch (step.kind) {
    case 'capability': {
      const detail = formatCommandDetail(step.command);
      const dur = step.durationSeconds ? `${step.durationSeconds}s` : undefined;
      const combined = [detail, dur].filter(Boolean).join(' · ') || undefined;
      return {
        kind: 'capability',
        targetName: capabilityLabel(index, step.deviceId, step.capabilityId),
        actionKind: step.command.kind === 'door' ? step.command.command : step.command.kind,
        ...(combined ? { detail: combined.slice(0, 120) } : {}),
      };
    }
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
      const op = step.operation;
      let detail: string | undefined;
      if (op.op === 'number_set') detail = String(op.value);
      else if (op.op === 'number_increment' || op.op === 'number_decrement') {
        detail = op.by !== undefined ? String(op.by) : undefined;
      } else if (op.op === 'timer_start' && op.durationSeconds !== undefined) {
        detail = `${op.durationSeconds}s`;
      }
      return {
        kind: 'helper',
        helperName: h?.name ?? step.helperId,
        op: op.op,
        ...(detail ? { detail } : {}),
      };
    }
    case 'wait':
      return { kind: 'wait', seconds: step.seconds };
    case 'notify':
      return {
        kind: 'notify',
        ...(step.title ? { title: step.title } : {}),
        message: step.message.slice(0, 240),
      };
    case 'foreign':
      return null;
  }
}

export function summarizeHouseProgram(
  program: HouseAutomationProgram,
  index: HouseHaLookupIndex,
): HouseHaPlainSummary {
  return {
    triggers: program.triggers.map((t) => summarizeTrigger(t, index)),
    conditions: program.conditions.map((c) => summarizeCondition(c, index)),
    steps: program.steps
      .map((s) => summarizeStep(s, index))
      .filter((s): s is HouseHaSummaryStep => s !== null),
  };
}

export function summarizeHouseSequence(
  sequence: HouseSequenceDefinition,
  index: HouseHaLookupIndex,
): HouseHaPlainSummary {
  return {
    triggers: [],
    conditions: [],
    steps: sequence.steps
      .map((s) => summarizeStep(s, index))
      .filter((s): s is HouseHaSummaryStep => s !== null),
  };
}
