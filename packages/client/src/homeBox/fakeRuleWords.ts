/**
 * How the made-up Home box says an automation or a scene in a sentence (`fakeRules.ts`): what starts it, what must hold
 * and what it does, with the names of the made-up home.
 */
import type { DevicePage } from '@whombat/home-api';
import type { HomeCallInput } from '@whombat/home-api/v2';
import {
  type ButtonPress,
  type ButtonRef,
  type RuleBody,
  type RuleDo,
  type RuleIf,
  type RuleWhen,
  roleMay,
  type SceneRow,
  type ValueTest,
} from '@whombat/home-api/v2';
import { id16 } from './fakeRuleSeeds';

type SceneDraftInput = HomeCallInput<'scenes.draft'>;

/** How a push is said after “is” (“is pushed long”). */
const PRESS_WORDS: Record<Exclude<ButtonPress['is'], 'scene' | 'other'>, string> = {
  press: 'pushed down',
  release: 'let go',
  short: 'pushed short',
  long: 'pushed long',
  double: 'pushed twice',
  triple: 'pushed three times',
  on: 'switched on',
  off: 'switched off',
  brighter: 'pushed brighter',
  darker: 'pushed darker',
  up: 'pushed up',
  down: 'pushed down for the blind',
  stop: 'pushed to stop',
  turn_right: 'turned right',
  turn_left: 'turned left',
};

/** The names a draft's sentence uses for a button and a room. */
export interface PlaceNames {
  button(ref: ButtonRef): string | null;
  room(room: string): string | null;
}
const NO_PLACES: PlaceNames = { button: () => null, room: () => null };

function pressWords(press: ButtonPress): string {
  if (press.is === 'scene') return `used for scene ${press.number}`;
  return press.is === 'other' ? `used (${press.word})` : PRESS_WORDS[press.is];
}

/** People's names, as a draft's sentence says them. */
export type PersonNames = (person: string) => string | null;

const MODE_WORDS: Record<string, string> = { home: 'Home', away: 'Away', night: 'Night', holiday: 'Holiday' };

function whoWords(who: string, people: PersonNames): string {
  if (who === 'anyone') return 'someone';
  if (who === 'everyone') return 'everyone';
  return people(who) ?? 'someone';
}

export type Pages = Map<string, DevicePage | null>;

/** Ids of 16 letters a–z and 2–7 from a counter, as the Home box makes its own. */
export function countedId(prefix: string, word: string, n: number): string {
  const letters = String(n)
    .split('')
    .map((d) => 'abcdefghij'[Number(d)])
    .join('');
  return id16(prefix, `${word.replace(/[^a-z]/gi, '').slice(0, 8)}${letters}`);
}

const lower = (name: string) => name.charAt(0).toLocaleLowerCase() + name.slice(1);

/** How a draft's sentence names a value: its device, and its own name where the device has several. */
function valueName(pages: Pages, id: string): string {
  if (id === 'sun.elevation' || id === 'sun.azimuth') return 'the sun';
  const device = id.slice(0, id.lastIndexOf('.'));
  const page = pages.get(device);
  const v = page?.values.find((x) => x.id === id);
  if (!page) return id;
  return v && v.name !== page.device.name && page.values.length > 1
    ? `the ${lower(page.device.name)} ${lower(v.name)}`
    : `the ${lower(page.device.name)}`;
}

function testWords(test: ValueTest, becomes: boolean): string {
  switch (test.is) {
    case 'above':
      return `${becomes ? 'goes ' : 'is '}above ${test.than}`;
    case 'below':
      return `${becomes ? 'goes ' : 'is '}below ${test.than}`;
    case 'on':
      return `${becomes ? 'goes' : 'is'} ${test.on ? 'on' : 'off'}`;
    case 'open':
      return becomes ? (test.open ? 'opens' : 'closes') : `is ${test.open ? 'open' : 'closed'}`;
    case 'present':
      return test.present ? 'sees someone' : 'sees nobody';
    case 'state':
      return `${becomes ? 'becomes' : 'is'} ${test.states.join(' or ')}`;
  }
}

