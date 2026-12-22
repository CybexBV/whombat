/**
 * Examples of Home API 2.33 in a made-up home (Elm Court, invented): underfloor heating in two zones on a heat pump with
 * a floor pump and a ventilation unit; a garden with beds and a lawn on a well pump; a car charger on the drive and a
 * switched socket in the garage, sharing the house's connection. Iris owns the home, Teun is an admin, Lot a member Iris
 * let water the beds for a month; Ruben's grant stopped opening anything when he became an admin. Everything is
 * rehearsed on simulated equipment. `examples.ts` puts these with the rest.
 */
import type { HomeCallName } from './calls.js';
import type { WorkflowReadyCallName } from './workflows-ready-calls.js';

const AT = '2026-12-17T07:30:00+01:00';
const LIVE = {
  effects: 'simulated',
  outstanding: ['independent_safety_review', 'physical_validation'],
} as const;

export const WORKFLOW_PEOPLE = {
  iris: 'hp_irisbakkeraaaaaa',
  teun: 'hp_teunvermeulenaaa',
  lot: 'hp_lotdewitaaaaaaaa',
  ruben: 'hp_rubenkoksaaaaaaa',
} as const;

export const WORKFLOW_REFS = {
  climateDigest: '5b0e7d6c2f4a9e18c3d7b2a60f9e4c1d8a7b6e5f4c3d2b1a09f8e7d6c5b4a392',
  waterDigest: '9c41e07d2b6a5f38e1c0d9b7a6f5e4d3',
  chargingDigest: 'e3b9a7c5d1f20486a9c3e5b7d1f2a4c6e8b0d2f4a6c8e0b2d4f6a8c0e2b4d6f8',
  confirm: '0d9c8b7a6f5e4d3c2b1a0f9e8d7c6b5a4f3e2d1c0b9a8f7e6d5c4b3a2f1e0d9c',
  undo: 'wu_ZWxtLWNvdXJ0LXdhdGVyMQ',
  lawnRun: 'k1-4e2b9d0a',
  bedsRun: 'k2-9f3a1c7e',
  lotBeds: 'wg_lotbedsaaaaaaaaa',
  rubenDrive: 'wg_rubendriveaaaaaa',
  drivePaid: 'pay-3fa9c1d27e5b8a04',
  driveWithheld: 'pay-81c0e4b79d2a6f35',
} as const;

/* Setup ----------------------------------------------------------------------------------------------------------- */

/** The living room's zone: one floor-probe for dew point, heating only. */
export const LIVING_ZONE = {
  id: 'living',
  temperatures: ['living-sensor.temperature', 'hall-sensor.temperature'],
  humidity: 'living-sensor.humidity',
  surface: 'floor-probe.temperature',
  maxSpreadC: 2,
  heating: {
    circuit: 'floor',
    valves: ['living-valve'],
    comfortC: 20.5,
    hysteresisC: 0.6,
    frostC: 7,
    overheatC: 26,
  },
  cooling: null,
} as const;

/** The living room's valve: it opens to 100 % and reads its position back on a value of its own. */
export const LIVING_VALVE = {
  id: 'living-valve',
  role: 'valve',
  deviceId: 'living-valve',
  valueId: 'living-valve.position',
  feedbackValueId: 'living-valve.measured',
  feedbackTimeoutS: 120,
  openPercent: 100,
  openMinPercent: 60,
  closedMaxPercent: 3,
} as const;

/** The well: a pump with its power measured, and a meter that proves a stop. */
export const WELL_SUPPLY = {
  id: 'well',
  name: 'Well',
  meter: {
    valueId: 'garden-meter.volume',
    maxAgeS: 60,
    confirmLitres: 2,
    windowS: 30,
    maxLitresPerMinute: 40,
    leakLitres: 0.5,
    stopWindowS: 20,
  },
  pump: {
    output: { deviceId: 'well-pump', valueId: 'well-pump.on', operation: 'switch' },
    power: { valueId: 'well-pump.power', runningMinW: 300, stoppedMaxW: 20, maxAgeS: 60 },
    maxRunS: 1800,
    minRestS: 60,
  },
} as const;

