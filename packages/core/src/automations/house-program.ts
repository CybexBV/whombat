/**
 * Plain-English / localized descriptions, validation helpers, glance cards, plan sections, and step flows
 * for house automations (`AutomationDefinition.house`). Pure and shared by server, web, and mobile.
 */
import type {
  AutomationDefinition,
  AutomationDoes,
  AutomationGlance,
  AutomationGrant,
} from '../domain/automation.js';
import type { AutomationPlanLine, AutomationPlanSection } from '../domain/automation-plan.js';
import { checkHouseForeignStepAllowed } from '../house/automations/foreign.js';
import {
  type HouseAutomationCondition,
  type HouseAutomationProgram,
  type HouseAutomationStep,
  type HouseAutomationTrigger,
  type HouseNotifyAction,
  type HouseStateCondition,
  nestedStepLists,
  validateHouseAutomationStructure,
} from '../house/automations/model.js';
import { houseTimeWindow } from '../house/ha-automations/summarize.js';
import { HA_ALARM_ARMED_STATES } from '../house/ha-automations/templates.js';
import { type CoreTranslator, coreTranslator } from '../i18n/catalog.js';
import type { GlanceNames } from './glance.js';
import {
  houseAlarmStates,
  houseKnownStateWords,
  houseNumberWords,
  houseStateKey,
  houseStateWords,
} from './house.js';
import type { AutomationFlowIcon, AutomationFlowItem, PlanNames } from './plan.js';
import { describeSchedule } from './schedule.js';

function clip(text: string, max = 300): string {
  const one = text.replace(/\s+/g, ' ').trim();
  return one.length <= max ? one : `${one.slice(0, max - 1).trimEnd()}…`;
}

function line(text: string, detail: string | null = null): AutomationPlanLine {
  return { text: clip(text), detail: detail ? clip(detail) : null };
}

function formatDuration(tr: CoreTranslator, seconds: number): string {
  if (seconds % 3600 === 0) return tr.tp('houseAuto.span.hours', seconds / 3600);
  if (seconds % 60 === 0) return tr.tp('houseAuto.span.minutes', seconds / 60);
  return tr.tp('houseAuto.span.seconds', seconds);
}

/** Every step of a list and of the branches and loops inside it, depth first, with its path. */
function walkHouseSteps(
  steps: readonly HouseAutomationStep[],
  prefix = 'house.steps',
): Array<{ step: HouseAutomationStep; path: string }> {
  return steps.flatMap((step, i) => {
    const path = `${prefix}[${i}]`;
    return [
      { step, path },
      ...nestedStepLists(step).flatMap((list) => walkHouseSteps(list.steps, `${path}.${list.key}`)),
    ];
  });
}

/**
 * An alert's text as it reads before it runs: its live readings by their names, as the Home Assistant page shows
 * them, so an alert brought over earlier (whose stored preview put them in brackets) reads the same.
 */
function notifyPreview(step: HouseNotifyAction, tr: CoreTranslator): string {
  if (!step.parts?.length) return step.message;
  return step.parts
    .map((p) => {
      if (p.kind === 'text') return p.text;
      if (p.kind === 'trigger_device') {
        if (p.field === 'room') return tr.t('houseAuto.step.triggerRoom');
        if (p.field === 'name_and_room') return tr.t('houseAuto.step.triggerDeviceAndRoom');
        return tr.t('houseAuto.step.triggerDevice');
      }
      return p.label ?? tr.t('houseAuto.step.aReading');
    })
    .join('')
    .trim();
}

/** Every step of a program, the ones inside branches and loops too. */
function allHouseSteps(program: HouseAutomationProgram): HouseAutomationStep[] {
  return walkHouseSteps(program.steps).map((s) => s.step);
}

const disarms = (step: HouseAutomationStep): boolean =>
  step.kind === 'capability' && step.command.kind === 'door' && step.command.command === 'disarm';

/**
 * Whether a house automation can turn an alarm off, in a step of its own or inside a branch, a loop or a named
 * sequence it runs (`getSequence`, when the caller has them). The screens say so plainly wherever it is saved or shown.
 */
export function houseProgramCanDisarm(
  program: Pick<HouseAutomationProgram, 'steps'>,
  getSequence?: (id: string) => { steps: readonly HouseAutomationStep[] } | undefined,
): boolean {
  const seen = new Set<string>();
  const walk = (steps: readonly HouseAutomationStep[]): boolean =>
    walkHouseSteps(steps).some(({ step }) => {
      if (disarms(step)) return true;
      if (step.kind !== 'sequence' || !getSequence || seen.has(step.sequenceId)) return false;
      seen.add(step.sequenceId);
      const seq = getSequence(step.sequenceId);
      return seq ? walk(seq.steps) : false;
    });
  return walk(program.steps);
}

