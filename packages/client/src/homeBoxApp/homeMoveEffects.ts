/**
 * What a routine Home's AI suggests really does, in Home's own words (Home API 2.14, `move-ai.ts`;
 * docs/decisions/home.md HOM-253). The AI writes a sentence about each suggestion, and text planted in Home Assistant
 * could make that sentence say something harmless while the routine does something else. So the suggestion also says
 * the routine as Home would save it, read from its payload: its starts, conditions and steps, the undo, and the Home
 * Assistant automations that go off at Take over. A light's fade and lowest level, an alert's recipients, urgency,
 * quiet hours and answers, and every value a media step sends are said in full. Pure and shared by the web and the
 * phone.
 *
 * Things are named by the names the page passes, else by the operator's ids: never guessed, never left out. A media step
 * says that it acts only with an owner's or admin's grant: accepting a suggestion never grants it, and the AI can't.
 */
import { formatLocaleList, formatLocaleOf } from '@whombat/core/i18n';
import type { DeviceRow, Unit } from '@whombat/home-api';
import {
  type ControlValue,
  INCIDENT_ACKNOWLEDGE,
  type PersonRow,
  type Proposal,
  type RuleBody,
  type RuleDo,
  type RuleIf,
  type RuleWhen,
  type SceneRow,
  type ValueTest,
} from '@whombat/home-api/v2';
import { homeAccessRuleText } from '../homeBox/accessRules';
import { homeAlarmRuleText } from '../homeBox/alarmRules';
import { homePressText } from '../homeBox/buttons';
import { formatHomeStateWord } from '../homeBox/format';
import { homeSetOptionsText, homeTimeIfWords } from '../homeBox/lightSteps';
import { type HomeMediaNames, homeMediaStepText, NO_MEDIA_NAMES } from '../homeBox/mediaSteps';
import { homeRuleEditorWords, homeWeekdays } from '../homeBox/ruleEditor';
import type { HomeViewOptions } from '../homeBox/when';
import { homeMoveFill as fill, homeMoveWords } from './homeMove';
import { homeModesWords } from './modes';

type RuleProposal = Extract<Proposal, { kind: 'rule' }>;
type StepsBody = Extract<RuleBody, { kind: 'steps' }>;

/* Names ---------------------------------------------------------------------------------------------------------- */

/** Home's own names for what a routine points at; null where the page doesn't know one (its id shows instead). */
export interface HomeMoveEffectNames {
  device(id: string): string | null;
  /** A value's own name, its device's name and its unit. */
  value(id: string): { name: string; device: string | null; unit: Unit | null } | null;
  scene(id: string): string | null;
  person(id: string): string | null;
  /** A Home Assistant automation or scene by its name there. */
  automation?(entity: string): string | null;
  /** The media players' names, where the page read them. */
  media?: HomeMediaNames;
  /** A room by name, for a step that switches it off. */
  room?(id: string): string | null;
}

/** Nothing known: every line names the operator's ids. */
export const NO_MOVE_EFFECT_NAMES: HomeMoveEffectNames = {
  device: () => null,
  value: () => null,
  scene: () => null,
  person: () => null,
};

/** The names from the lists a page read: devices with their values, scenes, people and media players. */
export function homeMoveEffectNames(lists: {
  devices?: readonly (Pick<DeviceRow, 'id' | 'name' | 'main' | 'more'> &
    Partial<Pick<DeviceRow, 'room' | 'roomName'>>)[];
  scenes?: readonly Pick<SceneRow, 'scene' | 'name'>[];
  people?: readonly Pick<PersonRow, 'person' | 'name'>[];
  media?: HomeMediaNames;
}): HomeMoveEffectNames {
  const devices = new Map<string, string>();
  const rooms = new Map<string, string>();
  const values = new Map<string, { name: string; device: string | null; unit: Unit | null }>();
  for (const d of lists.devices ?? []) {
    devices.set(d.id, d.name);
    if (d.room && d.roomName) rooms.set(d.room, d.roomName);
    for (const v of [d.main, ...(d.more ?? [])]) {
      if (!v) continue;
      values.set(v.id, {
        name: v.name,
        device: d.name,
        unit: v.reading?.kind === 'number' ? v.reading.unit : null,
      });
    }
  }
  const scenes = new Map((lists.scenes ?? []).map((s) => [s.scene, s.name]));
  const people = new Map((lists.people ?? []).map((p) => [p.person, p.name]));
  return {
    device: (id) => devices.get(id) ?? null,
    value: (id) => values.get(id) ?? null,
    scene: (id) => scenes.get(id) ?? null,
    person: (id) => people.get(id) ?? null,
    room: (id) => rooms.get(id) ?? null,
    ...(lists.media ? { media: lists.media } : {}),
  };
}

