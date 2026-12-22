/**
 * The routine workshop's small words (`workshop.ts`): a number, a reading, a length of time, and a start, a condition or
 * a step of an automation in a few words, by the names the home gives its things.
 */
import { formatLocaleList, formatLocaleOf } from '@whombat/core/i18n';
import {
  INCIDENT_ACKNOWLEDGE,
  type PlaceMode,
  type Reading,
  type RuleBody,
  type RuleDo,
  type RuleIf,
  type RuleWhen,
  type RunReading,
} from '@whombat/home-api/v2';
import { homeAccessRuleText } from '../homeBox/accessRules';
import { homeAlarmRuleText } from '../homeBox/alarmRules';
import { homePressText } from '../homeBox/buttons';
import { formatHomeNumber, formatHomeReading, formatHomeStateWord } from '../homeBox/format';
import { homeCapital, homeSetOptionsText, homeTimeIfWords } from '../homeBox/lightSteps';
import { homeMediaStepText, NO_MEDIA_NAMES } from '../homeBox/mediaSteps';
import { homeRuleEditorWords, homeWeekdays } from '../homeBox/ruleEditor';
import type { HomeWeekday } from '../homeBox/ruleForm';
import { NO_RULE_NAMES } from '../homeBox/rules';
import { homeClock, homeDayKey } from '../homeBox/when';
import { fillWords } from './words';
import type { HomeWorkshopContext } from './workshop';
import { homeWorkshopWords } from './workshopWords';

/* Small words ---------------------------------------------------------------------------------------------------- */

export const deviceOf = (value: string) => value.slice(0, value.lastIndexOf('.'));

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

export function daysText(days: readonly HomeWeekday[] | undefined, c: HomeWorkshopContext): string {
  const w = homeWorkshopWords(c.locale).describe;
  if (!days || days.length === 0 || days.length === 7) return w.everyDay;
  const week = homeWeekdays(c.locale);
  return week
    .filter((d) => days.includes(d.day))
    .map((d) => d.short)
    .join(', ');
}

export function modeText(mode: PlaceMode, c: HomeWorkshopContext): string {
  return homeRuleEditorWords(c.locale).mode[mode];
}

/** A value's name with its device's, as the editors list it; general words when the home hasn't named it. */
export function valueText(id: string, c: HomeWorkshopContext): string {
  const picked = c.choices?.value(id);
  if (picked)
    return picked.deviceName === picked.name ? picked.name : `${picked.deviceName} · ${picked.name}`;
  const named = (c.names ?? NO_RULE_NAMES).value(id);
  if (named)
    return named.device && named.device !== named.name ? `${named.device} · ${named.name}` : named.name;
  return homeWorkshopWords(c.locale).describe.aValue;
}

export function deviceText(id: string, c: HomeWorkshopContext): string {
  const device = deviceOf(id);
  return (
    c.choices?.device(device)?.name ??
    (c.names ?? NO_RULE_NAMES).device(device) ??
    (c.names ?? NO_RULE_NAMES).value(id)?.device ??
    valueText(id, c)
  );
}

export function unitOf(id: string, c: HomeWorkshopContext): string | null {
  const v = c.choices?.value(id);
  if (v?.range?.kind === 'number') return v.range.unit;
  if (v?.reading?.kind === 'number') return v.reading.unit;
  return (c.names ?? NO_RULE_NAMES).value(id)?.unit ?? null;
}

/** What a `set` step sets a value to, in the value's own words. */
export function controlText(target: string, value: unknown, c: HomeWorkshopContext): string {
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

export function whoText(who: string, c: HomeWorkshopContext): string {
  const w = homeWorkshopWords(c.locale).describe;
  if (who === 'anyone') return w.anyone;
  if (who === 'everyone') return w.everyone;
  return c.choices?.person(who)?.name ?? w.someonePerson;
}

export function sceneText(scene: string, c: HomeWorkshopContext): string {
  return (
    c.choices?.scenes.find((s) => s.scene === scene)?.name ?? homeWorkshopWords(c.locale).describe.aScene
  );
}

type Test = Extract<RuleWhen, { on: 'value' }>['test'];

export function testText(value: string, test: Test, c: HomeWorkshopContext): string {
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
      return homeAlarmRuleText(when, c.locale, (id) => c.choices?.alarm?.find((p) => p.id === id)?.name);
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
export function buttonText(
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

export function roomText(room: string, c: HomeWorkshopContext): string {
  return (
    c.choices?.allRooms?.find((r) => r.id === room)?.name ??
    c.choices?.rooms.find((r) => r.id === room)?.name ??
    (c.names ?? NO_RULE_NAMES).room(room) ??
    homeWorkshopWords(c.locale).describe.aRoom
  );
}

/** A rule's alerts by key: the title of each one's first message and its answers' labels. */
export function alertNames(body: RuleBody): Map<string, { title: string; answers: Map<string, string> }> {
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
      return homeAlarmRuleText(cond, c.locale, (id) => c.choices?.alarm?.find((p) => p.id === id)?.name);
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
      return homeAlarmRuleText(step, c.locale, (id) => c.choices?.alarm?.find((p) => p.id === id)?.name);
    case 'access':
      return homeAccessRuleText(step, c.locale, (id) => (c.names ?? NO_RULE_NAMES).device(id));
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
export function momentText(iso: string, c: HomeWorkshopContext): string {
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
