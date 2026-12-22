/** Examples of the calls for gates, garage doors and locks (`access.ts`, 2.55), in the made-up home (Linden Lane). */

const MARA = 'hp_maraokaforaaaaaa';
const TEO = 'hp_teolindqvistaaaa';
const rev = 7;

/** A gate on one button with a contact at the closed end and a light beam, closed since the morning. */
export const DRIVEWAY_GATE = {
  device: 'driveway-gate',
  name: 'Driveway gate',
  room: 'garden',
  roomName: 'Garden',
  kind: 'gate',
  state: 'closed',
  since: '2026-12-10T08:12:40+01:00',
  basis: 'contact',
  openPercent: null,
  door: null,
  beam: 'clear',
  battery: null,
  problem: null,
  moving: null,
  last: {
    at: '2026-12-10T08:12:40+01:00',
    what: 'closed',
    by: { who: 'auto_close' },
    away: false,
    how: null,
    why: null,
  },
  closesAt: null,
  live: true,
  ready: true,
  actions: [{ action: 'open', confirm: true, blocked: null }],
} as const;

/** The same gate a moment after Teo asked to open it. */
export const DRIVEWAY_GATE_OPENING = {
  ...DRIVEWAY_GATE,
  state: 'opening',
  since: '2026-12-10T19:30:02+01:00',
  moving: { action: 'open', by: { who: 'you' }, until: '2026-12-10T19:30:24+01:00' },
  actions: [
    { action: 'press', confirm: true, blocked: null },
    { action: 'close', confirm: false, blocked: 'moving' },
  ],
} as const;

/** A front door's lock with its own radio and a door contact. */
export const FRONT_DOOR = {
  device: 'front-door',
  name: 'Front door',
  room: 'hall',
  roomName: 'Hall',
  kind: 'lock',
  state: 'locked',
  since: '2026-12-10T17:02:11+01:00',
  basis: 'lock',
  openPercent: null,
  door: 'closed',
  beam: null,
  battery: 71,
  problem: null,
  moving: null,
  last: {
    at: '2026-12-10T17:02:11+01:00',
    what: 'locked',
    by: { who: 'by_hand' },
    away: false,
    how: 'key',
    why: null,
  },
  closesAt: null,
  live: true,
  ready: true,
  actions: [{ action: 'unlock', confirm: false, blocked: 'no_right' }],
} as const;

const setup = {
  name: 'Driveway gate',
  room: 'garden',
  kind: 'gate',
  drive: { by: 'toggle', output: 'gate-relay.on', pulse: 500 },
  closed: { value: 'gate-closed.open', when: false },
  opened: { value: 'gate-end.open', when: false },
  door: null,
  beam: { value: 'gate-beam.on', when: true },
  travelSeconds: 22,
  confirm: 'always',
  closing: 'everyone',
  automationsMayClose: true,
  autoCloseSeconds: 300,
  tell: { afterMinutes: 10, to: { people: [MARA] } },
  lang: 'en',
} as const;

const rights = {
  status: 'rights',
  device: 'driveway-gate',
  revision: rev,
  people: [
    { person: MARA, name: 'Mara', role: 'owner', right: { from: 'anywhere', until: null }, ended: null },
    {
      person: TEO,
      name: 'Teo',
      role: 'member',
      right: { from: 'home', until: '2026-12-24T19:30:00+01:00' },
      ended: null,
    },
  ],
  screens: [
    { screen: 'kitchen-wall', name: 'Kitchen', right: { open: 'unlocked', close: true }, canHold: true },
  ],
} as const;

const test = '6f0c1a52-6c1f-4b7e-9a35-0d9b5b0f4c11';

