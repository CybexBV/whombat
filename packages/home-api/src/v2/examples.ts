/**
 * Examples of every call, error, live message and frame of Home API 2, from the design's made-up home, now shared:
 *
 * - Mara Okafor owns the Home box. She claimed it with her Whombat at home, which does all its jobs.
 * - Teo Lindqvist joined with the letters and Mara's yes, from his Whombat at home; his Whombat at the office came in
 *   later by Mara's invite. His Whombats only carry his sessions until Mara allows them a job.
 * - Ines Rahman has no Whombat: she joined with the phone app at home and reaches the Home box through its own Link.
 *
 * `CLAIM_RUN` and `JOIN_RUN` are two whole recorded joins to check an implementation against. Whombat's apps, its box
 * and the Home box test their own code against the same examples.
 */
import {
  CALL_EXAMPLES as CALLS_1,
  ERROR_EXAMPLES as ERRORS_1,
  LINK_EXAMPLES as LINK_1,
  RECOVERY_CODE,
} from '../examples.js';
import type { HomeCallName } from './calls.js';
import type { HomeErrorCode } from './errors.js';
import type { HomeLiveKind } from './live.js';

export { HA_SUMMARY_EXAMPLE, RECOVERY_CODE, WIDGET_EXAMPLES } from '../examples.js';

const AT = '2026-12-12T14:32:00+01:00';
const API = { major: 2, minor: 0 } as const;

/** The Home box, as in 1.x's examples. */
const HOME_BOX_PEER_ID = '12D3KooWQ9bS5mVd4yTtKX3hZJvnU6b1mRk8pEwzFq2cN7oAxGhL';
export const HOME_BOX = {
  key: HOME_BOX_PEER_ID,
  fingerprint: 'NHZRP-4ZBFM-2NR2L-4L5XF-4M4GB',
  handle: 'nhzrp4zb',
  name: 'Linden Lane',
  version: '0.2.0',
} as const;

/** Everyone's made-up keys, as each side sees them in Noise. Mara's Whombat is 1.x's `PAIR_VECTOR` Whombat. */
export const KEYS = {
  maraWhombat: '12D3KooW9w6DSVSH3c1ea57aKZvt1uACiQA5TDwyzeBXD9gjQstH',
  teoHomeWhombat: '12D3KooWAbi3ckEUDr2dZHpxMMxToHUjAaok27KbiGd1cD48C8LT',
  teoOfficeWhombat: '12D3KooWL4jErXWJbtEJbdTyoaTzWVJKXQqns3QBH5QTczcrH1ci',
  inesPhone: '12D3KooWAWgatSRuFFmE4zGbaR6Vn3JSPG3HMgh4pf5zAxpwe4oG',
  teoBrowser: '12D3KooWAeCaWeGnieqcrRQevNQPAJmvscyuU13TZcKQ7BhuDuX9',
} as const;
/** Their fingerprints, as Whombat's secure channel writes them. */
export const FINGERPRINTS = {
  teoHomeWhombat: 'QUUQI-DUAPN-4QRHH-IYMGY-EWWYI',
  teoOfficeWhombat: '7MWQZ-YJOWP-RG57E-4Z35K-TK56N',
  inesPhone: 'VEBX2-NG5LD-MTTZZ-UEM3L-X6V7R',
  teoBrowser: 'OVY6U-23KBC-4NJRO-PDH3Q-4DXPG',
} as const;

export const PEOPLE = {
  mara: { person: 'hp_maraokaforaaaaaa', name: 'Mara Okafor' },
  teo: { person: 'hp_teolindqvistaaaa', name: 'Teo Lindqvist' },
  ines: { person: 'hp_inesrahmanaaaaaa', name: 'Ines Rahman' },
} as const;
export const WAYS = {
  maraWhombat: 'hw_marawhombataaaaa',
  maraPasskey: 'hw_marapasskeyaaaaa',
  teoHomeWhombat: 'hw_teohomewhombataa',
  teoOfficeWhombat: 'hw_teoofficewhombaa',
  teoBrowser: 'hw_teobrowseraaaaaa',
  inesPhone: 'hw_inesphoneaaaaaaa',
} as const;
const ALL_JOBS = ['backups', 'updates', 'screens', 'agents', 'home_assistant'] as const;
const JOIN_ID = 'hj_teojoinsaaaaaaaa';
const INVITE_ID = 'hi_teoofficeaaaaaaa';
const INVITE_CODE = 'qrstuvwxyzABCDEFGHIJKL';
const TUNNEL = 'tn_AAECAwQFBgcICQoLDA0ODw';
const NONCE = 'EBESExQVFhcYGRobHB0eHw';
const SEALED = 'AAEC';

