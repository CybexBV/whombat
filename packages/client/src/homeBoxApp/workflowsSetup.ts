/**
 * The owner's setup forms of Home workflows (Home API 2.33, `docs/contracts/home-workflows.md`): one typed item of one
 * section at a time, described once here and drawn by the web and the phone alike. Each section lists its fields with
 * the Home box's own hard bounds (`CLIMATE_SETUP_LIMITS`, `WATER_SETUP_LIMITS`, `CHARGING_SETUP_LIMITS`); a form holds
 * what the owner typed, as typed, and becomes an item only through the contract's own schema, so nothing the box
 * would refuse as a shape is ever put into a draft. There is no field for live effects: a charger's effects are fixed
 * to simulated and water has no mode.
 *
 * A form is drawn for the minor agreed with the Home box: what a water zone's feedback measures (a flow switch) only
 * from 2.43. Below it, a zone that says so is never put in a form, so it can't be saved back as a position switch.
 * Climate from 2.57 and water from 2.58 have the forms of `workflowsSetupReady.ts`, where everything is chosen by name;
 * below them the forms are as they were, and an item that uses a younger word is never put in one.
 *
 * Pure and shared; `workflowsReact.ts` puts the built item into the draft the Home box holds.
 */
import {
  CHARGING_SETUP_LIMITS,
  type ChargingSetupItem,
  ChargingSetupItem as ChargingSetupItemSchema,
  type ChargingSetupRemove,
  CLIMATE_SETUP_LIMITS,
  type ClimateSetupItem,
  ClimateSetupItem as ClimateSetupItemSchema,
  type ClimateSetupRemove,
  climateItemIsNew,
  HOME_CLIMATE_READY_MINOR,
  HOME_WATER_READY_MINOR,
  UNITS,
  WATER_SETUP_LIMITS,
  WATER_ZONE_MEASURES,
  type WaterSetupItem,
  WaterSetupItem as WaterSetupItemSchema,
  type WaterSetupRemove,
  WORKFLOW_SECTIONS,
  type WorkflowKind,
  waterFlowSpoken,
  waterItemIsNew,
  waterItemUsesFlow,
  workflowReadySpoken,
} from '@whombat/home-api/v2';
import {
  bool,
  choice,
  group,
  type HomeWorkflowField,
  type HomeWorkflowFormLeaf,
  type HomeWorkflowFormValue,
  type HomeWorkflowTextFormat,
  int,
  list,
  num,
  text,
} from './workflowsSetupFields';
import { CLIMATE_READY_FIELDS, homeWorkflowIdFrom, WATER_READY_FIELDS } from './workflowsSetupReady';

export type {
  HomeWorkflowChoiceSet,
  HomeWorkflowField,
  HomeWorkflowFormLeaf,
  HomeWorkflowFormValue,
  HomeWorkflowPick,
  HomeWorkflowTextFormat,
  HomeWorkflowUse,
} from './workflowsSetupFields';

/* The sections ---------------------------------------------------------------------------------------------------- */

export type HomeWorkflowSection = (typeof WORKFLOW_SECTIONS)[WorkflowKind][number];
export type HomeWorkflowSetupItem = ClimateSetupItem | WaterSetupItem | ChargingSetupItem;
export type HomeWorkflowSetupRemove = ClimateSetupRemove | WaterSetupRemove | ChargingSetupRemove;

/** Sections that hold a list of items with ids; the rest hold one item each. */
const LIST_SECTIONS: Readonly<Record<WorkflowKind, readonly string[]>> = {
  climate: ['equipment', 'circuit', 'zone', 'interlock', 'group', 'schedule'],
  water: ['supply', 'zone', 'program', 'interlock'],
  charging: ['charger', 'supply', 'interlock'],
};
/** The single sections a draft may take out again: climate's ventilation, exercise and alerts; water's season. */
const REMOVABLE_SINGLES: Readonly<Record<WorkflowKind, readonly string[]>> = {
  climate: ['ventilation', 'exercise', 'alerts'],
  water: ['season'],
  charging: [],
};

/** Sections younger than the setup itself: a Home box below their minor is never asked about one. */
const SECTION_SINCE: Readonly<Partial<Record<WorkflowKind, Readonly<Record<string, number>>>>> = {
  climate: { group: HOME_CLIMATE_READY_MINOR, schedule: HOME_CLIMATE_READY_MINOR },
  water: { season: HOME_WATER_READY_MINOR },
};

/** A family's sections, at the minor agreed with the Home box (left out: the newest this app speaks). */
export function homeWorkflowSections(
  kind: WorkflowKind,
  o: { readonly minor?: number } = {},
): readonly HomeWorkflowSection[] {
  const minor = o.minor ?? Number.POSITIVE_INFINITY;
  return (WORKFLOW_SECTIONS[kind] as readonly HomeWorkflowSection[]).filter(
    (s) => minor >= (SECTION_SINCE[kind]?.[s] ?? 0),
  );
}

export function homeWorkflowSectionIsList(kind: WorkflowKind, section: string): boolean {
  return LIST_SECTIONS[kind].includes(section);
}

/** Whether a draft may take this section's item out: every list item, and only some single sections. */
export function homeWorkflowSectionRemovable(kind: WorkflowKind, section: string): boolean {
  return homeWorkflowSectionIsList(kind, section) || REMOVABLE_SINGLES[kind].includes(section);
}

/** The remove to ask for an item of a section (its id for a list's), or null where the section can't lose it. */
export function homeWorkflowRemoveOf(
  kind: WorkflowKind,
  section: string,
  id: string | null,
): HomeWorkflowSetupRemove | null {
  if (homeWorkflowSectionIsList(kind, section))
    return id ? ({ section, id } as HomeWorkflowSetupRemove) : null;
  return REMOVABLE_SINGLES[kind].includes(section) ? ({ section } as HomeWorkflowSetupRemove) : null;
}

/* Climate ----------------------------------------------------------------------------------------------------- */

const CL = CLIMATE_SETUP_LIMITS;