/** Structural and foreign-step problems of a `HouseAutomationProgram` (device allowlist runs on the server). */
export function houseProgramProblems(program: HouseAutomationProgram): string[] {
  const problems: string[] = [];
  for (const p of validateHouseAutomationStructure(program)) {
    switch (p.code) {
      case 'condition_depth_exceeded':
        problems.push(`${p.path}: conditions can be nested at most 4 levels deep.`);
        break;
      case 'duplicate_step_id':
        problems.push(`${p.path}: duplicate step id.`);
        break;
      case 'sequence_cycle':
        problems.push(`${p.path}: sequences cannot call themselves in a loop.`);
        break;
      case 'sequence_depth_exceeded':
        problems.push(`${p.path}: sequences can be nested at most 5 levels deep.`);
        break;
      case 'expanded_steps_exceeded':
        problems.push(`${p.path}: too many expanded steps (at most 500).`);
        break;
    }
  }
  for (const { step, path } of walkHouseSteps(program.steps)) {
    if (step.kind === 'foreign') {
      const check = checkHouseForeignStepAllowed(step.stepKind, step.payload);
      if (!check.ok) {
        problems.push(`${path}: ${check.message}`);
      }
    }
  }
  return problems;
}

const DAY_KEYS = [
  'houseAuto.day.0',
  'houseAuto.day.1',
  'houseAuto.day.2',
  'houseAuto.day.3',
  'houseAuto.day.4',
  'houseAuto.day.5',
  'houseAuto.day.6',
] as const;

const MONTH_KEYS = [
  'houseAuto.month.1',
  'houseAuto.month.2',
  'houseAuto.month.3',
  'houseAuto.month.4',
  'houseAuto.month.5',
  'houseAuto.month.6',
  'houseAuto.month.7',
  'houseAuto.month.8',
  'houseAuto.month.9',
  'houseAuto.month.10',
  'houseAuto.month.11',
  'houseAuto.month.12',
] as const;

function formatList(tr: CoreTranslator, items: readonly string[], joiner: 'and' | 'or' = 'and'): string {
  if (items.length <= 1) return items[0] ?? '';
  const word = tr.t(joiner === 'or' ? 'houseAuto.or' : 'houseAuto.and');
  return `${items.slice(0, -1).join(', ')} ${word} ${items.at(-1)}`;
}

/** A sentence's first letter in lower case, for a check inside another one (“one of these: it’s dark or …”). */
function lowerFirst(tr: CoreTranslator, text: string): string {
  return text.charAt(0).toLocaleLowerCase(tr.locale) + text.slice(1);
}

/** What a condition's words need beyond the translator: each trigger's own words by its id. */
interface ConditionWords {
  tr: CoreTranslator;
  triggers: ReadonlyMap<string, string>;
}

function conditionWords(
  program: { triggers: readonly HouseAutomationTrigger[] },
  tr: CoreTranslator,
): ConditionWords {
  const tag = tr.language === 'pseudo' ? 'pseudo' : tr.locale;
  const triggers = new Map<string, string>();
  for (const t of program.triggers) {
    if (t.id && !triggers.has(t.id)) triggers.set(t.id, houseTriggerText(t, tag));
  }
  return { tr, triggers };
}

const asList = (v: string | readonly string[] | undefined): readonly string[] | null =>
  v === undefined ? null : typeof v === 'string' ? [v] : v;

/** Whether a list of states is exactly every armed mode, so “any mode” says it. */
function anyArmedMode(states: readonly string[]): boolean {
  const set = new Set(states.map(houseStateKey));
  return set.size === HA_ALARM_ARMED_STATES.length && HA_ALARM_ARMED_STATES.every((s) => set.has(s));
}

/** States in the viewer's words, one of them (“on or open”), an unknown one as the source named it. */
function statesText(tr: CoreTranslator, states: readonly string[]): string {
  return formatList(
    tr,
    states.map((v) => houseKnownStateWords(v, tr.locale) ?? `“${v}”`),
    'or',
  );
}

/** A device's state check, turned round when `negated`: the alarm by its modes, any other device by its states. */
function stateCheckText(cond: HouseStateCondition, tr: CoreTranslator, negated: boolean): string {
  const is = asList(cond.is);
  const states = is ?? asList(cond.isNot) ?? [];
  const not = negated !== (is === null);
  if (houseAlarmStates(states)) {
    if (anyArmedMode(states)) return tr.t(not ? 'houseAuto.cond.alarmNotArmed' : 'houseAuto.cond.alarmArmed');
    return tr.t(not ? 'houseAuto.cond.alarmIsNot' : 'houseAuto.cond.alarmIs', {
      states: statesText(tr, states),
    });
  }
  return tr.t(not ? 'houseAuto.cond.stateIsNot' : 'houseAuto.cond.stateIs', {
    states: statesText(tr, states),
  });
}

/** A “none of these” over device checks that all name the same states: one line with how many devices. */
function noneOfText(conds: readonly HouseAutomationCondition[], tr: CoreTranslator): string | null {
  if (conds.length < 2) return null;
  const lists = conds.map((c) => (c.kind === 'state' && c.is !== undefined ? asList(c.is) : null));
  const first = lists[0];
  if (!first || lists.some((l) => !l || l.join() !== first.join()) || anyArmedMode(first)) return null;
  return tr.t('houseAuto.cond.noneOf', { count: conds.length, states: statesText(tr, first) });
}