/** What Mara's app sees on the Home box: herself, with all her ways in. */
const maraYou = {
  ...PEOPLE.mara,
  role: 'owner',
  since: '2026-12-09T10:02:00+01:00',
  ways: [
    {
      way: WAYS.maraWhombat,
      kind: 'whombat',
      name: 'Home Whombat',
      key: KEYS.maraWhombat,
      since: '2026-12-09T10:02:00+01:00',
      lastSeen: AT,
      jobs: ALL_JOBS,
      thisOne: true,
    },
    {
      way: WAYS.maraPasskey,
      kind: 'passkey',
      name: 'iCloud Keychain',
      since: '2026-12-09T10:05:00+01:00',
      lastSeen: null,
      jobs: [],
      thisOne: false,
    },
  ],
} as const;

/** Teo as Mara sees him in People: his ways by kind and date, never their names or keys. */
const teoRow = {
  ...PEOPLE.teo,
  role: 'member',
  since: '2026-12-10T19:40:00+01:00',
  ways: [
    {
      way: WAYS.teoHomeWhombat,
      kind: 'whombat',
      since: '2026-12-10T19:40:00+01:00',
      lastSeen: AT,
      jobs: ['screens'],
    },
    {
      way: WAYS.teoOfficeWhombat,
      kind: 'whombat',
      since: '2026-12-11T09:12:00+01:00',
      lastSeen: '2026-12-12T12:01:00+01:00',
      jobs: [],
    },
    { way: WAYS.teoBrowser, kind: 'browser', since: '2026-12-11T20:30:00+01:00', lastSeen: null, jobs: [] },
  ],
} as const;
const inesRow = {
  ...PEOPLE.ines,
  role: 'admin',
  since: '2026-12-11T08:15:00+01:00',
  ways: [{ way: WAYS.inesPhone, kind: 'phone', since: '2026-12-11T08:15:00+01:00', lastSeen: AT, jobs: [] }],
} as const;
const maraRow = {
  ...PEOPLE.mara,
  role: 'owner',
  since: maraYou.since,
  ways: maraYou.ways.map(({ way, kind, since, lastSeen, jobs }) => ({ way, kind, since, lastSeen, jobs })),
} as const;

const linkedForTeo = {
  state: 'linked',
  box: HOME_BOX.key,
  fingerprint: HOME_BOX.fingerprint,
  name: HOME_BOX.name,
  version: HOME_BOX.version,
  api: API,
  link: { state: 'connected', since: '2026-12-12T03:12:00+01:00' },
  you: { ...PEOPLE.teo, role: 'member' },
  jobs: ['screens'],
  since: '2026-12-10T19:40:00+01:00',
} as const;

const inviteRow = {
  invite: INVITE_ID,
  person: PEOPLE.teo.person,
  personName: PEOPLE.teo.name,
  kind: 'whombat',
  made: '2026-12-11T09:02:00+01:00',
  until: '2026-12-18T09:02:00+01:00',
} as const;

const joinRow = {
  join: JOIN_ID,
  name: PEOPLE.teo.name,
  kind: 'whombat',
  fingerprint: 'QUUQI DUAPN 4QRHH',
  at: '2026-12-10T19:31:00+01:00',
  until: '2026-12-10T19:41:00+01:00',
} as const;

const passkeyRegistration = {
  id: 'AbCdEf012345',
  rawId: 'AbCdEf012345',
  type: 'public-key',
  response: { clientDataJSON: 'eyJ0eXBlIjoid2ViYXV0aG4uY3JlYXRlIn0', attestationObject: 'o2NmbXRkbm9uZQ' },
  clientExtensionResults: {},
  authenticatorAttachment: 'platform',
} as const;

