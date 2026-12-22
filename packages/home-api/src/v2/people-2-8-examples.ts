/**
 * Examples of Home API 2.8's people and automations calls, live messages and refused inputs, in the made-up home
 * (Linden Lane): Mara registers her iPhone and Firefox browser for notifications, switches home modes, shares
 * presence with Teo (while Ines stays opted out), keeps her favourites, and switches off all lights downstairs.
 * `examples.ts` puts these with the rest.
 */
import type { HomeCallName } from './calls.js';

const AT = '2026-12-12T14:32:00+01:00';
const MARA = { person: 'hp_maraokaforaaaaaa', name: 'Mara Okafor' } as const;
const TEO = { person: 'hp_teolindqvistaaaa', name: 'Teo Lindqvist' } as const;
const WAYS = {
  maraBrowser: 'hw_marabrowseraaaaa',
  inesPhone: 'hw_inesphoneaaaaaaa',
} as const;

/** Made-up APNs and Web Push tokens in the exact shapes `@whombat/protocol` `NativePushToken` takes. */
export const NOTIFY_TOKENS = {
  apns: {
    platform: 'apns',
    token: '0'.repeat(64),
    appId: 'com.whombat.app',
  },
  fcm: {
    platform: 'fcm',
    token: 'fcm_token_example_0123456789abcdef_0123456789abcdef',
    appId: 'com.whombat.app',
  },
  webpush: {
    platform: 'webpush',
    token: 'https://push.example.com/v1/sub/0123456789abcdef',
    appId: 'webpush',
    webPush: {
      p256dh: 'B'.repeat(87),
      auth: 'A'.repeat(22),
      expirationTime: null,
    },
  },
} as const;

/** Mode states showing all doers (person, rule, presence, initial default) and the guests switch. */
export const MODE_STATES = {
  initial: { mode: 'home', guests: false, since: '2026-12-09T10:02:00+01:00', by: null },
  byPerson: {
    mode: 'night',
    guests: false,
    since: AT,
    by: { who: 'person', person: MARA.person, name: MARA.name },
  },
  byRule: {
    mode: 'away',
    guests: false,
    since: AT,
    by: { who: 'rule', rule: 'hr_everyoneleavesaa', name: 'Away when everyone leaves' },
  },
  byPresence: {
    mode: 'home',
    guests: false,
    since: AT,
    by: { who: 'presence' },
  },
  withGuests: {
    mode: 'home',
    guests: true,
    since: AT,
    by: { who: 'person', person: TEO.person, name: TEO.name },
  },
} as const;

/** Extra `notify.register` outcomes: Link off (token kept locally, waits for Link). */
export const NOTIFY_STATES = {
  registeredLinkOff: { way: WAYS.maraBrowser, registered: false, link: false },
  devicesLinkOff: {
    devices: [
      {
        way: WAYS.maraBrowser,
        name: 'Firefox at home',
        platform: 'webpush',
        thisOne: true,
        registered: false,
        since: AT,
      },
    ],
    link: false,
  },
  settingsLinkOff: {
    rules: true,
    deviceProblems: true,
    boxProblems: true,
    urgent: true,
    link: false,
  },
} as const;

/** Extra presence outcomes: not sharing (report ignored, nothing stored). */
export const PRESENCE_STATES = {
  notSharingReport: { sharing: false, state: 'unknown', since: null },
  optedOut: { sharing: false, state: 'unknown', since: null },
} as const;

/** Extra `lights.off` scopes and partial failure example. */
export const LIGHTS_OFF_EXAMPLES = {
  floor: {
    input: { where: { floor: 'ground' }, request: 'lights-floor-01' },
    output: { where: { floor: 'ground' }, switched: 4, alreadyOff: 2, failed: [], at: AT },
  },
  roomWithFailure: {
    input: { where: { room: 'living-room' } },
    output: {
      where: { room: 'living-room' },
      switched: 2,
      alreadyOff: 1,
      failed: [{ device: 'living-reading-lamp', name: 'Reading lamp', why: 'not_confirmed' }],
      at: AT,
    },
  },
} as const;

