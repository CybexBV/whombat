/**
 * Examples of Home API 2.34 in a made-up home (Heron Row, invented). The house has a front door, a hall motion sensor,
 * a living room window and a panic button; the shed has its door. One hall siren belongs to both. The front door lock
 * must be locked to arm the house; the drive gate has a photocell. Lieke, the owner, may arm, disarm and release
 * everything; Joris (an admin) may arm and disarm the house and unlock the front door; Femke (a member) may arm the
 * house and open the drive gate, and disarm nothing. The alarm rehearses in shadow: its outputs are disconnected.
 * Digests and tokens are invented. `examples.ts` puts these with the rest.
 */
import type { AlarmLiveCallName } from './alarm-live.js';
import type { HomeCallName } from './calls.js';

const AT = '2026-12-17T21:40:00+01:00';

export const ALARM_PEOPLE = {
  lieke: 'hp_liekebosmanaaaaa',
  joris: 'hp_jorisdekkeraaaaa',
  femke: 'hp_femkevandamaaaaa',
} as const;

export const ALARM_DIGESTS = {
  saved: 'd3b27468298a4be19aef84323cf6e9a39ae2e6b4fad7610493d4ca0597cf7c70',
  previous: '7681f2db3f91e158610c5b8e178aa1d310f220a65c3170a590e7766491e1685c',
  next: '1c19c8198f46818e4c8ccd344a8ad96d1b695d2dc0f4bbb37cabb381b95cc433',
} as const;
export const ALARM_CONFIRM = '953fad7826115578177516ef36b4ad1174fb5f59c765d5dc0f4992ef36ec5781';

const delays = (exitS: number, entryS: number, sirenS: number) => ({ exitS, entryS, sirenS }) as const;

/** The setup as Lieke saved it (revision 4). */
export const HERON_SETUP = {
  partitions: [
    {
      id: 'house',
      name: 'House',
      modes: ['armed_away', 'armed_home', 'armed_night'],
      delays: {
        armed_away: delays(60, 30, 180),
        armed_home: delays(30, 30, 120),
        armed_night: delays(0, 15, 120),
      },
      afterTrigger: 'rearm',
      maxBypass: 1,
      swingerLimit: 3,
      notify: { roles: ['owner', 'admin'], minRole: 'admin' },
      automationMayArm: [],
      screenMayArm: false,
      remoteDisarm: false,
    },
    {
      id: 'shed',
      name: 'Shed',
      modes: ['armed_away'],
      delays: { armed_away: delays(30, 0, 0) },
      afterTrigger: 'disarm',
      maxBypass: 0,
      swingerLimit: 1,
      notify: { roles: ['owner'], minRole: 'member' },
      automationMayArm: [],
      screenMayArm: false,
      remoteDisarm: true,
    },
  ],
  zones: [
    {
      id: 'front_door',
      name: 'Front door',
      partition: 'house',
      type: 'entry_exit',
      modes: ['armed_away', 'armed_home', 'armed_night'],
      input: { deviceId: 'front-door-contact', valueId: 'front-door-contact.open', sense: 'open' },
      tamper: { deviceId: 'front-door-contact', valueId: 'front-door-contact.tamper' },
      bypassable: false,
      supervisionS: 3_600,
    },
    {
      id: 'hall_motion',
      name: 'Hall',
      partition: 'house',
      type: 'follower',
      modes: ['armed_away'],
      input: { deviceId: 'hall-motion', valueId: 'hall-motion.presence', sense: 'presence' },
      tamper: null,
      bypassable: false,
      supervisionS: null,
    },
    {
      id: 'living_window',
      name: 'Living room window',
      partition: 'house',
      type: 'instant',
      modes: ['armed_away', 'armed_home', 'armed_night'],
      input: { deviceId: 'living-window', valueId: 'living-window.open', sense: 'open' },
      tamper: null,
      bypassable: true,
      supervisionS: 3_600,
    },
    {
      id: 'panic_button',
      name: 'Panic button',
      partition: 'house',
      type: 'day24',
      modes: [],
      input: { deviceId: 'panic-button', valueId: 'panic-button.pressed', sense: 'on' },
      tamper: null,
      bypassable: false,
      supervisionS: 86_400,
    },
    {
      id: 'shed_door',
      name: 'Shed door',
      partition: 'shed',
      type: 'instant',
      modes: ['armed_away'],
      input: { deviceId: 'shed-door', valueId: 'shed-door.open', sense: 'open' },
      tamper: null,
      bypassable: false,
      supervisionS: 3_600,
    },
  ],
  sirens: [
    {
      id: 'hall_siren',
      name: 'Hall siren',
      output: { deviceId: 'hall-siren', valueId: 'hall-siren.on' },
      partitions: ['house', 'shed'],
    },
  ],
  access: [
    {
      id: 'front_lock',
      name: 'Front door lock',
      kind: 'lock',
      output: { deviceId: 'front-lock', valueId: 'front-lock.bolt' },
      release: { kind: 'switch', on: false },
      secure: { kind: 'switch', on: true },
      feedback: {
        deviceId: 'front-lock',
        valueId: 'front-lock.state',
        sense: 'state',
        securedWhen: 'locked',
        maxAgeS: 120,
      },
      obstruction: null,
      partition: 'house',
      armRequiresSecured: true,
      remoteRelease: false,
      automationMaySecure: false,
    },
    {
      id: 'drive_gate',
      name: 'Drive gate',
      kind: 'gate',
      output: { deviceId: 'drive-gate', valueId: 'drive-gate.position' },
      release: { kind: 'position', percent: 0 },
      secure: { kind: 'position', percent: 100 },
      feedback: {
        deviceId: 'drive-gate',
        valueId: 'drive-gate.open',
        sense: 'open',
        securedWhen: false,
        maxAgeS: 60,
      },
      obstruction: { deviceId: 'drive-gate-beam', valueId: 'drive-gate-beam.blocked', sense: 'on' },
      partition: null,
      armRequiresSecured: false,
      remoteRelease: false,
      automationMaySecure: false,
    },
  ],
  grants: [
    {
      person: ALARM_PEOPLE.lieke,
      arm: ['house', 'shed'],
      disarm: ['house', 'shed'],
      access: ['front_lock', 'drive_gate'],
    },
    { person: ALARM_PEOPLE.joris, arm: ['house'], disarm: ['house'], access: ['front_lock'] },
    { person: ALARM_PEOPLE.femke, arm: ['house'], disarm: [], access: ['drive_gate'] },
  ],
} as const;

