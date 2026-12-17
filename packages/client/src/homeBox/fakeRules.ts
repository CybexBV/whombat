/**
 * The made-up Home box's automations and scenes (Home API 2.1), for fixture mode, the phone's demo, the managed fake
 * world and tests: the design's automations (`docs/design-handoff/home-automations/`) on the made-up home's own
 * devices, Home Assistant's counterparts beside them, and a few scenes per room. Switching one on switches Home
 * Assistant's version off (unless a test made Home Assistant stop answering), switching it off hands it back, deleting
 * hands it back too, and pressing a scene sends each of its values as `control` does, so the pause holds and the rows
 * follow. Everything is relative to the fake's clock, so “Ran at 13:05” reads the same in every run of a test.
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
  errorForMinor,
  type HaCounterpart,
  HOME_API,
  HOME_OPERATION_REVIEWS_MINOR,
  type HomeCallInput,
  type HomeCallName,
  type HomeCallOutput,
  type HomeError,
  type HomeLiveMessage,
  type ImportOperationCounts,
  type RuleBody,
  type RuleDetail,
  type RuleDo,
  type RuleIf,
  type RuleRow,
  type RuleRun,
  type RuleSwitchReviewedInput,
  type RulesOperationsInput,
  RulesOperationsOutput,
  type RuleWhen,
  RunSummary,
  readCall,
  roleMay,
  ruleEditableForMinor,
  ruleEditRefusal,
  type SceneRow,
  type ValueTest,
} from '@whombat/home-api/v2';
import { WINDOW_ALERT, windowRule } from '../homeBoxApp/fakeIncidents';
import type { FakeHomeState } from './fakeHome';
import { automationGroup, createDemoOperations } from './fakeOperations';
import { fakeRoomCopy } from './fakeRoomCopy';

type RuleDraftInput = HomeCallInput<'rules.draft'>;
type SceneDraftInput = HomeCallInput<'scenes.draft'>;

export type FakeRulesAnswer = { ok: true; output: unknown } | { ok: false; error: HomeError };

export interface FakeHomeRules {
  /** Answers a rules or scenes call (Home API 2.1); undefined for any other call. */
  answer(
    call: string,
    input: Record<string, unknown>,
    who: { role: 'owner' | 'admin' | 'member'; name: string; screen?: boolean; minor?: number },
  ): Promise<FakeRulesAnswer> | undefined;
  windowRun(run: string): RuleRun | undefined;
  windowActive(): boolean;
  windowAnswered(run: RuleRun): void;
  importOperations(action: 'preview' | 'commit' | 'clear'): { operations?: ImportOperationCounts };
  /** A room's scene buttons, in the Home box's order. */
  roomScenes(room: string): { scene: string; name: string }[];
  /** Whether Home Assistant answers when an automation switches its version (tests and the demo turn it off). */
  setHaAnswers(on: boolean): void;
  /** The rules as they are now, for tests. */
  rows(): RuleRow[];
  /**
   * Gives a rule what a Home box at 2.14 says of it (tests): whether the apps may change it, its check before it takes
   * over, and the Home Assistant automation it takes over with others.
   */
  setCheck(rule: string, fields: Pick<RuleRow, 'editable' | 'check' | 'group'>): void;
  /** The rules as the routine workshop (Home API 2.21) reads and makes them: a made rule is switched off. */
  workshop: {
    get(rule: string): { name: string; on: boolean; body: RuleBody } | null;
    create(name: string, body: Extract<RuleBody, { kind: 'steps' }>): string;
    remove(rule: string): void;
  };
}

