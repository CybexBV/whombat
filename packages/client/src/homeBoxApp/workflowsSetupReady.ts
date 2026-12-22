/**
 * The setup forms of climate from Home API 2.57 and of watering from 2.58, for a person who knows rooms and valves but
 * no ids: a name comes first, every device and reading is chosen from what Home found, everything else from the draft
 * itself, times are in minutes, and the settings most homes never touch sit apart (`more`). A Home box below those minors
 * keeps the forms of `workflowsSetup.ts` exactly as they were.
 *
 * No table names a brand, a room or a device: what a value may be comes from the Home box (`workflows.candidates`).
 */
import {
  CLIMATE_READY_LIMITS,
  CLIMATE_SETUP_LIMITS,
  UNITS,
  WATER_READY_LIMITS,
  WATER_SETUP_LIMITS,
  WATER_ZONE_MEASURES,
} from '@whombat/home-api/v2';
import {
  bool,
  choice,
  group,
  type HomeWorkflowField,
  type HomeWorkflowPick,
  type HomeWorkflowUse,
  int,
  list,
  minutes,
  num,
  text,
} from './workflowsSetupFields';

const CL = CLIMATE_SETUP_LIMITS;
const CR = CLIMATE_READY_LIMITS;
const WL = WATER_SETUP_LIMITS;
const WR = WATER_READY_LIMITS;

const found = (use: HomeWorkflowUse): HomeWorkflowPick => ({ from: 'home', use });
const draft = (section: string, role?: string): HomeWorkflowPick => ({
  from: 'draft',
  section,
  ...(role ? { role } : {}),
});

/** An item's name first; its id is made from it and never shown. */
const NAMED: readonly HomeWorkflowField[] = [text('name', 'name'), text('id', 'id', { own: true })];
/** Climate's names are younger than its items, so an item may still have none. */
const MAYBE_NAMED: readonly HomeWorkflowField[] = [
  text('name', 'name', { optional: true, drop: true }),
  text('id', 'id', { own: true }),
];

const whenOf = (key: string, set: 'whenClimate' | 'whenWater', states: number): HomeWorkflowField => ({
  key,
  kind: 'variant',
  tag: 'kind',
  set,
  options: {
    open: [bool('open', 'isOpen')],
    on: [bool('on', 'isOn')],
    state: [list('states', 'word', 1, states)],
    above: [num('value', { min: -1e6, max: 1e6 }), choice('unit', UNITS, 'unit')],
    below: [num('value', { min: -1e6, max: 1e6 }), choice('unit', UNITS, 'unit')],
  },
});

/* Climate ----------------------------------------------------------------------------------------------------- */

/** What Home switches and what measures it: one choice fills both, with the device they belong to. */
const written = (use: HomeWorkflowUse): readonly HomeWorkflowField[] => [
  text('valueId', 'value', { label: 'pickOutput', pick: found(use) }),
  text('deviceId', 'device', { filled: true }),
  text('feedbackValueId', 'value', { filled: true }),
  num('feedbackTimeoutS', CL.feedbackTimeoutS, { more: true }),
];