/**
 * Plain words for one condition of a house automation, turned round when `negated`. Devices aren't named on these
 * pages (“a house device”), so the words say what each check looks at: the alarm by its modes, a reading by its
 * number, a time, a person, the sun, a helper, the trigger that started the run by that trigger's own words.
 */
function describeHouseCondition(cond: HouseAutomationCondition, w: ConditionWords, negated = false): string {
  const { tr } = w;
  const turned = (text: string) => tr.t('houseAuto.cond.not', { check: lowerFirst(tr, text) });
  const nested = (conds: readonly HouseAutomationCondition[], joiner: 'and' | 'or') =>
    formatList(
      tr,
      conds.map((c) => lowerFirst(tr, describeHouseCondition(c, w))),
      joiner,
    );
  switch (cond.kind) {
    case 'not':
      if (!negated && cond.condition.kind === 'any') {
        return (
          noneOfText(cond.condition.conditions, tr) ??
          tr.t('houseAuto.cond.noneOfThese', { checks: nested(cond.condition.conditions, 'or') })
        );
      }
      return describeHouseCondition(cond.condition, w, !negated);
    case 'all': {
      const text = tr.t('houseAuto.cond.allOf', { checks: nested(cond.conditions, 'and') });
      return negated ? turned(text) : text;
    }
    case 'any': {
      const window = houseTimeWindow(cond.conditions);
      if (window) return describeHouseCondition(window, w, negated);
      if (negated) return describeHouseCondition({ kind: 'not', condition: cond }, w);
      return tr.t('houseAuto.cond.oneOf', { checks: nested(cond.conditions, 'or') });
    }
    case 'state':
      return stateCheckText(cond, tr, negated);
    case 'numeric': {
      const above = cond.above !== undefined ? houseNumberWords(cond.above, tr.locale) : null;
      const below = cond.below !== undefined ? houseNumberWords(cond.below, tr.locale) : null;
      if (above !== null && below !== null) {
        return tr.t(negated ? 'houseAuto.cond.notBetween' : 'houseAuto.cond.between', { above, below });
      }
      if (above !== null)
        return tr.t(negated ? 'houseAuto.cond.notAbove' : 'houseAuto.cond.above', { above });
      return tr.t(negated ? 'houseAuto.cond.notBelow' : 'houseAuto.cond.below', { below: below ?? '' });
    }
    case 'presence': {
      const flip = {
        person_home: 'person_away',
        person_away: 'person_home',
        anyone_home: 'everyone_away',
        everyone_away: 'anyone_home',
      } as const;
      return tr.t(`houseAuto.cond.presence.${negated ? flip[cond.match] : cond.match}`);
    }
    case 'sun': {
      if ('is' in cond) {
        const day = (cond.is === 'day') !== negated;
        return tr.t(day ? 'houseAuto.cond.day' : 'houseAuto.cond.night');
      }
      const sun = (e: 'sunrise' | 'sunset') =>
        tr.t(e === 'sunrise' ? 'houseAuto.when.sunriseWord' : 'houseAuto.when.sunsetWord');
      const parts: string[] = [];
      if (cond.after) parts.push(tr.t('houseAuto.cond.after', { time: sun(cond.after) }));
      if (cond.before) parts.push(tr.t('houseAuto.cond.before', { time: sun(cond.before) }));
      const text = parts.join(' · ');
      return negated ? turned(text) : text;
    }
    case 'helper': {
      if (cond.check === 'mode') {
        return tr.t(cond.is !== negated ? 'houseAuto.cond.helperOn' : 'houseAuto.cond.helperOff');
      }
      if (cond.check === 'schedule') {
        return tr.t(
          cond.is !== negated ? 'houseAuto.cond.helperScheduleOn' : 'houseAuto.cond.helperScheduleOff',
        );
      }
      if (cond.check === 'select') {
        const is = asList(cond.is);
        const vals = is ?? asList(cond.isNot) ?? [];
        const not = negated !== (is === null);
        return tr.t(not ? 'houseAuto.cond.helperSelectIsNot' : 'houseAuto.cond.helperSelectIs', {
          values: formatList(
            tr,
            vals.map((v) => `“${v}”`),
            'or',
          ),
        });
      }
      if (cond.check === 'text') {
        const is = asList(cond.is);
        const vals = is ?? asList(cond.isNot) ?? [];
        const not = negated !== (is === null);
        return tr.t(not ? 'houseAuto.cond.helperTextIsNot' : 'houseAuto.cond.helperTextIs', {
          values: formatList(
            tr,
            vals.map((v) => `“${v}”`),
            'or',
          ),
        });
      }
      if (cond.check === 'datetime') {
        if (cond.is !== undefined) {
          return tr.t(negated ? 'houseAuto.cond.helperDatetimeIsNot' : 'houseAuto.cond.helperDatetimeIs', {
            value: cond.is,
          });
        }
        if (cond.isNot !== undefined) {
          return tr.t(negated ? 'houseAuto.cond.helperDatetimeIs' : 'houseAuto.cond.helperDatetimeIsNot', {
            value: cond.isNot,
          });
        }
        const text =
          cond.relation === 'after'
            ? tr.t('houseAuto.cond.helperDatetimeAfterNow')
            : tr.t('houseAuto.cond.helperDatetimeBeforeNow');
        return negated ? turned(text) : text;
      }
      let text: string;
      if (cond.check === 'timer') {
        text = tr.t('houseAuto.cond.helperTimer', { status: tr.t(`houseAuto.cond.timer.${cond.status}`) });
      } else if (cond.equals !== undefined) {
        text = tr.t('houseAuto.cond.helperEquals', { value: houseNumberWords(cond.equals, tr.locale) });
      } else if (cond.above !== undefined) {
        text = tr.t('houseAuto.cond.helperAbove', { above: houseNumberWords(cond.above, tr.locale) });
      } else {
        text = tr.t('houseAuto.cond.helperBelow', { below: houseNumberWords(cond.below ?? 0, tr.locale) });
      }
      return negated ? turned(text) : text;
    }
    case 'wait_timed_out':
      return tr.t(negated ? 'houseAuto.cond.waitCame' : 'houseAuto.cond.waitTimedOut');
    case 'trigger': {
      // The trigger's own words (“When a house device is open”), never the id the person never named.
      const named = [...new Set(cond.ids.map((id) => w.triggers.get(id)))];
      const ids = formatList(
        tr,
        named.map((t) => (t ? `“${t}”` : tr.t('houseAuto.cond.someTrigger'))),
        'or',
      );
      return tr.t(negated ? 'houseAuto.cond.notTrigger' : 'houseAuto.cond.trigger', { ids });
    }
    case 'time': {
      const parts: string[] = [];
      const afterText = cond.after ?? (cond.afterHelperId ? tr.t('houseAuto.cond.aSavedTime') : undefined);
      const beforeText = cond.before ?? (cond.beforeHelperId ? tr.t('houseAuto.cond.aSavedTime') : undefined);
      if (afterText && beforeText) {
        parts.push(tr.t('houseAuto.cond.timeBetween', { after: afterText, before: beforeText }));
      } else if (afterText) {
        parts.push(tr.t('houseAuto.cond.after', { time: afterText }));
      } else if (beforeText) {
        parts.push(tr.t('houseAuto.cond.before', { time: beforeText }));
      }
      if (cond.days?.length) {
        const days = cond.days.flatMap((d) => {
          const key = DAY_KEYS[d];
          return key ? [tr.t(key)] : [];
        });
        parts.push(tr.t('houseAuto.cond.onDays', { days: formatList(tr, days) }));
      }
      if (cond.months?.length) {
        const months = formatList(
          tr,
          cond.months.flatMap((m) => {
            const key = MONTH_KEYS[m - 1];
            return key ? [tr.t(key)] : [];
          }),
        );
        if (negated && parts.length === 0) {
          return tr.t('houseAuto.cond.notInMonths', { months });
        }
        parts.push(tr.t('houseAuto.cond.inMonths', { months }));
      }
      const text = parts.join(' · ');
      return negated ? turned(text) : text;
    }
  }
}

