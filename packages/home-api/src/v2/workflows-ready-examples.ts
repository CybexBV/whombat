/**
 * Examples of Home API 2.57 in the same made-up home as 2.33's (`workflows-examples.ts`): one floor that heats and cools
 * on a heat pump, two loops behind an upstairs supply valve, a room set by its thermostat and one by a schedule. The
 * garden's are in `workflows-water-ready-examples.ts`. Nothing here is released or live: every state says so.
 */
import { LIVING_ZONE, WORKFLOW_PEOPLE, WORKFLOW_REFS } from './workflows-examples.js';

const AT = '2026-12-17T07:30:00+01:00';
const HASH = (c: string) => c.repeat(64);

/* Climate setup --------------------------------------------------------------------------------------------------- */

/** The heat pump's own heat/cool object, which Home writes and reads back on its status address. */
export const PUMP_MODE = {
  id: 'pump-mode',
  name: 'Heat pump heating or cooling',
  role: 'selector',
  deviceId: 'heat-pump',
  valueId: 'heat-pump.heat-cool',
  feedbackValueId: 'heat-pump.running-mode',
  feedbackTimeoutS: 300,
  write: { as: 'heat_cool' },
} as const;

/** One floor: the mean outdoor temperature decides, the heat pump's own state proves. */
export const FLOOR_CIRCUIT = {
  id: 'floor',
  name: 'Floor',
  mode: 'changeover',
  source: 'heat-pump',
  circulator: 'floor-pump',
  maxValvesMoving: 2,
  changeover: {
    decision: { by: 'outdoor', coolFromC: 21, heatFromC: 14, averageHours: 24 },
    mode: {
      valueId: 'heat-pump.running-mode',
      says: {
        as: 'words',
        heating: ['heating'],
        cooling: ['cooling'],
        neither: ['hot_water', 'defrost', 'standby'],
      },
      maxAgeS: 900,
    },
    selectors: ['pump-mode'],
    settleS: 900,
    minHoursBetween: 24,
  },
  supply: { valueId: 'floor-supply.temperature', heatingMinC: 24, coolingMaxC: 21, pipeMarginC: 2 },
  minOpenValves: 2,
} as const;

/** The living room heats and cools through the same loop, as its thermostat is set. */
export const LIVING_BOTH = {
  ...LIVING_ZONE,
  name: 'Living room',
  heating: { ...LIVING_ZONE.heating, maxSurfaceC: 28 },
  cooling: { circuit: 'floor', valves: ['living-valve'], comfortC: 24, hysteresisC: 0.6, dewMarginC: 2 },
  target: {
    from: 'thermostat',
    setpointValueId: 'living-thermostat.set-to',
    coolSetpointValueId: null,
    coolingAboveC: 3,
  },
} as const;

export const UPSTAIRS_GROUP = {
  id: 'upstairs',
  name: 'Upstairs',
  circuit: 'floor',
  supplyValve: 'upstairs-supply',
  zones: ['bedroom', 'study'],
} as const;

