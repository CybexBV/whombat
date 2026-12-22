/**
 * Devices the made-up box finds only by their address (Home API 2.61). Each address in `FAKE_ADDRESSES` plays one
 * story; at any other address nothing answers. A key is only checked for its form and never kept.
 */
import {
  CONNECTOR_LOOK_SECONDS,
  type ConnectorAddressProblem,
  type ConnectorByAddress,
  type ConnectorConnection,
  type ConnectorFamily,
  type ConnectorFound,
  type ConnectorRow,
  type ConnectorSetup,
  type ConnectorsAddressInput,
  type ConnectorsAddressOutput,
  type DeviceKind,
  type DeviceRow,
  type HomeCallInput,
  type HomeCallName,
  type HomeError,
  type HomeLiveMessage,
  type Reading,
} from '@whombat/home-api/v2';
import { buildDeviceRow, type FakeDeviceSpec, type FakeHomeState } from '../homeBox/fakeHome';
import { boxId, randomBase32 } from './fakeBoxIds';
import type { ConnectorActor } from './fakeConnectorBox';

export interface FakeAddressOptions {
  /** How long a look takes; at once when left out. */
  lookMs?: number;
  /** What a family's page says, whatever the box's Link does. */
  states?: Partial<Record<string, ConnectorByAddress['state']>>;
}

export const FAKE_ADDRESSES = {
  heatPump: '192.168.4.31',
  /** The same kind of heat pump at another address. It can't say which one it is. */
  heatPumpMoved: '192.168.4.77',
  /** One gateway with two heat pumps behind it: numbers 1 and 2. */
  heatPumpGateway: '192.168.4.32',
  inverter: '192.168.4.33',
  /** The same inverter by its serial number, and another one. */
  inverterMoved: '192.168.4.34',
  otherInverter: '192.168.4.35',
  /** One gateway with two ventilation units: numbers 2 and 3. */
  ventilationGateway: '192.168.4.40',
  blinds: '192.168.4.50',
  /** Its key has the right form and the gateway still says no. */
  blindsOtherKey: '192.168.4.51',
  nobody: '192.168.4.90',
  closed: '192.168.4.91',
  downloadFails: '192.168.4.92',
  busy: '192.168.4.93',
  full: '192.168.4.94',
  notReleased: '192.168.4.95',
  tooLate: '192.168.4.96',
} as const;
const REFUSES: Readonly<Record<string, ConnectorAddressProblem>> = {
  [FAKE_ADDRESSES.closed]: 'port_closed',
  [FAKE_ADDRESSES.downloadFails]: 'download_failed',
  [FAKE_ADDRESSES.busy]: 'busy',
  [FAKE_ADDRESSES.full]: 'no_room',
  [FAKE_ADDRESSES.notReleased]: 'not_available',
};

type Reads = [key: string, en: string, nl: string, kind: DeviceKind, reading: Reading];
const degrees = (value: number): Reading => ({ kind: 'number', value, unit: '°C' });
interface Thing {
  family: string;
  address: string;
  port: number;
  unit: number | null;
  model: string | null;
  serial: string | null;
  kind: DeviceKind;
  reads: Reads[];
}
const heatPump = (outside: number, water: number, state: string): Reads[] => [
  ['outside', 'Outside temperature', 'Buitentemperatuur', 'climate', degrees(outside)],
  ['hot-water', 'Hot water, top', 'Warm water, boven', 'climate', degrees(water)],
  ['state', 'State', 'Toestand', 'climate', { kind: 'state', state }],
];
const inverter = (watts: number): Reads[] => [
  ['solar-power', 'Solar power', 'Zonnestroom nu', 'energy', { kind: 'number', value: watts, unit: 'W' }],
  [
    'solar-energy',
    'Solar energy in all',
    'Zonnestroom totaal',
    'energy',
    { kind: 'number', value: 18_452, unit: 'kWh' },
  ],
];
const ventilation = (level: string, room: number): Reads[] => [
  ['level', 'Level', 'Stand', 'ventilation', { kind: 'state', state: level }],
  ['room-air', 'Air from the house', 'Lucht uit huis', 'ventilation', degrees(room)],
];
const thing = (
  family: string,
  address: string,
  port: number,
  unit: number | null,
  who: [model: string | null, serial: string | null],
  kind: DeviceKind,
  reads: Reads[],
): Thing => ({ family, address, port, unit, model: who[0], serial: who[1], kind, reads });
const A = FAKE_ADDRESSES;
const PUMP = 'c-nibe-s-series';
const PUMP_40 = 'c-nibe-modbus-40';
const SOLAR = 'c-solaredge';
const FAN = 'c-orcon';
const BLINDS = 'c-motion-blinds';
const THINGS: Thing[] = [
  thing(PUMP, A.heatPump, 502, 1, [null, null], 'climate', heatPump(6.2, 48.5, 'heating')),
  thing(PUMP, A.heatPumpMoved, 502, 1, [null, null], 'climate', heatPump(6.1, 47.9, 'idle')),
  thing(PUMP, A.tooLate, 502, 1, [null, null], 'climate', heatPump(6.2, 48.5, 'heating')),
  thing(PUMP_40, A.heatPumpGateway, 502, 1, [null, null], 'climate', heatPump(5.8, 51, 'heating')),
  // Just switched on: nothing read yet.
  thing(PUMP_40, A.heatPumpGateway, 502, 2, [null, null], 'climate', []),
  thing(SOLAR, A.inverter, 1502, 1, ['SE5000H-DEMO', '7E10-DEMO-01'], 'energy', inverter(2140)),
  thing(SOLAR, A.inverterMoved, 1502, 1, ['SE5000H-DEMO', '7E10-DEMO-01'], 'energy', inverter(2090)),
  thing(SOLAR, A.otherInverter, 502, 1, ['SE3000H-DEMO', '7E10-DEMO-02'], 'energy', inverter(860)),
  thing(FAN, A.ventilationGateway, 502, 2, [null, '1193045'], 'ventilation', ventilation('low', 20.4)),
  thing(FAN, A.ventilationGateway, 502, 3, [null, '1193046'], 'ventilation', ventilation('medium', 21.2)),
  thing(BLINDS, A.blinds, 32_100, null, ['Gateway', 'DEMO-GATEWAY-1'], 'blind', []),
  thing(BLINDS, A.blindsOtherKey, 32_100, null, ['Gateway', 'DEMO-GATEWAY-2'], 'blind', []),
];