const climateWhen = (key: string): HomeWorkflowField => ({
  key,
  kind: 'variant',
  tag: 'kind',
  set: 'whenClimate',
  options: {
    open: [bool('open', 'isOpen')],
    on: [bool('on', 'isOn')],
    state: [list('states', 'word', 1, CL.interlockStates)],
    above: [num('value', { min: -1e6, max: 1e6 }), choice('unit', UNITS, 'unit')],
    below: [num('value', { min: -1e6, max: 1e6 }), choice('unit', UNITS, 'unit')],
  },
});

const CLIMATE_FIELDS: Readonly<Record<string, readonly HomeWorkflowField[]>> = {
  equipment: [
    text('id', 'id'),
    text('deviceId', 'device'),
    text('valueId', 'value', { label: 'writeValue' }),
    text('feedbackValueId', 'value'),
    num('feedbackTimeoutS', CL.feedbackTimeoutS),
    {
      key: 'role',
      kind: 'variant',
      tag: 'role',
      set: 'role',
      inline: true,
      options: {
        valve: [
          int('openPercent', { min: 10, max: 100 }),
          int('openMinPercent', { min: 5, max: 100 }),
          int('closedMaxPercent', { min: 0, max: 5 }),
        ],
        source: [
          int('minRunS', CL.minRunS),
          int('minOffS', CL.minOffS),
          int('maxStartsPerHour', CL.maxStartsPerHour),
        ],
        circulator: [int('runOnS', CL.runOnS)],
        fan: [int('tolerancePercent', { min: 0, max: 10 })],
      },
    },
  ],
  circuit: [
    text('id', 'id'),
    choice('mode', ['heating', 'cooling'], 'mode'),
    text('source', 'id'),
    text('circulator', 'id', { optional: true }),
    int('maxValvesMoving', { min: 1, max: 4 }),
  ],
  zone: [
    text('id', 'id'),
    list('temperatures', 'value', 1, CL.temperaturesPerZone),
    text('humidity', 'value', { optional: true }),
    text('surface', 'value', { optional: true }),
    num('maxSpreadC', CL.maxSpreadC),
    group(
      'heating',
      [
        text('circuit', 'id'),
        list('valves', 'id', 1, CL.valvesPerZone),
        num('comfortC', CL.comfortC),
        num('hysteresisC', CL.hysteresisC),
        num('frostC', CL.frostC),
        num('overheatC', CL.overheatC),
      ],
      { optional: true, hint: 'heating' },
    ),
    group(
      'cooling',
      [
        text('circuit', 'id'),
        list('valves', 'id', 1, CL.valvesPerZone),
        num('comfortC', CL.comfortC),
        num('hysteresisC', CL.hysteresisC),
        num('dewMarginC', CL.dewMarginC),
      ],
      { optional: true, hint: 'cooling' },
    ),
  ],
  interlock: [
    text('id', 'id'),
    text('valueId', 'value', { label: 'readValue' }),
    climateWhen('when'),
    int('maxAgeS', { min: 60, max: 86_400 }, { optional: true }),
    list('appliesTo', 'id', 1, CL.interlockTargets),
    choice('effect', ['block', 'stop'], 'effectClimate'),
  ],
  ventilation: [
    text('fan', 'id'),
    list('humidity', 'value', 1, CL.ventilationHumidity),
    {
      key: 'stages',
      kind: 'rows',
      min: 2,
      max: CL.ventilationStages,
      hint: 'stages',
      fields: [
        int('levelPercent', { min: 0, max: 100 }),
        num('upPct', CL.humidityPct),
        num('downPct', CL.humidityPct),
      ],
    },
    int('baseStage', { min: 0, max: CL.ventilationStages - 1 }),
    int('stageDwellS', CL.stageDwellS),
    text('outdoor', 'value', { optional: true }),
    num('frostOutdoorC', CL.outdoorFrostC),
    int('frostMaxStage', { min: 0, max: CL.ventilationStages - 1 }),
  ],
  exercise: [
    int('everyDays', CL.exerciseEveryDays),
    text('at', 'time'),
    text('timeZone', 'zone'),
    int('durationS', CL.exerciseDurationS),
  ],
  alerts: [
    {
      key: 'audience',
      kind: 'variant',
      tag: '$',
      set: 'audience',
      options: {
        everyone: [{ key: 'everyone', kind: 'fixed', value: true }],
        roles: [{ key: 'roles', kind: 'roles' }],
      },
    },
    choice('minRole', ['member', 'admin', 'owner'], 'alertRole'),
    int('expiresInS', CL.alertExpiresS),
  ],
  settings: [
    bool('useWeather'),
    int('sensorMaxAgeS', CL.sensorMaxAgeS),
    int('overrideHoldS', CL.overrideHoldS),
    int('commandsPerTick', CL.commandsPerTick),
  ],
};

/* Water ------------------------------------------------------------------------------------------------------- */

const WL = WATER_SETUP_LIMITS;

const output = (key: string, optional = false) =>
  group(
    key,
    [
      text('deviceId', 'device'),
      text('valueId', 'value', { label: 'writeValue' }),
      choice('operation', ['switch', 'valve'], 'operation'),
    ],
    { optional },
  );

const waterWhen: HomeWorkflowField = {
  key: 'when',
  kind: 'variant',
  tag: 'kind',
  set: 'whenWater',
  options: {
    on: [bool('on', 'isOn')],
    open: [bool('open', 'isOpen')],
    above: [num('value', { min: -1e6, max: 1e6 }), choice('unit', UNITS, 'unit')],
    below: [num('value', { min: -1e6, max: 1e6 }), choice('unit', UNITS, 'unit')],
    state: [list('states', 'word', 1, WL.interlockStates)],
  },
};

/**
 * A water zone's own feedback. From 2.43 it says what it measures: the valve's position (left out of the item) or the
 * water's flow, a flow switch that on a pumped supply shows water only once the pump runs.
 */
