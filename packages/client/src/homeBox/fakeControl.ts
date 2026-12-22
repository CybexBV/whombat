/**
 * The made-up Home box at Home API 1.2 (`./fake`): its values say what may be set (`writable`, `range`) and who set
 * them last, and it answers `control`, `pause` and `pause.set` as a Home box does. Lights, set points and the energy
 * settings report back a moment later; blinds and valves move there in steps, the live values following them; Stop
 * stops a blind where it is. A request id it has answered is answered again as before without sending anything. Uses
 * only documentation addresses and the design's made-up home.
 */
import {
  type ControlInput,
  type ControlOutput,
  type ControlValue,
  controlValueFits,
  type HomeError,
  type HomeLiveMessage,
  type LastSet,
  type PauseState,
  type Reading,
  type Source,
  type Value,
  type ValueRange,
  wantedReading,
} from '@whombat/home-api';
import { type FakeDeviceSpec, type FakeHomeState, isFakeExtraLightValue } from './fakeHome';

const SET_TO = { kind: 'number', min: 5, max: 30, step: 0.5, unit: '°C' } as const;
const PERCENT = { kind: 'number', min: 0, max: 100, step: 1, unit: '%' } as const;
const MOVE: ValueRange = { kind: 'state', states: ['up', 'down', 'stop'] };

/** Each writable value of the made-up home and what may be set. */
const WRITABLE: Record<string, ValueRange> = {
  'kitchen-ceiling.on': { kind: 'on' },
  'kitchen-ceiling.level': PERCENT,
  'kitchen-island.on': { kind: 'on' },
  'kitchen-cupboards.on': { kind: 'on' },
  'kitchen-cupboards.level': PERCENT,
  'kitchen-dining-table.on': { kind: 'on' },
  'kitchen-blind.position': PERCENT,
  'kitchen-blind.move': MOVE,
  'kitchen-thermostat.set-to': SET_TO,
  'kitchen-floor-valve.position': PERCENT,
  'living-reading-lamp.on': { kind: 'on' },
  'living-thermostat.set-to': SET_TO,
  'living-blind.position': PERCENT,
  'living-blind.move': MOVE,
  'bathroom-thermostat.set-to': SET_TO,
  'bedroom-lamp.on': { kind: 'on' },
  'study-desk-lamp.on': { kind: 'on' },
  // The made-up buttons' two plugs, in a home that has them.
  'study-screens.on': { kind: 'on' },
  'study-router.on': { kind: 'on' },
  'car-charger.charging': { kind: 'on' },
  'car-charger.current': { kind: 'number', min: 6, max: 32, step: 1, unit: 'A' },
  'victron-gx.min-soc': { kind: 'number', min: 0, max: 100, step: 5, unit: '%' },
  'victron-gx.grid-setpoint': { kind: 'number', min: -2000, max: 2000, step: 50, unit: 'W' },
  'victron-gx.inverter': { kind: 'state', states: ['on', 'charger_only', 'inverter_only', 'off'] },
  'menerga-ventilation.running': { kind: 'on' },
  'menerga-ventilation.air-set-to': { kind: 'number', min: 16, max: 26, step: 0.5, unit: '°C' },
};

/** An extra made-up light's switch or level, as the home's own lights are set. */
const extraLightRange = (id: string): ValueRange => (id.endsWith('.on') ? { kind: 'on' } : PERCENT);

/** Where the made-up home's KNX values are written, for the device pages' “Sends”. */
const KNX_SENDS: Record<string, { address: string; type: string }> = {
  'kitchen-ceiling.on': { address: '1/1/1', type: '1.001' },
  'kitchen-ceiling.level': { address: '1/2/1', type: '5.001' },
  'kitchen-island.on': { address: '1/1/2', type: '1.001' },
  'kitchen-cupboards.on': { address: '1/1/3', type: '1.001' },
  'kitchen-cupboards.level': { address: '1/2/3', type: '5.001' },
  'kitchen-dining-table.on': { address: '1/1/4', type: '1.001' },
  'kitchen-blind.position': { address: '2/1/1', type: '5.001' },
  'kitchen-blind.move': { address: '2/4/1', type: '1.008' },
  'kitchen-thermostat.set-to': { address: '3/2/2', type: '9.001' },
  'kitchen-floor-valve.position': { address: '3/3/7', type: '5.001' },
};