const maraFavourites = [
  {
    kind: 'value',
    value: 'kitchen-ceiling.on',
    device: 'kitchen-ceiling',
    deviceName: 'Ceiling',
    name: 'On',
    deviceKind: 'light',
    room: 'kitchen',
    roomName: 'Kitchen',
    reading: { kind: 'on', on: true },
    control: { word: 'on', range: { kind: 'on' } },
  },
  {
    kind: 'value',
    value: 'kitchen-thermostat.set-to',
    device: 'kitchen-thermostat',
    deviceName: 'Thermostat',
    name: 'Set to',
    deviceKind: 'climate',
    room: 'kitchen',
    roomName: 'Kitchen',
    reading: { kind: 'number', value: 21, unit: '°C' },
    control: {
      word: 'set-to',
      range: { kind: 'number', min: 15, max: 25, step: 0.5, unit: '°C' },
    },
  },
  {
    kind: 'scene',
    scene: 'hs_kitchendinneraaa',
    name: 'Dinner',
    room: 'kitchen',
    roomName: 'Kitchen',
  },
] as const;

/** One input and one answer for every 2.8 people-and-automations call. */
export const PEOPLE_2_8_CALL_EXAMPLES = {
  'notify.devices': {
    input: {},
    output: {
      devices: [
        {
          way: WAYS.maraBrowser,
          name: 'Firefox at home',
          platform: 'webpush',
          thisOne: true,
          registered: true,
          since: '2026-12-10T18:00:00+01:00',
        },
      ],
      link: true,
    },
  },
  'notify.register': {
    input: { token: NOTIFY_TOKENS.apns },
    output: {
      way: WAYS.inesPhone,
      registered: true,
      link: true,
      device: 'dev_lindenlane0001',
    },
  },
  'notify.unregister': {
    input: { way: WAYS.maraBrowser },
    output: { removed: true },
  },
  'notify.test': {
    input: {},
    output: { status: 'sent', ref: 'tEstMessage0000000000A' },
  },
  'notify.settings': {
    input: {},
    output: {
      rules: true,
      deviceProblems: true,
      boxProblems: true,
      urgent: true,
      link: true,
    },
  },
  'notify.settings.set': {
    input: { deviceProblems: false, urgent: false },
    output: {
      rules: true,
      deviceProblems: false,
      boxProblems: true,
      urgent: false,
      link: true,
    },
  },
  mode: {
    input: {},
    output: MODE_STATES.byPerson,
  },
  'mode.set': {
    input: { mode: 'night', guests: false },
    output: MODE_STATES.byPerson,
  },
  presence: {
    input: {},
    output: {
      sharing: true,
      people: [
        { person: MARA.person, name: MARA.name, state: 'home', since: '2026-12-12T08:10:00+01:00' },
        { person: TEO.person, name: TEO.name, state: 'away', since: '2026-12-12T09:00:00+01:00' },
      ],
    },
  },
  'presence.places': {
    input: { action: 'read' },
    output: {
      now: AT,
      revision: 0,
      canEdit: false,
      places: [],
      settings: { sharing: false, history: false, device: false },
      source: 'none',
      people: [],
      visits: [],
    },
  },
  'presence.photo': { input: { action: 'read', person: TEO.person }, output: { jpeg: null } },
  'presence.live': {
    input: { action: 'report', at: AT, point: { latitude: 52.1, longitude: 4.1, accuracyM: 18 } },
    output: {
      now: AT,
      recipients: [],
      locations: [{ person: MARA.person, at: AT, point: { latitude: 52.1, longitude: 4.1, accuracyM: 18 } }],
    },
  },
  'presence.location': {
    input: { action: 'set', recipients: [TEO.person], durationMinutes: 15, place: 'Library' },
    output: {
      now: AT,
      locations: [
        {
          person: MARA.person,
          at: AT,
          expiresAt: '2026-12-12T14:47:00+01:00',
          place: 'Library',
          recipients: [TEO.person],
        },
      ],
    },
  },
  'presence.report': {
    input: { at: 'home', via: 'geofence' },
    output: { sharing: true, state: 'home', since: AT },
  },
  'presence.share.set': {
    input: { sharing: true },
    output: { sharing: true, state: 'unknown', since: null },
  },
  favourites: {
    input: {},
    output: { items: maraFavourites },
  },
  'favourites.set': {
    input: {
      items: [
        { kind: 'value', value: 'kitchen-ceiling.on' },
        { kind: 'value', value: 'kitchen-thermostat.set-to' },
        { kind: 'scene', scene: 'hs_kitchendinneraaa' },
      ],
    },
    output: { items: maraFavourites },
  },
  'lights.off': {
    input: { where: { home: true }, request: 'lights-all-0001' },
    output: { where: { home: true }, switched: 6, alreadyOff: 4, failed: [], at: AT },
  },
} as const;

