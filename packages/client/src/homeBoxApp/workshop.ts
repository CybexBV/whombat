/**
 * The routine workshop (Home API 2.21, `rules.workshop`) as the apps show it, without React: who sees it, which parts of
 * an automation a template may let people choose, the typed parameters those choices become, the typed answers a person
 * gives when using one, and the dry run, a run's deliveries and skipped runs in words. Everything here is checked again
 * by the Home box; the apps use the contract's own `templateSlotProblems` and `instantiateTemplate`, so a person sees a
 * problem before anything is sent.
 */
import { formatLocaleList, formatLocaleOf } from '@whombat/core/i18n';
import {
  ButtonPress,
  CLOCK_DAY_END,
  type DryRun,
  HOME_RULES_WORKSHOP_MINOR,
  INCIDENT_ACKNOWLEDGE,
  type InstanceProblem,
  instantiateTemplate,
  Name,
  PLACE_MODES,
  type PlaceMode,
  type Reading,
  type ReviewedHold,
  RULE_NOTIFY_SAYS_MAX,
  RULE_NOTIFY_TITLE_MAX,
  type RuleBody,
  type RuleDo,
  type RuleIf,
  type RulesWorkshopOutput,
  type RuleWhen,
  type RunReading,
  TEMPLATE_HOLD_MAX_SECONDS,
  TEMPLATE_PARAMS_MAX,
  TEMPLATE_SLOTS_MAX,
  type TemplateArg,
  type TemplateArgValue,
  type TemplateField,
  TemplateHold,
  TemplateParam,
  type TemplateParamKind,
  type TemplatePart,
  type TemplateSlot,
  templateSlotProblems,
  type WorkshopTemplate,
  workshopRouteAllowed,
} from '@whombat/home-api/v2';
import { homeAlarmRuleText } from '../homeBox/alarmRules';
import { homePressText } from '../homeBox/buttons';
import { formatHomeNumber, formatHomeReading, formatHomeStateWord } from '../homeBox/format';
import { homeCapital, homeLightingSpoken, homeSetOptionsText, homeTimeIfWords } from '../homeBox/lightSteps';
import { type HomeMediaNames, homeMediaStepText, NO_MEDIA_NAMES } from '../homeBox/mediaSteps';
import { homeRuleEditorWords, homeWeekdays } from '../homeBox/ruleEditor';
import type {
  HomeEditorChoices,
  HomeEditorRoom,
  HomeEditorValue,
  HomeWeekday,
  HomeWhenForm,
} from '../homeBox/ruleForm';
import { type HomeRuleNames, homeRunTime, NO_RULE_NAMES } from '../homeBox/rules';
import { homeClock, homeDayKey } from '../homeBox/when';
import { fillWords } from './words';
import { homeWorkshopWords } from './workshopWords';

export { HOME_RULES_WORKSHOP_MINOR, workshopRouteAllowed };

/** An automation of steps: the only kind a template takes or makes. */
export type HomeStepsBody = Extract<RuleBody, { kind: 'steps' }>;
export type HomeWorkshopTemplate = WorkshopTemplate;
type Instance = Extract<RulesWorkshopOutput, { status: 'instance' }>;
type Deliveries = Extract<RulesWorkshopOutput, { status: 'deliveries' }>;
type Skipped = Extract<RulesWorkshopOutput, { status: 'skipped' }>;
export type HomeWorkshopRefusal = Extract<RulesWorkshopOutput, { status: 'refused' }>['why'];

/** What the workshop's words read: the page's language and clock, and the names a home gives its things. */
export interface HomeWorkshopContext {
  locale?: string | null;
  now?: Date;
  timeZone?: string;
  names?: HomeRuleNames;
  /** The values, scenes and people a person may pick; null until they are read. */
  choices?: HomeEditorChoices | null;
  /** The rule these parts are of, to name its alerts and their answers (2.30); absent where none is known. */
  body?: RuleBody | null;
  /**
   * The minor of Home API 2 the Home box speaks, where it decides what is offered: from 2.32 a template may offer a
   * manual override. Absent: nothing new is offered, and what a template has is kept.
   */
  minor?: number | null;
  /** From 2.35: the media players' names, where the page read them; else a media step names the operator's keys. */
  media?: HomeMediaNames | null;
}

/* Who sees it ---------------------------------------------------------------------------------------------------- */

/**
 * Whether the workshop is offered: an owner or admin, in their own open session to a Home box at 2.21 or later that came
 * by the home network or the box's own Link (never through a Whombat's relay).
 */
export function homeWorkshopShown(at: {
  may: boolean;
  minor: number | null | undefined;
  open: boolean;
  route: string | null | undefined;
}): boolean {
  return (
    at.may &&
    at.open &&
    (at.minor ?? 0) >= HOME_RULES_WORKSHOP_MINOR &&
    (at.route === 'home_network' || at.route === 'own_link') &&
    workshopRouteAllowed(at.route)
  );
}

/* Small words ---------------------------------------------------------------------------------------------------- */

const deviceOf = (value: string) => value.slice(0, value.lastIndexOf('.'));

/** A number as people read it: no decimals it hasn't, and its unit after a space. */
export function homeWorkshopNumber(value: number, unit: string | null | undefined, locale?: string | null) {
  const text = formatHomeNumber(value, Number.isInteger(value) ? 0 : Math.abs(value) < 10 ? 2 : 1, locale);
  return unit ? `${text} ${unit}` : text;
}

/** A reading in words; a reading of the sun in degrees. */
export function homeWorkshopReading(
  reading: RunReading | Reading | null | undefined,
  locale?: string | null,
) {
  if (!reading) return null;
  if (reading.kind === 'sun') return `${Math.round(reading.degrees)}°`;
  if (reading.kind === 'number') return homeWorkshopNumber(reading.value, reading.unit, locale);
  return formatHomeReading(reading as Reading, locale);
}

/** How long, in seconds, as a person says it: `30 s`, `5 min`, `1 h 30 min`. */
export function homeWorkshopDuration(seconds: number, locale?: string | null): string {
  const w = homeWorkshopWords(locale).describe;
  if (seconds < 60) return fillWords(w.seconds, { count: String(seconds) });
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return fillWords(w.minutes, { count: String(minutes) });
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest
    ? fillWords(w.hoursMinutes, { hours: String(hours), minutes: String(rest) })
    : fillWords(w.hours, { count: String(hours) });
}

function daysText(days: readonly HomeWeekday[] | undefined, c: HomeWorkshopContext): string {
  const w = homeWorkshopWords(c.locale).describe;
  if (!days || days.length === 0 || days.length === 7) return w.everyDay;
  const week = homeWeekdays(c.locale);
  return week
    .filter((d) => days.includes(d.day))
    .map((d) => d.short)
    .join(', ');
}

function modeText(mode: PlaceMode, c: HomeWorkshopContext): string {
  return homeRuleEditorWords(c.locale).mode[mode];
}

/** A value's name with its device's, as the editors list it; general words when the home hasn't named it. */
function valueText(id: string, c: HomeWorkshopContext): string {
  const picked = c.choices?.value(id);
  if (picked)
    return picked.deviceName === picked.name ? picked.name : `${picked.deviceName} · ${picked.name}`;
  const named = (c.names ?? NO_RULE_NAMES).value(id);
  if (named)
    return named.device && named.device !== named.name ? `${named.device} · ${named.name}` : named.name;
  return homeWorkshopWords(c.locale).describe.aValue;
}

