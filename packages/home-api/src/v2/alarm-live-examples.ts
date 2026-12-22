/**
 * Examples of Home API 2.59's alarm calls in the same made-up home as 2.34's (Heron Row, `alarm-examples.ts`): Lieke
 * walks the steps, nearly done; the release still stands before the last. Digests, challenges and codes are invented.
 */
import { ALARM_DIGESTS, ALARM_PEOPLE, HERON_BASE, HERON_SETUP } from './alarm-examples.js';
import type { AlarmLiveCallName } from './alarm-live.js';

const AT = '2026-12-18T19:30:00+01:00';
const [HOUSE, SHED] = HERON_SETUP.partitions;
const [FRONT, HALL, WINDOW, PANIC, SHED_DOOR] = HERON_SETUP.zones;

/**
 * The setup made ready for real: the lock and gate are the home's own (Home API 2.55), only named here; the hall's buzzer
 * sounds while people leave or come in; the hall tablet is shared; Joris hears of Lieke's or Femke's duress code.
 */
export const HERON_LIVE_SETUP = {
  ...HERON_SETUP,
  partitions: [
    { ...HOUSE, automationMayArm: ['armed_night'], remoteDisarm: true, disarmProof: 'away', panic: 'silent' },
    SHED,
  ],
  zones: [
    FRONT,
    HALL,
    {
      ...WINDOW,
      tamper: { deviceId: 'living-window', valueId: 'living-window.tamper', activeWhen: ['tampered'] },
    },
    PANIC,
    SHED_DOOR,
  ],
  access: [],
  grants: HERON_SETUP.grants.map((g) => ({ ...g, access: [] })),
  doors: [
    { device: 'front-lock', partition: 'house', armRequiresSecured: true },
    { device: 'drive-gate', partition: 'house', armRequiresSecured: false },
  ],
  sounders: [
    {
      id: 'hall_buzzer',
      name: 'Hall buzzer',
      output: { deviceId: 'hall-buzzer', valueId: 'hall-buzzer.on' },
      partitions: ['house'],
      sounds: ['exit', 'entry'],
    },
  ],
  shared: ['hw_halltabletaaaaaa'],
  duressTo: [ALARM_PEOPLE.joris],
} as const;

/** Lieke on her own phone at home, live: the entry delay runs after the front door opened. */
export const HERON_LIVE_STATUS = {
  ...HERON_BASE,
  revision: 1_204,
  setupRevision: 6,
  operation: 'live',
  outputs: 'connected',
  checked: AT,
  partitions: [
    {
      ...HERON_BASE.partitions[0],
      phase: 'entry',
      mode: 'armed_away',
      since: AT,
      deadline: '2026-12-18T19:30:30+01:00',
      remoteDisarm: true,
      proof: 'none',
      panic: 'silent',
      blocking: [],
    },
    { ...HERON_BASE.partitions[1], proof: 'none', panic: 'off' },
  ],
  zones: HERON_BASE.zones.map((z) => ({
    ...z,
    now: z.id === 'front_door' ? 'active' : 'clear',
    heard: AT,
    confirmed: true,
    battery: 'ok',
    fit: z.id === 'hall_motion' ? 'basic' : 'strong',
    fitWhy: z.id === 'hall_motion' ? ['no_tamper'] : [],
  })),
  access: [],
  latches: [],
  you: { arm: ['house', 'shed'], disarm: ['house', 'shed'], access: [] },
  needed: [],
  mine: { code: true, shared: false },
  reach: { link: true, people: 2, of: 2 },
  gaps: {
    digest: ALARM_DIGESTS.next,
    engine: 'local-alarm/2',
    missing: [],
    walkTestPending: [],
    peopleGone: [],
  },
} as const;