export const CLIMATE_READY_FIELDS: Readonly<Record<string, readonly HomeWorkflowField[]>> = {
  equipment: [
    {
      key: 'role',
      kind: 'variant',
      tag: 'role',
      set: 'role',
      inline: true,
      options: {
        valve: [
          ...written('valve'),
          ...MAYBE_NAMED,
          {
            key: 'drive',
            kind: 'variant',
            tag: 'by',
            set: 'drive',
            absent: 'position',
            explain: true,
            options: { position: [], switch: [minutes('travelS', CR.travelS)] },
          },
          int('openPercent', { min: 10, max: 100 }, { more: true }),
          int('openMinPercent', { min: 5, max: 100 }, { more: true }),
          int('closedMaxPercent', { min: 0, max: 5 }, { more: true }),
        ],
        source: [
          ...written('source'),
          ...MAYBE_NAMED,
          {
            key: 'protects',
            kind: 'marks',
            set: 'protects',
            options: ['high_limit', 'no_flow', 'condensation', 'frost'],
            drop: true,
          },
          minutes('minRunS', CL.minRunS, { more: true }),
          minutes('minOffS', CL.minOffS, { more: true }),
          int('maxStartsPerHour', CL.maxStartsPerHour, { more: true }),
        ],
        circulator: [...written('circulator'), ...MAYBE_NAMED, minutes('runOnS', CL.runOnS, { more: true })],
        selector: [
          ...written('selector'),
          ...MAYBE_NAMED,
          {
            key: 'write',
            kind: 'variant',
            tag: 'as',
            set: 'write',
            options: { heat_cool: [], switch: [bool('coolingWhenOn')] },
          },
        ],
        fan: [
          ...written('fan'),
          ...MAYBE_NAMED,
          int('tolerancePercent', { min: 0, max: 10 }, { more: true }),
        ],
      },
    },
  ],
  circuit: [
    ...MAYBE_NAMED,
    text('source', 'id', { label: 'pickSource', pick: draft('equipment', 'source') }),
    text('circulator', 'id', {
      label: 'pickCirculator',
      optional: true,
      pick: draft('equipment', 'circulator'),
    }),
    {
      key: 'mode',
      kind: 'variant',
      tag: 'mode',
      set: 'mode',
      inline: true,
      options: {
        heating: [],
        cooling: [],
        changeover: [
          group(
            'changeover',
            [
              {
                key: 'decision',
                kind: 'variant',
                tag: 'by',
                set: 'decision',
                options: {
                  reading: [],
                  outdoor: [
                    num('heatFromC', CR.heatFromC),
                    num('coolFromC', CR.coolFromC),
                    int('averageHours', CR.averageHours, { more: true }),
                  ],
                  owner: [],
                },
              },
              group(
                'mode',
                [
                  text('valueId', 'value', { label: 'pickMode', pick: found('mode') }),
                  {
                    key: 'says',
                    kind: 'variant',
                    tag: 'as',
                    set: 'says',
                    options: {
                      words: [
                        list('heating', 'word', 1, CR.modeWords, { label: 'wordsHeating' }),
                        list('cooling', 'word', 1, CR.modeWords, { label: 'wordsCooling' }),
                        list('neither', 'word', 0, CR.modeWords, { label: 'wordsNeither' }),
                      ],
                      on: [bool('cooling', 'onIsCooling')],
                    },
                  },
                  minutes('maxAgeS', { min: 60, max: 86_400 }, { optional: true, more: true }),
                ],
                { label: 'modeProof', hint: 'modeProof' },
              ),
              list('selectors', 'id', 0, CR.selectors, { pick: draft('equipment', 'selector') }),
              minutes('settleS', CR.settleS, { more: true }),
              int('minHoursBetween', CR.minHoursBetween, { more: true }),
            ],
            { hint: 'changeover' },
          ),
        ],
      },
    },
    group(
      'supply',
      [
        text('valueId', 'value', { label: 'pickSupplyWater', pick: found('supply_temperature') }),
        num('heatingMinC', CR.heatingMinC, { optional: true }),
        num('coolingMaxC', CR.coolingMaxC, { optional: true }),
        num('pipeMarginC', CR.pipeMarginC, { optional: true }),
      ],
      { optional: true, drop: true, label: 'supplyWater', hint: 'supplyWater' },
    ),
    int('minOpenValves', CR.minOpenValves, { optional: true, drop: true, more: true }),
    int('maxValvesMoving', { min: 1, max: 4 }, { more: true }),
  ],
  zone: [
    ...MAYBE_NAMED,
    list('temperatures', 'value', 1, CL.temperaturesPerZone, {
      label: 'pickTemperatures',
      pick: found('temperature'),
    }),
    text('humidity', 'value', { label: 'pickHumidity', optional: true, pick: found('humidity') }),
    text('surface', 'value', { label: 'pickSurface', optional: true, pick: found('surface') }),
    group(
      'heating',
      [
        text('circuit', 'id', { label: 'pickCircuit', pick: draft('circuit') }),
        list('valves', 'id', 1, CL.valvesPerZone, {
          label: 'pickValves',
          pick: draft('equipment', 'valve'),
        }),
        num('comfortC', CL.comfortC, { label: 'comfortHeatC' }),
        num('hysteresisC', CL.hysteresisC, { more: true }),
        num('frostC', CL.frostC, { more: true }),
        num('overheatC', CL.overheatC, { more: true }),
        num('maxSurfaceC', CR.maxSurfaceC, { optional: true, drop: true, more: true }),
      ],
      { optional: true, hint: 'heating' },
    ),
    group(
      'cooling',
      [
        text('circuit', 'id', { label: 'pickCircuit', pick: draft('circuit') }),
        list('valves', 'id', 1, CL.valvesPerZone, {
          label: 'pickValves',
          pick: draft('equipment', 'valve'),
        }),
        num('comfortC', CL.comfortC, { label: 'comfortCoolC' }),
        num('hysteresisC', CL.hysteresisC, { more: true }),
        num('dewMarginC', CL.dewMarginC, { more: true }),
      ],
      { optional: true, hint: 'coolingReady' },
    ),
    {
      key: 'target',
      kind: 'variant',
      tag: 'from',
      set: 'target',
      absent: 'own',
      options: {
        own: [],
        thermostat: [
          text('setpointValueId', 'value', { pick: found('setpoint') }),
          text('coolSetpointValueId', 'value', { optional: true, more: true, pick: found('setpoint') }),
          num('coolingAboveC', CR.coolingAboveC, { more: true }),
        ],
        schedule: [text('schedule', 'id', { pick: draft('schedule') })],
      },
    },
    num('maxSpreadC', CL.maxSpreadC, { more: true }),
  ],
  group: [
    ...MAYBE_NAMED,
    text('supplyValve', 'id', { pick: draft('equipment', 'valve') }),
    text('circuit', 'id', { label: 'pickCircuit', pick: draft('circuit') }),
    list('zones', 'id', 1, CR.zonesPerGroup, { label: 'pickRooms', pick: draft('zone') }),
  ],
  schedule: [
    ...NAMED,
    {
      key: 'blocks',
      kind: 'rows',
      min: 1,
      max: CR.scheduleBlocks,
      hint: 'blocks',
      fields: [
        { key: 'days', kind: 'days' },
        text('at', 'time', { label: 'from' }),
        num('heatC', CL.comfortC),
        num('coolC', CL.comfortC),
      ],
    },
    text('timeZone', 'zone', { more: true }),
  ],
  interlock: [
    text('id', 'id', { label: 'name', named: true }),
    text('valueId', 'value', { label: 'pickInterlock', pick: found('interlock') }),
    whenOf('when', 'whenClimate', CL.interlockStates),
    list('appliesTo', 'id', 1, CL.interlockTargets, { label: 'pickEquipment', pick: draft('equipment') }),
    choice('effect', ['block', 'stop'], 'effectClimate'),
    minutes('maxAgeS', { min: 60, max: 86_400 }, { optional: true, more: true }),
  ],
  ventilation: [
    text('fan', 'id', { label: 'pickFan', pick: draft('equipment', 'fan') }),
    list('humidity', 'value', 1, CL.ventilationHumidity, {
      label: 'pickHumidities',
      pick: found('humidity'),
    }),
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
    text('outdoor', 'value', { label: 'pickOutdoor', optional: true, pick: found('outdoor') }),
    minutes('stageDwellS', CL.stageDwellS, { more: true }),
    num('frostOutdoorC', CL.outdoorFrostC, { more: true }),
    int('frostMaxStage', { min: 0, max: CL.ventilationStages - 1 }, { more: true }),
  ],
  exercise: [
    int('everyDays', CL.exerciseEveryDays),
    text('at', 'time'),
    minutes('durationS', CL.exerciseDurationS),
    text('timeZone', 'zone', { more: true }),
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
    minutes('expiresInS', CL.alertExpiresS, { more: true }),
  ],
  settings: [
    bool('useWeather'),
    text('outdoor', 'value', {
      label: 'pickOutdoor',
      optional: true,
      drop: true,
      pick: found('outdoor'),
    }),
    group('energyOffset', [num('coolC', CR.energyCoolC), num('heatC', CR.energyHeatC)], {
      optional: true,
      drop: true,
      hint: 'energyOffset',
    }),
    minutes('sensorMaxAgeS', CL.sensorMaxAgeS, { more: true }),
    minutes('overrideHoldS', CL.overrideHoldS, { more: true }),
    int('commandsPerTick', CL.commandsPerTick, { more: true }),
  ],
};