function deviceText(id: string, c: HomeWorkshopContext): string {
  const device = deviceOf(id);
  return (
    c.choices?.device(device)?.name ??
    (c.names ?? NO_RULE_NAMES).device(device) ??
    (c.names ?? NO_RULE_NAMES).value(id)?.device ??
    valueText(id, c)
  );
}

function unitOf(id: string, c: HomeWorkshopContext): string | null {
  const v = c.choices?.value(id);
  if (v?.range?.kind === 'number') return v.range.unit;
  if (v?.reading?.kind === 'number') return v.reading.unit;
  return (c.names ?? NO_RULE_NAMES).value(id)?.unit ?? null;
}

/** What a `set` step sets a value to, in the value's own words. */
function controlText(target: string, value: unknown, c: HomeWorkshopContext): string {
  const range = c.choices?.value(target)?.range ?? null;
  if (typeof value === 'boolean')
    return formatHomeReading(
      range?.kind === 'open' ? { kind: 'open', open: value } : { kind: 'on', on: value },
      c.locale,
    );
  if (typeof value === 'number') return homeWorkshopNumber(value, unitOf(target, c), c.locale);
  if (typeof value === 'string') return formatHomeStateWord(value, c.locale);
  if (value && typeof value === 'object' && 'hue' in value)
    return formatHomeReading({ kind: 'colour', ...(value as { hue: number; saturation: number }) }, c.locale);
  return homeWorkshopWords(c.locale).describe.aValue;
}

function whoText(who: string, c: HomeWorkshopContext): string {
  const w = homeWorkshopWords(c.locale).describe;
  if (who === 'anyone') return w.anyone;
  if (who === 'everyone') return w.everyone;
  return c.choices?.person(who)?.name ?? w.someonePerson;
}

function sceneText(scene: string, c: HomeWorkshopContext): string {
  return (
    c.choices?.scenes.find((s) => s.scene === scene)?.name ?? homeWorkshopWords(c.locale).describe.aScene
  );
}

type Test = Extract<RuleWhen, { on: 'value' }>['test'];

function testText(value: string, test: Test, c: HomeWorkshopContext): string {
  const w = homeWorkshopWords(c.locale).describe;
  switch (test.is) {
    case 'above':
    case 'below':
      return fillWords(w[test.is], {
        value: valueText(value, c),
        than: homeWorkshopNumber(test.than, unitOf(value, c), c.locale),
      });
    case 'on':
      return fillWords(test.on ? w.on : w.off, { device: deviceText(value, c) });
    case 'open':
      return fillWords(test.open ? w.open : w.closed, { device: deviceText(value, c) });
    case 'present':
      return fillWords(test.present ? w.someone : w.nobody, { device: deviceText(value, c) });
    case 'state':
      return fillWords(w.state, {
        value: valueText(value, c),
        states: formatLocaleList(
          test.states.map((s) => formatHomeStateWord(s, c.locale)),
          c.locale,
          'disjunction',
        ),
      });
  }
}

/** A start in a few words: “Landing motion · Presence: someone”, “At 07:00, Mon, Tue”, “10 min after sunset”. */
export function homeWorkshopWhenText(when: RuleWhen, c: HomeWorkshopContext = {}): string {
  const w = homeWorkshopWords(c.locale).describe;
  const onDays = (what: string, days?: readonly HomeWeekday[]) =>
    days?.length && days.length < 7 ? fillWords(w.onDays, { what, days: daysText(days, c) }) : what;
  switch (when.on) {
    case 'value': {
      const what = testText(when.value, when.test, c);
      return when.for ? fillWords(w.forTime, { what, time: homeWorkshopDuration(when.for, c.locale) }) : what;
    }
    case 'time':
      return onDays(fillWords(w.at, { time: when.at }), when.days);
    case 'alarm':
      return homeAlarmRuleText(when, c.locale);
    case 'sun': {
      if (when.offset === 0) return onDays(when.event === 'sunset' ? w.sunset : w.sunrise, when.days);
      const time = homeWorkshopDuration(Math.abs(when.offset) * 60, c.locale);
      const key =
        when.event === 'sunset'
          ? when.offset > 0
            ? 'afterSunset'
            : 'beforeSunset'
          : when.offset > 0
            ? 'afterSunrise'
            : 'beforeSunrise';
      return onDays(fillWords(w[key], { time }), when.days);
    }
    case 'every':
      return w.every(when.minutes);
    case 'start':
      return w.start;
    case 'mode':
      return fillWords(w.toMode, { mode: modeText(when.to, c) });
    case 'presence':
      return fillWords(when.change === 'arrives' ? w.arrives : w.leaves, { who: whoText(when.who, c) });
    case 'alert_answer': {
      // The alert by its message's title and the answer by its label, never by their keys.
      const alert = c.body ? alertNames(c.body).get(when.incident) : undefined;
      if (!alert) return w.anAnswer;
      if (when.action === INCIDENT_ACKNOWLEDGE) return fillWords(w.acknowledges, { title: alert.title });
      const answer = alert.answers.get(when.action);
      return answer ? fillWords(w.answers, { answer, title: alert.title }) : w.anAnswer;
    }
    case 'button':
      return fillWords(w.button, buttonText(when, c));
  }
}

/** A start's button and how it is used, by the names the editor read, else the device's. */
function buttonText(
  when: Pick<Extract<RuleWhen, { on: 'button' }>, 'button' | 'press'>,
  c: HomeWorkshopContext,
): { button: string; how: string } {
  const row = c.choices?.buttons?.of(when.button) ?? null;
  const named = row?.name ?? valueText(when.button.value, c);
  const general = homeWorkshopWords(c.locale).describe;
  return {
    button: named === general.aValue ? general.aButton : named,
    how: homePressText(when.press, homeRuleEditorWords(c.locale), row),
  };
}

function roomText(room: string, c: HomeWorkshopContext): string {
  return (
    c.choices?.allRooms?.find((r) => r.id === room)?.name ??
    c.choices?.rooms.find((r) => r.id === room)?.name ??
    (c.names ?? NO_RULE_NAMES).room(room) ??
    homeWorkshopWords(c.locale).describe.aRoom
  );
}

/** A rule's alerts by key: the title of each one's first message and its answers' labels. */
function alertNames(body: RuleBody): Map<string, { title: string; answers: Map<string, string> }> {
  const out = new Map<string, { title: string; answers: Map<string, string> }>();
  if (body.kind !== 'steps') return out;
  for (const step of [...body.do, ...(body.until?.do ?? [])]) {
    if (step.do !== 'notify' || !step.incident) continue;
    let alert = out.get(step.incident.key);
    if (!alert) {
      alert = { title: step.title, answers: new Map() };
      out.set(step.incident.key, alert);
    }
    for (const a of step.incident.actions) if (!alert.answers.has(a.id)) alert.answers.set(a.id, a.label);
  }
  return out;
}