const DAY_NAMES: Record<string, string> = {
  mon: 'Mondays',
  tue: 'Tuesdays',
  wed: 'Wednesdays',
  thu: 'Thursdays',
  fri: 'Fridays',
  sat: 'Saturdays',
  sun: 'Sundays',
};

function daysWords(days: readonly string[] | undefined): string {
  if (!days?.length) return '';
  const set = [...days].sort();
  if (set.join() === ['fri', 'mon', 'thu', 'tue', 'wed'].join()) return ' on weekdays';
  if (set.join() === ['sat', 'sun'].join()) return ' at weekends';
  return ` on ${days.map((d) => DAY_NAMES[d]).join(', ')}`;
}

function whenWords(
  w: RuleWhen,
  pages: Pages,
  people: PersonNames,
  steps: readonly RuleDo[],
  places: PlaceNames,
): string {
  switch (w.on) {
    case 'button':
      return `when ${places.button(w.button) ?? 'a button'} is ${pressWords(w.press)}`;
    case 'value': {
      const minutes = w.for ? Math.round(w.for / 60) : 0;
      return `when ${valueName(pages, w.value)} ${testWords(w.test, true)}${minutes ? ` for ${minutes} minutes` : ''}`;
    }
    case 'time':
      return `at ${w.at}${daysWords(w.days)}`;
    case 'sun': {
      const at =
        w.offset === 0
          ? `at ${w.event}`
          : `${Math.abs(w.offset)} minutes ${w.offset > 0 ? 'after' : 'before'} ${w.event}`;
      return `${at}${daysWords(w.days)}`;
    }
    case 'every':
      return `every ${w.minutes} minutes`;
    case 'alert_answer': {
      for (const d of steps)
        if (d.do === 'notify' && d.incident?.key === w.incident) {
          if (w.action === 'acknowledge') return `when someone acknowledges ‘${d.title}’`;
          const action = d.incident.actions.find((a) => a.id === w.action);
          if (action) return `when someone chooses ‘${action.label}’ for ‘${d.title}’`;
        }
      return 'when someone answers the alert';
    }
    case 'start':
      return 'when the Home box starts';
    case 'alarm':
      return `when the alarm of ${w.partition} becomes ${w.to}`;
    case 'mode':
      return `when the home switches to ${MODE_WORDS[w.to]}`;
    case 'presence':
      return w.who === 'everyone'
        ? w.change === 'leaves'
          ? 'when everyone has left'
          : 'when everyone is home'
        : `when ${whoWords(w.who, people)} ${w.change === 'arrives' ? 'arrives' : 'leaves'}`;
  }
}

function ifWords(i: RuleIf, pages: Pages, people: PersonNames): string {
  switch (i.if) {
    case 'value':
      return `${valueName(pages, i.value)} ${testWords(i.test, false)}`;
    case 'time':
      return `it’s between ${i.from} and ${i.to}${daysWords(i.days)}`;
    case 'sun':
      return `the sun is ${i.is}`;
    case 'mode': {
      const guests = i.guests === undefined ? '' : i.guests ? ' with guests' : ' with no guests';
      return `the home is in ${i.is.map((m) => MODE_WORDS[m]).join(' or ')} mode${guests}`;
    }
    case 'presence':
      return `${whoWords(i.who, people)} is ${i.is}`;
    case 'alarm':
      return `the alarm of ${i.partition} is ${i.is.join(' or ')}`;
    case 'any':
      return i.of.map((x) => ifWords(x, pages, people)).join(' or ');
  }
}

function setWords(s: { device: string; control: string; value: unknown }, pages: Pages): string {
  const name = valueName(pages, `${s.device}.${s.control}`);
  const page = pages.get(s.device);
  const range = page?.values.find((v) => v.id === `${s.device}.${s.control}`)?.range;
  if (typeof s.value === 'boolean')
    return range?.kind === 'open'
      ? `${name} ${s.value ? 'opens' : 'closes'}`
      : `${name} goes ${s.value ? 'on' : 'off'}`;
  if (typeof s.value === 'number') {
    const unit = range?.kind === 'number' && range.unit ? ` ${range.unit}` : '';
    return `${name} goes to ${s.value}${unit}`;
  }
  return `${name} goes to ${String(s.value)}`;
}

