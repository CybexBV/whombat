/**
 * Translates Home Assistant action lists (`delay`, `choose`, `if`, `repeat`, `wait_for_trigger`, `wait_template`,
 * `parallel`, `sequence`, `condition`, `stop`, `variables`, `event`, and the actions `translate-actions.ts` turns into
 * steps) into `HouseAutomationAction` steps, with their branches, loops and waits.
 */
import { isWateringValveCapability } from '../automations/allowlist.js';
import {
  type HouseAutomationAction,
  type HouseAutomationCondition,
  type HouseAutomationTrigger,
  type HouseSequenceId,
  type HouseWaitForStep,
  type HouseWaitForTrigger,
  MAX_AUTOMATION_ACTIONS,
  MAX_BLOCK_DEPTH,
  MAX_CHOOSE_OPTIONS,
  MAX_REPEAT_ROUNDS,
  MAX_WAIT_SECONDS,
  nestedStepLists,
} from '../automations/model.js';
import { parseHaDurationSeconds } from './duration.js';
import { hasTemplateSyntax, parseSimpleHaTemplate } from './templates.js';
import { translateDeviceAction, translateServiceAction } from './translate-actions.js';
import { translateHaConditions, translateSingleCondition } from './translate-conditions.js';
import {
  asList,
  asRecord,
  haItemEnabled,
  type TriggerConditionCollector,
  translateHaTriggers,
} from './translate-triggers.js';
import type { HouseHaLookupIndex } from './types.js';

