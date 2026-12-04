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
import { referencedTriggerIds } from '../house/automations/extended.js';
import { checkHouseForeignStepAllowed } from '../house/automations/foreign.js';
import {
  type HouseAutomationCondition,
  type HouseAutomationProgram,
  type HouseAutomationStep,
  type HouseAutomationTrigger,
  nestedStepLists,
  validateHouseAutomationStructure,
} from '../house/automations/model.js';
import { type CoreTranslator, coreTranslator } from '../i18n/catalog.js';
import type { GlanceNames } from './glance.js';
import { houseNumberWords, houseStateWords } from './house.js';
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

/** Plain-language text for conditions that carry their own names/dates (trigger id, calendar months/time). */
function describeHouseCondition(
  cond: HouseAutomationCondition,
  tr: CoreTranslator,
  negated = false,
): string | null {
  if (cond.kind === 'not') {
    return describeHouseCondition(cond.condition, tr, !negated);
  }
  if (cond.kind === 'trigger') {
    const ids = formatList(
      tr,
      cond.ids.map((id) => `“${id}”`),
      'or',
    );
    return tr.t(negated ? 'houseAuto.cond.notTrigger' : 'houseAuto.cond.trigger', { ids });
  }
  if (cond.kind === 'time') {
    const parts: string[] = [];
    if (cond.after && cond.before) {
      parts.push(tr.t('houseAuto.cond.timeBetween', { after: cond.after, before: cond.before }));
    } else if (cond.after) {
      parts.push(tr.t('houseAuto.cond.after', { time: cond.after }));
    } else if (cond.before) {
      parts.push(tr.t('houseAuto.cond.before', { time: cond.before }));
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
    if (negated || parts.length === 0) return null;
    return parts.join(' · ');
  }
  return null;
}

function describeHouseConditions(
  conditions: readonly HouseAutomationCondition[],
  tr: CoreTranslator,
): { specific: string[]; hasOther: boolean } {
  const specific: string[] = [];
  let hasOther = false;
  for (const c of conditions) {
    const text = describeHouseCondition(c, tr);
    if (text) specific.push(text);
    else hasOther = true;
  }
  return { specific, hasOther };
}

/** Short plain-language summary of one house automation trigger. */
export function houseTriggerText(
  trigger: HouseAutomationTrigger,
  locale?: string | null,
  opts?: { showId?: boolean },
): string {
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
      } else {
        text = tr.t('houseAuto.when.helperTimer', { event: trigger.event });
      }
      break;
  }
  const showId = opts?.showId ?? true;
  return showId && trigger.id ? tr.t('houseAuto.when.named', { text, id: trigger.id }) : text;
}

/** Combined trigger summary string for a house automation program. */
export function houseTriggerSummary(program: HouseAutomationProgram, locale?: string | null): string {
  const usedIds = referencedTriggerIds(program);
  return program.triggers
    .map((t) => houseTriggerText(t, locale, { showId: Boolean(t.id && usedIds.has(t.id)) }))
    .join(' · ');
}

/** Plain-language label and icon for one house automation step. */
export function houseStepSummary(
  step: HouseAutomationStep,
  agentName: string,
  tr: CoreTranslator,
): { title: string; detail: string | null; icon: AutomationFlowIcon } {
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
        detail: step.message,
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
      const { specific } = describeHouseConditions(step.conditions, tr);
      return {
        title: tr.t('houseAuto.step.condition'),
        detail: specific.length > 0 ? specific.join(' · ') : null,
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
      const { specific } = describeHouseConditions(step.conditions, tr);
      const parts = [
        ...specific,
        tr.t('houseAuto.step.then', { steps: stepTitles(step.then, agentName, tr) }),
      ];
      if (step.else)
        parts.push(tr.t('houseAuto.step.otherwise', { steps: stepTitles(step.else, agentName, tr) }));
      return { title: tr.t('houseAuto.step.if'), detail: parts.join(' · '), icon: 'act' };
    }
    case 'choose': {
      const parts = step.options.map((o, i) => {
        const { specific, hasOther } = describeHouseConditions(o.conditions, tr);
        const steps = stepTitles(o.steps, agentName, tr);
        return specific.length > 0 && !hasOther
          ? tr.t('houseAuto.step.wayWhen', { when: specific.join(' · '), steps })
          : tr.t('houseAuto.step.way', { n: i + 1, steps });
      });
      if (step.default)
        parts.push(tr.t('houseAuto.step.otherwise', { steps: stepTitles(step.default, agentName, tr) }));
      return { title: tr.t('houseAuto.step.choose'), detail: parts.join(' · '), icon: 'act' };
    }
    case 'repeat': {
      const title =
        step.count !== undefined
          ? tr.tp('houseAuto.step.repeatCount', step.count)
          : tr.t(step.while ? 'houseAuto.step.repeatWhile' : 'houseAuto.step.repeatUntil');
      const conds = step.while ?? step.until;
      const { specific } = conds ? describeHouseConditions(conds, tr) : { specific: [] };
      const body = stepTitles(step.steps, agentName, tr);
      return {
        title,
        detail: specific.length > 0 ? `${specific.join(' · ')} · ${body}` : body,
        icon: 'act',
      };
    }
  }
}

/** The titles of a branch's or loop's steps, in one line. */
function stepTitles(steps: readonly HouseAutomationStep[], agentName: string, tr: CoreTranslator): string {
  return steps.map((s) => houseStepSummary(s, agentName, tr).title).join(', ');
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
  const usedIds = referencedTriggerIds(program);
  const [first, ...others] = program.triggers;
  const tag = tr.language === 'pseudo' ? 'pseudo' : tr.locale;
  const firstText = first
    ? houseTriggerText(first, tag, { showId: Boolean(first.id && usedIds.has(first.id)) })
    : tr.t('glance.manual');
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
  const usedIds = referencedTriggerIds(program);
  const tag = tr.language === 'pseudo' ? 'pseudo' : tr.locale;
  const whenLines = program.triggers.map((t) =>
    line(houseTriggerText(t, tag, { showId: Boolean(t.id && usedIds.has(t.id)) })),
  );
  const doesLines: AutomationPlanLine[] = [];
  if (program.conditions.length > 0) {
    const { specific, hasOther } = describeHouseConditions(program.conditions, tr);
    for (const text of specific) doesLines.push(line(text));
    if (hasOther || specific.length === 0) {
      doesLines.push(line(tr.t('houseAuto.condition')));
    }
  }
  for (const step of program.steps) {
    const s = houseStepSummary(step, names.agent, tr);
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
  const usedIds = referencedTriggerIds(program);
  const tag = tr.language === 'pseudo' ? 'pseudo' : tr.locale;
  const [first, ...others] = program.triggers.map((t) =>
    houseTriggerText(t, tag, { showId: Boolean(t.id && usedIds.has(t.id)) }),
  );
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
  if (program.conditions.length > 0) {
    const { specific, hasOther } = describeHouseConditions(program.conditions, tr);
    const gateParts = [
      ...specific,
      ...(hasOther || specific.length === 0 ? [tr.t('houseAuto.condition')] : []),
    ];
    items.push({
      kind: 'gate',
      id: 'house_conditions',
      text: gateParts.join(' · '),
    });
  }
  program.steps.forEach((step, idx) => {
    const s = houseStepSummary(step, names.agent, tr);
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
