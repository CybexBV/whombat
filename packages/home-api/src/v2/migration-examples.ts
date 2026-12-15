/**
 * Examples of Home API 2.4's move from Home Assistant, in the design's made-up home (`docs/design-handoff/home-migrate/`):
 * Linden Lane, owned by Mara Okafor, whose Whombats Burrow HQ (which carries Linden Lane) and Riverside both reach its
 * Home Assistant. Ines Rahman, an admin, started Shadow on Saturday 5 December 2026; on Saturday 12 December it is on
 * its seventh day, six good days in a row. Mara took control over on Monday 14 December, and the living room after it.
 * `examples.ts` puts these with the rest.
 */
import { CALL_EXAMPLES as CALLS_1 } from '../examples.js';
import { RULE_IDS } from './rules-examples.js';

const HA_URL = 'http://10.100.20.10:8123';
const HA_ID = '6d0c4e2a9b8f47c1a3e5d7f9b1c3e5a7';
const HA_TOKEN = '1'.repeat(183);
const BOX = '12D3KooWQ9bS5mVd4yTtKX3hZJvnU6b1mRk8pEwzFq2cN7oAxGhL';
const MARA = 'Mara Okafor';
const INES = 'Ines Rahman';
const TEO = 'Teo Lindqvist';

export const HA_CONNECTIONS = { burrowHq: 'con_lindenha01', old: 'con_oldcabinha' } as const;

const SHADOW_SINCE = '2026-12-05T10:31:00+01:00';
const CONTROL_SINCE = '2026-12-14T09:12:00+01:00';
const NOW = '2026-12-14T09:40:00+01:00';

/* A Whombat's own ------------------------------------------------------------------------------------------------ */

const candidates = {
  candidates: [
    {
      connection: HA_CONNECTIONS.burrowHq,
      name: 'Home Assistant',
      url: HA_URL,
      ha: HA_ID,
      version: '2026.12.1',
      test: {
        state: 'works',
        checked: '2026-12-05T10:12:00+01:00',
        found: { devices: 151, rooms: 15, automations: 38, scenes: 11, knx: true },
      },
      files: { state: 'ready', server: 'Home Assistant', checked: '2026-12-05T10:12:01+01:00' },
    },
    {
      connection: HA_CONNECTIONS.old,
      name: 'Cabin',
      url: 'http://10.100.30.10:8123',
      ha: null,
      version: null,
      test: { state: 'cant_use', checked: '2026-12-05T10:12:00+01:00', problem: 'not_admin' },
      files: null,
    },
  ],
} as const;

/* Bring in's guesses --------------------------------------------------------------------------------------------- */

const pantryGuess = {
  item: 'guess:room:knx_light_kitchen_pantry',
  kind: 'guess',
  why: 'room_name',
  says: '“Pantry light” went to the Kitchen, because the kitchen’s switches are on the same line.',
  target: {
    kind: 'device',
    device: 'kitchen-pantry',
    name: 'Pantry light',
    room: { room: 'kitchen', name: 'Kitchen' },
  },
  checked: null,
  seen: '2026-12-05T10:14:00+01:00',
} as const;

const bedroomsMerge = {
  item: 'merge:area:bedroom_2_3->bedroom-2',
  kind: 'merge',
  why: 'rooms_made_one',
  says: 'Home Assistant has “Bedroom 2” and “Bedroom 2 and 3”; Home made them one room.',
  target: {
    kind: 'room',
    room: 'bedroom-2',
    name: 'Bedroom 2',
    floor: { floor: 'first-floor', name: 'First floor' },
  },
  checked: { by: INES, at: '2026-12-05T10:20:00+01:00', answer: 'right' },
  seen: '2026-12-05T10:14:00+01:00',
} as const;

const sensorGuess = {
  item: 'guess:knx-dpt:knx_sensor_office_air',
  kind: 'guess',
  why: 'sensor_kind',
  says: 'Home reads “Office air” as a temperature, because its KNX setup names no kind.',
  target: {
    kind: 'device',
    device: 'office-air',
    name: 'Office air',
    room: { room: 'office', name: 'Office' },
  },
  checked: null,
  seen: '2026-12-05T10:14:00+01:00',
} as const;

const pantryChanged = {
  ...pantryGuess,
  target: { ...pantryGuess.target, room: { room: 'utility-room', name: 'Utility room' } },
  checked: { by: MARA, at: '2026-12-05T10:22:00+01:00', answer: 'changed' },
} as const;

/* Where the move stands ------------------------------------------------------------------------------------------ */