/** A condition in a few words: “The sun is down”, “Between 22:00 and 06:30”. */
export function homeWorkshopIfText(cond: RuleIf, c: HomeWorkshopContext = {}): string {
  const w = homeWorkshopWords(c.locale).describe;
  switch (cond.if) {
    case 'value':
      return testText(cond.value, cond.test, c);
    case 'time': {
      // From 2.32 a window may be the whole day and hold only in some months.
      const t = homeTimeIfWords(cond, c.locale);
      const what = t.allDay
        ? homeCapital(t.season || t.allDay)
        : [fillWords(w.between, { from: cond.from, to: cond.to }), t.season].filter(Boolean).join(' ');
      return cond.days && cond.days.length < 7
        ? fillWords(w.onDays, { what, days: daysText(cond.days, c) })
        : what;
    }
    case 'sun':
      return cond.is === 'up' ? w.sunUp : w.sunDown;
    case 'mode': {
      const what = fillWords(w.inMode, {
        modes: formatLocaleList(
          cond.is.map((m) => modeText(m, c)),
          c.locale,
          'disjunction',
        ),
      });
      if (cond.guests === undefined) return what;
      return fillWords(cond.guests ? w.withGuests : w.withoutGuests, { what });
    }
    case 'presence':
      return fillWords(cond.is === 'home' ? w.isHome : w.isAway, { who: whoText(cond.who, c) });
    case 'alarm':
      return homeAlarmRuleText(cond, c.locale);
    case 'any':
      return w.anyOf(cond.of.length);
  }
}

/** A step in a few words: “Set Landing light to on”, “Wait 2 min”. */
export function homeWorkshopDoText(step: RuleDo, c: HomeWorkshopContext = {}): string {
  const w = homeWorkshopWords(c.locale).describe;
  switch (step.do) {
    case 'set': {
      const target = `${step.device}.${step.control}`;
      const text = fillWords(w.set, { value: valueText(target, c), to: controlText(target, step.value, c) });
      // A light's fade and lowest level (2.32) are part of what it does.
      const options = homeSetOptionsText(step, c.locale);
      return options ? `${text}, ${options}` : text;
    }
    case 'scene':
      return fillWords(w.scene, { scene: sceneText(step.scene, c) });
    case 'room_off':
      return fillWords(step.what === 'lights' ? w.roomLights : w.roomDevices, {
        room: roomText(step.room, c),
      });
    case 'alarm':
      return homeAlarmRuleText(step, c.locale);
    case 'wait':
      return fillWords(w.wait, { time: homeWorkshopDuration(step.seconds, c.locale) });
    case 'mode':
      return fillWords(w.mode, { mode: modeText(step.to, c) });
    case 'notify':
      if (!step.incident) return fillWords(w.notify, { title: step.title });
      return fillWords(w.alert[step.incident.change], { title: step.title });
    case 'media':
      // Every value it sends, said as the step has it (2.35).
      return homeMediaStepText(step, c.media ?? NO_MEDIA_NAMES, { locale: c.locale ?? null });
  }
}

/** A moment as a dry run or a refusal says it: the time today, else the weekday or date with it. */
function momentText(iso: string, c: HomeWorkshopContext): string {
  const at = new Date(iso);
  const time = homeClock(at, c);
  const now = c.now ?? new Date();
  if (homeDayKey(at, c) === homeDayKey(now, c)) return time;
  const day = new Intl.DateTimeFormat(formatLocaleOf(c.locale), {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    ...(c.timeZone ? { timeZone: c.timeZone } : {}),
  }).format(at);
  return `${day} ${time}`;
}

/* The parts a template may let people choose --------------------------------------------------------------------- */

type Element = Record<string, unknown>;

/** One field of one trigger, condition or step that a choice may fill. */
export interface HomeWorkshopSlot {
  /** `part.index.field`, as the drafts name it. */
  key: string;
  slot: TemplateSlot;
  /** The one kind of choice that fills it. */
  kind: TemplateParamKind;
  /** “Start 1”, “Stop step 1”. */
  part: string;
  /** “What it reads”. */
  field: string;
  /** The trigger, condition or step it is in, in a few words. */
  element: string;
  /** What it is now, in words. */
  current: string;
  /** The options a choice of `choice` kind offers: the states of the value it sets. */
  options: string[];
}

export const homeWorkshopSlotKey = (slot: TemplateSlot) => `${slot.part}.${slot.index}.${slot.field}`;

function slotOf(key: string): TemplateSlot {
  const [part, index, field] = key.split('.');
  return { part: part as TemplatePart, index: Number(index), field: field as TemplateField };
}

function elementAt(body: HomeStepsBody, part: TemplatePart, index: number): Element | null {
  const list: readonly unknown[] =
    part === 'when'
      ? body.when
      : part === 'onlyIf'
        ? body.onlyIf
        : part === 'do'
          ? body.do
          : part === 'until_do'
            ? (body.until?.do ?? [])
            : body.until
              ? [body.until.when]
              : [];
  const element = list[index];
  return element && typeof element === 'object' ? (element as Element) : null;
}

/** The fields of an element a choice may fill, in the order a person reads them. */
function fieldsOf(part: TemplatePart, element: Element): TemplateField[] {
  const test = (element.test ?? null) as { is?: string } | null;
  const threshold = test?.is === 'above' || test?.is === 'below';
  if (part === 'do' || part === 'until_do') {
    switch (element.do) {
      case 'set':
        return ['target', 'value'];
      case 'wait':
        return ['seconds'];
      case 'scene':
        return ['scene'];
      case 'mode':
        return ['mode'];
      case 'notify':
        // An alert narrowed to roles goes to everyone of them: a choice of people would make it a rule nobody can
        // keep, so its recipients stay as they are.
        return (element.incident as { roles?: unknown } | undefined)?.roles
          ? ['title', 'says']
          : ['recipients', 'title', 'says'];
      default:
        return [];
    }
  }
  if (part === 'onlyIf') {
    if (element.if === 'value') return threshold ? ['source', 'than'] : ['source'];
    // A whole day (2.32) keeps its 00:00 to 24:00: only its days may be a choice.
    if (element.if === 'time') return element.to === CLOCK_DAY_END ? ['days'] : ['from', 'to', 'days'];
    return [];
  }
  switch (element.on) {
    case 'value':
      return threshold ? ['source', 'than', 'for'] : ['source', 'for'];
    case 'time':
      return ['at', 'days'];
    case 'sun':
      return ['offset', 'days'];
    case 'mode':
      return ['mode'];
    case 'button':
      return ['button'];
    default:
      return [];
  }
}

const FIELD_KINDS: Partial<Record<TemplateField, TemplateParamKind>> = {
  target: 'target',
  source: 'source',
  button: 'button',
  than: 'number',
  for: 'duration',
  seconds: 'duration',
  at: 'time',
  from: 'time',
  to: 'time',
  days: 'days',
  offset: 'offset',
  scene: 'scene',
  mode: 'mode',
  recipients: 'recipients',
  title: 'message',
  says: 'message',
};

function targetOf(element: Element): string | null {
  return element.do === 'set' ? `${element.device as string}.${element.control as string}` : null;
}

/** The states a `set` step's value may take, from its value's range. */
function statesOf(target: string | null, c: HomeWorkshopContext): string[] {
  const range = target ? c.choices?.value(target)?.range : null;
  return range?.kind === 'state' ? [...range.states] : [];
}

function kindOf(field: TemplateField, element: Element, c: HomeWorkshopContext): TemplateParamKind | null {
  if (field !== 'value') return FIELD_KINDS[field] ?? null;
  const value = element.value;
  if (typeof value === 'boolean') return 'switch';
  if (typeof value === 'number') return 'number';
  // A word needs at least two to choose from; a colour is set on the device's own page.
  if (typeof value === 'string') return statesOf(targetOf(element), c).length >= 2 ? 'choice' : null;
  return null;
}

