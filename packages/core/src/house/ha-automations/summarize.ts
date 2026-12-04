/**
 * Builds language-neutral `HouseHaPlainSummary` structures from translated `HouseAutomationProgram`
 * and `HouseSequenceDefinition` objects so apps and Dusty explain what each automation does in
 * plain English or Dutch without parsing code.
 */
import type {
  HouseHaPlainSummary,
  HouseHaSummaryCondition,
  HouseHaSummaryConditionLeaf,
  HouseHaSummaryNotifyPart,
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
  HouseTimeCondition,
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
      if (trigger.change === 'mode') {
        return {
          kind: 'helper',
          ...idField,
          helperName,
          change: 'mode',
          to: trigger.to,
          ...(trigger.forSeconds ? { forSeconds: trigger.forSeconds } : {}),
        };
      }
      if (trigger.change === 'schedule') {
        return {
          kind: 'helper',
          ...idField,
          helperName,
          change: 'schedule',
          to: trigger.to,
          ...(trigger.forSeconds ? { forSeconds: trigger.forSeconds } : {}),
        };
      }
      if (trigger.change === 'numeric') {
        return {
          kind: 'helper',
          ...idField,
          helperName,
          change: 'numeric',
          ...(trigger.equals !== undefined ? { equals: trigger.equals } : {}),
          ...(trigger.above !== undefined ? { above: trigger.above } : {}),
          ...(trigger.below !== undefined ? { below: trigger.below } : {}),
          ...(trigger.forSeconds ? { forSeconds: trigger.forSeconds } : {}),
        };
      }
      if (trigger.change === 'select') {
        return {
          kind: 'helper',
          ...idField,
          helperName,
          change: 'select',
          toText: trigger.to,
          ...(trigger.forSeconds ? { forSeconds: trigger.forSeconds } : {}),
        };
      }
      if (trigger.change === 'text') {
        return {
          kind: 'helper',
          ...idField,
          helperName,
          change: 'text',
          toText: trigger.to,
          ...(trigger.forSeconds ? { forSeconds: trigger.forSeconds } : {}),
        };
      }
      if (trigger.change === 'datetime') {
        return {
          kind: 'helper',
          ...idField,
          helperName,
          change: 'datetime',
          toText: trigger.to,
          ...(trigger.forSeconds ? { forSeconds: trigger.forSeconds } : {}),
        };
      }
      if (trigger.change === 'datetime_at') {
        return {
          kind: 'helper',
          ...idField,
          helperName,
          change: 'datetime_at',
          ...(trigger.days ? { days: trigger.days } : {}),
        };
      }
      return { kind: 'helper', ...idField, helperName, change: 'timer', event: trigger.event };
    }
  }
}

/** The most checks one list of a summary holds (`SummaryChecks`). */
const MAX_SUMMARY_CHECKS = 32;

/**
 * A check turned round, in a form every app reads right (null when it can't be): a device, number or trigger check
 * says “isn’t”, presence, day or night and a mode helper flip to their opposite, and only a months-only time check
 * reads as “outside” (other time checks have no turned-round words in older apps).
 */
function negateCheck(check: HouseHaSummaryCondition): HouseHaSummaryCondition | null {
  switch (check.kind) {
    case 'state':
    case 'numeric':
    case 'trigger':
      return { ...check, negated: !check.negated };
    case 'time':
      return check.months?.length &&
        !check.after &&
        !check.before &&
        !check.afterHelperName &&
        !check.beforeHelperName &&
        !check.days?.length
        ? { ...check, negated: !check.negated }
        : null;
    case 'presence': {
      const opposite = {
        person_home: 'person_away',
        person_away: 'person_home',
        anyone_home: 'everyone_away',
        everyone_away: 'anyone_home',
      } as const;
      return { ...check, match: opposite[check.match] };
    }
    case 'sun':
      return check.is ? { kind: 'sun', is: check.is === 'day' ? 'night' : 'day' } : null;
    case 'helper':
      if (check.check === 'mode' || check.check === 'schedule') {
        return { ...check, is: check.is === false };
      }
      if (check.check === 'select' || check.check === 'text') {
        return { ...check, negated: !check.negated };
      }
      if (check.check === 'datetime' && check.values?.length) {
        return { ...check, negated: !check.negated };
      }
      return null;
    case 'wait_timed_out':
      return check.negated ? { kind: 'wait_timed_out' } : { kind: 'wait_timed_out', negated: true };
    case 'logic':
      return null;
  }
}