const homeAssistant = {
  url: HA_URL,
  ha: HA_ID,
  through: 'Burrow HQ',
  since: '2026-12-05T10:13:00+01:00',
} as const;

/** Take over as it stands before anything is taken: control first, the rest waiting. */
const takeOverPlan = {
  control: { state: 'ready', since: null, by: null },
  rooms: {
    state: 'waiting',
    groups: [
      {
        group: 'whole-home',
        rooms: [],
        rules: [],
        automations: 2,
        scenes: 1,
        state: 'waiting',
        since: null,
        by: null,
        problem: null,
      },
      {
        group: 'living-room',
        rooms: [{ room: 'living-room', name: 'Living room' }],
        rules: [RULE_IDS.livingSun],
        automations: 1,
        scenes: 2,
        state: 'waiting',
        since: null,
        by: null,
        problem: null,
      },
      {
        group: 'hall',
        rooms: [{ room: 'hall', name: 'Hall' }],
        rules: [RULE_IDS.hallMotion],
        automations: 1,
        scenes: 0,
        state: 'waiting',
        since: null,
        by: null,
        problem: null,
      },
    ],
    quiet: [{ room: 'garden', name: 'Garden' }],
    stay: [
      { entity: 'automation.doorbell_message', name: 'Doorbell message' },
      { entity: 'scene.movie_night_hue', name: 'Movie night (Hue)' },
    ],
  },
  energy: { state: 'waiting', since: null, by: null, rule: RULE_IDS.energy, problem: null },
} as const;

/** Shadow on its seventh day: six good days in a row, nothing sent, two tries refused. */
export const MIGRATION_SHADOW = {
  state: 'shadow',
  step: null,
  started: { by: INES, at: '2026-12-05T10:12:00+01:00' },
  homeAssistant,
  shadow: {
    since: SHADOW_SINCE,
    by: INES,
    today: { matched: 99.4, toExplain: 1 },
    goodDays: 6,
    needs: 7,
    ready: null,
    keepListening: null,
    sent: 0,
    refused: {
      count: 2,
      latest: [
        { at: '2026-12-12T08:03:00+01:00', by: { who: 'person', name: TEO }, device: 'kitchen-ceiling' },
        {
          at: '2026-12-09T19:40:00+01:00',
          by: { who: 'screen', name: 'Kitchen screen' },
          device: 'kitchen-island',
        },
      ],
    },
    homeAssistant: { automations: 38, on: 36 },
  },
  takeOver: takeOverPlan,
  done: null,
} as const;

/** Control taken over by Mara, then the living room; the hall waits for a look, the energy manager for the rooms. */
const takingOver = {
  state: 'taking_over',
  step: null,
  started: MIGRATION_SHADOW.started,
  homeAssistant,
  shadow: null,
  takeOver: {
    control: { state: 'taken', since: CONTROL_SINCE, by: MARA },
    rooms: {
      ...takeOverPlan.rooms,
      state: 'ready',
      groups: [
        { ...takeOverPlan.rooms.groups[0], state: 'ready' },
        { ...takeOverPlan.rooms.groups[1], state: 'taken', since: NOW, by: MARA },
        {
          ...takeOverPlan.rooms.groups[2],
          state: 'needs_look',
          since: NOW,
          by: MARA,
          problem: { rule: RULE_IDS.hallMotion, entity: 'automation.hall_motion_light', why: 'unreachable' },
        },
      ],
    },
    energy: takeOverPlan.energy,
  },
  done: null,
} as const;

/** The 2.4 shadow week: each day with its match score. */
const shadowWeek = {
  ...CALLS_1['shadow.week'].output,
  days: CALLS_1['shadow.week'].output.days.map((day) =>
    day.state === 'clean'
      ? { ...day, matched: 100, readings: 41_230 }
      : day.state === 'today'
        ? { ...day, matched: 99.4, readings: 24_880 }
        : day,
  ),
};

/** One input and one answer for every call 2.4 brings. */
export const MIGRATION_CALL_EXAMPLES = {
  'ha.candidates': { input: {}, output: candidates },
  'ha.handOver': {
    input: { connection: HA_CONNECTIONS.burrowHq, box: BOX, home: 'Linden Lane' },
    output: {
      connection: { url: HA_URL, token: HA_TOKEN },
      tokenName: 'Whombat Home · Linden Lane',
      ha: HA_ID,
    },
  },
  migration: { input: {}, output: MIGRATION_SHADOW },
  'migration.set': {
    input: { do: 'take_over', what: { stage: 'room', group: 'living-room' } },
    output: takingOver,
  },
  'import.review': {
    input: { open: false, limit: 50 },
    output: {
      items: [pantryGuess, sensorGuess, bedroomsMerge],
      next: null,
      counts: { guesses: 2, merges: 1, notes: 0, open: 2 },
    },
  },
  'import.review.check': {
    input: { item: bedroomsMerge.item, answer: 'right' },
    output: bedroomsMerge,
  },
  'devices.place': {
    input: { device: 'kitchen-pantry', room: 'utility-room', item: pantryGuess.item },
    output: { device: 'kitchen-pantry', room: 'utility-room', item: pantryChanged },
  },
} as const;