/** The states a check says its device is not in, or null when it says something else. */
function notStates(cond: HouseAutomationCondition): readonly string[] | null {
  if (cond.kind === 'state' && cond.is === undefined) return asList(cond.isNot);
  if (cond.kind === 'not' && cond.condition.kind === 'state' && cond.condition.is !== undefined) {
    return asList(cond.condition.is);
  }
  return null;
}

/**
 * The checks of a condition list, each in words: an `all` opens into its own checks, and devices next to each other
 * that must each not be in the same state read as one line (“None of 2 house devices is on”), as on the Home
 * Assistant page, instead of the same sentence twice.
 */
function describeHouseConditions(
  conditions: readonly HouseAutomationCondition[],
  w: ConditionWords,
): string[] {
  const flat: HouseAutomationCondition[] = [];
  const open = (list: readonly HouseAutomationCondition[]) => {
    for (const c of list) {
      if (c.kind === 'all') open(c.conditions);
      else flat.push(c);
    }
  };
  open(conditions);
  const lines: string[] = [];
  for (let i = 0; i < flat.length; ) {
    const states = notStates(flat[i] as HouseAutomationCondition);
    let end = i + 1;
    while (
      states &&
      end < flat.length &&
      notStates(flat[end] as HouseAutomationCondition)?.join() === states.join()
    ) {
      end++;
    }
    if (states && end - i >= 2 && !anyArmedMode(states)) {
      lines.push(w.tr.t('houseAuto.cond.noneOf', { count: end - i, states: statesText(w.tr, states) }));
    } else {
      end = i + 1;
      lines.push(describeHouseCondition(flat[i] as HouseAutomationCondition, w));
    }
    i = end;
  }
  return lines;
}