/**
 * An overnight window (“between 22:00 and 06:00”), which the translator writes as “after 22:00 or before 06:00” on
 * the same days and months, as the one time check it came from; null for anything else.
 */
export function houseTimeWindow(conds: readonly HouseAutomationCondition[]): HouseTimeCondition | null {
  if (conds.length !== 2) return null;
  const [a, b] = conds;
  if (a?.kind !== 'time' || b?.kind !== 'time') return null;
  if (a.afterHelperId || a.beforeHelperId || b.afterHelperId || b.beforeHelperId) return null;
  const after = a.after && !a.before ? a : b.after && !b.before ? b : null;
  const before = a.before && !a.after ? a : b.before && !b.after ? b : null;
  if (!after?.after || !before?.before || after === before) return null;
  const same = (x?: readonly number[], y?: readonly number[]) => (x ?? []).join() === (y ?? []).join();
  if (!same(after.days, before.days) || !same(after.months, before.months)) return null;
  return {
    kind: 'time',
    after: after.after,
    before: before.before,
    ...(after.days ? { days: after.days } : {}),
    ...(after.months ? { months: after.months } : {}),
    ...(after.timeZone ? { timeZone: after.timeZone } : {}),
  };
}

/** One condition as one summary check, an `all`, `any` or `not` that can't say more as a count of its checks. */
function summarizeOne(cond: HouseAutomationCondition, index: HouseHaLookupIndex): HouseHaSummaryCondition {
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
    case 'time': {
      const afterHelperName = cond.afterHelperId
        ? (index.helperById.get(cond.afterHelperId)?.name ?? cond.afterHelperId)
        : undefined;
      const beforeHelperName = cond.beforeHelperId
        ? (index.helperById.get(cond.beforeHelperId)?.name ?? cond.beforeHelperId)
        : undefined;
      return {
        kind: 'time',
        ...(cond.after ? { after: cond.after } : {}),
        ...(cond.before ? { before: cond.before } : {}),
        ...(afterHelperName ? { afterHelperName } : {}),
        ...(beforeHelperName ? { beforeHelperName } : {}),
        ...(cond.days ? { days: cond.days } : {}),
        ...(cond.months ? { months: cond.months } : {}),
      };
    }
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
      if (cond.check === 'schedule') return { kind: 'helper', helperName, check: 'schedule', is: cond.is };
      if (cond.check === 'timer') return { kind: 'helper', helperName, check: 'timer', status: cond.status };
      if (cond.check === 'select' || cond.check === 'text') {
        const isVals = cond.is !== undefined ? (Array.isArray(cond.is) ? cond.is : [cond.is]) : null;
        const notVals =
          cond.isNot !== undefined ? (Array.isArray(cond.isNot) ? cond.isNot : [cond.isNot]) : null;
        return {
          kind: 'helper',
          helperName,
          check: cond.check,
          values: (isVals ?? notVals ?? []).slice(0, 16),
          ...(isVals === null && notVals !== null ? { negated: true } : {}),
        };
      }
      if (cond.check === 'datetime') {
        if (cond.is !== undefined) {
          return { kind: 'helper', helperName, check: 'datetime', values: [cond.is] };
        }
        if (cond.isNot !== undefined) {
          return { kind: 'helper', helperName, check: 'datetime', values: [cond.isNot], negated: true };
        }
        return {
          kind: 'helper',
          helperName,
          check: 'datetime',
          ...(cond.relation ? { relation: cond.relation } : {}),
        };
      }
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
    case 'any': {
      const window = houseTimeWindow(cond.conditions);
      if (window) return summarizeOne(window, index);
      const leafChecks: HouseHaSummaryConditionLeaf[] = [];
      let allLeaves = true;
      for (const child of cond.conditions) {
        const sub = summarizeCondition(child, index);
        if (sub.kind === 'logic') {
          allLeaves = false;
          break;
        }
        leafChecks.push(sub);
      }
      return {
        kind: 'logic',
        operator: 'any',
        count: cond.conditions.length,
        ...(allLeaves && leafChecks.length > 0 && leafChecks.length <= 16 ? { checks: leafChecks } : {}),
      };
    }
    case 'not': {
      if (cond.condition.kind === 'wait_timed_out') return { kind: 'wait_timed_out', negated: true };
      // A check turned round reads as that check turned round; one that can't stays a negated logic node (such as
      // "not between 22:00 and 06:00").
      return (
        negateCheck(summarizeCondition(cond.condition, index)) ?? { kind: 'logic', operator: 'not', count: 1 }
      );
    }
  }
}