/** The same setup with Femke also allowed to disarm the house: Lieke's next draft. */
export const HERON_NEXT_SETUP = {
  ...HERON_SETUP,
  grants: [
    HERON_SETUP.grants[0],
    HERON_SETUP.grants[1],
    { person: ALARM_PEOPLE.femke, arm: ['house'], disarm: ['house'], access: ['drive_gate'] },
  ],
} as const;

/**
 * The Home box's one view of the alarm at 21:40, in shadow: the house disarmed with its living room window open and an
 * unacknowledged trouble latch on the hall sensor, the shed armed away. `alarmStatusFor` makes each person's copy.
 */
export const HERON_BASE = {
  status: 'alarm',
  revision: 812,
  setupRevision: 4,
  operation: 'shadow',
  outputs: 'disconnected',
  fault: null,
  fenced: false,
  checked: AT,
  partitions: [
    {
      id: 'house',
      name: 'House',
      modes: ['armed_away', 'armed_home', 'armed_night'],
      phase: 'disarmed',
      mode: null,
      since: '2026-12-17T18:02:11+01:00',
      deadline: null,
      sirenUntil: null,
      audible: false,
      bypassed: [],
      maxBypass: 1,
      remoteDisarm: false,
      blocking: [{ kind: 'zone', id: 'living_window', problem: 'open', tamper: false }],
      lockedUntil: null,
    },
    {
      id: 'shed',
      name: 'Shed',
      modes: ['armed_away'],
      phase: 'armed',
      mode: 'armed_away',
      since: '2026-12-17T08:15:40+01:00',
      deadline: null,
      sirenUntil: null,
      audible: false,
      bypassed: [],
      maxBypass: 0,
      remoteDisarm: true,
      blocking: [],
      lockedUntil: null,
    },
  ],
  zones: HERON_SETUP.zones.map((z) => ({
    id: z.id,
    name: z.name,
    partition: z.partition,
    type: z.type,
    modes: z.modes,
    bypassable: z.bypassable,
  })),
  sirens: [{ id: 'hall_siren', name: 'Hall siren', partitions: ['house', 'shed'], told: false }],
  access: [
    {
      id: 'front_lock',
      name: 'Front door lock',
      kind: 'lock',
      partition: 'house',
      armRequiresSecured: true,
      remoteRelease: false,
      secured: 'secured',
      lockedUntil: null,
    },
    {
      id: 'drive_gate',
      name: 'Drive gate',
      kind: 'gate',
      partition: null,
      armRequiresSecured: false,
      remoteRelease: false,
      secured: 'not_secured',
      lockedUntil: null,
    },
  ],
  latches: [
    {
      id: 3,
      partition: 'house',
      kind: 'trouble',
      items: [{ kind: 'zone', id: 'hall_motion' }],
      openedAt: '2026-12-17T20:55:02+01:00',
      updatedAt: '2026-12-17T20:55:02+01:00',
      count: 1,
      acknowledgedAt: null,
    },
  ],
  gaps: {
    digest: ALARM_DIGESTS.saved,
    engine: 'local-alarm/1',
    missing: [
      'security_review',
      'handback_rehearsal',
      'walk_test',
      'owner_enable',
      'release_not_cleared',
      'outputs_disconnected',
    ],
    walkTestPending: ['panic_button', 'shed_door'],
    peopleGone: [],
  },
} as const;

