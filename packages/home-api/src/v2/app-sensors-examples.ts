/**
 * Examples of Home API 2.27's app sensors (`app-sensors.ts`) in the design's made-up home, Linden Lane. On Thursday
 * 17 December 2026 Mara Okafor binds her phone for a week, battery level and charging, shared with the household. Teo
 * Lindqvist shares his phone's battery level; his binding for his old phone ended on Monday. Ines Rahman keeps her
 * phone's readings to herself, so nobody else sees them. Mara's browser can't bind, Teo's phone can't report to Mara's
 * binding, and coordinates or a network name never get in. `examples.ts` puts `mine` with the rest; the tests read each.
 */
const MARA = { person: 'hp_maraokaforaaaaaa', name: 'Mara Okafor' } as const;
const TEO = { person: 'hp_teolindqvistaaaa', name: 'Teo Lindqvist' } as const;
const NOW = '2026-12-17T09:30:00+01:00';
const WEEK_ON = '2026-12-24T09:30:00+01:00';
const MEASURED = '2026-12-17T09:30:01+01:00';

export const APP_SENSOR_REFS = {
  maraPhone: 'hw_maraphoneaaaaaaa',
  teoPhone: 'hw_teophoneaaaaaaaa',
  teoOldPhone: 'hw_teooldphoneaaaaa',
  maraBinding: 'as_maraphoneaaaaaaa',
  teoBinding: 'as_teophoneaaaaaaaa',
  teoOldBinding: 'as_teooldphoneaaaaa',
  anotherHome: 'as_anotherhomesaaaa',
} as const;

const maraBind = {
  action: 'bind',
  request: 'rq_sensors_mara_1',
  sensors: ['battery_level', 'battery_charging'],
  audience: 'household',
  days: 7,
} as const;

/** Mara's binding as `bind` makes it: this phone's, active, for a week, no readings yet. */
export const APP_SENSOR_MARA = {
  binding: APP_SENSOR_REFS.maraBinding,
  way: APP_SENSOR_REFS.maraPhone,
  device: 'Mara’s Pixel',
  thisOne: true,
  sensors: ['battery_level', 'battery_charging'],
  audience: 'household',
  since: NOW,
  expires: WEEK_ON,
  state: 'active',
  readings: [],
} as const;

const maraReport = {
  action: 'report',
  binding: APP_SENSOR_REFS.maraBinding,
  readings: [
    { sensor: 'battery_level', percent: 64, at: MEASURED },
    { sensor: 'battery_charging', charging: true, at: MEASURED },
  ],
} as const;

const maraRevoke = {
  action: 'revoke',
  request: 'rq_sensors_mara_2',
  binding: APP_SENSOR_REFS.maraBinding,
} as const;