/** Short plain-language summary of one house automation trigger. */
export function houseTriggerText(trigger: HouseAutomationTrigger, locale?: string | null): string {
  const tr = coreTranslator(locale);
  let text: string;
  switch (trigger.kind) {
    case 'state':
      text = trigger.forSeconds
        ? tr.t('houseAuto.when.stateFor', {
            state: houseStateWords(trigger.to, tr.locale),
            duration: formatDuration(tr, trigger.forSeconds),
          })
        : tr.t('houseAuto.when.state', { state: houseStateWords(trigger.to, tr.locale) });
      break;
    case 'numeric':
      if (trigger.above !== undefined && trigger.below !== undefined) {
        text = tr.t('houseAuto.when.numericBetween', {
          above: houseNumberWords(trigger.above, tr.locale),
          below: houseNumberWords(trigger.below, tr.locale),
        });
      } else if (trigger.above !== undefined) {
        text = tr.t('houseAuto.when.numericAbove', { above: houseNumberWords(trigger.above, tr.locale) });
      } else {
        text = tr.t('houseAuto.when.numericBelow', {
          below: houseNumberWords(trigger.below ?? 0, tr.locale),
        });
      }
      break;
    case 'sun': {
      const base =
        trigger.event === 'sunrise' ? tr.t('houseAuto.when.sunrise') : tr.t('houseAuto.when.sunset');
      if (!trigger.offsetMinutes) {
        text = base;
      } else {
        const mins = Math.abs(trigger.offsetMinutes);
        // The bare word (“sunset”), not the whole phrase: “15 min before sunset”.
        const event =
          trigger.event === 'sunrise'
            ? tr.t('houseAuto.when.sunriseWord')
            : tr.t('houseAuto.when.sunsetWord');
        text =
          trigger.offsetMinutes < 0
            ? tr.t('houseAuto.when.sunOffsetBefore', { minutes: mins, event })
            : tr.t('houseAuto.when.sunOffsetAfter', { minutes: mins, event });
      }
      break;
    }
    case 'schedule': {
      const tz = trigger.timeZone ?? 'UTC';
      const spec =
        trigger.schedule.kind === 'cron'
          ? { kind: 'cron' as const, expr: trigger.schedule.expr }
          : { kind: 'interval' as const, everyMinutes: Math.max(5, trigger.schedule.everyMinutes) };
      text =
        trigger.schedule.kind === 'interval' && trigger.schedule.everyMinutes < 5
          ? `Every ${formatDuration(tr, trigger.schedule.everyMinutes * 60)}`
          : describeSchedule(spec, tz, locale);
      break;
    }
    case 'event':
      text = trigger.eventKind
        ? tr.t('houseAuto.when.eventKind', { kind: trigger.eventKind })
        : tr.t('houseAuto.when.event');
      break;
    case 'presence':
      text = tr.t(`houseAuto.when.presence.${trigger.event}`);
      break;
    case 'helper':
      if (trigger.change === 'mode') {
        text = trigger.to ? tr.t('houseAuto.when.helperModeOn') : tr.t('houseAuto.when.helperModeOff');
      } else if (trigger.change === 'numeric') {
        text = tr.t('houseAuto.when.helperNumber');
      } else if (trigger.change === 'timer') {
        text = tr.t('houseAuto.when.helperTimer', { event: trigger.event });
      } else if (trigger.change === 'select') {
        text = tr.t('houseAuto.when.helperSelect', { option: trigger.to });
      } else if (trigger.change === 'text') {
        text = tr.t('houseAuto.when.helperText');
      } else if (trigger.change === 'datetime') {
        text = tr.t('houseAuto.when.helperDatetime');
      } else if (trigger.change === 'datetime_at') {
        text = tr.t('houseAuto.when.helperDatetimeAt');
      } else {
        text = trigger.to
          ? tr.t('houseAuto.when.helperScheduleOn')
          : tr.t('houseAuto.when.helperScheduleOff');
      }
      break;
  }
  // Never its id: the person never named it. A check on which trigger started the run says the trigger's words.
  return text;
}

/** Combined trigger summary string for a house automation program. */
export function houseTriggerSummary(program: HouseAutomationProgram, locale?: string | null): string {
  return program.triggers.map((t) => houseTriggerText(t, locale)).join(' · ');
}

/**
 * Plain-language label and icon for one house automation step. `triggers` are its program's, so a check on which one
 * started the run says that trigger's words.
 */
export function houseStepSummary(
  step: HouseAutomationStep,
  agentName: string,
  tr: CoreTranslator,
  triggers: readonly HouseAutomationTrigger[] = [],
): { title: string; detail: string | null; icon: AutomationFlowIcon } {
  return stepSummary(step, agentName, conditionWords({ triggers }, tr));
}