const zoneFeedback = (flow: boolean): HomeWorkflowField =>
  group(
    'feedback',
    [
      ...(flow
        ? [
            choice('measures', WATER_ZONE_MEASURES, 'zoneMeasures', undefined, {
              absent: 'position',
              explain: true,
            }),
          ]
        : []),
      text('valueId', 'value', { label: 'readValue' }),
      choice('reading', ['on', 'open'], 'zoneReading'),
      int('maxAgeS', WL.readingMaxAgeS),
    ],
    { optional: true, hint: 'zoneFeedback' },
  );

const waterZone = (flow: boolean): readonly HomeWorkflowField[] => [
  text('id', 'id'),
  text('name', 'name'),
  text('supplyId', 'id'),
  output('output'),
  zoneFeedback(flow),
  int('maxRunS', WL.zoneRunS),
  int('maxDailyS', WL.zoneDailyS),
  int('manualHoldS', WL.manualHoldS),
];
/** A zone's form below 2.43: its feedback is the valve's position, and the form has no word for anything else. */
const WATER_ZONE_BEFORE_FLOW = waterZone(false);

const WATER_FIELDS: Readonly<Record<string, readonly HomeWorkflowField[]>> = {
  supply: [
    text('id', 'id'),
    text('name', 'name'),
    group(
      'meter',
      [
        text('valueId', 'value', { label: 'readValue' }),
        int('maxAgeS', WL.readingMaxAgeS),
        num('confirmLitres', { min: 0.5, max: 500 }),
        int('windowS', WL.meterWindowS),
        num('maxLitresPerMinute', { min: 1, max: 1_000 }),
        num('leakLitres', { min: 0, max: 50 }),
        int('stopWindowS', WL.meterWindowS),
      ],
      { optional: true },
    ),
    group(
      'pump',
      [
        output('output'),
        group(
          'power',
          [
            text('valueId', 'value', { label: 'readValue' }),
            num('runningMinW', { min: 1, max: 20_000 }),
            num('stoppedMaxW', { min: 0, max: 20_000 }),
            int('maxAgeS', WL.readingMaxAgeS),
          ],
          { optional: true, hint: 'pumpPower', label: 'pumpPower' },
        ),
        int('maxRunS', WL.pumpRunS, { label: 'pumpMaxRunS' }),
        int('minRestS', WL.pumpRestS),
      ],
      { optional: true },
    ),
  ],
  zone: waterZone(true),
  program: [
    text('id', 'id'),
    text('name', 'name'),
    bool('enabled'),
    { key: 'days', kind: 'days' },
    text('startAt', 'time'),
    int('catchUpMinutes', WL.catchUpMinutes),
    bool('skipWhenRain'),
    {
      key: 'steps',
      kind: 'rows',
      min: 1,
      max: WL.programSteps,
      fields: [text('zoneId', 'id'), int('seconds', WL.zoneRunS)],
    },
  ],
  interlock: [
    text('id', 'id'),
    text('name', 'name'),
    text('valueId', 'value', { label: 'readValue' }),
    waterWhen,
    int('maxAgeS', WL.readingMaxAgeS),
    group('scope', [list('zones', 'id', 0, WL.zones), list('supplies', 'id', 0, WL.supplies)], {
      hint: 'scope',
    }),
    choice('effect', ['block_start', 'stop'], 'effectWater'),
  ],
  frost: [
    num('minOutdoorC', { min: 0, max: 15 }),
    text('localValueId', 'value', { optional: true }),
    int('localMaxAgeS', WL.readingMaxAgeS),
    num('maxDisagreementC', { min: 1, max: 15 }),
    int('forecastHours', { min: 0, max: 24 }),
  ],
  rain: [
    group(
      'sensor',
      [
        text('valueId', 'value', { label: 'readValue' }),
        choice('reading', ['on', 'open', 'mm/h'], 'rainReading'),
        int('maxAgeS', WL.readingMaxAgeS),
      ],
      { optional: true },
    ),
    bool('useWeather'),
    choice('whenUnknown', ['skip', 'water'], 'whenUnknown'),
  ],
  alerts: [
    choice('minRole', ['admin', 'owner'], 'alertRole'),
    bool('breakThroughQuiet'),
    choice('rehearsal', ['record', 'send'], 'rehearsal'),
  ],
  settings: [
    text('id', 'id'),
    text('name', 'name'),
    text('timeZone', 'zone'),
    int('feedbackTimeoutS', WL.feedbackTimeoutS),
    int('stopConfirmS', WL.stopConfirmS),
    int('maxActiveZones', { min: 1, max: WL.activeZones }),
    int('queueTtlMinutes', WL.queueTtlMinutes),
  ],
};

/* Charging ---------------------------------------------------------------------------------------------------- */

const HL = CHARGING_SETUP_LIMITS;

const CHARGING_FIELDS: Readonly<Record<string, readonly HomeWorkflowField[]>> = {
  charger: [
    text('id', 'id'),
    text('deviceId', 'device'),
    { key: 'effects', kind: 'fixed', value: 'simulated' },
    group('words', [
      text('switch', 'word', { label: 'wordSwitch' }),
      text('current', 'word', { optional: true, label: 'wordCurrent' }),
      text('state', 'word', { optional: true, label: 'wordState' }),
      text('mode', 'word', { optional: true, label: 'wordMode' }),
      text('power', 'word', { label: 'wordPower' }),
      text('energy', 'word', { label: 'wordEnergy' }),
    ]),
    group(
      'limits',
      [
        int('minCurrentA', HL.currentA, { optional: true }),
        int('maxCurrentA', HL.currentA, { optional: true }),
        int('nominalCurrentA', HL.nominalCurrentA, { optional: true }),
        num('maxPowerW', HL.maxPowerW),
        num('maxSessionKwh', HL.maxSessionKwh),
        int('maxSessionMinutes', HL.maxSessionMinutes),
        int('maxStartsPerSession', HL.maxStartsPerSession),
        int('restartBackoffS', HL.restartBackoffS),
        num('flowingW', HL.flowingW),
        num('idleW', HL.idleW),
      ],
      { hint: 'limits' },
    ),
    group('tariff', [num('maxImportPerKwh', HL.maxImportPerKwh), text('currency', 'currency')], {
      optional: true,
    }),
    group('meter', [text('powerValueId', 'value'), int('maxAgeS', HL.meterMaxAgeS)], {
      optional: true,
      label: 'chargerMeter',
    }),
    group('payment', [int('pricePerKwhMinor', HL.pricePerKwhMinor), text('currency', 'currency')], {
      optional: true,
      hint: 'payment',
    }),
    group('alerts', [
      choice('minRole', ['admin', 'owner'], 'alertRole'),
      choice('quiet', ['respect', 'break_through'], 'quiet'),
    ]),
  ],
  supply: [
    text('id', 'id'),
    list('chargers', 'id', 1, HL.chargers),
    list('phaseValueIds', 'value', 1, HL.phases),
    num('limitA', HL.supplyLimitA),
    num('recoverMarginA', HL.recoverMarginA),
    int('maxAgeS', HL.supplyMaxAgeS),
  ],
  interlock: [
    text('id', 'id'),
    list('chargers', 'id', 1, HL.chargers),
    text('valueId', 'value', { label: 'readValue' }),
    {
      key: 'blockWhen',
      kind: 'variant',
      tag: 'kind',
      set: 'whenCharging',
      options: {
        on: [bool('on', 'isOn')],
        state: [list('states', 'word', 1, HL.interlockStates)],
        above: [num('value', { min: -1e6, max: 1e6 }), choice('unit', UNITS, 'unit')],
      },
    },
    int('maxAgeS', HL.interlockMaxAgeS),
  ],
};

