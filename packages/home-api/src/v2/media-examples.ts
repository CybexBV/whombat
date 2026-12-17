/**
 * Examples of Home API 2.35 in a made-up home (Juniper Court, invented). The operator approved a TV and a speaker in
 * the den, a projector and its motorized screen in the attic, and a private speaker in the study. Ivo, the owner, asks
 * the den speaker for the radio; a routine starts film night in the attic with the owner's media grant; the study
 * speaker never appears on the hall's shared screen. Ivo keeps one online account for the kitchen appliances, which
 * isn't signed in because a Home box of 2.35 offers no sign-in, and reviews Bring in's maintenance jobs: a nightly
 * history purge and a weekly backup Home makes unnecessary or covers, and a shell command that stays. Every name, key,
 * reference and time is invented. `examples.ts` puts these with the rest.
 */
import type { HomeCallName } from './calls.js';

const AT = '2026-12-17T20:15:00+01:00';
const EARLIER = '2026-12-17T20:14:40+01:00';
const GRANTED = '2026-12-10T09:00:00+01:00';

export const MEDIA_KEYS = {
  denTv: 'den-tv',
  denSpeaker: 'den-speaker',
  atticProjector: 'attic-projector',
  atticScreen: 'attic-screen',
  studySpeaker: 'study-speaker',
  denGroup: 'den-and-kitchen',
  kitchenSpeaker: 'kitchen-speaker',
} as const;
export const MEDIA_REFS = {
  filmNight: 'hr_filmnightatticaa',
  review: '4c1f0a9e2b7d6c5e8f3a1b0c9d8e7f6a',
  newReview: '9a8b7c6d5e4f3a2b1c0d9e8f7a6b5c4d',
  online: '0f1e2d3c4b5a69788796a5b4c3d2e1f0',
  onlineAfter: '1a2b3c4d5e6f708192a3b4c5d6e7f809',
  kitchen: 'oa_3f9a1c7e5b2d4a60',
  dishwasher: 'oap_8c2e6a4f1d3b5079',
  oven: 'oap_5b7d9f1e3a2c4068',
  purge: 'lo_nightlypurgeaaaa',
  backup: 'lo_weeklybackupaaaa',
  shell: 'lp_shellcleanupaaaa',
} as const;

const DEN_SPEAKER = {
  player: MEDIA_KEYS.denSpeaker,
  device: 'den-speaker',
  name: 'Den speaker',
  room: 'den',
  kind: 'media_player',
  via: 'heos',
  private: false,
  availability: 'online',
  fresh: true,
  observed: EARLIER,
  power: 'on',
  playback: 'playing',
  appliance: 'ready',
  volume: 25,
  muted: false,
  source: null,
  radio: 'jazz-fm',
  screen: null,
  group: MEDIA_KEYS.denGroup,
  lampHours: null,
  faults: [],
  manual: null,
  last: {
    by: 'person',
    act: 'tune_radio',
    outcome: 'confirmed',
    uncertain: false,
    why: null,
    at: EARLIER,
  },
  may: {
    permission: 'allowed',
    acts: [
      'set_volume',
      'step_volume',
      'set_mute',
      'tune_radio',
      'group_join',
      'group_leave',
      'group_volume',
    ],
    sources: [],
    presets: [
      { preset: 'jazz-fm', name: 'Jazz FM', band: 'fm' },
      { preset: 'news-dab', name: 'News', band: 'dab' },
    ],
    keys: [],
    maxVolume: 70,
  },
} as const;

const ATTIC_SCREEN = {
  player: MEDIA_KEYS.atticScreen,
  device: 'attic-screen',
  name: 'Attic screen',
  room: 'attic',
  kind: 'projection_screen',
  via: 'home_device',
  private: false,
  availability: 'online',
  fresh: false,
  observed: '2026-12-17T19:02:00+01:00',
  power: 'standby',
  playback: 'unknown',
  appliance: 'ready',
  volume: null,
  muted: null,
  source: null,
  radio: null,
  screen: { state: 'up', position: 0 },
  group: null,
  lampHours: null,
  faults: [],
  manual: null,
  last: null,
  may: {
    permission: 'ask',
    acts: ['screen_power'],
    sources: [],
    presets: [],
    keys: [],
    maxVolume: 0,
  },
} as const;

const STUDY_SPEAKER = {
  ...DEN_SPEAKER,
  player: MEDIA_KEYS.studySpeaker,
  device: 'study-speaker',
  name: 'Study speaker',
  room: 'study',
  private: true,
  playback: 'paused',
  radio: null,
  group: null,
  last: null,
} as const;