/** What Lieke hears: her own grants, what needs doing (hers to do) and the gaps. */
export const HERON_LIEKE_STATUS = {
  ...HERON_BASE,
  you: { arm: ['house', 'shed'], disarm: ['house', 'shed'], access: ['front_lock', 'drive_gate'] },
  needed: [
    { need: 'acknowledge', partition: 'house', latches: [3], you: true },
    { need: 'walk_test', zones: ['panic_button', 'shed_door'] },
  ],
} as const;

/** What Femke hears: the same alarm, her own grants, an acknowledgement someone else must give, and no gaps. */
export const HERON_FEMKE_STATUS = {
  ...HERON_BASE,
  you: { arm: ['house'], disarm: [], access: ['drive_gate'] },
  needed: [{ need: 'acknowledge', partition: 'house', latches: [3], you: false }],
  gaps: null,
} as const;

export const ALARM_CALL_EXAMPLES = {
  alarm: { input: {}, output: HERON_LIEKE_STATUS },
  'alarm.arm': {
    input: { revision: 812, partition: 'house', mode: 'armed_night', bypass: ['living_window'] },
    output: { status: 'done', revision: 813 },
  },
  'alarm.disarm': {
    input: { revision: 813, partition: 'shed' },
    output: { status: 'done', revision: 814 },
  },
  'alarm.acknowledge': {
    input: { revision: 814, partition: 'house' },
    output: { status: 'done', revision: 815 },
  },
  'alarm.reset': {
    input: { revision: 815, partition: 'house' },
    output: {
      status: 'refused',
      why: 'disarm_first',
      items: [],
      revision: 815,
    },
  },
  'alarm.access.release': {
    input: { revision: 815, access: 'drive_gate' },
    output: { status: 'refused', why: 'nothing_to_do', items: [], revision: 815 },
  },
  'alarm.access.secure': {
    input: { revision: 815, access: 'drive_gate' },
    output: { status: 'withheld', revision: 816 },
  },
  'alarm.setup': {
    input: {},
    output: {
      status: 'setup',
      revision: 4,
      setup: HERON_SETUP,
      digest: ALARM_DIGESTS.saved,
      operation: 'shadow',
      savedAt: '2026-12-16T19:12:00+01:00',
      undo: { to: 'previous', revision: 3, digest: ALARM_DIGESTS.previous },
    },
  },
  'alarm.setup.preview': {
    input: { from: 'draft', revision: 4, setup: HERON_NEXT_SETUP },
    output: {
      status: 'preview',
      revision: 4,
      change: 'save',
      ready: true,
      digest: ALARM_DIGESTS.next,
      issues: [],
      notes: [{ path: 'zones[3].input', code: 'no_reading' }],
      owns: [
        { kind: 'siren', id: 'hall_siren', valueId: 'hall-siren.on' },
        { kind: 'access', id: 'front_lock', valueId: 'front-lock.bolt' },
        { kind: 'access', id: 'drive_gate', valueId: 'drive-gate.position' },
      ],
      frees: [],
      grants: [
        {
          person: ALARM_PEOPLE.femke,
          gains: { arm: [], disarm: ['house'], access: [] },
          loses: { arm: [], disarm: [], access: [] },
        },
      ],
      clears: { latches: 1, lockouts: 0, evidence: true },
      armed: [],
      confirm: ALARM_CONFIRM,
      expires: '2026-12-17T22:05:00+01:00',
    },
  },
  'alarm.setup.save': {
    input: { revision: 4, confirm: ALARM_CONFIRM },
    output: { status: 'saved', change: 'save', revision: 5, digest: ALARM_DIGESTS.next, operation: 'off' },
  },
  'alarm.operation': {
    input: { revision: 5, digest: ALARM_DIGESTS.next, operation: 'shadow' },
    output: { status: 'set', revision: 5, operation: 'shadow' },
  },
} as const satisfies {
  [N in Exclude<Extract<HomeCallName, `alarm${string}`>, AlarmLiveCallName>]: {
    input: unknown;
    output: unknown;
  };
};

const draft = (setup: unknown) => ({ from: 'draft', revision: 4, setup });
const part = (over: object) => ({ ...HERON_SETUP.partitions[0], ...over });
const zone = (index: number, over: object) => ({ ...HERON_SETUP.zones[index], ...over });
const access = (index: number, over: object) => ({ ...HERON_SETUP.access[index], ...over });

