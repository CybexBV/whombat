/** The app fixture and the in-browser box share this state, once per home. The session symbol
 * identifies one authenticated connection without retaining an app, a key or a channel. */
import type {
  BuilderStatus,
  ConnectorConnection,
  ConnectorsDirectoryInput,
  ConnectorsGuideInput,
  ConnectorsList,
  DeviceRow,
  HomeCallName,
  HomeCallOutput,
  HomeError,
  HomeLiveMessage,
  HomeRole,
  HomeRoute,
  HomeSources,
  KnxDevicesInput,
  KnxMappingInput,
  KnxTunnel,
  PushEndpointRow,
  Source,
  SourceSettings,
} from '@whombat/home-api/v2';
import type { FakeHomeBox } from '../homeBox/fake';
import { createFakeDeviceSetup, FAKE_NEW_HOME_JOINERS } from '../homeBox/fakeDeviceSetup';
import { buildDeviceRow } from '../homeBox/fakeHome';
import { createFakeSetupState, setFakeSources } from '../homeBox/fakeSetup';
import { createFakeConnectorAddress, type FakeAddressOptions } from './fakeConnectorAddress';
import { createFakeConnectorDirectory } from './fakeConnectorDirectory';
import { createFakeHueGuide } from './fakeConnectorGuide';
import { type FakeConnectorReferences, fakeConnectorImpact } from './fakeConnectorImpact';
import { createFakeKnx } from './fakeConnectorKnx';
import { createFakeSignedConnector } from './fakeConnectorSigned';
import { createFakeHomeDiscovery } from './fakeDiscovery';
import { createFakeKnxDevices } from './fakeKnxDevices';

export interface FakeConnectorOptions {
  /** A full home's network: also things that may have what a connector reads, and what Home could learn. */
  busyNetwork?: boolean;
  /** false for an earlier 2.47 box. Supply only the features this box advertises. */
  setup?: ConnectorsList['setup'] | false;
  hueOffline?(address: string): boolean;
  hueButton?(address: string): boolean;
  knxTunnel?(address: string): Extract<KnxTunnel, 'connected' | 'waiting' | 'full' | 'unreachable'>;
  /** Elapsed time until the next simulated wall press. null keeps the bus quiet. */
  knxFeedbackMs?: number | null;
  /** A strip whose owner already confirmed three uses under Ask me. */
  wledConfirmedUses?: 0 | 3;
  /** Adding a device by its address (2.61). */
  address?: FakeAddressOptions;
}

export interface ConnectorActor {
  person: string;
  name: string;
  role: HomeRole;
  route: HomeRoute;
  session: symbol;
  lang?: 'en' | 'nl';
}

interface Options {
  initialName: string;
  onNameChange?(name: string): void;
  emit(message: HomeLiveMessage): void;
  link(): boolean;
  references(): FakeConnectorReferences;
  endpoints(person: { person: string; name: string }): PushEndpointRow[];
  /** What the owner connected in the app (2.60). */
  connections?(): ConnectorConnection[];
  onvif?: boolean | undefined;
  empty?: boolean;
  connectors?: FakeConnectorOptions;
}

export function isConnectorCall(call: HomeCallName): boolean {
  return (
    call === 'connectors' ||
    call.startsWith('connectors.') ||
    call.startsWith('builder.') ||
    call === 'knx.mapping' ||
    call === 'knx.devices'
  );
}

type Answer = { ok: true; output: unknown } | { ok: false; error: HomeError };
const ok = (output: unknown): Answer => ({ ok: true, output });
const unsupported = (call: HomeCallName): Answer => ({ ok: false, error: { code: 'unknown_call', call } });