type Requires = ConnectorFamily['requires'][number];
interface Known {
  id: string;
  title: string;
  brand: string;
  protocols: string[];
  requires: Requires[];
  port: ConnectorByAddress['port'];
  unit: ConnectorByAddress['unit'];
  reads: string[];
  actions: [key: string, value: string | null, en: string, nl: string][];
}
const FAMILIES: Known[] = [
  {
    id: PUMP,
    title: 'NIBE S-series',
    brand: 'nibe',
    protocols: ['Modbus TCP'],
    requires: ['modbus_tcp'],
    port: { tries: [502], fixed: false },
    unit: { tries: [1] },
    reads: ['temperature', 'state'],
    actions: [['hot_water_boost', null, 'More hot water', 'Meer warm water']],
  },
  {
    id: PUMP_40,
    title: 'NIBE with MODBUS 40',
    brand: 'nibe',
    protocols: ['Modbus TCP'],
    requires: ['modbus_tcp', 'network_gateway'],
    port: { tries: [502], fixed: false },
    unit: { tries: [1] },
    reads: ['temperature', 'state'],
    actions: [['hot_water_boost', null, 'More hot water', 'Meer warm water']],
  },
  {
    id: SOLAR,
    title: 'SolarEdge inverter',
    brand: 'solaredge',
    protocols: ['Modbus TCP'],
    requires: ['modbus_tcp'],
    port: { tries: [1502, 502], fixed: false },
    unit: { tries: [1] },
    reads: ['power', 'energy'],
    actions: [['production_limit', null, 'Production limit', 'Grens voor opwek']],
  },
  {
    id: FAN,
    title: 'Orcon ventilation',
    brand: 'orcon',
    protocols: ['Modbus TCP'],
    requires: ['modbus_tcp', 'network_gateway'],
    port: { tries: [502], fixed: false },
    unit: { tries: [2, 3] },
    reads: ['temperature', 'state'],
    actions: [['ventilation_level', 'level', 'Ventilation level', 'Ventilatiestand']],
  },
  {
    id: BLINDS,
    title: 'Motion Blinds',
    brand: 'motion-blinds',
    protocols: ['UDP'],
    requires: ['network_gateway'],
    port: { tries: [32_100], fixed: true },
    unit: null,
    reads: ['position'],
    actions: [['position', 'position', 'Position', 'Stand']],
  },
];
const VERSION = '1.0.0';
const refOf = ({ id, title }: Known) => ({ id, version: VERSION, title });