function stepSummary(
  step: HouseAutomationStep,
  agentName: string,
  w: ConditionWords,
): { title: string; detail: string | null; icon: AutomationFlowIcon } {
  const { tr } = w;
  switch (step.kind) {
    case 'capability': {
      const dur = step.durationSeconds
        ? tr.t('houseAuto.step.forDuration', { duration: formatDuration(tr, step.durationSeconds) })
        : null;
      const cmd = step.command;
      switch (cmd.kind) {
        case 'turn_on':
          if (cmd.rgb !== undefined) {
            return {
              title: tr.t(
                cmd.white !== undefined ? 'houseAuto.step.turnOnColorWhite' : 'houseAuto.step.turnOnColor',
              ),
              detail: dur,
              icon: 'act',
            };
          }
          return { title: tr.t('houseAuto.step.turnOn'), detail: dur, icon: 'act' };
        case 'turn_off':
          return { title: tr.t('houseAuto.step.turnOff'), detail: dur, icon: 'act' };
        case 'toggle':
          return { title: tr.t('houseAuto.step.toggle'), detail: dur, icon: 'act' };
        case 'set_brightness':
          return {
            title: tr.t('houseAuto.step.brightness', { value: houseNumberWords(cmd.brightness, tr.locale) }),
            detail: dur,
            icon: 'act',
          };
        case 'set_color':
          return {
            title: tr.t(cmd.white !== undefined ? 'houseAuto.step.colorWhite' : 'houseAuto.step.color'),
            detail: dur,
            icon: 'act',
          };
        case 'set_color_temp':
          return {
            title: tr.t('houseAuto.step.colorTemp', { value: cmd.colorTempK }),
            detail: dur,
            icon: 'act',
          };
        case 'set_temperature':
          return {
            title: tr.t('houseAuto.step.temperature', {
              value: houseNumberWords(cmd.temperature, tr.locale),
            }),
            detail: dur,
            icon: 'act',
          };
        case 'set_cover':
          if (cmd.position !== undefined) {
            return {
              title: tr.t('houseAuto.step.position', { value: houseNumberWords(cmd.position, tr.locale) }),
              detail: dur,
              icon: 'act',
            };
          }
          return { title: tr.t('houseAuto.step.capability'), detail: dur, icon: 'act' };
        case 'set_media': {
          if (cmd.source !== undefined) {
            return {
              title: tr.t('houseAuto.step.mediaSource', { source: cmd.source }),
              detail: dur,
              icon: 'act',
            };
          }
          if (cmd.volume !== undefined) {
            return {
              title: tr.t('houseAuto.step.mediaVolume', { value: cmd.volume }),
              detail: dur,
              icon: 'act',
            };
          }
          const keyByCommand = {
            play: 'houseAuto.step.mediaPlay',
            pause: 'houseAuto.step.mediaPause',
            next: 'houseAuto.step.mediaNext',
            previous: 'houseAuto.step.mediaPrevious',
            mute: 'houseAuto.step.mediaMute',
            unmute: 'houseAuto.step.mediaUnmute',
          } as const;
          return {
            title: tr.t(cmd.command ? keyByCommand[cmd.command] : 'houseAuto.step.capability'),
            detail: dur,
            icon: 'act',
          };
        }
        case 'door':
          if (cmd.command === 'lock') return { title: tr.t('houseAuto.step.lock'), detail: dur, icon: 'act' };
          if (cmd.command === 'arm_home')
            return { title: tr.t('houseAuto.step.armHome'), detail: dur, icon: 'act' };
          if (cmd.command === 'arm_away')
            return { title: tr.t('houseAuto.step.armAway'), detail: dur, icon: 'act' };
          if (cmd.command === 'arm_night')
            return { title: tr.t('houseAuto.step.armNight'), detail: dur, icon: 'act' };
          if (cmd.command === 'disarm')
            return { title: tr.t('houseAuto.step.disarm'), detail: dur, icon: 'act' };
          return { title: tr.t('houseAuto.step.capability'), detail: dur, icon: 'act' };
        default:
          return { title: tr.t('houseAuto.step.capability'), detail: dur, icon: 'act' };
      }
    }
    case 'scene':
      return { title: tr.t('houseAuto.step.scene'), detail: null, icon: 'act' };
    case 'helper':
      return { title: tr.t('houseAuto.step.helper'), detail: null, icon: 'act' };
    case 'wait':
      return {
        title: tr.t('houseAuto.step.wait', { duration: formatDuration(tr, step.seconds) }),
        detail: null,
        icon: 'wait',
      };
    case 'notify':
      return {
        title:
          step.title ?? tr.t(step.parts?.length ? 'houseAuto.step.notifyReading' : 'houseAuto.step.notify'),
        detail: notifyPreview(step, tr),
        icon: 'post',
      };
    case 'sequence':
      return { title: tr.t('houseAuto.step.sequence'), detail: null, icon: 'act' };
    case 'foreign':
      if (step.stepKind === 'post_message') {
        const text = typeof step.payload.text === 'string' ? step.payload.text : null;
        return { title: tr.t('houseAuto.step.foreignPost'), detail: text, icon: 'post' };
      }
      if (step.stepKind === 'dispatch_agent') {
        const prompt = typeof step.payload.prompt === 'string' ? step.payload.prompt : null;
        return {
          title: tr.t('houseAuto.step.foreignAgent', { agent: agentName }),
          detail: prompt,
          icon: 'agent',
        };
      }
      if (step.stepKind === 'request_approval') {
        const title = typeof step.payload.title === 'string' ? step.payload.title : null;
        return { title: title ?? tr.t('houseAuto.step.foreignApproval'), detail: null, icon: 'ask' };
      }
      return { title: tr.t('houseAuto.step.capability'), detail: null, icon: 'act' };
    case 'condition': {
      const checks = describeHouseConditions(step.conditions, w);
      return {
        title: tr.t('houseAuto.step.condition'),
        detail: checks.length > 0 ? checks.join(' · ') : null,
        icon: 'act',
      };
    }
    case 'wait_for':
      return {
        title: tr.t(step.triggers ? 'houseAuto.step.waitForEvent' : 'houseAuto.step.waitForState'),
        detail: tr.t('houseAuto.step.atMost', { duration: formatDuration(tr, step.timeoutSeconds) }),
        icon: 'wait',
      };
    case 'if': {
      const parts = [
        ...describeHouseConditions(step.conditions, w),
        tr.t('houseAuto.step.then', { steps: stepTitles(step.then, agentName, w) }),
      ];
      if (step.else)
        parts.push(tr.t('houseAuto.step.otherwise', { steps: stepTitles(step.else, agentName, w) }));
      return { title: tr.t('houseAuto.step.if'), detail: parts.join(' · '), icon: 'act' };
    }
    case 'choose': {
      const parts = step.options.map((o, i) => {
        const checks = describeHouseConditions(o.conditions, w);
        const steps = stepTitles(o.steps, agentName, w);
        return checks.length > 0
          ? tr.t('houseAuto.step.wayWhen', { when: checks.join(' · '), steps })
          : tr.t('houseAuto.step.way', { n: i + 1, steps });
      });
      if (step.default)
        parts.push(tr.t('houseAuto.step.otherwise', { steps: stepTitles(step.default, agentName, w) }));
      return { title: tr.t('houseAuto.step.choose'), detail: parts.join(' · '), icon: 'act' };
    }
    case 'repeat': {
      const title =
        step.count !== undefined
          ? tr.tp('houseAuto.step.repeatCount', step.count)
          : tr.t(step.while ? 'houseAuto.step.repeatWhile' : 'houseAuto.step.repeatUntil');
      const conds = step.while ?? step.until;
      const checks = conds ? describeHouseConditions(conds, w) : [];
      const body = stepTitles(step.steps, agentName, w);
      return {
        title,
        detail: checks.length > 0 ? `${checks.join(' · ')} · ${body}` : body,
        icon: 'act',
      };
    }
  }
}