const FIELDS: Readonly<Record<WorkflowKind, Readonly<Record<string, readonly HomeWorkflowField[]>>>> = {
  climate: CLIMATE_FIELDS,
  water: WATER_FIELDS,
  charging: CHARGING_FIELDS,
};

/**
 * What a form is drawn for: the minor agreed with the Home box (left out: the newest this app speaks) and, for a new
 * item, the home's time zone.
 */
export interface HomeWorkflowFormOptions {
  readonly minor?: number;
  readonly timeZone?: string;
  /** The ids the draft's items have already, so a new item's own is another one. */
  readonly taken?: ReadonlySet<string>;
}

/** The minor a setup form is drawn for: the Home box's, as `homeWorkflowsAccess` reads it; 0 when it isn't major 2. */
export function homeWorkflowFormMinor(
  api: { readonly major: number; readonly minor: number } | null | undefined,
): number {
  return api && api.major === 2 ? api.minor : 0;
}

const flowAt = (o: HomeWorkflowFormOptions) => o.minor === undefined || waterFlowSpoken(o.minor);

/**
 * Whether a family has everything of 2.57 (climate) or 2.58 (water) at the minor agreed with the Home box (left out: the
 * newest this app speaks): its page by room, its checks, and setup by choosing.
 */
export function homeWorkflowReady(kind: WorkflowKind, o: { readonly minor?: number } = {}): boolean {
  return kind !== 'charging' && (o.minor === undefined || workflowReadySpoken(kind, o.minor));
}

/** The fields of one section's item, in the order a form shows them, at the minor agreed with the Home box. */
export function homeWorkflowFields(
  kind: WorkflowKind,
  section: string,
  o: HomeWorkflowFormOptions = {},
): readonly HomeWorkflowField[] {
  if (homeWorkflowReady(kind, o))
    return (kind === 'climate' ? CLIMATE_READY_FIELDS : WATER_READY_FIELDS)[section] ?? [];
  if (kind === 'water' && section === 'zone' && !flowAt(o)) return WATER_ZONE_BEFORE_FLOW;
  return FIELDS[kind][section] ?? [];
}

/**
 * Whether an item may be edited in a form drawn at the minor agreed with the Home box: not a water zone that says what
 * its feedback measures below 2.43, whose form would drop the word and save it back as a position switch, and not an
 * item with a word of 2.57 or 2.58 below that minor.
 */
export function homeWorkflowItemEditable(
  kind: WorkflowKind,
  section: string,
  item: unknown,
  o: HomeWorkflowFormOptions = {},
): boolean {
  if (homeWorkflowReady(kind, o)) return true;
  if (kind === 'climate') return !climateItemIsNew({ section, item });
  if (kind !== 'water') return true;
  return !waterItemIsNew({ section, item }) && (flowAt(o) || !waterItemUsesFlow({ section, item }));
}

/* Starting values --------------------------------------------------------------------------------------------- */

/**
 * Where a new item starts: ids, devices and values empty for the owner to name, numbers at a middle the Home box
 * accepts. Nothing names a household's own things.
 */
