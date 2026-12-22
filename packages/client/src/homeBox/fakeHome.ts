/**
 * Made-up home data and query builders for `createFakeHomeBox` (docs/decisions/home.md): four floors, rooms,
 * KNX/Shelly/Victron/Menerga/charger devices with live mutable values, today's history curves, energy summary,
 * Compare week and differences, and Home box settings. Uses only RFC 5737 / documentation addresses (`10.100.20.x`).
 */
import {
  type Compare,
  type CompareDay,
  type CompareState,
  type DeviceId,
  type DeviceKind,
  type DevicePage,
  type DeviceRow,
  type DevicesList,
  type Difference,
  type Energy,
  type Floor,
  type FloorId,
  type History,
  type HomeBoxSettings,
  type HomeCallInput,
  type HomeError,
  MAKERS,
  type Maker,
  type Overview,
  type Reading,
  ROOM_GROUPS,
  type RoomCard,
  type RoomFact,
  type RoomId,
  type RoomPage,
  roomGroupOf,
  type Source,
  type Unit,
  type Value,
  type ValueGroup,
  type ValueId,
} from '@whombat/home-api';

export interface FakeDeviceSpec {
  readonly id: DeviceId;
  readonly name: string;
  readonly room: RoomId | null;
  readonly kind: DeviceKind;
  readonly maker: Maker;
  readonly where: string;
  readonly mainId: ValueId | null;
  readonly moreIds: readonly ValueId[];
  readonly values: Value[];
  readonly valueGroups: readonly { readonly group: ValueGroup; readonly values: readonly ValueId[] }[];
  readonly source: Source;
  readonly comparison: DevicePage['comparison'];
  readonly chart: readonly ValueId[];
  /** From 2.55: the gate, garage door or lock it is part of (`./fakeAccess`). */
  partOf?: DeviceId;
}

export interface FakeRoomSpec {
  readonly id: RoomId;
  readonly name: string;
  readonly floor: FloorId;
  readonly outside: boolean;
}

export interface FakeFloorSpec {
  readonly id: FloorId;
  readonly name: string;
}

export interface FakeHomeState {
  readonly floors: readonly FakeFloorSpec[];
  readonly rooms: readonly FakeRoomSpec[];
  readonly devices: FakeDeviceSpec[];
  readonly week: CompareDay[];
  readonly differences: Difference[];
  readonly now: () => Date;
}

const SAME_WHEN = {
  temperature: { within: 0.2 },
  humidity: { within: 2 },
  power: { withinPercent: 2, orWatts: 10 },
  positions: { within: 2 },
  states: { within: 10 },
} as const;

function val(
  id: ValueId,
  name: string,
  reading: Reading | null,
  since: string,
  compare: CompareState = 'matches',
): Value {
  return { id, name, reading, since, compare };
}

function worstCompare(values: readonly Value[]): CompareState {
  let hasMatchesAgain = false;
  let hasMatches = false;
  for (const v of values) {
    if (v.compare === 'differs') return 'differs';
    if (v.compare === 'matches_again') hasMatchesAgain = true;
    else if (v.compare === 'matches') hasMatches = true;
  }
  if (hasMatchesAgain) return 'matches_again';
  if (hasMatches) return 'matches';
  return 'not_compared';
}

/** The words extra made-up lights are named with, in turn: “Spot 1”, “Downlight 2”, … in each room. */
const EXTRA_LIGHT_WORDS = ['Spot', 'Downlight', 'Wall light', 'Pendant', 'Strip', 'Lamp'] as const;

/** Whether a value is one of the extra made-up lights' (`extra-light-<n>.on`, `.level`). */
export function isFakeExtraLightValue(id: string): boolean {
  return /^extra-light-\d+\.(on|level)$/.test(id);
}

/**
 * Adds `count` made-up lights to the home, spread over its rooms inside, for a whole house's lights page (Home API
 * 2.16 shows up to 96 on one page): every third one on, every other one dimmable. Their values are named
 * `extra-light-<n>.on` and `extra-light-<n>.level`; added before the home is upgraded to control, they can be switched.
 */
export function addFakeExtraLights(state: FakeHomeState, count: number): void {
  const inside = state.rooms.filter((r) => !r.outside);
  const since = new Date(state.now().getTime() - 40 * 60_000).toISOString();
  for (let i = 1; i <= count; i++) {
    const room = inside[(i - 1) % inside.length] as FakeRoomSpec;
    const id = `extra-light-${i}`;
    const on = i % 3 === 1;
    const dims = i % 2 === 0;
    const values: Value[] = [val(`${id}.on`, 'Power', { kind: 'on', on }, since)];
    if (dims)
      values.push(val(`${id}.level`, 'Brightness', { kind: 'number', value: on ? 60 : 0, unit: '%' }, since));
    state.devices.push({
      id,
      // Numbered across the home, so each has a name of its own on a page of every light.
      name: `${EXTRA_LIGHT_WORDS[(i - 1) % EXTRA_LIGHT_WORDS.length]} ${i}`,
      room: room.id,
      kind: 'light',
      maker: 'knx',
      where: `1/5/${i}`,
      mainId: `${id}.on`,
      moreIds: dims ? [`${id}.level`] : [],
      values,
      valueGroups: [],
      source: {
        via: 'knx',
        interface: '10.100.20.2',
        groups: values.map((v, j) => ({
          value: v.id,
          address: `1/${5 + j}/${i}`,
          type: j ? '5.001' : '1.001',
        })),
        sends: 'nothing',
      },
      comparison: null,
      chart: [],
    });
  }
}