export interface FakeHomeRulesOptions {
  now: () => Date;
  home?: FakeHomeState;
  /** Sends one value as the made-up home's `control` does; throws its refusal (`{ code: 'paused' }` …). */
  control: (input: ControlInput) => Promise<ControlOutput>;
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

/** An id of 16 letters from a word, as the Home box's ids are made (a–z, 2–7). */
const id16 = (prefix: string, word: string) =>
  `${prefix}_${word
    .toLowerCase()
    .replace(/[^a-z]/g, '')
    .padEnd(16, 'a')
    .slice(0, 16)}`;

type Seed = {
  key: string;
  name: string;
  says: string;
  on: boolean;
  rooms: string[];
  body: RuleBody;
  /** Home Assistant's counterparts: entity, name, state there, days ago Home switched it (null: never). */
  ha: { entity: string; name: string; state: 'on' | 'off'; daysAgo: number | null; to?: 'on' | 'off' }[];
  /** The last run, minutes ago, and how it went. */
  run: null | {
    minutesAgo: number;
    because: RunSummary['because'];
    outcome: RunSummary['outcome'];
    notMet?: RunSummary['notMet'];
    /** A value that didn't report back, for partly. */
    missed?: string;
    /**
     * Values of its scene the Home box leaves out of every run, because a scene from Home Assistant never sets a door,
     * gate, lock or valve (from 2.17, `not_for_scenes`); each such run went partly.
     */
    leftOut?: string[];
    /** A run can predate an edit. Keep its effects even after the rule has been repaired. */
    previousSteps?: RuleDo[];
  };
  problem?: RuleRow['problem'];
  settings?: RuleDetail['settings'];
};

const set = (device: string, control: string, value: boolean | number | string) =>
  ({ do: 'set', device, control, value }) as const;

function seeds(): Seed[] {
  const sunset = { on: 'sun', event: 'sunset', offset: 0 } as const;
  return [
    {
      key: 'energymanager',
      name: 'Energy manager',
      says: 'Whombat charges the car with the sun to spare and keeps the battery above 20 %, as the energy manager did.',
      on: true,
      rooms: [],
      body: {
        kind: 'program',
        program: 'energy_manager',
        settings: [
          { word: 'min-battery', value: 20 },
          { word: 'charge-from', value: 1500 },
        ],
      },
      ha: [
        {
          entity: 'switch.energie_manager_control',
          name: 'Energy manager: control',
          state: 'off',
          daysAgo: 2,
        },
      ],
      run: {
        minutesAgo: 2,
        because: {
          by: 'program',
          reason: 'sun_to_spare',
          figures: [
            { value: 'victron-gx.sun', reading: { kind: 'number', value: 4210, unit: 'W' } },
            { value: 'victron-gx.battery', reading: { kind: 'number', value: 96, unit: '%' } },
          ],
        },
        outcome: 'done',
      },
      settings: [
        {
          word: 'min-battery',
          name: 'Keep the battery at least',
          value: 20,
          range: { kind: 'number', min: 0, max: 100, step: 5, unit: '%' },
        },
        {
          word: 'charge-from',
          name: 'Charge the car from',
          value: 1500,
          range: { kind: 'number', min: 500, max: 5000, step: 100, unit: 'W' },
        },
      ],
    },
    {
      key: 'floorheating',
      name: 'Floor heating on demand',
      says: 'The heat pump heats the floors only while a room’s valve asks for heat, and rests when none does.',
      on: true,
      rooms: [],
      body: {
        kind: 'program',
        program: 'floor_heating_demand',
        settings: [{ word: 'rest-below', value: 5 }],
      },
      ha: [
        {
          entity: 'automation.floor_heating_demand',
          name: 'Floor heating: demand control',
          state: 'off',
          daysAgo: 2,
        },
      ],
      run: {
        minutesAgo: 17,
        because: {
          by: 'program',
          reason: 'rooms_ask_heat',
          figures: [
            { value: 'kitchen-thermostat.heating', reading: { kind: 'number', value: 12, unit: '%' } },
            { value: 'living-thermostat.temperature', reading: { kind: 'number', value: 20.4, unit: '°C' } },
          ],
        },
        outcome: 'done',
      },
      settings: [
        {
          word: 'rest-below',
          name: 'Rest when every valve is below',
          value: 5,
          range: { kind: 'number', min: 0, max: 50, step: 1, unit: '%' },
        },
      ],
    },
    {
      key: 'goodnight',
      name: 'Good night',
      says: 'At 23:30 every light downstairs goes off and the living room blind closes.',
      on: false,
      rooms: [],
      body: {
        kind: 'steps',
        when: [{ on: 'time', at: '23:30' }],
        onlyIf: [],
        do: [
          set('kitchen-ceiling', 'on', false),
          set('kitchen-island', 'on', false),
          set('living-reading-lamp', 'on', false),
          set('living-blind', 'position', 100),
        ],
        until: null,
      },
      ha: [{ entity: 'automation.good_night', name: 'Good night', state: 'on', daysAgo: null }],
      run: null,
    },
    {
      key: 'blindsnight',
      name: 'Blinds closed at night',
      says: 'Half an hour after sunset, the blinds in the Kitchen and the Living room close.',
      on: false,
      rooms: ['kitchen', 'living-room'],
      body: {
        kind: 'steps',
        when: [{ on: 'sun', event: 'sunset', offset: 30 }],
        onlyIf: [],
        do: [set('kitchen-blind', 'position', 100), set('living-blind', 'position', 100)],
        until: null,
      },
      ha: [{ entity: 'automation.blinds_at_night', name: 'Blinds at night', state: 'on', daysAgo: null }],
      run: null,
    },
    {
      key: 'afternoonsun',
      name: 'Afternoon sun',
      says: 'When the sun comes round to the living room and it’s bright, the front blind closes to 80 %; it opens again once the sun has gone round.',
      on: true,
      rooms: ['living-room'],
      body: {
        kind: 'steps',
        when: [{ on: 'value', value: 'sun.azimuth', test: { is: 'above', than: 200 } }],
        onlyIf: [{ if: 'value', value: 'sun.elevation', test: { is: 'above', than: 12 } }],
        do: [set('living-blind', 'position', 80)],
        until: {
          when: { on: 'value', value: 'sun.azimuth', test: { is: 'above', than: 290 } },
          do: [set('living-blind', 'position', 0)],
        },
      },
      ha: [
        {
          entity: 'automation.living_room_blinds_afternoon_sun',
          name: 'Living room blinds: afternoon sun',
          state: 'off',
          daysAgo: 3,
        },
      ],
      run: {
        minutesAgo: 87,
        because: {
          by: 'when',
          part: 'do',
          when: { on: 'value', value: 'sun.azimuth', test: { is: 'above', than: 200 } },
          reading: { kind: 'sun', degrees: 201.4 },
        },
        outcome: 'done',
      },
    },
    {
      key: 'sunsetblind',
      name: 'Blind down at sunset',
      says: '15 minutes after sunset, the living room blind closes.',
      on: false,
      rooms: ['living-room'],
      body: {
        kind: 'steps',
        when: [{ on: 'sun', event: 'sunset', offset: 15 }],
        onlyIf: [],
        do: [set('living-blind', 'position', 100)],
        until: null,
      },
      ha: [
        {
          entity: 'automation.living_room_blinds_sunset',
          name: 'Living room blinds: sunset',
          state: 'on',
          daysAgo: null,
        },
      ],
      run: null,
    },
    {
      key: 'cupboardlights',
      name: 'Cupboard lights on movement',
      says: 'When someone moves in the kitchen after sunset, the cupboard lights go on at 30 %, and off again after ten minutes without movement.',
      on: true,
      rooms: ['kitchen'],
      body: {
        kind: 'steps',
        when: [{ on: 'value', value: 'kitchen-presence.present', test: { is: 'present', present: true } }],
        onlyIf: [{ if: 'sun', is: 'down' }],
        do: [set('kitchen-cupboards', 'level', 30)],
        until: {
          when: {
            on: 'value',
            value: 'kitchen-presence.present',
            test: { is: 'present', present: false },
            for: 600,
          },
          do: [set('kitchen-cupboards', 'on', false)],
        },
      },
      ha: [],
      run: {
        minutesAgo: 440,
        because: {
          by: 'when',
          part: 'do',
          when: { on: 'value', value: 'kitchen-presence.present', test: { is: 'present', present: true } },
          reading: { kind: 'presence', present: true },
        },
        outcome: 'done',
      },
    },
    {
      key: 'dinnertime',
      name: 'Dinner at half past six',
      says: 'At 18:30 on weekdays, the kitchen goes to Dinner.',
      on: false,
      rooms: ['kitchen'],
      body: {
        kind: 'steps',
        when: [{ on: 'time', at: '18:30', days: ['mon', 'tue', 'wed', 'thu', 'fri'] }],
        onlyIf: [],
        do: [{ do: 'scene', scene: id16('hs', 'kitchendinner') }],
        until: null,
      },
      ha: [
        {
          entity: 'automation.kitchen_dinner_time',
          name: 'Kitchen: dinner time',
          state: 'on',
          daysAgo: null,
        },
      ],
      run: null,
    },
    {
      key: 'morningsun',
      name: 'Morning sun on the garden blind',
      says: 'When the sun comes round to the kitchen in the morning, the garden blind closes to 60 %, unless it’s cold outside.',
      on: true,
      rooms: ['kitchen'],
      body: {
        kind: 'steps',
        when: [{ on: 'value', value: 'sun.azimuth', test: { is: 'above', than: 95 } }],
        onlyIf: [{ if: 'value', value: 'garden-weather.temperature', test: { is: 'above', than: 15 } }],
        do: [set('kitchen-blind', 'position', 60)],
        until: null,
      },
      ha: [
        {
          entity: 'automation.kitchen_blind_morning_sun',
          name: 'Kitchen blind: morning sun',
          state: 'off',
          daysAgo: 1,
        },
      ],
      run: {
        minutesAgo: 252,
        because: {
          by: 'when',
          part: 'do',
          when: { on: 'value', value: 'sun.azimuth', test: { is: 'above', than: 95 } },
          reading: { kind: 'sun', degrees: 96.2 },
        },
        outcome: 'not_met',
        notMet: {
          onlyIf: { if: 'value', value: 'garden-weather.temperature', test: { is: 'above', than: 15 } },
          reading: { kind: 'number', value: 4.2, unit: '°C' },
        },
      },
    },
    {
      key: 'showerfan',
      name: 'Fan after a shower',
      says: 'When the bathroom window opens after a shower, the ventilation stops until it closes again.',
      on: true,
      rooms: ['bathroom'],
      body: {
        kind: 'steps',
        when: [{ on: 'value', value: 'bathroom-window.open', test: { is: 'open', open: true } }],
        onlyIf: [],
        do: [set('menerga-ventilation', 'running', false)],
        until: {
          when: { on: 'value', value: 'bathroom-window.open', test: { is: 'open', open: false } },
          do: [set('menerga-ventilation', 'running', true)],
        },
      },
      ha: [
        {
          entity: 'automation.bathroom_window_fan',
          name: 'Bathroom: fan and window',
          state: 'off',
          daysAgo: 2,
        },
      ],
      run: {
        minutesAgo: 404,
        because: {
          by: 'when',
          part: 'do',
          when: { on: 'value', value: 'bathroom-window.open', test: { is: 'open', open: true } },
          reading: { kind: 'open', open: true },
        },
        outcome: 'done',
      },
    },
    {
      key: 'wakeuplight',
      name: 'Wake-up light',
      says: 'At 06:45 on weekdays, the bedside lamp goes on.',
      on: false,
      rooms: ['bedroom'],
      body: {
        kind: 'steps',
        when: [{ on: 'time', at: '06:45', days: ['mon', 'tue', 'wed', 'thu', 'fri'] }],
        onlyIf: [],
        do: [set('bedroom-lamp', 'on', true)],
        until: null,
      },
      ha: [
        { entity: 'automation.bedroom_wake_up', name: 'Bedroom: wake-up light', state: 'off', daysAgo: null },
      ],
      run: null,
    },
    {
      key: 'desklamp',
      name: 'Desk lamp at dusk',
      says: 'At sunset on weekdays, the desk lamp goes on, and off again at 19:00.',
      on: true,
      rooms: ['study'],
      body: {
        kind: 'steps',
        when: [{ on: 'sun', event: 'sunset', offset: 0, days: ['mon', 'tue', 'wed', 'thu', 'fri'] }],
        onlyIf: [],
        do: [set('study-desk-lamp', 'on', true)],
        until: { when: { on: 'time', at: '19:00' }, do: [set('study-desk-lamp', 'on', false)] },
      },
      ha: [
        { entity: 'automation.study_desk_lamp', name: 'Study: desk lamp at dusk', state: 'off', daysAgo: 2 },
      ],
      run: {
        minutesAgo: 24 * 60 - 4,
        because: { by: 'when', part: 'do', when: sunset, reading: null },
        outcome: 'done',
      },
    },
    {
      key: 'chargernight',
      name: 'Charger off at night',
      says: 'At 22:30 the car charger stops, so the battery isn’t emptied into the car overnight.',
      on: false,
      rooms: ['garage'],
      body: {
        kind: 'steps',
        when: [{ on: 'time', at: '22:30' }],
        onlyIf: [],
        do: [set('car-charger', 'charging', false)],
        until: null,
      },
      ha: [
        {
          entity: 'automation.garage_charger_night',
          name: 'Garage: charger off at night',
          state: 'off',
          daysAgo: 0,
          to: 'on',
        },
      ],
      run: {
        minutesAgo: 24 * 60 + 300,
        because: { by: 'when', part: 'do', when: { on: 'time', at: '22:30' }, reading: null },
        outcome: 'partly',
        missed: 'car-charger.charging',
      },
      problem: { problem: 'counterpart', entity: 'automation.garage_charger_night', why: 'unreachable' },
    },
    {
      key: 'everyoneleaves',
      name: 'Away when everyone leaves',
      says: 'When everyone leaves, the home goes to Away.',
      on: true,
      rooms: [],
      body: {
        kind: 'steps',
        when: [{ on: 'presence', who: 'everyone', change: 'leaves' }],
        onlyIf: [],
        do: [{ do: 'mode', to: 'away' }],
        until: null,
      },
      ha: [{ entity: 'automation.everyone_leaves', name: 'Everyone leaves: Away', state: 'off', daysAgo: 3 }],
      run: {
        minutesAgo: 330,
        because: {
          by: 'when',
          part: 'do',
          when: { on: 'presence', who: 'everyone', change: 'leaves' },
          reading: null,
        },
        outcome: 'partly',
        // The earlier imported scene tried to shut a gate. The current rule just changes mode.
        previousSteps: [{ do: 'scene', scene: id16('hs', 'homeaway') }],
        leftOut: ['garden-gate.open'],
      },
    },
  ];
}

type SceneSeed = { key: string; name: string; says: string; room: string | null; sets: SceneRow['sets'] };

function sceneSeeds(): SceneSeed[] {
  const s = (device: string, control: string, value: boolean | number) => ({ device, control, value });
  return [
    {
      key: 'kitchendinner',
      name: 'Dinner',
      says: 'The ceiling light off, the dining table light on and the cupboard lights at 30 %.',
      room: 'kitchen',
      sets: [
        s('kitchen-ceiling', 'on', false),
        s('kitchen-dining-table', 'on', true),
        s('kitchen-cupboards', 'level', 30),
      ],
    },
    {
      key: 'kitchencooking',
      name: 'Cooking',
      says: 'The ceiling light at 100 %, the island light on and the cupboard lights at 80 %.',
      room: 'kitchen',
      sets: [
        s('kitchen-ceiling', 'level', 100),
        s('kitchen-island', 'on', true),
        s('kitchen-cupboards', 'level', 80),
      ],
    },
    {
      key: 'kitchenbreakfast',
      name: 'Breakfast',
      says: 'The ceiling light at 60 % and the garden blind open.',
      room: 'kitchen',
      sets: [s('kitchen-ceiling', 'level', 60), s('kitchen-blind', 'position', 0)],
    },
    {
      key: 'kitchenoff',
      name: 'All off',
      says: 'Every light in the kitchen off.',
      room: 'kitchen',
      sets: [
        s('kitchen-ceiling', 'on', false),
        s('kitchen-island', 'on', false),
        s('kitchen-cupboards', 'on', false),
        s('kitchen-dining-table', 'on', false),
      ],
    },
    {
      key: 'livingmovie',
      name: 'Movie',
      says: 'The reading lamp off and the front blind closed.',
      room: 'living-room',
      sets: [s('living-reading-lamp', 'on', false), s('living-blind', 'position', 100)],
    },
    {
      key: 'livingreading',
      name: 'Reading',
      says: 'The reading lamp on and the front blind half open.',
      room: 'living-room',
      sets: [s('living-reading-lamp', 'on', true), s('living-blind', 'position', 50)],
    },
    {
      key: 'bedroomnight',
      name: 'Night',
      says: 'The bedside lamp off.',
      room: 'bedroom',
      sets: [s('bedroom-lamp', 'on', false)],
    },
    {
      key: 'homeaway',
      name: 'Away',
      says: 'Every light off, the blinds closed and the gate shut.',
      room: null,
      sets: [
        s('kitchen-ceiling', 'on', false),
        s('kitchen-island', 'on', false),
        s('living-reading-lamp', 'on', false),
        s('kitchen-blind', 'position', 100),
        s('living-blind', 'position', 100),
        s('garden-gate', 'open', false),
      ],
    },
    {
      key: 'homeallon',
      name: 'Welcome home',
      says: 'The kitchen ceiling and the reading lamp on.',
      room: null,
      sets: [s('kitchen-ceiling', 'on', true), s('living-reading-lamp', 'on', true)],
    },
  ];
}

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

function whenWords(w: RuleWhen, pages: Pages, people: PersonNames, steps: readonly RuleDo[]): string {
  switch (w.on) {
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
): string {
  const parts = steps.map((d): string => {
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
): string {
  const steps = [...body.do, ...(body.until?.do ?? [])];
  const when = body.when.map((w) => whenWords(w, pages, people, steps)).join(' or ');
  const onlyIf = body.onlyIf.length
    ? `, if ${body.onlyIf.map((i) => ifWords(i, pages, people)).join(' and ')}`
    : '';
  const until = body.until
    ? `; ${whenWords(body.until.when, pages, people, steps)}, ${stepsWords(body.until.do, pages, scenes, people)}`
    : '';
  return sentence(`${when}${onlyIf}, ${stepsWords(body.do, pages, scenes, people)}${until}`).slice(0, 600);
}

/** A scene in one sentence: what it sets. */
function sceneSays(sets: SceneDraftInput['sets'], pages: Pages): string {
  const parts = sets.map((s) => setWords(s, pages));
  const said =
    parts.length < 2 ? (parts[0] ?? '') : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
  return sentence(said).slice(0, 600);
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

  const sceneSets = new Map(sceneSeeds().map((s) => [id16('hs', s.key), s.sets] as const));
  for (const seed of seeds()) {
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
  rules.set(WINDOW_ALERT.rule, windowCheck.detail);
  runsOf.set(WINDOW_ALERT.rule, windowCheck.runs);
  const scenes = new Map<string, SceneRow>();
  for (const s of sceneSeeds()) {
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
  let counted = 0;
  const draftId = () => countedId('hd', 'draft', ++counted);

  const groupOf = (r: RuleDetail) => (r.group ? [...rules.values()].filter((x) => x.group === r.group) : [r]);
  const operations = createDemoOperations({
    now: () => iso(0),
    scene: (id) => scenes.get(id),
    subject(of) {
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
      if (!options.home) return null;
      const dev = options.home.devices.find((x) => x.id === step.device);
      if (!dev) return 'unknown_device';
      const value = dev.values.find((x) => x.id === `${step.device}.${step.control}`);
      if (!value) return 'wrong_target';
      if (!value.writable || !value.range) return 'unapproved_destination';
      if (!controlValueFits(value.range, step.value)) return 'out_of_range';
      return null;
    },
  });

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
    const pages = await readPages(devicesOfBody(body));
    if (!(pages instanceof Map)) return refuse(pages);
    const values: string[] = [];
    const ifValues = (i: RuleIf): void => {
      if (i.if === 'value') values.push(i.value);
      else if (i.if === 'any') i.of.forEach(ifValues);
    };
    for (const w of [...body.when, ...(body.until ? [body.until.when] : [])])
      if (w.on === 'value') values.push(w.value);
    body.onlyIf.forEach(ifValues);
    for (const v of values) {
      const problem = checkValue(pages, v);
      if (problem) return refuse(problem);
    }
    if (options.person)
      for (const p of peopleOfBody(body))
        if (!options.person(p)) return refuse({ code: 'not_found', what: 'person' } as HomeError);
    const steps = [...body.do, ...(body.until?.do ?? [])];
    const sets = new Set<string>();
    const setDevices = new Set<string>();
    const sceneRooms = new Set<string>();
    for (const d of steps) {
      if (d.do === 'set') {
        const problem = checkSet(pages, d);
        if (problem) return refuse(problem);
        sets.add(`${d.device}.${d.control}`);
        setDevices.add(d.device);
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
      says: ruleSays(body, pages, scenes, personName),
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
    const draft = draftId();
    const out = {
      draft,
      scene: input.scene ?? null,
      name: input.name,
      says: sceneSays(input.sets, pages),
      room: input.room,
      sets: input.sets,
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
    who: { name: string; screen?: boolean },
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
    const outcome = values.every((v) => v.outcome === 'confirmed')
      ? 'confirmed'
      : values.some((v) => v.outcome === 'refused' || v.outcome === 'not_confirmed')
        ? 'partly'
        : 'on_its_way';
    const at = iso(0);
    scenes.set(scene.scene, {
      ...scene,
      lastApplied: {
        at,
        by: who.screen ? { who: 'screen', name: who.name } : { who: 'person', name: who.name },
      },
    });
    return { ok: true, output: { scene: scene.scene, request, outcome, values, at, again: false } };
  };

  const roomCopy = fakeRoomCopy(
    rules.get(id16('hr', 'wakeuplight')),
    rules,
    now,
    (prefix) => countedId(prefix, 'wake', ++counted),
    (rule, removed) => {
      if (removed) runsOf.delete(rule);
      else runsOf.set(rule, []);
      emit({ kind: 'changed', what: ['rules'] });
    },
  );

  const answer = async (
    call: string,
    input: Record<string, unknown>,
    who: { role: 'owner' | 'admin' | 'member'; name: string; screen?: boolean; minor?: number },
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
      case 'rules.operations':
        if (!may(who) || who.screen) return refuse({ code: 'not_allowed', need: 'admin' });
        return {
          ok: true,
          output: RulesOperationsOutput.parse(operations.read(input as RulesOperationsInput)),
        };
      case 'rules.draft':
        if (!may(who)) return refuse({ code: 'not_allowed', need: 'admin' });
        return draftRule(input as unknown as RuleDraftInput, who.name);
      case 'rules.save': {
        if (!may(who)) return refuse({ code: 'not_allowed', need: 'admin' });
        const d = findDraft(String(input.draft), 'rule');
        if (d?.kind !== 'rule') return refuse({ code: 'not_found', what: 'draft' } as HomeError);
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
        const check = on
          ? operations.check({ of: 'rule', rule: r.rule }, request.reviewed, request.together)
          : null;
        if (check && 'error' in check) return refuse(check.error);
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
        operations.remove(r.rule);
        emit({ kind: 'changed', what: ['rules'] } as HomeLiveMessage);
        return { ok: true, output: { deleted: true, handedBack: r.takesOver.map((c) => c.entity) } };
      }
      case 'scenes': {
        const room = input.room as string | undefined;
        const all = [...scenes.values()].filter((s) => !room || s.room === room);
        return { ok: true, output: { scenes: all, total: all.length, next: null } };
      }
      case 'scenes.draft':
        if (!may(who)) return refuse({ code: 'not_allowed', need: 'admin' });
        return draftScene(input as unknown as SceneDraftInput, who.name);
      case 'scenes.save': {
        if (!may(who)) return refuse({ code: 'not_allowed', need: 'admin' });
        const d = findDraft(String(input.draft), 'scene');
        if (d?.kind !== 'scene') return refuse({ code: 'not_found', what: 'draft' } as HomeError);
        const o = d.out as Pick<SceneRow, 'name' | 'says' | 'room' | 'sets'> & { scene: string | null };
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
        const accepted = check.commit(next.scene);
        emit({ kind: 'changed', what: ['scenes'] } as HomeLiveMessage);
        return { ok: true, output: { ...next, ...accepted } };
      }
      case 'scenes.delete': {
        if (!may(who)) return refuse({ code: 'not_allowed', need: 'admin' });
        const scene = scenes.get(input.scene as string);
        if (!scene) return refuse({ code: 'not_found', what: 'scene' } as HomeError);
        scenes.delete(scene.scene);
        operations.remove(scene.scene);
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
        const press = applyScene(scene, request, who);
        applying.set(request, press);
        return press;
      }
      default:
        return refuse({ code: 'unknown_call', call });
    }
  };

  const minor = options.minor ?? HOME_API.minor;
  return {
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
        call === 'rules.save' ||
        call === 'scenes.save' ||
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
      if (action === 'clear') operations.clear();
      if (action === 'commit') {
        const away = scenes.get(id16('hs', 'homeaway'));
        operations.bringIn(away?.from ? away : undefined);
      }
      return minor >= HOME_OPERATION_REVIEWS_MINOR ? { operations: operations.counts } : {};
    },
    roomScenes: (room) =>
      [...scenes.values()].filter((s) => s.room === room).map((s) => ({ scene: s.scene, name: s.name })),
    setHaAnswers(on) {
      haAnswers = on;
    },
    rows: () => listed(),
    setCheck(rule, fields) {
      const r = rules.get(rule);
      if (r) rules.set(rule, { ...r, ...fields });
    },
    workshop: {
      get(rule) {
        const r = rules.get(rule);
        return r ? { name: r.name, on: r.on, body: r.body } : null;
      },
      create(name, body) {
        const stamp = { by: owner, at: iso(0) };
        const rule = countedId('hr', name || 'rule', ++counted);
        rules.set(rule, {
          rule,
          name,
          says: ruleSays(body, new Map(), scenes, personName),
          body,
          rooms: [],
          sets: [],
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
        runsOf.delete(rule);
        emit({ kind: 'changed', what: ['rules'] } as HomeLiveMessage);
      },
    },
  };
}
