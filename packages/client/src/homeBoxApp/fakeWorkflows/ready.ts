/**
 * The made-up home from Home API 2.57 (climate) and 2.58 (water): one floor that heats and cools, two rooms behind an
 * upstairs supply valve, a valve head that only opens and closes, a room set by its thermostat and one by a schedule; a
 * main valve behind the well, beds that close by themselves and a lawn that doesn't, a season and rain by amount. What
 * the status parts of those minors say comes from here. Everything is simulated: nothing here reaches a device.
 */
import {
  type ClimateCircuitRow,
  type ClimateComfortRow,
  type ClimateCompareRow,
  type ClimateOwnerRow,
  type ClimateSetupItem,
  ClimateSetupItem as ClimateSetupItemSchema,
  type WaterPlanRow,
  type WaterSetupItem,
  WaterSetupItem as WaterSetupItemSchema,
  type WaterZoneRow,
  type WorkflowControlRefusal,
  type WorkflowsControlInput,
} from '@whombat/home-api/v2';
import { LIVING_VALVE, LIVING_ZONE } from '@whombat/home-api/v2/examples';
import { bed, type Family, type Item, iso, type Reading, valve } from './fixtures';

/* The contract's examples of 2.57 and 2.58 (`workflows-ready-examples.ts`), which it shares only as calls. */