export function createFakeHomeState(now: () => Date): FakeHomeState {
  const iso = (offsetMs = 0) => new Date(now().getTime() + offsetMs).toISOString();
  const at = iso();
  const earlier = iso(-34 * 60_000);
  const weatherLastSeen = iso(-2 * 3_600_000);
  const morning = iso(-8 * 3_600_000);
  const sinceGate = iso(-5 * 3_600_000 - 18 * 60_000);
  const weekStart = iso(-3 * 86_400_000);

  const floors: FakeFloorSpec[] = [
    { id: 'ground-floor', name: 'Ground floor' },
    { id: 'first-floor', name: 'First floor' },
    { id: 'attic', name: 'Attic' },
    { id: 'outside', name: 'Outside' },
  ];

  const rooms: FakeRoomSpec[] = [
    { id: 'kitchen', name: 'Kitchen', floor: 'ground-floor', outside: false },
    { id: 'living-room', name: 'Living room', floor: 'ground-floor', outside: false },
    { id: 'utility-room', name: 'Utility room', floor: 'ground-floor', outside: false },
    { id: 'garage', name: 'Garage', floor: 'ground-floor', outside: false },
    { id: 'bathroom', name: 'Bathroom', floor: 'first-floor', outside: false },
    { id: 'bedroom', name: 'Bedroom', floor: 'first-floor', outside: false },
    { id: 'study', name: 'Study', floor: 'attic', outside: false },
    { id: 'garden', name: 'Garden', floor: 'outside', outside: true },
  ];

  const knxSource = (groups: { value: ValueId; address: string; type: string }[]): Source => ({
    via: 'knx',
    interface: '10.100.20.2',
    groups,
    sends: 'nothing',
  });

  const devices: FakeDeviceSpec[] = [
    // Kitchen
    {
      id: 'kitchen-ceiling',
      name: 'Ceiling',
      room: 'kitchen',
      kind: 'light',
      maker: 'knx',
      where: '1/1/1',
      mainId: 'kitchen-ceiling.on',
      moreIds: ['kitchen-ceiling.level'],
      values: [
        val('kitchen-ceiling.on', 'Power', { kind: 'on', on: true }, earlier),
        val('kitchen-ceiling.level', 'Brightness', { kind: 'number', value: 80, unit: '%' }, earlier),
      ],
      valueGroups: [],
      source: knxSource([
        { value: 'kitchen-ceiling.on', address: '1/1/1', type: '1.001' },
        { value: 'kitchen-ceiling.level', address: '1/2/1', type: '5.001' },
      ]),
      comparison: {
        entities: ['light.kitchen_ceiling'],
        matchNow: 2,
        of: 2,
        week: { readings: 640, differed: 0, since: weekStart },
      },
      chart: [],
    },
    {
      id: 'kitchen-island',
      name: 'Kitchen island',
      room: 'kitchen',
      kind: 'light',
      maker: 'knx',
      where: '1/1/2',
      mainId: 'kitchen-island.on',
      moreIds: [],
      values: [val('kitchen-island.on', 'Power', { kind: 'on', on: true }, earlier)],
      valueGroups: [],
      source: knxSource([{ value: 'kitchen-island.on', address: '1/1/2', type: '1.001' }]),
      comparison: {
        entities: ['light.kitchen_island'],
        matchNow: 1,
        of: 1,
        week: { readings: 520, differed: 0, since: weekStart },
      },
      chart: [],
    },
    {
      id: 'kitchen-cupboards',
      name: 'Under the cupboards',
      room: 'kitchen',
      kind: 'light',
      maker: 'knx',
      where: '1/1/3',
      mainId: 'kitchen-cupboards.on',
      moreIds: ['kitchen-cupboards.level'],
      values: [
        val('kitchen-cupboards.on', 'Power', { kind: 'on', on: true }, earlier),
        val('kitchen-cupboards.level', 'Brightness', { kind: 'number', value: 60, unit: '%' }, earlier),
      ],
      valueGroups: [],
      source: knxSource([
        { value: 'kitchen-cupboards.on', address: '1/1/3', type: '1.001' },
        { value: 'kitchen-cupboards.level', address: '1/2/3', type: '5.001' },
      ]),
      comparison: {
        entities: ['light.kitchen_cupboards'],
        matchNow: 2,
        of: 2,
        week: { readings: 480, differed: 0, since: weekStart },
      },
      chart: [],
    },
    {
      id: 'kitchen-dining-table',
      name: 'Dining table',
      room: 'kitchen',
      kind: 'light',
      maker: 'knx',
      where: '1/1/4',
      mainId: 'kitchen-dining-table.on',
      moreIds: [],
      values: [val('kitchen-dining-table.on', 'Power', { kind: 'on', on: false }, morning)],
      valueGroups: [],
      source: knxSource([{ value: 'kitchen-dining-table.on', address: '1/1/4', type: '1.001' }]),
      comparison: {
        entities: ['light.kitchen_dining_table'],
        matchNow: 1,
        of: 1,
        week: { readings: 410, differed: 0, since: weekStart },
      },
      chart: [],
    },
    {
      id: 'kitchen-blind',
      name: 'Garden blind',
      room: 'kitchen',
      kind: 'blind',
      maker: 'knx',
      where: '2/1/1',
      mainId: 'kitchen-blind.position',
      moreIds: [],
      values: [val('kitchen-blind.position', 'Closed', { kind: 'number', value: 0, unit: '%' }, morning)],
      valueGroups: [],
      source: knxSource([{ value: 'kitchen-blind.position', address: '2/1/1', type: '5.001' }]),
      comparison: {
        entities: ['cover.kitchen_blind'],
        matchNow: 1,
        of: 1,
        week: { readings: 210, differed: 0, since: weekStart },
      },
      chart: [],
    },
    {
      id: 'kitchen-thermostat',
      name: 'Thermostat',
      room: 'kitchen',
      kind: 'climate',
      maker: 'knx',
      where: '3/1/2',
      mainId: 'kitchen-thermostat.temperature',
      moreIds: ['kitchen-thermostat.set-to', 'kitchen-thermostat.heating'],
      values: [
        val('kitchen-thermostat.temperature', 'Temperature', { kind: 'number', value: 21.8, unit: '°C' }, at),
        val('kitchen-thermostat.set-to', 'Set to', { kind: 'number', value: 21.5, unit: '°C' }, morning),
        val('kitchen-thermostat.heating', 'Heating', { kind: 'number', value: 12, unit: '%' }, at),
        val('kitchen-thermostat.mode', 'Mode', { kind: 'state', state: 'comfort' }, morning),
      ],
      valueGroups: [],
      source: knxSource([
        { value: 'kitchen-thermostat.temperature', address: '3/1/2', type: '9.001' },
        { value: 'kitchen-thermostat.set-to', address: '3/2/2', type: '9.001' },
        { value: 'kitchen-thermostat.heating', address: '3/3/2', type: '5.001' },
        { value: 'kitchen-thermostat.mode', address: '3/4/2', type: '20.102' },
      ]),
      comparison: {
        entities: ['climate.kitchen'],
        matchNow: 4,
        of: 4,
        week: { readings: 1616, differed: 0, since: weekStart },
      },
      chart: ['kitchen-thermostat.temperature'],
    },
    {
      id: 'kitchen-presence',
      name: 'Presence',
      room: 'kitchen',
      kind: 'sensor',
      maker: 'knx',
      where: '4/1/2',
      mainId: 'kitchen-presence.present',
      moreIds: ['kitchen-presence.humidity'],
      values: [
        val('kitchen-presence.present', 'Presence', { kind: 'presence', present: true }, iso(-11 * 60_000)),
        val('kitchen-presence.humidity', 'Humidity', { kind: 'number', value: 49, unit: '%' }, at),
      ],
      valueGroups: [],
      source: knxSource([
        { value: 'kitchen-presence.present', address: '4/1/2', type: '1.018' },
        { value: 'kitchen-presence.humidity', address: '4/2/2', type: '9.007' },
      ]),
      comparison: {
        entities: ['binary_sensor.kitchen_presence', 'sensor.kitchen_humidity'],
        matchNow: 2,
        of: 2,
        week: { readings: 980, differed: 0, since: weekStart },
      },
      chart: ['kitchen-presence.humidity'],
    },
    {
      id: 'kitchen-dishwasher',
      name: 'Dishwasher',
      room: 'kitchen',
      kind: 'power',
      maker: 'shelly',
      where: 'Shelly Plus 1PM',
      mainId: 'kitchen-dishwasher.power',
      moreIds: ['kitchen-dishwasher.today'],
      values: [
        val('kitchen-dishwasher.power', 'Power', { kind: 'number', value: 340, unit: 'W' }, at),
        val('kitchen-dishwasher.today', 'Today', { kind: 'number', value: 1.4, unit: 'kWh' }, at),
      ],
      valueGroups: [],
      source: {
        via: 'shelly',
        address: '10.100.20.51',
        model: 'Shelly Plus 1PM',
        every: 10,
        sends: 'nothing',
      },
      comparison: {
        entities: ['sensor.kitchen_dishwasher_power'],
        matchNow: 2,
        of: 2,
        week: { readings: 1200, differed: 0, since: weekStart },
      },
      chart: ['kitchen-dishwasher.power'],
    },
    {
      id: 'kitchen-fridge',
      name: 'Fridge',
      room: 'kitchen',
      kind: 'power',
      maker: 'shelly',
      where: 'Shelly Plug S',
      mainId: 'kitchen-fridge.power',
      moreIds: ['kitchen-fridge.today'],
      values: [
        val('kitchen-fridge.power', 'Power', { kind: 'number', value: 72, unit: 'W' }, at),
        val('kitchen-fridge.today', 'Today', { kind: 'number', value: 0.9, unit: 'kWh' }, at),
      ],
      valueGroups: [],
      source: {
        via: 'shelly',
        address: '10.100.20.52',
        model: 'Shelly Plug S',
        every: 10,
        sends: 'nothing',
      },
      comparison: {
        entities: ['sensor.kitchen_fridge_power'],
        matchNow: 2,
        of: 2,
        week: { readings: 1200, differed: 0, since: weekStart },
      },
      chart: ['kitchen-fridge.power'],
    },
    // Living room
    {
      id: 'living-reading-lamp',
      name: 'Reading lamp',
      room: 'living-room',
      kind: 'light',
      maker: 'knx',
      where: '1/1/10',
      mainId: 'living-reading-lamp.on',
      moreIds: [],
      values: [val('living-reading-lamp.on', 'Power', { kind: 'on', on: true }, earlier)],
      valueGroups: [],
      source: knxSource([{ value: 'living-reading-lamp.on', address: '1/1/10', type: '1.001' }]),
      comparison: {
        entities: ['light.living_reading_lamp'],
        matchNow: 1,
        of: 1,
        week: { readings: 400, differed: 0, since: weekStart },
      },
      chart: [],
    },
    {
      id: 'living-thermostat',
      name: 'Thermostat',
      room: 'living-room',
      kind: 'climate',
      maker: 'knx',
      where: '3/1/5',
      mainId: 'living-thermostat.temperature',
      moreIds: ['living-thermostat.set-to'],
      values: [
        val('living-thermostat.temperature', 'Temperature', { kind: 'number', value: 21.2, unit: '°C' }, at),
        val('living-thermostat.set-to', 'Set to', { kind: 'number', value: 21.0, unit: '°C' }, morning),
      ],
      valueGroups: [],
      source: knxSource([
        { value: 'living-thermostat.temperature', address: '3/1/5', type: '9.001' },
        { value: 'living-thermostat.set-to', address: '3/2/5', type: '9.001' },
      ]),
      comparison: {
        entities: ['climate.living_room'],
        matchNow: 2,
        of: 2,
        week: { readings: 1500, differed: 0, since: weekStart },
      },
      chart: ['living-thermostat.temperature'],
    },
    {
      id: 'living-blind',
      name: 'Front blind',
      room: 'living-room',
      kind: 'blind',
      maker: 'knx',
      where: '2/1/4',
      mainId: 'living-blind.position',
      moreIds: [],
      values: [val('living-blind.position', 'Closed', { kind: 'number', value: 25, unit: '%' }, earlier)],
      valueGroups: [],
      source: knxSource([{ value: 'living-blind.position', address: '2/1/4', type: '5.001' }]),
      comparison: {
        entities: ['cover.living_front_blind'],
        matchNow: 1,
        of: 1,
        week: { readings: 210, differed: 0, since: weekStart },
      },
      chart: [],
    },
    // Utility room: Heat pump (Shelly), Victron GX (Modbus), Menerga (Modbus, 16 values in 5 groups)
    {
      id: 'utility-room-heat-pump',
      name: 'Heat pump',
      room: 'utility-room',
      kind: 'power',
      maker: 'shelly',
      where: 'Shelly Pro 3EM',
      mainId: 'utility-room-heat-pump.power',
      moreIds: ['utility-room-heat-pump.today'],
      values: [
        val('utility-room-heat-pump.power', 'Power', { kind: 'number', value: 820, unit: 'W' }, at),
        val('utility-room-heat-pump.today', 'Today', { kind: 'number', value: 11.4, unit: 'kWh' }, at),
      ],
      valueGroups: [],
      source: {
        via: 'shelly',
        address: '10.100.20.53',
        model: 'Shelly Pro 3EM',
        every: 10,
        sends: 'nothing',
      },
      comparison: {
        entities: ['sensor.heat_pump_power'],
        matchNow: 2,
        of: 2,
        week: { readings: 1800, differed: 0, since: weekStart },
      },
      chart: ['utility-room-heat-pump.power'],
    },
    {
      id: 'victron-gx',
      name: 'Victron GX',
      room: 'utility-room',
      kind: 'energy',
      maker: 'victron',
      where: '10.100.20.112',
      mainId: 'victron-gx.using',
      moreIds: ['victron-gx.battery', 'victron-gx.sun'],
      values: [
        val('victron-gx.using', 'Using now', { kind: 'number', value: 1900, unit: 'W' }, at),
        val('victron-gx.sun', 'Sun', { kind: 'number', value: 600, unit: 'W' }, at),
        val('victron-gx.grid', 'Grid', { kind: 'number', value: 1700, unit: 'W' }, at),
        val('victron-gx.battery', 'Battery', { kind: 'number', value: 64, unit: '%' }, at),
        val('victron-gx.battery-power', 'Battery power', { kind: 'number', value: 400, unit: 'W' }, at),
      ],
      valueGroups: [],
      source: {
        via: 'modbus',
        address: '10.100.20.112',
        unit: 100,
        every: 5,
        values: 5,
        oneAtATime: true,
        sends: 'nothing',
      },
      comparison: {
        entities: ['sensor.victron_consumption', 'sensor.victron_battery_soc'],
        matchNow: 5,
        of: 5,
        week: { readings: 4200, differed: 0, since: weekStart },
      },
      chart: ['victron-gx.using', 'victron-gx.sun', 'victron-gx.battery'],
    },
    {
      id: 'menerga-ventilation',
      name: 'Ventilation',
      room: 'utility-room',
      kind: 'ventilation',
      maker: 'menerga',
      where: '10.100.20.15',
      mainId: 'menerga-ventilation.supply-temp',
      moreIds: ['menerga-ventilation.mode', 'menerga-ventilation.exhaust-filter'],
      values: [
        // Air (5)
        val('menerga-ventilation.supply-temp', 'Supply air', { kind: 'number', value: 21.4, unit: '°C' }, at),
        val(
          'menerga-ventilation.extract-temp',
          'Extract air',
          { kind: 'number', value: 21.9, unit: '°C' },
          at,
        ),
        val(
          'menerga-ventilation.outdoor-temp',
          'Outdoor air',
          { kind: 'number', value: 4.3, unit: '°C' },
          at,
        ),
        val(
          'menerga-ventilation.exhaust-temp',
          'Exhaust air',
          { kind: 'number', value: 7.1, unit: '°C' },
          at,
        ),
        val('menerga-ventilation.airflow', 'Airflow', { kind: 'number', value: 55, unit: '%' }, at),
        // Heat pump (3)
        val('menerga-ventilation.mode', 'Mode', { kind: 'state', state: 'normal' }, morning),
        val('menerga-ventilation.recovery', 'Heat recovery', { kind: 'number', value: 84, unit: '%' }, at),
        val('menerga-ventilation.bypass', 'Bypass damper', { kind: 'number', value: 0, unit: '%' }, morning),
        // Filters (2)
        val('menerga-ventilation.supply-filter', 'Supply filter', { kind: 'state', state: 'ok' }, morning),
        val(
          'menerga-ventilation.exhaust-filter',
          'Exhaust filter',
          { kind: 'state', state: 'change_soon' },
          earlier,
          'differs',
        ),
        // Alarms (2)
        val('menerga-ventilation.active-alarm', 'Active alarm', { kind: 'state', state: 'none' }, morning),
        val('menerga-ventilation.warning', 'Warning', { kind: 'state', state: 'none' }, morning),
        // Safety (4)
        val('menerga-ventilation.frost', 'Frost protection', { kind: 'state', state: 'ok' }, morning),
        val('menerga-ventilation.fire-damper', 'Fire damper', { kind: 'state', state: 'ok' }, morning),
        val('menerga-ventilation.fan-supply', 'Supply fan', { kind: 'state', state: 'ok' }, morning),
        val('menerga-ventilation.fan-exhaust', 'Exhaust fan', { kind: 'state', state: 'ok' }, morning),
      ],
      valueGroups: [
        {
          group: 'air',
          values: [
            'menerga-ventilation.supply-temp',
            'menerga-ventilation.extract-temp',
            'menerga-ventilation.outdoor-temp',
            'menerga-ventilation.exhaust-temp',
            'menerga-ventilation.airflow',
          ],
        },
        {
          group: 'heat_pump',
          values: ['menerga-ventilation.mode', 'menerga-ventilation.recovery', 'menerga-ventilation.bypass'],
        },
        {
          group: 'filters',
          values: ['menerga-ventilation.supply-filter', 'menerga-ventilation.exhaust-filter'],
        },
        {
          group: 'alarms',
          values: ['menerga-ventilation.active-alarm', 'menerga-ventilation.warning'],
        },
        {
          group: 'safety',
          values: [
            'menerga-ventilation.frost',
            'menerga-ventilation.fire-damper',
            'menerga-ventilation.fan-supply',
            'menerga-ventilation.fan-exhaust',
          ],
        },
      ],
      source: {
        via: 'modbus',
        address: '10.100.20.15',
        unit: 1,
        every: 30,
        values: 16,
        oneAtATime: true,
        sends: 'nothing',
      },
      comparison: {
        entities: ['sensor.menerga_supply_temp', 'sensor.menerga_exhaust_filter'],
        matchNow: 15,
        of: 16,
        week: { readings: 2400, differed: 1, since: weekStart },
      },
      chart: ['menerga-ventilation.supply-temp', 'menerga-ventilation.extract-temp'],
    },
    // Garage
    {
      id: 'car-charger',
      name: 'Car charger',
      room: 'garage',
      kind: 'charger',
      maker: 'charger',
      where: '10.100.20.114',
      mainId: 'car-charger.state',
      moreIds: ['car-charger.power'],
      values: [
        val('car-charger.state', 'Status', { kind: 'state', state: 'connected' }, morning),
        val('car-charger.power', 'Power', { kind: 'number', value: 0, unit: 'W' }, morning),
      ],
      valueGroups: [],
      source: {
        via: 'modbus',
        address: '10.100.20.114',
        unit: 1,
        every: 10,
        values: 2,
        oneAtATime: true,
        sends: 'nothing',
      },
      comparison: {
        entities: ['sensor.ev_charger_status', 'sensor.ev_charger_power'],
        matchNow: 2,
        of: 2,
        week: { readings: 2100, differed: 0, since: weekStart },
      },
      chart: ['car-charger.power'],
    },
    // Bathroom
    {
      id: 'bathroom-window',
      name: 'Window',
      room: 'bathroom',
      kind: 'contact',
      maker: 'knx',
      where: '4/3/2',
      mainId: 'bathroom-window.open',
      moreIds: [],
      values: [val('bathroom-window.open', 'Window', { kind: 'open', open: true }, earlier)],
      valueGroups: [],
      source: knxSource([{ value: 'bathroom-window.open', address: '4/3/2', type: '1.019' }]),
      comparison: {
        entities: ['binary_sensor.bathroom_window'],
        matchNow: 1,
        of: 1,
        week: { readings: 310, differed: 0, since: weekStart },
      },
      chart: [],
    },
    {
      id: 'bathroom-thermostat',
      name: 'Thermostat',
      room: 'bathroom',
      kind: 'climate',
      maker: 'knx',
      where: '3/1/8',
      mainId: 'bathroom-thermostat.temperature',
      moreIds: [],
      values: [
        val(
          'bathroom-thermostat.temperature',
          'Temperature',
          { kind: 'number', value: 22.0, unit: '°C' },
          at,
        ),
      ],
      valueGroups: [],
      source: knxSource([{ value: 'bathroom-thermostat.temperature', address: '3/1/8', type: '9.001' }]),
      comparison: {
        entities: ['climate.bathroom'],
        matchNow: 1,
        of: 1,
        week: { readings: 900, differed: 0, since: weekStart },
      },
      chart: ['bathroom-thermostat.temperature'],
    },
    // Bedroom
    {
      id: 'bedroom-lamp',
      name: 'Bedside lamp',
      room: 'bedroom',
      kind: 'light',
      maker: 'knx',
      where: '1/1/20',
      mainId: 'bedroom-lamp.on',
      moreIds: [],
      values: [val('bedroom-lamp.on', 'Power', { kind: 'on', on: false }, morning)],
      valueGroups: [],
      source: knxSource([{ value: 'bedroom-lamp.on', address: '1/1/20', type: '1.001' }]),
      comparison: {
        entities: ['light.bedroom_lamp'],
        matchNow: 1,
        of: 1,
        week: { readings: 200, differed: 0, since: weekStart },
      },
      chart: [],
    },
    // Study
    {
      id: 'study-desk-lamp',
      name: 'Desk lamp',
      room: 'study',
      kind: 'light',
      maker: 'knx',
      where: '1/1/30',
      mainId: 'study-desk-lamp.on',
      moreIds: [],
      values: [val('study-desk-lamp.on', 'Power', { kind: 'on', on: true }, earlier)],
      valueGroups: [],
      source: knxSource([{ value: 'study-desk-lamp.on', address: '1/1/30', type: '1.001' }]),
      comparison: {
        entities: ['light.study_desk_lamp'],
        matchNow: 1,
        of: 1,
        week: { readings: 300, differed: 0, since: weekStart },
      },
      chart: [],
    },
    {
      id: 'study-workstation',
      name: 'Workstation',
      room: 'study',
      kind: 'power',
      maker: 'shelly',
      where: 'Shelly Plug S',
      mainId: 'study-workstation.power',
      moreIds: [],
      values: [val('study-workstation.power', 'Power', { kind: 'number', value: 185, unit: 'W' }, at)],
      valueGroups: [],
      source: {
        via: 'shelly',
        address: '10.100.20.54',
        model: 'Shelly Plug S',
        every: 10,
        sends: 'nothing',
      },
      comparison: {
        entities: ['sensor.study_workstation_power'],
        matchNow: 1,
        of: 1,
        week: { readings: 900, differed: 0, since: weekStart },
      },
      chart: ['study-workstation.power'],
    },
    // Garden (Outside)
    {
      id: 'garden-gate',
      name: 'Gate',
      room: 'garden',
      kind: 'contact',
      maker: 'knx',
      where: '4/3/1',
      mainId: 'garden-gate.open',
      moreIds: [],
      values: [val('garden-gate.open', 'Gate', { kind: 'open', open: false }, sinceGate, 'differs')],
      valueGroups: [],
      source: knxSource([{ value: 'garden-gate.open', address: '4/3/1', type: '1.019' }]),
      comparison: {
        entities: ['binary_sensor.garden_gate'],
        matchNow: 0,
        of: 1,
        week: { readings: 450, differed: 1, since: weekStart },
      },
      chart: [],
    },
    {
      id: 'garden-weather',
      name: 'Weather station',
      room: 'garden',
      kind: 'sensor',
      maker: 'knx',
      where: '5/1/1',
      mainId: 'garden-weather.temperature',
      moreIds: ['garden-weather.humidity'],
      values: [
        val(
          'garden-weather.temperature',
          'Temperature',
          { kind: 'number', value: 4.2, unit: '°C' },
          weatherLastSeen,
        ),
        val('garden-weather.humidity', 'Humidity', { kind: 'number', value: 89, unit: '%' }, weatherLastSeen),
      ],
      valueGroups: [],
      source: knxSource([
        { value: 'garden-weather.temperature', address: '5/1/1', type: '9.001' },
        { value: 'garden-weather.humidity', address: '5/1/2', type: '9.007' },
      ]),
      comparison: {
        entities: ['sensor.garden_temperature', 'sensor.garden_humidity'],
        matchNow: 2,
        of: 2,
        week: { readings: 1600, differed: 0, since: weekStart },
      },
      chart: ['garden-weather.temperature'],
    },
    // Without a room
    {
      id: 'knx-interface',
      name: 'KNX/IP interface',
      room: null,
      kind: 'interface',
      maker: 'knx',
      where: '10.100.20.2',
      mainId: 'knx-interface.status',
      moreIds: [],
      values: [
        val('knx-interface.status', 'Tunnel', { kind: 'state', state: 'connected' }, morning, 'not_compared'),
      ],
      valueGroups: [],
      source: knxSource([{ value: 'knx-interface.status', address: '0/0/1', type: '1.001' }]),
      comparison: null,
      chart: [],
    },
  ];

  const dayStr = (offsetDays: number) =>
    new Date(now().getTime() + offsetDays * 86_400_000).toISOString().slice(0, 10);

  const week: CompareDay[] = [
    { day: dayStr(-3), state: 'clean', homeWasRight: 0, toExplain: 0 },
    { day: dayStr(-2), state: 'clean', homeWasRight: 0, toExplain: 0 },
    { day: dayStr(-1), state: 'clean', homeWasRight: 1, toExplain: 0 },
    { day: dayStr(0), state: 'today', homeWasRight: 0, toExplain: 2 },
    { day: dayStr(1), state: 'later', homeWasRight: 0, toExplain: 0 },
    { day: dayStr(2), state: 'later', homeWasRight: 0, toExplain: 0 },
    { day: dayStr(3), state: 'later', homeWasRight: 0, toExplain: 0 },
  ];

  const differences: Difference[] = [
    {
      id: 'gate-today',
      device: 'garden-gate',
      value: 'garden-gate.open',
      name: 'Gate',
      place: 'Garden',
      maker: 'knx',
      where: '4/3/1',
      home: { kind: 'open', open: false },
      homeAssistant: { kind: 'open', open: true },
      since: sinceGate,
      until: null,
      homeWasRight: null,
    },
    {
      id: 'menerga-filter-today',
      device: 'menerga-ventilation',
      value: 'menerga-ventilation.exhaust-filter',
      name: 'Exhaust filter',
      place: 'Ventilation',
      maker: 'menerga',
      where: '10.100.20.15',
      home: { kind: 'state', state: 'change_soon' },
      homeAssistant: { kind: 'state', state: 'ok' },
      since: earlier,
      until: null,
      homeWasRight: null,
    },
  ];

  return { floors, rooms, devices, week, differences, now };
}