/** What the account reads: the page's language, and the names it knows. */
export type HomeMoveEffectOptions = HomeViewOptions & { names?: HomeMoveEffectNames };

/* The routine ---------------------------------------------------------------------------------------------------- */

/** One part of a routine as Home would save it: its starts, conditions, steps, undo, program or what goes off. */
export interface HomeMoveEffectRow {
  key: 'when' | 'onlyIf' | 'then' | 'until' | 'program' | 'settings' | 'goesOff';
  label: string;
  text: string;
}

/** A suggested routine's parts, read from its payload, in the order the routine runs them. */
export function homeMoveRuleEffects(p: RuleProposal, o: HomeMoveEffectOptions = {}): HomeMoveEffectRow[] {
  const w = homeMoveWords(o.locale).ai.does;
  const names = o.names ?? NO_MOVE_EFFECT_NAMES;
  const body = p.payload.body;
  const say = ruleWords(names, o, body);
  const rows: HomeMoveEffectRow[] = [];
  if (body.kind === 'program') {
    rows.push({ key: 'program', label: w.program, text: w.programs[body.program] });
    if (body.settings.length)
      rows.push({
        key: 'settings',
        label: w.settings,
        text: and(
          body.settings.map((s) => `${s.word} ${say.setting(s.value)}`),
          o,
        ),
      });
  } else {
    rows.push({ key: 'when', label: w.when, text: or(body.when.map(say.when), o) });
    if (body.onlyIf.length)
      rows.push({ key: 'onlyIf', label: w.onlyIf, text: and(body.onlyIf.map(say.cond), o) });
    rows.push({ key: 'then', label: w.thenDo, text: and(body.do.map(say.step), o) });
    if (body.until)
      rows.push({
        key: 'until',
        label: w.until,
        text: fill(w.untilThen, {
          when: say.when(body.until.when),
          steps: and(body.until.do.map(say.step), o),
        }),
      });
  }
  if (p.payload.takesOver.length)
    rows.push({
      key: 'goesOff',
      label: w.goesOff,
      text: and(
        p.payload.takesOver.map((e) => names.automation?.(e) ?? e),
        o,
      ),
    });
  return rows;
}

/**
 * The routine in one paragraph, for beside the AI's sentence: “What Home would do · When: … . Then: … .”. Null for
 * anything but a routine.
 */
export function homeMoveEffectsText(p: Proposal, o: HomeMoveEffectOptions = {}): string | null {
  if (p.kind !== 'rule') return null;
  const w = homeMoveWords(o.locale).ai.does;
  const rows = homeMoveRuleEffects(p, o).map((r) =>
    // A part that is a sentence of its own already (a program's) doesn't get a second full stop.
    fill(w.row, { label: r.label, text: r.text.replace(/\.$/, '') }),
  );
  return `${w.label} · ${rows.join(' ')}`;
}

const and = (parts: string[], o: HomeViewOptions) => formatLocaleList(parts, o.locale);
const or = (parts: string[], o: HomeViewOptions) => formatLocaleList(parts, o.locale, 'disjunction');
const deviceOf = (value: string) => {
  const at = value.indexOf('.');
  return at < 0 ? value : value.slice(0, at);
};

/**
 * How a routine's parts are said. An alert says everyone and everything that decides who hears it and what an answer
 * may start, and a start on an answer names the alert and the answer by the words of `body`'s own messages.
 */
