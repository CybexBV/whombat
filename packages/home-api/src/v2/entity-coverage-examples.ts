/**
 * Examples of Home API 2.27's entity coverage (`entity-coverage.ts`), in the design's made-up home: Linden Lane, owned
 * by Mara Okafor, with Ines Rahman as an admin. Bring in read the house on Tuesday 15 December 2026 and froze the first
 * baseline by itself that evening; on Wednesday Mara froze a second one after a reimport, which kept the first one's
 * score. On Thursday 17 December 24 of the baseline's 200 entries are independent: the hall temperature among them.
 * The bedroom lamp still goes through Home Assistant, the thermostat schedule needs a vendor account Home hasn't got,
 * the garden's soil moisture reading went stale, the porch motion sensor changed since the baseline and Mara's phone
 * battery has nothing in Home standing for it yet. Mara accepts the porch sensor's change into a third baseline. A
 * second, made-up home that hasn't frozen anything yet, and a new home that hasn't brought anything in, show what
 * there is before a baseline: no score and no percentage. `examples.ts` puts the summary with the rest; the tests read
 * each.
 */
const READ = '2026-12-17T09:00:00+01:00';
const FIRST_FROZEN = '2026-12-15T21:00:00+01:00';
const SECOND_FROZEN = '2026-12-16T18:00:00+01:00';
const NOW = '2026-12-17T09:30:00+01:00';
const EXPIRES = '2026-12-17T09:35:00+01:00';
const ACCEPTED = '2026-12-17T09:31:00+01:00';
const OBSERVED = '2026-12-16T20:00:00+01:00';
const REVISION = 41;

export const ENTITY_REFS = {
  hallTemperature: 'ec_halltemperaturea',
  bedroomLamp: 'ec_bedroomlampaaaaa',
  thermostatSchedule: 'ec_thermostatschedu',
  soilMoisture: 'ec_gardensoilmoistu',
  porchMotion: 'ec_porchmotionaaaaa',
  phoneBattery: 'ec_maraphonebattery',
  anotherHome: 'ec_anotherhomesaaaa',
} as const;

export const ENTITY_TOKENS = { porch: '9d3e'.repeat(16), freeze: '41af'.repeat(16) } as const;

const nothing = { required: 0, ready: 0, proven: 0 } as const;
const stages = (identified: number, bound: number, ready: number, verified: number, independent: number) =>
  ({ identified, bound, locally_ready: ready, verified, independent }) as const;

/** The second baseline's score: complete, 24 of 200 independent, 190 needed. */
export const ENTITY_SCORE = {
  baseline: { version: 2, frozen: SECOND_FROZEN, by: 'owner', inventory: 2 },
  complete: true,
  total: 200,
  present: 196,
  absent: 4,
  independent: 24,
  needed: 190,
  remaining: 166,
  percentBp: 1200,
  met: false,
  stages: stages(120, 30, 20, 6, 24),
  unsupported: { any: 30, hardware: 6, account: 10, field_type: 12, ha_only: 5 },
  truncated: false,
  includeProblems: 0,
  independentBy: { local: 22, internet: 1, vendor_account: 1, unknown: 0 },
  enabled: { enabled: 170, disabled: 26, unknown: 4, disabledIndependent: 2 },
  quality: {
    missing: 4,
    conflicting: 2,
    invalid: 1,
    changed: 3,
    notInBaseline: 5,
    compatibilityOnly: 2,
    emptyWidget: 1,
    staleReading: 6,
    unavailableApi: 2,
  },
} as const;

/** The first baseline's score as it stood when Mara froze the second. */
export const ENTITY_EARLIER = {
  baseline: { version: 1, frozen: FIRST_FROZEN, superseded: SECOND_FROZEN, inventory: 1 },
  complete: true,
  total: 198,
  present: 198,
  absent: 0,
  independent: 10,
  needed: 189,
  remaining: 179,
  percentBp: 505,
  met: false,
  stages: stages(140, 30, 14, 4, 10),
  unsupported: { any: 29, hardware: 6, account: 10, field_type: 11, ha_only: 5 },
} as const;