const backups = {
  backups: [{ name: 'home-20261212T021000Z.backup', bytes: 224_395_264, at: '2026-12-12T03:10:00+01:00' }],
  place: true,
} as const;

/** One input and one answer for every call. The home's own calls are 1.x's examples. */
export const CALL_EXAMPLES = {
  boxes: { input: {}, output: { boxes: [linkedForTeo] } },
  'join.find': {
    input: {},
    output: {
      waiting: [
        { box: HOME_BOX.handle, address: '10.100.20.40', since: '2026-12-12T14:30:00+01:00', claimed: true },
      ],
    },
  },
  'join.prove': {
    input: {
      box: HOME_BOX.handle,
      letters: 'RTWKPA',
      as: 'join',
      name: PEOPLE.teo.name,
      device: 'Home Whombat',
    },
    output: {
      state: 'waiting_approval',
      box: HOME_BOX.key,
      fingerprint: HOME_BOX.fingerprint,
      until: '2026-12-10T19:41:00+01:00',
    },
  },
  'join.invite': {
    input: { invite: { box: HOME_BOX.key, code: INVITE_CODE }, device: 'Office Whombat' },
    output: { ...linkedForTeo, jobs: [], since: '2026-12-11T09:12:00+01:00' },
  },
  unlink: { input: { box: HOME_BOX.key }, output: { unlinked: true } },
  'tunnel.open': { input: { box: HOME_BOX.key }, output: { tunnel: TUNNEL, route: 'whombat' } },
  'tunnel.send': { input: { tunnel: TUNNEL, seq: 0, data: SEALED }, output: { sent: true } },
  'tunnel.close': { input: { tunnel: TUNNEL }, output: { closed: true } },
  backups: { input: { box: HOME_BOX.key }, output: backups },
  'backups.delete': {
    input: { box: HOME_BOX.key, name: 'home-20261212T021000Z.backup' },
    output: { deleted: true },
  },

  overview: CALLS_1.overview,
  room: CALLS_1.room,
  devices: CALLS_1.devices,
  device: CALLS_1.device,
  history: CALLS_1.history,
  energy: CALLS_1.energy,
  compare: CALLS_1.compare,
  'shadow.week': CALLS_1['shadow.week'],
  widget: CALLS_1.widget,
  'compare.homeIsRight': CALLS_1['compare.homeIsRight'],
  'import.preview': CALLS_1['import.preview'],
  'import.commit': CALLS_1['import.commit'],
  settings: CALLS_1.settings,
  sources: CALLS_1.sources,
  'sources.set': CALLS_1['sources.set'],
  'compare.mapping': CALLS_1['compare.mapping'],
  'compare.map': CALLS_1['compare.map'],
  'shadow.check': CALLS_1['shadow.check'],

  me: { input: {}, output: maraYou },
  'me.rename': { input: { name: 'Mara Okafor' }, output: maraYou },
  'me.ways.rename': { input: { way: WAYS.maraPasskey, name: 'iCloud Keychain' }, output: maraYou },
  'me.ways.remove': { input: { way: WAYS.maraPasskey }, output: { ...maraYou, ways: [maraYou.ways[0]] } },
  'me.passkey.begin': {
    input: {},
    output: {
      challenge: 'ICEiIyQlJicoKSorLC0uLw',
      rpIds: ['app.whombat.com'],
      user: { id: 'MDEyMzQ1Njc4OWFiY2RlZg', name: PEOPLE.mara.name },
      exclude: ['AbCdEf012345'],
      until: '2026-12-12T14:34:00+01:00',
    },
  },
  'me.passkey.add': {
    input: { name: 'iCloud Keychain', rpId: 'app.whombat.com', registration: passkeyRegistration },
    output: { way: maraYou.ways[1] },
  },
  'me.leave': { input: {}, output: { left: true } },
  people: { input: {}, output: { you: PEOPLE.mara.person, people: [maraRow, teoRow, inesRow] } },

  'people.role': { input: { person: PEOPLE.ines.person, role: 'admin' }, output: inesRow },
  'people.remove': { input: { person: PEOPLE.ines.person }, output: { removed: true } },
  'people.ways.remove': {
    input: { person: PEOPLE.teo.person, way: WAYS.teoOfficeWhombat },
    output: { removed: true },
  },
  'people.jobs': {
    input: { way: WAYS.teoHomeWhombat, jobs: ['screens'] },
    output: { way: WAYS.teoHomeWhombat, jobs: ['screens'] },
  },
  invites: { input: {}, output: { invites: [inviteRow] } },
  'invites.make': {
    input: { person: PEOPLE.teo.person, kind: 'whombat', days: 7 },
    output: { invite: inviteRow, link: { box: HOME_BOX.key, code: INVITE_CODE } },
  },
  'invites.cancel': { input: { invite: INVITE_ID }, output: { cancelled: true } },
  joins: { input: {}, output: { joins: [joinRow] } },
  'joins.approve': {
    input: { join: JOIN_ID, role: 'member' },
    output: {
      ...PEOPLE.teo,
      role: 'member',
      since: '2026-12-10T19:40:00+01:00',
      ways: [
        {
          way: WAYS.teoHomeWhombat,
          kind: 'whombat',
          since: '2026-12-10T19:40:00+01:00',
          lastSeen: null,
          jobs: [],
        },
      ],
    },
  },
  'joins.refuse': { input: { join: JOIN_ID }, output: { refused: true } },
  'recovery.written': CALLS_1['recovery.written'],
  'backup.restore': CALLS_1['backup.restore'],
  control: CALLS_1.control,
  pause: CALLS_1.pause,
  'pause.set': CALLS_1['pause.set'],
  ownLink: { input: {}, output: { on: true, state: 'connected', since: '2026-12-11T08:00:00+01:00' } },
  'ownLink.set': { input: { on: false }, output: { on: false, state: 'off', since: null } },
} as const satisfies { [N in HomeCallName]: { input: unknown; output: unknown } };

