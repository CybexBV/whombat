/**
 * The made-up Home box's automations and scenes (Home API 2.1), for fixture mode, the phone's demo, the managed fake
 * world and tests: the design's automations (`docs/design-handoff/home-automations/`) on the made-up home's own
 * devices, Home Assistant's counterparts beside them, and a few scenes per room. Switching one on switches Home
 * Assistant's version off (unless a test made Home Assistant stop answering), switching it off hands it back, deleting
 * hands it back too, and pressing a scene sends each of its values as `control` does, so the pause holds and the rows
 * follow. Everything is relative to the fake's clock, so “Ran at 13:05” reads the same in every run of a test.
 *
 * From 2.40 a scene may also hold player steps: the scenes keep them here, and the made-up players (`sceneMedia`)
 * check, show and run them, so a press runs its values and then its steps, each within the scene's grant.
 * From 2.54 a rule may start on a push (`./fakeButtons` pushes it and `pressed` runs it) and switch a room off.
 */

import {
  type ControlInput,
  type ControlOutput,
  controlValueFits,
  type DevicePage,
  type HomeError as HomeError1,
  type Reading,
} from '@whombat/home-api';
import {
  answerForMinor,
  type ButtonPress,
  type ButtonRef,
  deviceOfValue,
  errorForMinor,
  flowRuleEditError,
  flowRulesCallError,
  type HaCounterpart,
  HOME_API,
  HOME_OPERATION_REVIEWS_MINOR,
  type HomeCallInput,
  type HomeCallName,
  type HomeCallOutput,
  type HomeError,
  type HomeLiveMessage,
  type ImportOperationCounts,
  type ReviewedHold,
  type RuleBody,
  type RuleDetail,
  type RuleDo,
  RuleDraft,
  type RuleIf,
  type RuleRow,
  type RuleRun,
  type RuleSwitchReviewedInput,
  RulesFlowsInput,
  RulesFlowsOutput,
  RulesLightingInput,
  RulesLightingOutput,
  type RulesOperationsInput,
  RulesOperationsOutput,
  type RuleWhen,
  RunSummary,
  readCall,
  roleMay,
  ruleEditableForMinor,
  ruleEditRefusal,
  type SceneMediaStep,
  type SceneRow,
  sceneApplyOutcome,
  sceneApplyRefusal,
  sceneEditRefusal,
  sceneMediaDraftRefusal,
  sceneMediaRunsFor,
  type ValueTest,
} from '@whombat/home-api/v2';
import { ringRule } from '../homeBoxApp/fakeCameraEvents';
import { WINDOW_ALERT, windowRule } from '../homeBoxApp/fakeIncidents';
import type { FakeSceneMedia } from '../homeBoxApp/fakeMedia';
import { homeRuleOpens } from './accessRules';
import { type FakeButtons, fakeStartsOn } from './fakeButtons';
import { createDemoFlows } from './fakeFlows';
import type { FakeHomeState } from './fakeHome';
import { createDemoLighting, exampleDevices, exampleLight, exampleSource, landingRule } from './fakeLighting';
import { automationGroup, createDemoOperations } from './fakeOperations';
import { fakeRoomCopy } from './fakeRoomCopy';
import { fakeRoomReuse } from './fakeRoomReuse';
import { id16, sceneSeeds, seeds } from './fakeRuleSeeds';
import { HOME_PRICE_DEVICE, homePriceWay } from './rulePrice';

type RuleDraftInput = HomeCallInput<'rules.draft'>;
type SceneDraftInput = HomeCallInput<'scenes.draft'>;

export type FakeRulesAnswer = { ok: true; output: unknown } | { ok: false; error: HomeError };

/** Why Home Assistant didn't confirm it stopped a rule's counterpart (Home API 2.46). */
export type CounterpartWhy = Extract<NonNullable<RuleRow['problem']>, { problem: 'counterpart' }>['why'];

type DemoCaller = {
  role: 'owner' | 'admin' | 'member';
  name: string;
  person?: string;
  screen?: boolean;
  minor?: number;
};
export interface FakeHomeRules {
  hasScene(id: string): boolean;
  /** Answers a rules or scenes call (Home API 2.1); undefined for any other call. */
  answer(call: string, input: Record<string, unknown>, who: DemoCaller): Promise<FakeRulesAnswer> | undefined;
  windowRun(run: string): RuleRun | undefined;
  windowActive(): boolean;
  windowAnswered(run: RuleRun): void;
  importOperations(action: 'preview' | 'commit' | 'clear'): { operations?: ImportOperationCounts };
  /** A room's scene buttons, in the Home box's order. */
  roomScenes(room: string): { scene: string; name: string }[];
  /** Someone pushed a button (2.54): each automation it starts runs its steps, whatever its conditions say. */
  pressed(button: ButtonRef, press: ButtonPress): Promise<void>;
  /** Whether Home Assistant answers when an automation switches its version (tests and the demo turn it off). */
  setHaAnswers(on: boolean): void;
  /** The rules as they are now, for tests. */
  rows(): RuleRow[];
  /**
   * Gives a rule what a Home box at 2.14 says of it (tests): whether the apps may change it, its check before it takes
   * over, and the Home Assistant automation it takes over with others.
   */
  setCheck(rule: string, fields: Pick<RuleRow, 'editable' | 'check' | 'group'>): void;
  /**
   * Leaves a rule's Take over as a Home box at 2.46 leaves one Home Assistant didn't confirm (tests and fixture mode):
   * off, with its first counterpart as its problem for the owner to decide. Nothing for a rule without one.
   */
  pauseTakeOver(rule: string, why: CounterpartWhy): void;
  /** The rules as the routine workshop (Home API 2.21) reads and makes them: a made rule is switched off. */
  workshop: {
    get(rule: string): { name: string; on: boolean; body: RuleBody } | null;
    create(name: string, body: Extract<RuleBody, { kind: 'steps' }>, hold?: ReviewedHold | null): string;
    remove(rule: string): void;
  };
}

export interface FakeHomeRulesOptions {
  mediaRoom?(player: string): string | undefined;
  resetMaintenance?(): void;
  now: () => Date;
  home?: FakeHomeState;
  /** Sends one value as the made-up home's `control` does; throws its refusal (`{ code: 'paused' }` …). */
  control: (input: ControlInput) => Promise<ControlOutput>;
  /** The home's buttons and what goes off with a room (2.54), made after the rules. Without it a draft checks neither. */
  buttons?: () => FakeButtons;
  /** Whether the owner let this automation open this gate (2.55). */
  mayOpen?: (device: string, rule: string) => boolean;
  emit?: (message: HomeLiveMessage) => void;
  /** The owner's name, who made the automations. */
  owner?: string;
  /**
   * Reads a device's page as the made-up home answers it, so a draft is checked as the Home box checks it (each device,
   * value and range) and its sentence names them. Without it a draft names ids and checks nothing of the devices.
   */
  device?: (device: string) => Promise<DevicePage | null>;
  /** A person on the made-up home by id, so a draft names them and refuses one who isn't there. */
  person?: (person: string) => string | null;
  /** The Home API minor of major 2 it answers as (`answerForMinor`); the newest by default. */
  minor?: number;
  /**
   * Whether the home starts with the design's automations and scenes (the default). Without them it starts with none,
   * as a home its person sets up themselves, and copies any routine of one room's devices to another room.
   */
  seeded?: boolean;
  /**
   * The made-up players' side of scenes' player steps (2.40): it checks, shows and runs them. Read when first needed,
   * since the players are made after the scenes. Without it a scene keeps no player steps and a draft with some is
   * refused.
   */
  sceneMedia?: () => FakeSceneMedia | undefined;
  /** Whether the seeded home also has two scenes with player steps, “Film night” and “Morning radio” (off by default). */
  seedMediaScenes?: boolean;
}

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
interface PlaceNames {
  button(ref: ButtonRef): string | null;
  room(room: string): string | null;
}
const NO_PLACES: PlaceNames = { button: () => null, room: () => null };