const KITCHEN_GROUP = {
  group: MEDIA_KEYS.denGroup,
  name: 'Den and kitchen',
  leader: MEDIA_KEYS.denSpeaker,
  members: [MEDIA_KEYS.denSpeaker, MEDIA_KEYS.kitchenSpeaker],
  rooms: ['den', 'kitchen'],
  volume: 25,
  muted: false,
  playback: 'playing',
  availability: 'degraded',
  disconnected: [MEDIA_KEYS.kitchenSpeaker],
  private: false,
} as const;

/** The `media` page a person reads: the den speaker, the attic screen and the private study speaker. */
export const MEDIA_PAGE = {
  players: [DEN_SPEAKER, ATTIC_SCREEN, STUDY_SPEAKER],
  groups: [KITCHEN_GROUP],
  next: null,
} as const;

const FILM_NIGHT = { rule: MEDIA_REFS.filmNight } as const;

/** Film night's review: projector on, screen down, then the projector's HDMI input. */
export const FILM_NIGHT_REVIEW = {
  status: 'review',
  subject: FILM_NIGHT,
  review: MEDIA_REFS.review,
  family: 1,
  fanOut: 2,
  steps: [
    {
      index: 0,
      path: 'actions[0]',
      player: MEDIA_KEYS.atticProjector,
      room: 'attic',
      act: { kind: 'display_power', on: true },
      crossRoom: false,
      reaches: [MEDIA_KEYS.atticProjector],
      problem: null,
    },
    {
      index: 1,
      path: 'actions[1]',
      player: MEDIA_KEYS.atticScreen,
      room: 'attic',
      act: { kind: 'screen_power', move: 'deploy', positionPct: 100 },
      crossRoom: false,
      reaches: [MEDIA_KEYS.atticScreen],
      problem: null,
    },
    {
      index: 2,
      path: 'actions[3]',
      player: MEDIA_KEYS.atticProjector,
      room: 'attic',
      act: { kind: 'select_source', source: 'hdmi-1' },
      crossRoom: false,
      reaches: [MEDIA_KEYS.atticProjector],
      problem: null,
    },
  ],
  blocks: false,
  grant: null,
} as const;

const FILM_NIGHT_GRANT = {
  state: 'active',
  by: 'owner',
  from: GRANTED,
  until: '2027-03-10T09:00:00+01:00',
  operations: ['display_power', 'screen_power', 'select_source'],
  players: [
    { player: MEDIA_KEYS.atticProjector, room: 'attic', maxVolume: 60, crossRoom: false },
    { player: MEDIA_KEYS.atticScreen, room: 'attic', maxVolume: 0, crossRoom: false },
  ],
  covers: true,
} as const;

const KITCHEN_ACCOUNT = {
  account: MEDIA_REFS.kitchen,
  provider: 'home_connect',
  label: 'Kitchen appliances',
  status: 'needs_sign_in',
  on: true,
  requested: ['identify', 'monitor'],
  granted: [],
  unused: [],
  consentUntil: '2027-03-17T20:15:00+01:00',
  signedIn: null,
  revoked: null,
  failure: null,
  quota: { perDay: 300, perMinute: 6, usedToday: 0 },
  lastSuccess: null,
  appliances: [],
} as const;

const PURGE_ROW = {
  source: 'automation',
  ref: MEDIA_REFS.purge,
  name: 'Nightly history purge',
  enabled: true,
  outcome: 'obsolete',
  maintenance: 'obsolete',
  effects: ['history_kept'],
  steps: [
    {
      path: 'actions[0]',
      service: 'recorder.purge',
      effect: 'history_kept',
      outcome: 'obsolete',
      reason: 'own_history',
    },
  ],
  moreSteps: 0,
  needsOwner: true,
  confirmed: null,
} as const;

const BACKUP_ROW = {
  source: 'automation',
  ref: MEDIA_REFS.backup,
  name: 'Weekly backup and reload',
  enabled: true,
  outcome: 'home_feature',
  maintenance: 'home_feature',
  effects: ['backup_made', 'none'],
  steps: [
    {
      path: 'actions[0]',
      service: 'hassio.backup_full',
      effect: 'backup_made',
      outcome: 'home_feature',
      reason: 'own_backups',
    },
    {
      path: 'actions[1].then[0]',
      service: 'automation.reload',
      effect: 'none',
      outcome: 'obsolete',
      reason: 'applied_on_save',
    },
  ],
  moreSteps: 0,
  needsOwner: true,
  confirmed: null,
} as const;