/* Water ------------------------------------------------------------------------------------------------------- */

const outputOf = (use: 'valve' | 'pump'): HomeWorkflowField =>
  group(
    'output',
    [
      text('valueId', 'value', { label: use === 'pump' ? 'pickPump' : 'pickValve', pick: found(use) }),
      text('deviceId', 'device', { filled: true }),
      choice('operation', ['switch', 'valve'], 'operation', undefined, { more: true }),
    ],
    { label: use === 'pump' ? 'pumpItself' : 'valveItself' },
  );

/** How it closes with Home gone: the owner says nothing, or how the device does it. */
const deviceLimit: HomeWorkflowField = {
  key: 'deviceLimit',
  kind: 'variant',
  tag: 'how',
  set: 'deviceLimit',
  absent: 'none',
  explain: true,
  options: {
    none: [],
    with_open: [minutes('slackS', WR.slackS, { more: true })],
    setting: [minutes('seconds', WR.deviceLimitS, { label: 'limitMinutes' })],
    declared: [minutes('seconds', WR.deviceLimitS, { label: 'limitMinutes' })],
  },
};

const season: readonly HomeWorkflowField[] = [
  text('from', 'monthDay', { label: 'seasonFrom' }),
  text('to', 'monthDay', { label: 'seasonTo' }),
];