function roomNameOf(state: FakeHomeState, roomId: RoomId | null): string | null {
  if (!roomId) return null;
  return state.rooms.find((r) => r.id === roomId)?.name ?? null;
}

export function buildDeviceRow(state: FakeHomeState, dev: FakeDeviceSpec): DeviceRow {
  const main = dev.mainId ? (dev.values.find((v) => v.id === dev.mainId) ?? null) : null;
  const more = dev.moreIds
    .map((id) => dev.values.find((v) => v.id === id))
    .filter((v): v is Value => v !== undefined);
  return {
    id: dev.id,
    name: dev.name,
    room: dev.room,
    roomName: roomNameOf(state, dev.room),
    kind: dev.kind,
    maker: dev.maker,
    where: dev.where,
    main,
    more,
    compare: worstCompare(dev.values),
    ...(dev.partOf && { partOf: dev.partOf }),
  };
}

function buildRoomCard(state: FakeHomeState, room: FakeRoomSpec): RoomCard {
  const devs = state.devices.filter((d) => d.room === room.id);
  const tempVal = devs
    .flatMap((d) => d.values)
    .find((v) => v.id.endsWith('.temperature') && v.reading?.kind === 'number' && v.reading.unit === '°C');
  const temperature = tempVal?.reading?.kind === 'number' ? tempVal.reading.value : null;

  const facts: RoomFact[] = [];
  const lights = devs.filter((d) => d.kind === 'light');
  if (lights.length > 0) {
    const on = lights.filter((d) => {
      const m = d.values.find((v) => v.id === d.mainId);
      return m?.reading?.kind === 'on' && m.reading.on;
    }).length;
    facts.push({ fact: 'lights', on, of: lights.length });
  }
  const blinds = devs.filter((d) => d.kind === 'blind');
  if (blinds.length > 0) {
    const vals = blinds
      .map((d) => d.values.find((v) => v.id === d.mainId)?.reading)
      .filter((r): r is Extract<Reading, { kind: 'number' }> => r?.kind === 'number');
    if (vals.length > 0) {
      const avg = Math.round(vals.reduce((sum, r) => sum + r.value, 0) / vals.length);
      facts.push({ fact: 'blinds', closed: avg });
    }
  }
  const humVal = devs
    .flatMap((d) => d.values)
    .find((v) => v.id.endsWith('.humidity') && v.reading?.kind === 'number' && v.reading.unit === '%');
  if (humVal?.reading?.kind === 'number') {
    facts.push({ fact: 'humidity', percent: humVal.reading.value });
  }
  const presenceVal = devs
    .flatMap((d) => d.values)
    .find((v) => v.reading?.kind === 'presence' && v.reading.present);
  if (presenceVal?.since) {
    facts.push({ fact: 'someone_here', since: presenceVal.since });
  }
  const powerDevs = devs.filter((d) => d.kind === 'power');
  if (powerDevs.length > 0 && facts.length < 5) {
    let watts = 0;
    for (const d of powerDevs) {
      const m = d.values.find((v) => v.id === d.mainId);
      if (m?.reading?.kind === 'number' && m.reading.unit === 'W') watts += m.reading.value;
    }
    facts.push({ fact: 'power', watts });
  }
  // Surface open contacts or differing values as stands_out when room has space.
  for (const d of devs) {
    if (facts.length >= 5) break;
    const m = d.values.find((v) => v.id === d.mainId);
    if (!m?.reading) continue;
    if ((m.reading.kind === 'open' && m.reading.open) || m.compare === 'differs') {
      facts.push({
        fact: 'stands_out',
        device: d.id,
        name: d.name,
        value: m.id,
        reading: m.reading,
        since: m.since,
        compare: m.compare,
      });
    }
  }

  return {
    id: room.id,
    name: room.name,
    floor: room.floor,
    outside: room.outside,
    temperature,
    facts: facts.slice(0, 5),
    devices: devs.length,
  };
}