/** What 2.4 adds to older calls' answers, which an asker below 2.4 never hears (`for-minor.ts`). */
/**
 * The card on Home: in Shadow on its seventh day as Ines (an admin) hears it, and taking over as Teo (a member) hears
 * it, without where the wizard was or the guesses.
 */
export const MIGRATION_CARDS = {
  shadowForAdmin: {
    state: 'shadow',
    step: null,
    guessesOpen: 2,
    shadow: { goodDays: 6, needs: 7, ready: false },
    takeOver: null,
  },
  takingOverForMember: {
    state: 'taking_over',
    step: null,
    guessesOpen: null,
    shadow: null,
    takeOver: { rooms: { taken: 3, of: 11 }, energy: false },
  },
} as const;

export const MIGRATION_OLDER_CALLS = {
  overview: {
    input: {},
    output: {
      ...CALLS_1.overview.output,
      pause: { paused: true, since: SHADOW_SINCE, by: INES, reason: 'shadow' },
      migration: MIGRATION_CARDS.shadowForAdmin,
    },
  },
  'shadow.week': { input: {}, output: shadowWeek },
  pause: { input: {}, output: { paused: true, since: SHADOW_SINCE, by: INES, reason: 'shadow' } },
  'pause.set': { input: { paused: true }, output: { paused: true, since: NOW, by: MARA, reason: 'owner' } },
  'import.preview': {
    input: CALLS_1['import.preview'].input,
    output: {
      ...CALLS_1['import.preview'].output,
      automations: {
        inHomeAssistant: { automations: 38, scenes: 11 },
        ownVersions: 4,
        sceneButtons: 9,
        stay: { automations: 34, scenes: 2 },
      },
    },
  },
} as const;

/** The live messages that changed in 2.4: control paused for Shadow, and the move took a step. */
export const MIGRATION_LIVE = {
  control: { kind: 'control', paused: true, since: SHADOW_SINCE, by: INES, reason: 'shadow' },
  changed: { kind: 'changed', what: ['migration', 'settings'] },
} as const;

/** The notice a Home box asks of each owner's and admin's link once Home is ready to take over. */
export const MIGRATION_NOTIFY = {
  t: 'box_ask',
  id: 'box-00000004',
  ask: 'notify',
  input: { what: 'take_over_ready', goodDays: 7, at: '2026-12-13T00:05:00+01:00' },
} as const;

/** Inputs every Home box at 2.4 refuses with `invalid_input`. */
export const MIGRATION_REFUSED = [
  {
    call: 'migration.set',
    input: { do: 'hand_back', what: { stage: 'control' } },
    why: 'control is handed back only with everything',
  },
  {
    call: 'migration.set',
    input: { do: 'take_over', what: { stage: 'room' } },
    why: 'a room is taken over by its group',
  },
  {
    call: 'migration.set',
    input: { do: 'take_over', what: { stage: 'everything' } },
    why: 'Take over goes one step at a time',
  },
  {
    call: 'migration.set',
    input: { do: 'shadow', reason: 'owner' },
    why: 'nothing rides along with a step',
  },
  { call: 'migration.set', input: { do: 'step', step: 'shadow' }, why: 'Shadow is no step of the wizard' },
  {
    call: 'import.review.check',
    input: { item: 'room:kitchen', answer: 'right' },
    why: 'an item is a guess, a merge or a note',
  },
  {
    call: 'import.review.check',
    input: { item: pantryGuess.item, answer: 'wrong' },
    why: 'a guess is right or changed',
  },
  {
    call: 'devices.place',
    input: { device: 'kitchen-pantry' },
    why: 'a device goes in a room, or in none with null',
  },
  {
    call: 'ha.handOver',
    input: { connection: HA_CONNECTIONS.burrowHq, box: BOX, token: HA_TOKEN },
    why: 'the Whombat mints the token; nobody hands it one',
  },
  {
    call: 'ha.handOver',
    input: { connection: 'homeassistant', box: BOX },
    why: 'a connection by its id on the Whombat',
  },
] as const;