/** Live `changed` messages added in 2.8. */
export const PEOPLE_2_8_LIVE = {
  mode: { kind: 'changed', what: ['mode'] },
  presence: { kind: 'changed', what: ['presence'] },
  favourites: { kind: 'changed', what: ['favourites'] },
  notify: { kind: 'changed', what: ['notify'] },
} as const;

/** Inputs of 2.8 people-and-automations calls every Home box must refuse with `invalid_input`. */
export const PEOPLE_2_8_REFUSED = [
  {
    call: 'notify.register',
    input: { token: { platform: 'webpush', token: 'https://push.example.com/sub/123456', appId: 'webpush' } },
    why: 'webpush requires p256dh and auth keys',
  },
  {
    call: 'notify.register',
    input: { token: { ...NOTIFY_TOKENS.apns, webPush: NOTIFY_TOKENS.webpush.webPush } },
    why: 'apns takes no webPush keys',
  },
  {
    call: 'notify.register',
    input: {
      token: {
        platform: 'webpush',
        token: 'http://push.example.com/sub/123456',
        appId: 'webpush',
        webPush: NOTIFY_TOKENS.webpush.webPush,
      },
    },
    why: 'webpush endpoint must be https',
  },
  {
    call: 'notify.settings.set',
    input: {},
    why: 'set at least one notification setting',
  },
  {
    call: 'notify.settings.set',
    input: { rules: true, extra: true },
    why: 'strict notification settings input',
  },
  {
    call: 'mode.set',
    input: {},
    why: 'set mode or guests',
  },
  {
    call: 'mode.set',
    input: { mode: 'vacation' },
    why: 'mode is home, away, night or holiday',
  },
  {
    call: 'presence.report',
    input: { at: 'home', via: 'geofence', latitude: 52.37, longitude: 4.89 },
    why: 'never coordinates in presence reports',
  },
  {
    call: 'presence.report',
    input: { at: 'home', via: 'wifi', ssid: 'LindenWiFi' },
    why: 'never network names in presence reports',
  },
  {
    call: 'presence.report',
    input: { at: 'unknown', via: 'manual' },
    why: 'phones report home or away only',
  },
  {
    call: 'presence.share.set',
    input: { sharing: true, person: TEO.person },
    why: 'presence opt-in is only for yourself',
  },
  {
    call: 'favourites.set',
    input: {
      items: [
        { kind: 'value', value: 'kitchen-ceiling.on' },
        { kind: 'value', value: 'kitchen-ceiling.on' },
      ],
    },
    why: 'each favourite at most once',
  },
  {
    call: 'favourites.set',
    input: {
      items: Array.from({ length: 25 }, (_, i) => ({ kind: 'value', value: `light-${i}.on` })),
    },
    why: 'at most 24 favourites per person',
  },
  {
    call: 'lights.off',
    input: { where: { home: false } },
    why: 'home scope is {home: true}',
  },
  {
    call: 'lights.off',
    input: { where: { floor: 'ground', room: 'kitchen' } },
    why: 'pick one scope: home, floor or room',
  },
  {
    call: 'lights.off',
    input: { where: {} },
    why: 'where must name home, a floor or a room',
  },
] as const satisfies readonly { call: HomeCallName; input: unknown; why: string }[];