/** One of every reason a call gets no answer. */
export const ERROR_EXAMPLES = {
  not_linked: { code: 'not_linked' },
  unreachable: { code: 'unreachable', since: '2026-12-12T14:20:00+01:00' },
  unsupported_version: { code: 'unsupported_version', homeBox: API, whoMustUpdate: 'whombat' },
  unknown_call: { code: 'unknown_call', call: 'lights.switch' },
  not_allowed: { code: 'not_allowed', need: 'owner' },
  not_found: { code: 'not_found', what: 'person' },
  invalid_input: { code: 'invalid_input', paths: ['person'] },
  job_off: { code: 'job_off', job: 'backups' },
  no_box_waiting: { code: 'no_box_waiting' },
  wrong_letters: { code: 'wrong_letters' },
  too_many_tries: { code: 'too_many_tries', until: '2026-12-10T19:35:00+01:00' },
  already_joined: { code: 'already_joined' },
  waiting_approval: { code: 'waiting_approval', until: '2026-12-10T19:41:00+01:00' },
  not_approved: { code: 'not_approved' },
  invite: { code: 'invite', problem: 'expired' },
  removed: { code: 'removed' },
  full: { code: 'full', what: 'people' },
  only_owner: { code: 'only_owner' },
  tunnel: { code: 'tunnel', problem: 'too_many' },
  expired: { code: 'expired' },
  busy: { code: 'busy', until: '2026-12-09T10:15:00+01:00' },
  home_assistant: { code: 'home_assistant', problem: 'refused' },
  too_big: { code: 'too_big' },
  import_source: { code: 'import_source', source: 'github', problem: 'not_found' },
  wrong_recovery_code: { code: 'wrong_recovery_code' },
  paused: ERRORS_1.paused,
  out_of_range: ERRORS_1.out_of_range,
  not_controllable: ERRORS_1.not_controllable,
  not_confirmed: ERRORS_1.not_confirmed,
} as const satisfies { [C in HomeErrorCode]: { code: C; [field: string]: unknown } };