/**
 * A condition as the checks that must all hold, so a list shows what each one is: an `all` opens into its checks,
 * and “none of these” (`not` of an `any`) into each of its checks turned round, when every one can be.
 */
function summarizeChecks(
  cond: HouseAutomationCondition,
  index: HouseHaLookupIndex,
): HouseHaSummaryCondition[] {
  if (cond.kind === 'all') return cond.conditions.flatMap((c) => summarizeChecks(c, index));
  if (cond.kind === 'not' && cond.condition.kind === 'any') {
    const turned: HouseHaSummaryCondition[] = [];
    for (const inner of cond.condition.conditions) {
      const one =
        inner.kind === 'any'
          ? summarizeChecks({ kind: 'not', condition: inner }, index)
          : inner.kind === 'all'
            ? null
            : [negateCheck(summarizeOne(inner, index))];
      if (!one || one.some((c) => c === null || (c.kind === 'logic' && c.operator === 'not'))) {
        return [summarizeOne(cond, index)];
      }
      turned.push(...(one as HouseHaSummaryCondition[]));
    }
    return turned;
  }
  return [summarizeOne(cond, index)];
}

/** One condition where the summary has room for one check: its checks when that is one, else a count. */
function summarizeCondition(
  cond: HouseAutomationCondition,
  index: HouseHaLookupIndex,
): HouseHaSummaryCondition {
  const checks = summarizeChecks(cond, index);
  return checks.length === 1 && checks[0] ? checks[0] : summarizeOne(cond, index);
}

/** A list of conditions (all must hold) as its checks, one condition per check when opening them up is too many. */
function summarizeCheckList(
  conds: readonly HouseAutomationCondition[],
  index: HouseHaLookupIndex,
): HouseHaSummaryCondition[] {
  const open = conds.flatMap((c) => summarizeChecks(c, index));
  return open.length <= MAX_SUMMARY_CHECKS ? open : conds.map((c) => summarizeCondition(c, index));
}

/** One step's own line, without its depth (null for a step the apps don't show, a foreign one). */
function stepLine(step: HouseAutomationStep, index: HouseHaLookupIndex): HouseHaSummaryStep | null {
  const checks = (conds: readonly HouseAutomationCondition[]) => summarizeCheckList(conds, index);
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
    case 'notify': {
      let summaryParts: HouseHaSummaryNotifyPart[] | undefined;
      if (step.parts?.some((p) => p.kind === 'trigger_device')) {
        const out: HouseHaSummaryNotifyPart[] = [];
        const pushText = (text: string) => {
          if (!text) return;
          const prev = out[out.length - 1];
          if (prev && prev.kind === 'text') {
            prev.text = `${prev.text}${text}`.slice(0, 240);
          } else {
            out.push({ kind: 'text', text: text.slice(0, 240) });
          }
        };
        for (const p of step.parts) {
          if (p.kind === 'text') pushText(p.text);
          else if (p.kind === 'trigger_device') out.push({ kind: 'trigger_device', field: p.field });
          else if (p.kind === 'reading') {
            pushText(p.label ?? capabilityLabel(index, p.deviceId, p.capabilityId));
          } else {
            pushText(p.label ?? index.helperById.get(p.helperId)?.name ?? p.helperId);
          }
          if (out.length >= 24) break;
        }
        if (out.length > 0) summaryParts = out;
      }
      return {
        kind: 'notify',
        ...(step.title ? { title: step.title } : {}),
        message: step.message.slice(0, 240),
        ...(summaryParts ? { parts: summaryParts } : {}),
      };
    }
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
  const checks = (conds: readonly HouseAutomationCondition[]) => summarizeCheckList(conds, index);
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
    conditions: summarizeCheckList(program.conditions, index),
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