function currentText(field: TemplateField, element: Element, c: HomeWorkshopContext): string {
  const w = homeWorkshopWords(c.locale);
  const time = (seconds: unknown) =>
    typeof seconds === 'number' && seconds > 0 ? homeWorkshopDuration(seconds, c.locale) : '';
  switch (field) {
    case 'target':
      return valueText(targetOf(element) ?? '', c);
    case 'value':
      return controlText(targetOf(element) ?? '', element.value, c);
    case 'source':
      return valueText(element.value as string, c);
    case 'than': {
      const test = element.test as { than: number };
      return homeWorkshopNumber(test.than, unitOf(element.value as string, c), c.locale);
    }
    case 'for':
      return time(element.for);
    case 'seconds':
      return time(element.seconds);
    case 'at':
    case 'from':
    case 'to':
      return String(element[field] ?? '');
    case 'days':
      return daysText(element.days as HomeWeekday[] | undefined, c);
    case 'offset':
      return homeWorkshopWhenText(element as RuleWhen, c);
    case 'scene':
      return sceneText(element.scene as string, c);
    case 'mode':
      return modeText(element.to as PlaceMode, c);
    case 'recipients': {
      const to = element.to as { everyone?: true; people?: string[] };
      if (to.everyone) return w.use.everyone;
      return formatLocaleList(
        (to.people ?? []).map((p) => whoText(p, c)),
        c.locale,
      );
    }
    case 'title':
    case 'says':
      return String(element[field] ?? '');
    case 'button': {
      const said = buttonText(element as Extract<RuleWhen, { on: 'button' }>, c);
      return `${said.button} · ${said.how}`;
    }
  }
}

function elementText(part: TemplatePart, element: Element, c: HomeWorkshopContext): string {
  if (part === 'do' || part === 'until_do') return homeWorkshopDoText(element as RuleDo, c);
  if (part === 'onlyIf') return homeWorkshopIfText(element as RuleIf, c);
  return homeWorkshopWhenText(element as RuleWhen, c);
}

/**
 * The body a template of this rule takes (2.30): its starts on answers to its alerts left out, since a template holds
 * none and the rule made from it gets its own, and an undo that starts on one left out with its steps, which would
 * never run otherwise. Null when nothing else starts it. `leftOut` says whether anything was, so the maker can say so.
 */
export function homeWorkshopTemplateBody(
  body: HomeStepsBody,
): { body: HomeStepsBody; leftOut: boolean } | null {
  const when = body.when.filter((w) => w.on !== 'alert_answer');
  if (!when.length) return null;
  const until = body.until && body.until.when.on === 'alert_answer' ? null : body.until;
  const leftOut = when.length !== body.when.length || until !== body.until;
  return leftOut ? { body: { ...body, when, until }, leftOut } : { body, leftOut };
}

/** Every field of an automation a template may let people choose, part by part. */
export function homeWorkshopSlots(body: HomeStepsBody, c: HomeWorkshopContext = {}): HomeWorkshopSlot[] {
  const w = homeWorkshopWords(c.locale);
  const lists: [TemplatePart, readonly unknown[]][] = [
    ['when', body.when],
    ['onlyIf', body.onlyIf],
    ['do', body.do],
    ['until_when', body.until ? [body.until.when] : []],
    ['until_do', body.until?.do ?? []],
  ];
  const out: HomeWorkshopSlot[] = [];
  for (const [part, list] of lists) {
    list.forEach((raw, index) => {
      const element = raw as Element;
      for (const field of fieldsOf(part, element)) {
        const kind = kindOf(field, element, c);
        if (!kind) continue;
        const slot: TemplateSlot = { part, index, field };
        out.push({
          key: homeWorkshopSlotKey(slot),
          slot,
          kind,
          part: fillWords(w.parts[part], { n: String(index + 1) }),
          field: w.fields[field],
          element: elementText(part, element, c),
          current: currentText(field, element, c),
          options: field === 'value' ? statesOf(targetOf(element), c) : [],
        });
      }
    });
  }
  return out;
}

/* Choices: a template's typed parameters, as a person makes them ------------------------------------------------- */

type TargetRange = Extract<TemplateParam, { kind: 'target' }>['ranges'][number];
type SourceRead = Extract<TemplateParam, { kind: 'source' }>['reads'][number];

/** One choice of a template being made or changed: its kind, name, bounds and the fields it fills. */
export interface HomeWorkshopDraft {
  /** Stable within the editor. */
  id: string;
  /** The parameter's word on the Home box, kept when changing a template. */
  param: string | null;
  kind: TemplateParamKind;
  name: string;
  required: boolean;
  /** The slots it fills (`homeWorkshopSlotKey`). */
  slots: string[];
  /** A number's bounds, or a duration's in seconds. */
  min: number | null;
  max: number | null;
  step: number | null;
  /** An option choice's options, and every option it could have. */
  options: string[];
  allOptions: string[];
  ranges: TargetRange[];
  reads: SourceRead[];
  /** The longest text a message choice takes. */
  maxLength: number;
}

const DAY = 86_400;

function defaultName(slot: HomeWorkshopSlot, element: Element, c: HomeWorkshopContext): string {
  if (slot.slot.field === 'target') return deviceText(targetOf(element) ?? '', c).slice(0, 80);
  if (slot.slot.field === 'source') return deviceText(element.value as string, c).slice(0, 80);
  return slot.field;
}

/** A new choice filling one field, with bounds taken from what the field holds now and its value's range. */
export function homeWorkshopNewDraft(
  body: HomeStepsBody,
  slot: HomeWorkshopSlot,
  id: string,
  c: HomeWorkshopContext = {},
): HomeWorkshopDraft {
  const element = elementAt(body, slot.slot.part, slot.slot.index) ?? {};
  const draft: HomeWorkshopDraft = {
    id,
    param: null,
    kind: slot.kind,
    name: defaultName(slot, element, c),
    required: true,
    slots: [slot.key],
    min: null,
    max: null,
    step: null,
    options: [],
    allOptions: [],
    ranges: [],
    reads: [],
    maxLength: slot.slot.field === 'title' ? RULE_NOTIFY_TITLE_MAX : RULE_NOTIFY_SAYS_MAX,
  };
  switch (slot.kind) {
    case 'target': {
      const target = targetOf(element);
      const range = target ? c.choices?.value(target)?.range : null;
      const value = element.value;
      const kind: TargetRange =
        range?.kind ??
        (typeof value === 'number'
          ? 'number'
          : typeof value === 'string'
            ? 'state'
            : typeof value === 'object'
              ? 'colour'
              : 'on');
      return { ...draft, ranges: [kind] };
    }
    case 'source': {
      const test = (element.test ?? {}) as { is?: string };
      const read: SourceRead =
        test.is === 'above' || test.is === 'below'
          ? 'number'
          : test.is === 'present'
            ? 'presence'
            : ((test.is ?? 'state') as SourceRead);
      return { ...draft, reads: [read] };
    }
    case 'number': {
      const of = slot.slot.field === 'than' ? (element.value as string) : targetOf(element);
      const range = of ? c.choices?.value(of)?.range : null;
      if (range?.kind === 'number') return { ...draft, min: range.min, max: range.max, step: range.step };
      const now = Number(
        slot.slot.field === 'than' ? (element.test as { than: number }).than : element.value,
      );
      return {
        ...draft,
        min: Math.min(0, Math.floor(now)),
        max: Math.max(100, Math.ceil(now * 2)),
        step: Number.isInteger(now) ? 1 : 0.1,
      };
    }
    case 'choice':
      return { ...draft, options: [...slot.options], allOptions: [...slot.options] };
    case 'duration': {
      const now = Number(slot.slot.field === 'for' ? (element.for ?? 0) : element.seconds) || 60;
      const cap = slot.slot.field === 'seconds' ? 3600 : DAY;
      return { ...draft, min: Math.min(60, now), max: Math.min(cap, Math.max(3600, now)) };
    }
    default:
      return draft;
  }
}