/** One live message of every kind. */
export const LIVE_EXAMPLES = {
  links: { kind: 'links' },
  link: { kind: 'link', box: HOME_BOX.key, state: 'unreachable', since: '2026-12-12T14:20:00+01:00' },
  sealed: { kind: 'sealed', tunnel: TUNNEL, seq: 0, data: SEALED },
  sealed_closed: { kind: 'sealed_closed', tunnel: TUNNEL, why: 'idle' },
  values: {
    kind: 'values',
    at: AT,
    changes: [
      {
        value: 'kitchen-thermostat.temperature',
        device: 'kitchen-thermostat',
        reading: { kind: 'number', value: 21.9, unit: '°C' },
        compare: 'matches',
      },
    ],
  },
  compare: { kind: 'compare', toExplain: 3, values: { total: 412, match: 409, differ: 3 }, cleanInARow: 3 },
  box: {
    kind: 'box',
    version: HOME_BOX.version,
    updates: 'up_to_date',
    lastBackup: { at: '2026-12-12T03:10:00+01:00', bytes: 224_395_264 },
  },
  control: { kind: 'control', paused: true, since: '2026-12-12T14:02:00+01:00', by: PEOPLE.mara.name },
  changed: { kind: 'changed', what: ['people', 'joins'] },
  join_waiting: { kind: 'join_waiting', join: JOIN_ID, name: PEOPLE.teo.name },
} as const satisfies { [K in HomeLiveKind]: { kind: K; [field: string]: unknown } };

/** One frame of each kind on the link, from Teo's Whombat at home. */
export const LINK_EXAMPLES = [
  { t: 'hello', api: API, whombat: { version: '3.270.0' } },
  {
    t: 'welcome',
    api: API,
    homeBox: { version: HOME_BOX.version, mode: 'switching', name: HOME_BOX.name },
    link: { ...PEOPLE.teo, role: 'member', way: WAYS.teoHomeWhombat, jobs: ['screens'] },
  },
  { t: 'refused', reason: 'unsupported_version', api: API, whoMustUpdate: 'whombat' },
  { t: 'refused', reason: 'not_linked' },
  { t: 'refused', reason: 'waiting_approval', until: '2026-12-10T19:41:00+01:00' },
  { t: 'refused', reason: 'removed' },
  {
    t: 'ask',
    id: 'ask-00000001',
    asker: { who: 'screen', screen: 'scr_kitchen', locked: true },
    minor: 0,
    lang: 'en',
    call: 'widget',
    input: { ref: 'homebox:room:kitchen' },
    deadlineMs: 5_000,
  },
  { t: 'answer', id: 'ask-00000001', result: { ok: false, error: { code: 'job_off', job: 'screens' } } },
  {
    t: 'ask',
    id: 'ask-00000002',
    asker: { who: 'agent' },
    minor: 0,
    lang: 'nl',
    call: 'energy',
    input: {},
    deadlineMs: 10_000,
  },
  { t: 'live', seq: 0, message: { kind: 'changed', what: ['rooms'] } },
  { t: 'box_ask', id: 'box-00000001', ask: 'time', input: {} },
  { t: 'box_answer', id: 'box-00000001', result: { ok: true, output: { now: AT } } },
  {
    t: 'box_ask',
    id: 'box-00000002',
    ask: 'backup.put',
    input: { name: 'home-20261212T021000Z.backup', bytes: 3, sha256: 'a'.repeat(64) },
  },
  { t: 'chunk', id: 'box-00000002', seq: 0, last: true, data: 'AAEC' },
  { t: 'box_answer', id: 'box-00000002', result: { ok: false, error: { code: 'job_off' } } },
  { t: 'jobs', jobs: ['screens', 'agents'] },
  { t: 'sealed_open', tunnel: TUNNEL },
  { t: 'sealed', tunnel: TUNNEL, seq: 0, data: SEALED },
  { t: 'sealed_close', tunnel: TUNNEL, why: 'closed' },
  { t: 'unlinked', why: 'removed' },
  { t: 'ping', n: 7 },
  { t: 'pong', n: 7 },
] as const;