export function buildOverview(state: FakeHomeState): Overview {
  const allValues = state.devices.flatMap((d) => d.values);
  const lights = state.devices.filter((d) => d.kind === 'light');
  const litRooms = new Set<string>();
  let lightsOn = 0;
  for (const l of lights) {
    const m = l.values.find((v) => v.id === l.mainId);
    if (m?.reading?.kind === 'on' && m.reading.on) {
      lightsOn += 1;
      if (l.room) litRooms.add(l.room);
    }
  }

  const openContacts = state.devices.filter((d) => {
    if (d.kind !== 'contact') return false;
    const m = d.values.find((v) => v.id === d.mainId);
    return m?.reading?.kind === 'open' && m.reading.open;
  });
  const firstOpen = openContacts[0];

  const victron = state.devices.find((d) => d.id === 'victron-gx');
  const numVal = (dev: FakeDeviceSpec | undefined, suffix: string): number | null => {
    const found = dev?.values.find((v) => v.id.endsWith(suffix));
    return found?.reading?.kind === 'number' ? found.reading.value : null;
  };
  const usingWatts = numVal(victron, '.using');
  const sunWatts = numVal(victron, '.sun');
  const batteryPct = numVal(victron, '.battery');
  const batteryWatts = numVal(victron, '.battery-power');

  const outsideRoom = state.rooms.find((r) => r.outside);
  const outsideDevs = outsideRoom ? state.devices.filter((d) => d.room === outsideRoom.id) : [];
  const outTemp = outsideDevs
    .flatMap((d) => d.values)
    .find((v) => v.id.endsWith('.temperature') && v.reading?.kind === 'number');
  const outHum = outsideDevs
    .flatMap((d) => d.values)
    .find((v) => v.id.endsWith('.humidity') && v.reading?.kind === 'number');

  const floors: Floor[] = state.floors.map((f) => ({
    id: f.id,
    name: f.name,
    rooms: state.rooms.filter((r) => r.floor === f.id).map((r) => buildRoomCard(state, r)),
  }));

  const noRoomDevs = state.devices.filter((d) => d.room === null);
  const noRoomCounts = new Map<string, { maker: Maker; kind: DeviceKind; count: number }>();
  for (const d of noRoomDevs) {
    const k = `${d.maker}:${d.kind}`;
    const prev = noRoomCounts.get(k);
    if (prev) prev.count += 1;
    else noRoomCounts.set(k, { maker: d.maker, kind: d.kind, count: 1 });
  }

  const today = state.week.find((d) => d.state === 'today');
  return {
    mode: 'watching',
    devices: state.devices.length,
    values: allValues.length,
    tiles: {
      lights: { on: lightsOn, of: lights.length, rooms: litRooms.size },
      open: {
        count: openContacts.length,
        first: firstOpen
          ? { device: firstOpen.id, name: firstOpen.name, room: roomNameOf(state, firstOpen.room) }
          : null,
      },
      using: usingWatts !== null && sunWatts !== null ? { watts: usingWatts, fromSun: sunWatts } : null,
      battery:
        batteryPct !== null && batteryWatts !== null ? { percent: batteryPct, watts: batteryWatts } : null,
      outside:
        outsideRoom && outTemp?.reading?.kind === 'number'
          ? {
              temperature: outTemp.reading.value,
              humidity: outHum?.reading?.kind === 'number' ? outHum.reading.value : null,
              room: outsideRoom.id,
              roomName: outsideRoom.name,
            }
          : null,
    },
    floors,
    noRoom: {
      devices: noRoomDevs.length,
      kinds: [...noRoomCounts.values()],
    },
    compare: today ? { toExplain: today.toExplain } : null,
  };
}