/** The choices of a template as it is on the Home box, to change them. */
export function homeWorkshopDraftsOf(
  template: WorkshopTemplate,
  c: HomeWorkshopContext = {},
): HomeWorkshopDraft[] {
  const slots = homeWorkshopSlots(template.body, c);
  return template.params.map((p, i) => {
    const keys = p.at.map(homeWorkshopSlotKey);
    const slotOptions = slots.find((s) => keys.includes(s.key))?.options ?? [];
    const base: HomeWorkshopDraft = {
      id: `p${i + 1}`,
      param: p.param,
      kind: p.kind,
      name: p.name,
      required: p.required,
      slots: keys,
      min: null,
      max: null,
      step: null,
      options: [],
      allOptions: [],
      ranges: [],
      reads: [],
      maxLength: RULE_NOTIFY_SAYS_MAX,
    };
    switch (p.kind) {
      case 'target':
        return { ...base, ranges: [...p.ranges] };
      case 'source':
        return { ...base, reads: [...p.reads] };
      case 'number':
        return { ...base, min: p.min, max: p.max, step: p.step };
      case 'choice':
        return { ...base, options: [...p.options], allOptions: [...new Set([...p.options, ...slotOptions])] };
      case 'duration':
        return { ...base, min: p.min, max: p.max };
      case 'message':
        return { ...base, maxLength: p.max };
      default:
        return base;
    }
  });
}

/** The longest text every field of a message choice takes. */
export function homeWorkshopMessageMax(slots: readonly string[]): number {
  return slots.some((s) => s.endsWith('.title')) ? RULE_NOTIFY_TITLE_MAX : RULE_NOTIFY_SAYS_MAX;
}

/** A parameter's word: from its name, plain letters and digits, each once in the template. */
function paramWord(name: string, taken: Set<string>): string {
  const base =
    name
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 34)
      .replace(/-+$/, '') || 'choice';
  let word = base;
  for (let n = 2; taken.has(word); n++) word = `${base}-${n}`;
  taken.add(word);
  return word;
}

export type HomeWorkshopMakeProblem =
  | 'name'
  | 'about'
  | 'choiceName'
  | 'sameName'
  | 'bounds'
  | 'duration'
  | 'options'
  | 'fit'
  | 'tooMany'
  | 'empty';

/** The typed parameters a person's choices make, or why they can't yet. */
export function homeWorkshopParams(
  body: HomeStepsBody,
  drafts: readonly HomeWorkshopDraft[],
):
  | { ok: true; params: TemplateParam[] }
  | { ok: false; problems: { problem: HomeWorkshopMakeProblem; draft: string | null }[] } {
  const problems: { problem: HomeWorkshopMakeProblem; draft: string | null }[] = [];
  const used = drafts.filter((d) => d.slots.length > 0);
  if (!used.length) problems.push({ problem: 'empty', draft: null });
  if (used.length > TEMPLATE_PARAMS_MAX || used.some((d) => d.slots.length > TEMPLATE_SLOTS_MAX))
    problems.push({ problem: 'tooMany', draft: null });
  const names = new Set<string>();
  const taken = new Set(used.map((d) => d.param).filter((p): p is string => !!p));
  const params: TemplateParam[] = [];
  for (const d of used) {
    const name = d.name.trim();
    if (!Name.safeParse(name).success) problems.push({ problem: 'choiceName', draft: d.id });
    else if (names.has(name.toLocaleLowerCase())) problems.push({ problem: 'sameName', draft: d.id });
    names.add(name.toLocaleLowerCase());
    const base = {
      param: d.param ?? paramWord(name, taken),
      name,
      required: d.required,
      at: d.slots.map(slotOf),
    };
    let param: unknown;
    switch (d.kind) {
      case 'target':
        param = { kind: 'target', ...base, ranges: d.ranges };
        break;
      case 'source':
        param = { kind: 'source', ...base, reads: d.reads };
        break;
      case 'number':
        param = { kind: 'number', ...base, min: d.min, max: d.max, step: d.step };
        break;
      case 'choice':
        param = { kind: 'choice', ...base, options: d.options };
        break;
      case 'duration':
        param = { kind: 'duration', ...base, min: d.min, max: d.max };
        break;
      case 'message':
        param = { kind: 'message', ...base, max: Math.min(d.maxLength, homeWorkshopMessageMax(d.slots)) };
        break;
      default:
        param = { kind: d.kind, ...base };
    }
    const read = TemplateParam.safeParse(param);
    if (read.success) params.push(read.data);
    else
      problems.push({
        problem:
          d.kind === 'number'
            ? 'bounds'
            : d.kind === 'duration'
              ? 'duration'
              : d.kind === 'choice'
                ? 'options'
                : 'fit',
        draft: d.id,
      });
  }
  if (!problems.length)
    for (const path of templateSlotProblems(body, params)) {
      const at = Number(path.split('.')[1]);
      problems.push({ problem: 'fit', draft: used[at]?.id ?? null });
    }
  return problems.length ? { ok: false, problems } : { ok: true, params };
}

const ONE_LINE = /^[^\p{Cc}]*$/u;

/** Whether a template's name and its line about it are what the Home box takes. */
export function homeWorkshopTemplateProblems(name: string, about: string): HomeWorkshopMakeProblem[] {
  const out: HomeWorkshopMakeProblem[] = [];
  if (!Name.safeParse(name.trim()).success || !ONE_LINE.test(name)) out.push('name');
  const line = about.trim();
  if (!line || line.length > 280 || !ONE_LINE.test(line)) out.push('about');
  return out;
}

/* Using a template: a typed answer for each choice --------------------------------------------------------------- */

/** What a person answers for one choice; incomplete while a field is empty. */
export type HomeWorkshopAnswer =
  | { kind: 'target'; value: string | null }
  | { kind: 'source'; value: string | null }
  | { kind: 'number'; value: number | null }
  | { kind: 'switch'; value: boolean }
  | { kind: 'choice'; value: string | null }
  | { kind: 'duration'; seconds: number | null }
  | { kind: 'time'; at: string }
  | { kind: 'days'; days: HomeWeekday[] }
  | { kind: 'offset'; minutes: number | null }
  | { kind: 'scene'; scene: string | null }
  | { kind: 'mode'; mode: PlaceMode | null }
  | { kind: 'recipients'; everyone: boolean; people: string[] }
  | { kind: 'message'; text: string }
  | { kind: 'button'; when: Extract<HomeWhenForm, { on: 'button' }> };

/**
 * A choice's first answer. An optional choice keeps the template's own (null). A required one starts from what the
 * template holds where that is a plain value, and empty where it names a thing of the home (a device, a value, a scene
 * or people), so the person picks those themselves.
 */