export const BEDS_ZONE = {
  id: 'beds',
  name: 'Beds',
  supplyId: 'well',
  output: { deviceId: 'beds-valve', valueId: 'beds-valve.on', operation: 'switch' },
  feedback: { valueId: 'beds-flow.on', reading: 'on', maxAgeS: 60 },
  maxRunS: 1200,
  maxDailyS: 2400,
  manualHoldS: 3600,
} as const;

/**
 * The beds as the well's pump needs them (Home API 2.43): their feedback is a flow switch, which shows water only once
 * the pump runs, so the Home box proves the opening by the valve's own reading and then waits for water.
 */
export const BEDS_FLOW_ZONE = {
  ...BEDS_ZONE,
  feedback: { ...BEDS_ZONE.feedback, measures: 'flow' },
} as const;

/** The drive's charger: current control from 6 to 16 A, a tariff gate, and a price for each measured session. */
export const DRIVE_CHARGER = {
  id: 'drive',
  deviceId: 'drive-charger',
  effects: 'simulated',
  words: {
    switch: 'charge',
    current: 'set-current',
    state: 'state',
    mode: 'mode',
    power: 'power',
    energy: 'energy',
  },
  limits: {
    minCurrentA: 6,
    maxCurrentA: 16,
    nominalCurrentA: null,
    maxPowerW: 11000,
    maxSessionKwh: 40,
    maxSessionMinutes: 600,
    maxStartsPerSession: 3,
    restartBackoffS: 300,
    flowingW: 500,
    idleW: 50,
  },
  tariff: { maxImportPerKwh: 0.25, currency: 'EUR' },
  meter: { powerValueId: 'drive-meter.power', maxAgeS: 30 },
  payment: { pricePerKwhMinor: 28, currency: 'EUR' },
  alerts: { minRole: 'owner', quiet: 'respect' },
} as const;

export const HOUSE_SUPPLY = {
  id: 'house',
  chargers: ['drive', 'garage'],
  phaseValueIds: ['grid.l1-current', 'grid.l2-current', 'grid.l3-current'],
  limitA: 25,
  recoverMarginA: 3,
  maxAgeS: 30,
} as const;

/** The dry run of the climate draft: nothing blocks, so a token comes with it. */
export const CLIMATE_PREVIEW = {
  status: 'preview',
  kind: 'climate',
  revision: 12,
  draft: 6,
  digest: WORKFLOW_REFS.climateDigest,
  issues: [{ path: 'equipment[3]', code: 'not_ready', blocking: false }],
  issuesMore: 0,
  changes: [
    { section: 'zone', added: 0, changed: 1, removed: 0 },
    { section: 'equipment', added: 1, changed: 0, removed: 0 },
  ],
  writes: [
    {
      item: { item: 'equipment', id: 'living-valve' },
      valueId: 'living-valve.position',
      op: 'level',
      measuredBy: ['living-valve.measured'],
    },
    {
      item: { item: 'equipment', id: 'heat-pump' },
      valueId: 'heat-pump.on',
      op: 'switch',
      measuredBy: ['heat-pump.running'],
    },
  ],
  writesMore: 0,
  dryRun: [
    {
      item: { item: 'equipment', id: 'living-valve' },
      valueId: 'living-valve.position',
      command: { op: 'level', percent: 100 },
      reason: 'comfort_heat',
      protective: false,
    },
  ],
  dryRunMore: 0,
  live: LIVE,
  confirm: WORKFLOW_REFS.confirm,
  expires: '2026-12-17T07:35:00+01:00',
} as const;

/** The same draft before the floor pump's feedback was fixed: it would only echo the command, so nothing saves. */
export const CLIMATE_PREVIEW_BLOCKED = {
  ...CLIMATE_PREVIEW,
  draft: 5,
  issues: [{ path: 'equipment[2].feedbackValueId', code: 'feedback_not_independent', blocking: true }],
  confirm: null,
  expires: null,
} as const;

/* Status ---------------------------------------------------------------------------------------------------------- */