export const BEDROOM_WEEK = {
  id: 'bedrooms',
  name: 'Bedrooms',
  timeZone: 'Europe/Amsterdam',
  blocks: [
    { days: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'], at: '06:30', heatC: 18.5, coolC: 24 },
    { days: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'], at: '22:00', heatC: 16.5, coolC: 23 },
  ],
} as const;

/** A relay with a thermal head: it has no position, so it counts as open four minutes after its contact closes. */
export const STUDY_HEAD = {
  id: 'study-valve',
  role: 'valve',
  deviceId: 'loop-relay',
  valueId: 'loop-relay.on-2',
  feedbackValueId: 'loop-relay.contact-2',
  feedbackTimeoutS: 30,
  openPercent: 100,
  openMinPercent: 100,
  closedMaxPercent: 0,
  drive: { by: 'switch', travelS: 240 },
} as const;

export const CLIMATE_READY_ITEMS = [
  { section: 'equipment', item: PUMP_MODE },
  { section: 'equipment', item: STUDY_HEAD },
  { section: 'circuit', item: FLOOR_CIRCUIT },
  { section: 'zone', item: LIVING_BOTH },
  { section: 'group', item: UPSTAIRS_GROUP },
  { section: 'schedule', item: BEDROOM_WEEK },
] as const;

/* Climate status -------------------------------------------------------------------------------------------------- */

const climate = { kind: 'climate', revision: 12, checked: AT, next: null } as const;
export const CLIMATE_CIRCUITS = {
  part: 'circuits',
  ...climate,
  circuits: [
    {
      circuit: 'floor',
      name: 'Floor',
      changes: true,
      now: 'heating',
      want: 'heating',
      decidedBy: 'outdoor',
      chosen: null,
      phase: 'steady',
      phaseSince: '2026-10-02T05:10:00+02:00',
      waits: null,
      notBefore: null,
      outdoorMeanC: 5.1,
      supplyC: 31.4,
      open: 3,
      simulated: true,
    },
  ],
} as const;
/** Spring, halfway: Teun chose cooling, the source is off and the pump still carries the last heat away. */
export const CLIMATE_CIRCUIT_CHANGING = {
  ...CLIMATE_CIRCUITS.circuits[0],
  want: 'cooling',
  decidedBy: 'person',
  chosen: { by: WORKFLOW_PEOPLE.teun, until: null },
  phase: 'run_on',
  phaseSince: AT,
} as const;

export const CLIMATE_COMFORT = {
  part: 'comfort',
  ...climate,
  comfort: [
    {
      zone: 'living',
      name: 'Living room',
      room: 'Living room',
      temperatureC: 20.1,
      humidityPct: 46,
      surfaceC: 24.3,
      dewPointC: 8.1,
      heatToC: 20.5,
      coolToC: 23.5,
      from: 'thermostat',
      until: null,
      setpoint: 'living-thermostat.set-to',
      energyC: 0,
      does: 'heats',
      why: null,
    },
    {
      zone: 'study',
      name: 'Study',
      room: 'Study',
      temperatureC: null,
      humidityPct: null,
      surfaceC: null,
      dewPointC: null,
      heatToC: 18.5,
      coolToC: 24,
      from: 'schedule',
      until: '2026-12-17T22:00:00+01:00',
      setpoint: null,
      energyC: 0,
      does: 'waits',
      why: 'no_reading',
    },
  ],
} as const;

export const CLIMATE_OWNERS = {
  part: 'owners',
  ...climate,
  owners: [
    {
      valueId: 'living-valve.position',
      item: { item: 'equipment', id: 'living-valve' },
      device: 'Living room loop',
      room: 'Living room',
      writers: ['climate', 'floor_rule'],
      sends: 'floor_rule',
      outside: false,
      conflict: true,
    },
  ],
} as const;

export const CLIMATE_COMPARE = {
  part: 'compare',
  ...climate,
  compare: [
    {
      equipment: 'living-valve',
      since: '2026-12-10T07:30:00+01:00',
      sameMinutes: 9_612,
      differentMinutes: 341,
      unknownMinutes: 127,
      last: {
        at: '2026-12-16T18:05:00+01:00',
        minutes: 22,
        home: true,
        equipment: false,
        reason: 'comfort_heat',
      },
    },
  ],
} as const;

/* Checks ---------------------------------------------------------------------------------------------------------- */

const SESSION = 'ws_livingvalveaaaaa';
const step = (name: string, kind: 'do' | 'watch' | 'answer' | 'measure', over: object = {}) => ({
  step: name,
  kind,
  state: 'made' as const,
  at: AT,
  yes: null,
  measured: null,
  ...over,
});
/** Iris turned the valve's lever; Home saw it open and now waits for it to close. */
export const CHECK_SESSION = {
  session: SESSION,
  kind: 'climate',
  check: 'valve_moves',
  item: { item: 'equipment', id: 'living-valve' },
  valueId: null,
  steps: [
    step('closed_first', 'watch'),
    step('opened', 'watch'),
    step('right_room', 'answer', { yes: true }),
    step('closed', 'watch', { state: 'now', at: null }),
  ],
  facts: [
    { fact: 'opened_in', value: 94, unit: 's', ok: true },
    { fact: 'report_delay', value: 3, unit: 's', ok: true },
    { fact: 'highest', value: 100, unit: '%', ok: true },
  ],
  readings: [
    { valueId: 'living-valve.measured', reading: { kind: 'number', value: 100, unit: '%' }, at: AT },
  ],
  moved: 'by_hand',
  started: '2026-12-17T07:26:00+01:00',
  expires: '2026-12-17T08:26:00+01:00',
  mayPass: false,
} as const;

/** What the made-up home's box keeps of a finished check. It says nothing about a review or a release. */
export const CHECK_RECORD = {
  record: 'wr_livingvalveaaaaa',
  kind: 'climate',
  check: 'valve_moves',
  item: { item: 'equipment', id: 'living-valve' },
  valueId: null,
  where: 'home',
  verdict: 'passed',
  by: WORKFLOW_PEOPLE.iris,
  witness: null,
  note: null,
  started: '2026-12-17T07:26:00+01:00',
  ended: '2026-12-17T07:34:00+01:00',
  moved: 'by_hand',
  steps: [
    step('closed_first', 'watch'),
    step('opened', 'watch'),
    step('right_room', 'answer', { yes: true }),
    step('closed', 'watch'),
  ],
  facts: [
    { fact: 'opened_in', value: 94, unit: 's', ok: true },
    { fact: 'closed_in', value: 101, unit: 's', ok: true },
    { fact: 'report_delay', value: 3, unit: 's', ok: true },
    { fact: 'highest', value: 100, unit: '%', ok: true },
    { fact: 'lowest', value: 0, unit: '%', ok: true },
  ],
  samples: 41,
  setup: WORKFLOW_REFS.climateDigest,
  binding: HASH('4'),
  build: '0.2.0-example',
  before: null,
  hash: HASH('7'),
  current: true,
} as const;

export const CHECKS_LIST = {
  status: 'checks',
  kind: 'climate',
  revision: 12,
  bench: false,
  checks: [
    {
      check: 'valve_moves',
      item: { item: 'equipment', id: 'living-valve' },
      valueId: null,
      where: 'home',
      state: 'open',
      record: null,
      at: null,
    },
    {
      check: 'own_protection',
      item: { item: 'equipment', id: 'heat-pump' },
      valueId: null,
      where: 'home',
      state: 'missing',
      record: null,
      at: null,
    },
    {
      check: 'changeover_order',
      item: { item: 'circuit', id: 'floor' },
      valueId: null,
      where: 'bench',
      state: 'missing',
      record: null,
      at: null,
    },
  ],
  counts: { home: 14, homePassed: 3, bench: 9 },
  open: SESSION,
  next: null,
} as const;

/* Going live ------------------------------------------------------------------------------------------------------ */

export const LIVE_BLOCKED = {
  status: 'refused',
  why: 'live_blocked',
  revision: 12,
  blockers: [
    { blocker: 'independent_safety_review', item: null, check: null, by: 'nobody' },
    { blocker: 'physical_validation', item: null, check: null, by: 'nobody' },
    {
      blocker: 'check_missing',
      item: { item: 'equipment', id: 'heat-pump' },
      check: 'own_protection',
      by: 'at_equipment',
    },
  ],
} as const;

export const WORKFLOW_READY_CALL_EXAMPLES = {
  'workflows.checks': {
    input: { action: 'watch', kind: 'climate', session: SESSION },
    output: { status: 'session', session: CHECK_SESSION },
  },
  'workflows.live': {
    input: {
      action: 'go_live',
      kind: 'climate',
      revision: 12,
      digest: WORKFLOW_REFS.climateDigest,
      accept: [],
      request: 'live-floor-0001',
    },
    output: LIVE_BLOCKED,
  },
  'workflows.candidates': {
    input: { kind: 'climate', for: 'valve' },
    output: {
      status: 'candidates',
      kind: 'climate',
      for: 'valve',
      candidates: [
        {
          valueId: 'living-valve.position',
          deviceId: 'living-valve',
          device: 'Living room loop',
          room: 'Living room',
          reading: { kind: 'number', value: 100, unit: '%' },
          at: AT,
          op: 'level',
          measuredBy: 'living-valve.measured',
          writers: ['floor_rule'],
          ownLimit: null,
          issues: ['other_writer'],
        },
      ],
      next: null,
    },
  },
} as const;
