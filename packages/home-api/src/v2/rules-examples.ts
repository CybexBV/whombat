/**
 * Examples of Home API 2.1's rules and scenes, in the design's made-up home: the living room's blinds follow the
 * afternoon sun and come up in wind, the hall light follows movement, the energy manager runs on the Home box, and the
 * kitchen has a Dinner scene. Mara (the owner) confirmed each rule her assistant drafted. `examples.ts` puts these with
 * the rest.
 */
import { CALL_EXAMPLES as CALLS_1, WIDGET_EXAMPLES } from '../examples.js';

const AT = '2026-12-12T14:32:00+01:00';
const MARA = 'Mara Okafor';

export const RULE_IDS = {
  livingSun: 'hr_livingsunaaaaaaa',
  hallMotion: 'hr_hallmotionaaaaaa',
  energy: 'hr_energymanageraaa',
} as const;
export const SCENE_IDS = { kitchenDinner: 'hs_kitchendinneraaa' } as const;
const DRAFT = 'hd_mararulesaaaaaaa';
const RUNS = {
  livingSun: 'hn_livingsunrunaaaa',
  hallMotion: 'hn_hallmotionrunaaa',
  energy: 'hn_energyrunaaaaaaa',
} as const;

const made = { by: MARA, at: '2026-12-09T20:15:00+01:00' } as const;

/* The living room's blinds and the afternoon sun ----------------------------------------------------------------- */

const livingSunBody = {
  kind: 'steps',
  when: [
    { on: 'value', value: 'sun.azimuth', test: { is: 'above', than: 200 } },
    { on: 'value', value: 'weather-station.light', test: { is: 'above', than: 30_000 }, for: 300 },
  ],
  onlyIf: [
    { if: 'value', value: 'sun.elevation', test: { is: 'above', than: 12 } },
    { if: 'value', value: 'sun.azimuth', test: { is: 'below', than: 290 } },
    { if: 'value', value: 'weather-station.wind', test: { is: 'below', than: 12 } },
    {
      if: 'any',
      of: [
        { if: 'value', value: 'living-room.temperature', test: { is: 'above', than: 22 } },
        { if: 'time', from: '12:00', to: '17:30', days: ['sat', 'sun'] },
      ],
    },
  ],
  do: [{ do: 'set', device: 'living-room-blind-left', control: 'closed', value: 80 }],
  until: {
    when: { on: 'value', value: 'sun.azimuth', test: { is: 'above', than: 290 } },
    do: [{ do: 'set', device: 'living-room-blind-left', control: 'closed', value: 0 }],
  },
} as const;

const livingSunTakesOver = {
  entity: 'automation.living_room_blinds_afternoon_sun',
  name: 'Living room blinds: afternoon sun',
  state: 'off',
  switched: { to: 'off', at: '2026-12-09T20:16:00+01:00', by: { who: 'person', name: MARA } },
} as const;

const livingSunRun = {
  run: RUNS.livingSun,
  at: '2026-12-12T13:05:00+01:00',
  because: {
    by: 'when',
    part: 'do',
    when: livingSunBody.when[0],
    reading: { kind: 'sun', degrees: 201.4 },
  },
  outcome: 'done',
  notMet: null,
} as const;

const livingSunRow = {
  rule: RULE_IDS.livingSun,
  name: 'Afternoon sun',
  says: 'When the sun comes round to the living room and it’s bright, the left blind closes to 80 %, unless it’s windy; it opens again once the sun has gone round.',
  on: true,
  kind: 'steps',
  rooms: ['living-room'],
  sets: ['living-room-blind-left.closed'],
  takesOver: [livingSunTakesOver],
  lastRun: livingSunRun,
  problem: null,
  made,
  changed: made,
} as const;

/* The hall light and movement ------------------------------------------------------------------------------------ */

const hallBody = {
  kind: 'steps',
  when: [{ on: 'value', value: 'hall-motion.present', test: { is: 'present', present: true } }],
  onlyIf: [{ if: 'sun', is: 'down' }],
  do: [{ do: 'set', device: 'hall-ceiling', control: 'on', value: true }],
  until: {
    when: { on: 'value', value: 'hall-motion.present', test: { is: 'present', present: false }, for: 300 },
    do: [{ do: 'set', device: 'hall-ceiling', control: 'on', value: false }],
  },
} as const;

const hallRow = {
  rule: RULE_IDS.hallMotion,
  name: 'Hall light on movement',
  says: 'When someone moves in the hall after sunset, the hall light goes on, and off again after five minutes without movement.',
  on: false,
  kind: 'steps',
  rooms: ['hall'],
  sets: ['hall-ceiling.on'],
  takesOver: [
    { entity: 'automation.hall_motion_light', name: 'Hall: light on motion', state: 'on', switched: null },
  ],
  lastRun: null,
  problem: null,
  made,
  changed: made,
} as const;