const TRACKS = [
  {
    track: 'telemetry',
    total: 90,
    independent: 15,
    remaining: 75,
    essential: 6,
    routines: 20,
    unsupported: 8,
    gaps: {
      awaiting_independent_evidence: 30,
      missing_binding: 20,
      unhealthy_or_unavailable: 10,
      source_issue: 3,
      unsupported_field_type: 7,
      unavailable_hardware: 5,
    },
    blockers: [
      { blocker: 'no_evidence', entries: 30 },
      { blocker: 'unbound', entries: 20 },
      { blocker: 'stale_reading', entries: 6 },
    ],
  },
  {
    track: 'settings',
    total: 25,
    independent: 2,
    remaining: 23,
    essential: 0,
    routines: 3,
    unsupported: 4,
    gaps: { new_capability: 12, missing_binding: 7, unsupported_field_type: 4 },
    blockers: [
      { blocker: 'permission_off', entries: 8 },
      { blocker: 'unbound', entries: 7 },
    ],
  },
  {
    track: 'app_sensor',
    total: 12,
    independent: 0,
    remaining: 12,
    essential: 1,
    routines: 2,
    unsupported: 3,
    gaps: { new_capability: 9, missing_credentials: 3 },
    blockers: [
      { blocker: 'unbound', entries: 9 },
      { blocker: 'unsupported_account', entries: 3 },
    ],
  },
  {
    track: 'template',
    total: 18,
    independent: 3,
    remaining: 15,
    essential: 2,
    routines: 6,
    unsupported: 2,
    gaps: { new_capability: 10, awaiting_independent_evidence: 3, ha_only_service: 2 },
    blockers: [{ blocker: 'unbound', entries: 10 }],
  },
  {
    track: 'broker',
    total: 20,
    independent: 4,
    remaining: 16,
    essential: 0,
    routines: 4,
    unsupported: 1,
    gaps: { missing_binding: 9, awaiting_independent_evidence: 6, unsupported_field_type: 1 },
    blockers: [
      { blocker: 'unbound', entries: 9 },
      { blocker: 'no_evidence', entries: 6 },
    ],
  },
  {
    track: 'cloud',
    total: 15,
    independent: 1,
    remaining: 14,
    essential: 0,
    routines: 2,
    unsupported: 10,
    gaps: { missing_credentials: 7, unavailable_hardware: 1, ha_only_service: 3, new_capability: 3 },
    blockers: [{ blocker: 'unsupported_account', entries: 7 }],
  },
  {
    track: 'other',
    total: 30,
    independent: 3,
    remaining: 27,
    essential: 3,
    routines: 9,
    unsupported: 2,
    gaps: { awaiting_independent_evidence: 10, source_issue: 6, new_capability: 9, ha_only_service: 2 },
    blockers: [
      { blocker: 'no_evidence', entries: 10 },
      { blocker: 'missing_entry', entries: 4 },
    ],
  },
] as const;

const UNSUPPORTED = {
  any: 30,
  primary: { hardware: 6, account: 10, field_type: 9, ha_only: 5 },
  overlapping: { hardware: 6, account: 10, field_type: 12, ha_only: 5 },
  platforms: [
    { kind: 'hardware', platform: 'zwave_js', entries: 4 },
    { kind: 'hardware', platform: 'custom_other', entries: 2 },
    { kind: 'account', platform: 'tado', entries: 5 },
    { kind: 'account', platform: 'life360', entries: 3 },
    { kind: 'account', platform: 'custom_other', entries: 2 },
    { kind: 'ha_only', platform: 'tts', entries: 3 },
    { kind: 'ha_only', platform: 'sun', entries: 2 },
  ],
  platformsMore: 0,
  fieldTypes: [
    { fieldType: 'number', why: 'unit', entries: 5 },
    { fieldType: 'datetime', why: 'device_class', entries: 3 },
    { fieldType: 'media', why: 'domain', entries: 2 },
    { fieldType: 'state', why: 'helper', entries: 2 },
  ],
} as const;