const MODBUS_SENDS: Record<string, { register: number; words: 1 | 2 }> = {
  'car-charger.charging': { register: 5010, words: 1 },
  'car-charger.current': { register: 5016, words: 1 },
  'victron-gx.min-soc': { register: 2901, words: 1 },
  'victron-gx.grid-setpoint': { register: 2700, words: 1 },
  'victron-gx.inverter': { register: 33, words: 1 },
};

function sendsOf(dev: FakeDeviceSpec): Source {
  const writable = dev.values.filter((v) => v.writable);
  const s = dev.source;
  if (s.via === 'knx') {
    const groups = writable.flatMap((v) => {
      const g = KNX_SENDS[v.id];
      return g ? [{ value: v.id, ...g }] : [];
    });
    return groups.length ? { ...s, sends: { groups } } : s;
  }
  if (s.via === 'modbus') {
    const registers = writable.flatMap((v) => {
      const r = MODBUS_SENDS[v.id];
      return r ? [{ value: v.id, unit: s.unit, ...r }] : [];
    });
    return registers.length ? { ...s, sends: { registers } } : s;
  }
  return s;
}

const minutes = (now: () => Date, n: number) => new Date(now().getTime() - n * 60_000).toISOString();

/**
 * Turns the made-up home into what a Home box at 1.2 answers: the values it may set and their ranges, the valve in
 * the kitchen, a blind's Stop, the charger's and the Victron's settings, and a few sets made earlier today (one that
 * something else changed since).
 */
export function upgradeFakeHomeToControl(state: FakeHomeState, owner: string): void {
  const now = state.now;
  const kitchenThermostat = state.devices.findIndex((d) => d.id === 'kitchen-thermostat');
  state.devices.splice(kitchenThermostat + 1, 0, {
    id: 'kitchen-floor-valve',
    name: 'Floor heating',
    room: 'kitchen',
    kind: 'valve',
    maker: 'knx',
    where: '3/3/7',
    mainId: 'kitchen-floor-valve.position',
    moreIds: [],
    values: [
      {
        id: 'kitchen-floor-valve.position',
        name: 'Open',
        reading: { kind: 'number', value: 35, unit: '%' },
        since: minutes(now, 30),
        compare: 'matches',
      },
    ],
    valueGroups: [],
    source: {
      via: 'knx',
      interface: '10.100.20.2',
      groups: [{ value: 'kitchen-floor-valve.position', address: '3/3/7', type: '5.001' }],
      sends: 'nothing',
    },
    comparison: null,
    chart: [],
  });
  const add = (deviceId: string, value: Value, more = false) => {
    const dev = state.devices.find((d) => d.id === deviceId);
    if (!dev || dev.values.some((v) => v.id === value.id)) return;
    dev.values.push(value);
    if (more && dev.moreIds.length < 3) (dev.moreIds as string[]).push(value.id);
  };
  const val = (id: string, name: string, reading: Reading): Value => ({
    id,
    name,
    reading,
    since: minutes(now, 90),
    compare: 'not_compared',
  });
  for (const blind of ['kitchen-blind', 'living-blind'])
    add(blind, val(`${blind}.move`, 'Move', { kind: 'state', state: 'stop' }), true);
  add('car-charger', val('car-charger.charging', 'Charging', { kind: 'on', on: false }));
  add('car-charger', val('car-charger.current', 'Current', { kind: 'number', value: 16, unit: 'A' }));
  add(
    'victron-gx',
    val('victron-gx.min-soc', 'Keep the battery at least', { kind: 'number', value: 30, unit: '%' }),
  );
  add(
    'victron-gx',
    val('victron-gx.grid-setpoint', 'Grid set point', { kind: 'number', value: 50, unit: 'W' }),
  );
  add('victron-gx', val('victron-gx.inverter', 'Inverter', { kind: 'state', state: 'on' }));
  add('menerga-ventilation', val('menerga-ventilation.running', 'Running', { kind: 'on', on: true }));
  add(
    'menerga-ventilation',
    val('menerga-ventilation.air-set-to', 'Air set point', { kind: 'number', value: 21, unit: '°C' }),
  );

  const sets: Record<string, LastSet> = {
    'kitchen-floor-valve.position': {
      request: 'slide-earlier-valve',
      by: { who: 'person', name: owner },
      at: minutes(now, 42),
      wanted: { kind: 'number', value: 60, unit: '%' },
      state: 'overridden',
    },
    'kitchen-thermostat.set-to': {
      request: 'plus-earlier-kitchen',
      by: { who: 'screen', name: 'Kitchen wall' },
      at: minutes(now, 22),
      wanted: { kind: 'number', value: 21.5, unit: '°C' },
      state: 'confirmed',
    },
    'car-charger.current': {
      request: 'slide-earlier-charger',
      by: { who: 'person', name: owner },
      at: minutes(now, 52),
      wanted: { kind: 'number', value: 10, unit: 'A' },
      state: 'overridden',
    },
  };
  for (const dev of state.devices) {
    for (let i = 0; i < dev.values.length; i++) {
      const v = dev.values[i] as Value;
      const range = WRITABLE[v.id] ?? (isFakeExtraLightValue(v.id) ? extraLightRange(v.id) : undefined);
      dev.values[i] = range
        ? { ...v, writable: true, range, lastSet: sets[v.id] ?? null }
        : { ...v, writable: false };
    }
    (dev as { source: Source }).source = sendsOf(dev);
  }
}