export function buildRoomPage(state: FakeHomeState, roomId: RoomId): RoomPage | HomeError {
  const room = state.rooms.find((r) => r.id === roomId);
  if (!room) return { code: 'not_found', what: 'room' };
  const floorName = state.floors.find((f) => f.id === room.floor)?.name ?? room.floor;
  const devs = state.devices.filter((d) => d.room === roomId);

  const climateDev = devs.find((d) => d.kind === 'climate');
  const tempMain = climateDev?.values.find((v) => v.id.endsWith('.temperature'));
  const setToVal = climateDev?.values.find((v) => v.id.endsWith('.set-to'));
  const humVal = devs
    .flatMap((d) => d.values)
    .find((v) => v.id.endsWith('.humidity') && v.reading?.kind === 'number');
  const lights = devs.filter((d) => d.kind === 'light');
  const lightsOn = lights.filter((d) => {
    const m = d.values.find((v) => v.id === d.mainId);
    return m?.reading?.kind === 'on' && m.reading.on;
  });
  const powerDevs = devs.filter((d) => d.kind === 'power');
  let powerWatts = 0;
  for (const d of powerDevs) {
    const m = d.values.find((v) => v.id === d.mainId);
    if (m?.reading?.kind === 'number' && m.reading.unit === 'W') powerWatts += m.reading.value;
  }

  const groups: RoomPage['groups'] = [];
  for (const group of ROOM_GROUPS) {
    const members = devs.filter((d) => roomGroupOf(d.kind) === group);
    if (members.length > 0) {
      groups.push({ group, devices: members.map((d) => buildDeviceRow(state, d)) });
    }
  }

  return {
    room: buildRoomCard(state, room),
    floorName,
    tiles: {
      temperature:
        tempMain?.reading?.kind === 'number'
          ? {
              now: tempMain.reading.value,
              setTo: setToVal?.reading?.kind === 'number' ? setToVal.reading.value : null,
            }
          : null,
      humidity: humVal?.reading?.kind === 'number' ? humVal.reading.value : null,
      lights:
        lights.length > 0
          ? {
              on: lightsOn.length,
              of: lights.length,
              since: lightsOn[0]?.values.find((v) => v.id === lightsOn[0]?.mainId)?.since ?? null,
            }
          : null,
      power:
        powerDevs.length > 0 ? { watts: powerWatts, from: powerDevs.slice(0, 4).map((d) => d.name) } : null,
    },
    groups,
  };
}