function pressWords(press: ButtonPress): string {
  if (press.is === 'scene') return `used for scene ${press.number}`;
  return press.is === 'other' ? `used (${press.word})` : PRESS_WORDS[press.is];
}

/** People's names, as a draft's sentence says them. */
type PersonNames = (person: string) => string | null;

const MODE_WORDS: Record<string, string> = { home: 'Home', away: 'Away', night: 'Night', holiday: 'Holiday' };

function whoWords(who: string, people: PersonNames): string {
  if (who === 'anyone') return 'someone';
  if (who === 'everyone') return 'everyone';
  return people(who) ?? 'someone';
}

const MIN = 60_000;
const DAY = 86_400_000;
const HOUR = 3_600_000;

/** The calls the made-up Home box answers for automations and scenes. */
const RULE_CALLS = [
  'rules',
  'rule',
  'rules.runs',
  'rules.operations',
  'rules.flows',
  'rules.lighting',
  'rules.draft',
  'rules.save',
  'rules.switch',
  'rules.check',
  'rules.reuse',
  'rules.delete',
  'scenes',
  'scenes.draft',
  'scenes.save',
  'scenes.delete',
  'scenes.apply',
];

/** What a set step wants, as a reading. */
function wantedOf(control: string, value: boolean | number | string): Reading {
  if (typeof value === 'boolean')
    return control === 'open' ? { kind: 'open', open: value } : { kind: 'on', on: value };
  if (typeof value === 'number')
    return {
      kind: 'number',
      value,
      unit: control === 'current' ? 'A' : control === 'charge-from' ? 'W' : '%',
    };
  return { kind: 'state', state: value };
}

/* Drafts: checked as the Home box checks them, and said in one English sentence ----------------------------------- */

type Pages = Map<string, DevicePage | null>;