const assertion = {
  id: 'AbCdEf012345',
  rawId: 'AbCdEf012345',
  type: 'public-key',
  response: {
    clientDataJSON: 'eyJ0eXBlIjoid2ViYXV0aG4uZ2V0In0',
    authenticatorData: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQ',
    signature: 'MEUCIQ',
    userHandle: 'MDEyMzQ1Njc4OWFiY2RlZg',
  },
  clientExtensionResults: {},
} as const;

/** One frame of each kind in an app session: Teo's new browser, signing in with his passkey through his Whombat. */
export const APP_EXAMPLES = [
  {
    t: 'app_ready',
    api: API,
    nonce: NONCE,
    homeBox: { kind: 'homebox', name: HOME_BOX.name, version: HOME_BOX.version },
  },
  {
    t: 'app_hello',
    api: API,
    lang: 'en',
    app: { kind: 'browser', version: '3.270.0' },
    passkey: assertion,
    device: 'Firefox on the laptop',
  },
  {
    t: 'app_welcome',
    api: API,
    you: { ...PEOPLE.teo, role: 'member' },
    way: WAYS.teoBrowser,
    route: 'whombat',
  },
  { t: 'app_refused', reason: 'unsupported_version', api: API, whoMustUpdate: 'whombat' },
  { t: 'app_refused', reason: 'unknown_key' },
  { t: 'app_refused', reason: 'waiting_approval', until: '2026-12-10T19:41:00+01:00' },
  { t: 'app_refused', reason: 'removed' },
  { t: 'app_refused', reason: 'passkey' },
  { t: 'app_refused', reason: 'full' },
  { t: 'call', id: 'call-00000001', call: 'people', input: {} },
  {
    t: 'result',
    id: 'call-00000001',
    result: { ok: false, error: { code: 'not_allowed', need: 'owner' } },
  },
  { t: 'live', seq: 0, message: { kind: 'changed', what: ['you'] } },
  { t: 'chunk', id: 'call-00000002', seq: 0, last: true, data: 'AAEC' },
  { t: 'ping', n: 1 },
  { t: 'pong', n: 1 },
  { t: 'bye', reason: 'role_changed' },
] as const;

/**
 * Mara's Whombat claims the Home box: the first join, with no one to ask. The CPace values are a real run with these
 * scalars (as hex), as 1.x's `PAIR_VECTOR`.
 */
export const CLAIM_RUN = {
  homeBoxPeerId: HOME_BOX.key,
  joinerPeerId: KEYS.maraWhombat,
  letters: 'KXQMTR',
  pairId: 'sbKztLW2t7i5uru8vb6_wA',
  joinerScalar: '33'.repeat(32),
  homeBoxScalar: '44'.repeat(32),
  joinerShare: 'hEACAHGbdS1k27qTMpWx0soU0Euzi8UB6SwN5o8OFlk',
  homeBoxShare: 'GtzWhdWa4NV3KL-or0UB5u6IopQ6tXNrMcmEKABP3lM',
  joinerConfirm: 'V0zK445gJywDwLyOjY3jCYsYklGeL8KrXEd89_EyNKc',
  homeBoxConfirm: '7IMQlkEbalRz_KTfDQozPNPDrcmRWW2Og8FEnghDqec',
  frames: [
    {
      from: 'home_box',
      frame: { t: 'pair_ready', api: API, pairId: 'sbKztLW2t7i5uru8vb6_wA', claimed: false },
    },
    {
      from: 'joiner',
      frame: {
        t: 'join_start',
        api: API,
        suite: 'CPACE-RISTR255-SHA512',
        share: 'hEACAHGbdS1k27qTMpWx0soU0Euzi8UB6SwN5o8OFlk',
        as: 'join',
        name: PEOPLE.mara.name,
        joiner: { kind: 'whombat', device: 'Home Whombat' },
      },
    },
    { from: 'home_box', frame: { t: 'join_share', share: 'GtzWhdWa4NV3KL-or0UB5u6IopQ6tXNrMcmEKABP3lM' } },
    { from: 'joiner', frame: { t: 'join_confirm', confirm: 'V0zK445gJywDwLyOjY3jCYsYklGeL8KrXEd89_EyNKc' } },
    {
      from: 'home_box',
      frame: {
        t: 'join_proved',
        confirm: '7IMQlkEbalRz_KTfDQozPNPDrcmRWW2Og8FEnghDqec',
        homeBox: { version: HOME_BOX.version, api: API, name: HOME_BOX.name },
      },
    },
    {
      from: 'home_box',
      frame: {
        t: 'join_done',
        ...PEOPLE.mara,
        role: 'owner',
        way: WAYS.maraWhombat,
        jobs: ALL_JOBS,
      },
    },
  ],
} as const;