/** Inputs the Home box refuses before anything else (`invalid_input`). */
export const ALARM_REFUSED = [
  { call: 'alarm', input: { person: ALARM_PEOPLE.lieke }, why: 'each person reads for themselves' },
  {
    call: 'alarm.arm',
    input: { partition: 'house', mode: 'armed_home', bypass: [] },
    why: 'names the revision seen',
  },
  {
    call: 'alarm.arm',
    input: { revision: 812, partition: 'house', mode: 'armed_custom_bypass', bypass: [] },
    why: 'bypass is chosen when arming, never a mode',
  },
  {
    call: 'alarm.arm',
    input: {
      revision: 812,
      partition: 'house',
      mode: 'armed_home',
      bypass: ['living_window', 'living_window'],
    },
    why: 'each zone once',
  },
  {
    call: 'alarm.disarm',
    input: { revision: 813, partition: 'shed', alert: 'na_shedintrusionaa' },
    why: 'an answer to an alert grants nothing',
  },
  {
    call: 'alarm.disarm',
    input: { revision: 813, partition: 'shed', person: ALARM_PEOPLE.joris },
    why: 'nobody asks on someone else’s behalf',
  },
  {
    call: 'alarm.disarm',
    input: { revision: 813, partition: 'Shed' },
    why: 'the partition’s id, not its name',
  },
  {
    call: 'alarm.access.release',
    input: { revision: 815, access: 'front_lock', role: 'owner' },
    why: 'the role is the box’s own, never the input’s',
  },
  {
    call: 'alarm.access.release',
    input: { revision: 815, access: 'front_lock', code: '1234' },
    why: 'no code: grants are the owner’s choice',
  },
  {
    call: 'alarm.reset',
    input: { revision: 815, partition: 'house', reply: 'acknowledge' },
    why: 'an answer to an alert grants nothing',
  },
  {
    call: 'alarm.setup.preview',
    input: draft({ ...HERON_SETUP, partitions: [part({ screenMayArm: true }), HERON_SETUP.partitions[1]] }),
    why: 'no shared screen arms in 2.34',
  },
  {
    call: 'alarm.setup.preview',
    input: draft({
      ...HERON_SETUP,
      partitions: [part({ automationMayArm: ['armed_vacation'] }), HERON_SETUP.partitions[1]],
    }),
    why: 'routines arm only in modes the partition has',
  },
  {
    call: 'alarm.setup.preview',
    input: draft({
      ...HERON_SETUP,
      access: [access(0, { automationMaySecure: true }), HERON_SETUP.access[1]],
    }),
    why: 'no rule locks in 2.34',
  },
  {
    call: 'alarm.setup.preview',
    input: draft({
      ...HERON_SETUP,
      partitions: [part({ delays: { ...HERON_SETUP.partitions[0].delays, armed_home: delays(30, 30, 20) } })],
    }),
    why: 'a siren time is 0 or 30 to 900 seconds',
  },
  {
    call: 'alarm.setup.preview',
    input: draft({
      ...HERON_SETUP,
      zones: [zone(0, {}), zone(1, {}), zone(2, {}), zone(3, { bypassable: true }), zone(4, {})],
    }),
    why: 'a 24-hour zone is never bypassed',
  },
  {
    call: 'alarm.setup.preview',
    input: draft({ ...HERON_SETUP, access: [HERON_SETUP.access[0], access(1, { obstruction: null })] }),
    why: 'a gate needs its photocell',
  },
  {
    call: 'alarm.setup.preview',
    input: draft({
      ...HERON_SETUP,
      grants: [{ person: ALARM_PEOPLE.femke, arm: ['garage'], disarm: [], access: [] }],
    }),
    why: 'a grant names a partition of the setup',
  },
  {
    call: 'alarm.setup.preview',
    input: draft({
      ...HERON_SETUP,
      sirens: [{ ...HERON_SETUP.sirens[0], output: { deviceId: 'shed-door', valueId: 'shed-door.open' } }],
    }),
    why: 'one physical value has one role',
  },
  {
    call: 'alarm.setup.preview',
    input: draft({ ...HERON_SETUP, sirens: [{ ...HERON_SETUP.sirens[0], id: 'house' }] }),
    why: 'every id once in the whole setup',
  },
  {
    call: 'alarm.setup.preview',
    input: draft({ ...HERON_SETUP, partitions: [part({ code: '1234' }), HERON_SETUP.partitions[1]] }),
    why: 'no code',
  },
  {
    call: 'alarm.setup.save',
    input: { revision: 4 },
    why: 'names the preview’s token',
  },
  {
    call: 'alarm.operation',
    input: { revision: 5, digest: ALARM_DIGESTS.next, operation: 'live' },
    why: 'no live operation in 2.34',
  },
] as const satisfies readonly { call: HomeCallName; input: unknown; why: string }[];
