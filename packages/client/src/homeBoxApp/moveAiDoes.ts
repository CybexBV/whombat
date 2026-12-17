/**
 * What an AI move suggestion really does, in Home's own words (Home API 2.14, `move-ai.ts`; docs/decisions/home.md
 * HOM-253). The AI writes a sentence about each suggestion, and text planted in Home Assistant could make that sentence
 * say something harmless while the suggestion does something else. So every card also shows the suggestion as Home
 * would apply it, read from its payload and named from Home's own lists: an answer's item with its room and kind before
 * and after, a rule's triggers, conditions and steps with the Home Assistant automations it takes over, a dashboard's
 * name and an outline of its pages. Pure and shared by the web and the phone; the pages bring the reads.
 *
 * A step on a media player or display (2.35) is said with every value it sends and that it acts only with an owner's or
 * admin's grant: accepting a suggestion never grants it, and the AI can't.
 */
import { formatLocaleList } from '@whombat/core/i18n';
import type { DeviceKind, DeviceRow, RoomCard, Unit } from '@whombat/home-api';
import {
  type ControlValue,
  type DashboardSection,
  type ImportReviewItem,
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

type StepsBody = Extract<RuleBody, { kind: 'steps' }>;

import { formatHomeNumber, formatHomeReading } from '../homeBox/format';
import { homeBoxWords } from '../homeBox/index';
import { homeSetOptionsText, homeTimeIfWords } from '../homeBox/lightSteps';
import { type HomeMediaNames, homeMediaStepText, NO_MEDIA_NAMES } from '../homeBox/mediaSteps';
import { homeWeekdays } from '../homeBox/ruleEditor';
import type { HomeViewOptions } from '../homeBox/when';
import { homeDashboardWords } from './dashboards';
import { homeModesWords } from './modes';
import { fillWords, homeMigrateWords } from './words';

type Vars = Record<string, string | number>;
const fill = (text: string, vars: Vars) =>
  fillWords(text, Object.fromEntries(Object.entries(vars).map(([k, v]) => [k, String(v)])));

/* Names ---------------------------------------------------------------------------------------------------------- */

/** Home's own names for what a suggestion points at; null where Home doesn't know it (the id shows instead). */
export interface HomeMoveAiNames {
  /** One of Bring in's questions: what it is about now, and Home's reason in one sentence. */
  review(item: string): Pick<ImportReviewItem, 'target' | 'says'> | null;
  device(id: string): { name: string; kind: DeviceKind; room: string | null } | null;
  /** A value's own name, its device's name and its unit. */
  value(id: string): { name: string; device: string | null; unit: Unit | null } | null;
  room(id: string): string | null;
  scene(id: string): string | null;
  person(id: string): string | null;
  /** From 2.35: the media players' names, where the page read them; else a step names the operator's keys. */
  media?: HomeMediaNames;
}

/** Nothing known: every line names ids. */
export const NO_MOVE_AI_NAMES: HomeMoveAiNames = {
  review: () => null,
  device: () => null,
  value: () => null,
  room: () => null,
  scene: () => null,
  person: () => null,
};

/** The names from Home's lists, as the review reads them: Bring in's questions, devices, rooms, scenes and people. */
export function homeMoveAiNames(lists: {
  review?: readonly Pick<ImportReviewItem, 'item' | 'target' | 'says'>[];
  devices?: readonly Pick<DeviceRow, 'id' | 'name' | 'kind' | 'room' | 'roomName' | 'main' | 'more'>[];
  rooms?: readonly Pick<RoomCard, 'id' | 'name'>[];
  scenes?: readonly Pick<SceneRow, 'scene' | 'name'>[];
  people?: readonly Pick<PersonRow, 'person' | 'name'>[];
}): HomeMoveAiNames {
  const review = new Map((lists.review ?? []).map((r) => [r.item, r]));
  const devices = new Map<string, { name: string; kind: DeviceKind; room: string | null }>();
  const values = new Map<string, { name: string; device: string | null; unit: Unit | null }>();
  const rooms = new Map((lists.rooms ?? []).map((r) => [r.id, r.name]));
  for (const d of lists.devices ?? []) {
    devices.set(d.id, { name: d.name, kind: d.kind, room: d.room });
    if (d.room && d.roomName && !rooms.has(d.room)) rooms.set(d.room, d.roomName);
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
    review: (item) => review.get(item) ?? null,
    device: (id) => devices.get(id) ?? null,
    value: (id) => values.get(id) ?? null,
    room: (id) => rooms.get(id) ?? null,
    scene: (id) => scenes.get(id) ?? null,
    person: (id) => people.get(id) ?? null,
  };
}

/* What it does --------------------------------------------------------------------------------------------------- */

/** A suggestion as Home would apply it: a title and labelled lines, under “What Home does”. */
export interface HomeProposalDoes {
  label: string;
  /** The item's, the rule's or the dashboard's name. */
  title: string;
  rows: { key: string; label: string; text: string }[];
}

const deviceOf = (value: string) => value.slice(0, value.indexOf('.'));
const ARROW = ' → ';

/** What an answer, a rule or a dashboard does; null for what stays in Home Assistant. */
export function homeProposalDoes(
  p: Proposal,
  names: HomeMoveAiNames = NO_MOVE_AI_NAMES,
  o: HomeViewOptions = {},
): HomeProposalDoes | null {
  switch (p.kind) {
    case 'answer':
      return answerDoes(p, names, o);
    case 'rule':
      return ruleDoes(p, names, o);
    case 'dashboard':
      return dashboardDoes(p, names, o);
    default:
      return null;
  }
}

function answerDoes(
  p: Extract<Proposal, { kind: 'answer' }>,
  names: HomeMoveAiNames,
  o: HomeViewOptions,
): HomeProposalDoes {
  const w = homeMigrateWords(o.locale).ai.does;
  const a = w.answer;
  const kinds = homeBoxWords(o.locale).kinds as Record<string, string>;
  const { item, answer, room, kind } = p.payload;
  const asked = names.review(item);
  const target = asked?.target ?? null;
  const rows: HomeProposalDoes['rows'] = [];
  if (asked) rows.push({ key: 'asked', label: a.asked, text: asked.says });
  const roomName = (id: string) => names.room(id) ?? id;
  const change = (before: string | null, after: string | null) =>
    after === null || after === before
      ? fill(a.keep, { name: before ?? a.noRoom })
      : `${before ?? a.noRoom}${ARROW}${after}`;
  if (target?.kind === 'device' || (!target && (room || kind))) {
    const device = target?.kind === 'device' ? names.device(target.device) : null;
    const before = target?.kind === 'device' ? (target.room?.name ?? null) : null;
    const after = answer === 'changed' && room ? roomName(room) : null;
    if (target || room)
      rows.push({
        key: 'room',
        label: a.room,
        text: target
          ? change(before, after)
          : answer === 'changed'
            ? `${ARROW.trim()} ${roomName(room ?? '')}`
            : fill(a.keep, { name: roomName(room ?? '') }),
      });
    const kindBefore = device ? (kinds[device.kind] ?? device.kind) : null;
    const kindAfter = answer === 'changed' && kind ? (kinds[kind] ?? kind) : null;
    if (kindBefore || kindAfter)
      rows.push({
        key: 'kind',
        label: a.kind,
        text: kindBefore ? change(kindBefore, kindAfter) : `${ARROW.trim()} ${kindAfter}`,
      });
  } else {
    const merge = item.startsWith('merge:');
    rows.push({
      key: 'answer',
      label: a.answerLabel,
      text: answer === 'keep_apart' ? a.apart : answer === 'right' ? (merge ? a.asOne : a.right) : a.changed,
    });
    if (target?.kind === 'room' && target.floor)
      rows.push({ key: 'floor', label: a.floor, text: target.floor.name });
  }
  // The AI names the question by its id; a question no longer in Home's list has no name to show, so say what it is.
  return { label: w.label, title: target?.name ?? a.question, rows };
}

/* A rule, from its body ------------------------------------------------------------------------------------------ */

function ruleDoes(
  p: Extract<Proposal, { kind: 'rule' }>,
  names: HomeMoveAiNames,
  o: HomeViewOptions,
): HomeProposalDoes {
  const w = homeMigrateWords(o.locale).ai.does;
  const body = p.payload.body;
  const rows: HomeProposalDoes['rows'] = [];
  if (body.kind === 'program') {
    rows.push({ key: 'program', label: w.rule.program, text: w.rule.programs[body.program] });
  } else {
    const say = ruleWords(names, o, body);
    rows.push({ key: 'when', label: w.rule.when, text: or(body.when.map(say.when), o) });
    if (body.onlyIf.length)
      rows.push({ key: 'onlyIf', label: w.rule.onlyIf, text: and(body.onlyIf.map(say.cond), o) });
    rows.push({ key: 'then', label: w.rule.thenDo, text: and(body.do.map(say.step), o) });
    if (body.until)
      rows.push({
        key: 'until',
        label: w.rule.until,
        text: fill(w.rule.untilThen, {
          when: say.when(body.until.when),
          steps: and(body.until.do.map(say.step), o),
        }),
      });
  }
  if (p.payload.takesOver.length)
    rows.push({ key: 'takesOver', label: w.rule.takesOver, text: p.payload.takesOver.join(', ') });
  return { label: w.label, title: p.payload.name, rows };
}

const and = (parts: string[], o: HomeViewOptions) => formatLocaleList(parts, o.locale);
const or = (parts: string[], o: HomeViewOptions) =>
  parts.length < 2 ? (parts[0] ?? '') : parts.join(`${homeMigrateWords(o.locale).ai.does.rule.or}`);

/**
 * How a rule's parts are said, with Home's names. An incident alert says every part that decides who hears it and what
 * an answer may start, and a start on an answer names the alert and the answer by the words of `body`'s own messages.
 */
function ruleWords(names: HomeMoveAiNames, o: HomeViewOptions, body?: StepsBody) {
  const w = homeMigrateWords(o.locale).ai.does.rule;
  const modes = homeModesWords(o.locale).mode.modes as Record<string, string>;
  const days = homeWeekdays(o.locale);
  // The rule's alerts by key: its first message's title and each answer's label, never the keys themselves.
  const alerts = new Map<string, { title: string; answers: Map<string, string> }>();
  for (const s of body ? [...body.do, ...(body.until?.do ?? [])] : []) {
    if (s.do !== 'notify' || !s.incident) continue;
    const alert = alerts.get(s.incident.key) ?? { title: s.title, answers: new Map<string, string>() };
    for (const a of s.incident.actions) if (!alert.answers.has(a.id)) alert.answers.set(a.id, a.label);
    alerts.set(s.incident.key, alert);
  }
  const value = (id: string) => {
    const v = names.value(id);
    const device = v?.device ?? names.device(deviceOf(id))?.name ?? null;
    if (v && device) return `${device} · ${v.name}`;
    return v?.name ?? device ?? id;
  };
  const number = (id: string, n: number) => {
    const unit = names.value(id)?.unit ?? null;
    return unit
      ? formatHomeReading({ kind: 'number', value: n, unit }, o.locale)
      : formatHomeNumber(n, Number.isInteger(n) ? 0 : 1, o.locale);
  };
  const time = (seconds: number) => {
    if (seconds < 60) return fill(w.sec, { n: seconds });
    if (seconds < 3600 || seconds % 3600 !== 0) {
      const m = Math.round(seconds / 60);
      return m >= 60 && m % 60 === 0 ? fill(w.hour, { n: m / 60 }) : fill(w.min, { n: m });
    }
    return fill(w.hour, { n: seconds / 3600 });
  };
  const onDays = (what: string, picked?: readonly string[]) =>
    picked && picked.length < 7
      ? fill(w.onDays, {
          what,
          days: formatLocaleList(
            days.filter((d) => picked.includes(d.day)).map((d) => d.short),
            o.locale,
          ),
        })
      : what;
  const who = (id: string) =>
    id === 'anyone' ? w.anyone : id === 'everyone' ? w.everyone : (names.person(id) ?? id);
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
      default:
        return fill(now ? w.isState : w.becomes, { value: v, states: t.states.join(' / ') });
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
      default: {
        const alert = alerts.get(x.incident);
        if (!alert) return w.anAnswer;
        if (x.action === INCIDENT_ACKNOWLEDGE) return fill(w.acknowledges, { title: alert.title });
        const answer = alert.answers.get(x.action);
        return answer ? fill(w.answers, { answer, title: alert.title }) : w.anAnswer;
      }
    }
  };
  const cond = (x: RuleIf): string => {
    switch (x.if) {
      case 'value':
        return test(x.value, x.test, true);
      case 'time': {
        // From 2.32 a window may be the whole day and hold only in some months, each said as Home keeps it.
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
      default:
        return fill(w.oneOf, { list: or(x.of.map(cond), o) });
    }
  };
  const setValue = (id: string, v: ControlValue): string => {
    if (typeof v === 'boolean') return v ? w.on : w.off;
    if (typeof v === 'number') return number(id, v);
    if (typeof v === 'object' && v !== null)
      return formatHomeReading({ kind: 'colour', hue: v.hue, saturation: v.saturation }, o.locale);
    return String(v);
  };
  const step = (x: RuleDo): string => {
    switch (x.do) {
      case 'set': {
        const id = `${x.device}.${x.control}`;
        const device = names.device(x.device)?.name ?? names.value(id)?.device ?? x.device;
        const own = names.value(id)?.name ?? x.control;
        const said =
          x.control === 'on' && typeof x.value === 'boolean'
            ? fill(x.value ? w.setOn : w.setOff, { device })
            : fill(w.setTo, { what: `${device} · ${own}`, value: setValue(id, x.value) });
        // A light's fade and lowest level (2.32) are shown too: they are part of what it sends.
        const options = homeSetOptionsText(x, o.locale);
        return options ? `${said}, ${options}` : said;
      }
      case 'scene':
        return fill(w.scene, { name: names.scene(x.scene) ?? x.scene });
      case 'wait':
        return fill(w.wait, { time: time(x.seconds) });
      case 'mode':
        return fill(w.modeTo, { mode: modes[x.to] ?? x.to });
      case 'media':
        // Exactly what it would send, and that only an owner's or admin's grant lets it act (2.35).
        return homeMediaStepText(x, names.media ?? NO_MEDIA_NAMES, { locale: o.locale ?? null, grant: true });
      case 'notify': {
        const to = 'everyone' in x.to ? w.everyone : formatLocaleList(x.to.people.map(who), o.locale);
        const i = x.incident;
        if (!i) return fill(x.urgent ? w.notifyUrgent : w.notify, { who: to, title: x.title, says: x.says });
        const parts = [
          ...(x.urgent ? [w.alert.urgent] : []),
          ...(i.quiet === 'break_through' ? [w.alert.breaksQuiet] : []),
          ...(i.roles
            ? [
                fill(w.alert.roles, {
                  roles: formatLocaleList(
                    i.roles.map((r) => w.alert.role[r]),
                    o.locale,
                  ),
                }),
              ]
            : []),
          ...(i.minRole === 'member' ? [] : [w.alert.least[i.minRole]]),
          ...(i.actions.length
            ? [
                fill(w.alert.answers, {
                  answers: formatLocaleList(
                    i.actions.map((a) =>
                      a.minRole && a.minRole !== 'member'
                        ? fill(w.alert.answerRole[a.minRole], { answer: a.label })
                        : a.label,
                    ),
                    o.locale,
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
  return { when, cond, step };
}

/* A dashboard, as an outline ------------------------------------------------------------------------------------- */

/** How many things a section lists, for the outline; null for a section that lists nothing. */
function sectionCount(s: DashboardSection): number | null {
  switch (s.kind) {
    case 'chips':
      return s.chips.length;
    case 'rooms':
      return s.rooms.length;
    case 'pages':
      return s.pages.length;
    case 'readings':
    case 'switches':
      return s.items.length;
    case 'lights':
      return s.lights.length;
    case 'scenes':
      return s.scenes.length;
    case 'blinds':
      return s.blinds.length;
    default:
      return null;
  }
}

function dashboardDoes(
  p: Extract<Proposal, { kind: 'dashboard' }>,
  names: HomeMoveAiNames,
  o: HomeViewOptions,
): HomeProposalDoes {
  const w = homeMigrateWords(o.locale).ai.does;
  const dw = homeDashboardWords(o.locale);
  const d = p.payload.dashboard;
  const rows: HomeProposalDoes['rows'] = [
    { key: 'who', label: w.dashboard.who, text: d.shared ? w.dashboard.everyone : dw.manage.personal },
  ];
  for (const page of d.pages) {
    const sections = page.sections.map((s) => {
      const n = sectionCount(s);
      const name = dw.kinds[s.kind].name;
      return n === null ? name : `${name} · ${n}`;
    });
    // A page's room adds something only when Home knows its name and the title doesn't say it already.
    const room = page.room ? names.room(page.room) : null;
    rows.push({
      key: `page:${page.key}`,
      label: room && room.toLowerCase() !== page.title.toLowerCase() ? `${page.title} (${room})` : page.title,
      text: sections.length ? sections.join(', ') : dw.page.empty,
    });
  }
  return { label: w.label, title: d.name, rows };
}