/** The titles of a branch's or loop's steps, in one line. */
function stepTitles(steps: readonly HouseAutomationStep[], agentName: string, w: ConditionWords): string {
  return steps.map((s) => stepSummary(s, agentName, w).title).join(', ');
}

/** Whether a house automation posts anything into Chat. */
export function houseProgramPostsToChat(program: HouseAutomationProgram): boolean {
  return allHouseSteps(program).some(
    (s) =>
      s.kind === 'notify' ||
      (s.kind === 'foreign' && (s.stepKind === 'post_message' || s.stepKind === 'dispatch_agent')),
  );
}

/** The program of a definition the caller already knows is a house automation. */
function programOf(definition: AutomationDefinition): HouseAutomationProgram {
  if (!definition.house) throw new Error('Not a house automation.');
  return definition.house;
}

/** Glance summary for a house automation row on the unified Automations list. */
export function houseAutomationGlance(
  definition: AutomationDefinition,
  names: GlanceNames,
  tr: CoreTranslator,
): AutomationGlance {
  const program = programOf(definition);
  const [first, ...others] = program.triggers;
  const tag = tr.language === 'pseudo' ? 'pseudo' : tr.locale;
  const firstText = first ? houseTriggerText(first, tag) : tr.t('glance.manual');
  const trigger = others.length
    ? tr.t('glance.andMore', { trigger: firstText, n: others.length })
    : firstText;
  const steps = allHouseSteps(program);
  const does: AutomationDoes[] = [];
  if (
    steps.some(
      (s) => s.kind === 'capability' || s.kind === 'scene' || s.kind === 'sequence' || s.kind === 'helper',
    )
  ) {
    does.push('act');
  }
  if (steps.some((s) => s.kind === 'notify' || (s.kind === 'foreign' && s.stepKind === 'post_message'))) {
    does.push('post');
  }
  const hasAgent =
    steps.some((s) => s.kind === 'foreign' && s.stepKind === 'dispatch_agent') ||
    definition.steps.some((s) => s.kind === 'dispatch_agent');
  if (hasAgent) does.push('agent');
  if (
    steps.some((s) => s.kind === 'foreign' && s.stepKind === 'request_approval') ||
    definition.steps.some((s) => s.kind === 'request_approval')
  ) {
    does.push('approval');
  }
  const room = clip(names.conversationTitle(definition.conversationId) ?? tr.t('trigger.privateRoom'), 120);
  const unique = [...new Set(does)];
  const tones: Record<AutomationDoes, 'plain' | 'changes' | 'merges'> = {
    assess: 'plain',
    review: 'plain',
    answer: 'plain',
    check: 'plain',
    instructions: 'plain',
    agent: 'plain',
    post: 'plain',
    approval: 'plain',
    comment: 'plain',
    write_back: 'plain',
    callback: 'changes',
    open_pr: 'changes',
    fix_ask: 'changes',
    fix_auto: 'changes',
    merge: 'merges',
    reply: 'changes',
    act: 'changes',
  };
  return {
    source: 'house',
    repo: null,
    trigger: clip(trigger, 160),
    agentStep: hasAgent,
    room,
    does: (['plain', 'changes', 'merges'] as const).flatMap((tone) =>
      unique.filter((id) => tones[id] === tone).map((id) => ({ id, label: tr.t(`glance.does.${id}`), tone })),
    ),
  };
}

