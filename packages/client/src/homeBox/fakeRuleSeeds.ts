/** Invented automations and scenes for the demo Home box. */
import type { RuleBody, RuleDetail, RuleDo, RuleRow, RunSummary, SceneRow } from '@whombat/home-api/v2';

/** An id of 16 letters from a word, as the Home box's ids are made (a–z, 2–7). */
export const id16 = (prefix: string, word: string) =>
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

export function seeds(): Seed[] {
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

export function sceneSeeds(): SceneSeed[] {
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