export function buildDevicesList(state: FakeHomeState, input: HomeCallInput<'devices'>): DevicesList {
  const allRows = state.devices.map((d) => buildDeviceRow(state, d));
  const makersCount = MAKERS.map((maker) => ({
    maker,
    count: allRows.filter((r) => r.maker === maker).length,
  })).filter((m) => m.count > 0);
  const differsCount = allRows.filter((r) => r.compare === 'differs').length;

  let filtered = allRows;
  if (input.maker) filtered = filtered.filter((r) => r.maker === input.maker);
  if (input.differs) filtered = filtered.filter((r) => r.compare === 'differs');
  if (input.find) {
    const q = input.find.trim().toLowerCase();
    filtered = filtered.filter(
      (r) =>
        r.name.toLowerCase().includes(q) ||
        (r.roomName?.toLowerCase().includes(q) ?? false) ||
        r.where.toLowerCase().includes(q),
    );
  }

  const limit = input.limit ?? 50;
  const start = input.after ? Math.max(0, Number.parseInt(input.after, 10) || 0) : 0;
  const rows = filtered.slice(start, start + limit);
  const next = start + rows.length < filtered.length ? String(start + rows.length) : null;

  return {
    rows,
    total: filtered.length,
    counts: {
      all: allRows.length,
      differs: differsCount,
      makers: makersCount,
    },
    next,
  };
}