/** Ids of 16 letters a–z and 2–7 from a counter, as the Home box makes its own. */
function countedId(prefix: string, word: string, n: number): string {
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

const sentence = (text: string) => `${text.charAt(0).toUpperCase()}${text.slice(1)}.`;

/** A draft rule in one sentence, as the Home box writes it (in English here). */
function ruleSays(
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
function sceneSays(sets: SceneDraftInput['sets'], pages: Pages): string {
  const parts = sets.map((s) => setWords(s, pages));
  const said =
    parts.length < 2 ? (parts[0] ?? '') : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
  return sentence(said).slice(0, 600);
}

/** A scene's sentence with its player steps (2.40) after its values. */
function sceneMediaSays(said: string, steps: number): string {
  if (!steps) return said;
  const tail = steps === 1 ? 'one player step' : `${steps} player steps`;
  return (said ? `${said.replace(/\.$/, '')}, then ${tail}.` : sentence(tail)).slice(0, 600);
}

/** The seeded scenes with player steps, when a test or the demo asks for them. */
function mediaSceneSeeds(): {
  key: string;
  name: string;
  says: string;
  room: string | null;
  sets: SceneRow['sets'];
  steps: SceneMediaStep[];
}[] {
  return [
    {
      key: 'filmnight',
      name: 'Film night',
      says: 'The reading lamp off, then the attic projector on, the screen down and the projector on HDMI 1.',
      room: null,
      sets: [{ device: 'living-reading-lamp', control: 'on', value: false }],
      steps: [
        { player: 'attic-projector', act: { kind: 'display_power', on: true }, room: 'study' },
        {
          player: 'attic-screen',
          act: { kind: 'screen_power', move: 'deploy', positionPct: 100 },
          room: 'study',
        },
        { player: 'attic-projector', act: { kind: 'select_source', source: 'hdmi-1' }, room: 'study' },
      ],
    },
    {
      key: 'morningradio',
      name: 'Morning radio',
      says: 'The study speaker on Jazz FM at 20 %.',
      room: 'study',
      sets: [],
      steps: [
        { player: 'study-speaker', act: { kind: 'tune_radio', preset: 'jazz-fm' }, room: 'study' },
        { player: 'study-speaker', act: { kind: 'set_volume', percent: 20 }, room: 'study' },
      ],
    },
  ];
}

/** Every device a rule's parts name. */
function devicesOfBody(body: Extract<RuleBody, { kind: 'steps' }>): string[] {
  const out = new Set<string>();
  const value = (id: string) => {
    if (!id.startsWith('sun.')) out.add(id.slice(0, id.lastIndexOf('.')));
  };
  const ifs = (i: RuleIf) => {
    if (i.if === 'value') value(i.value);
    else if (i.if === 'any') i.of.forEach(ifs);
  };
  for (const w of [...body.when, ...(body.until ? [body.until.when] : [])])
    if (w.on === 'value') value(w.value);
  body.onlyIf.forEach(ifs);
  for (const d of [...body.do, ...(body.until?.do ?? [])]) if (d.do === 'set') out.add(d.device);
  return [...out];
}

/** Every person a rule's presence parts and messages name. */
function peopleOfBody(body: Extract<RuleBody, { kind: 'steps' }>): string[] {
  const out = new Set<string>();
  const who = (w: string) => {
    if (w !== 'anyone' && w !== 'everyone') out.add(w);
  };
  const ifs = (i: RuleIf) => {
    if (i.if === 'presence') who(i.who);
    else if (i.if === 'any') i.of.forEach(ifs);
  };
  for (const w of [...body.when, ...(body.until ? [body.until.when] : [])])
    if (w.on === 'presence') who(w.who);
  body.onlyIf.forEach(ifs);
  for (const d of [...body.do, ...(body.until?.do ?? [])])
    if (d.do === 'notify' && 'people' in d.to) d.to.people.forEach(who);
  return [...out];
}

export function createFakeHomeRules(options: FakeHomeRulesOptions): FakeHomeRules {
  const now = options.now;
  const personName: PersonNames = options.person ?? (() => null);
  const places: PlaceNames = {
    button: (ref) => options.buttons?.().nameOf(ref) ?? null,
    room: (room) => options.home?.rooms.find((r) => r.id === room)?.name ?? null,
  };
  const owner = options.owner ?? 'Mara Okafor';
  const iso = (ms: number) => new Date(now().getTime() + ms).toISOString();
  const emit = options.emit ?? (() => {});
  let haAnswers = true;

  const rules = new Map<string, RuleDetail>();
  const runsOf = new Map<string, RuleRun[]>();
  let runCount = 0;
  const runId = () => {
    runCount += 1;
    const letters = String(runCount)
      .split('')
      .map((d) => 'abcdefghij'[Number(d)])
      .join('');
    return id16('hn', `run${letters}z`);
  };

  const seeded = options.seeded ?? true;
  const sceneSets = new Map(sceneSeeds().map((s) => [id16('hs', s.key), s.sets] as const));
  for (const seed of seeded ? seeds() : []) {
    const rule = id16('hr', seed.key);
    const made = { by: owner, at: iso(-12 * DAY) };
    const takesOver: HaCounterpart[] = seed.ha.map((c) => ({
      entity: c.entity,
      name: c.name,
      state: c.state,
      switched:
        c.daysAgo === null
          ? null
          : {
              to: c.to ?? (c.state === 'off' ? 'off' : 'on'),
              at: iso(-c.daysAgo * DAY - 2 * 60 * MIN),
              by: { who: 'person', name: owner },
            },
    }));
    const steps = seed.body.kind === 'steps' ? [...seed.body.do, ...(seed.body.until?.do ?? [])] : [];
    const sets =
      seed.body.kind === 'program'
        ? seed.body.program === 'energy_manager'
          ? ['car-charger.charging', 'car-charger.current']
          : ['kitchen-floor-valve.position']
        : [...new Set(steps.flatMap((s) => (s.do === 'set' ? [`${s.device}.${s.control}`] : [])))];
    const history: RuleRun[] = [];
    if (seed.run) {
      const leftOut = new Set(seed.run.leftOut ?? []);
      for (let i = 0; i < 3; i++) {
        const at = iso(-seed.run.minutesAgo * MIN - i * DAY);
        const first = seed.run.previousSteps ?? (seed.body.kind === 'steps' ? seed.body.do : []);
        // A scene's step sends each value of the scene, as the Home box does.
        const steps =
          seed.body.kind === 'program'
            ? [{ device: 'car-charger', control: 'current', value: 10 }]
            : first.flatMap((s) =>
                s.do === 'set' ? [s] : s.do === 'scene' ? (sceneSets.get(s.scene) ?? []) : [],
              );
        const sent = steps.map((s, n) => {
          const value = `${s.device}.${s.control}`;
          const missed = i === 0 && seed.run?.missed === value;
          const left = leftOut.has(value);
          return {
            device: s.device,
            value,
            wanted: wantedOf(s.control, s.value as boolean | number | string),
            request: `rule-${seed.key.slice(0, 12)}-${i}${n}`,
            state: left ? ('refused' as const) : missed ? ('not_confirmed' as const) : ('confirmed' as const),
            refused: left ? ('not_for_scenes' as const) : null,
          };
        });
        const outcome = i === 0 || leftOut.size ? seed.run.outcome : 'done';
        history.push({
          run: runId(),
          at,
          because: seed.run.because,
          outcome,
          notMet: i === 0 ? (seed.run.notMet ?? null) : null,
          sent: outcome === 'not_met' || outcome === 'paused' ? [] : sent,
        } as RuleRun);
      }
    }
    runsOf.set(rule, history);
    const summary = (r: RuleRun): RunSummary => {
      const { sent: _sent, ...rest } = r;
      return rest;
    };
    rules.set(rule, {
      rule,
      name: seed.name,
      says: seed.says,
      on: seed.on,
      kind: seed.body.kind,
      rooms: seed.rooms,
      sets,
      takesOver,
      lastRun: history[0] ? summary(history[0]) : null,
      problem: seed.problem ?? null,
      made,
      changed: made,
      body: seed.body,
      settings: seed.settings ?? [],
      runs: history.slice(0, 5).map(summary),
    } as RuleDetail);
  }

  const windowCheck = windowRule(owner, now().getTime());
  if (seeded) {
    rules.set(WINDOW_ALERT.rule, windowCheck.detail);
    runsOf.set(WINDOW_ALERT.rule, windowCheck.runs);
    const ring = ringRule(owner, now().getTime());
    rules.set(ring.rule, ring);
    runsOf.set(ring.rule, []);
  }
  function seedLighting(imported: boolean) {
    const detail = landingRule(imported, { by: owner, at: iso(-DAY) });
    if (!rules.has(detail.rule)) rules.set(detail.rule, detail);
  }
  if (seeded) seedLighting(false);
  const scenes = new Map<string, SceneRow>();
  for (const s of seeded ? sceneSeeds() : []) {
    const scene = id16('hs', s.key);
    scenes.set(scene, {
      scene,
      name: s.name,
      says: s.says,
      room: s.room,
      sets: s.sets,
      from: `scene.${s.key}`,
      lastApplied: null,
      problem: null,
      usedBy: [...rules.values()]
        .filter(
          (r) => r.body.kind === 'steps' && r.body.do.some((d) => d.do === 'scene' && d.scene === scene),
        )
        .map((r) => r.rule),
    });
  }
  // Each scene's player steps (2.40), kept here and handed to the players' side once it is there.
  const sceneSteps = new Map<string, SceneMediaStep[]>();
  for (const s of seeded && options.seedMediaScenes ? mediaSceneSeeds() : []) {
    const scene = id16('hs', s.key);
    scenes.set(scene, {
      scene,
      name: s.name,
      says: s.says,
      room: s.room,
      sets: s.sets,
      from: null,
      lastApplied: null,
      problem: null,
      usedBy: [],
    });
    sceneSteps.set(scene, s.steps);
  }
  let told: FakeSceneMedia | undefined;
  /** The players' side, told every scene's steps the first time it is read. */
  const host = (): FakeSceneMedia | undefined => {
    const h = options.sceneMedia?.();
    if (h && h !== told) {
      told = h;
      for (const [id, steps] of sceneSteps) {
        const sc = scenes.get(id);
        if (sc) h.keep(id, sc.room, sc.sets.length, steps);
      }
    }
    return h;
  };
  const keepSteps = (scene: SceneRow, steps: readonly SceneMediaStep[] | undefined) => {
    if (steps?.length) sceneSteps.set(scene.scene, [...steps]);
    else sceneSteps.delete(scene.scene);
    host()?.keep(scene.scene, scene.room, scene.sets.length, steps ?? null);
  };
  /** A scene's row with its player steps as the players' side shows them now. */
  const sceneRow = (sc: SceneRow): SceneRow => {
    if (!sceneSteps.has(sc.scene)) return sc;
    const media = host()?.view(sc.scene);
    return media ? { ...sc, media } : sc;
  };
  const withSteps = () => new Set(sceneSteps.keys());

  const row = (r: RuleDetail): RuleRow => {
    const { body: _b, settings: _s, runs: _r, ...rest } = r;
    return rest;
  };
  const listed = (room?: string) =>
    [...rules.values()].filter((r) => !room || r.rooms.includes(room)).map(row);

  const refuse = (error: HomeError): FakeRulesAnswer => ({ ok: false, error });
  const may = (who: { role: string }) => who.role === 'owner' || who.role === 'admin';
  const applying = new Map<string, Promise<FakeRulesAnswer>>();

  type Draft =
    | { kind: 'rule'; input: RuleDraftInput; out: Record<string, unknown> }
    | { kind: 'scene'; input: SceneDraftInput; out: Record<string, unknown> };
  const drafts = new Map<string, Draft & { until: number }>();
  const repairs = new WeakMap<Draft, { person: string; rule: string; seen: string }>();
  let counted = 0;
  const draftId = () => countedId('hd', 'draft', ++counted);

  const groupOf = (r: RuleDetail) => (r.group ? [...rules.values()].filter((x) => x.group === r.group) : [r]);
  const operations: ReturnType<typeof createDemoOperations> = createDemoOperations({
    seeded,
    now: () => iso(0),
    scene: (id) => scenes.get(id),
    roomOff: (room, what) => options.buttons?.().goesOff(room, what) ?? [],
    subject(of) {
      const flow = flows.subject(of);
      if (flow) return flow;
      if (of.of === 'rule') {
        const r = rules.get(of.rule);
        return (
          r && {
            body: r.body,
            together: groupOf(r)
              .filter((x) => x !== r)
              .map((x) => x.rule),
          }
        );
      }
      if (of.of === 'scene') {
        const sc = scenes.get(of.scene);
        return sc && { scene: sc.scene, sets: sc.sets };
      }
      const d = drafts.get(of.draft);
      if (!d || d.until <= now().getTime()) return undefined;
      return d.kind === 'rule'
        ? { body: d.input.body }
        : { scene: d.input.scene ?? of.draft.replace(/^hd_/, 'hs_'), sets: d.input.sets };
    },
    issue(step) {
      if (!options.home || (seeded && exampleLight(`${step.device}.${step.control}`))) return null;
      const dev = options.home.devices.find((x) => x.id === step.device);
      if (!dev) return 'unknown_device';
      const value = dev.values.find((x) => x.id === `${step.device}.${step.control}`);
      if (!value) return 'wrong_target';
      if (!value.writable || !value.range) return 'unapproved_destination';
      if (!controlValueFits(value.range, step.value)) return 'out_of_range';
      return null;
    },
  });

  const flows = createDemoFlows({
    seeded,
    operations,
    now: () => iso(0),
    count: () => rules.size,
    rule: (id) => rules.get(id),
    scene: (id) => scenes.get(id),
    reading: (id) =>
      options.home?.devices.find((d) => d.id === deviceOfValue(id))?.values.find((v) => v.id === id)?.reading,
    room: (id) => options.home?.devices.find((d) => d.id === id)?.room,
    put(r) {
      rules.set(r.rule, { ...r, made: rules.get(r.rule)?.made ?? r.made });
    },
    remove: (id) => rules.delete(id),
    changed: () => emit({ kind: 'changed', what: ['rules'] }),
  });
  const lighting = createDemoLighting(
    () => options.home?.devices ?? [],
    (id) => rules.get(id),
    (id) => scenes.get(id),
    operations.incomplete,
  );
  /** Reads the pages of the devices a draft names; a device the home doesn't have is refused as the Home box does. */
  const readPages = async (ids: readonly string[]): Promise<Pages | HomeError> => {
    const pages: Pages = new Map();
    for (const id of ids) {
      const page = options.device ? await options.device(id) : null;
      if (options.device && !page) return { code: 'not_found', what: 'device' } as HomeError;
      pages.set(id, page);
    }
    return pages;
  };
  const checkValue = (pages: Pages, id: string): HomeError | null => {
    if (id === 'sun.elevation' || id === 'sun.azimuth') return null;
    const page = pages.get(id.slice(0, id.lastIndexOf('.')));
    if (!page) return null;
    return page.values.some((v) => v.id === id) ? null : ({ code: 'not_found', what: 'value' } as HomeError);
  };
  const checkSet = (
    pages: Pages,
    s: { device: string; control: string; value: unknown },
  ): HomeError | null => {
    const page = pages.get(s.device);
    if (!page) return null;
    const id = `${s.device}.${s.control}`;
    const v = page.values.find((x) => x.id === id);
    if (!v) return { code: 'not_found', what: 'value' } as HomeError;
    if (!v.writable || !v.range) return { code: 'not_controllable', value: id, why: 'read_only' };
    if (!controlValueFits(v.range, s.value as boolean | number | string))
      return { code: 'out_of_range', value: id, range: v.range };
    return null;
  };
  const roomsOf = (pages: Pages, devices: readonly string[]) => [
    ...new Set(
      devices.flatMap((d) => (pages.get(d)?.device.room ? [pages.get(d)?.device.room as string] : [])),
    ),
  ];
  const findDraft = (id: string, kind: Draft['kind']) => {
    const d = drafts.get(id);
    if (!d || d.kind !== kind || d.until <= now().getTime()) return null;
    return d;
  };

  /** Checks a rule as the Home box would before it answers its sentence. */
  const draftRule = async (input: RuleDraftInput, by: string): Promise<FakeRulesAnswer> => {
    const before = input.rule ? rules.get(input.rule) : undefined;
    if (input.rule && !before) return refuse({ code: 'not_found', what: 'rule' } as HomeError);
    if (!before && rules.size >= 400) return refuse({ code: 'full', what: 'rules' } as HomeError);
    const body = input.body;
    // The made-up programs keep their settings; only the Home box's own words change them.
    if (body.kind !== 'steps') return refuse({ code: 'invalid_input', paths: ['body.kind'] });
    // The workshop examples have their own small equipment catalogue. All other
    // references must still pass the normal device-page checks, even on a mixed rule.
    const pages = await readPages(
      devicesOfBody(body).filter((id) => !exampleDevices.has(id) && id !== HOME_PRICE_DEVICE),
    );
    if (!(pages instanceof Map)) return refuse(pages);
    const values: string[] = [];
    const ifValues = (i: RuleIf): void => {
      if (i.if === 'value' && !homePriceWay(i.value)) values.push(i.value);
      else if (i.if === 'any') i.of.forEach(ifValues);
    };
    for (const w of [...body.when, ...(body.until ? [body.until.when] : [])])
      if (w.on === 'value') values.push(w.value);
    body.onlyIf.forEach(ifValues);
    for (const v of values) {
      if (exampleDevices.has(deviceOfValue(v)) && !exampleSource(v) && !exampleLight(v))
        return refuse({ code: 'not_found', what: 'value' });
      const problem = checkValue(pages, v);
      if (problem) return refuse(problem);
    }
    const buttons = options.buttons?.();
    if (buttons)
      for (const w of [...body.when, ...(body.until ? [body.until.when] : [])])
        if (w.on === 'button' && !buttons.nameOf(w.button))
          return refuse({ code: 'not_found', what: 'value' });
    if (options.person)
      for (const p of peopleOfBody(body))
        if (!options.person(p)) return refuse({ code: 'not_found', what: 'person' } as HomeError);
    const steps = [...body.do, ...(body.until?.do ?? [])];
    const sets = new Set<string>();
    const setDevices = new Set<string>();
    const sceneRooms = new Set<string>();
    for (const d of steps) {
      if (d.do === 'set') {
        const lamp = exampleLight(`${d.device}.${d.control}`);
        if (exampleDevices.has(d.device) && !lamp) return refuse({ code: 'not_found', what: 'value' });
        if (lamp?.room) sceneRooms.add(lamp.room);
        const problem = checkSet(pages, d);
        if (problem) return refuse(problem);
        sets.add(`${d.device}.${d.control}`);
        setDevices.add(d.device);
      } else if (d.do === 'room_off') {
        const off = buttons?.goesOff(d.room, d.what);
        if (off === null) return refuse({ code: 'not_found', what: 'room' });
        for (const x of off ?? []) sets.add(`${x.device}.${x.control}`);
        sceneRooms.add(d.room);
      } else if (d.do === 'media') {
        const room = options.mediaRoom?.(d.player);
        if (room) sceneRooms.add(room);
      } else if (d.do === 'scene') {
        const scene = scenes.get(d.scene);
        if (!scene) return refuse({ code: 'not_found', what: 'scene' } as HomeError);
        for (const x of scene.sets) sets.add(`${x.device}.${x.control}`);
        if (scene.room) sceneRooms.add(scene.room);
      }
    }
    const takesOver: HaCounterpart[] = input.takesOver.map(
      (entity) =>
        before?.takesOver.find((c) => c.entity === entity) ?? {
          entity,
          name: entity,
          state: 'unknown',
          switched: null,
        },
    );
    const draft = draftId();
    const out = {
      draft,
      rule: input.rule ?? null,
      name: input.name,
      says: ruleSays(body, pages, scenes, personName, places),
      body,
      rooms: [...new Set([...roomsOf(pages, [...setDevices]), ...sceneRooms])],
      sets: [...sets],
      takesOver,
      willBe: before?.on ? 'on' : 'off',
      by: { who: 'person', name: by },
      until: iso(24 * HOUR),
    };
    drafts.set(draft, { kind: 'rule', input, out, until: now().getTime() + 24 * HOUR });
    return { ok: true, output: out };
  };

  /** Checks a scene as the Home box would before it answers its sentence. */
  const draftScene = async (input: SceneDraftInput, by: string): Promise<FakeRulesAnswer> => {
    const before = input.scene ? scenes.get(input.scene) : undefined;
    if (input.scene && !before) return refuse({ code: 'not_found', what: 'scene' } as HomeError);
    if (!before && scenes.size >= 200) return refuse({ code: 'full', what: 'scenes' } as HomeError);
    const pages = await readPages([...new Set(input.sets.map((s) => s.device))]);
    if (!(pages instanceof Map)) return refuse(pages);
    for (const s of input.sets) {
      const problem = checkSet(pages, s);
      if (problem) return refuse(problem);
    }
    // Each player step is checked as the players are now: one that isn't there, has moved or lacks it is refused.
    if (input.media?.length) {
      const players = host();
      const paths = players ? players.check(input.media) : ['media'];
      if (paths.length) return refuse({ code: 'invalid_input', paths } as HomeError);
    }
    const draft = draftId();
    const out = {
      draft,
      scene: input.scene ?? null,
      name: input.name,
      says: sceneMediaSays(input.sets.length ? sceneSays(input.sets, pages) : '', input.media?.length ?? 0),
      room: input.room,
      sets: input.sets,
      ...(input.media?.length && { media: input.media }),
      by: { who: 'person', name: by },
      until: iso(24 * HOUR),
    };
    drafts.set(draft, { kind: 'scene', input, out, until: now().getTime() + 24 * HOUR });
    return { ok: true, output: out };
  };

  /** Sends every value of a scene at once, as the Home box does, and says how each went. */
  const applyScene = async (
    scene: SceneRow,
    request: string,
    who: DemoCaller,
    confirm: string | undefined,
    agreed: number,
  ): Promise<FakeRulesAnswer> => {
    type Sent = {
      value: string;
      outcome: 'confirmed' | 'on_its_way' | 'not_confirmed' | 'refused';
      reading: Reading | null;
    };
    let paused: HomeError | null = null;
    const values: Sent[] = await Promise.all(
      scene.sets.map(async (s, n): Promise<Sent> => {
        const value = `${s.device}.${s.control}`;
        try {
          const out = await options.control({
            device: s.device,
            control: s.control,
            value: s.value,
            request: `${request.slice(0, 56)}-s${n}`,
          });
          return { value, outcome: out.outcome, reading: out.reading };
        } catch (e) {
          const error = (e as { error?: HomeError1 }).error ?? (e as HomeError1);
          if (error?.code === 'paused') paused = error as unknown as HomeError;
          return { value, outcome: 'refused', reading: null };
        }
      }),
    );
    if (paused) return refuse(paused);
    // Then its player steps, in order, once: for a person whose app shows them, never from a screen.
    const players = sceneSteps.has(scene.scene) ? host() : undefined;
    const runs =
      players &&
      sceneMediaRunsFor(who.screen ? { by: 'screen', minor: agreed } : { by: 'person', minor: agreed });
    if (runs && !scene.sets.length && players.paused())
      return refuse({ code: 'paused', since: iso(0), by: null } as HomeError);
    const media = runs
      ? players.run(
          scene.scene,
          { request, confirm },
          { by: 'person', person: who.person ?? '', role: who.role },
        )
      : undefined;
    const outcome = sceneApplyOutcome(values, media);
    const at = iso(0);
    scenes.set(scene.scene, {
      ...scene,
      lastApplied: {
        at,
        by: who.screen ? { who: 'screen', name: who.name } : { who: 'person', name: who.name },
      },
    });
    return {
      ok: true,
      output: { scene: scene.scene, request, outcome, values, ...(media && { media }), at, again: false },
    };
  };

  const copied = (rule: string, removed: boolean) => {
    if (removed) runsOf.delete(rule);
    else runsOf.set(rule, []);
    emit({ kind: 'changed', what: ['rules'] });
  };
  const roomCopy =
    seeded || !options.home
      ? fakeRoomCopy(
          rules.get(id16('hr', 'wakeuplight')),
          rules,
          now,
          (prefix) => countedId(prefix, 'wake', ++counted),
          copied,
        )
      : fakeRoomReuse({
          home: options.home,
          rules,
          now,
          id: (prefix) => countedId(prefix, 'copy', ++counted),
          describe: async (body) => {
            const pages = await readPages(devicesOfBody(body));
            return pages instanceof Map ? ruleSays(body, pages, scenes, personName, places) : null;
          },
          changed: copied,
        });

  const answer = async (
    call: string,
    input: Record<string, unknown>,
    who: DemoCaller,
  ): Promise<FakeRulesAnswer> => {
    switch (call) {
      case 'rules': {
        const all = listed(input.room as string | undefined);
        const limit = (input.limit as number | undefined) ?? 50;
        const start = input.after ? Number(String(input.after).replace('p', '')) : 0;
        const page = all.slice(start, start + limit).map((row) => {
          const stored = rules.get(row.rule);
          return stored && !ruleEditableForMinor(stored.body, who.minor ?? minor)
            ? { ...row, editable: false }
            : row;
        });
        const next = start + limit < all.length ? `p${start + limit}` : null;
        return { ok: true, output: { rules: page, total: all.length, next } };
      }
      case 'rule': {
        const r = rules.get(input.rule as string);
        if (!r) return refuse({ code: 'not_found', what: 'rule' } as HomeError);
        return {
          ok: true,
          output: ruleEditableForMinor(r.body, who.minor ?? minor) ? r : { ...r, editable: false },
        };
      }
      case 'rules.reuse': {
        if (!may(who) || who.screen) return refuse({ code: 'not_allowed', need: 'admin' });
        return roomCopy(input as HomeCallInput<'rules.reuse'>, who.name);
      }
      case 'rules.runs': {
        const r = rules.get(input.rule as string);
        if (!r) return refuse({ code: 'not_found', what: 'rule' } as HomeError);
        const limit = (input.limit as number | undefined) ?? 50;
        const start = input.after ? Number(String(input.after).replace('p', '')) : 0;
        const runs = runsOf.get(r.rule) ?? [];
        return {
          ok: true,
          output: {
            runs: runs.slice(start, start + limit),
            next: start + limit < runs.length ? `p${start + limit}` : null,
          },
        };
      }
      case 'rules.flows': {
        if (!may(who) || who.screen || !who.person) return refuse({ code: 'not_allowed', need: 'admin' });
        return {
          ok: true,
          output: RulesFlowsOutput.parse(
            flows.answer(RulesFlowsInput.parse(input), { person: who.person, name: who.name }),
          ),
        };
      }
      case 'rules.lighting': {
        if (!may(who) || who.screen || !who.person) return refuse({ code: 'not_allowed', need: 'admin' });
        const request = RulesLightingInput.parse(input);
        const result = lighting.answer(request);
        if (!('finish' in result) || request.action !== 'repair')
          return { ok: true, output: RulesLightingOutput.parse(result) };
        const made = await draftRule(result.input, who.name);
        if (!made.ok) return made;
        const draft = RuleDraft.parse(made.output);
        const stored = drafts.get(draft.draft);
        if (!stored || !lighting.current(request.rule, request.seen)) {
          drafts.delete(draft.draft);
          return { ok: false, error: { code: 'expired' } };
        }
        repairs.set(stored, { person: who.person, rule: request.rule, seen: request.seen });
        return { ok: true, output: RulesLightingOutput.parse(result.finish(draft)) };
      }
      case 'rules.operations': {
        if (!may(who) || who.screen) return refuse({ code: 'not_allowed', need: 'admin' });
        const request = input as RulesOperationsInput;
        if (request.view === 'review' && request.of.of === 'draft') {
          if (flows.privateDraft(request.of.draft, who.person))
            return { ok: true, output: { status: 'refused', why: 'not_found', digest: null } };
          const d = drafts.get(request.of.draft);
          const repair = d && repairs.get(d);
          if (repair && repair.person !== who.person)
            return { ok: true, output: { status: 'refused', why: 'not_found', digest: null } };
        }
        return {
          ok: true,
          output: RulesOperationsOutput.parse(operations.read(input as RulesOperationsInput)),
        };
      }
      case 'rules.draft':
        if (!may(who)) return refuse({ code: 'not_allowed', need: 'admin' });
        if (typeof input.rule === 'string' && flows.has(input.rule))
          return refuse(flowRuleEditError(input.rule));
        return draftRule(input as unknown as RuleDraftInput, who.name);
      case 'rules.save': {
        if (!may(who)) return refuse({ code: 'not_allowed', need: 'admin' });
        const error =
          flows.subject({ of: 'draft', draft: String(input.draft) }) && flowRulesCallError('rules.save', {});
        if (error) return refuse(error);
        const d = findDraft(String(input.draft), 'rule');
        if (d?.kind !== 'rule') return refuse({ code: 'not_found', what: 'draft' } as HomeError);
        const repair = repairs.get(d);
        if (repair) {
          if (who.screen || repair.person !== who.person) return refuse({ code: 'not_found', what: 'draft' });
          if (!input.reviewed) return refuse({ code: 'invalid_input', paths: ['reviewed'] });
          if (!lighting.current(repair.rule, repair.seen)) return refuse({ code: 'expired' });
        }
        const o = d.out as Pick<RuleDetail, 'name' | 'says' | 'body' | 'rooms' | 'sets' | 'takesOver'> & {
          rule: string | null;
        };
        const stamp = { by: who.name, at: iso(0) };
        const before = o.rule ? rules.get(o.rule) : undefined;
        if (o.rule && !before) return refuse({ code: 'not_found', what: 'rule' } as HomeError);
        const parts = {
          name: o.name,
          says: o.says,
          body: o.body,
          rooms: o.rooms,
          sets: o.sets,
          takesOver: o.takesOver,
          // A single automation split into several rules has one switch.
          group:
            before?.group && before.group !== automationGroup(before.takesOver)
              ? before.group
              : automationGroup(o.takesOver),
          changed: stamp,
        };
        const next: RuleDetail = before
          ? {
              ...before,
              ...parts,
              problem: before.problem?.problem === 'counterpart' ? before.problem : null,
            }
          : {
              rule: countedId('hr', o.name || 'rule', ++counted),
              on: false,
              kind: 'steps',
              lastRun: null,
              problem: null,
              made: stamp,
              settings: [],
              runs: [],
              ...parts,
            };
        const check = operations.check(
          { of: 'draft', draft: String(input.draft) },
          input.reviewed as string | undefined,
          [],
          next.on,
        );
        if ('error' in check) return refuse(check.error);
        drafts.delete(String(input.draft));
        if (!before) runsOf.set(next.rule, []);
        rules.set(next.rule, next);
        const accepted = check.commit(next.rule);
        emit({ kind: 'changed', what: ['rules'] } as HomeLiveMessage);
        return { ok: true, output: { ...next, ...accepted } };
      }
      case 'rules.check': {
        if (!may(who)) return refuse({ code: 'not_allowed', need: 'admin' });
        const r = rules.get(input.rule as string);
        if (!r) return refuse({ code: 'not_found', what: 'rule' } as HomeError);
        // A rule without a check (one with nothing in Home Assistant, or any rule on a Home box that no longer reads
        // Home Assistant) has nothing to compare.
        const check = r.check ?? null;
        return { ok: true, output: { rule: r.rule, check, comparisons: check?.last ? [check.last] : [] } };
      }
      case 'rules.switch': {
        if (!may(who)) return refuse({ code: 'not_allowed', need: 'admin' });
        const r = rules.get(input.rule as string);
        if (!r) return refuse({ code: 'not_found', what: 'rule' } as HomeError);
        const on = input.on === true;
        if (input.anyway === true && who.role !== 'owner')
          return refuse({ code: 'not_allowed', need: 'owner' });
        // From 2.14 a rule takes over with its group, and only once every check matched or on the owner's word.
        const group = groupOf(r);
        const waiting = group.find((x) => x.check && x.check.state !== 'matched');
        if (on && waiting?.check && input.anyway !== true)
          return refuse({
            code: 'check_needed',
            rule: waiting.rule,
            state: waiting.check.state,
          } as HomeError);
        const request = input as RuleSwitchReviewedInput;
        const error = flows.has(r.rule) && flowRulesCallError('rules.switch', request);
        if (error) return refuse(error);
        const check = on
          ? operations.check({ of: 'rule', rule: r.rule }, request.reviewed, request.together)
          : null;
        if (check && 'error' in check) return refuse(check.error);
        // Opening a gate waits for its owner's own yes to this very automation (2.55).
        const shut = on ? homeRuleOpens(r.body).find((d) => !options.mayOpen?.(d, r.rule)) : undefined;
        if (shut)
          return refuse({ code: 'not_controllable', value: `${shut}.state`, why: 'read_only' } as HomeError);
        if (on && group.some((x) => x.takesOver.length) && !haAnswers)
          return refuse({ code: 'home_assistant', problem: 'unreachable' } as HomeError);
        for (const other of group)
          if (other.rule !== r.rule)
            rules.set(other.rule, {
              ...other,
              on,
              takesOver: other.takesOver.map((c) => ({
                ...c,
                state: on ? ('off' as const) : ('on' as const),
              })),
            });
        const by = { who: 'person' as const, name: who.name };
        const takesOver = r.takesOver.map((c) =>
          on || haAnswers
            ? {
                ...c,
                state: on ? ('off' as const) : ('on' as const),
                switched: { to: on ? ('off' as const) : ('on' as const), at: iso(0), by },
              }
            : c,
        );
        const next: RuleDetail = {
          ...r,
          on,
          takesOver,
          // Handed back while Home Assistant doesn't answer: it needs a look until it takes it.
          problem:
            !on && !haAnswers && r.takesOver[0]
              ? { problem: 'counterpart', entity: r.takesOver[0].entity, why: 'unreachable' }
              : r.problem?.problem === 'counterpart'
                ? null
                : r.problem,
        };
        rules.set(r.rule, next);
        const accepted = check?.commit(next.rule);
        emit({ kind: 'changed', what: ['rules'] } as HomeLiveMessage);
        return {
          ok: true,
          output: {
            ...row(next),
            ...(!ruleEditableForMinor(next.body, who.minor ?? minor) && { editable: false }),
            ...accepted,
          },
        };
      }
      case 'rules.delete': {
        if (!may(who)) return refuse({ code: 'not_allowed', need: 'admin' });
        const r = rules.get(input.rule as string);
        if (!r) return refuse({ code: 'not_found', what: 'rule' } as HomeError);
        rules.delete(r.rule);
        flows.remove(r.rule);
        operations.remove(r.rule);
        lighting.holds.delete(r.rule);
        emit({ kind: 'changed', what: ['rules'] } as HomeLiveMessage);
        return { ok: true, output: { deleted: true, handedBack: r.takesOver.map((c) => c.entity) } };
      }
      case 'scenes': {
        const room = input.room as string | undefined;
        const all = [...scenes.values()].filter((s) => !room || s.room === room).map(sceneRow);
        return { ok: true, output: { scenes: all, total: all.length, next: null } };
      }
      case 'scenes.draft':
        if (!may(who)) return refuse({ code: 'not_allowed', need: 'admin' });
        return draftScene(input as unknown as SceneDraftInput, who.name);
      case 'scenes.save': {
        if (!may(who)) return refuse({ code: 'not_allowed', need: 'admin' });
        const d = findDraft(String(input.draft), 'scene');
        if (d?.kind !== 'scene') return refuse({ code: 'not_found', what: 'draft' } as HomeError);
        const o = d.out as Pick<SceneRow, 'name' | 'says' | 'room' | 'sets'> & {
          scene: string | null;
          media?: SceneMediaStep[];
        };
        const before = o.scene ? scenes.get(o.scene) : undefined;
        if (o.scene && !before) return refuse({ code: 'not_found', what: 'scene' } as HomeError);
        const next: SceneRow = before
          ? { ...before, name: o.name, says: o.says, room: o.room, sets: o.sets, problem: null }
          : {
              scene: String(input.draft).replace(/^hd_/, 'hs_'),
              name: o.name,
              says: o.says,
              room: o.room,
              sets: o.sets,
              from: null,
              lastApplied: null,
              problem: null,
              usedBy: [],
            };
        const check = operations.check(
          { of: 'draft', draft: String(input.draft) },
          input.reviewed as string | undefined,
        );
        if ('error' in check) return refuse(check.error);
        drafts.delete(String(input.draft));
        if (before && JSON.stringify(before.sets) !== JSON.stringify(next.sets)) next.from = null;
        scenes.set(next.scene, next);
        keepSteps(next, o.media);
        const accepted = check.commit(next.scene);
        emit({ kind: 'changed', what: ['scenes'] } as HomeLiveMessage);
        return { ok: true, output: { ...sceneRow(next), ...accepted } };
      }
      case 'scenes.delete': {
        if (!may(who)) return refuse({ code: 'not_allowed', need: 'admin' });
        const scene = scenes.get(input.scene as string);
        if (!scene) return refuse({ code: 'not_found', what: 'scene' } as HomeError);
        scenes.delete(scene.scene);
        operations.remove(scene.scene);
        sceneSteps.delete(scene.scene);
        host()?.drop(scene.scene);
        const usedBy = [...rules.values()].filter(
          (r) =>
            r.body.kind === 'steps' &&
            [...r.body.do, ...(r.body.until?.do ?? [])].some(
              (d) => d.do === 'scene' && d.scene === scene.scene,
            ),
        );
        for (const r of usedBy)
          rules.set(r.rule, { ...r, problem: { problem: 'scene_gone', scene: scene.scene } });
        emit({ kind: 'changed', what: ['scenes', 'rules'] } as HomeLiveMessage);
        return { ok: true, output: { deleted: true, usedBy: usedBy.map((r) => r.rule) } };
      }
      case 'scenes.apply': {
        const scene = scenes.get(input.scene as string);
        if (!scene) return refuse({ code: 'not_found', what: 'scene' } as HomeError);
        const request = String(input.request);
        // The same press again (after a lost answer) sends nothing and answers as the first, even while it still runs.
        const before = applying.get(request);
        if (before) {
          const first = await before;
          return first.ok ? { ok: true, output: { ...(first.output as object), again: true } } : first;
        }
        const agreed = Math.min(who.minor ?? minor, minor);
        const refusal = sceneApplyRefusal(
          { sets: scene.sets, media: sceneSteps.get(scene.scene) },
          who.screen ? { by: 'screen', minor: agreed } : { by: 'person', minor: agreed },
          { major: 2, minor },
        );
        if (refusal) return refuse(refusal as HomeError);
        const press = applyScene(scene, request, who, input.confirm as string | undefined, agreed);
        applying.set(request, press);
        return press;
      }
      default:
        return refuse({ code: 'unknown_call', call });
    }
  };

  /** One automation a push started: every value its steps set, a scene's and a room's too, and its run. */
  const runPressed = async (r: RuleDetail, when: RuleWhen) => {
    if (r.body.kind !== 'steps') return;
    const sets = r.body.do.flatMap(
      (d): { device: string; control: string; value: ControlInput['value'] }[] => {
        if (d.do === 'set') return [{ device: d.device, control: d.control, value: d.value }];
        if (d.do === 'scene') return scenes.get(d.scene)?.sets ?? [];
        if (d.do === 'room_off')
          return (options.buttons?.().goesOff(d.room, d.what) ?? []).map((x) => ({ ...x, value: false }));
        return [];
      },
    );
    const run = runId();
    const sent = await Promise.all(
      sets.map(async (s, n): Promise<RuleRun['sent'][number]> => {
        const request = `${run.replace('_', '-')}-${n}`;
        const base = {
          device: s.device,
          value: `${s.device}.${s.control}`,
          wanted: wantedOf(s.control, s.value as boolean | number | string),
          request,
        };
        try {
          await options.control({ device: s.device, control: s.control, value: s.value, request });
          return { ...base, state: 'confirmed', refused: null };
        } catch {
          return { ...base, state: 'refused', refused: 'unreachable' };
        }
      }),
    );
    const missed = sent.filter((s) => s.state === 'refused').length;
    const ran: RuleRun = {
      run,
      at: iso(0),
      because: { by: 'when', part: 'do', when, reading: null },
      outcome: missed === 0 ? 'done' : missed === sent.length ? 'failed' : 'partly',
      notMet: null,
      sent,
    };
    const runs = [ran, ...(runsOf.get(r.rule) ?? [])];
    runsOf.set(r.rule, runs);
    const { sent: _sent, ...summary } = ran;
    const current = rules.get(r.rule);
    if (current)
      rules.set(r.rule, {
        ...current,
        lastRun: summary,
        runs: runs.slice(0, 5).map(({ sent: _s, ...rest }) => rest),
      });
    emit({ kind: 'rule_ran', rule: r.rule, run: summary } as HomeLiveMessage);
  };

  const minor = options.minor ?? HOME_API.minor;
  return {
    async pressed(button, press) {
      for (const r of [...rules.values()]) {
        const when = r.on ? fakeStartsOn(r.body, button, press) : null;
        if (when) await runPressed(r, when);
      }
    },
    hasScene: (id) => {
      host();
      return scenes.has(id);
    },
    windowRun: (id) => windowCheck.runs.find((r) => r.run === id),
    windowActive: () =>
      rules.get(WINDOW_ALERT.rule)?.body === windowCheck.detail.body && !!rules.get(WINDOW_ALERT.rule)?.on,
    windowAnswered(run) {
      const current = rules.get(WINDOW_ALERT.rule);
      if (!current) return;
      windowCheck.runs.unshift(run);
      current.lastRun = RunSummary.parse(run);
      current.runs = windowCheck.runs.map((r) => RunSummary.parse(r));
      emit({ kind: 'changed', what: ['rules'] });
    },
    answer(call, input, who) {
      if (!RULE_CALLS.includes(call)) return undefined;
      const agreed = Math.min(who.minor ?? minor, minor);
      if (
        call === 'rules.draft' ||
        call === 'rules.operations' ||
        call === 'rules.flows' ||
        call === 'rules.lighting' ||
        call === 'rules.save' ||
        call === 'scenes.draft' ||
        call === 'scenes.save' ||
        call === 'scenes.apply' ||
        call === 'rules.switch'
      ) {
        const read = readCall('home_box', call, input, agreed, minor);
        if (!read.ok) return Promise.resolve(refuse(read.error));
      }
      if (call === 'rules.draft' || call === 'rules.save') {
        const draft = call === 'rules.save' ? drafts.get(String(input.draft)) : undefined;
        const proposed = draft?.kind === 'rule' ? draft.input : undefined;
        const stored = rules.get(String(proposed?.rule ?? input.rule));
        for (const body of [stored?.body, proposed?.body]) {
          if (!body) continue;
          const refusal = ruleEditRefusal(body, agreed, { major: 2, minor });
          if (refusal) return Promise.resolve(refuse(refusal));
        }
        // An app below 2.40 never saw a scene's player steps, so it can't newly add a scene that has them.
        const refusal = sceneMediaDraftRefusal(proposed ?? input, stored?.body, withSteps(), agreed, {
          major: 2,
          minor,
        });
        if (refusal) return Promise.resolve(refuse(refusal));
      }
      // Nor can it edit a scene with player steps, or save a draft that has them: it would lose them.
      if (call === 'scenes.draft' || call === 'scenes.save') {
        const draft = call === 'scenes.save' ? drafts.get(String(input.draft)) : undefined;
        const proposed = draft?.kind === 'scene' ? draft.input : undefined;
        const id = proposed?.scene ?? (input.scene as string | undefined);
        const stored = id ? scenes.get(id) : undefined;
        const refusal =
          (stored &&
            sceneEditRefusal(stored.sets, agreed, { major: 2, minor }, sceneSteps.get(stored.scene))) ||
          sceneEditRefusal([], agreed, { major: 2, minor }, proposed?.media ?? null);
        if (refusal) return Promise.resolve(refuse(refusal));
      }
      // As a Home box at its minor answers: below 2.17 a step left out of a scene is refused as read only.
      return answer(call, input, who).then((out) =>
        out.ok
          ? {
              ok: true,
              output: answerForMinor(
                call as HomeCallName,
                out.output as HomeCallOutput<HomeCallName>,
                agreed,
              ),
            }
          : refuse(errorForMinor(out.error, agreed, { major: 2, minor })),
      );
    },
    importOperations(action) {
      if (action !== 'preview') options.resetMaintenance?.();
      if (action === 'clear') {
        operations.clear();
        lighting.bringIn(null);
      }
      if (action === 'commit') {
        lighting.bringIn(iso(0));
        seedLighting(true);
        const away = scenes.get(id16('hs', 'homeaway'));
        operations.bringIn(away?.from ? away : undefined);
      }
      return minor >= HOME_OPERATION_REVIEWS_MINOR ? { operations: operations.counts } : {};
    },
    // A screen's room buttons press values only, so a scene of player steps alone isn't one of them.
    roomScenes: (room) =>
      [...scenes.values()]
        .filter((s) => s.room === room && s.sets.length > 0)
        .map((s) => ({ scene: s.scene, name: s.name })),
    setHaAnswers(on) {
      haAnswers = on;
    },
    rows: () => listed(),
    setCheck(rule, fields) {
      const r = rules.get(rule);
      if (r) rules.set(rule, { ...r, ...fields });
    },
    pauseTakeOver(rule, why) {
      const r = rules.get(rule);
      const entity = r?.takesOver[0]?.entity;
      if (!r || !entity) return;
      rules.set(rule, {
        ...r,
        on: false,
        problem: { problem: 'counterpart', ownerDecides: true, entity, why },
      });
    },
    workshop: {
      get(rule) {
        const r = rules.get(rule);
        return r ? { name: r.name, on: r.on, body: r.body } : null;
      },
      create(name, body, hold) {
        const stamp = { by: owner, at: iso(0) };
        const rule = countedId('hr', name || 'rule', ++counted);
        lighting.holds.set(rule, hold ?? null);
        const sets = [
          ...new Set(
            [...body.do, ...(body.until?.do ?? [])].flatMap((s) =>
              s.do === 'set' ? [`${s.device}.${s.control}`] : [],
            ),
          ),
        ];
        const rooms = [
          ...new Set(
            sets.flatMap((value) => {
              const room =
                exampleLight(value)?.room ??
                options.home?.devices.find((d) => d.values.some((v) => v.id === value))?.room;
              return room ? [room] : [];
            }),
          ),
        ];
        for (const step of [...body.do, ...(body.until?.do ?? [])]) {
          if (step.do !== 'media') continue;
          const room = options.mediaRoom?.(step.player);
          if (room && !rooms.includes(room)) rooms.push(room);
        }
        rules.set(rule, {
          rule,
          name,
          says: ruleSays(body, new Map(), scenes, personName, places),
          body,
          rooms,
          sets,
          takesOver: [],
          on: false,
          kind: 'steps',
          lastRun: null,
          problem: null,
          made: stamp,
          changed: stamp,
          settings: [],
          runs: [],
        } as RuleDetail);
        runsOf.set(rule, []);
        emit({ kind: 'changed', what: ['rules'] } as HomeLiveMessage);
        return rule;
      },
      remove(rule) {
        rules.delete(rule);
        operations.remove(rule);
        lighting.holds.delete(rule);
        runsOf.delete(rule);
        emit({ kind: 'changed', what: ['rules'] } as HomeLiveMessage);
      },
    },
  };
}