const START: Readonly<Record<string, string>> = {
  feedbackTimeoutS: '120',
  openPercent: '100',
  openMinPercent: '60',
  closedMaxPercent: '3',
  minRunS: '600',
  minOffS: '600',
  maxStartsPerHour: '3',
  runOnS: '120',
  tolerancePercent: '5',
  maxValvesMoving: '2',
  maxSpreadC: '2',
  comfortC: '20',
  hysteresisC: '0.5',
  frostC: '7',
  overheatC: '26',
  dewMarginC: '2',
  stageDwellS: '300',
  baseStage: '0',
  frostOutdoorC: '-5',
  frostMaxStage: '1',
  everyDays: '7',
  at: '03:00',
  durationS: '120',
  expiresInS: '3600',
  sensorMaxAgeS: '900',
  overrideHoldS: '7200',
  commandsPerTick: '6',
  maxAgeS: '60',
  confirmLitres: '2',
  windowS: '30',
  maxLitresPerMinute: '40',
  leakLitres: '0.5',
  stopWindowS: '30',
  runningMinW: '300',
  stoppedMaxW: '20',
  maxRunS: '1200',
  minRestS: '60',
  maxDailyS: '2400',
  manualHoldS: '3600',
  startAt: '06:00',
  catchUpMinutes: '30',
  seconds: '600',
  minOutdoorC: '3',
  localMaxAgeS: '600',
  maxDisagreementC: '4',
  forecastHours: '6',
  stopConfirmS: '120',
  maxActiveZones: '1',
  queueTtlMinutes: '120',
  maxPowerW: '7400',
  maxSessionKwh: '40',
  maxSessionMinutes: '600',
  maxStartsPerSession: '3',
  restartBackoffS: '300',
  flowingW: '500',
  idleW: '50',
  maxImportPerKwh: '0.25',
  limitA: '25',
  recoverMarginA: '3',
  minRole: 'admin',
  // Left for the owner to say: a price, and an interlock's threshold.
  pricePerKwhMinor: '',
  value: '',
};
/** A pump's own timeout starts longer than a zone's run. */
const START_IN: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  pump: { maxRunS: '1800' },
  limits: {},
};
/** Where the forms of 2.57 and 2.58 start besides: middles for their own fields, in the item's own unit. */
const READY_START: Readonly<Record<string, string>> = {
  travelS: '240',
  heatFromC: '14',
  coolFromC: '21',
  averageHours: '24',
  settleS: '900',
  minHoursBetween: '24',
  coolingAboveC: '3',
  heatC: '20',
  coolC: '24',
  slackS: '60',
  skipFromMm: '5',
  backHours: '24',
  aheadHours: '12',
  from: '04-01',
  to: '10-15',
};
const READY_START_IN: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  cooling: { comfortC: '24', hysteresisC: '0.6' },
  // Words a heat pump often says; the owner checks them against what it reads.
  says: { heating: 'heating', cooling: 'cooling' },
  deviceLimit: { seconds: '3600' },
  energyOffset: { coolC: '1', heatC: '0.5' },
  blocks: { at: '07:00' },
  ventilation: { maxAgeS: '900' },
};
const STAGES: readonly HomeWorkflowFormValue[] = [
  { levelPercent: '20', upPct: '20', downPct: '20' },
  { levelPercent: '50', upPct: '65', downPct: '55' },
  { levelPercent: '100', upPct: '80', downPct: '70' },
];

function startOf(
  field: HomeWorkflowField,
  within: string | null,
  o: HomeWorkflowFormOptions,
): HomeWorkflowFormLeaf {
  const first =
    (within ? (READY_START_IN[within]?.[field.key] ?? START_IN[within]?.[field.key]) : undefined) ??
    START[field.key] ??
    READY_START[field.key];
  switch (field.kind) {
    case 'text':
      if (field.format === 'zone') return o.timeZone ?? '';
      return field.optional || field.pick ? '' : (first ?? '');
    case 'number': {
      if (field.optional) return '';
      const start = first ?? String(field.min);
      return field.per ? inForm(Number(start), field.per) : start;
    }
    case 'bool':
      return field.key === 'enabled' || field.key === 'skipWhenRain';
    case 'choice': {
      const start = START[field.key] ?? field.absent;
      return start && field.options.includes(start) ? start : (field.options[0] ?? '');
    }
    case 'list':
      return within && !field.pick ? (READY_START_IN[within]?.[field.key] ?? '') : '';
    case 'days':
    case 'marks':
      return [];
    case 'roles':
      return ['owner'];
    case 'fixed':
      return field.value;
    case 'group':
      return field.optional ? null : startGroup(field.fields, field.key, o);
    case 'variant': {
      const tag = field.absent ?? Object.keys(field.options)[0] ?? '';
      return { [field.tag]: tag, ...startGroup(field.options[tag] ?? [], field.key, o) };
    }
    case 'rows':
      if (field.key === 'stages') return STAGES;
      return [startGroup(field.fields, field.key, o)];
  }
}

function startGroup(
  fields: readonly HomeWorkflowField[],
  within: string | null,
  o: HomeWorkflowFormOptions,
): HomeWorkflowFormValue {
  const out: HomeWorkflowFormValue = {};
  for (const f of fields) {
    if (f.kind === 'variant' && f.inline) {
      const tag = Object.keys(f.options)[0] ?? '';
      out[f.tag] = tag;
      Object.assign(out, startGroup(f.options[tag] ?? [], within, o));
    } else out[f.key] = startOf(f, within, o);
  }
  return out;
}

/** A new item's form for a section. `timeZone` starts a time zone field (the home's, when the app knows it). */
export function homeWorkflowFormStart(
  kind: WorkflowKind,
  section: string,
  o: HomeWorkflowFormOptions = {},
): HomeWorkflowFormValue {
  return startGroup(homeWorkflowFields(kind, section, o), null, o);
}

/** A group's starting value when the owner turns an optional group on, or a new row. */
export function homeWorkflowGroupStart(
  field: HomeWorkflowField,
  o: HomeWorkflowFormOptions = {},
): HomeWorkflowFormValue {
  if (field.kind === 'group' || field.kind === 'rows') return startGroup(field.fields, field.key, o);
  return {};
}

/** A variant's value when the owner picks another option: the tag and that option's starting fields. */
export function homeWorkflowVariantStart(
  field: Extract<HomeWorkflowField, { kind: 'variant' }>,
  option: string,
  o: HomeWorkflowFormOptions = {},
): HomeWorkflowFormValue {
  return { [field.tag]: option, ...startGroup(field.options[option] ?? [], field.key, o) };
}

/* An item as a form, and back --------------------------------------------------------------------------------- */

/** Seconds as minutes in the form: two decimals always lead back to the same whole seconds. */
function inForm(seconds: number, per: number): string {
  return String(Math.round((seconds / per) * 100) / 100);
}

/** A number field's bounds as the form shows them: in minutes, inside the item's own, where it is typed in minutes. */
export function homeWorkflowFieldRange(field: Extract<HomeWorkflowField, { kind: 'number' }>): {
  min: number;
  max: number;
} {
  if (!field.per) return { min: field.min, max: field.max };
  return {
    min: Math.ceil((field.min / field.per) * 10) / 10,
    max: Math.floor((field.max / field.per) * 10) / 10,
  };
}