const CURRENT = {
  total: 205,
  present: 201,
  absent: 4,
  independent: 24,
  stages: stages(125, 30, 20, 6, 24),
  unsupported: { any: 31, hardware: 6, account: 10, field_type: 13, ha_only: 5 },
  notInBaseline: 5,
  changed: 3,
} as const;

const INVENTORY = {
  version: 3,
  read: READ,
  release: '2026.12.1',
  complete: true,
  truncated: false,
  includeProblems: 0,
  live: true,
  files: true,
} as const;

/** Linden Lane's summary on Thursday morning. */
export const ENTITY_SUMMARY = {
  revision: REVISION,
  checked: NOW,
  inventory: INVENTORY,
  score: ENTITY_SCORE,
  earlier: ENTITY_EARLIER,
  current: CURRENT,
  tracks: TRACKS,
  unsupported: UNSUPPORTED,
  queue: { buckets: 61, entries: 176 },
  observer: { trusted: true },
} as const;

/** After Mara accepted the porch sensor's change: a third baseline, the second's score kept as `earlier`. */
export const ENTITY_SUMMARY_ACCEPTED = {
  ...ENTITY_SUMMARY,
  revision: REVISION + 1,
  checked: ACCEPTED,
  score: {
    ...ENTITY_SCORE,
    baseline: { version: 3, frozen: ACCEPTED, by: 'owner', inventory: 3 },
    quality: { ...ENTITY_SCORE.quality, changed: 2 },
  },
  earlier: {
    baseline: { version: 2, frozen: SECOND_FROZEN, superseded: ACCEPTED, inventory: 2 },
    complete: ENTITY_SCORE.complete,
    total: ENTITY_SCORE.total,
    present: ENTITY_SCORE.present,
    absent: ENTITY_SCORE.absent,
    independent: ENTITY_SCORE.independent,
    needed: ENTITY_SCORE.needed,
    remaining: ENTITY_SCORE.remaining,
    percentBp: ENTITY_SCORE.percentBp,
    met: ENTITY_SCORE.met,
    stages: ENTITY_SCORE.stages,
    unsupported: ENTITY_SCORE.unsupported,
  },
  current: { ...CURRENT, changed: 2 },
} as const;

const emptyTrack = (track: string) =>
  ({
    track,
    total: 0,
    independent: 0,
    remaining: 0,
    essential: 0,
    routines: 0,
    unsupported: 0,
    gaps: {},
    blockers: [],
  }) as const;
const TRACK_NAMES = ['telemetry', 'settings', 'app_sensor', 'template', 'broker', 'cloud', 'other'] as const;
const NO_UNSUPPORTED = {
  any: 0,
  primary: { hardware: 0, account: 0, field_type: 0, ha_only: 0 },
  overlapping: { hardware: 0, account: 0, field_type: 0, ha_only: 0 },
  platforms: [],
  platformsMore: 0,
  fieldTypes: [],
} as const;

/** A new home that hasn't brought anything in: nothing to count, no score, no percentage. */
export const ENTITY_SUMMARY_FRESH = {
  revision: 0,
  checked: NOW,
  inventory: null,
  score: null,
  earlier: null,
  current: {
    total: 0,
    present: 0,
    absent: 0,
    independent: 0,
    stages: stages(0, 0, 0, 0, 0),
    unsupported: { any: 0, hardware: 0, account: 0, field_type: 0, ha_only: 0 },
    notInBaseline: 0,
    changed: 0,
  },
  tracks: TRACK_NAMES.map(emptyTrack),
  unsupported: NO_UNSUPPORTED,
  queue: { buckets: 0, entries: 0 },
  observer: { trusted: false },
} as const;