export function homeWorkshopAnswerBlank(
  param: TemplateParam,
  body: HomeStepsBody,
): HomeWorkshopAnswer | null {
  if (!param.required) return null;
  const first = param.at[0];
  const element = first ? (elementAt(body, first.part, first.index) ?? {}) : {};
  const field = first?.field;
  switch (param.kind) {
    case 'target':
      return { kind: 'target', value: null };
    case 'source':
      return { kind: 'source', value: null };
    case 'button':
      return { kind: 'button', when: { on: 'button', button: null, press: null } };
    case 'scene':
      return { kind: 'scene', scene: null };
    case 'recipients':
      return { kind: 'recipients', everyone: false, people: [] };
    case 'number': {
      const now = Number(
        field === 'than' ? (element.test as { than?: number } | undefined)?.than : element.value,
      );
      return {
        kind: 'number',
        value: Number.isFinite(now) && now >= param.min && now <= param.max ? now : null,
      };
    }
    case 'switch':
      return { kind: 'switch', value: element.value !== false };
    case 'choice': {
      const now = element.value;
      return { kind: 'choice', value: typeof now === 'string' && param.options.includes(now) ? now : null };
    }
    case 'duration': {
      const now = Number(field === 'for' ? element.for : element.seconds);
      return { kind: 'duration', seconds: now >= param.min && now <= param.max ? now : null };
    }
    case 'time':
      return { kind: 'time', at: String(element[field ?? 'at'] ?? '') };
    case 'days':
      return { kind: 'days', days: [...((element.days as HomeWeekday[] | undefined) ?? [])] };
    case 'offset':
      return { kind: 'offset', minutes: Number(element.offset ?? 0) };
    case 'mode':
      return { kind: 'mode', mode: (element.to as PlaceMode | undefined) ?? null };
    case 'message':
      return { kind: 'message', text: String(element[field ?? 'says'] ?? '').slice(0, param.max) };
  }
}

const CLOCK = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

/** The typed value an answer gives, or null while it is incomplete. */
export function homeWorkshopArgValue(answer: HomeWorkshopAnswer): TemplateArgValue | null {
  switch (answer.kind) {
    case 'target': {
      if (!answer.value) return null;
      const at = answer.value.lastIndexOf('.');
      return { kind: 'target', device: answer.value.slice(0, at), control: answer.value.slice(at + 1) };
    }
    case 'source':
      return answer.value ? { kind: 'source', value: answer.value } : null;
    case 'number':
      return answer.value === null || !Number.isFinite(answer.value)
        ? null
        : { kind: 'number', value: answer.value };
    case 'switch':
      return { kind: 'switch', value: answer.value };
    case 'choice':
      return answer.value ? { kind: 'choice', value: answer.value } : null;
    case 'duration':
      return answer.seconds && Number.isInteger(answer.seconds)
        ? { kind: 'duration', seconds: answer.seconds }
        : null;
    case 'time':
      return CLOCK.test(answer.at) ? { kind: 'time', at: answer.at } : null;
    case 'days':
      return answer.days.length ? { kind: 'days', days: [...answer.days] } : null;
    case 'offset':
      return answer.minutes === null || !Number.isInteger(answer.minutes) || Math.abs(answer.minutes) > 240
        ? null
        : { kind: 'offset', minutes: answer.minutes };
    case 'scene':
      return answer.scene ? { kind: 'scene', scene: answer.scene } : null;
    case 'mode':
      return answer.mode && (PLACE_MODES as readonly string[]).includes(answer.mode)
        ? { kind: 'mode', mode: answer.mode }
        : null;
    case 'recipients':
      if (answer.everyone) return { kind: 'recipients', to: { everyone: true } };
      return answer.people.length ? { kind: 'recipients', to: { people: [...answer.people] } } : null;
    case 'message': {
      const text = answer.text.trim();
      return text && ONE_LINE.test(text) ? { kind: 'message', text } : null;
    }
    case 'button': {
      const press = ButtonPress.safeParse(answer.when.press);
      return answer.when.button && press.success
        ? { kind: 'button', button: { ...answer.when.button }, press: press.data }
        : null;
    }
  }
}

/**
 * Every answer as the call's arguments, the names of required choices still empty, and what the contract's own
 * `instantiateTemplate` finds wrong with the rest (a number off its steps, too long a text).
 */
export function homeWorkshopArgs(
  template: Pick<WorkshopTemplate, 'body' | 'params'>,
  answers: Readonly<Record<string, HomeWorkshopAnswer | null>>,
): { args: TemplateArg[]; missing: string[]; problems: InstanceProblem[] } {
  const args: TemplateArg[] = [];
  const missing: string[] = [];
  for (const param of template.params) {
    const answer = answers[param.param] ?? null;
    const value = answer ? homeWorkshopArgValue(answer) : null;
    if (value) args.push({ param: param.param, value });
    else if (param.required || answer) missing.push(param.name);
  }
  if (missing.length) return { args, missing, problems: [] };
  const made = instantiateTemplate(template, args);
  return { args, missing, problems: made.ok ? [] : made.problems };
}

/** A value fits a target choice when a step may set it and its range is one the choice allows. */
export function homeWorkshopTargets(
  param: Extract<TemplateParam, { kind: 'target' }>,
  choices: HomeEditorChoices,
): HomeEditorRoom[] {
  return pickRooms(
    choices,
    (v) => !!v.range && v.writable && param.ranges.includes(v.range.kind as TargetRange),
  );
}

function readKind(v: HomeEditorValue): string | null {
  return v.reading?.kind ?? v.range?.kind ?? null;
}

/** A value fits a source choice when it reads one of the kinds the choice allows. */
export function homeWorkshopSources(
  param: Extract<TemplateParam, { kind: 'source' }>,
  choices: HomeEditorChoices,
): HomeEditorRoom[] {
  return pickRooms(choices, (v) => (param.reads as readonly string[]).includes(readKind(v) ?? ''));
}

function pickRooms(choices: HomeEditorChoices, keep: (v: HomeEditorValue) => boolean): HomeEditorRoom[] {
  return choices.rooms
    .map((r) => ({
      ...r,
      devices: r.devices.map((d) => ({ ...d, values: d.values.filter(keep) })).filter((d) => d.values.length),
    }))
    .filter((r) => r.devices.length);
}

/** What a choice allows, in words: “From 1 to 60 minutes”, “From 10 to 30 °C”. */
export function homeWorkshopBounds(param: TemplateParam, c: HomeWorkshopContext = {}): string | null {
  const w = homeWorkshopWords(c.locale).use;
  if (param.kind === 'number')
    return fillWords(w.range, {
      min: homeWorkshopNumber(param.min, null, c.locale),
      max: homeWorkshopNumber(param.max, null, c.locale),
    });
  if (param.kind === 'duration')
    return fillWords(w.range, {
      min: homeWorkshopDuration(param.min, c.locale),
      max: homeWorkshopDuration(param.max, c.locale),
    });
  if (param.kind === 'offset') return w.offsetHint;
  return null;
}

/** Why the Home box couldn't put a value in its place, naming the choice. */
export function homeWorkshopProblemText(
  problem: InstanceProblem,
  params: readonly Pick<TemplateParam, 'param' | 'name'>[],
  c: HomeWorkshopContext = {},
): string {
  const w = homeWorkshopWords(c.locale);
  // A manual override's length is no parameter: its problem names none (2.32).
  if (problem.param === null && problem.why === 'out_of_range') return w.hold.outOfRange;
  const name = params.find((p) => p.param === problem.param)?.name ?? problem.param ?? '';
  return fillWords(w.problem[problem.why], { param: name });
}

/* A template's manual override (2.32) ---------------------------------------------------------------------------- */

export type HomeWorkshopHold = TemplateHold;

/** Whether a Home box offers manual overrides on templates (2.32). */
export function homeWorkshopHoldOffered(c: HomeWorkshopContext): boolean {
  return homeLightingSpoken(c.minor);
}