function stepsWords(
  steps: readonly RuleDo[],
  pages: Pages,
  scenes: Map<string, SceneRow>,
  people: PersonNames,
  places: PlaceNames,
): string {
  const parts = steps.map((d): string => {
    if (d.do === 'room_off')
      return `the lights${d.what === 'lights' ? '' : ' and chosen devices'} in ${places.room(d.room) ?? 'a room'} go off`;
    if (d.do === 'alarm') return `the alarm of ${d.partition} turns on (${d.arm})`;
    if (d.do === 'access') return `${pages.get(d.device)?.device.name ?? d.device} is asked to ${d.action}`;
    if (d.do === 'media') return `ask ${d.player} to ${d.act.kind.replaceAll('_', ' ')}`;
    if (d.do === 'set') return setWords(d, pages);
    if (d.do === 'scene') return `${scenes.get(d.scene)?.name ?? 'a scene'} is set`;
    if (d.do === 'mode') return `the home switches to ${MODE_WORDS[d.to]}`;
    if (d.do === 'notify') {
      if (d.incident) {
        const audience =
          'everyone' in d.to
            ? (d.incident.roles ?? (['owner', 'admin', 'member'] as const))
                .filter((role) => roleMay(role, d.incident?.minRole ?? 'member'))
                .join(', ')
            : d.to.people.map((p) => people(p) ?? 'someone').join(' and ');
        return `send ${d.urgent ? 'an urgent' : 'an'} alert to ${audience || 'no eligible recipients'} (‘${d.title}’)`;
      }
      const to =
        'everyone' in d.to ? 'everyone' : d.to.people.map((p) => people(p) ?? 'someone').join(' and ');
      return `${to} ${'everyone' in d.to || d.to.people.length > 1 ? 'get' : 'gets'} ${d.urgent ? 'an urgent' : 'a'} message: ‘${d.says.replace(/[.!?]+$/, '')}’`;
    }
    return d.seconds % 60 === 0 ? `it waits ${d.seconds / 60} minutes` : `it waits ${d.seconds} seconds`;
  });
  if (parts.length < 2) return parts[0] ?? '';
  return `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}

export const sentence = (text: string) => `${text.charAt(0).toUpperCase()}${text.slice(1)}.`;

/** A draft rule in one sentence, as the Home box writes it (in English here). */
export function ruleSays(
  body: Extract<RuleBody, { kind: 'steps' }>,
  pages: Pages,
  scenes: Map<string, SceneRow>,
  people: PersonNames,
  places: PlaceNames = NO_PLACES,
): string {
  const steps = [...body.do, ...(body.until?.do ?? [])];
  const when = body.when.map((w) => whenWords(w, pages, people, steps, places)).join(' or ');
  const onlyIf = body.onlyIf.length
    ? `, if ${body.onlyIf.map((i) => ifWords(i, pages, people)).join(' and ')}`
    : '';
  const until = body.until
    ? `; ${whenWords(body.until.when, pages, people, steps, places)}, ${stepsWords(body.until.do, pages, scenes, people, places)}`
    : '';
  return sentence(`${when}${onlyIf}, ${stepsWords(body.do, pages, scenes, people, places)}${until}`).slice(
    0,
    600,
  );
}

/** A scene in one sentence: what it sets. */
export function sceneSays(sets: SceneDraftInput['sets'], pages: Pages): string {
  const parts = sets.map((s) => setWords(s, pages));
  const said =
    parts.length < 2 ? (parts[0] ?? '') : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
  return sentence(said).slice(0, 600);
}

/** A scene's sentence with its player steps (2.40) after its values. */
export function sceneMediaSays(said: string, steps: number): string {
  if (!steps) return said;
  const tail = steps === 1 ? 'one player step' : `${steps} player steps`;
  return (said ? `${said.replace(/\.$/, '')}, then ${tail}.` : sentence(tail)).slice(0, 600);
}