export const APP_SENSOR_EXAMPLES = {
  bind: {
    input: maraBind,
    output: { status: 'bound', request: maraBind.request, again: false, binding: APP_SENSOR_MARA },
  },
  /** The same request after a lost answer: answered as the first time. */
  bindAgain: {
    input: maraBind,
    output: { status: 'bound', request: maraBind.request, again: true, binding: APP_SENSOR_MARA },
  },
  /** The same request id with another choice: refused, nothing bound. */
  bindReused: {
    input: { ...maraBind, audience: 'self' },
    output: { status: 'refused', why: 'request_reused' },
  },
  /** Mara's browser is a way in, but not a phone: it can't bind. */
  bindBrowser: {
    input: { ...maraBind, request: 'rq_sensors_mara_3' },
    output: { status: 'refused', why: 'not_phone' },
  },
  report: {
    input: maraReport,
    output: {
      status: 'reported',
      binding: APP_SENSOR_REFS.maraBinding,
      kept: ['battery_level', 'battery_charging'],
      ignored: [],
    },
  },
  /** The same report sent again after a lost answer: nothing newer, so nothing kept twice. */
  reportAgain: {
    input: maraReport,
    output: {
      status: 'reported',
      binding: APP_SENSOR_REFS.maraBinding,
      kept: [],
      ignored: [
        { sensor: 'battery_level', why: 'older' },
        { sensor: 'battery_charging', why: 'older' },
      ],
    },
  },
  /** Teo's phone names Mara's binding: no borrowed consent, and no word on whether it exists. */
  reportBorrowed: { input: maraReport, output: { status: 'refused', why: 'unknown_ref' } },
  /** Teo's old phone reports after its week ran out: nothing stored. */
  reportEnded: {
    input: {
      action: 'report',
      binding: APP_SENSOR_REFS.teoOldBinding,
      readings: [{ sensor: 'battery_level', percent: 12, at: MEASURED }],
    },
    output: { status: 'refused', why: 'ended' },
  },
  /** Teo's phone shares battery level only: charging is not granted, so nothing of the report is stored. */
  reportNotGranted: {
    input: {
      action: 'report',
      binding: APP_SENSOR_REFS.teoBinding,
      readings: [
        { sensor: 'battery_level', percent: 80, at: MEASURED },
        { sensor: 'battery_charging', charging: false, at: MEASURED },
      ],
    },
    output: { status: 'refused', why: 'not_granted' },
  },
  mine: {
    input: { action: 'mine' },
    output: {
      status: 'mine',
      bindings: [
        {
          ...APP_SENSOR_MARA,
          readings: [
            { sensor: 'battery_level', percent: 64, at: MEASURED, fresh: true },
            { sensor: 'battery_charging', charging: true, at: MEASURED, fresh: true },
          ],
        },
      ],
    },
  },
  /** Teo's own list: his phone, and his old phone's binding, ended and empty. */
  mineTeo: {
    input: { action: 'mine' },
    output: {
      status: 'mine',
      bindings: [
        {
          binding: APP_SENSOR_REFS.teoBinding,
          way: APP_SENSOR_REFS.teoPhone,
          device: 'Teo’s phone',
          thisOne: true,
          sensors: ['battery_level'],
          audience: 'household',
          since: '2026-12-10T20:00:00+01:00',
          expires: '2027-01-09T20:00:00+01:00',
          state: 'active',
          readings: [{ sensor: 'battery_level', percent: 31, at: '2026-12-17T08:40:00+01:00', fresh: false }],
        },
        {
          binding: APP_SENSOR_REFS.teoOldBinding,
          way: APP_SENSOR_REFS.teoOldPhone,
          device: 'Teo’s old phone',
          thisOne: false,
          sensors: ['battery_level'],
          audience: 'self',
          since: '2026-12-07T08:00:00+01:00',
          expires: '2026-12-14T08:00:00+01:00',
          state: 'ended',
          readings: [],
        },
      ],
    },
  },
  /** What everyone reads: Mara's and Teo's phones; Ines keeps hers to herself, so it isn't here. */
  household: {
    input: { action: 'household' },
    output: {
      status: 'household',
      phones: [
        {
          person: MARA.person,
          name: MARA.name,
          device: 'Mara’s Pixel',
          readings: [
            { sensor: 'battery_level', percent: 64, at: MEASURED, fresh: true },
            { sensor: 'battery_charging', charging: true, at: MEASURED, fresh: true },
          ],
        },
        {
          person: TEO.person,
          name: TEO.name,
          device: 'Teo’s phone',
          readings: [{ sensor: 'battery_level', percent: 31, at: '2026-12-17T08:40:00+01:00', fresh: false }],
        },
      ],
      more: 0,
    },
  },
  revoke: {
    input: maraRevoke,
    output: {
      status: 'revoked',
      request: maraRevoke.request,
      again: false,
      binding: APP_SENSOR_REFS.maraBinding,
    },
  },
  revokeAgain: {
    input: maraRevoke,
    output: {
      status: 'revoked',
      request: maraRevoke.request,
      again: true,
      binding: APP_SENSOR_REFS.maraBinding,
    },
  },
  /** A binding of another person or another home: refused, nothing said about it. */
  revokeOther: {
    input: { action: 'revoke', request: 'rq_sensors_mara_4', binding: APP_SENSOR_REFS.anotherHome },
    output: { status: 'refused', why: 'unknown_ref' },
  },
} as const;