const PUMP_MODE = {
  id: 'pump-mode',
  name: 'Heat pump heating or cooling',
  role: 'selector',
  deviceId: 'heat-pump',
  valueId: 'heat-pump.heat-cool',
  feedbackValueId: 'heat-pump.running-mode',
  feedbackTimeoutS: 300,
  write: { as: 'heat_cool' },
} as const;
const FLOOR_CIRCUIT = {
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
const LIVING_BOTH = {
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
const UPSTAIRS_GROUP = {
  id: 'upstairs',
  name: 'Upstairs',
  circuit: 'floor',
  supplyValve: 'upstairs-supply',
  zones: ['bedroom', 'study'],
} as const;
const BEDROOM_WEEK = {
  id: 'bedrooms',
  name: 'Bedrooms',
  timeZone: 'Europe/Amsterdam',
  blocks: [
    { days: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'], at: '06:30', heatC: 18.5, coolC: 24 },
    { days: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'], at: '22:00', heatC: 16.5, coolC: 23 },
  ],
} as const;
const STUDY_HEAD = {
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
const GARDEN_MAIN = {
  output: { deviceId: 'garden-main', valueId: 'garden-main.on', operation: 'switch' },
  feedback: { valueId: 'garden-main.open', reading: 'open', maxAgeS: 60 },
} as const;

const DAY = 86_400_000;
const deg = (value: number): Reading => ({ kind: 'number', value, unit: '°C' });
const pct = (value: number): Reading => ({ kind: 'number', value, unit: '%' });

/** What the sensors only this home has read now. */
export const readySensors = new Map<string, Reading>([
  ['heat-pump.running-mode', { kind: 'state', state: 'heating' }],
  ['floor-supply.temperature', deg(31.4)],
  ['living-thermostat.set-to', deg(20.5)],
  ['bedroom-wall.temperature', deg(16.9)],
  ['bedroom-wall.humidity', pct(51)],
  ['bedroom-floor.temperature', deg(22.6)],
  ['study-wall.temperature', deg(18.9)],
  ['study-wall.humidity', pct(44)],
  ['study-floor.temperature', deg(21.8)],
  ['garden-main.open', { kind: 'open', open: false }],
]);

export function readyClimate(nl: boolean): Item[] {
  const say = (en: string, dutch: string) => (nl ? dutch : en);
  const room = (id: string, name: string, loop: string) => ({
    ...LIVING_ZONE,
    id,
    name,
    temperatures: [`${id}-wall.temperature`],
    humidity: `${id}-wall.humidity`,
    surface: `${id}-floor.temperature`,
    heating: { ...LIVING_ZONE.heating, valves: [loop], comfortC: 18.5 },
    cooling: { circuit: 'floor', valves: [loop], comfortC: 24, hysteresisC: 0.6, dewMarginC: 2 },
    target: { from: 'schedule', schedule: 'bedrooms' },
  });
  return [
    { section: 'equipment', item: { ...LIVING_VALVE, name: say('Living room loop', 'Groep woonkamer') } },
    {
      section: 'equipment',
      item: { ...valve('bedroom-valve'), name: say('Bedroom loop', 'Groep slaapkamer') },
    },
    { section: 'equipment', item: { ...STUDY_HEAD, name: say('Study loop', 'Groep studeerkamer') } },
    {
      section: 'equipment',
      item: { ...valve('upstairs-supply'), name: say('Upstairs supply valve', 'Aanvoerklep boven') },
    },
    {
      section: 'equipment',
      item: {
        id: 'heat-pump',
        name: say('Heat pump', 'Warmtepomp'),
        role: 'source',
        deviceId: 'heat-pump',
        valueId: 'heat-pump.on',
        feedbackValueId: 'heat-pump.running',
        feedbackTimeoutS: 90,
        minRunS: 600,
        minOffS: 600,
        maxStartsPerHour: 3,
        protects: ['high_limit', 'no_flow'],
      },
    },
    {
      section: 'equipment',
      item: {
        id: 'floor-pump',
        name: say('Floor pump', 'Vloerpomp'),
        role: 'circulator',
        deviceId: 'floor-pump',
        valueId: 'floor-pump.on',
        feedbackValueId: 'floor-pump.running',
        feedbackTimeoutS: 60,
        runOnS: 120,
      },
    },
    { section: 'equipment', item: { ...PUMP_MODE, name: say('Heating or cooling', 'Verwarmen of koelen') } },
    { section: 'circuit', item: { ...FLOOR_CIRCUIT, name: say('Floor', 'Vloer') } },
    { section: 'zone', item: { ...LIVING_BOTH, name: say('Living room', 'Woonkamer') } },
    { section: 'zone', item: room('bedroom', say('Bedroom', 'Slaapkamer'), 'bedroom-valve') },
    { section: 'zone', item: room('study', say('Study', 'Studeerkamer'), 'study-valve') },
    { section: 'group', item: { ...UPSTAIRS_GROUP, name: say('Upstairs', 'Boven') } },
    { section: 'schedule', item: { ...BEDROOM_WEEK, name: say('Bedrooms', 'Slaapkamers') } },
    {
      section: 'settings',
      item: { useWeather: true, sensorMaxAgeS: 900, overrideHoldS: 1_800, commandsPerTick: 6 },
    },
  ].map((i) => ClimateSetupItemSchema.parse(i));
}

/** The garden with what 2.58 adds, over the zones, programs and guards it already has. */
export function readyWater(items: readonly Item[]): Item[] {
  return [
    ...items.map((entry) => {
      const it = entry as WaterSetupItem;
      if (it.section === 'supply') return { section: 'supply', item: { ...it.item, mainValve: GARDEN_MAIN } };
      if (it.section === 'zone' && it.item.id === 'beds')
        return { section: 'zone', item: { ...it.item, deviceLimit: { how: 'with_open', slackS: 60 } } };
      if (it.section === 'zone' && it.item.id === 'herbs')
        return { section: 'zone', item: { ...it.item, deviceLimit: { how: 'declared', seconds: 1_800 } } };
      if (it.section === 'rain')
        return {
          section: 'rain',
          item: { ...it.item, amount: { skipFromMm: 5, backHours: 24, aheadHours: 12 } },
        };
      return it;
    }),
    { section: 'season', item: { from: '04-01', to: '10-15' } },
  ].map((i) => WaterSetupItemSchema.parse(i));
}

/** What Home fills a draft with from what it found: every room and valve it knows, nothing decided for the owner. */
export function readyFound(kind: 'climate' | 'water', nl: boolean): Item[] {
  if (kind === 'climate')
    return (readyClimate(nl) as ClimateSetupItem[]).flatMap((it): Item[] => {
      if (it.section === 'schedule') return [];
      if (it.section === 'zone' && it.item.target?.from === 'schedule') {
        const { target: _target, ...item } = it.item;
        return [{ section: 'zone', item }];
      }
      if (it.section === 'equipment' && it.item.role === 'source') {
        const { protects: _protects, ...item } = it.item;
        return [{ section: 'equipment', item }];
      }
      return [it];
    });
  const mains = { id: 'mains', name: nl ? 'Waterleiding' : 'Mains water', meter: null, pump: null };
  return [
    { section: 'supply', item: mains },
    ...(
      [
        ['beds', nl ? 'Bloembedden' : 'Flower beds'],
        ['lawn', nl ? 'Gazon' : 'Lawn'],
        ['herbs', nl ? 'Kruidentuin' : 'Herbs'],
      ] as const
    ).map(([id, name]) => ({
      section: 'zone',
      item: { ...bed(id, name, true), supplyId: 'mains', maxRunS: 1_200, maxDailyS: 2_400 },
    })),
    { section: 'rain', item: { sensor: null, useWeather: true, whenUnknown: 'skip' } },
    {
      section: 'frost',
      item: {
        minOutdoorC: 3,
        localValueId: 'garden-air.temperature',
        localMaxAgeS: 600,
        maxDisagreementC: 4,
        forecastHours: 6,
      },
    },
    {
      section: 'settings',
      item: {
        id: 'garden',
        name: nl ? 'Tuin' : 'Garden',
        timeZone: 'Europe/Amsterdam',
        feedbackTimeoutS: 30,
        stopConfirmS: 60,
        maxActiveZones: 1,
        queueTtlMinutes: 60,
      },
    },
  ].map((i) => WaterSetupItemSchema.parse(i));
}

/* Climate now ----------------------------------------------------------------------------------------------------- */

export interface ReadyState {
  /** What each circuit's water does by its own reading, and since when. */
  mode: Map<string, { now: 'heating' | 'cooling'; since: number }>;
  /** A person's choice for a circuit. */
  chosen: Map<string, { want: 'heating' | 'cooling'; by: string; until: number | null }>;
  /** A changeover under way: six steps of three seconds each. */
  changing: Map<string, { want: 'heating' | 'cooling'; started: number }>;
  /** A person's change of a room, for a while. */
  targets: Map<string, { heatC: number | null; coolC: number | null; until: number }>;
}
export const readyState = (): ReadyState => ({
  mode: new Map(),
  chosen: new Map(),
  changing: new Map(),
  targets: new Map(),
});

const PHASES = [
  'stopping_source',
  'run_on',
  'closing_valves',
  'settling',
  'switching',
  'confirming',
] as const;
export const READY_PHASE_MS = 3_000;

const climateOf = (state: Family) => state.items as ClimateSetupItem[];
const circuitsOf = (state: Family) =>
  climateOf(state).flatMap((i) => (i.section === 'circuit' ? [i.item] : []));
const roomsOf = (state: Family) => climateOf(state).flatMap((i) => (i.section === 'zone' ? [i.item] : []));

const modeOf = (state: Family, circuit: string, fixed: string) =>
  state.ready.mode.get(circuit)?.now ?? (fixed === 'cooling' ? 'cooling' : 'heating');

/** Moves a changeover on by the clock; true when one finished. */
export function advanceClimate(state: Family, now: number): void {
  for (const [id, change] of state.ready.changing) {
    const end = change.started + PHASES.length * READY_PHASE_MS;
    if (now < end) continue;
    state.ready.changing.delete(id);
    state.ready.mode.set(id, { now: change.want, since: end });
    state.revision++;
  }
  for (const [zone, t] of state.ready.targets) if (now >= t.until) state.ready.targets.delete(zone);
}

export function circuitRows(state: Family, open: ReadonlySet<string>, now: number): ClimateCircuitRow[] {
  return circuitsOf(state).map((c) => {
    const changes = c.mode === 'changeover';
    const mode = modeOf(state, c.id, c.mode);
    const chosen = state.ready.chosen.get(c.id) ?? null;
    const change = state.ready.changing.get(c.id) ?? null;
    const phase = change
      ? (PHASES[Math.min(PHASES.length - 1, Math.floor((now - change.started) / READY_PHASE_MS))] ?? 'steady')
      : 'steady';
    const by = c.changeover?.decision.by;
    return {
      circuit: c.id,
      name: c.name ?? null,
      changes,
      now: mode,
      want: change?.want ?? mode,
      decidedBy: !changes ? 'fixed' : chosen ? 'person' : by === 'owner' ? 'outdoor' : (by ?? 'outdoor'),
      chosen: chosen ? { by: chosen.by, until: chosen.until ? iso(chosen.until) : null } : null,
      phase,
      phaseSince: iso(
        change
          ? change.started + Math.floor((now - change.started) / READY_PHASE_MS) * READY_PHASE_MS
          : (state.ready.mode.get(c.id)?.since ?? now - 76 * DAY),
      ),
      waits: null,
      notBefore: null,
      outdoorMeanC: 5.1,
      supplyC: c.supply ? (mode === 'heating' ? 31.4 : 19.2) : null,
      open: change ? 0 : open.size,
      simulated: true,
    };
  });
}

/** The end of the schedule's block now, and what it says. */
function blockNow(state: Family, id: string, now: number) {
  const plan = climateOf(state).find((i) => i.section === 'schedule' && i.item.id === id);
  if (plan?.section !== 'schedule') return null;
  const at = (t: number) => {
    const p = new Intl.DateTimeFormat('en-GB', {
      timeZone: plan.item.timeZone,
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(new Date(t));
    const part = (type: string) => p.find((x) => x.type === type)?.value ?? '';
    return { day: part('weekday').toLowerCase(), time: `${part('hour')}:${part('minute')}` };
  };
  const starts = (t: number) => {
    const { day, time } = at(t);
    return plan.item.blocks.find((b) => b.at === time && (b.days as readonly string[]).includes(day)) ?? null;
  };
  const minute = Math.floor(now / 60_000) * 60_000;
  let current: ReturnType<typeof starts> = null;
  for (let t = minute; !current && t > minute - 8 * DAY; t -= 60_000) current = starts(t);
  let until: number | null = null;
  for (let t = minute + 60_000; until === null && t < minute + 8 * DAY; t += 60_000) if (starts(t)) until = t;
  return current ? { heatC: current.heatC, coolC: current.coolC, until } : null;
}

export function comfortRows(
  state: Family,
  zones: readonly { zone: string; heat: boolean; cool: boolean; frost: boolean; dewBlocked: boolean }[],
  read: (valueId: string) => Reading | null,
  now: number,
): ClimateComfortRow[] {
  const number = (id: string | null | undefined) => {
    const r = id ? read(id) : null;
    return r?.kind === 'number' ? r.value : null;
  };
  return roomsOf(state).map((z) => {
    const does = zones.find((x) => x.zone === z.id);
    const temperatures = z.temperatures.flatMap((id) => number(id) ?? []);
    const temperatureC = temperatures.length
      ? Math.round((temperatures.reduce((a, b) => a + b, 0) / temperatures.length) * 10) / 10
      : null;
    const person = state.ready.targets.get(z.id);
    const block = z.target?.from === 'schedule' ? blockNow(state, z.target.schedule, now) : null;
    const thermostat = z.target?.from === 'thermostat' ? z.target : null;
    const set = thermostat ? number(thermostat.setpointValueId) : null;
    const heatToC = z.heating ? (person?.heatC ?? block?.heatC ?? set ?? z.heating.comfortC) : null;
    const coolToC = z.cooling
      ? (person?.coolC ??
        block?.coolC ??
        (set !== null && thermostat ? set + thermostat.coolingAboveC : z.cooling.comfortC))
      : null;
    const changing = state.ready.changing.size > 0;
    const doing =
      !does || temperatureC === null || changing
        ? 'waits'
        : does.heat
          ? does.frost
            ? 'protects'
            : 'heats'
          : does.cool
            ? 'cools'
            : 'rests';
    return {
      zone: z.id,
      name: z.name ?? null,
      room: z.name ?? null,
      temperatureC,
      humidityPct: number(z.humidity),
      surfaceC: number(z.surface),
      dewPointC: null,
      heatToC,
      coolToC,
      from: person ? 'person' : thermostat && set !== null ? 'thermostat' : block ? 'schedule' : 'fixed',
      until: person ? iso(person.until) : block?.until ? iso(block.until) : null,
      setpoint: thermostat?.setpointValueId ?? null,
      energyC: 0,
      does: doing,
      why: doing === 'waits' ? (changing ? 'other_mode' : 'no_reading') : null,
    };
  });
}

export function ownerRows(state: Family): ClimateOwnerRow[] {
  return climateOf(state).flatMap((i) => {
    if (i.section !== 'equipment' || i.item.role !== 'valve') return [];
    const d = i.item;
    const floor = d.id === 'living-valve';
    const outside = d.id === 'study-valve';
    const mine = state.enabled ? (['climate'] as const) : [];
    const writers: ClimateOwnerRow['writers'] = floor ? [...mine, 'floor_rule'] : [...mine];
    return [
      {
        valueId: d.valueId,
        item: { item: 'equipment', id: d.id },
        device: d.name ?? d.id,
        room: null,
        writers,
        sends: floor ? 'floor_rule' : null,
        outside,
        conflict: writers.length + (outside ? 1 : 0) > 1,
      },
    ];
  });
}

export function compareRows(state: Family, now: number): ClimateCompareRow[] {
  if (!state.enabled) return [];
  const figures: Readonly<Record<string, readonly [number, number, number]>> = {
    'living-valve': [9_612, 341, 127],
    'bedroom-valve': [7_420, 2_310, 350],
    'upstairs-supply': [21, 4, 0],
  };
  return climateOf(state).flatMap((i) => {
    const f = i.section === 'equipment' ? figures[i.item.id] : undefined;
    if (i.section !== 'equipment' || !f) return [];
    return [
      {
        equipment: i.item.id,
        since: iso(now - 7 * DAY),
        sameMinutes: f[0],
        differentMinutes: f[1],
        unknownMinutes: f[2],
        last:
          f[1] > 10
            ? { at: iso(now - DAY / 2), minutes: 22, home: true, equipment: false, reason: 'comfort_heat' }
            : null,
      },
    ];
  });
}

/** A change of a room or a floor, in the rehearsal: the refusal, or until when it holds. */
export function climateControl(
  state: Family,
  input: Extract<WorkflowsControlInput, { action: 'climate.target' | 'climate.changeover' }>,
  person: string,
  now: number,
): { refused: WorkflowControlRefusal } | { until: string | null } {
  if (input.action === 'climate.target') {
    const zone = roomsOf(state).find((z) => z.id === input.zone);
    if (!zone) return { refused: 'unknown_item' };
    if (zone.target?.from === 'thermostat') return { refused: 'set_elsewhere' };
    if (input.minutes === null) {
      state.ready.targets.delete(zone.id);
      return { until: null };
    }
    const until = now + input.minutes * 60_000;
    state.ready.targets.set(zone.id, { heatC: input.heatC, coolC: input.coolC, until });
    return { until: iso(until) };
  }
  const circuit = circuitsOf(state).find((c) => c.id === input.circuit);
  if (!circuit?.changeover) return { refused: 'unknown_item' };
  if (circuit.changeover.decision.by === 'reading') return { refused: 'decided_elsewhere' };
  const until = input.hours === null ? null : now + input.hours * 3_600_000;
  if (input.want) state.ready.chosen.set(circuit.id, { want: input.want, by: person, until });
  else state.ready.chosen.delete(circuit.id);
  // Automatic goes by the weather outside, which is that of a winter's day here.
  const want = input.want ?? 'heating';
  if (want === modeOf(state, circuit.id, circuit.mode)) state.ready.changing.delete(circuit.id);
  else state.ready.changing.set(circuit.id, { want, started: now });
  return { until: until === null ? null : iso(until) };
}

/* The garden now -------------------------------------------------------------------------------------------------- */

const gardenOf = (state: Family) => state.items as WaterSetupItem[];

export function gardenRows(state: Family, now: number): WaterZoneRow[] {
  const day = iso(now).slice(0, 10);
  return gardenOf(state).flatMap((i) => {
    if (i.section !== 'zone') return [];
    const z = i.item;
    const run = state.runs.find((r) => r.zone === z.id);
    const held = state.holds.some(
      (h) => h.item.item === 'system' || h.item.id === z.id || h.item.id === z.supplyId,
    );
    const ran = run ? Math.max(0, Math.floor((now - state.started) / 1_000)) : 0;
    const past = state.history.filter((h) => h.zone === z.id);
    const last = past[0];
    return [
      {
        zone: z.id,
        name: z.name,
        supply: z.supplyId,
        state: state.faults.some((f) => f.scope.kind === 'zone' && f.scope.id === z.id)
          ? 'fault'
          : run
            ? 'watering'
            : held
              ? 'held'
              : state.queue.some((q) => q.zone === z.id)
                ? 'waiting'
                : 'idle',
        leftS: run ? Math.max(0, (state.watering?.seconds ?? 0) - ran) : null,
        todayS: Math.min(
          86_400,
          ran + past.filter((h) => h.at.slice(0, 10) === day).reduce((n, h) => n + h.ranS, 0),
        ),
        dayLimitS: z.maxDailyS,
        last: last ? { at: last.at, ranS: last.ranS, outcome: last.outcome } : null,
        ownLimit: z.deviceLimit?.how ?? 'none',
        simulated: true,
      },
    ];
  });
}

/** A clock time on a day in a time zone, as an instant. */
function instant(day: string, time: string, timeZone: string): number {
  const guess = Date.parse(`${day}T${time}:00Z`);
  const shown = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date(guess));
  const minutes = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
  let ahead = minutes(shown) - minutes(time);
  if (ahead > 720) ahead -= 1_440;
  if (ahead < -720) ahead += 1_440;
  return guess - ahead * 60_000;
}

const WEEK = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const;
const within = (day: string, s: { from: string; to: string } | undefined) => {
  if (!s) return true;
  const md = day.slice(5);
  return s.from <= s.to ? md >= s.from && md <= s.to : md >= s.from || md <= s.to;
};

export function planRows(state: Family, now: number): WaterPlanRow[] {
  const items = gardenOf(state);
  const season = items.find((i) => i.section === 'season')?.item as { from: string; to: string } | undefined;
  const settings = items.find((i) => i.section === 'settings');
  const zone = settings?.section === 'settings' ? settings.item.timeZone : 'UTC';
  const rain = items.find((i) => i.section === 'rain');
  return items.flatMap((i): WaterPlanRow[] => {
    if (i.section !== 'program') return [];
    const p = i.item;
    const totalS = Math.min(
      86_400,
      p.steps.reduce((n, s) => n + s.seconds, 0),
    );
    const base = { program: p.id, name: p.name, enabled: p.enabled, totalS };
    if (!p.enabled || !state.enabled) return [{ ...base, next: null, would: null, why: null, rainMm: null }];
    let out = false;
    for (let d = 0; d < 370; d++) {
      const day = iso(now + d * DAY).slice(0, 10);
      const starts = instant(day, p.startAt, zone);
      const weekday = WEEK[new Date(`${day}T12:00:00Z`).getUTCDay()] as (typeof WEEK)[number];
      if (starts <= now || !(p.days as readonly string[]).includes(weekday)) continue;
      if (!within(day, season) || !within(day, p.season)) {
        out = true;
        continue;
      }
      const wet = rain?.section === 'rain' && rain.item.amount && p.skipWhenRain;
      const why = out ? 'season' : wet ? 'rain_amount' : null;
      return [
        {
          ...base,
          next: iso(starts),
          would: why ? 'skips' : 'runs',
          why,
          rainMm: why === 'rain_amount' ? 7.5 : null,
        },
      ];
    }
    return [{ ...base, next: null, would: null, why: null, rainMm: null }];
  });
}