/* The energy manager --------------------------------------------------------------------------------------------- */

const energyRun = {
  run: RUNS.energy,
  at: '2026-12-12T14:30:00+01:00',
  because: {
    by: 'program',
    reason: 'sun_to_spare',
    figures: [
      { value: 'victron-gx.sun', reading: { kind: 'number', value: 4210, unit: 'W' } },
      { value: 'victron-gx.battery', reading: { kind: 'number', value: 96, unit: '%' } },
    ],
  },
  outcome: 'done',
  notMet: null,
  sent: [
    {
      device: 'car-charger',
      value: 'car-charger.current',
      wanted: { kind: 'number', value: 10, unit: 'A' },
      request: 'rule-energy-0412',
      state: 'confirmed',
      refused: null,
    },
  ],
} as const;

const { sent: _sent, ...energyRunSummary } = energyRun;

const energyRow = {
  rule: RULE_IDS.energy,
  name: 'Energy manager',
  says: 'Whombat charges the car with the sun to spare and keeps the battery above 20 %, as the energy manager did.',
  on: true,
  kind: 'program',
  rooms: [],
  sets: ['car-charger.charging', 'car-charger.current'],
  takesOver: [
    {
      entity: 'switch.energie_manager_control',
      name: 'Energy manager: control',
      state: 'off',
      switched: { to: 'off', at: '2026-12-10T09:00:00+01:00', by: { who: 'person', name: MARA } },
    },
  ],
  lastRun: energyRunSummary,
  problem: null,
  made: { by: MARA, at: '2026-12-10T08:58:00+01:00' },
  changed: { by: MARA, at: '2026-12-10T08:58:00+01:00' },
} as const;

/* The kitchen's Dinner scene ------------------------------------------------------------------------------------- */

const dinnerSets = [
  { device: 'kitchen-ceiling', control: 'on', value: false },
  { device: 'kitchen-dining-table', control: 'on', value: true },
  { device: 'kitchen-cupboards', control: 'level', value: 30 },
] as const;

const dinnerRow = {
  scene: SCENE_IDS.kitchenDinner,
  name: 'Dinner',
  says: 'The ceiling light off, the dining table light on and the cupboard lights at 30 %.',
  room: 'kitchen',
  sets: dinnerSets,
  from: 'scene.kitchen_dinner',
  lastApplied: { at: '2026-12-11T18:45:00+01:00', by: { who: 'screen', name: 'Kitchen wall' } },
  problem: null,
  usedBy: [],
} as const;

const dinnerButton = { scene: SCENE_IDS.kitchenDinner, name: 'Dinner' } as const;

/** What the Home box set by a rule, as a value's `lastSet` shows it. */
export const SET_BY_RULE = {
  request: 'rule-livingsun-0007',
  by: { who: 'system', rule: RULE_IDS.livingSun, name: 'Afternoon sun' },
  at: '2026-12-12T13:05:00+01:00',
  wanted: { kind: 'number', value: 80, unit: '%' },
  state: 'confirmed',
} as const;

/* The calls ------------------------------------------------------------------------------------------------------ */

const draftBody = { ...hallBody, onlyIf: [{ if: 'time', from: '18:00', to: '07:00' }] } as const;