function leafOf(field: HomeWorkflowField, v: unknown): HomeWorkflowFormLeaf {
  switch (field.kind) {
    case 'text':
      return typeof v === 'string' ? v : '';
    case 'number':
      return typeof v === 'number' ? (field.per ? inForm(v, field.per) : String(v)) : '';
    case 'bool':
      return v === true;
    case 'choice':
      return typeof v === 'string' ? v : (field.absent ?? field.options[0] ?? '');
    case 'list':
      return Array.isArray(v) ? v.join(', ') : '';
    case 'days':
    case 'roles':
    case 'marks':
      return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
    case 'fixed':
      return field.value;
    case 'group':
      return v && typeof v === 'object' ? formOf(field.fields, v as Record<string, unknown>) : null;
    case 'variant': {
      const obj = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
      const tag = variantTagOf(field, obj);
      return { [field.tag]: tag, ...formOf(field.options[tag] ?? [], obj) };
    }
    case 'rows':
      return Array.isArray(v)
        ? v.map((row) => formOf(field.fields, (row ?? {}) as Record<string, unknown>))
        : [];
  }
}

function variantTagOf(
  field: Extract<HomeWorkflowField, { kind: 'variant' }>,
  obj: Record<string, unknown>,
): string {
  if (field.tag !== '$')
    return typeof obj[field.tag] === 'string' ? (obj[field.tag] as string) : (field.absent ?? '');
  // A union told apart by its fields: the option whose every field the value has.
  return (
    Object.entries(field.options).find(([, fs]) => fs.every((f) => Object.hasOwn(obj, f.key)))?.[0] ??
    Object.keys(field.options)[0] ??
    ''
  );
}

function formOf(fields: readonly HomeWorkflowField[], item: Record<string, unknown>): HomeWorkflowFormValue {
  const out: HomeWorkflowFormValue = {};
  for (const f of fields) {
    if (f.kind === 'variant' && f.inline) {
      const tag = variantTagOf(f, item);
      out[f.tag] = tag;
      Object.assign(out, formOf(f.options[tag] ?? [], item));
    } else out[f.key] = leafOf(f, item[f.key]);
  }
  return out;
}

/**
 * An item the draft holds, as a form the owner edits; null when the form at this minor can't hold all of it
 * (`homeWorkflowItemEditable`), so it is never put back with a part left out.
 */
export function homeWorkflowFormOf(
  kind: WorkflowKind,
  section: string,
  item: unknown,
  o: HomeWorkflowFormOptions = {},
): HomeWorkflowFormValue | null {
  if (!homeWorkflowItemEditable(kind, section, item, o)) return null;
  return formOf(homeWorkflowFields(kind, section, o), (item ?? {}) as Record<string, unknown>);
}

/** A problem with what the owner typed, at the form's path (`heating.frostC`, `stages.1.upPct`), or of the whole item. */
export interface HomeWorkflowFormProblem {
  path: string;
  code: 'required' | 'number' | 'whole' | 'range' | 'pattern' | 'count' | 'fit';
  min?: number;
  max?: number;
  /** The words' key (`hint.<hint>`) of the group whose values don't fit together. */
  hint?: string;
}