export const WATER_SUMMARY = {
  part: 'summary',
  kind: 'water',
  revision: 41,
  checked: AT,
  setup: 'on',
  digest: WORKFLOW_REFS.waterDigest,
  live: LIVE,
  step: { at: AT, outcome: 'ran' },
  feeds: [
    {
      feed: 'weather',
      needed: true,
      granted: true,
      sources: 1,
      freshness: 'stale',
      at: '2026-12-17T06:40:00+01:00',
    },
  ],
  counts: { gaps: 3, staleInputs: 1, activeInterlocks: 0, holds: 1, faults: 1, queued: 1, running: 1 },
  gaps: [
    {
      gap: 'input_stale',
      item: { item: 'system', id: null },
      path: null,
      repair: 'check_input',
      by: 'admin',
    },
    {
      gap: 'fault_latched',
      item: { item: 'zone', id: 'lawn' },
      path: null,
      repair: 'clear_fault',
      by: 'admin',
    },
    { gap: 'live_blocked', item: null, path: null, repair: 'code_release', by: 'nobody' },
  ],
} as const;

export const WATER_QUEUE = {
  part: 'queue',
  kind: 'water',
  revision: 41,
  checked: AT,
  queue: [
    {
      entry: WORKFLOW_REFS.bedsRun,
      zone: 'beds',
      supply: 'well',
      seconds: 600,
      source: 'manual',
      program: null,
      by: WORKFLOW_PEOPLE.lot,
      queued: '2026-12-17T07:29:40+01:00',
    },
  ],
  next: null,
} as const;

export const WATER_INPUTS = {
  part: 'inputs',
  kind: 'water',
  revision: 41,
  checked: AT,
  inputs: [
    {
      valueId: null,
      feed: 'weather',
      role: 'weather',
      usedBy: [{ item: 'system', id: null }],
      freshness: 'stale',
      at: '2026-12-17T06:40:00+01:00',
      reading: null,
    },
    {
      valueId: 'garden-air.temperature',
      feed: null,
      role: 'outdoor',
      usedBy: [{ item: 'system', id: null }],
      freshness: 'fresh',
      at: '2026-12-17T07:29:00+01:00',
      reading: { kind: 'number', value: 6.5, unit: '°C' },
    },
  ],
  next: null,
} as const;

export const CLIMATE_ZONES = {
  part: 'zones',
  kind: 'climate',
  revision: 12,
  checked: AT,
  zones: [
    {
      zone: 'living',
      sensors: 'ok',
      heat: true,
      cool: false,
      frost: false,
      overheat: false,
      dewBlocked: false,
    },
    {
      zone: 'bedroom',
      sensors: 'contradictory',
      heat: false,
      cool: false,
      frost: false,
      overheat: false,
      dewBlocked: false,
    },
  ],
  next: null,
} as const;

export const CLIMATE_HOLDS = {
  part: 'holds',
  kind: 'climate',
  revision: 12,
  checked: AT,
  holds: [
    {
      item: { item: 'equipment', id: 'bedroom-valve' },
      hold: 'override',
      until: '2026-12-17T21:00:00+01:00',
      by: WORKFLOW_PEOPLE.teun,
    },
  ],
  next: null,
} as const;

export const CLIMATE_REHEARSAL = {
  part: 'rehearsal',
  kind: 'climate',
  revision: 12,
  checked: AT,
  records: [
    {
      at: '2026-12-17T07:29:30+01:00',
      item: { item: 'equipment', id: 'heat-pump' },
      valueId: 'heat-pump.on',
      command: { op: 'switch', on: true },
      reason: 'comfort_heat',
      protective: false,
      outcome: 'recorded',
      refusal: null,
      simulated: true,
    },
  ],
  next: null,
} as const;

export const CHARGERS = {
  part: 'chargers',
  kind: 'charging',
  revision: 9,
  checked: AT,
  chargers: [
    {
      charger: 'drive',
      enabled: true,
      phase: 'active',
      session: {
        opened: '2026-12-17T06:55:00+01:00',
        firstStart: '2026-12-17T07:00:00+01:00',
        energyKwh: 4.2,
        measured: true,
        starts: 1,
      },
      blocks: [],
      override: null,
      confirmedCurrentA: 10,
      stopReason: null,
      simulated: true,
    },
    {
      charger: 'garage',
      enabled: true,
      phase: 'idle',
      session: null,
      blocks: ['tariff_high', 'supply_headroom'],
      override: { kind: 'pause', until: '2026-12-17T09:30:00+01:00' },
      confirmedCurrentA: null,
      stopReason: null,
      simulated: true,
    },
  ],
  next: null,
} as const;

/* Grants and payments --------------------------------------------------------------------------------------------- */