export const RULE_CALL_EXAMPLES = {
  rules: {
    input: { limit: 50 },
    output: { rules: [livingSunRow, hallRow, energyRow], total: 3, next: null },
  },
  rule: {
    input: { rule: RULE_IDS.energy },
    output: {
      ...energyRow,
      body: {
        kind: 'program',
        program: 'energy_manager',
        settings: [
          { word: 'battery-floor', value: 20 },
          { word: 'car-from-sun', value: true },
        ],
      },
      settings: [
        {
          word: 'battery-floor',
          name: 'Keep the battery above',
          value: 20,
          range: { kind: 'number', min: 10, max: 80, step: 5, unit: '%' },
        },
        {
          word: 'car-from-sun',
          name: 'Charge the car with sun to spare',
          value: true,
          range: { kind: 'on' },
        },
      ],
      runs: [energyRunSummary],
    },
  },
  'rules.runs': {
    input: { rule: RULE_IDS.livingSun, limit: 20 },
    output: {
      runs: [
        {
          ...livingSunRun,
          sent: [
            {
              device: 'living-room-blind-left',
              value: 'living-room-blind-left.closed',
              wanted: { kind: 'number', value: 80, unit: '%' },
              request: SET_BY_RULE.request,
              state: 'confirmed',
              refused: null,
            },
          ],
        },
        {
          run: 'hn_livingsunwindaaa',
          at: '2026-12-11T14:10:00+01:00',
          because: { by: 'when', part: 'do', when: livingSunBody.when[0], reading: null },
          outcome: 'not_met',
          notMet: {
            onlyIf: livingSunBody.onlyIf[2],
            reading: { kind: 'number', value: 14.2, unit: 'm/s' },
          },
          sent: [],
        },
      ],
      next: null,
    },
  },
  'rules.draft': {
    input: {
      rule: RULE_IDS.hallMotion,
      name: 'Hall light on movement',
      body: draftBody,
      takesOver: ['automation.hall_motion_light'],
    },
    output: {
      draft: DRAFT,
      rule: RULE_IDS.hallMotion,
      name: 'Hall light on movement',
      says: 'When someone moves in the hall between 18:00 and 07:00, the hall light goes on, and off again after five minutes without movement.',
      body: draftBody,
      rooms: ['hall'],
      sets: ['hall-ceiling.on'],
      takesOver: hallRow.takesOver,
      willBe: 'off',
      by: { who: 'agent', name: MARA },
      until: '2026-12-13T14:32:00+01:00',
    },
  },
  'rules.save': {
    input: { draft: DRAFT },
    output: {
      ...hallRow,
      says: 'When someone moves in the hall between 18:00 and 07:00, the hall light goes on, and off again after five minutes without movement.',
      changed: { by: MARA, at: AT },
      body: draftBody,
      settings: [],
      runs: [],
    },
  },
  'rules.switch': {
    input: { rule: RULE_IDS.hallMotion, on: true },
    output: {
      ...hallRow,
      on: true,
      takesOver: [
        {
          ...hallRow.takesOver[0],
          state: 'off',
          switched: { to: 'off', at: AT, by: { who: 'person', name: MARA } },
        },
      ],
    },
  },
  'rules.delete': {
    input: { rule: RULE_IDS.hallMotion },
    output: { deleted: true, handedBack: ['automation.hall_motion_light'] },
  },
  scenes: { input: { room: 'kitchen' }, output: { scenes: [dinnerRow], total: 1, next: null } },
  'scenes.draft': {
    input: { scene: SCENE_IDS.kitchenDinner, name: 'Dinner', room: 'kitchen', sets: dinnerSets },
    output: {
      draft: DRAFT,
      scene: SCENE_IDS.kitchenDinner,
      name: 'Dinner',
      says: dinnerRow.says,
      room: 'kitchen',
      sets: dinnerSets,
      by: { who: 'person', name: MARA },
      until: '2026-12-13T14:32:00+01:00',
    },
  },
  'scenes.save': { input: { draft: DRAFT }, output: dinnerRow },
  'scenes.delete': { input: { scene: SCENE_IDS.kitchenDinner }, output: { deleted: true, usedBy: [] } },
  'scenes.apply': {
    input: { scene: SCENE_IDS.kitchenDinner, request: 'scene-4Hq8LmPz' },
    output: {
      scene: SCENE_IDS.kitchenDinner,
      request: 'scene-4Hq8LmPz',
      outcome: 'confirmed',
      values: [
        { value: 'kitchen-ceiling.on', outcome: 'confirmed', reading: { kind: 'on', on: false } },
        { value: 'kitchen-dining-table.on', outcome: 'confirmed', reading: { kind: 'on', on: true } },
        {
          value: 'kitchen-cupboards.level',
          outcome: 'confirmed',
          reading: { kind: 'number', value: 30, unit: '%' },
        },
      ],
      at: AT,
      again: false,
    },
  },

  /* 2.0's calls as 2.1 answers them: a room's scenes as buttons, and a value a rule set. */
  room: { ...CALLS_1.room, output: { ...CALLS_1.room.output, scenes: [dinnerButton] } },
  widget: {
    input: { ref: 'homebox:room:kitchen' },
    output: { ...roomWidget(), scenes: [dinnerButton] },
  },
} as const;

function roomWidget() {
  const room = WIDGET_EXAMPLES.find((w) => w.view.view === 'room');
  if (room?.view.view !== 'room') throw new Error('no Room widget example');
  return room.view;
}

export const RULE_LIVE_EXAMPLES = {
  rule_ran: { kind: 'rule_ran', rule: RULE_IDS.livingSun, run: livingSunRun },
} as const;