/** The unit a manual override's lengths are shown in: minutes when each is whole minutes, else seconds. */
export function homeWorkshopHoldUnit(...seconds: readonly (number | null)[]): 'minutes' | 'seconds' {
  return seconds.every((s) => s === null || s % 60 === 0) ? 'minutes' : 'seconds';
}

/**
 * A length typed in a unit, in seconds; null while it isn't a whole number of seconds. A tenth of a minute is six
 * seconds, though the sum in floating point is a hair off.
 */
export function homeWorkshopHoldSeconds(value: number | null, unit: 'minutes' | 'seconds'): number | null {
  if (value === null || !Number.isFinite(value)) return null;
  const seconds = unit === 'minutes' ? value * 60 : value;
  const whole = Math.round(seconds);
  return Math.abs(seconds - whole) < 1e-6 ? whole : null;
}

/** Whether a person's length fits the template's override: whole seconds within its bounds. */
export function homeWorkshopHoldFits(hold: TemplateHold, seconds: number | null): seconds is number {
  return seconds !== null && Number.isInteger(seconds) && seconds >= hold.min && seconds <= hold.max;
}

/** A template's override as using it shows it: its length field, bounds and what it leaves alone. */
export interface HomeWorkshopHoldView {
  name: string;
  unit: 'minutes' | 'seconds';
  unitText: string;
  /** The length in the field, in its unit; null while the person types. */
  value: number | null;
  min: number;
  max: number;
  /** “From 0 to 60 minutes. 0 switches it off.” */
  range: string;
  /** What it leaves alone, and for how long it is meant. */
  note: string;
  problem: string | null;
}

/**
 * Using a template: its override's field, with the person's length in seconds (absent: the template's own; null: the
 * field is empty or not whole seconds).
 */
export function homeWorkshopHoldView(
  hold: TemplateHold,
  chosen: number | null | undefined,
  c: HomeWorkshopContext = {},
): HomeWorkshopHoldView {
  const w = homeWorkshopWords(c.locale).hold;
  const unit = homeWorkshopHoldUnit(hold.seconds, hold.min, hold.max);
  const per = unit === 'minutes' ? 60 : 1;
  const seconds = chosen === undefined ? hold.seconds : chosen;
  const bounds = fillWords(w.range, {
    min: homeWorkshopDuration(hold.min, c.locale),
    max: homeWorkshopDuration(hold.max, c.locale),
  });
  return {
    name: hold.name,
    unit,
    unitText: w[unit],
    value: seconds === null ? null : seconds / per,
    min: hold.min / per,
    max: hold.max / per,
    range: hold.min === 0 ? `${bounds}. ${w.offAllowed}` : `${bounds}.`,
    note: w[hold.scope],
    problem: homeWorkshopHoldFits(hold, seconds)
      ? null
      : fillWords(w.problem, {
          min: homeWorkshopDuration(hold.min, c.locale),
          max: homeWorkshopDuration(hold.max, c.locale),
        }),
  };
}

/** A template's override as its row says it: “Manual override: 15 min for the device changed”. */
export function homeWorkshopTemplateHoldText(hold: TemplateHold, c: HomeWorkshopContext = {}): string {
  const w = homeWorkshopWords(c.locale).hold;
  if (hold.seconds === 0) return fillWords(w.none, { name: hold.name });
  return fillWords(w.template[hold.scope], {
    name: hold.name,
    time: homeWorkshopDuration(hold.seconds, c.locale),
  });
}

/**
 * The override a review says its save keeps: its length and what it leaves alone, or off; null where the Home box said
 * nothing of one (a template without, or a Home box before 2.32).
 */
export function homeWorkshopReviewedHoldText(
  reviewed: ReviewedHold | null | undefined,
  name: string,
  c: HomeWorkshopContext = {},
): string | null {
  if (reviewed === undefined) return null;
  const w = homeWorkshopWords(c.locale).hold;
  if (reviewed === null) return fillWords(w.none, { name });
  return fillWords(w.reviewed[reviewed.scope], {
    name,
    time: homeWorkshopDuration(reviewed.seconds, c.locale),
  });
}

/** A manual override as a person makes or changes it on a template: its lengths in one unit, null while typed. */
export interface HomeWorkshopHoldDraft {
  name: string;
  unit: 'minutes' | 'seconds';
  seconds: number | null;
  min: number | null;
  max: number | null;
  scope: TemplateHold['scope'];
}

/** A new override to offer: 15 minutes as usual, from none to an hour, for the device someone changed. */
export function homeWorkshopNewHold(c: HomeWorkshopContext = {}): HomeWorkshopHoldDraft {
  return {
    name: homeWorkshopWords(c.locale).hold.namePlaceholder,
    unit: 'minutes',
    seconds: 15,
    min: 0,
    max: 60,
    scope: 'device',
  };
}

/** A template's override, to change it: in minutes where each length is whole minutes, else in seconds, exactly. */
export function homeWorkshopHoldDraftOf(hold: TemplateHold): HomeWorkshopHoldDraft {
  const unit = homeWorkshopHoldUnit(hold.seconds, hold.min, hold.max);
  const per = unit === 'minutes' ? 60 : 1;
  return {
    name: hold.name,
    unit,
    seconds: hold.seconds / per,
    min: hold.min / per,
    max: hold.max / per,
    scope: hold.scope,
  };
}

/** The override as `template.save` takes it, or null while it doesn't fit: a name, and shortest ≤ usual ≤ longest. */
export function homeWorkshopHoldOf(draft: HomeWorkshopHoldDraft): TemplateHold | null {
  const seconds = homeWorkshopHoldSeconds(draft.seconds, draft.unit);
  const min = homeWorkshopHoldSeconds(draft.min, draft.unit);
  const max = homeWorkshopHoldSeconds(draft.max, draft.unit);
  if (seconds === null || min === null || max === null || max > TEMPLATE_HOLD_MAX_SECONDS) return null;
  const read = TemplateHold.safeParse({ name: draft.name.trim(), seconds, min, max, scope: draft.scope });
  return read.success ? read.data : null;
}

export function homeWorkshopRefusedText(why: HomeWorkshopRefusal, c: HomeWorkshopContext = {}): string {
  return homeWorkshopWords(c.locale).refused[why];
}

/** Until when a save can be undone, in words. */
export function homeWorkshopUndoLine(undoUntil: string, c: HomeWorkshopContext = {}): string {
  return fillWords(homeWorkshopWords(c.locale).common.undoUntil, { time: momentText(undoUntil, c) });
}