export const APP_SENSOR_CALL_EXAMPLES = {
  'app.sensors': APP_SENSOR_EXAMPLES.mine,
} as const;

/** Inputs the call refuses before anything reads them (`invalid_input`). */
export const APP_SENSOR_REFUSED = [
  {
    call: 'app.sensors',
    input: { ...maraBind, person: TEO.person },
    why: 'a binding is only ever for yourself',
  },
  {
    call: 'app.sensors',
    input: { ...maraBind, way: APP_SENSOR_REFS.teoPhone },
    why: 'a binding is only ever for the phone that asks',
  },
  {
    call: 'app.sensors',
    input: { ...maraBind, days: 365 },
    why: 'a binding ends after 1, 7, 30 or 90 days',
  },
  {
    call: 'app.sensors',
    input: { action: 'bind', request: 'rq_sensors_mara_5', sensors: ['battery_level'], days: 7 },
    why: 'who sees it is chosen, never assumed',
  },
  {
    call: 'app.sensors',
    input: {
      action: 'bind',
      request: 'rq_sensors_mara_5',
      sensors: ['battery_level'],
      audience: 'household',
    },
    why: 'how long is chosen, never assumed',
  },
  {
    call: 'app.sensors',
    input: { ...maraBind, sensors: [] },
    why: 'a binding grants at least one sensor',
  },
  {
    call: 'app.sensors',
    input: { ...maraBind, sensors: ['battery_level', 'battery_level'] },
    why: 'each sensor once',
  },
  {
    call: 'app.sensors',
    input: { ...maraBind, sensors: ['location'] },
    why: 'never where the phone is',
  },
  {
    call: 'app.sensors',
    input: { ...maraBind, sensors: ['wifi_ssid'] },
    why: 'never a network name',
  },
  {
    call: 'app.sensors',
    input: { ...maraBind, sensors: ['sensor.pixel_steps'] },
    why: 'never a name a phone makes up',
  },
  {
    call: 'app.sensors',
    input: { ...maraBind, audience: 'rules' },
    why: 'rules don’t read app sensors in this minor',
  },
  {
    call: 'app.sensors',
    input: {
      ...maraReport,
      readings: [{ sensor: 'battery_level', percent: 64, at: MEASURED, latitude: 52.37, longitude: 4.89 }],
    },
    why: 'never coordinates in a reading',
  },
  {
    call: 'app.sensors',
    input: {
      ...maraReport,
      readings: [{ sensor: 'battery_level', percent: 64, at: MEASURED, ssid: 'LindenWiFi' }],
    },
    why: 'never a network name in a reading',
  },
  {
    call: 'app.sensors',
    input: { ...maraReport, readings: [{ sensor: 'battery_level', percent: 64.5, at: MEASURED }] },
    why: 'a battery level is a whole percent',
  },
  {
    call: 'app.sensors',
    input: { ...maraReport, readings: [{ sensor: 'battery_level', percent: 101, at: MEASURED }] },
    why: 'a battery level is 0 to 100',
  },
  {
    call: 'app.sensors',
    input: { ...maraReport, readings: [{ sensor: 'battery_charging', charging: 'yes', at: MEASURED }] },
    why: 'charging is yes or no',
  },
  {
    call: 'app.sensors',
    input: {
      ...maraReport,
      readings: [
        { sensor: 'battery_level', percent: 64, at: MEASURED },
        { sensor: 'battery_level', percent: 63, at: MEASURED },
      ],
    },
    why: 'one reading per sensor',
  },
  {
    call: 'app.sensors',
    input: { ...maraReport, readings: [{ sensor: 'battery_level', percent: 64 }] },
    why: 'a reading says when it was measured',
  },
  {
    call: 'app.sensors',
    input: { action: 'household', person: TEO.person },
    why: 'the household list is everyone’s, never one person’s private readings',
  },
] as const;