/* Answering control ----------------------------------------------------------------------------------------------- */

export interface FakeControlState {
  pause: PauseState;
  /** Requests answered, by id: answered again as before. */
  answered: Map<string, ControlOutput>;
  /** Blinds and valves moving now, by value id. */
  moving: Map<string, { timer: ReturnType<typeof setTimeout>; request: string }>;
}

export function createFakeControlState(): FakeControlState {
  return { pause: { paused: false, since: null, by: null }, answered: new Map(), moving: new Map() };
}

export interface FakeControlTiming {
  /** How long a device takes to report back. */
  reportMs: number;
  /** Each step a blind or valve moves (a fifth of its way). */
  stepMs: number;
}

interface Found {
  dev: FakeDeviceSpec;
  index: number;
  value: Value;
}

function find(state: FakeHomeState, valueId: string): Found | null {
  for (const dev of state.devices) {
    const index = dev.values.findIndex((v) => v.id === valueId);
    if (index >= 0) return { dev, index, value: dev.values[index] as Value };
  }
  return null;
}

const sleep = (ms: number) => (ms > 0 ? new Promise<void>((r) => setTimeout(r, ms)) : Promise.resolve());

/**
 * One `control` as the made-up Home box answers it. `asker` is who Whombat says asks; `emit` sends the live values.
 */