export const ACCESS_EXAMPLES = {
  access: {
    input: {},
    output: {
      at: '2026-12-10T19:30:00+01:00',
      clock: 'trusted',
      points: [DRIVEWAY_GATE, FRONT_DOOR],
      setup: false,
    },
  },
  'access.act': {
    input: { device: 'driveway-gate', action: 'open', seen: 'closed', request: 'press-4f1c20aa' },
    output: {
      status: 'confirm',
      request: 'press-4f1c20aa',
      point: DRIVEWAY_GATE,
      review: '2b1d7a0e-52a4-4c0a-8a0b-6b3f6f1f7a10',
      next: 'home-9d2e7710',
      at: '2026-12-10T19:30:00+01:00',
      expires: '2026-12-10T19:30:30+01:00',
      warnings: ['opens'],
    },
  },
  'access.history': {
    input: { device: 'driveway-gate' },
    output: {
      device: 'driveway-gate',
      events: [
        {
          at: '2026-12-10T08:12:40+01:00',
          what: 'closed',
          by: { who: 'auto_close' },
          away: false,
          how: null,
          why: null,
        },
        {
          at: '2026-12-10T08:07:20+01:00',
          what: 'opened',
          by: { who: 'someone' },
          away: false,
          how: null,
          why: null,
        },
      ],
      next: null,
    },
  },
  'access.setup': {
    input: {},
    output: {
      status: 'setup',
      revision: rev,
      drives: { gates: true, locks: false },
      points: [
        {
          device: 'driveway-gate',
          setup,
          live: true,
          ready: true,
          needs: null,
          automations: [
            {
              rule: 'hr_livingsunaaaaaaa',
              name: 'Gate open for school',
              days: [1, 2, 3, 4, 5],
              from: '07:15',
              to: '08:30',
              holds: true,
            },
          ],
        },
      ],
      suggestions: [
        {
          id: 'as_0b7e44c19a2f5d63',
          from: 'home_assistant',
          name: 'Garage door',
          room: null,
          kind: 'garage',
          drive: null,
          closed: { value: 'garage-contact.open', when: false },
          opened: null,
          door: null,
          beam: null,
        },
      ],
    },
  },
  'access.setup.save': {
    input: { revision: rev, device: null, setup, check: false },
    output: { status: 'saved', revision: rev + 1, device: 'driveway-gate', ready: false },
  },
  'access.setup.test': {
    input: { step: 'press', test, action: 'open', request: 'test-press-01' },
    output: {
      status: 'testing',
      test,
      device: 'driveway-gate',
      until: '2026-12-10T19:40:00+01:00',
      state: 'opening',
      senses: [
        { at: 'closed', says: false, seen: { yes: true, no: true } },
        { at: 'opened', says: false, seen: { yes: false, no: true } },
        { at: 'beam', says: false, seen: { yes: true, no: true } },
      ],
      presses: [{ action: 'open', state: 'waiting', seconds: null }],
      needs: [
        { need: 'see', at: 'opened', says: true },
        { need: 'press', action: 'close' },
      ],
      may: [],
      travelSeconds: null,
    },
  },
  'access.setup.remove': {
    input: { revision: rev, device: 'driveway-gate' },
    output: { status: 'removed', revision: rev + 1 },
  },
  'access.rights': { input: { device: 'driveway-gate' }, output: rights },
  'access.rights.set': {
    input: {
      revision: rev - 1,
      device: 'driveway-gate',
      set: { who: 'person', person: TEO, right: { from: 'home', days: 14 } },
    },
    output: rights,
  },
  'access.automation.set': {
    input: {
      revision: rev,
      device: 'driveway-gate',
      rule: 'hr_livingsunaaaaaaa',
      reviewed: '0123456789abcdef0123456789abcdef',
      window: { days: [1, 2, 3, 4, 5], from: '07:15', to: '08:30' },
    },
    output: {
      status: 'set',
      revision: rev + 1,
      automations: [
        {
          rule: 'hr_livingsunaaaaaaa',
          name: 'Gate open for school',
          days: [1, 2, 3, 4, 5],
          from: '07:15',
          to: '08:30',
          holds: true,
        },
      ],
    },
  },
} as const;

/** Teo confirmed the press above: sent, and on its way. */
export const ACCESS_SENT = {
  status: 'sent',
  request: 'home-9d2e7710',
  point: DRIVEWAY_GATE_OPENING,
  outcome: 'moving',
  at: '2026-12-10T19:30:02+01:00',
  again: false,
} as const;
/** Refused: Ines holds no right to it. Nothing was sent. */
export const ACCESS_REFUSED = {
  status: 'refused',
  request: 'press-77aa01bc',
  point: { ...DRIVEWAY_GATE, actions: [{ action: 'open', confirm: false, blocked: 'no_right' }] },
  why: 'no_right',
  until: null,
} as const;
/** The driver was lost after the send: it may have acted. */
export const ACCESS_UNCERTAIN = {
  status: 'uncertain',
  request: 'home-9d2e7710',
  point: {
    ...DRIVEWAY_GATE,
    actions: [{ action: 'open', confirm: false, blocked: 'waiting' }],
  },
  at: '2026-12-10T19:30:06+01:00',
} as const;