/**
 * Teo's Whombat at home joins the shared Home box, end to end: the letters both ways, the wait, Mara's yes in her own
 * sealed session, the Home box's `join_done`, and the link that opens after it.
 */
export const JOIN_RUN = {
  homeBoxPeerId: HOME_BOX.key,
  joinerPeerId: KEYS.teoHomeWhombat,
  letters: 'RTWKPA',
  pairId: 'wcLDxMXGx8jJysvMzc7P0A',
  joinerScalar: '55'.repeat(32),
  homeBoxScalar: '66'.repeat(32),
  joinerShare: 'mF4qOU-O8vUQMxuhRyo8LHn6TLlJZsXVIfc5yGOzkz8',
  homeBoxShare: 'VKES1dKZ1XFyyP3RNCSM_3_HiWlbYtiEm8XqvjGfGTg',
  joinerConfirm: 'gfYsaOiDAUVq-5GZDOXqVDfIbq3ZnT9LMcCDKcsKdMs',
  homeBoxConfirm: '_eAPMiwCTZCt8ZezllTm3xTnFqq6Gaggw6jWC8KLgnE',
  /** What Teo's app asks his Whombat, and what it answers while the owner hasn't said yes. */
  prove: CALL_EXAMPLES['join.prove'],
  frames: [
    {
      from: 'home_box',
      frame: { t: 'pair_ready', api: API, pairId: 'wcLDxMXGx8jJysvMzc7P0A', claimed: true },
    },
    {
      from: 'joiner',
      frame: {
        t: 'join_start',
        api: API,
        suite: 'CPACE-RISTR255-SHA512',
        share: 'mF4qOU-O8vUQMxuhRyo8LHn6TLlJZsXVIfc5yGOzkz8',
        as: 'join',
        name: PEOPLE.teo.name,
        joiner: { kind: 'whombat', device: 'Home Whombat' },
      },
    },
    { from: 'home_box', frame: { t: 'join_share', share: 'VKES1dKZ1XFyyP3RNCSM_3_HiWlbYtiEm8XqvjGfGTg' } },
    { from: 'joiner', frame: { t: 'join_confirm', confirm: 'gfYsaOiDAUVq-5GZDOXqVDfIbq3ZnT9LMcCDKcsKdMs' } },
    {
      from: 'home_box',
      frame: {
        t: 'join_proved',
        confirm: '_eAPMiwCTZCt8ZezllTm3xTnFqq6Gaggw6jWC8KLgnE',
        homeBox: { version: HOME_BOX.version, api: API, name: HOME_BOX.name },
      },
    },
    { from: 'home_box', frame: { t: 'join_waiting', join: JOIN_ID, until: '2026-12-10T19:41:00+01:00' } },
    {
      from: 'home_box',
      frame: { t: 'join_done', ...PEOPLE.teo, role: 'member', way: WAYS.teoHomeWhombat, jobs: [] },
    },
  ],
  /** What Mara's app sees and says, in her own sealed session, between `join_waiting` and `join_done`. */
  owner: [
    { from: 'home_box', frame: { t: 'live', seq: 41, message: LIVE_EXAMPLES.join_waiting } },
    { from: 'app', frame: { t: 'call', id: 'call-00000042', call: 'joins', input: {} } },
    {
      from: 'home_box',
      frame: { t: 'result', id: 'call-00000042', result: { ok: true, output: CALL_EXAMPLES.joins.output } },
    },
    {
      from: 'app',
      frame: {
        t: 'call',
        id: 'call-00000043',
        call: 'joins.approve',
        input: CALL_EXAMPLES['joins.approve'].input,
      },
    },
    {
      from: 'home_box',
      frame: {
        t: 'result',
        id: 'call-00000043',
        result: { ok: true, output: CALL_EXAMPLES['joins.approve'].output },
      },
    },
  ],
  /** Teo's Whombat opens the link once it holds `join_done`. */
  link: [
    { from: 'whombat', frame: LINK_EXAMPLES[0] },
    {
      from: 'home_box',
      frame: {
        t: 'welcome',
        api: API,
        homeBox: { version: HOME_BOX.version, mode: 'switching', name: HOME_BOX.name },
        link: { ...PEOPLE.teo, role: 'member', way: WAYS.teoHomeWhombat, jobs: [] },
      },
    },
  ],
} as const;

