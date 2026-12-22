/** The catalogue works with an empty inventory. Only configured sources and real demo devices
 * create connections. Hue bridges are separate even when their driver shares one status. */
import {
  answerForMinor,
  type ConnectorConnection,
  type ConnectorRow,
  type ConnectorsDirectoryInput,
  type ConnectorsDirectoryOutput,
  type ConnectorsList,
  channelSetupRouteAllowed,
  HOME_SOURCES_SETUP_MINOR,
  type HomeSources,
  type PushEndpointRow,
} from '@whombat/home-api/v2';
import type { FakeDeviceSpec, FakeHomeState } from '../homeBox/fakeHome';
import type { createFakeConnectorAddress } from './fakeConnectorAddress';
import type { ConnectorActor } from './fakeConnectorBox';
import { MADE_UP_FAMILIES } from './fakeConnectorFamilies';
import type { createFakeHueGuide } from './fakeConnectorGuide';
import type { createFakeSignedConnector } from './fakeConnectorSigned';

interface Equipment {
  state: FakeHomeState;
  setup: ConnectorsList['setup'];
  sources(): HomeSources;
  endpoints(person: { person: string; name: string }): PushEndpointRow[];
  connections(): ConnectorConnection[];
  onvif: boolean;
  hue: ReturnType<typeof createFakeHueGuide>;
  signed: ReturnType<typeof createFakeSignedConnector>;
  byAddress: ReturnType<typeof createFakeConnectorAddress>;
}

function connections(home: Equipment, actor?: ConnectorActor) {
  const { devices } = home.state;
  const { settings, state } = home.sources();
  const result: ConnectorConnection[] = [];
  for (const { id: family, maker, title } of MADE_UP_FAMILIES) {
    if (maker === 'mqtt' || maker === 'esphome' || maker === 'connector') continue;
    const members = devices.filter((d) => d.maker === maker);
    const status = state.find((s) => s.maker === maker);
    const add = (
      key: string,
      address: string | null,
      owned: FakeDeviceSpec[],
      name = title,
      readiness: ConnectorConnection['readiness'] = 'ready',
      bridgeId: string | null = null,
    ) => {
      const off = readiness === 'disabled';
      const failed =
        !off && (bridgeId && address ? home.hue.offline(address) : status?.state === 'unreachable');
      const active = !off && (status?.state === 'reading' || (!status && owned.length > 0));
      result.push({
        id: `${maker}:${key}`,
        family,
        name,
        address,
        bridgeId,
        readiness,
        state: failed ? 'degraded' : active ? 'reading' : 'stopped',
        problem: failed ? 'unreachable' : null,
        lastAt: failed ? null : (status?.lastAt ?? owned[0]?.values[0]?.since ?? null),
        devices: owned.length,
        deviceIds: owned.slice(0, 256).map((d) => d.id),
      });
    };
    if (maker === 'hue') {
      const bridges = new Map((settings.hue?.bridges ?? []).map((b) => [b.bridgeId.toLowerCase(), b]));
      for (const d of members) {
        if (d.source.via !== 'hue') continue;
        const key = d.source.bridgeId.toLowerCase();
        if (!bridges.has(key)) bridges.set(key, { bridgeId: key, address: d.source.address });
      }
      for (const [key, bridge] of bridges) {
        const owned = members.filter(
          (d) => d.source.via === 'hue' && d.source.bridgeId.toLowerCase() === key,
        );
        add(
          key,
          bridge.address,
          owned,
          bridge.name ?? title,
          settings.hue?.on === false ? 'disabled' : 'ready',
          key,
        );
      }
    } else if (maker === 'shelly' || maker === 'homewizard') {
      const off = maker === 'shelly' && !settings.shelly.on;
      const remaining = new Set(members);
      for (const row of settings[maker]?.devices ?? []) {
        const owned = members.filter(
          (d) => remaining.has(d) && d.source.via === maker && d.source.address === row.address,
        );
        for (const d of owned) remaining.delete(d);
        const hardware = 'id' in row ? row.id : 'serial' in row ? row.serial : undefined;
        add(
          hardware?.toLowerCase() ?? owned[0]?.id ?? row.address,
          row.address,
          owned,
          ('name' in row ? row.name : undefined) ?? owned[0]?.name,
          off ? 'disabled' : 'ready',
        );
      }
      for (const d of remaining) {
        if (d.source.via === maker) add(d.id, d.source.address, [d], d.name, 'needs_setup');
      }
    } else if (maker === 'zigbee' || maker === 'matter' || maker === 'p1') {
      const port = maker !== 'matter' && settings[maker]?.portPath;
      if (settings[maker]?.on || members.length || (port && port !== 'auto'))
        add('local', null, members, title, settings[maker]?.on === false ? 'disabled' : 'ready');
    } else {
      const address = maker === 'knx' ? settings.knx.interface : settings[maker].address;
      if (!address && !members.length) continue;
      const mapped = members.filter((d) => d.kind !== 'interface');
      const readiness = !address
        ? 'needs_setup'
        : !settings[maker].on
          ? 'disabled'
          : maker === 'knx' && !mapped.length
            ? 'needs_mapping'
            : 'ready';
      add(address ?? 'imported', address, mapped, title, readiness);
    }
  }

  const signed = home.signed.row();
  if (signed) {
    for (const d of devices) {
      if (d.source.via !== 'connector' || d.source.connector !== signed.id) continue;
      result.push({
        id: `${signed.id}:${d.id}`,
        family: signed.id,
        name: d.name,
        address: d.source.address ?? null,
        bridgeId: null,
        readiness: 'ready',
        state: signed.state,
        problem: signed.problem,
        lastAt: signed.since,
        devices: 1,
        deviceIds: [d.id],
      });
    }
  }

  result.push(...home.byAddress.connections());

  if (actor?.role === 'owner' && channelSetupRouteAllowed(actor.route)) {
    for (const e of home.endpoints(actor)) {
      result.push({
        id: `${e.family}:${e.device}`,
        family: e.family,
        name: e.name,
        address: null,
        bridgeId: null,
        readiness: 'ready',
        state: e.status === 'live' ? 'reading' : 'stopped',
        problem: null,
        lastAt: e.fresh.at,
        devices: 1,
        deviceIds: [e.device],
      });
    }
    result.push(...home.connections());
  }
  return result;
}