export async function fakeControl(
  state: FakeHomeState,
  control: FakeControlState,
  input: ControlInput,
  asker: string,
  emit: (message: HomeLiveMessage) => void,
  timing: FakeControlTiming,
): Promise<ControlOutput | HomeError> {
  const again = control.answered.get(input.request);
  if (again) return { ...again, again: true };
  if (control.pause.paused)
    return { code: 'paused', since: control.pause.since ?? state.now().toISOString(), by: control.pause.by };
  const valueId = `${input.device}.${input.control}`;
  const found = find(state, valueId);
  if (!found || found.dev.id !== input.device) return { code: 'not_found', what: 'device' };
  const range = found.value.range;
  if (!found.value.writable || !range) return { code: 'not_controllable', value: valueId, why: 'read_only' };
  if (!controlValueFits(range, input.value)) return { code: 'out_of_range', value: valueId, range };
  const iso = () => state.now().toISOString();
  const wanted = wantedReading(range, input.value) as Reading;
  const set = (patch: Partial<Value>) => {
    const f = find(state, valueId);
    if (f) f.dev.values[f.index] = { ...f.value, ...patch };
  };
  const live = (
    id: string,
    reading: Reading | null,
    extra: { request?: string; confirmed?: boolean } = {},
  ) => {
    const f = find(state, id);
    if (!f) return;
    emit({
      kind: 'values',
      at: iso(),
      changes: [{ value: id, device: f.dev.id, reading, compare: f.value.compare, ...extra }],
    });
  };
  set({
    lastSet: {
      request: input.request,
      by: { who: 'person', name: asker },
      at: iso(),
      wanted,
      state: 'waiting',
    },
  });

  // Stop: a blind halts where it is.
  if (range.kind === 'state' && input.value === 'stop') {
    for (const [id, m] of control.moving) {
      if (!id.startsWith(`${input.device}.`)) continue;
      clearTimeout(m.timer);
      control.moving.delete(id);
      const f = find(state, id);
      if (f?.value.lastSet)
        f.dev.values[f.index] = { ...f.value, lastSet: { ...f.value.lastSet, state: 'confirmed' } };
    }
    await sleep(timing.reportMs);
    set({
      reading: wanted,
      since: iso(),
      lastSet: {
        request: input.request,
        by: { who: 'person', name: asker },
        at: iso(),
        wanted,
        state: 'confirmed',
      },
    });
    return remember(control, {
      request: input.request,
      value: valueId,
      outcome: 'confirmed',
      reading: wanted,
      at: iso(),
      again: false,
    });
  }

  const moves =
    (found.dev.kind === 'blind' || found.dev.kind === 'valve') &&
    wanted.kind === 'number' &&
    !(found.value.reading?.kind === 'number' && found.value.reading.value === wanted.value);
  if (!moves) {
    await sleep(timing.reportMs);
    const f = find(state, valueId);
    const lastSet = f?.value.lastSet;
    set({ reading: wanted, since: iso(), ...(lastSet && { lastSet: { ...lastSet, state: 'confirmed' } }) });
    live(valueId, wanted, { request: input.request, confirmed: true });
    // A dimmer turned up switches its light on, as KNX dimmers do.
    if (input.control === 'level' && typeof input.value === 'number') {
      const on = find(state, `${input.device}.on`);
      const isOn = input.value > 0;
      if (on && on.value.reading?.kind === 'on' && on.value.reading.on !== isOn) {
        on.dev.values[on.index] = { ...on.value, reading: { kind: 'on', on: isOn }, since: iso() };
        live(on.value.id, { kind: 'on', on: isOn });
      }
    }
    return remember(control, {
      request: input.request,
      value: valueId,
      outcome: 'confirmed',
      reading: wanted,
      at: iso(),
      again: false,
    });
  }

  // A blind or valve: it starts, the live values follow it there (or it is there already).
  const prior = control.moving.get(valueId);
  if (prior) clearTimeout(prior.timer);
  await sleep(timing.reportMs);
  const from = found.value.reading?.kind === 'number' ? found.value.reading.value : 0;
  const to = wanted.value;
  const step = (to - from) / 5;
  let n = 0;
  const unit = wanted.unit;
  const tick = () => {
    n += 1;
    const there = n >= 5;
    const reading: Reading = { kind: 'number', value: there ? to : Math.round(from + step * n), unit };
    const f = find(state, valueId);
    const lastSet = f?.value.lastSet;
    set({
      reading,
      since: iso(),
      ...(lastSet?.request === input.request && {
        lastSet: { ...lastSet, state: there ? 'confirmed' : 'on_its_way' },
      }),
    });
    live(valueId, reading, { request: input.request, confirmed: there });
    if (there) control.moving.delete(valueId);
    else control.moving.set(valueId, { timer: setTimeout(tick, timing.stepMs), request: input.request });
  };
  const lastSet = find(state, valueId)?.value.lastSet;
  if (lastSet) set({ lastSet: { ...lastSet, state: 'on_its_way' } });
  control.moving.set(valueId, { timer: setTimeout(tick, timing.stepMs), request: input.request });
  return remember(control, {
    request: input.request,
    value: valueId,
    outcome: 'on_its_way',
    reading: found.value.reading,
    at: iso(),
    again: false,
  });
}

function remember(control: FakeControlState, out: ControlOutput): ControlOutput {
  control.answered.set(out.request, out);
  return out;
}

/** Something other than Whombat changed a value: what Whombat set last is `overridden`, and the live value says so. */
export function fakeOverride(
  value: Value,
  reading: Reading | null,
): { value: Value; overridden: LastSet | null } {
  const set = value.lastSet;
  if (
    !set ||
    set.state === 'overridden' ||
    !reading ||
    controlValueOf(reading) === controlValueOf(set.wanted)
  )
    return { value, overridden: null };
  const overridden: LastSet = { ...set, state: 'overridden' };
  return { value: { ...value, lastSet: overridden }, overridden };
}

function controlValueOf(reading: Reading): ControlValue | null {
  switch (reading.kind) {
    case 'on':
      return reading.on;
    case 'open':
      return reading.open;
    case 'number':
      return reading.value;
    case 'state':
      return reading.state;
    default:
      return null;
  }
}