export const WORKFLOW_GRANTS = [
  {
    grant: WORKFLOW_REFS.lotBeds,
    person: WORKFLOW_PEOPLE.lot,
    name: 'Lot',
    role: 'member',
    roleNow: 'member',
    kind: 'water',
    item: 'beds',
    ops: ['run', 'hold'],
    from: AT,
    until: '2027-01-16T07:30:00+01:00',
  },
  {
    grant: WORKFLOW_REFS.rubenDrive,
    person: WORKFLOW_PEOPLE.ruben,
    name: 'Ruben',
    role: 'member',
    roleNow: 'admin',
    kind: 'charging',
    item: 'drive',
    ops: ['pause'],
    from: '2026-12-01T09:00:00+01:00',
    until: '2027-01-30T09:00:00+01:00',
  },
] as const;

export const PAYMENT_REQUESTS = [
  {
    request: WORKFLOW_REFS.drivePaid,
    charger: 'drive',
    session: 'drive-14-mj0q2x7c',
    status: 'awaiting_review',
    energyKwh: 18.346,
    pricePerKwhMinor: 28,
    currency: 'EUR',
    amountMinor: 514,
    withheld: null,
    created: '2026-12-16T22:10:00+01:00',
    closed: null,
    closedBy: null,
  },
  {
    request: WORKFLOW_REFS.driveWithheld,
    charger: 'drive',
    session: 'drive-13-mj01a9k2',
    status: 'withheld',
    energyKwh: null,
    pricePerKwhMinor: 28,
    currency: 'EUR',
    amountMinor: null,
    withheld: 'unmeasured',
    created: '2026-12-15T21:05:00+01:00',
    closed: null,
    closedBy: null,
  },
] as const;

/* The calls ------------------------------------------------------------------------------------------------------- */

export const WORKFLOW_CALL_EXAMPLES = {
  workflows: { input: { kind: 'water', part: 'summary' }, output: WATER_SUMMARY },
  'workflows.setup': {
    input: { kind: 'climate', action: 'put', draft: 5, put: { section: 'zone', item: LIVING_ZONE } },
    output: {
      status: 'draft',
      kind: 'climate',
      draft: 6,
      base: { revision: 12, digest: WORKFLOW_REFS.climateDigest },
      changed: AT,
      counts: [
        { section: 'equipment', items: 5 },
        { section: 'circuit', items: 1 },
        { section: 'zone', items: 2 },
        { section: 'interlock', items: 1 },
      ],
      replaced: false,
    },
  },
  'workflows.control': {
    input: { action: 'water.run', revision: 41, request: 'run-beds-0001', zone: 'beds', seconds: 600 },
    output: {
      status: 'done',
      action: 'water.run',
      request: 'run-beds-0001',
      again: false,
      revision: 42,
      at: AT,
      entry: WORKFLOW_REFS.bedsRun,
      until: null,
    },
  },
  'workflows.grants': {
    input: {
      action: 'set',
      revision: 7,
      person: WORKFLOW_PEOPLE.lot,
      kind: 'water',
      item: 'beds',
      ops: ['run', 'hold'],
      days: 30,
    },
    output: { status: 'granted', revision: 8, grant: WORKFLOW_GRANTS[0] },
  },
  'workflows.payments': {
    input: { action: 'list' },
    output: { status: 'requests', revision: 3, connection: 'none', requests: PAYMENT_REQUESTS, next: null },
  },
} as const satisfies {
  /** The three calls of 2.57 have theirs in `workflows-ready-examples.ts`. */
  [N in Exclude<Extract<HomeCallName, `workflows${string}`>, WorkflowReadyCallName>]: {
    input: unknown;
    output: unknown;
  };
};

const setupPut = WORKFLOW_CALL_EXAMPLES['workflows.setup'].input;
const grantSet = WORKFLOW_CALL_EXAMPLES['workflows.grants'].input;
const run = WORKFLOW_CALL_EXAMPLES['workflows.control'].input;