/** A review's time left as `9:41`. */
export function homeWorkshopClock(seconds: number): string {
  const s = Math.max(0, Math.ceil(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/* A review of a template's rule ---------------------------------------------------------------------------------- */

export interface HomeWorkshopInstanceView {
  says: string | null;
  rooms: string | null;
  problems: string[];
  dryRun: HomeWorkshopDryRunView | null;
  /** From 2.32, the manual override its save keeps, by the template's name for it; null where it has none to say. */
  hold: string | null;
}

export function homeWorkshopInstanceView(
  out: Instance,
  params: readonly Pick<TemplateParam, 'param' | 'name'>[],
  c: HomeWorkshopContext = {},
  holdName?: string | null,
): HomeWorkshopInstanceView {
  const w = homeWorkshopWords(c.locale);
  const names = c.names ?? NO_RULE_NAMES;
  return {
    says: out.says,
    rooms: out.rooms.length
      ? fillWords(w.use.rooms, {
          rooms: formatLocaleList(
            out.rooms.map((r) => names.room(r) ?? w.common.noRoom),
            c.locale,
          ),
        })
      : null,
    problems: out.problems.map((p) => homeWorkshopProblemText(p, params, c)),
    dryRun: out.dryRun ? homeWorkshopDryRunView(out.dryRun, out.body, c) : null,
    hold: holdName ? homeWorkshopReviewedHoldText(out.hold, holdName, c) : null,
  };
}

/* A dry run ------------------------------------------------------------------------------------------------------ */

export interface HomeWorkshopDryRunView {
  would: DryRun['would'];
  headline: string;
  /** Whether it would act; else the headline says why not. */
  acts: boolean;
  checked: string;
  sent: string;
  triggers: { key: string; text: string; when: string; permitted: boolean }[];
  conditions: {
    key: string;
    text: string;
    state: 'holds' | 'fails' | 'unknown';
    stateText: string;
    reading: string | null;
  }[];
  changes: {
    key: string;
    name: string;
    now: string;
    wanted: string;
    expect: DryRun['changes'][number]['expect'];
    expectText: string;
    warn: boolean;
  }[];
  noChanges: string | null;
  more: string | null;
  mode: string | null;
  messages: {
    key: string;
    title: string;
    urgent: boolean;
    recipients: { key: string; name: string; text: string; ok: boolean }[];
  }[];
  moreMessages: string | null;
  waits: string | null;
}

/** A dry run in words. `body` names its conditions; without it they are counted (“Condition 2”). */
export function homeWorkshopDryRunView(
  dry: DryRun,
  body: HomeStepsBody | RuleBody | null,
  c: HomeWorkshopContext = {},
): HomeWorkshopDryRunView {
  const w = homeWorkshopWords(c.locale);
  const d = w.dryRun;
  const steps = body?.kind === 'steps' ? body : null;
  return {
    would: dry.would,
    headline: d.would[dry.would],
    acts: dry.would === 'act',
    checked: fillWords(d.checkedAt, { time: momentText(dry.at, c) }),
    sent: d.nothingSent,
    triggers: dry.triggers.map((t, i) => ({
      key: `t${i}`,
      text: t.when
        ? homeWorkshopWhenText(t.when, { ...c, body: c.body ?? body })
        : fillWords(w.parts.when, { n: String(i + 1) }),
      when: t.permitted
        ? t.next
          ? fillWords(d.next, { time: momentText(t.next, c) })
          : t.when?.on === 'time' || t.when?.on === 'sun'
            ? d.unknown
            : d.onChange
        : d.notPermitted,
      permitted: t.permitted,
    })),
    conditions:
      dry.part === 'do'
        ? dry.conditions.map((cond, i) => {
            const own = steps?.onlyIf[i];
            const state = cond.holds === null ? 'unknown' : cond.holds ? 'holds' : 'fails';
            const reading = homeWorkshopReading(cond.reading, c.locale);
            return {
              key: `c${i}`,
              text: own ? homeWorkshopIfText(own, c) : fillWords(w.parts.onlyIf, { n: String(i + 1) }),
              state,
              stateText: d[state],
              reading: reading ? fillWords(d.reads, { reading }) : null,
            };
          })
        : [],
    changes: dry.changes.map((ch, i) => {
      const now = homeWorkshopReading(ch.now, c.locale);
      const via = ch.via === 'scene' ? d.viaScene : ch.via === 'helper' ? d.viaHelper : null;
      const expectText =
        ch.expect === 'refused' && ch.refused
          ? `${d.expect.refused}: ${d.refused[ch.refused]}`
          : via
            ? `${d.expect[ch.expect]} · ${via}`
            : d.expect[ch.expect];
      return {
        key: `${ch.step}:${ch.value}:${i}`,
        name: ch.name,
        now: now ? fillWords(d.now, { reading: now }) : d.unread,
        wanted: homeWorkshopReading(ch.wanted, c.locale) ?? '',
        expect: ch.expect,
        expectText,
        warn: ch.expect === 'refused' || ch.expect === 'unknown',
      };
    }),
    noChanges: dry.changes.length === 0 && dry.changesMore === 0 && !dry.mode ? d.noChanges : null,
    more: dry.changesMore ? d.more(dry.changesMore) : null,
    mode: dry.mode
      ? fillWords(d.mode, { now: modeText(dry.mode.now, c), to: modeText(dry.mode.to, c) })
      : null,
    messages: dry.messages.map((m, i) => ({
      key: `${m.step}:${i}`,
      title: m.title,
      urgent: m.urgent,
      recipients: m.recipients.map((r) => ({
        key: r.person,
        name: r.name,
        text: d.messageWould[r.would],
        ok: r.would === 'deliver',
      })),
    })),
    moreMessages: dry.messagesMore ? d.moreMessages(dry.messagesMore) : null,
    waits: dry.waits ? fillWords(d.waits, { time: homeWorkshopDuration(dry.waits, c.locale) }) : null,
  };
}

/* After a run: who got its messages, and the runs it skipped ----------------------------------------------------- */

export interface HomeWorkshopDeliveriesView {
  messages: {
    key: string;
    title: string;
    to: string;
    urgent: boolean;
    recipients: { key: string; name: string; text: string; ok: boolean }[];
  }[];
  none: string | null;
}

export function homeWorkshopDeliveriesView(
  out: Deliveries,
  c: HomeWorkshopContext = {},
): HomeWorkshopDeliveriesView {
  const w = homeWorkshopWords(c.locale).deliveries;
  return {
    messages: out.messages.map((m, i) => ({
      key: `${m.part}:${m.step}:${i}`,
      title: m.title,
      to: 'everyone' in m.to ? w.everyone : w.people,
      urgent: m.urgent,
      recipients: m.recipients.map((r) => {
        const status = r.status === 'sent' ? w.status.sent(r.devices) : w.status[r.status];
        return {
          key: r.person,
          name: r.name,
          text: r.at ? fillWords(w.at, { status, time: momentText(r.at, c) }) : status,
          ok: r.status === 'sent' || r.status === 'pending',
        };
      }),
    })),
    none: out.messages.length ? null : w.none,
  };
}

export interface HomeWorkshopSkipView {
  key: string;
  time: string;
  part: string;
  text: string;
  by: string | null;
}

export function homeWorkshopSkipView(
  skip: Skipped['skips'][number],
  body: RuleBody | null,
  c: HomeWorkshopContext = {},
): HomeWorkshopSkipView {
  const w = homeWorkshopWords(c.locale).skipped;
  const s = skip.skip;
  let text: string;
  switch (s.why) {
    case 'not_met': {
      const reading = homeWorkshopReading(s.reading, c.locale);
      const own = body?.kind === 'steps' ? body.onlyIf[s.index] : undefined;
      const n = own ? `${s.index + 1} (${homeWorkshopIfText(own, c)})` : String(s.index + 1);
      text = reading ? fillWords(w.why.not_met_read, { n, reading }) : fillWords(w.why.not_met, { n });
      break;
    }
    case 'stale':
    case 'helper_unknown':
      text = fillWords(w.why[s.why], { value: valueText(s.value, c) });
      break;
    case 'missed':
      text = fillWords(w.why.missed, { time: momentText(s.down, c) });
      break;
    default:
      text = w.why[s.why];
  }
  return {
    key: `${skip.at}:${skip.part}:${s.why}`,
    time: homeRunTime(skip.at, c),
    part: skip.part === 'do' ? w.start : w.stop,
    text,
    by: skip.because
      ? fillWords(w.by, { what: homeWorkshopWhenText(skip.because, { ...c, body: c.body ?? body }) })
      : null,
  };
}