/**
 * A home whose first read stopped at an include it couldn't open, and that nobody froze yet: every entry is counted,
 * none is credited, and there is no score or percentage.
 */
export const ENTITY_SUMMARY_UNFROZEN = {
  revision: 3,
  checked: NOW,
  inventory: { ...INVENTORY, version: 1, complete: false, includeProblems: 2 },
  score: null,
  earlier: null,
  current: {
    total: 150,
    present: 150,
    absent: 0,
    independent: 0,
    stages: stages(150, 0, 0, 0, 0),
    unsupported: { any: 0, hardware: 0, account: 0, field_type: 0, ha_only: 0 },
    notInBaseline: 0,
    changed: 0,
  },
  tracks: TRACK_NAMES.map((track) =>
    track === 'telemetry'
      ? {
          ...emptyTrack(track),
          total: 80,
          remaining: 80,
          gaps: { missing_binding: 80 },
          blockers: [
            { blocker: 'incomplete_inventory', entries: 80 },
            { blocker: 'unbound', entries: 80 },
          ],
        }
      : emptyTrack(track),
  ),
  unsupported: NO_UNSUPPORTED,
  queue: { buckets: 9, entries: 150 },
  observer: { trusted: false },
} as const;

/** Buckets of the queue, one of each tier the apps explain first. */
export const ENTITY_BUCKETS = {
  essential: {
    tier: 'essential_dependency',
    family: 'telemetry',
    track: 'telemetry',
    platform: 'knx',
    domain: 'sensor',
    gap: 'awaiting_independent_evidence',
    phase: 'required_fields',
    blocker: 'no_evidence',
    locality: 'local',
    unsupported: [],
    entries: 6,
    enabled: 6,
    disabled: 0,
    essentialTasks: 2,
    routinesUnblocked: 1,
    routinesTouched: 3,
    dashboards: 2,
    missing: { read: 6, event: 0, write: 0, freshness: 6 },
  },
  safety: {
    tier: 'safety_dependency',
    family: 'control',
    track: 'other',
    platform: 'zwave_js',
    domain: 'lock',
    gap: 'unavailable_hardware',
    phase: 'verified_control',
    blocker: 'unsupported_hardware',
    locality: 'local',
    unsupported: ['hardware'],
    entries: 2,
    enabled: 2,
    disabled: 0,
    essentialTasks: 0,
    routinesUnblocked: 0,
    routinesTouched: 1,
    dashboards: 1,
    missing: { read: 2, event: 2, write: 2, freshness: 2 },
  },
  appSensors: {
    tier: 'broad_inventory',
    family: 'app_sensor',
    track: 'app_sensor',
    platform: 'mobile_app',
    domain: 'sensor',
    gap: 'new_capability',
    phase: 'read_and_event',
    blocker: 'unbound',
    locality: 'local',
    unsupported: [],
    entries: 9,
    enabled: 7,
    disabled: 2,
    essentialTasks: 0,
    routinesUnblocked: 0,
    routinesTouched: 0,
    dashboards: 0,
    missing: { read: 9, event: 0, write: 0, freshness: 9 },
  },
} as const;

const enabledOn = { registryDisabled: false, hidden: false, live: 'on', frozen: true } as const;