export function buildDevicePage(state: FakeHomeState, deviceId: DeviceId): DevicePage | HomeError {
  const dev = state.devices.find((d) => d.id === deviceId);
  if (!dev) return { code: 'not_found', what: 'device' };
  return {
    device: buildDeviceRow(state, dev),
    values: dev.values.map((v) => ({ ...v })),
    groups: dev.valueGroups.map((g) => ({ group: g.group, values: [...g.values] })),
    source: dev.source,
    comparison: dev.comparison,
    chart: [...dev.chart],
  };
}

/**
 * A made-up day of a value: a point every 15 minutes from midnight to now (none after), ending on its reading now.
 * Temperatures warm through the morning, the sun rises and sets, a battery drains overnight and charges by day, power
 * wanders; Home Assistant's line is the same, a tenth apart now and then, as two readers of one bus are.
 */
function fakeDay(valueId: ValueId, base: number, unit: Unit, upTo: number): { home: number[]; ha: number[] } {
  let seed = [...valueId].reduce((a, c) => (a * 31 + c.charCodeAt(0)) % 2_147_483_647, 7) || 7;
  const rnd = () => {
    seed = (seed * 16_807) % 2_147_483_647;
    return (seed - 1) / 2_147_483_646;
  };
  const home: number[] = [];
  for (let i = 0; i <= upTo; i++) {
    const hr = i / 4;
    let v: number;
    if (valueId.endsWith('.sun'))
      v = hr < 8.75 ? 0 : Math.max(0, Math.sin(((hr - 8.75) / 7.5) * Math.PI) * 1450);
    else if (unit === '%' && valueId.endsWith('.battery'))
      v = hr < 8.5 ? 78 - hr * 4.4 : 41 + (hr - 8.5) * 3.8;
    else if (unit === '°C')
      v =
        (hr < 6.5 ? base - 2.4 - hr * 0.08 : Math.min(base, base - 2.9 + (hr - 6.5) * 1.4)) +
        (rnd() - 0.5) * 0.25;
    else if (unit === 'W')
      // A calm base with the morning's and the afternoon's heat pump, and a kettle at breakfast.
      v = Math.max(
        0,
        base * (0.45 + (rnd() - 0.5) * 0.12) +
          ((hr > 5.5 && hr < 8) || (hr > 12 && hr < 15) ? base * 0.45 : 0) +
          (hr > 7 && hr < 7.6 ? base * 0.8 : 0),
      );
    else v = base + (rnd() - 0.5) * Math.max(1, Math.abs(base) * 0.1);
    home.push(v);
  }
  // The last hour runs into the reading now, so a line meets its value at “now” without a jump.
  const last = home.length - 1;
  for (let k = 1; k <= 4 && last - k >= 0; k++) {
    const i = last - k;
    const v = home[i] as number;
    home[i] = v + (base - v) * ((5 - k) / 5);
  }
  for (let i = 0; i < home.length; i++) home[i] = +(home[i] as number).toFixed(unit === '°C' ? 1 : 0);
  if (home.length) home[last] = base;
  const ha = home.map((v, i) =>
    unit === '°C' && i % 3 === 1 && i < home.length - 1 ? +(v - 0.1).toFixed(1) : v,
  );
  return { home, ha };
}