const PATTERNS: Readonly<Record<HomeWorkflowTextFormat | 'listId' | 'listValue' | 'listWord', RegExp>> = {
  id: /^[a-z][a-z0-9_-]{0,23}$/,
  device: /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/,
  value: /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?\.[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/,
  name: /^.{1,60}$/s,
  time: /^([01]\d|2[0-3]):[0-5]\d$/,
  zone: /^[A-Za-z][A-Za-z0-9_+/-]{0,63}$/,
  currency: /^[A-Z]{3}$/,
  word: /^[a-z][a-z0-9_-]{0,39}$/,
  // The contract's own schema says which months have which days.
  monthDay: /^\d{2}-\d{2}$/,
  listId: /^[a-z][a-z0-9_-]{0,23}$/,
  listValue: /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?\.[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/,
  listWord: /^[a-z][a-z0-9_-]{0,39}$/,
};

/** A number as people type it: a comma or a point for the decimals, nothing else. */
export function homeWorkflowNumber(raw: string): number | null {
  const t = raw.trim().replace(',', '.');
  if (!/^-?\d+(?:\.\d+)?$/.test(t)) return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

/** The tokens of a list field: separated by commas or spaces. */
export function homeWorkflowTokens(raw: string): string[] {
  return raw
    .split(/[\s,]+/)
    .map((t) => t.trim())
    .filter(Boolean);
}

function buildLeaf(
  field: HomeWorkflowField,
  v: HomeWorkflowFormLeaf | undefined,
  path: string,
  problems: HomeWorkflowFormProblem[],
): unknown {
  switch (field.kind) {
    case 'text': {
      const s = typeof v === 'string' ? v.trim() : '';
      if (!s) {
        if (field.optional) return null;
        problems.push({ path, code: 'required' });
        return s;
      }
      if (!PATTERNS[field.format].test(s)) problems.push({ path, code: 'pattern' });
      return s;
    }
    case 'number': {
      const s = typeof v === 'string' ? v.trim() : '';
      if (!s) {
        if (field.optional) return null;
        problems.push({ path, code: 'required' });
        return null;
      }
      const n = homeWorkflowNumber(s);
      if (n === null) {
        problems.push({ path, code: 'number' });
        return null;
      }
      const held = field.per ? Math.round(n * field.per) : n;
      if (field.whole && !Number.isInteger(held)) problems.push({ path, code: 'whole' });
      else if (held < field.min || held > field.max)
        problems.push({ path, code: 'range', ...homeWorkflowFieldRange(field) });
      return held;
    }
    case 'bool':
      return v === true;
    case 'choice': {
      const s = typeof v === 'string' ? v : '';
      if (!field.options.includes(s)) problems.push({ path, code: 'required' });
      return s;
    }
    case 'list': {
      const tokens = homeWorkflowTokens(typeof v === 'string' ? v : '');
      const re =
        field.format === 'id'
          ? PATTERNS.listId
          : field.format === 'value'
            ? PATTERNS.listValue
            : PATTERNS.listWord;
      if (tokens.length < field.min || tokens.length > field.max || new Set(tokens).size !== tokens.length)
        problems.push({
          path,
          code: tokens.length === 0 && field.min > 0 ? 'required' : 'count',
          min: field.min,
          max: field.max,
        });
      else if (!tokens.every((t) => re.test(t))) problems.push({ path, code: 'pattern' });
      return tokens;
    }
    case 'days':
    case 'roles': {
      const all = Array.isArray(v) ? [...(v as readonly string[])] : [];
      if (!all.length) problems.push({ path, code: 'required' });
      return all;
    }
    case 'marks':
      return field.options.filter((x) => Array.isArray(v) && (v as readonly string[]).includes(x));
    case 'fixed':
      return field.value;
    case 'group': {
      if (v === null || v === undefined || typeof v !== 'object' || Array.isArray(v)) {
        if (field.optional) return null;
        problems.push({ path, code: 'required' });
        return null;
      }
      return buildGroup(field.fields, v as HomeWorkflowFormValue, path, problems);
    }
    case 'variant': {
      const obj = (v && typeof v === 'object' && !Array.isArray(v) ? v : {}) as HomeWorkflowFormValue;
      const tag = typeof obj[field.tag] === 'string' ? (obj[field.tag] as string) : '';
      const fields = field.options[tag];
      if (!fields) {
        problems.push({ path: join(path, field.tag), code: 'required' });
        return {};
      }
      const built = buildGroup(fields, obj, path, problems);
      return field.tag === '$' ? built : { [field.tag]: tag, ...built };
    }
    case 'rows': {
      const rows = Array.isArray(v) ? (v as readonly HomeWorkflowFormValue[]) : [];
      if (rows.length < field.min || rows.length > field.max)
        problems.push({ path, code: 'count', min: field.min, max: field.max });
      return rows.map((row, i) => buildGroup(field.fields, row, join(path, String(i)), problems));
    }
  }
}

const join = (path: string, key: string) => (path ? `${path}.${key}` : key);

/** The device a value belongs to: what comes before its dot. */
function deviceOf(value: HomeWorkflowFormLeaf | undefined): string {
  return typeof value === 'string' ? (value.trim().split('.')[0] ?? '') : '';
}

function chosenTag(
  field: Extract<HomeWorkflowField, { kind: 'variant' }>,
  v: HomeWorkflowFormLeaf | undefined,
): string {
  const tag =
    v && typeof v === 'object' && !Array.isArray(v) ? (v as HomeWorkflowFormValue)[field.tag] : null;
  return typeof tag === 'string' ? tag : (field.absent ?? '');
}

/** An item's own id: the one it has, else one made from its name, and only then missing a name. */
function ownId(
  field: Extract<HomeWorkflowField, { kind: 'text' }>,
  form: HomeWorkflowFormValue,
  path: string,
  problems: HomeWorkflowFormProblem[],
  taken: ReadonlySet<string>,
): string {
  const typed = typeof form[field.key] === 'string' ? (form[field.key] as string).trim() : '';
  if (typed && PATTERNS.id.test(typed)) return typed;
  const name = field.named ? typed : typeof form.name === 'string' ? form.name.trim() : '';
  if (name) return homeWorkflowIdFrom(name, taken);
  const at = join(path, field.named ? field.key : 'name');
  if (!problems.some((p) => p.path === at)) problems.push({ path: at, code: 'required' });
  return '';
}

function buildGroup(
  fields: readonly HomeWorkflowField[],
  form: HomeWorkflowFormValue,
  path: string,
  problems: HomeWorkflowFormProblem[],
  taken: ReadonlySet<string> = new Set(),
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const f of fields) {
    if (f.kind === 'variant' && f.inline) {
      const tag = typeof form[f.tag] === 'string' ? (form[f.tag] as string) : '';
      const options = f.options[tag];
      if (!options) problems.push({ path: join(path, f.tag), code: 'required' });
      out[f.tag] = tag;
      Object.assign(out, buildGroup(options ?? [], form, path, problems, taken));
    } else if (f.kind === 'text' && (f.own || f.named)) {
      out[f.key] = ownId(f, form, path, problems, taken);
    } else {
      // A value names its device, so the device is never asked for.
      const typed =
        f.kind === 'text' && f.filled && f.format === 'device' ? deviceOf(form.valueId) : form[f.key];
      // An option said by leaving the whole key out asks for nothing.
      if (f.kind === 'variant' && f.absent !== undefined && chosenTag(f, typed) === f.absent) continue;
      const v = buildLeaf(f, typed, join(path, f.key), problems);
      if (f.drop && (v === null || (Array.isArray(v) && !v.length))) continue;
      // The Home box's default is said by leaving the key out, so an item that never named it reads as before.
      if (f.kind !== 'choice' || f.absent === undefined || v !== f.absent) out[f.key] = v;
    }
  }
  return out;
}

/**
 * Where in the form a schema's issue is: the deepest field of the path. A field's own format the contract narrows (a
 * water id without underscores) is a `pattern`; a group's or the item's rule is a `fit` with the group's hint.
 */
function fitAt(
  fields: readonly HomeWorkflowField[],
  path: readonly (string | number)[],
): HomeWorkflowFormProblem {
  let at: readonly HomeWorkflowField[] = fields;
  let hint: string | undefined;
  const walked: string[] = [];
  for (const key of path) {
    if (typeof key === 'number') {
      walked.push(String(key));
      continue;
    }
    const f = at.find((x) => x.key === key) ?? inlineField(at, key);
    if (!f) break;
    walked.push(key);
    if (f.kind === 'group' || f.kind === 'rows') {
      hint = f.hint ?? hint;
      at = f.fields;
    } else if (f.kind === 'variant') {
      at = Object.values(f.options).flat();
    } else return { path: walked.join('.'), code: 'pattern' };
  }
  return { path: walked.join('.'), code: 'fit', ...(hint ? { hint } : {}) };
}

/** A field an inline variant's options hold (a valve's `openPercent`). */
function inlineField(fields: readonly HomeWorkflowField[], key: string): HomeWorkflowField | undefined {
  for (const f of fields)
    if (f.kind === 'variant' && f.inline) {
      const found = Object.values(f.options)
        .flat()
        .find((x) => x.key === key);
      if (found) return found;
    }
  return undefined;
}

const SCHEMA = {
  climate: ClimateSetupItemSchema,
  water: WaterSetupItemSchema,
  charging: ChargingSetupItemSchema,
} as const;

/** What the section's whole item must satisfy besides each field: the words' key of the rule (`hint.<key>`). */
const ITEM_HINT: Readonly<Record<WorkflowKind, Readonly<Record<string, string>>>> = {
  climate: { equipment: 'equipment', zone: 'zone', ventilation: 'stages' },
  water: { zone: 'zoneFeedback', interlock: 'scope' },
  charging: { charger: 'charger', supply: 'supply' },
};

/**
 * The item to put into the draft, built from the form through the contract's own schema; or every problem, by the
 * form's path. A problem of how values fit together names the group it is in and the words that explain the rule.
 */
export function homeWorkflowFormBuild(
  kind: WorkflowKind,
  section: string,
  form: HomeWorkflowFormValue,
  o: HomeWorkflowFormOptions = {},
): { ok: true; put: HomeWorkflowSetupItem } | { ok: false; problems: readonly HomeWorkflowFormProblem[] } {
  const fields = homeWorkflowFields(kind, section, o);
  if (!fields.length) return { ok: false, problems: [{ path: '', code: 'fit' }] };
  const problems: HomeWorkflowFormProblem[] = [];
  const item = buildGroup(fields, form, '', problems, o.taken);
  if (problems.length) return { ok: false, problems };
  const read = SCHEMA[kind].safeParse({ section, item });
  if (read.success) return { ok: true, put: read.data as HomeWorkflowSetupItem };
  const seen = new Set<string>();
  for (const issue of read.error.issues) {
    const path = issue.path.slice(issue.path[0] === 'item' ? 1 : 0).filter((p) => typeof p !== 'symbol') as (
      | string
      | number
    )[];
    const p = fitAt(fields, path);
    const hint =
      p.code === 'fit' ? (p.hint ?? (p.path === '' ? ITEM_HINT[kind][section] : undefined)) : undefined;
    const problem: HomeWorkflowFormProblem = { ...p, ...(hint ? { hint } : {}) };
    const key = `${problem.path}|${problem.hint ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    problems.push(problem);
  }
  return { ok: false, problems: problems.length ? problems : [{ path: '', code: 'fit' }] };
}

/** The form with one leaf changed, at a path of keys and row numbers; everything else as it was. */
export function homeWorkflowFormSet(
  form: HomeWorkflowFormValue,
  path: readonly (string | number)[],
  value: HomeWorkflowFormLeaf,
): HomeWorkflowFormValue {
  const [head, ...rest] = path;
  if (head === undefined) return form;
  const key = String(head);
  if (!rest.length) return { ...form, [key]: value };
  const child = form[key];
  if (Array.isArray(child)) {
    const rows = [...(child as readonly HomeWorkflowFormValue[])];
    const i = Number(rest[0]);
    const row = rows[i];
    if (!row) return form;
    rows[i] =
      rest.length === 1 ? (value as HomeWorkflowFormValue) : homeWorkflowFormSet(row, rest.slice(1), value);
    return { ...form, [key]: rows };
  }
  const obj = child && typeof child === 'object' ? (child as HomeWorkflowFormValue) : {};
  return { ...form, [key]: homeWorkflowFormSet(obj, rest, value) };
}

/** The leaf at a path, or undefined. */
export function homeWorkflowFormGet(
  form: HomeWorkflowFormValue,
  path: readonly (string | number)[],
): HomeWorkflowFormLeaf | undefined {
  let at: unknown = form;
  for (const p of path) {
    if (at === null || typeof at !== 'object') return undefined;
    at = (at as Record<string, unknown>)[String(p)];
  }
  return at as HomeWorkflowFormLeaf | undefined;
}

/* An item in a list ------------------------------------------------------------------------------------------- */

/** An item's own id, where its section's items have one (a water system's settings have one too). */
export function homeWorkflowItemId(item: unknown): string | null {
  const id = (item as { id?: unknown } | null)?.id;
  return typeof id === 'string' ? id : null;
}

/** An item's own name, where the owner gave it one (water's supplies, zones, programs, interlocks and system). */
export function homeWorkflowItemName(item: unknown): string | null {
  const name = (item as { name?: unknown } | null)?.name;
  return typeof name === 'string' && name.trim() ? name.trim() : null;
}

/** The item kind a section's item is, as answers name it (`WorkflowItemRef.item`). */
export const HOME_WORKFLOW_SECTION_ITEM: Readonly<Record<string, string>> = {
  equipment: 'equipment',
  circuit: 'circuit',
  zone: 'zone',
  interlock: 'interlock',
  ventilation: 'ventilation',
  exercise: 'exercise',
  supply: 'supply',
  program: 'program',
  charger: 'charger',
  settings: 'system',
};

/**
 * The section a setup path starts in (`zones[1].heating.frostC` is `zone`, item 1, at `heating.frostC`), as the Home
 * box's checks name its paths: a list section's plural with the item's place, a single section by its name.
 */
export function homeWorkflowPathPlace(
  kind: WorkflowKind,
  path: string,
): { section: string; index: number | null; rest: string } | null {
  const m = /^([A-Za-z]+)(?:\[(\d+)\])?(?:\.(.*))?$/.exec(path);
  if (!m) return null;
  const [, head = '', index, rest = ''] = m;
  const sections = homeWorkflowSections(kind) as readonly string[];
  const plural: Record<string, string> = {
    equipment: 'equipment',
    circuits: 'circuit',
    zones: 'zone',
    interlocks: 'interlock',
    supplies: 'supply',
    programs: 'program',
    chargers: 'charger',
    groups: 'group',
    schedules: 'schedule',
  };
  const section = plural[head] ?? (sections.includes(head) ? head : null);
  if (!section || !sections.includes(section)) return null;
  return { section, index: index === undefined ? null : Number(index), rest };
}

/** The last key of a path that names a field (`heating.frostC` is `frostC`, `stages[2].upPct` is `upPct`). */
export function homeWorkflowPathField(rest: string): string | null {
  const keys = rest
    .split(/[.[\]]/)
    .filter(Boolean)
    .filter((k) => !/^\d+$/.test(k));
  return keys.at(-1) ?? null;
}