/** One row of each kind the owner reviews. */
export const ENTITY_ROWS = {
  independent: {
    entry: ENTITY_REFS.hallTemperature,
    name: 'Hall temperature',
    domain: 'sensor',
    platform: 'knx',
    family: 'telemetry',
    track: 'telemetry',
    fieldType: 'number',
    origin: 'knx_yaml',
    completeness: 'complete',
    present: true,
    safety: false,
    enabled: { registryDisabled: null, hidden: null, live: 'on', frozen: true },
    version: 2,
    baseline: 2,
    stage: 'independent',
    tier: 'essential_dependency',
    gap: 'none',
    phase: 'required_fields',
    blockers: [],
    blockersMore: 0,
    unsupported: [],
    locality: { inherent: 'local', operating: 'local' },
    requirements: {
      read: { required: 1, ready: 1, proven: 1 },
      event: nothing,
      write: nothing,
      freshness: { required: 1, ready: 1, proven: 1 },
    },
    essentialTasks: 1,
    routines: 0,
    dashboards: 1,
    values: ['hall-climate.temperature'],
    valuesMore: 0,
    proof: { at: OBSERVED, fresh: true },
  },
  compatibility: {
    entry: ENTITY_REFS.bedroomLamp,
    name: 'Bedroom lamp',
    domain: 'light',
    platform: 'custom_other',
    family: 'control',
    track: 'other',
    fieldType: 'boolean',
    origin: 'entity_registry',
    completeness: 'complete',
    present: true,
    safety: false,
    enabled: enabledOn,
    version: 2,
    baseline: 2,
    stage: 'identified',
    tier: 'remaining_routine_dependency',
    gap: 'new_capability',
    phase: 'required_fields',
    blockers: ['compatibility_only', 'ha_dependent', 'no_evidence'],
    blockersMore: 0,
    unsupported: [],
    locality: { inherent: 'local', operating: 'home_assistant' },
    requirements: {
      read: { required: 1, ready: 0, proven: 0 },
      event: { required: 1, ready: 0, proven: 0 },
      write: { required: 2, ready: 0, proven: 0 },
      freshness: { required: 1, ready: 0, proven: 0 },
    },
    essentialTasks: 0,
    routines: 2,
    dashboards: 1,
    values: [],
    valuesMore: 0,
    proof: { at: null, fresh: false },
  },
  account: {
    entry: ENTITY_REFS.thermostatSchedule,
    name: 'Thermostat schedule',
    domain: 'switch',
    platform: 'tado',
    family: 'cloud',
    track: 'cloud',
    fieldType: 'boolean',
    origin: 'entity_registry',
    completeness: 'complete',
    present: true,
    safety: false,
    enabled: enabledOn,
    version: 2,
    baseline: 2,
    stage: 'identified',
    tier: 'broad_inventory',
    gap: 'missing_credentials',
    phase: 'verified_control',
    blockers: ['unsupported_account', 'unbound'],
    blockersMore: 0,
    unsupported: ['account'],
    locality: { inherent: 'vendor_account', operating: 'none' },
    requirements: {
      read: { required: 1, ready: 0, proven: 0 },
      event: nothing,
      write: { required: 1, ready: 0, proven: 0 },
      freshness: { required: 1, ready: 0, proven: 0 },
    },
    essentialTasks: 0,
    routines: 0,
    dashboards: 0,
    values: [],
    valuesMore: 0,
    proof: { at: null, fresh: false },
  },
  stale: {
    entry: ENTITY_REFS.soilMoisture,
    name: 'Garden soil moisture',
    domain: 'sensor',
    platform: 'esphome',
    family: 'telemetry',
    track: 'telemetry',
    fieldType: 'number',
    origin: 'entity_registry',
    completeness: 'complete',
    present: true,
    safety: false,
    enabled: enabledOn,
    version: 2,
    baseline: 2,
    stage: 'bound',
    tier: 'remaining_routine_dependency',
    gap: 'unhealthy_or_unavailable',
    phase: 'required_fields',
    blockers: ['stale_reading', 'evidence_stale'],
    blockersMore: 0,
    unsupported: [],
    locality: { inherent: 'local', operating: 'local' },
    requirements: {
      read: { required: 1, ready: 0, proven: 0 },
      event: nothing,
      write: nothing,
      freshness: { required: 1, ready: 0, proven: 0 },
    },
    essentialTasks: 0,
    routines: 1,
    dashboards: 1,
    values: ['garden-node.moisture'],
    valuesMore: 0,
    proof: { at: '2026-12-08T07:00:00+01:00', fresh: false },
  },
  changed: {
    entry: ENTITY_REFS.porchMotion,
    name: 'Porch motion',
    domain: 'binary_sensor',
    platform: 'hue',
    family: 'event_input',
    track: 'other',
    fieldType: 'boolean',
    origin: 'entity_registry',
    completeness: 'complete',
    present: true,
    safety: false,
    enabled: enabledOn,
    version: 3,
    baseline: 2,
    stage: 'locally_ready',
    tier: 'essential_dependency',
    gap: 'source_issue',
    phase: 'required_fields',
    blockers: ['source_changed', 'evidence_version_mismatch'],
    blockersMore: 0,
    unsupported: [],
    locality: { inherent: 'local', operating: 'local' },
    requirements: {
      read: nothing,
      event: { required: 1, ready: 1, proven: 0 },
      write: nothing,
      freshness: { required: 1, ready: 1, proven: 0 },
    },
    essentialTasks: 1,
    routines: 2,
    dashboards: 0,
    values: ['porch-sensor.motion'],
    valuesMore: 0,
    proof: { at: OBSERVED, fresh: false },
  },
  appSensor: {
    entry: ENTITY_REFS.phoneBattery,
    name: 'Mara’s phone battery',
    domain: 'sensor',
    platform: 'mobile_app',
    family: 'app_sensor',
    track: 'app_sensor',
    fieldType: 'number',
    origin: 'entity_registry',
    completeness: 'complete',
    present: true,
    safety: false,
    enabled: enabledOn,
    version: 1,
    baseline: 1,
    stage: 'identified',
    tier: 'broad_inventory',
    gap: 'new_capability',
    phase: 'read_and_event',
    blockers: ['unbound'],
    blockersMore: 0,
    unsupported: [],
    locality: { inherent: 'local', operating: 'none' },
    requirements: {
      read: { required: 1, ready: 0, proven: 0 },
      event: nothing,
      write: nothing,
      freshness: { required: 1, ready: 0, proven: 0 },
    },
    essentialTasks: 0,
    routines: 0,
    dashboards: 0,
    values: [],
    valuesMore: 0,
    proof: { at: null, fresh: false },
  },
} as const;