/** Inputs the Home box refuses before anything else (`invalid_input`). */
export const WORKFLOWS_REFUSED = [
  { call: 'workflows', input: { kind: 'water', part: 'zones' }, why: 'a part of another family' },
  { call: 'workflows', input: { kind: 'charging', part: 'payments' }, why: 'payments are apart' },
  {
    call: 'workflows.setup',
    input: { kind: 'water', action: 'put', draft: 2, put: { section: 'config', item: { mode: 'live' } } },
    why: 'one typed item, never a whole document',
  },
  {
    call: 'workflows.setup',
    input: {
      kind: 'charging',
      action: 'put',
      draft: 2,
      put: { section: 'charger', item: { ...DRIVE_CHARGER, effects: 'live' } },
    },
    why: 'a charger’s effects are simulated',
  },
  {
    call: 'workflows.setup',
    input: {
      kind: 'water',
      action: 'put',
      draft: 2,
      put: {
        section: 'settings',
        item: {
          id: 'garden',
          name: 'Garden',
          timeZone: 'Europe/Amsterdam',
          mode: 'live',
          feedbackTimeoutS: 60,
          stopConfirmS: 120,
          maxActiveZones: 1,
          queueTtlMinutes: 120,
        },
      },
    },
    why: 'no mode in the settings: a save is off, switching on rehearses',
  },
  {
    call: 'workflows.setup',
    input: {
      ...setupPut,
      put: { section: 'zone', item: { ...LIVING_ZONE, heating: { ...LIVING_ZONE.heating, frostC: 20 } } },
    },
    why: 'frost at least 1 °C below comfort',
  },
  {
    call: 'workflows.setup',
    input: {
      ...setupPut,
      put: { section: 'equipment', item: { ...LIVING_VALVE, valueId: 'heat-pump.on' } },
    },
    why: 'a value of its own device',
  },
  {
    call: 'workflows.setup',
    input: {
      kind: 'water',
      action: 'put',
      draft: 2,
      put: { section: 'zone', item: { ...BEDS_ZONE, maxRunS: 7201 } },
    },
    why: 'a zone runs at most two hours',
  },
  {
    call: 'workflows.setup',
    input: {
      kind: 'water',
      action: 'put',
      draft: 2,
      put: {
        section: 'zone',
        item: { ...BEDS_ZONE, feedback: { ...BEDS_ZONE.feedback, measures: 'position' } },
      },
    },
    why: 'a valve’s position is said by leaving `measures` out',
  },
  {
    call: 'workflows.setup',
    input: {
      kind: 'charging',
      action: 'put',
      draft: 2,
      put: { section: 'supply', item: { ...HOUSE_SUPPLY, recoverMarginA: 13 } },
    },
    why: 'a margin of at most half the limit',
  },
  {
    call: 'workflows.setup',
    input: { kind: 'climate', action: 'enable', revision: 12, digest: 'live', request: 'enable-0001' },
    why: 'switched on only by the digest reviewed',
  },
  { call: 'workflows.control', input: { ...run, seconds: 10 }, why: 'a run of at least 30 seconds' },
  {
    call: 'workflows.control',
    input: {
      action: 'climate.override',
      revision: 12,
      request: 'override-0001',
      equipment: 'bedroom-valve',
      minutes: 1441,
    },
    why: 'an override of at most a day',
  },
  {
    call: 'workflows.control',
    input: { action: 'water.stop_all', request: 'stop-all-0001', person: WORKFLOW_PEOPLE.lot },
    why: 'the asker is the session’s, never the input’s',
  },
  {
    call: 'workflows.control',
    input: {
      action: 'water.run',
      revision: 41,
      request: 'run-beds-0002',
      zone: 'beds',
      seconds: 600,
      command: 'on',
    },
    why: 'no raw command',
  },
  {
    call: 'workflows.control',
    input: { action: 'climate.interlock.lift', revision: 12, request: 'lift-0001' },
    why: 'no control lifts an interlock',
  },
  { call: 'workflows.grants', input: { ...grantSet, role: 'admin' }, why: 'the role is the box’s own' },
  {
    call: 'workflows.grants',
    input: { ...grantSet, kind: 'climate', ops: ['run'] },
    why: 'operations of its family',
  },
  { call: 'workflows.grants', input: { ...grantSet, days: 91 }, why: 'at most 90 days' },
  {
    call: 'workflows.payments',
    input: { action: 'close', revision: 3, request: WORKFLOW_REFS.drivePaid, decision: 'paid' },
    why: 'Home never pays',
  },
  {
    call: 'workflows.payments',
    input: { action: 'submit', request: WORKFLOW_REFS.drivePaid },
    why: 'no payment connection',
  },
] as const satisfies readonly { call: HomeCallName; input: unknown; why: string }[];