export function buildHistory(state: FakeHomeState, input: HomeCallInput<'history'>): History | HomeError {
  const step = 900;
  const dayStart = new Date(`${input.day}T00:00:00Z`);
  const now = state.now();
  // Today runs to now; an earlier day is whole, a later one empty. Midnight here is UTC midnight: it is made up.
  const elapsed = Math.floor((now.getTime() - dayStart.getTime()) / (step * 1000));
  const upTo = Math.max(-1, Math.min(95, elapsed));
  const series: History['series'] = [];
  for (const valueId of input.values) {
    const found = state.devices.flatMap((d) => d.values).find((v) => v.id === valueId);
    if (found?.reading?.kind !== 'number') {
      return { code: 'not_found', what: 'value' };
    }
    const unit: Unit = found.reading.unit;
    const { home, ha } = fakeDay(valueId, found.reading.value, unit, upTo);
    series.push({ value: valueId, unit, home, homeAssistant: ha });
  }
  return { day: input.day, start: dayStart.toISOString().replace('.000Z', '+00:00'), step, series };
}

export function buildEnergy(state: FakeHomeState): Energy {
  const victron = state.devices.find((d) => d.id === 'victron-gx');
  const numVal = (dev: FakeDeviceSpec | undefined, suffix: string, fallback: number): number => {
    const found = dev?.values.find((v) => v.id.endsWith(suffix));
    return found?.reading?.kind === 'number' ? found.reading.value : fallback;
  };
  const charger = state.devices.find((d) => d.id === 'car-charger');
  const chargerStateVal = charger?.values.find((v) => v.id === 'car-charger.state');
  const chargerWatts = numVal(charger, '.power', 0);

  const shellys = state.devices
    .filter((d) => d.maker === 'shelly' && d.kind === 'power')
    .map((d) => ({
      device: d.id,
      name: d.name,
      room: roomNameOf(state, d.room),
      watts: numVal(d, '.power', 0),
    }));

  const iso = (offsetMs: number) => new Date(state.now().getTime() + offsetMs).toISOString();

  return {
    now: {
      sun: numVal(victron, '.sun', 600),
      battery: {
        percent: numVal(victron, '.battery', 64),
        watts: numVal(victron, '.battery-power', 400),
      },
      grid: numVal(victron, '.grid', 1700),
      using: numVal(victron, '.using', 1900),
    },
    today: { sun: 3.1, grid: 18.4, using: 21.0 },
    batteryLowest: { percent: 41, at: iso(-6 * 3_600_000) },
    victron: victron ? { device: victron.id, values: victron.values.map((v) => ({ ...v })) } : null,
    charger: charger
      ? {
          device: charger.id,
          state: chargerStateVal?.reading?.kind === 'state' ? chargerStateVal.reading.state : 'connected',
          watts: chargerWatts,
          lastCharge: { kWh: 18.2, ended: iso(-55 * 3_600_000) },
        }
      : null,
    shellys,
    readEvery: [
      { maker: 'victron', seconds: 5 },
      { maker: 'charger', seconds: 10 },
      { maker: 'menerga', seconds: 30 },
    ],
    chart: {
      using: 'victron-gx.using',
      sun: 'victron-gx.sun',
      battery: 'victron-gx.battery',
    },
  };
}

export function buildCompare(state: FakeHomeState): Compare {
  const allValues = state.devices.flatMap((d) => d.values);
  const compared = allValues.filter((v) => v.compare !== 'not_compared');
  const differ = compared.filter((v) => v.compare === 'differs').length;
  const match = compared.length - differ;
  const cleanInARow = state.week.filter((d) => d.state === 'clean').length;
  return {
    check: { day: 4, cleanInARow, ended: null },
    week: state.week.map((d) => ({ ...d })),
    values: { total: compared.length, match, differ },
    differences: state.differences.map((d) => ({ ...d })),
    next: null,
    sameWhen: SAME_WHEN,
  };
}

export function buildSettings(state: FakeHomeState, version: string): HomeBoxSettings {
  const iso = (offsetMs: number) => new Date(state.now().getTime() + offsetMs).toISOString();
  const reads: HomeBoxSettings['reads'] = [];
  const everyByMaker: Record<Maker, number | null> = {
    knx: null,
    shelly: 10,
    victron: 5,
    charger: 10,
    menerga: 30,
    zigbee: null,
    hue: null,
    matter: null,
    homewizard: 5,
    p1: null,
    connector: 30,
  };
  for (const maker of MAKERS) {
    const count = state.devices.filter((d) => d.maker === maker).length;
    if (count > 0) reads.push({ maker, devices: count, every: everyByMaker[maker] });
  }
  return {
    homeBox: {
      version,
      api: { major: 1, minor: 0 },
      startedAt: iso(-11 * 3_600_000),
      storage: { used: 3_221_225_472, total: 128_035_676_160 },
    },
    reads,
    updates: {
      channel: 'stable',
      state: 'up_to_date',
      available: null,
      checkedAt: iso(-10 * 3_600_000),
    },
    backups: {
      last: { at: iso(-11 * 3_600_000), bytes: 224_395_264 },
      next: iso(13 * 3_600_000),
    },
    homeAssistant: { url: 'http://10.100.20.10:8123', reachable: true },
  };
}