function ruleWords(names: HomeMoveEffectNames, o: HomeViewOptions, body: RuleBody) {
  const w = homeMoveWords(o.locale).ai.does;
  const modes = homeModesWords(o.locale).mode.modes as Record<string, string>;
  const days = homeWeekdays(o.locale);
  const alerts = alertNames(body);
  /** A value with its device, by name where known; an unknown one keeps its own id, so nothing is left out. */
  const value = (id: string) => {
    const v = names.value(id);
    const device = v?.device ?? names.device(deviceOf(id));
    if (v) return device ? `${device} · ${v.name}` : v.name;
    return device ? `${device} · ${id.slice(deviceOf(id).length + 1) || id}` : id;
  };
  // A review must distinguish nearby thresholds and waits, even when a live reading would be rounded.
  const numbers = new Intl.NumberFormat(formatLocaleOf(o.locale), {
    maximumSignificantDigits: 21,
    useGrouping: false,
  });
  const decimal = (n: number) => numbers.format(n).replace(/^-/, '−');
  const number = (id: string, n: number) => {
    const unit = names.value(id)?.unit;
    return unit ? `${decimal(n)} ${unit}` : decimal(n);
  };
  const time = (seconds: number) => {
    if (seconds % 3600 === 0) return fill(w.hour, { n: seconds / 3600 });
    if (seconds % 60 === 0) return fill(w.min, { n: seconds / 60 });
    return fill(w.sec, { n: seconds });
  };
  const onDays = (what: string, picked?: readonly string[]) =>
    picked && picked.length < 7
      ? fill(w.onDays, {
          what,
          days: and(
            days.filter((d) => picked.includes(d.day)).map((d) => d.short),
            o,
          ),
        })
      : what;
  const who = (id: string) =>
    id === 'anyone' ? w.anyone : id === 'everyone' ? w.everyone : (names.person(id) ?? id);
  const states = (list: readonly string[]) =>
    or(
      list.map((s) => formatHomeStateWord(s, o.locale)),
      o,
    );
  const test = (id: string, t: ValueTest, now: boolean) => {
    const v = value(id);
    switch (t.is) {
      case 'above':
        return fill(now ? w.isAbove : w.above, { value: v, than: number(id, t.than) });
      case 'below':
        return fill(now ? w.isBelow : w.below, { value: v, than: number(id, t.than) });
      case 'on':
        return fill(t.on ? (now ? w.isOn : w.turnsOn) : now ? w.isOff : w.turnsOff, { value: v });
      case 'open':
        return fill(t.open ? (now ? w.isOpen : w.opens) : now ? w.isClosed : w.closes, { value: v });
      case 'present':
        return fill(t.present ? w.someone : w.nobody, { value: v });
      case 'state':
        return fill(now ? w.isState : w.becomes, { value: v, states: states(t.states) });
    }
  };
  const when = (x: RuleWhen): string => {
    switch (x.on) {
      case 'value': {
        const said = test(x.value, x.test, false);
        return x.for ? fill(w.forTime, { what: said, time: time(x.for) }) : said;
      }
      case 'time':
        return onDays(fill(w.at, { time: x.at }), x.days);
      case 'sun': {
        const event = x.event === 'sunrise' ? w.sunrise : w.sunset;
        const at =
          x.offset === 0
            ? fill(w.atSun, { event })
            : fill(x.offset > 0 ? w.afterSun : w.beforeSun, { time: time(Math.abs(x.offset) * 60), event });
        return onDays(at, x.days);
      }
      case 'every':
        return fill(w.every, { time: time(x.minutes * 60) });
      case 'start':
        return w.start;
      case 'mode':
        return fill(w.modeBecomes, { mode: modes[x.to] ?? x.to });
      case 'presence':
        return fill(x.change === 'arrives' ? w.arrives : w.leaves, { who: who(x.who) });
      case 'alert_answer': {
        // The alert by its message's title and the answer by its label, never by their keys.
        const alert = alerts.get(x.incident);
        if (!alert) return w.anAnswer;
        if (x.action === INCIDENT_ACKNOWLEDGE) return fill(w.acknowledges, { title: alert.title });
        const answer = alert.answers.get(x.action);
        return answer ? fill(w.answers, { answer, title: alert.title }) : w.anAnswer;
      }
      case 'button': {
        // Which key exactly: a KNX value may listen to several addresses, and each is a button of its own.
        const button = x.button.address
          ? `${value(x.button.value)} (${x.button.address})`
          : value(x.button.value);
        const how = homePressText(x.press, homeRuleEditorWords(o.locale));
        return fill(x.replies ? w.buttonReplies : w.button, { button, how });
      }
      case 'alarm':
        return homeAlarmRuleText(x, o.locale);
    }
  };
  const cond = (x: RuleIf): string => {
    switch (x.if) {
      case 'value':
        return test(x.value, x.test, true);
      case 'time': {
        // A window may be the whole day and hold only in some months, each said as Home keeps it.
        const t = homeTimeIfWords(x, o.locale);
        const what = t.allDay
          ? t.season || t.allDay
          : [fill(w.between, { from: x.from, to: x.to }), t.season].filter(Boolean).join(' ');
        return onDays(what, x.days);
      }
      case 'sun':
        return x.is === 'up' ? w.sunUp : w.sunDown;
      case 'mode': {
        const said = fill(w.modeIs, {
          modes: or(
            x.is.map((m) => modes[m] ?? m),
            o,
          ),
        });
        return x.guests === undefined ? said : `${said} ${x.guests ? w.guests : w.noGuests}`;
      }
      case 'presence':
        return fill(x.is === 'home' ? w.isHome : w.isAway, { who: who(x.who) });
      case 'alarm':
        return homeAlarmRuleText(x, o.locale);
      case 'any':
        return fill(w.oneOf, { list: or(x.of.map(cond), o) });
    }
  };
  const setting = (v: ControlValue, id?: string): string => {
    if (typeof v === 'boolean') return v ? w.on : w.off;
    if (typeof v === 'number') return id ? number(id, v) : decimal(v);
    if (typeof v === 'object' && v !== null) return `${decimal(v.hue)}° · ${decimal(v.saturation)} %`;
    return formatHomeStateWord(v, o.locale);
  };
  const step = (x: RuleDo): string => {
    switch (x.do) {
      case 'set': {
        const id = `${x.device}.${x.control}`;
        const device = names.device(x.device) ?? names.value(id)?.device ?? x.device;
        const own = names.value(id)?.name ?? x.control;
        const said =
          x.control === 'on' && typeof x.value === 'boolean'
            ? fill(x.value ? w.setOn : w.setOff, { device })
            : fill(w.setTo, { what: `${device} · ${own}`, value: setting(x.value, id) });
        // A light's fade and lowest level are part of what it sends.
        const options = homeSetOptionsText(x, o.locale);
        return options ? `${said}, ${options}` : said;
      }
      case 'scene':
        return fill(w.scene, { name: names.scene(x.scene) ?? x.scene });
      case 'room_off':
        return fill(x.what === 'lights' ? w.roomLights : w.roomDevices, {
          room: names.room?.(x.room) ?? x.room,
        });
      case 'alarm':
        return homeAlarmRuleText(x, o.locale);
      case 'access':
        return homeAccessRuleText(x, o.locale, names.device);
      case 'wait':
        return fill(w.wait, { time: time(x.seconds) });
      case 'mode':
        return fill(w.modeTo, { mode: modes[x.to] ?? x.to });
      case 'media':
        // Exactly what it would send, and that only an owner's or admin's grant lets it act.
        return homeMediaStepText(x, names.media ?? NO_MEDIA_NAMES, { locale: o.locale ?? null, grant: true });
      case 'notify': {
        const to = 'everyone' in x.to ? w.everyone : and(x.to.people.map(who), o);
        const i = x.incident;
        if (!i) return fill(x.urgent ? w.notifyUrgent : w.notify, { who: to, title: x.title, says: x.says });
        const parts = [
          ...(x.urgent ? [w.alert.urgent] : []),
          ...(i.quiet === 'break_through' ? [w.alert.breaksQuiet] : []),
          ...(i.roles
            ? [
                fill(w.alert.roles, {
                  roles: and(
                    i.roles.map((r) => w.alert.role[r]),
                    o,
                  ),
                }),
              ]
            : []),
          ...(i.minRole === 'member' ? [] : [w.alert.least[i.minRole]]),
          ...(i.actions.length
            ? [
                fill(w.alert.answers, {
                  answers: and(
                    i.actions.map((a) =>
                      a.minRole && a.minRole !== 'member'
                        ? fill(w.alert.answerRole[a.minRole], { answer: a.label })
                        : a.label,
                    ),
                    o,
                  ),
                }),
              ]
            : []),
          fill(w.alert.expires, { time: time(i.expiresInS) }),
        ];
        return fill(w.alert.step, {
          step: fill(w.alert[i.change], { who: to, title: x.title, says: x.says }),
          parts: parts.join(', '),
        });
      }
    }
  };
  return { when, cond, step, setting: (v: ControlValue) => setting(v) };
}

/** A routine's alerts by key: the title of each one's first message and its answers' labels. */
function alertNames(body: RuleBody): Map<string, { title: string; answers: Map<string, string> }> {
  const out = new Map<string, { title: string; answers: Map<string, string> }>();
  if (body.kind !== 'steps') return out;
  const steps: StepsBody['do'] = [...body.do, ...(body.until?.do ?? [])];
  for (const s of steps) {
    if (s.do !== 'notify' || !s.incident) continue;
    const alert = out.get(s.incident.key) ?? { title: s.title, answers: new Map<string, string>() };
    for (const a of s.incident.actions) if (!alert.answers.has(a.id)) alert.answers.set(a.id, a.label);
    out.set(s.incident.key, alert);
  }
  return out;
}