const SHELL_ROW = {
  source: 'script',
  ref: MEDIA_REFS.shell,
  name: 'Clean up downloads',
  enabled: false,
  outcome: 'stays',
  maintenance: 'stays',
  effects: ['unknown'],
  steps: [
    {
      path: 'sequence[0]',
      service: 'shell_command.*',
      effect: 'unknown',
      outcome: 'stays',
      reason: 'runs_code',
    },
  ],
  moreSteps: 0,
  needsOwner: false,
  confirmed: null,
} as const;

export const MEDIA_CALL_EXAMPLES = {
  media: { input: {}, output: MEDIA_PAGE },
  'media.act': {
    input: {
      player: MEDIA_KEYS.denSpeaker,
      act: { kind: 'tune_radio', preset: 'news-dab' },
      request: 'den-radio-news-0001',
      confirmed: false,
      room: 'den',
    },
    output: {
      status: 'confirmed',
      request: 'den-radio-news-0001',
      player: MEDIA_KEYS.denSpeaker,
      again: false,
    },
  },
  'media.review': { input: { subject: FILM_NIGHT }, output: FILM_NIGHT_REVIEW },
  'media.grant': {
    input: { subject: FILM_NIGHT, reviewed: MEDIA_REFS.review, days: 90 },
    output: { status: 'granted', review: MEDIA_REFS.review, grant: FILM_NIGHT_GRANT },
  },
  'media.revoke': { input: { subject: FILM_NIGHT }, output: { status: 'revoked' } },
  online: {
    input: {},
    output: {
      status: 'accounts',
      revision: MEDIA_REFS.online,
      on: false,
      accounts: [KITCHEN_ACCOUNT],
      providers: [{ provider: 'home_connect', offered: ['identify', 'monitor'], signIn: 'not_offered' }],
    },
  },
  'online.set': {
    input: { action: 'renew', revision: MEDIA_REFS.online, account: MEDIA_REFS.kitchen, days: 120 },
    output: {
      status: 'done',
      revision: MEDIA_REFS.onlineAfter,
      account: { ...KITCHEN_ACCOUNT, consentUntil: '2027-04-16T20:15:00+01:00' },
    },
  },
  'migration.maintenance': {
    input: {},
    output: {
      status: 'review',
      revision: 4,
      version: 1,
      totals: {
        sources: 41,
        maintenance: 3,
        obsolete: 1,
        homeFeature: 1,
        stays: 1,
        mixed: 0,
        notMaintenance: 38,
        unjudged: 0,
        confirmed: 0,
      },
      skipped: 0,
      rows: [PURGE_ROW, BACKUP_ROW, SHELL_ROW],
      next: null,
    },
  },
  'migration.maintenance.confirm': {
    input: { revision: 4, ref: MEDIA_REFS.purge, confirm: true },
    output: { status: 'done', revision: 5, row: { ...PURGE_ROW, confirmed: { at: AT } } },
  },
} as const satisfies Partial<Record<HomeCallName, { input: unknown; output: unknown }>>;

/** More answers the calls may give, each a case the tests read. */
export const MEDIA_ANSWERS = {
  actRefused: {
    status: 'refused',
    request: 'attic-screen-down-01',
    player: MEDIA_KEYS.atticScreen,
    again: false,
    why: 'needs_confirm',
  },
  actUncertain: {
    status: 'failed',
    request: 'den-volume-up-00001',
    player: MEDIA_KEYS.denSpeaker,
    again: false,
    why: 'timeout',
    uncertain: true,
  },
  actAgain: {
    status: 'confirmed',
    request: 'den-radio-news-0001',
    player: MEDIA_KEYS.denSpeaker,
    again: true,
  },
  grantStale: { status: 'refused', why: 'stale' },
  onlineStale: { status: 'refused', why: 'stale', revision: MEDIA_REFS.onlineAfter },
  onlineWriteScope: { status: 'refused', why: 'scope_not_offered', revision: MEDIA_REFS.online },
  confirmStays: { status: 'refused', why: 'stays', revision: 5 },
} as const;

const DRAFT_BODY = {
  kind: 'steps',
  when: [{ on: 'start' }],
  onlyIf: [],
  do: [{ do: 'wait', seconds: 1 }],
  until: null,
} as const;
const withMedia = (step: unknown) => ({
  name: 'Film night',
  body: { ...DRAFT_BODY, do: [step] },
  takesOver: [],
});