function finiteNum(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

export interface ActionTranslationOptions {
  /** True for top-level automation actions (allows lifting leading conditions / single-branch if/choose). Script
   * steps leave it off: a check at their top becomes a `condition` step. */
  allowConditionLift: boolean;
  /** Mutable array of lifted conditions (only used when `allowConditionLift` is true). */
  liftedConditions?: HouseAutomationCondition[];
}

/**
 * Collapses the common Home Assistant watering idiom `[valve open, delay D, valve close]` on the same
 * watering valve into a single bounded `HouseCapabilityAction { command: turn_on, durationSeconds: D }`
 * so HOU-40's watering-deadline requirement succeeds cleanly.
 */
function collapseWateringValveTriplets(
  steps: HouseAutomationAction[],
  index: HouseHaLookupIndex,
): HouseAutomationAction[] {
  const out: HouseAutomationAction[] = [];
  for (let i = 0; i < steps.length; i++) {
    const cur = steps[i] as HouseAutomationAction;
    const next1 = steps[i + 1];
    const next2 = steps[i + 2];
    if (
      cur.kind === 'capability' &&
      cur.command.kind === 'turn_on' &&
      cur.durationSeconds === undefined &&
      next1?.kind === 'wait' &&
      next2?.kind === 'capability' &&
      next2.command.kind === 'turn_off' &&
      next2.deviceId === cur.deviceId &&
      next2.capabilityId === cur.capabilityId
    ) {
      const cap = index.allowlistLookup.getCapability(cur.deviceId, cur.capabilityId);
      if (cap && isWateringValveCapability(cap)) {
        out.push({ ...cur, durationSeconds: next1.seconds });
        i += 2;
        continue;
      }
    }
    out.push(cur);
  }
  return out;
}

/**
 * Whether Home Assistant goes on after this action fails (`continue_on_error: true`); it stops otherwise. Null when
 * that can't be known ahead (a template), which keeps the automation there.
 */
function continueOnError(raw: Record<string, unknown>, c: TriggerConditionCollector): boolean | null {
  const flag = raw.continue_on_error;
  if (flag === undefined || flag === null || flag === false || flag === 'false') return false;
  if (flag === true || flag === 'true') return true;
  c.reasons.push({ code: 'unsupported_template', platform: 'continue_on_error' });
  return null;
}

function isContainerAction(raw: Record<string, unknown>): boolean {
  return (
    'if' in raw ||
    'choose' in raw ||
    'repeat' in raw ||
    'parallel' in raw ||
    ('sequence' in raw && !('action' in raw) && !('service' in raw))
  );
}

/** Marks the steps made from one action as going on after a failure, as Home Assistant's original does. */
function keepGoingFrom(out: HouseAutomationAction[], firstNew: number): void {
  for (let i = firstNew; i < out.length; i++) {
    const step = out[i];
    if (step && 'onError' in step) step.onError = 'continue';
  }
}

/** True when one of these steps passes `test`: in a branch, a loop or a script it runs too. */
function stepsHave(
  steps: readonly HouseAutomationAction[],
  index: HouseHaLookupIndex,
  seen: Set<string>,
  test: (step: HouseAutomationAction) => boolean,
): boolean {
  return steps.some(
    (step) =>
      test(step) ||
      (step.kind === 'sequence' && sequenceHas(step.sequenceId, index, seen, test)) ||
      nestedStepLists(step).some((list) => stepsHave(list.steps, index, seen, test)),
  );
}

/** True when a step of the sequence (or of one it runs) passes `test`. */
function sequenceHas(
  sequenceId: HouseSequenceId,
  index: HouseHaLookupIndex,
  seen: Set<string>,
  test: (step: HouseAutomationAction) => boolean,
): boolean {
  if (seen.has(sequenceId)) return false;
  seen.add(sequenceId);
  const seq = index.scriptById.get(sequenceId)?.sequence;
  if (!seq) return false;
  return stepsHave(seq.steps, index, seen, test);
}

const waits = (step: HouseAutomationAction) => step.kind === 'wait' || step.kind === 'wait_for';

/** A wait Home Assistant would never end: in Whombat it ends the whole run after a day. */
const waitsForGood = (step: HouseAutomationAction) =>
  step.kind === 'wait_for' && step.onTimeout === 'end_run';

/** True when the sequence (or one it runs) waits somewhere. */
function sequenceWaits(sequenceId: HouseSequenceId, index: HouseHaLookupIndex, seen: Set<string>): boolean {
  return sequenceHas(sequenceId, index, seen, waits);
}

/**
 * Names each script these steps run that waits without end in Home Assistant: in Whombat that wait ends the whole
 * run after a day, the steps after the script call included, so the change belongs to the caller too.
 */
export function noteScriptsWaitingForGood(
  steps: readonly HouseAutomationAction[],
  c: TriggerConditionCollector,
): void {
  const named = new Set<string>();
  const visit = (list: readonly HouseAutomationAction[]) => {
    for (const step of list) {
      for (const nested of nestedStepLists(step)) visit(nested.steps);
      if (step.kind !== 'sequence' || named.has(step.sequenceId)) continue;
      if (!sequenceHas(step.sequenceId, c.index, new Set(), waitsForGood)) continue;
      named.add(step.sequenceId);
      const tr = c.index.scriptById.get(step.sequenceId);
      c.changes.push({ code: 'wait_limited_to_a_day', entityId: tr?.haEntityId, targetName: tr?.name });
    }
  };
  visit(steps);
}

/**
 * True when one of these steps can end the whole run: a step that stops on failure, a loop that may reach its round
 * limit, or such a step in a branch, a loop or a script it runs.
 */
function stepsCanStop(
  steps: readonly HouseAutomationAction[],
  index: HouseHaLookupIndex,
  seen: Set<string>,
): boolean {
  return steps.some(
    (step) =>
      ('onError' in step && step.onError === 'stop') ||
      (step.kind === 'repeat' && step.count === undefined) ||
      (step.kind === 'sequence' && sequenceCanStop(step.sequenceId, index, seen)) ||
      nestedStepLists(step).some((list) => stepsCanStop(list.steps, index, seen)),
  );
}

/**
 * True when a step of the sequence (or of one it runs) can end the run. In Whombat that ends the run that started
 * the sequence too, whatever that run's own step says.
 */
function sequenceCanStop(sequenceId: HouseSequenceId, index: HouseHaLookupIndex, seen: Set<string>): boolean {
  if (seen.has(sequenceId)) return false;
  seen.add(sequenceId);
  const seq = index.scriptById.get(sequenceId)?.sequence;
  if (!seq) return true;
  return stepsCanStop(seq.steps, index, seen);
}

/**
 * Settles each `script.turn_on` once the whole step list is known. Home Assistant goes on right away, and a failure
 * inside the script never reaches the caller, while Whombat runs the script in line: harmless (a listed change) when
 * nothing follows it, or when the script neither waits (the timing of what follows would shift) nor can stop on a
 * failure (that would end the rest of the run too). Otherwise it stays in Home Assistant. Steps after the branch or
 * loop a script start sits in follow it too, and so do a loop's next rounds.
 */
export function settleStartedScripts(
  steps: readonly HouseAutomationAction[],
  c: TriggerConditionCollector,
): void {
  const started = c.startedScripts;
  if (!started || started.size === 0) return;
  const done = new Set<string>();
  const visit = (list: readonly HouseAutomationAction[], followedAfter: boolean) => {
    list.forEach((step, i) => {
      const stepsFollow = followedAfter || i < list.length - 1;
      for (const nested of nestedStepLists(step)) visit(nested.steps, stepsFollow || step.kind === 'repeat');
      if (step.kind !== 'sequence' || !started.has(step)) return;
      const tr = c.index.scriptById.get(step.sequenceId);
      const target = { entityId: tr?.haEntityId, targetName: tr?.name };
      if (stepsFollow && sequenceWaits(step.sequenceId, c.index, new Set())) {
        c.reasons.push({ code: 'script_start_waits', ...target });
      } else if (stepsFollow && sequenceCanStop(step.sequenceId, c.index, new Set())) {
        c.reasons.push({ code: 'script_start_can_stop', ...target });
      } else if (!done.has(step.sequenceId)) {
        done.add(step.sequenceId);
        c.changes.push({ code: 'script_started_in_line', ...target });
      }
    });
  };
  visit(steps, false);
}

/** Whombat waits for a change (a device, a person, a helper), not for a moment on the clock. */
function isWaitForTrigger(trigger: HouseAutomationTrigger): trigger is HouseWaitForTrigger {
  return trigger.kind !== 'schedule' && trigger.kind !== 'sun';
}

/**
 * How long a wait may last and what happens when it runs out. Without a `timeout` Home Assistant waits for good;
 * Whombat waits a day at most and then ends the whole run, as if what it waited for never came, so steps that called
 * the script it sits in don't go on either.
 */
function translateWaitTimeout(
  raw: Record<string, unknown>,
  c: TriggerConditionCollector,
): Pick<HouseWaitForStep, 'timeoutSeconds' | 'continueOnTimeout' | 'onTimeout'> | null {
  const flag = raw.continue_on_timeout;
  let continueOnTimeout = true;
  if (flag === false || flag === 'false') {
    continueOnTimeout = false;
  } else if (!(flag === undefined || flag === null || flag === true || flag === 'true')) {
    c.reasons.push({ code: 'unsupported_template', platform: 'continue_on_timeout' });
    return null;
  }
  if (raw.timeout === undefined || raw.timeout === null || raw.timeout === '') {
    c.changes.push({ code: 'wait_limited_to_a_day' });
    return { timeoutSeconds: MAX_WAIT_SECONDS, continueOnTimeout: false, onTimeout: 'end_run' };
  }
  const parsed = parseHaDurationSeconds(raw.timeout);
  if (!parsed.ok) {
    c.reasons.push({
      code: parsed.templated ? 'unsupported_template' : 'duration_out_of_range',
      platform: 'timeout',
    });
    return null;
  }
  // A timeout of zero gives up at once in Home Assistant; nothing in Whombat waits like that.
  if (parsed.seconds < 1 || parsed.seconds > MAX_WAIT_SECONDS) {
    c.reasons.push({ code: 'duration_out_of_range', platform: 'timeout', detail: String(parsed.seconds) });
    return null;
  }
  if (parsed.rounded) c.changes.push({ code: 'delay_rounded' });
  return { timeoutSeconds: parsed.seconds, continueOnTimeout };
}

/** `wait_for_trigger`: the triggers it waits for, translated like an automation's own. */
function translateWaitForTrigger(
  raw: Record<string, unknown>,
  c: TriggerConditionCollector,
): HouseWaitForStep | null {
  const list = asList(raw.wait_for_trigger);
  const sub: TriggerConditionCollector = { ...c, changes: [], reasons: [] };
  const triggers = list.length > 0 ? translateHaTriggers(list, sub) : [];
  c.changes.push(...sub.changes);
  // An empty list names an automation that never starts; for a wait it is one Whombat can't wait for.
  const reasons = sub.reasons.filter((r) => r.code !== 'empty_triggers');
  if (reasons.length > 0) {
    c.reasons.push(...reasons);
    return null;
  }
  const onTheClock = triggers.find((t) => !isWaitForTrigger(t));
  if (triggers.length === 0 || onTheClock) {
    c.reasons.push({
      code: 'unsupported_action_wait_for_trigger',
      ...(onTheClock ? { detail: onTheClock.kind } : {}),
    });
    return null;
  }
  const timeout = translateWaitTimeout(raw, c);
  if (!timeout) return null;
  return { kind: 'wait_for', triggers: triggers.filter(isWaitForTrigger), ...timeout };
}

/**
 * `wait_template` comes over only as a plain check of one device (`{{ is_state('light.x', 'on') }}`, or its number
 * compared): Whombat waits until the check holds, going on at once when it already does, as Home Assistant does.
 */
function translateWaitTemplate(
  raw: Record<string, unknown>,
  c: TriggerConditionCollector,
): HouseWaitForStep | null {
  const template = raw.wait_template;
  const parsed = typeof template === 'string' ? parseSimpleHaTemplate(template) : null;
  if (!parsed?.ok || (parsed.expr.kind !== 'state_eq' && parsed.expr.kind !== 'numeric_cmp')) {
    c.reasons.push({ code: 'unsupported_action_wait_template' });
    return null;
  }
  const sub: TriggerConditionCollector = { ...c, changes: [], reasons: [] };
  const condition = translateSingleCondition(template, sub);
  c.changes.push(...sub.changes);
  if (sub.reasons.length > 0) {
    c.reasons.push(...sub.reasons);
    return null;
  }
  if (!condition || (condition.kind !== 'state' && condition.kind !== 'numeric')) {
    c.reasons.push({ code: 'unsupported_action_wait_template' });
    return null;
  }
  const timeout = translateWaitTimeout(raw, c);
  if (!timeout) return null;
  return { kind: 'wait_for', condition, ...timeout };
}

/** An `if` step. */
function ifStep(
  conditions: HouseAutomationCondition[],
  thenSteps: HouseAutomationAction[],
  elseSteps: HouseAutomationAction[] = [],
): HouseAutomationAction {
  return {
    kind: 'if',
    conditions,
    // biome-ignore lint/suspicious/noThenProperty: the model names an if's paths `then` and `else`, as Home Assistant does; it holds steps, never a function
    then: thenSteps,
    ...(elseSteps.length > 0 ? { else: elseSteps } : {}),
  };
}

/** The steps of an `if`: none when neither path does anything, the `then` steps alone when it checks nothing. */
function ifSteps(
  conditions: HouseAutomationCondition[],
  thenSteps: HouseAutomationAction[],
  elseSteps: HouseAutomationAction[],
): HouseAutomationAction[] {
  if (conditions.length === 0) return thenSteps;
  if (thenSteps.length === 0 && elseSteps.length === 0) return [];
  if (thenSteps.length === 0) {
    const holds: HouseAutomationCondition =
      conditions.length === 1 ? (conditions[0] as HouseAutomationCondition) : { kind: 'all', conditions };
    return [ifStep([{ kind: 'not', condition: holds }], elseSteps)];
  }
  return [ifStep(conditions, thenSteps, elseSteps)];
}

/** Where a list of steps sits, which decides what a check in its middle becomes and how deep branches may go. */
interface ListPlace {
  /**
   * A check that doesn't hold here ends the automation or script in Home Assistant, so it becomes a `condition`
   * step. Anywhere else (a branch, a loop's round, a `sequence` or `parallel` block) it ends only that block there.
   */
  routineTop: boolean;
  /** A leading check here may become one of the automation's own conditions. */
  canLift: boolean;
  /** This list is all the automation does, so a lone single-path `if` or `choose` may fold into its conditions. */
  onlyPath: boolean;
  /** How many branch and loop steps hold this list. */
  blocks: number;
}

function inBlock(blocks: number): ListPlace {
  return { routineTop: false, canLift: false, onlyPath: false, blocks };
}

export function translateHaActions(
  rawActions: unknown,
  c: TriggerConditionCollector,
  opts: ActionTranslationOptions,
): HouseAutomationAction[] {
  const list = asList(rawActions);
  if (list.length === 0) {
    c.reasons.push({ code: 'empty_actions' });
    return [];
  }

  let hadSideEffectOrWait = false;

  // Every list that becomes steps of its own: the watering idiom folds into one step, and the list's length is capped.
  const finishList = (steps: HouseAutomationAction[]): HouseAutomationAction[] => {
    const collapsed = collapseWateringValveTriplets(steps, c.index);
    if (collapsed.length > MAX_AUTOMATION_ACTIONS) {
      c.reasons.push({ code: 'too_many_steps', detail: String(collapsed.length) });
    }
    return collapsed;
  };

  // The steps of a branch or a loop's round, held by `blocks` branch and loop steps in all.
  const blockList = (items: unknown[], blocks: number, depth: number): HouseAutomationAction[] | null => {
    if (blocks > MAX_BLOCK_DEPTH) {
      c.reasons.push({ code: 'unsupported_action', detail: 'nesting_too_deep' });
      return null;
    }
    const out: HouseAutomationAction[] = [];
    walkList(items, out, inBlock(blocks), depth);
    return finishList(out);
  };

  // `canLift`: a check here may become one of the automation's conditions. Only while nothing has happened yet and
  // the check would end the whole run in Home Assistant too: a check inside a nested block that isn't the
  // automation's only step ends just that block there.
  const walkList = (
    items: unknown[],
    out: HouseAutomationAction[],
    place: ListPlace,
    depth: number,
  ): void => {
    if (depth > 8) {
      c.reasons.push({ code: 'unsupported_action', detail: 'nesting_too_deep' });
      return;
    }
    const onlyStep = place.onlyPath && items.length === 1;

    for (let idx = 0; idx < items.length; idx++) {
      const raw = asRecord(items[idx]);
      if (!raw) {
        c.reasons.push({ code: 'unsupported_action' });
        continue;
      }
      // Home Assistant skips an action marked `enabled: false`.
      if (!haItemEnabled(raw, c)) continue;

      const keepGoing = continueOnError(raw, c);
      if (keepGoing === null) continue;
      if (keepGoing && isContainerAction(raw)) {
        // Home Assistant would leave the block at its first failure and go on after it; Whombat can't.
        c.reasons.push({ code: 'unsupported_action', platform: 'continue_on_error' });
        continue;
      }
      const firstNew = out.length;

      // 1. Wait for a trigger, or for a plain device check
      if ('wait_for_trigger' in raw || 'wait_template' in raw) {
        const step =
          'wait_for_trigger' in raw ? translateWaitForTrigger(raw, c) : translateWaitTemplate(raw, c);
        if (step) {
          hadSideEffectOrWait = true;
          out.push(step);
        }
        continue;
      }

      // 2. Stop / Variables / Fire custom event -> stays in HA
      if ('stop' in raw) {
        c.reasons.push({ code: 'unsupported_action_stop' });
        continue;
      }
      if ('variables' in raw) {
        c.reasons.push({ code: 'unsupported_action_variables' });
        continue;
      }
      if ('event' in raw && !('action' in raw) && !('service' in raw)) {
        c.reasons.push({ code: 'unsupported_action_event', platform: String(raw.event).slice(0, 80) });
        continue;
      }

      // 3. Delay -> `HouseWaitAction`
      if ('delay' in raw) {
        const parsed = parseHaDurationSeconds(raw.delay);
        if (!parsed.ok) {
          c.reasons.push({
            code: parsed.templated ? 'unsupported_template' : 'duration_out_of_range',
            platform: 'delay',
          });
          continue;
        }
        // A wait of zero (the editor's empty duration) waits for nothing.
        if (parsed.seconds === 0 && !parsed.rounded) continue;
        if (parsed.seconds < 1 || parsed.seconds > MAX_WAIT_SECONDS) {
          c.reasons.push({
            code: 'duration_out_of_range',
            platform: 'delay',
            detail: String(parsed.seconds),
          });
          continue;
        }
        if (parsed.rounded) {
          c.changes.push({ code: 'delay_rounded' });
        }
        hadSideEffectOrWait = true;
        out.push({ kind: 'wait', seconds: parsed.seconds });
        continue;
      }

      // 4. A check between the steps: one of the automation's conditions while nothing has happened yet, a
      //    `condition` step at the top of the automation or script, and elsewhere the rest of its block runs only
      //    when it holds (Home Assistant ends just that block there).
      if ('condition' in raw && !('action' in raw) && !('service' in raw) && !('choose' in raw)) {
        if (place.canLift && opts.liftedConditions && !hadSideEffectOrWait) {
          const lifted = translateHaConditions([raw], c);
          opts.liftedConditions.push(...lifted);
          continue;
        }
        const checks = translateHaConditions([raw], c);
        if (checks.length === 0) continue;
        if (place.routineTop) {
          out.push({ kind: 'condition', conditions: checks });
          continue;
        }
        const rest = blockList(items.slice(idx + 1), place.blocks + 1, depth + 1);
        if (rest && rest.length > 0) {
          hadSideEffectOrWait = true;
          out.push(ifStep(checks, rest));
        }
        return;
      }

      // 5. `if` / `then` / `else`
      if ('if' in raw) {
        const elseItems = asList(raw.else);
        if (
          onlyStep &&
          place.canLift &&
          opts.liftedConditions !== undefined &&
          !hadSideEffectOrWait &&
          elseItems.length === 0
        ) {
          opts.liftedConditions.push(...translateHaConditions(raw.if, c));
          c.changes.push({ code: 'single_branch_flattened', from: 'if' });
          walkList(asList(raw.then), out, { ...place, onlyPath: false }, depth + 1);
          continue;
        }
        const conditions = translateHaConditions(raw.if, c);
        const thenSteps = blockList(asList(raw.then), place.blocks + 1, depth + 1);
        const elseSteps = elseItems.length > 0 ? blockList(elseItems, place.blocks + 1, depth + 1) : [];
        if (!thenSteps || !elseSteps) continue;
        const steps = ifSteps(conditions, thenSteps, elseSteps);
        if (steps.length > 0) hadSideEffectOrWait = true;
        out.push(...steps);
        continue;
      }

      // 6. `choose`: the first option whose checks hold, else `default`
      if ('choose' in raw) {
        const branches = asList(raw.choose);
        const defaultItems = asList(raw.default);
        if (
          onlyStep &&
          place.canLift &&
          opts.liftedConditions !== undefined &&
          !hadSideEffectOrWait &&
          defaultItems.length === 0 &&
          branches.length === 1
        ) {
          const branch = asRecord(branches[0]);
          if (branch) {
            opts.liftedConditions.push(...translateHaConditions(branch.conditions, c));
            c.changes.push({ code: 'single_branch_flattened', from: 'choose' });
            walkList(asList(branch.sequence), out, { ...place, onlyPath: false }, depth + 1);
            continue;
          }
        }
        if (branches.length > MAX_CHOOSE_OPTIONS) {
          c.reasons.push({ code: 'unsupported_action_choose', detail: String(branches.length) });
          continue;
        }
        const options: Array<{ conditions: HouseAutomationCondition[]; steps: HouseAutomationAction[] }> = [];
        let fallback: HouseAutomationAction[] | null = null;
        let failed = false;
        for (let i = 0; i < branches.length && !failed; i++) {
          const branch = asRecord(branches[i]);
          const conditions = branch ? translateHaConditions(branch.conditions, c) : [];
          const steps = branch ? blockList(asList(branch.sequence), place.blocks + 1, depth + 1) : null;
          if (!branch) c.reasons.push({ code: 'choose_option_unreadable' });
          if (!steps) {
            failed = true;
          } else if (conditions.length === 0) {
            // An option without checks always runs, so the options after it and the default never do.
            fallback = steps;
            break;
          } else if (steps.length > 0) {
            options.push({ conditions, steps });
          } else if (i < branches.length - 1 || defaultItems.length > 0) {
            // Home Assistant stops at an option that holds even when it does nothing; Whombat keeps no empty option.
            c.reasons.push({ code: 'choose_option_empty' });
            failed = true;
          }
        }
        if (failed) continue;
        if (fallback === null && defaultItems.length > 0) {
          fallback = blockList(defaultItems, place.blocks + 1, depth + 1);
          if (!fallback) continue;
        }
        const otherwise = fallback ?? [];
        if (options.length === 0) {
          if (otherwise.length > 0) hadSideEffectOrWait = true;
          out.push(...otherwise);
          continue;
        }
        hadSideEffectOrWait = true;
        out.push({ kind: 'choose', options, ...(otherwise.length > 0 ? { default: otherwise } : {}) });
        continue;
      }

      // 7. `repeat`: a number of times, while a check holds, or until it does (`for_each` stays in HA)
      if ('repeat' in raw) {
        const rep = asRecord(raw.repeat);
        const ways = rep ? (['count', 'while', 'until'] as const).filter((k) => k in rep) : [];
        const way = ways[0];
        if (!rep || 'for_each' in rep || ways.length !== 1 || way === undefined) {
          c.reasons.push({ code: 'unsupported_action_repeat' });
          continue;
        }
        let head:
          | { count: number }
          | { while: HouseAutomationCondition[] }
          | { until: HouseAutomationCondition[] };
        if (way === 'count') {
          if (hasTemplateSyntax(rep.count)) {
            c.reasons.push({ code: 'unsupported_template', platform: 'repeat' });
            continue;
          }
          const count = finiteNum(rep.count);
          if (count === null || !Number.isInteger(count) || count < 1 || count > MAX_REPEAT_ROUNDS) {
            c.reasons.push({
              code: 'unsupported_action_repeat',
              detail: count !== null ? String(count) : undefined,
            });
            continue;
          }
          head = { count };
        } else {
          const before = c.reasons.length;
          const checks = translateHaConditions(rep[way], c);
          if (checks.length === 0) {
            if (c.reasons.length === before)
              c.reasons.push({ code: 'unsupported_action_repeat', detail: way });
            continue;
          }
          // Home Assistant goes round for as long as the check says; Whombat ends the run after its round limit.
          c.changes.push({ code: 'repeat_rounds_limited' });
          head = way === 'while' ? { while: checks } : { until: checks };
        }
        const body = blockList(asList(rep.sequence), place.blocks + 1, depth + 1);
        if (!body || body.length === 0) continue;
        hadSideEffectOrWait = true;
        out.push({ kind: 'repeat', ...head, steps: body });
        continue;
      }

      // 8. `parallel`: one branch after the other, unless one of them waits
      if ('parallel' in raw) {
        const branches = asList(raw.parallel);
        const subStepsAll: HouseAutomationAction[] = [];
        for (const br of branches) {
          const brRec = asRecord(br);
          const brItems = brRec && 'sequence' in brRec ? asList(brRec.sequence) : [br];
          walkList(brItems, subStepsAll, inBlock(place.blocks), depth + 1);
        }
        // A script a branch runs counts too: its wait would hold up the branches after it.
        if (stepsHave(subStepsAll, c.index, new Set(), waits)) {
          c.reasons.push({ code: 'unsupported_action_parallel_with_wait' });
          continue;
        }
        if (subStepsAll.length > 0) {
          c.changes.push({ code: 'parallel_serialized', count: branches.length });
          hadSideEffectOrWait = true;
          out.push(...subStepsAll);
        }
        continue;
      }

      // 9. Inline `sequence` block: a block of its own in Home Assistant, unless it is all the automation does
      if ('sequence' in raw && !('action' in raw) && !('service' in raw)) {
        walkList(asList(raw.sequence), out, onlyStep ? place : inBlock(place.blocks), depth + 1);
        continue;
      }

      // 10. Scene shorthand `{ scene: "scene.evening" }`
      if (typeof raw.scene === 'string') {
        hadSideEffectOrWait = true;
        out.push(...translateServiceAction({ entity_id: raw.scene }, 'scene.turn_on', c));
        if (keepGoing) keepGoingFrom(out, firstNew);
        continue;
      }

      // 11. Service / action call (`action:` in HA 2024.10+ or `service:` classic)
      const svcName =
        typeof raw.action === 'string'
          ? raw.action
          : typeof raw.service === 'string'
            ? raw.service
            : typeof raw.service_template === 'string'
              ? raw.service_template
              : null;
      if (svcName !== null) {
        hadSideEffectOrWait = true;
        out.push(...translateServiceAction(raw, svcName, c));
        if (keepGoing) keepGoingFrom(out, firstNew);
        continue;
      }

      // 12. Device action (`device_id` + `domain` + `type`)
      if (
        typeof raw.device_id === 'string' &&
        typeof raw.domain === 'string' &&
        typeof raw.type === 'string'
      ) {
        hadSideEffectOrWait = true;
        out.push(...translateDeviceAction(raw, c));
        if (keepGoing) keepGoingFrom(out, firstNew);
        continue;
      }

      c.reasons.push({ code: 'unsupported_action' });
    }
  };

  const top: HouseAutomationAction[] = [];
  walkList(list, top, { routineTop: true, canLift: opts.allowConditionLift, onlyPath: true, blocks: 0 }, 0);
  return finishList(top);
}