export const WATER_READY_FIELDS: Readonly<Record<string, readonly HomeWorkflowField[]>> = {
  supply: [
    ...NAMED,
    group(
      'pump',
      [
        outputOf('pump'),
        group(
          'power',
          [
            text('valueId', 'value', { label: 'pickPumpPower', pick: found('pump_power') }),
            num('runningMinW', { min: 1, max: 20_000 }),
            num('stoppedMaxW', { min: 0, max: 20_000 }),
            int('maxAgeS', WL.readingMaxAgeS, { more: true }),
          ],
          { optional: true, hint: 'pumpPower', label: 'pumpPower' },
        ),
        deviceLimit,
        minutes('maxRunS', WL.pumpRunS, { label: 'pumpMaxRunS' }),
        minutes('minRestS', WL.pumpRestS, { more: true }),
      ],
      { optional: true },
    ),
    group(
      'mainValve',
      [
        outputOf('valve'),
        group(
          'feedback',
          [
            text('valueId', 'value', { label: 'pickPosition', pick: found('position') }),
            choice('reading', ['on', 'open'], 'zoneReading', undefined, { more: true }),
            int('maxAgeS', WL.readingMaxAgeS, { more: true }),
          ],
          { label: 'feedbackReady' },
        ),
        deviceLimit,
      ],
      { optional: true, drop: true, hint: 'mainValve' },
    ),
    group(
      'meter',
      [
        text('valueId', 'value', { label: 'pickMeter', pick: found('meter') }),
        num('maxLitresPerMinute', { min: 1, max: 1_000 }),
        num('confirmLitres', { min: 0.5, max: 500 }, { more: true }),
        int('windowS', WL.meterWindowS, { more: true }),
        num('leakLitres', { min: 0, max: 50 }, { more: true }),
        int('stopWindowS', WL.meterWindowS, { more: true }),
        int('maxAgeS', WL.readingMaxAgeS, { more: true }),
      ],
      { optional: true, hint: 'meter' },
    ),
  ],
  zone: [
    outputOf('valve'),
    ...NAMED,
    text('supplyId', 'id', { label: 'pickSupply', pick: draft('supply') }),
    group(
      'feedback',
      [
        choice('measures', WATER_ZONE_MEASURES, 'zoneMeasures', undefined, {
          absent: 'position',
          explain: true,
        }),
        text('valueId', 'value', { label: 'pickPosition', pick: found('position') }),
        choice('reading', ['on', 'open'], 'zoneReading', undefined, { more: true }),
        int('maxAgeS', WL.readingMaxAgeS, { more: true }),
      ],
      { optional: true, hint: 'zoneFeedbackReady', label: 'feedbackReady' },
    ),
    deviceLimit,
    minutes('maxRunS', WL.zoneRunS),
    minutes('maxDailyS', WL.zoneDailyS),
    minutes('manualHoldS', WL.manualHoldS, { more: true }),
  ],
  program: [
    ...NAMED,
    bool('enabled'),
    { key: 'days', kind: 'days' },
    text('startAt', 'time'),
    {
      key: 'steps',
      kind: 'rows',
      min: 1,
      max: WL.programSteps,
      fields: [
        text('zoneId', 'id', { label: 'pickZone', pick: draft('zone') }),
        minutes('seconds', WL.zoneRunS, { label: 'runMinutes' }),
      ],
    },
    bool('skipWhenRain'),
    group('season', season, { optional: true, drop: true, label: 'programSeason', hint: 'programSeason' }),
    int('catchUpMinutes', WL.catchUpMinutes, { more: true }),
  ],
  season,
  rain: [
    bool('useWeather'),
    group(
      'amount',
      [num('skipFromMm', WR.skipFromMm), int('backHours', WR.backHours), int('aheadHours', WR.aheadHours)],
      { optional: true, drop: true, label: 'rainAmount', hint: 'rainAmount' },
    ),
    group(
      'sensor',
      [
        text('valueId', 'value', { label: 'pickRain', pick: found('rain') }),
        choice('reading', ['on', 'open', 'mm/h'], 'rainReading'),
        int('maxAgeS', WL.readingMaxAgeS, { more: true }),
      ],
      { optional: true },
    ),
    choice('whenUnknown', ['skip', 'water'], 'whenUnknown'),
  ],
  frost: [
    num('minOutdoorC', { min: 0, max: 15 }),
    text('localValueId', 'value', { label: 'pickOutdoor', optional: true, pick: found('outdoor') }),
    int('forecastHours', { min: 0, max: 24 }),
    minutes('localMaxAgeS', WL.readingMaxAgeS, { more: true }),
    num('maxDisagreementC', { min: 1, max: 15 }, { more: true }),
  ],
  interlock: [
    ...NAMED,
    text('valueId', 'value', { label: 'pickInterlock', pick: found('interlock') }),
    whenOf('when', 'whenWater', WL.interlockStates),
    group(
      'scope',
      [
        list('zones', 'id', 0, WL.zones, { label: 'pickZones', pick: draft('zone') }),
        list('supplies', 'id', 0, WL.supplies, { label: 'pickSupplies', pick: draft('supply') }),
      ],
      { hint: 'scope' },
    ),
    choice('effect', ['block_start', 'stop'], 'effectWater'),
    int('maxAgeS', WL.readingMaxAgeS, { more: true }),
  ],
  alerts: [
    choice('minRole', ['admin', 'owner'], 'alertRole'),
    bool('breakThroughQuiet'),
    choice('rehearsal', ['record', 'send'], 'rehearsal'),
  ],
  settings: [
    ...NAMED,
    text('timeZone', 'zone'),
    int('maxActiveZones', { min: 1, max: WL.activeZones }),
    int('feedbackTimeoutS', WL.feedbackTimeoutS, { more: true }),
    int('stopConfirmS', WL.stopConfirmS, { more: true }),
    int('queueTtlMinutes', WL.queueTtlMinutes, { more: true }),
  ],
};

/* Names and ids ------------------------------------------------------------------------------------------------ */

/**
 * An item's id made from its name (`Beds by the shed` is `beds-by-the-shed`), as every family takes one: lower case
 * letters, digits and hyphens, a letter first, at most 24, and none the draft has already.
 */
export function homeWorkflowIdFrom(name: string, taken: ReadonlySet<string> = new Set()): string {
  const plain = name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^[^a-z]+/, '')
    .slice(0, 24)
    .replace(/-+$/, '');
  const base = plain || 'item';
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) {
    const tail = `-${n}`;
    const next = `${base.slice(0, 24 - tail.length).replace(/-+$/, '')}${tail}`;
    if (!taken.has(next)) return next;
  }
}