export function createFakeConnectorBox(home: FakeHomeBox, options: Options) {
  if (!home.homeState) throw new Error('Missing demo home');
  const state = home.homeState;
  const { emit, link, endpoints, connectors: config = {} } = options;
  const setup =
    config.setup === false
      ? undefined
      : (config.setup ??
        ({
          directory: true,
          hue: true,
          knx: true,
          connections: true,
          weather: true,
          events: true,
          address: true,
          bring: true,
        } as const));
  const legacy = createFakeDeviceSetup({
    home: state,
    now: state.now,
    emit,
    ...(options.empty && { joiners: FAKE_NEW_HOME_JOINERS }),
  });
  const inventory = createFakeSetupState(state);
  if (options.empty) {
    const { settings } = inventory.sources;
    setFakeSources(inventory, {
      knx: { on: false, interface: null },
      victron: { ...settings.victron, on: false, address: null },
      charger: { ...settings.charger, on: false, address: null },
      menerga: { ...settings.menerga, on: false, address: null },
      shelly: { on: false, devices: [] },
    });
  } else {
    // The setup example uses different appliances. Use the same addresses as this home's readings.
    const devices = state.devices.flatMap(({ name, source }) =>
      source.via === 'shelly'
        ? [{ name, address: source.address, generation: 2 as const, sleeps: false }]
        : [],
    );
    inventory.sources.settings.shelly = { on: !!devices.length, devices };
    const status = inventory.sources.state.find((s) => s.maker === 'shelly');
    if (status) {
      status.devices = devices.length;
      status.state = devices.length ? 'reading' : 'off';
      status.lastAt = devices.length ? state.now().toISOString() : null;
    }
  }
  const settings = () => inventory.sources.settings;
  const knx = createFakeKnx(state, () => settings().knx, emit, config);
  const knxDevices = createFakeKnxDevices(state, {
    source: () => settings().knx,
    tunnel: knx.tunnel,
    emit,
    config,
    async used(device, actor) {
      const { rules, scenes } = await fakeConnectorImpact(state, device, actor, options.references());
      return { rules, scenes };
    },
    light: knx.light,
    forgetLight: knx.forget,
    playLights: knx.playLights,
  });
  function saveSources(next: SourceSettings) {
    setFakeSources(inventory, next);
    knx.sourceChanged();
    knxDevices.sourceChanged();
    emit({ kind: 'changed', what: ['settings', 'devices', 'discovery'] });
  }
  const added = new Set<string>();
  const discovery = createFakeHomeDiscovery({
    home: state,
    initialName: options.initialName,
    onNameChange: options.onNameChange,
    hueOffline: config.hueOffline,
    busy: config.busyNetwork,
    configure(maker, address) {
      const current = settings();
      if (maker === 'knx') saveSources({ ...current, knx: { on: true, interface: address } });
      else if (maker === 'p1') saveSources({ ...current, p1: { portPath: 'auto', ...current.p1, on: true } });
      else
        saveSources({ ...current, zigbee: { channel: 20, adapter: 'ember', ...current.zigbee, on: true } });
    },
    configured(item) {
      const current = settings();
      if (item.maker === 'victron') return current.victron.address === item.address;
      if (item.maker === 'shelly') return current.shelly.devices.some((d) => d.address === item.address);
      if (item.maker === 'knx') return current.knx.on && current.knx.interface === item.address;
      if (item.maker === 'hue') return !!current.hue?.bridges.some((b) => b.bridgeId === item.hardwareId);
      if (item.maker === 'p1' || item.maker === 'zigbee') return !!current[item.maker]?.on;
      return false;
    },
    kept(maker, address) {
      const current = settings();
      if (maker === 'victron' || maker === 'charger' || maker === 'menerga') {
        if (!current[maker].address) return null;
        const device = state.devices.find((d) => d.maker === maker);
        return { device: device ? buildDeviceRow(state, device) : null };
      }
      const known = state.devices.some(
        (d) => d.maker === maker && 'address' in d.source && d.source.address === address,
      );
      return known ? { device: null } : null;
    },
    addDevice(row, address) {
      const current = settings();
      const maker = row.maker;
      const existing = state.devices.find(
        (d) =>
          d.id === row.id || (d.maker === maker && 'address' in d.source && d.source.address === address),
      );
      // The home keeps one of these, so another address takes the place of the first one's.
      const one = maker === 'victron' || maker === 'charger' || maker === 'menerga';
      if (existing && one && existing.source.via === 'modbus' && existing.source.address !== address) {
        const moved = { ...existing, source: { ...existing.source, address } };
        state.devices.splice(state.devices.indexOf(existing), 1, moved);
        saveSources({ ...current, [maker]: { ...current[maker], on: true, address } });
        return buildDeviceRow(state, moved);
      }
      if (existing) return buildDeviceRow(state, existing);
      let source: Source;
      let next: SourceSettings;
      if (maker === 'shelly') {
        const devices = [...current.shelly.devices];
        if (!devices.some((d) => d.address === address))
          devices.push({ address, name: row.name, generation: 2, sleeps: false });
        next = { ...current, shelly: { on: true, devices } };
        source = { via: maker, address, model: row.where, every: 30, sends: 'nothing' };
      } else if (maker === 'homewizard') {
        const devices = [...(current.homewizard?.devices ?? [])];
        if (!devices.some((d) => d.address === address)) devices.push({ address });
        next = { ...current, homewizard: { devices } };
        source = { via: maker, address, model: row.where, every: 30, sends: 'nothing' };
      } else if (maker === 'menerga' || maker === 'victron' || maker === 'charger') {
        next = { ...current, [maker]: { ...current[maker], on: true, address } };
        source = {
          via: 'modbus',
          address,
          unit: 1,
          every: current[maker].every,
          values: 0,
          oneAtATime: true,
          sends: 'nothing',
        };
      } else return row;
      added.add(row.id);
      state.devices.push({
        id: row.id,
        name: row.name,
        room: row.room,
        kind: row.kind,
        where: row.where,
        maker,
        mainId: null,
        moreIds: [],
        values: [],
        valueGroups: [],
        source,
        comparison: null,
        chart: [],
      });
      saveSources(next);
      return row;
    },
    removeDevice(id) {
      if (!added.delete(id)) return;
      const i = state.devices.findIndex((d) => d.id === id);
      const device = state.devices[i];
      if (!device) return;
      state.devices.splice(i, 1);
      const { source, maker } = device;
      const next = structuredClone(settings());
      if (source.via === 'shelly') {
        next.shelly.devices = next.shelly.devices.filter((d) => d.address !== source.address);
        if (!next.shelly.devices.length) next.shelly.on = false;
      } else if (source.via === 'homewizard' && next.homewizard) {
        next.homewizard.devices = next.homewizard.devices.filter((d) => d.address !== source.address);
      } else if (
        source.via === 'modbus' &&
        (maker === 'victron' || maker === 'charger' || maker === 'menerga') &&
        next[maker].address === source.address
      ) {
        next[maker].on = false;
        next[maker].address = null;
      }
      saveSources(next);
    },
  });
  const hue = createFakeHueGuide({ state, settings, discovery, emit, options: config });
  const signed = createFakeSignedConnector(state, discovery, link, emit, config);
  const byAddress = createFakeConnectorAddress(state, {
    link,
    emit,
    offered: setup?.address === true,
    address: config.address,
    sources: () => [{ address: settings().knx.interface, name: 'KNX' }],
  });

  function sources(): HomeSources {
    const result = structuredClone(inventory.sources);
    const tunnel = knx.tunnel();
    for (const row of result.state) {
      if (options.empty) {
        row.devices = state.devices.filter((d) => d.maker === row.maker).length;
        if (!row.devices) row.lastAt = null;
      }
      if (row.maker !== 'knx') continue;
      row.devices = state.devices.filter((d) => d.maker === 'knx' && d.kind !== 'interface').length;
      row.state = tunnel === 'connected' ? 'reading' : tunnel === 'full' ? 'unreachable' : tunnel;
    }
    for (const maker of ['hue', 'zigbee', 'matter', 'p1', 'homewizard'] as const) {
      const saved = result.settings[maker];
      if (!saved) continue;
      const members = state.devices.filter((d) => d.maker === maker);
      const on = 'on' in saved ? saved.on : saved.devices.length > 0;
      const hasTarget = !('bridges' in saved) || saved.bridges.length > 0;
      result.state.push({
        maker,
        state: !on ? 'off' : !hasTarget ? 'not_set' : members.length ? 'reading' : 'waiting',
        devices: members.length,
        lastAt: on ? (members[0]?.values[0]?.since ?? null) : null,
      });
    }
    return result;
  }

  const directory = createFakeConnectorDirectory({
    state,
    setup,
    sources,
    endpoints,
    connections: options.connections ?? (() => []),
    onvif: options.onvif === true,
    hue,
    signed,
    byAddress,
  });
  let learning = false;
  const status = (): BuilderStatus => ({
    learning,
    ai: { state: 'signed_out' },
    build: null,
    canCancel: false,
    cannot: learning ? 'signed_out' : 'learning_off',
    client: null,
  });

  async function answer(
    call: HomeCallName,
    input: Record<string, unknown>,
    actor: ConnectorActor,
  ): Promise<Answer | null> {
    if (config.knxTunnel && knx.checkTunnel()) knxDevices.sourceChanged();
    switch (call) {
      case 'sources':
        return ok(sources());
      case 'sources.set':
        saveSources(input as SourceSettings);
        return ok(sources());
      case 'connectors':
        return ok(directory.list());
      case 'connectors.directory':
        return setup?.directory
          ? ok(directory.directory(input as ConnectorsDirectoryInput, actor))
          : unsupported(call);
      case 'connectors.guide':
        return setup?.hue ? ok(hue.answer(input as ConnectorsGuideInput, actor)) : unsupported(call);
      case 'knx.mapping':
        return setup?.knx ? ok(knx.answer(input as KnxMappingInput, actor)) : unsupported(call);
      case 'knx.devices':
        return setup?.knx ? ok(await knxDevices.answer(input as KnxDevicesInput, actor)) : unsupported(call);
      case 'builder.status':
        return ok(status());
      case 'builder.learning.set':
        learning = input.on === true;
        emit({ kind: 'changed', what: ['builder'] });
        return ok(status());
      case 'connectors.build.start':
        return { ok: false, error: { code: 'connector', problem: learning ? 'signed_out' : 'learning_off' } };
      case 'devices.impact': {
        const target = state.devices.find((d) => d.id === input.device);
        if (
          !target ||
          !(
            added.has(target.id) ||
            knx.owns(target.id) ||
            knxDevices.owns(target.id) ||
            target.maker === 'hue' ||
            target.maker === 'connector'
          )
        )
          break;
        return ok(await fakeConnectorImpact(state, target, actor, options.references()));
      }
      case 'devices.delete': {
        const index = state.devices.findIndex((d) => d.id === input.device);
        const row = state.devices[index];
        if (!row || (row.maker !== 'hue' && !knx.owns(row.id) && !knxDevices.owns(row.id))) break;
        state.devices.splice(index, 1);
        if (row.maker === 'hue') hue.forget(row);
        else {
          knx.forget(row.id);
          knxDevices.forget(row.id);
        }
        emit({ kind: 'changed', what: ['devices', 'rooms'] });
        return ok({ deleted: true });
      }
    }
    const result = (await byAddress.answer(call, input, actor)) ?? signed.answer(call, input, actor);
    if (result) return result;
    if (isConnectorCall(call)) return unsupported(call);
    const existing = await legacy.answer(call, input);
    if (existing?.ok && call === 'matter.commission') {
      const { device } = existing.output as HomeCallOutput<'matter.commission'>;
      const plug = discovery.items(false).find((d) => d.maker === 'matter');
      if (plug) discovery.added(plug.id, device.id);
      saveSources({ ...settings(), matter: { on: true } });
    }
    if (existing) return existing;
    return discovery.answer(call, input, state.now().toISOString());
  }

  function decorate(call: HomeCallName, output: unknown) {
    if (!signed.row() && !byAddress.rows().length) return legacy.withVoice(call, output);
    const named = (row: DeviceRow) => byAddress.decorate(signed.decorate(row));
    if (call === 'devices') {
      const list = output as HomeCallOutput<'devices'>;
      return { ...list, rows: list.rows.map(named) };
    }
    if (call === 'device') {
      const page = output as HomeCallOutput<'device'>;
      return legacy.withVoice(call, { ...page, device: named(page.device) });
    }
    if (call === 'room') {
      const room = output as HomeCallOutput<'room'>;
      return { ...room, groups: room.groups.map((g) => ({ ...g, devices: g.devices.map(named) })) };
    }
    return output;
  }
  return { answer, decorate, stop: legacy.stop };
}