const porchAccept = { kind: 'changes', entries: [{ entry: ENTITY_REFS.porchMotion, version: 3 }] } as const;
const porchPreview = { action: 'baseline.preview', revision: REVISION, accept: porchAccept } as const;
const porchConfirm = {
  action: 'baseline.confirm',
  confirm: ENTITY_TOKENS.porch,
  request: 'rq_entities_porch_1',
} as const;
const porchSaved = {
  status: 'saved',
  request: 'rq_entities_porch_1',
  again: false,
  baseline: 3,
  summary: ENTITY_SUMMARY_ACCEPTED,
} as const;

/** Every action, and the answers the apps handle. */
export const ENTITY_EXAMPLES = {
  summary: { input: { action: 'summary' }, output: { status: 'summary', summary: ENTITY_SUMMARY } },
  summaryFresh: {
    input: { action: 'summary' },
    output: { status: 'summary', summary: ENTITY_SUMMARY_FRESH },
  },
  summaryUnfrozen: {
    input: { action: 'summary' },
    output: { status: 'summary', summary: ENTITY_SUMMARY_UNFROZEN },
  },
  queue: {
    input: { action: 'queue', limit: 3 },
    output: {
      status: 'queue',
      revision: REVISION,
      buckets: [ENTITY_BUCKETS.essential, ENTITY_BUCKETS.safety, ENTITY_BUCKETS.appSensors],
      next: 'q3',
    },
  },
  queueAppSensors: {
    input: { action: 'queue', track: 'app_sensor' },
    output: { status: 'queue', revision: REVISION, buckets: [ENTITY_BUCKETS.appSensors], next: null },
  },
  entries: {
    input: { action: 'entries' },
    output: {
      status: 'entries',
      revision: REVISION,
      rows: [
        ENTITY_ROWS.changed,
        ENTITY_ROWS.compatibility,
        ENTITY_ROWS.stale,
        ENTITY_ROWS.account,
        ENTITY_ROWS.appSensor,
        ENTITY_ROWS.independent,
      ],
      next: null,
    },
  },
  changedOnly: {
    input: { action: 'entries', changed: true, limit: 12 },
    output: { status: 'entries', revision: REVISION, rows: [ENTITY_ROWS.changed], next: null },
  },
  entry: {
    input: { action: 'entry', entry: ENTITY_REFS.porchMotion },
    output: {
      status: 'entry',
      revision: REVISION,
      row: ENTITY_ROWS.changed,
      blockers: ['source_changed', 'evidence_version_mismatch'],
      requirements: [
        {
          class: 'event',
          capability: 'state_change',
          valueType: 'boolean',
          unit: null,
          maxAgeSeconds: null,
          maxLatencyMs: 2_000,
          local: 'ok',
          proof: 'stale',
        },
        {
          class: 'freshness',
          capability: 'availability',
          valueType: 'boolean',
          unit: null,
          maxAgeSeconds: 3_600,
          maxLatencyMs: null,
          local: 'ok',
          proof: 'stale',
        },
      ],
      requirementsMore: 0,
    },
  },
  entryOtherHome: {
    input: { action: 'entry', entry: ENTITY_REFS.anotherHome },
    output: { status: 'refused', why: 'unknown_ref', revision: REVISION },
  },
  /** Mara previews accepting the porch sensor's change: its proof starts again, the second score is kept. */
  preview: {
    input: porchPreview,
    output: {
      status: 'preview',
      revision: REVISION,
      accept: porchAccept,
      confirm: ENTITY_TOKENS.porch,
      expires: EXPIRES,
      baseline: { from: 2, to: 3 },
      entries: 200,
      restart: 1,
      differences: { added: 0, removed: 0, changed: 1, enabledChanged: 0 },
      complete: true,
      keeps: ENTITY_SCORE,
    },
  },
  /** Everything as it is now: the five new entries join, the three changed ones start their proof again. */
  previewFreeze: {
    input: { action: 'baseline.preview', revision: REVISION, accept: { kind: 'freeze' } },
    output: {
      status: 'preview',
      revision: REVISION,
      accept: { kind: 'freeze' },
      confirm: ENTITY_TOKENS.freeze,
      expires: EXPIRES,
      baseline: { from: 2, to: 3 },
      entries: 205,
      restart: 3,
      differences: { added: 5, removed: 0, changed: 3, enabledChanged: 1 },
      complete: true,
      keeps: ENTITY_SCORE,
    },
  },
  /** The first baseline of a home read only in part: it can be frozen, but it will show no percentage. */
  previewFirst: {
    input: { action: 'baseline.preview', revision: 3, accept: { kind: 'freeze' } },
    output: {
      status: 'preview',
      revision: 3,
      accept: { kind: 'freeze' },
      confirm: ENTITY_TOKENS.freeze,
      expires: EXPIRES,
      baseline: { from: null, to: 1 },
      entries: 150,
      restart: 0,
      differences: { added: 150, removed: 0, changed: 0, enabledChanged: 0 },
      complete: false,
      keeps: null,
    },
  },
  previewStale: {
    input: { ...porchPreview, revision: REVISION - 1 },
    output: { status: 'refused', why: 'stale', revision: REVISION },
  },
  previewMovedOn: {
    input: {
      ...porchPreview,
      accept: { kind: 'changes', entries: [{ entry: ENTITY_REFS.porchMotion, version: 2 }] },
    },
    output: { status: 'refused', why: 'version_changed', revision: REVISION },
  },
  previewUnchanged: {
    input: {
      ...porchPreview,
      accept: { kind: 'changes', entries: [{ entry: ENTITY_REFS.hallTemperature, version: 2 }] },
    },
    output: { status: 'refused', why: 'not_changed', revision: REVISION },
  },
  previewNothingRead: {
    input: { action: 'baseline.preview', revision: 0, accept: { kind: 'freeze' } },
    output: { status: 'refused', why: 'no_inventory', revision: 0 },
  },
  confirm: { input: porchConfirm, output: porchSaved },
  /** The same request after a lost answer: answered as the first time. */
  confirmAgain: { input: porchConfirm, output: { ...porchSaved, again: true } },
  /** Another token with the same request id: refused, nothing changes. */
  confirmReused: {
    input: { ...porchConfirm, confirm: ENTITY_TOKENS.freeze },
    output: { status: 'refused', why: 'request_reused', revision: REVISION + 1 },
  },
  confirmLate: {
    input: { ...porchConfirm, request: 'rq_entities_porch_2' },
    output: { status: 'refused', why: 'expired', revision: REVISION },
  },
  confirmUsed: {
    input: { ...porchConfirm, request: 'rq_entities_porch_3' },
    output: { status: 'refused', why: 'unknown_confirm', revision: REVISION + 1 },
  },
  /** An entry's details asked through a Whombat's relay: refused, the summary still reads. */
  entriesRelay: {
    input: { action: 'entries' },
    output: { status: 'refused', why: 'route', revision: REVISION },
  },
} as const;