export function createFakeConnectorDirectory(home: Equipment) {
  const since = home.state.now().toISOString();
  function list(): ConnectorsList {
    const configured = connections(home);
    const connectors: ConnectorRow[] = [];
    for (const { maker, id, brand, title } of MADE_UP_FAMILIES) {
      if (maker === 'mqtt' || maker === 'esphome' || maker === 'connector') continue;
      const targets = configured.filter((c) => c.family === id);
      const degraded = targets.find((c) => c.state === 'degraded');
      connectors.push({
        id,
        brand,
        title,
        version: '1.0.0',
        runtime: 'built_in',
        origin: 'built_in',
        state: degraded ? 'degraded' : targets.some((c) => c.state === 'reading') ? 'reading' : 'stopped',
        problem: degraded?.problem ?? null,
        devices: home.state.devices.filter((d) => d.maker === maker).length,
        actions: [],
        shared: false,
        since,
      });
    }
    const installed = home.signed.row();
    if (installed) connectors.push(installed);
    connectors.push(...home.byAddress.rows());
    return { ...(home.setup && { setup: home.setup }), connectors, code: { used: 0, max: 8 } };
  }

  function directory({ after }: ConnectorsDirectoryInput, actor: ConnectorActor): ConnectorsDirectoryOutput {
    const families = MADE_UP_FAMILIES.filter((f) => f.id !== 'c-onvif' || home.onvif);
    const rows = [
      ...families,
      home.signed.family(),
      ...home.byAddress.families(),
      ...connections(home, actor),
    ];
    const start = after ? Number(after.slice(1)) : 0;
    const page = rows.slice(start, start + 64);
    const answer = {
      families: page.filter((r) => 'origin' in r),
      connections: page.filter((r) => 'family' in r),
      pending: home.setup?.hue ? home.hue.pending(actor.person) : [],
      next: start + page.length < rows.length ? `o${start + page.length}` : null,
    };
    // A box without the setup lists what an older one does.
    return home.setup?.connections
      ? answer
      : answerForMinor('connectors.directory', answer, HOME_SOURCES_SETUP_MINOR - 1);
  }
  return { list, directory };
}