/** Every refusal of the letters channel. */
export const JOIN_REFUSALS = [
  { t: 'join_refused', reason: 'wrong_letters' },
  { t: 'join_refused', reason: 'too_many_tries', until: '2026-12-10T19:35:00+01:00' },
  { t: 'join_refused', reason: 'already_joined' },
  { t: 'join_refused', reason: 'not_approved' },
  { t: 'join_refused', reason: 'invite', problem: 'used' },
  { t: 'join_refused', reason: 'full', what: 'joins' },
  { t: 'join_refused', reason: 'wrong_recovery_code' },
  { t: 'pair_refused', reason: 'too_many_tries', until: '2026-12-10T19:35:00+01:00' },
  { t: 'pair_refused', reason: 'unsupported_version', api: API, whoMustUpdate: 'whombat' },
] as const;

/** Teo's office Whombat comes in by Mara's invite, from anywhere; and Mara gets the Home box back. */
export const OTHER_JOINS = [
  {
    t: 'join_invite',
    api: API,
    code: INVITE_CODE,
    joiner: { kind: 'whombat', device: 'Office Whombat' },
    homeBox: { key: HOME_BOX.key },
  },
  { t: 'join_recover', recoveryCode: RECOVERY_CODE },
] as const;

/** Inputs every answering side must refuse with `invalid_input`. */
export const REFUSED = [
  {
    call: 'join.prove',
    input: { box: HOME_BOX.handle, letters: 'RTWKPA', as: 'recover', name: 'Mara Okafor', device: 'Phone' },
    why: 'getting the Home box back takes its recovery code',
  },
  {
    call: 'join.prove',
    input: {
      box: HOME_BOX.handle,
      letters: 'RTWKPA',
      name: 'Teo',
      device: 'Home Whombat',
      recoveryCode: RECOVERY_CODE,
    },
    why: 'a recovery code only to get the Home box back',
  },
  {
    call: 'join.prove',
    input: { box: HOME_BOX.handle, letters: 'RTWKPO', name: 'Teo', device: 'W' },
    why: 'no O',
  },
  { call: 'people.role', input: { person: PEOPLE.teo.person, role: 'owner' }, why: 'there is one owner' },
  { call: 'joins.approve', input: { join: JOIN_ID, role: 'owner' }, why: 'nobody joins as owner' },
  {
    call: 'people.jobs',
    input: { way: WAYS.teoHomeWhombat, jobs: ['screens', 'screens'] },
    why: 'each job once',
  },
  {
    call: 'people.jobs',
    input: { way: WAYS.teoHomeWhombat, jobs: ['shell'] },
    why: 'no job beyond the five',
  },
  {
    call: 'invites.make',
    input: { person: PEOPLE.teo.person, kind: 'app', days: 30 },
    why: 'two weeks at most',
  },
  { call: 'tunnel.send', input: { tunnel: TUNNEL, seq: 0, data: '' }, why: 'a piece carries bytes' },
  {
    call: 'tunnel.send',
    input: { tunnel: TUNNEL, seq: 0, data: 'A'.repeat(43_696) },
    why: 'a piece is at most 32 KiB',
  },
  { call: 'tunnel.open', input: { box: HOME_BOX.handle }, why: 'a tunnel names the Home box by its key' },
] as const satisfies readonly { call: HomeCallName; input: unknown; why: string }[];

/** 1.x's link `hello`, `ask` from a person and pairing start, which a 2.x side refuses. */
export const FROM_1X = {
  hello: LINK_1[0],
  personAsk: LINK_1[3],
} as const;