export const ENTITY_COVERAGE_CALL_EXAMPLES = {
  'migration.entities': ENTITY_EXAMPLES.summary,
} as const;

/** Inputs the call refuses before anything reads them (`invalid_input`). */
export const ENTITY_COVERAGE_REFUSED = [
  {
    call: 'migration.entities',
    input: { action: 'entry', entry: 'sensor.hall_temperature' },
    why: 'Home Assistant’s ids never cross, only the Home box’s own references',
  },
  {
    call: 'migration.entities',
    input: { action: 'entries', limit: 41 },
    why: 'a page holds at most 40 rows',
  },
  {
    call: 'migration.entities',
    input: { action: 'evidence', entry: ENTITY_REFS.porchMotion, passed: true },
    why: 'evidence never comes through the app',
  },
  {
    call: 'migration.entities',
    input: { action: 'summary', independent: 200 },
    why: 'a summary is asked for, never told',
  },
  {
    call: 'migration.entities',
    input: { ...porchPreview, stage: 'independent' },
    why: 'accepting a change never sets a stage',
  },
  {
    call: 'migration.entities',
    input: { action: 'baseline.preview', accept: { kind: 'freeze' } },
    why: 'a baseline names the revision the owner saw',
  },
  {
    call: 'migration.entities',
    input: {
      ...porchPreview,
      accept: {
        kind: 'changes',
        entries: [
          { entry: ENTITY_REFS.porchMotion, version: 3 },
          { entry: ENTITY_REFS.porchMotion, version: 3 },
        ],
      },
    },
    why: 'each entry once',
  },
  {
    call: 'migration.entities',
    input: {
      ...porchPreview,
      accept: {
        kind: 'changes',
        entries: Array.from({ length: 33 }, (_, i) => ({
          entry: `ec_${'a'.repeat(14)}${'abcdefghijklmnopqrstuvwxyz234567'[i >> 5]}${'abcdefghijklmnopqrstuvwxyz234567'[i & 31]}`,
          version: 2,
        })),
      },
    },
    why: 'at most 32 entries at once',
  },
  {
    call: 'migration.entities',
    input: { ...porchPreview, accept: { kind: 'all' } },
    why: 'freeze or changes',
  },
  {
    call: 'migration.entities',
    input: { ...porchConfirm, confirm: 'yes' },
    why: 'a confirmation names the preview’s token',
  },
  {
    call: 'migration.entities',
    input: { ...porchConfirm, request: undefined },
    why: 'a confirmation carries a request id',
  },
  {
    call: 'migration.entities',
    input: { action: 'queue', tier: 'urgent' },
    why: 'the queue’s tiers are fixed',
  },
  {
    call: 'migration.entities',
    input: { action: 'entries', platform: 'hue' },
    why: 'entries filter by Home’s own words, never a platform',
  },
] as const;