/** The steps on Friday evening: everything the home can do is done, and this release still drives nothing. */
export const HERON_CHECKS = {
  status: 'checks',
  revision: 6,
  digest: ALARM_DIGESTS.next,
  operation: 'shadow',
  engine: 'local-alarm/2',
  setup: {
    state: 'done',
    findings: [{ code: 'no_tamper', item: { kind: 'zone', id: 'hall_motion' }, person: null }],
  },
  walk: {
    state: 'todo',
    until: '2026-12-18T20:25:00+01:00',
    zones: [
      {
        id: 'front_door',
        active: '2026-12-18T19:26:02+01:00',
        clear: '2026-12-18T19:26:09+01:00',
        tamper: 'todo',
      },
      {
        id: 'hall_motion',
        active: '2026-12-18T19:26:15+01:00',
        clear: '2026-12-18T19:26:45+01:00',
        tamper: 'none',
      },
      { id: 'living_window', active: '2026-12-18T19:27:30+01:00', clear: null, tamper: 'seen' },
      { id: 'panic_button', active: null, clear: null, tamper: 'none' },
      { id: 'shed_door', active: null, clear: null, tamper: 'none' },
    ],
  },
  alerts: {
    state: 'todo',
    sentAt: '2026-12-18T19:20:00+01:00',
    people: [
      { person: ALARM_PEOPLE.lieke, opened: '2026-12-18T19:20:11+01:00', reach: 'yes' },
      { person: ALARM_PEOPLE.joris, opened: null, reach: 'yes' },
    ],
  },
  handback: {
    state: 'done',
    before: 'none',
    since: null,
    at: '2026-12-18T19:15:00+01:00',
  },
  sirens: { state: 'blocked', sirens: [{ id: 'hall_siren', heardAt: null }] },
  review: { state: 'todo', by: 'release', reviewer: null, at: null },
  release: { state: 'blocked' },
  enable: { state: 'blocked', at: null },
} as const;

export const ALARM_LIVE_CALL_EXAMPLES = {
  'alarm.proof': {
    input: { for: { what: 'disarm', partition: 'house', revision: 1_204 } },
    output: { status: 'no_passkey' },
  },
  'alarm.panic': {
    input: { request: 'panic-20261218-1', partition: 'house', silent: true },
    output: { status: 'withheld' },
  },
  'alarm.codes': {
    input: {},
    output: {
      code: true,
      duress: false,
      people: [
        { person: ALARM_PEOPLE.lieke, code: true },
        { person: ALARM_PEOPLE.joris, code: false },
      ],
    },
  },
  'alarm.codes.set': {
    input: { do: 'mine', code: '111111' },
    output: { status: 'refused', why: 'weak' },
  },
  'alarm.checks': { input: {}, output: HERON_CHECKS },
  'alarm.evidence': {
    input: { do: 'siren', siren: 'hall_siren', revision: 6, digest: ALARM_DIGESTS.next },
    output: { status: 'refused', why: 'release', revision: 6 },
  },
  'alarm.live': {
    input: {
      revision: 6,
      digest: ALARM_DIGESTS.next,
      agreed: ['not_certified', 'needs_power_and_internet', 'warnings_read', 'old_alarm'],
    },
    output: { status: 'refused', why: 'release', revision: 6 },
  },
  'alarm.sensors': {
    input: {},
    output: {
      status: 'sensors',
      sensors: [
        {
          deviceId: 'front-door',
          valueId: 'front-door.open',
          name: 'Front door',
          roomName: 'Hall',
          sense: 'open',
          tamper: { deviceId: 'front-door', valueId: 'front-door.tamper', activeWhen: ['tampered'] },
          supervisionS: 14_400,
          fit: 'strong',
          why: [],
        },
        {
          deviceId: 'porch-camera',
          valueId: 'porch-camera.motion',
          name: 'Porch camera',
          roomName: null,
          sense: 'on',
          tamper: null,
          supervisionS: null,
          fit: null,
          why: ['open_network'],
        },
        {
          deviceId: 'study-window',
          valueId: 'study-window.open',
          name: 'Study window',
          roomName: 'Study',
          sense: 'open',
          tamper: null,
          supervisionS: 3_600,
          fit: 'basic',
          why: ['open_bus', 'no_tamper'],
        },
      ],
      more: false,
    },
  },
  'alarm.log': {
    input: { limit: 20 },
    output: {
      rows: [
        {
          at: '2026-12-18T07:58:12+01:00',
          what: 'disarmed',
          partition: 'house',
          item: null,
          by: 'code',
          person: ALARM_PEOPLE.femke,
          why: null,
          until: null,
        },
        {
          at: '2026-12-18T03:12:40+01:00',
          what: 'home_off',
          partition: null,
          item: null,
          by: 'alarm',
          person: null,
          why: null,
          until: '2026-12-18T03:14:55+01:00',
        },
      ],
      more: false,
    },
  },
} as const satisfies { [N in AlarmLiveCallName]: { input: unknown; output: unknown } };