/** Inputs the calls refuse, each with why. */
export const MEDIA_REFUSED = [
  {
    call: 'media.act',
    input: {
      player: 'den-speaker',
      act: { kind: 'set_volume', percent: 101 },
      request: 'den-vol-0001',
      confirmed: true,
    },
    why: 'whole percent up to 100',
  },
  {
    call: 'media.act',
    input: {
      player: 'den-speaker',
      act: { kind: 'step_volume', direction: 'up', stepPct: 25 },
      request: 'den-vol-0002',
      confirmed: true,
    },
    why: 'a step is at most 10 percent',
  },
  {
    call: 'media.act',
    input: {
      player: '10.100.0.40',
      act: { kind: 'set_mute', muted: true },
      request: 'den-mute-001',
      confirmed: true,
    },
    why: 'the operator’s key, never an address',
  },
  {
    call: 'media.act',
    input: {
      player: 'den-speaker',
      act: { kind: 'remote_action', key: 'power_toggle' },
      request: 'den-key-0001',
      confirmed: true,
    },
    why: 'only the keys Home sends',
  },
  {
    call: 'media.act',
    input: {
      player: 'den-speaker',
      act: { kind: 'select_source', source: 'http://203.0.113.9/stream' },
      request: 'den-src-0001',
      confirmed: true,
    },
    why: 'a source the player lists, never a stream address',
  },
  {
    call: 'media.act',
    input: {
      player: 'den-speaker',
      act: { kind: 'group_join', leader: 'den-speaker', members: ['den-speaker'], crossRoom: false },
      request: 'den-grp-0001',
      confirmed: true,
    },
    why: 'the leader leads, it doesn’t join',
  },
  {
    call: 'media.act',
    input: {
      player: 'den-speaker',
      act: { kind: 'group_join', leader: 'den-speaker', members: ['kitchen-speaker'] },
      request: 'den-grp-0002',
      confirmed: true,
    },
    why: 'joining rooms is said, never assumed',
  },
  {
    call: 'media.act',
    input: { player: 'den-tv', act: { kind: 'display_power', on: true }, request: 'den-tv-on-01' },
    why: 'the person’s yes is said',
  },
  {
    call: 'media.act',
    input: {
      player: 'attic-screen',
      act: { kind: 'screen_power', move: 'stop', positionPct: 50 },
      request: 'attic-scr-01',
      confirmed: true,
    },
    why: 'a position goes with a move',
  },
  {
    call: 'media.grant',
    input: { subject: { rule: MEDIA_REFS.filmNight }, days: 30 },
    why: 'a grant names the review seen',
  },
  {
    call: 'media.grant',
    input: { subject: { rule: MEDIA_REFS.filmNight }, reviewed: MEDIA_REFS.review, days: 400 },
    why: 'at most 365 days',
  },
  {
    call: 'media.review',
    input: { subject: { rule: MEDIA_REFS.filmNight, scene: 'hs_filmnightatticaa' } },
    why: 'one rule or one scene',
  },
  {
    call: 'rules.draft',
    input: withMedia({ do: 'media', player: 'attic-projector', act: { kind: 'display_power' } }),
    why: 'a media step’s action is whole',
  },
  {
    call: 'rules.draft',
    input: withMedia({
      do: 'media',
      player: 'attic-projector',
      act: { kind: 'display_power', on: true },
      host: '10.100.0.41',
    }),
    why: 'a media step names no address',
  },
  {
    call: 'online.set',
    input: {
      action: 'create',
      revision: MEDIA_REFS.online,
      provider: 'home_connect',
      label: 'Kitchen',
      scopes: [],
    },
    why: 'an account asks for a scope',
  },
  {
    call: 'online.set',
    input: {
      action: 'create',
      revision: MEDIA_REFS.online,
      provider: 'home_connect',
      label: 'Kitchen',
      scopes: ['monitor'],
      clientSecret: 'invented-secret',
    },
    why: 'no secret ever comes in',
  },
  {
    call: 'online.set',
    input: { action: 'renew', revision: MEDIA_REFS.online, account: MEDIA_REFS.kitchen, days: 366 },
    why: 'consent for at most 365 days',
  },
  {
    call: 'online.set',
    input: {
      action: 'create',
      revision: MEDIA_REFS.online,
      provider: 'home_connect',
      label: 'Kitchen',
      scopes: ['monitor'],
      perDay: 1000,
    },
    why: 'at most 500 reads a day',
  },
  {
    call: 'online.set',
    input: { action: 'enable', account: MEDIA_REFS.kitchen, on: true },
    why: 'a change names the revision seen',
  },
  {
    call: 'migration.maintenance.confirm',
    input: { revision: 4, ref: 'automation.nightly_purge', confirm: true },
    why: 'the ledger’s reference, never Home Assistant’s id',
  },
] as const satisfies readonly { call: HomeCallName; input: unknown; why: string }[];