/** A live value change after a person moved a blind a rule had set. */
export const OVERRIDDEN_RULE = {
  kind: 'values',
  at: AT,
  changes: [
    {
      value: 'living-room-blind-left.closed',
      device: 'living-room-blind-left',
      reading: { kind: 'number', value: 0, unit: '%' },
      compare: 'not_compared',
      overridden: {
        request: SET_BY_RULE.request,
        by: SET_BY_RULE.by,
        at: SET_BY_RULE.at,
        wanted: SET_BY_RULE.wanted,
      },
    },
  ],
} as const;

/** Rules and scenes inputs every Home box must refuse with `invalid_input`. */
export const RULE_REFUSED = [
  {
    call: 'rules.draft',
    input: { name: 'Lights', body: hallBody, takesOver: ['light.hall_ceiling'] },
    why: 'only automations and the energy manager’s switches are taken over',
  },
  {
    call: 'rules.draft',
    input: { name: 'Hall', body: hallBody, takesOver: ['automation.hall', 'automation.hall'] },
    why: 'each counterpart once',
  },
  {
    call: 'rules.draft',
    input: { name: 'Hall', body: { ...hallBody, do: [] }, takesOver: [] },
    why: 'a rule does something',
  },
  {
    call: 'rules.draft',
    input: {
      name: 'Hall',
      body: {
        ...hallBody,
        do: [{ do: 'set', device: 'hall-ceiling', control: 'on', value: true, via: 'knx' }],
      },
      takesOver: [],
    },
    why: 'nothing rides along to a device',
  },
  {
    call: 'rules.draft',
    input: { name: 'Hall', body: { ...hallBody, when: [{ on: 'time', at: '24:00' }] }, takesOver: [] },
    why: 'a time of day is 00:00 to 23:59',
  },
  {
    call: 'rules.draft',
    input: { name: 'Hall', body: { kind: 'yaml', text: 'alias: hall' }, takesOver: [] },
    why: 'no YAML',
  },
  {
    call: 'rules.switch',
    input: { rule: RULE_IDS.hallMotion, on: true, takeOver: false },
    why: 'switching on always takes over',
  },
  {
    call: 'rules.draft',
    input: {
      name: 'Hall',
      body: {
        ...hallBody,
        until: {
          when: {
            on: 'value',
            value: 'hall-motion.present',
            test: { is: 'present', present: false },
            seconds: 300,
          },
          do: hallBody.until.do,
        },
      },
      takesOver: [],
    },
    why: 'a mistyped wait is refused, not dropped',
  },
  {
    call: 'rules.draft',
    input: {
      name: 'Hall',
      body: { ...hallBody, when: [{ on: 'time', at: '07:00', weekdays: ['mon'] }] },
      takesOver: [],
    },
    why: 'a mistyped day list is refused, not dropped',
  },
  {
    call: 'rules.draft',
    input: {
      name: 'Hall',
      body: {
        ...hallBody,
        onlyIf: [
          { if: 'value', value: 'weather-station.wind', test: { is: 'below', than: 12, orEqual: true } },
        ],
      },
      takesOver: [],
    },
    why: 'a test says only above or below',
  },
  {
    call: 'rules.draft',
    input: {
      name: 'Hall',
      body: { ...hallBody, onlyIf: [{ if: 'time', from: '18:00', to: '07:00', weekdays: ['sat'] }] },
      takesOver: [],
    },
    why: 'a condition’s fields are refused when misspelt',
  },
  {
    call: 'rules.draft',
    input: {
      name: 'Hall',
      body: {
        ...hallBody,
        onlyIf: [
          {
            if: 'any',
            of: [
              { if: 'sun', is: 'down' },
              { if: 'sun', is: 'up', offset: 30 },
            ],
          },
        ],
      },
      takesOver: [],
    },
    why: 'inside any of, too',
  },
  {
    call: 'rules.draft',
    input: {
      name: 'Energy',
      body: {
        kind: 'program',
        program: 'energy_manager',
        settings: [
          { word: 'battery-floor', value: 20 },
          { word: 'battery-floor', value: 40 },
        ],
      },
      takesOver: [],
    },
    why: 'each setting once',
  },
  {
    call: 'scenes.draft',
    input: {
      name: 'Dinner',
      room: 'kitchen',
      sets: [
        { device: 'kitchen-ceiling', control: 'on', value: false },
        { device: 'kitchen-ceiling', control: 'on', value: true },
      ],
    },
    why: 'each value once in a scene',
  },
  { call: 'scenes.apply', input: { scene: SCENE_IDS.kitchenDinner }, why: 'a press has its request id' },
  {
    call: 'scenes.draft',
    input: { name: 'Empty', room: 'kitchen', sets: [] },
    why: 'a scene sets something',
  },
] as const;