/** Plan card sections for a house automation proposed by Dusty. */
export function housePlanSections(
  definition: AutomationDefinition,
  _grants: readonly AutomationGrant[],
  names: PlanNames,
  tr: CoreTranslator,
): AutomationPlanSection[] {
  const program = programOf(definition);
  const tag = tr.language === 'pseudo' ? 'pseudo' : tr.locale;
  const whenLines = program.triggers.map((t) => line(houseTriggerText(t, tag)));
  const w = conditionWords(program, tr);
  const doesLines: AutomationPlanLine[] = describeHouseConditions(program.conditions, w).map((text) =>
    line(text),
  );
  for (const step of program.steps) {
    const s = stepSummary(step, names.agent, w);
    doesLines.push(line(s.title, s.detail));
  }
  if (houseProgramCanDisarm(program) || names.houseCanDisarm)
    doesLines.push(line(tr.t('houseAuto.canDisarm')));
  const asks: AutomationPlanLine[] = [];
  for (const step of allHouseSteps(program)) {
    if (step.kind === 'foreign' && step.stepKind === 'request_approval') {
      const title =
        typeof step.payload.title === 'string' ? step.payload.title : tr.t('houseAuto.step.foreignApproval');
      asks.push(line(title));
    }
  }
  if (!asks.length) {
    asks.push(line(tr.t('plan.ask.nothingOutside')));
  }
  const room = names.conversationTitle(definition.conversationId) ?? tr.t('plan.chat');
  const posts = houseProgramPostsToChat(program)
    ? [line(tr.t('plan.thread.eachRun', { room }))]
    : [line(tr.t('plan.thread.none'))];
  const limits = [line(tr.tp('houseAuto.limit.runsPerHour', program.maxRunsPerHour))];
  return [
    { id: 'when', label: tr.t('plan.section.when'), lines: whenLines },
    { id: 'does', label: tr.t('plan.section.house'), lines: doesLines },
    { id: 'asks', label: tr.t('plan.section.asks'), lines: asks },
    { id: 'posts', label: tr.t('plan.section.posts'), lines: posts },
    { id: 'limits', label: tr.t('plan.section.limits'), lines: limits },
  ];
}

/** Step-by-step flow items for the web and phone automation detail screen. */
export function houseAutomationFlow(
  definition: AutomationDefinition,
  names: PlanNames,
  tr: CoreTranslator,
): AutomationFlowItem[] {
  const program = programOf(definition);
  const tag = tr.language === 'pseudo' ? 'pseudo' : tr.locale;
  const [first, ...others] = program.triggers.map((t) => houseTriggerText(t, tag));
  const w = conditionWords(program, tr);
  const room = names.conversationTitle(definition.conversationId) ?? tr.t('plan.chat');
  const postLine = houseProgramPostsToChat(program)
    ? tr.t('plan.thread.eachRun', { room })
    : tr.t('plan.thread.none');
  const items: AutomationFlowItem[] = [
    {
      kind: 'when',
      text: first ?? tr.t('plan.when.manual'),
      details: [
        ...others.map((o) => tr.t('flow.or', { text: o.charAt(0).toLowerCase() + o.slice(1) })),
        postLine,
      ],
      // Said up front, where the page starts, and so it stands out: it can switch the house's alarm off.
      ...(houseProgramCanDisarm(program) || names.houseCanDisarm
        ? { warning: tr.t('houseAuto.canDisarm') }
        : {}),
    },
  ];
  const checks = describeHouseConditions(program.conditions, w);
  if (checks.length > 0) {
    items.push({
      kind: 'gate',
      id: 'house_conditions',
      text: checks.join(' · '),
    });
  }
  program.steps.forEach((step, idx) => {
    const s = stepSummary(step, names.agent, w);
    items.push({
      kind: 'step',
      id: step.id ?? `step_${idx + 1}`,
      icon: s.icon,
      title: s.title,
      details: s.detail ? [s.detail] : [],
      marks: [
        ...(walkHouseSteps([step]).some(
          ({ step: s }) => s.kind === 'capability' || s.kind === 'scene' || s.kind === 'sequence',
        )
          ? [{ label: tr.t('houseAuto.mark.inHouse'), tone: 'changes' as const }]
          : []),
        ...(walkHouseSteps([step]).some(({ step: s }) => disarms(s))
          ? [{ label: tr.t('houseAuto.mark.disarms'), tone: 'merges' as const }]
          : []),
      ],
    });
  });
  return items;
}
