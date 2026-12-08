/**
 * The made-up Home box's automations and scenes (Home API 2.1), for fixture mode, the phone's demo, the managed fake
 * world and tests: the design's automations (`docs/design-handoff/home-automations/`) on the made-up home's own
 * devices, Home Assistant's counterparts beside them, and a few scenes per room. Switching one on switches Home
 * Assistant's version off (unless a test made Home Assistant stop answering), switching it off hands it back, deleting
 * hands it back too, and pressing a scene sends each of its values as `control` does, so the pause holds and the rows
 * follow. Everything is relative to the fake's clock, so “Ran at 13:05” reads the same in every run of a test.
 */
import type { ControlInput, ControlOutput, HomeError as HomeError1, Reading } from '@whombat/home-api';
import type {
  HaCounterpart,
  HomeError,
  HomeLiveMessage,
  RuleBody,
  RuleDetail,
  RuleRow,
  RuleRun,
  RunSummary,
  SceneRow,
} from '@whombat/home-api/v2';

export type FakeRulesAnswer = { ok: true; output: unknown } | { ok: false; error: HomeError };

export interface FakeHomeRules {
  /** Answers a rules or scenes call (Home API 2.1); undefined for any other call. */
  answer(
    call: string,
    input: Record<string, unknown>,
    who: { role: 'owner' | 'admin' | 'member'; name: string; screen?: boolean },
  ): Promise<FakeRulesAnswer> | undefined;
  /** A room's scene buttons, in the Home box's order. */
  roomScenes(room: string): { scene: string; name: string }[];
  /** Whether Home Assistant answers when an automation switches its version (tests and the demo turn it off). */
  setHaAnswers(on: boolean): void;
  /** The rules as they are now, for tests. */
  rows(): RuleRow[];
}

export interface FakeHomeRulesOptions {
  now: () => Date;
  /** Sends one value as the made-up home's `control` does; throws its refusal (`{ code: 'paused' }` …). */
  control: (input: ControlInput) => Promise<ControlOutput>;
  emit?: (message: HomeLiveMessage) => void;
  /** The owner's name, who made the automations. */
  owner?: string;
}

const MIN = 60_000;
const DAY = 86_400_000;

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
      says: 'Every light off and the blinds closed.',
      room: null,
      sets: [
        s('kitchen-ceiling', 'on', false),
        s('kitchen-island', 'on', false),
        s('living-reading-lamp', 'on', false),
        s('kitchen-blind', 'position', 100),
        s('living-blind', 'position', 100),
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
  if (typeof value === 'boolean') return { kind: 'on', on: value };
  if (typeof value === 'number')
    return {
      kind: 'number',
      value,
      unit: control === 'current' ? 'A' : control === 'charge-from' ? 'W' : '%',
    };
  return { kind: 'state', state: value };
}

export function createFakeHomeRules(options: FakeHomeRulesOptions): FakeHomeRules {
  const now = options.now;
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
      for (let i = 0; i < 3; i++) {
        const at = iso(-seed.run.minutesAgo * MIN - i * DAY);
        const first = seed.body.kind === 'steps' ? seed.body.do : [];
        const sent = (
          seed.body.kind === 'program'
            ? [{ device: 'car-charger', control: 'current', value: 10 }]
            : first.filter((s) => s.do === 'set')
        ).map((s, n) => {
          const value = `${s.device}.${s.control}`;
          const missed = i === 0 && seed.run?.missed === value;
          return {
            device: s.device,
            value,
            wanted: wantedOf(s.control, s.value as boolean | number | string),
            request: `rule-${seed.key.slice(0, 12)}-${i}${n}`,
            state: missed ? ('not_confirmed' as const) : ('confirmed' as const),
            refused: null,
          };
        });
        const outcome = i === 0 ? seed.run.outcome : 'done';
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

  const answer = async (
    call: string,
    input: Record<string, unknown>,
    who: { role: 'owner' | 'admin' | 'member'; name: string; screen?: boolean },
  ): Promise<FakeRulesAnswer> => {
    switch (call) {
      case 'rules': {
        const all = listed(input.room as string | undefined);
        const limit = (input.limit as number | undefined) ?? 50;
        const start = input.after ? Number(String(input.after).replace('p', '')) : 0;
        const page = all.slice(start, start + limit);
        const next = start + limit < all.length ? `p${start + limit}` : null;
        return { ok: true, output: { rules: page, total: all.length, next } };
      }
      case 'rule': {
        const r = rules.get(input.rule as string);
        if (!r) return refuse({ code: 'not_found', what: 'rule' } as HomeError);
        return { ok: true, output: r };
      }
      case 'rules.runs': {
        const r = rules.get(input.rule as string);
        if (!r) return refuse({ code: 'not_found', what: 'rule' } as HomeError);
        const limit = (input.limit as number | undefined) ?? 50;
        return { ok: true, output: { runs: (runsOf.get(r.rule) ?? []).slice(0, limit), next: null } };
      }
      case 'rules.switch': {
        if (!may(who)) return refuse({ code: 'not_allowed', need: 'admin' });
        const r = rules.get(input.rule as string);
        if (!r) return refuse({ code: 'not_found', what: 'rule' } as HomeError);
        const on = input.on === true;
        if (on && r.takesOver.length && !haAnswers)
          return refuse({ code: 'home_assistant', problem: 'unreachable' } as HomeError);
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
        emit({ kind: 'changed', what: ['rules'] } as HomeLiveMessage);
        return { ok: true, output: row(next) };
      }
      case 'rules.delete': {
        if (!may(who)) return refuse({ code: 'not_allowed', need: 'admin' });
        const r = rules.get(input.rule as string);
        if (!r) return refuse({ code: 'not_found', what: 'rule' } as HomeError);
        rules.delete(r.rule);
        emit({ kind: 'changed', what: ['rules'] } as HomeLiveMessage);
        return { ok: true, output: { deleted: true, handedBack: r.takesOver.map((c) => c.entity) } };
      }
      case 'scenes': {
        const room = input.room as string | undefined;
        const all = [...scenes.values()].filter((s) => !room || s.room === room);
        return { ok: true, output: { scenes: all, total: all.length, next: null } };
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

  return {
    answer(call, input, who) {
      if (
        !['rules', 'rule', 'rules.runs', 'rules.switch', 'rules.delete', 'scenes', 'scenes.apply'].includes(
          call,
        )
      )
        return undefined;
      return answer(call, input, who);
    },
    roomScenes: (room) =>
      [...scenes.values()].filter((s) => s.room === room).map((s) => ({ scene: s.scene, name: s.name })),
    setHaAnswers(on) {
      haAnswers = on;
    },
    rows: () => listed(),
  };
}