type Found = Extract<ConnectorsAddressOutput, { status: 'found' }>['found'];
interface Look {
  found: Found;
  thing: Thing;
  person: string;
  at: number;
}
interface Pending {
  setup: string;
  session: symbol;
  thing: Thing;
  name: string;
  room: string | null;
}
type Answer = { ok: true; output: unknown } | { ok: false; error: HomeError };
const ok = (output: ConnectorsAddressOutput | ConnectorSetup | ConnectorRow | object): Answer => ({
  ok: true,
  output,
});
const no = (error: HomeError): Answer => ({ ok: false, error });
const failed = (
  problem: ConnectorAddressProblem,
  usedBy: Extract<ConnectorsAddressOutput, { status: 'failed' }>['usedBy'] = null,
) => ok({ status: 'failed', problem, usedBy });

export function createFakeConnectorAddress(
  home: FakeHomeState,
  options: {
    link(): boolean;
    emit(message: HomeLiveMessage): void;
    /** What reads an address without being one device, such as a bus interface. */
    sources(): { address: string | null; name: string }[];
    offered: boolean;
    address?: FakeAddressOptions | undefined;
  },
) {
  const { emit, link, address: config = {} } = options;
  const installed = new Map<string, ConnectorRow>();
  /** Where each device added here is. A blind has none of its own: its gateway has. */
  const places = new Map<string, Thing>();
  let looks: Look[] = [];
  let running = false;
  let pending: Pending | null = null;
  const now = () => home.now().getTime();
  const nl = (actor: ConnectorActor) => actor.lang === 'nl';
  const changed = () => emit({ kind: 'changed', what: ['connectors', 'devices', 'discovery'] });
  const known = (id: string) => FAMILIES.find((f) => f.id === id);
  const deviceOf = (id: string) => home.devices.find((d) => d.id === id);
  const stateOf = (f: Known): ConnectorByAddress['state'] =>
    installed.has(f.id) ? 'here' : (config.states?.[f.id] ?? (link() ? 'download' : 'needs_link'));

  const families = (): ConnectorFamily[] =>
    !options.offered
      ? []
      : FAMILIES.map((f) => {
          const here = installed.has(f.id);
          return {
            id: f.id,
            maker: 'connector',
            title: f.title,
            brand: f.brand,
            origin: 'catalog',
            installed: here,
            local: true,
            protocols: f.protocols,
            aliases: [],
            models: [],
            reads: here ? f.reads : null,
            controls: here ? f.actions.map(([key]) => key) : null,
            setup: ['connectors.address'],
            requires: here ? f.requires : ['own_link', ...f.requires],
            limits: here ? ['action_permissions'] : ['details_after_install', 'action_permissions'],
            byAddress: { state: stateOf(f), port: f.port, unit: f.unit },
          };
        });

  function used(thing: Thing, except: string | null) {
    for (const [id, at] of places) {
      if (id === except || at.address !== thing.address || at.unit !== thing.unit) continue;
      const device = deviceOf(id);
      if (device) return { device: id, name: device.name };
    }
    return null;
  }
  /** The very same device, by its serial number, that this home has at another address. */
  function sameDevice(thing: Thing) {
    if (!thing.serial) return null;
    for (const [id, at] of places) {
      // A blind carries its gateway's number with one of its own behind it.
      const same = at.family === thing.family && `${at.serial}-`.startsWith(`${thing.serial}-`);
      const device = same ? deviceOf(id) : null;
      if (device) return { device: id, name: device.name };
    }
    return null;
  }
  /** An address another part of Home already reads can't be shared. */
  function usedByHome(address: string) {
    const device = home.devices.find(
      (d) => !places.has(d.id) && 'address' in d.source && d.source.address === address,
    );
    if (device) return { device: device.id, name: device.name };
    const source = options.sources().find((s) => s.address === address);
    return source ? { device: null, name: source.name } : null;
  }

  async function look(input: Extract<ConnectorsAddressInput, { action: 'look' }>, actor: ConnectorActor) {
    const moving = 'device' in input.for ? input.for.device : null;
    const saved = moving === null ? null : places.get(moving);
    const family = known('family' in input.for ? input.for.family : (saved?.family ?? ''));
    if (moving !== null && !deviceOf(moving)) return no({ code: 'not_found', what: 'device' });
    if (!family) return failed('not_offered');
    const state = stateOf(family);
    if (state === 'needs_link') return failed('link_off');
    if (state === 'not_yet') return failed('not_available');
    if (running) return failed('busy');
    if (config.lookMs) {
      running = true;
      await new Promise((done) => setTimeout(done, config.lookMs));
      running = false;
    }
    const { address } = input;
    const refusal = REFUSES[address];
    if (refusal) return failed(refusal);
    const taken = usedByHome(address);
    if (taken) return failed('address_used', taken);
    const there = THINGS.filter((t) => t.address === address);
    const [first] = there;
    if (!first) return failed('no_answer');
    const ports = input.port === undefined ? family.port.tries : [input.port];
    if (!ports.includes(first.port)) return failed(first.unit === null ? 'no_answer' : 'port_closed');
    const mine = there.filter((t) => t.family === family.id);
    if (!mine.length) return failed('wrong_device');
    const units = input.unit === undefined ? family.unit?.tries : [input.unit];
    const thing = units
      ? units.flatMap((unit) => mine.filter((t) => t.unit === unit))[0]
      : mine.find((t) => t.unit === null);
    if (!thing) return failed('unit_silent');
    const user = used(thing, moving);
    if (user) return failed('address_used', user);
    const elsewhere = moving ? null : sameDevice(thing);
    if (elsewhere) return failed('already_added', elsewhere);
    if (saved && saved.serial !== thing.serial) return failed('other_device');
    const found: ConnectorFound = {
      look: `cl_${randomBase32()}`,
      expires: new Date(now() + CONNECTOR_LOOK_SECONDS * 1000).toISOString(),
      connector: refOf(family),
      device: moving,
      address,
      port: thing.port,
      unit: thing.unit,
      identity: {
        sure: thing.model || thing.serial ? 'named' : 'fits',
        model: thing.model,
        serial: thing.serial,
      },
      same: saved && thing.serial ? true : null,
      values: thing.reads.map(([, en, dutch, kind, reading]) => ({
        name: nl(actor) ? dutch : en,
        kind,
        unit: 'unit' in reading ? reading.unit : null,
        reading,
      })),
    };
    looks.push({ found, thing, person: actor.person, at: now() });
    return ok({ status: 'found', found });
  }

  function save(input: Extract<ConnectorsAddressInput, { action: 'save' }>, actor: ConnectorActor) {
    const look = looks.find((l) => l.found.look === input.look && l.person === actor.person);
    if (input.room && !home.rooms.some((r) => r.id === input.room))
      return no({ code: 'not_found', what: 'room' });
    looks = looks.filter((l) => l !== look);
    if (
      !look ||
      look.thing.address === FAKE_ADDRESSES.tooLate ||
      now() >= look.at + CONNECTOR_LOOK_SECONDS * 1000
    )
      return failed('expired');
    const { thing, found } = look;
    const taken = used(thing, found.device);
    if (taken) return failed('address_used', taken);
    if (found.device) {
      const index = home.devices.findIndex((d) => d.id === found.device);
      const device = home.devices[index];
      if (device?.source.via !== 'connector') return failed('expired');
      const moved = { ...device, source: { ...device.source, address: thing.address } };
      home.devices[index] = moved;
      places.set(moved.id, thing);
      changed();
      return ok({ status: 'moved', device: decorate(buildDeviceRow(home, moved)) });
    }
    const family = known(thing.family) as Known;
    const place = { name: input.name ?? family.title, room: input.room ?? null };
    const setup = boxId('cs');
    if (thing.family !== BLINDS)
      return ok({
        status: 'setup',
        setup: { state: 'done', setup, connector: refOf(family), added: [add(thing, place, actor)] },
      });
    pending = { setup, session: actor.session, thing, ...place };
    return ok({
      status: 'setup',
      setup: {
        state: 'step',
        setup,
        connector: refOf(family),
        index: 1,
        of: 1,
        step: {
          kind: 'fields',
          fields: [
            {
              key: 'app_key',
              label: nl(actor)
                ? 'Sleutel uit de Motion-app: open Over en tik vijf keer snel op die pagina'
                : 'Key from the Motion app: open About and tap the page five times quickly',
              secret: true,
              pattern: '^[0-9A-Za-z-]{16}$',
            },
          ],
        },
      },
    });
  }

  function step({ setup, answers }: HomeCallInput<'connectors.setup.step'>, actor: ConnectorActor) {
    const asked = pending;
    if (!asked || asked.setup !== setup || asked.session !== actor.session) return null;
    pending = null;
    const connector = refOf(known(asked.thing.family) as Known);
    const right = /^[0-9A-Za-z-]{16}$/.test(answers?.app_key ?? '');
    if (!right || asked.thing.address === FAKE_ADDRESSES.blindsOtherKey)
      return ok({ state: 'failed', setup, connector, problem: 'wrong_answer' });
    const { name, room } = asked;
    // One gateway brings the blinds behind it.
    const added = [name, `${name} 2`].map((name, i) => {
      const reading: Reading = { kind: 'number', value: i ? 0 : 60, unit: '%' };
      const reads: Reads[] = [['position', 'Position', 'Stand', 'blind', reading]];
      return add({ ...asked.thing, serial: `${asked.thing.serial}-${i + 1}`, reads }, { name, room }, actor);
    });
    return ok({ state: 'done', setup, connector, added });
  }

  function add(thing: Thing, { name, room }: { name: string; room: string | null }, actor: ConnectorActor) {
    const family = known(thing.family) as Known;
    const since = home.now().toISOString();
    const row = installed.get(family.id);
    if (row) row.devices++;
    else
      installed.set(family.id, {
        ...refOf(family),
        brand: family.brand,
        runtime: family.id === BLINDS ? 'python' : 'profile',
        origin: 'catalog',
        state: 'reading',
        problem: null,
        devices: 1,
        shared: false,
        since,
        actions: family.actions.map(([action, , en, dutch]) => ({
          action,
          label: nl(actor) ? dutch : en,
          permission: 'ask',
          confirmedUses: 0,
          allowedOffered: false,
        })),
      });
    const base = family.id.slice(2);
    let id = base;
    for (let n = 2; deviceOf(id); n++) id = `${base}-${n}`;
    const values = thing.reads.map(([key, en, dutch, , reading]) => ({
      id: `${id}.${key}`,
      name: nl(actor) ? dutch : en,
      reading,
      since,
      compare: 'not_compared' as const,
      writable: false,
      range: null,
      lastSet: null,
    }));
    const spec: FakeDeviceSpec = {
      id,
      kind: thing.kind,
      maker: 'connector',
      name,
      room,
      where: thing.model ?? family.title,
      mainId: values[0]?.id ?? null,
      moreIds: values.slice(1).map((v) => v.id),
      chart: [],
      comparison: null,
      valueGroups: [],
      values,
      source: {
        via: 'connector',
        connector: family.id,
        version: VERSION,
        key: thing.serial ?? `${thing.address}:${thing.unit ?? 0}`,
        address: thing.address,
        every: 30,
        sends: {
          actions: family.actions.flatMap(([action, key]) =>
            key && values.some((v) => v.id === `${id}.${key}`)
              ? [{ value: `${id}.${key}`, action, permission: 'ask' as const }]
              : [],
          ),
        },
      },
    };
    home.devices.push(spec);
    places.set(id, thing);
    changed();
    return decorate(buildDeviceRow(home, spec));
  }

  function decorate(row: DeviceRow): DeviceRow {
    const at = places.get(row.id);
    const family = at && known(at.family);
    return family ? { ...row, brand: family.brand, connector: refOf(family) } : row;
  }

  const connections = (): ConnectorConnection[] =>
    [...places].flatMap(([id, at]): ConnectorConnection[] => {
      const device = deviceOf(id);
      if (!device) return [];
      return [
        {
          id: `${at.family}:${id}`,
          family: at.family,
          name: device.name,
          address: at.address,
          bridgeId: null,
          readiness: 'ready',
          state: 'reading',
          problem: null,
          lastAt: device.values[0]?.since ?? null,
          devices: 1,
          deviceIds: [id],
          // With more than one port to try, Home finds it by itself each time.
          port: (known(at.family)?.port.tries.length ?? 0) > 1 ? null : at.port,
          unit: at.unit,
        },
      ];
    });

  async function answer(
    call: HomeCallName,
    input: Record<string, unknown>,
    actor: ConnectorActor,
  ): Promise<Answer | null> {
    switch (call) {
      case 'connectors.address': {
        if (!options.offered) return null;
        const asked = input as ConnectorsAddressInput;
        return asked.action === 'look' ? look(asked, actor) : save(asked, actor);
      }
      case 'connectors.setup.step':
        return step(input as HomeCallInput<'connectors.setup.step'>, actor);
      case 'connectors.permission.set': {
        const set = input as HomeCallInput<'connectors.permission.set'>;
        const row = installed.get(set.connector);
        if (!row) return null;
        const grant = row.actions.find((a) => a.action === set.action);
        if (!grant) return no({ code: 'invalid_input', paths: ['action'] });
        if (set.permission === 'allowed') return no({ code: 'connector', problem: 'allowed_not_offered' });
        grant.permission = set.permission;
        changed();
        return ok(row);
      }
      case 'connectors.remove': {
        const id = String(input.connector);
        if (!installed.delete(id)) return null;
        let devices = 0;
        for (const [device, at] of [...places]) {
          if (at.family !== id) continue;
          places.delete(device);
          const index = home.devices.findIndex((d) => d.id === device);
          if (index < 0) continue;
          home.devices.splice(index, 1);
          devices++;
        }
        changed();
        return ok({ removed: true, devices });
      }
      default:
        return null;
    }
  }

  return { answer, families, connections, decorate, rows: () => [...installed.values()] };
}
