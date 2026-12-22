import {
  ConnectorConnection,
  type ConnectorFamily,
  ConnectorRow,
  ConnectorsDirectoryOutput,
  type DiscoveredDevice,
  HUE_FAMILY,
} from '@whombat/home-api/v2';
import {
  CONNECTOR_CALL_EXAMPLES,
  CONNECTOR_DIRECTORY_EXAMPLES,
  DISCOVERED_2_8,
  DISCOVERED_2_9,
  DISCOVERED_HA,
  DISCOVERED_KNX,
  DISCOVERED_SHELLY,
} from '@whombat/home-api/v2/examples';
import { describe, expect, it } from 'vitest';
import {
  type ConnectorDirectoryData,
  type ConnectorDirectoryFilter,
  connectorDirectoryIntents,
  connectorDirectoryView,
  connectorDirectoryWords,
} from './connectorDirectory';

const example = ConnectorsDirectoryOutput.parse(CONNECTOR_DIRECTORY_EXAMPLES['connectors.directory'].output);
const hue = example.families[0] as ConnectorFamily;
const saved = ConnectorConnection.parse(example.connections[0]);
const first = DISCOVERED_2_8.hue;
const second = {
  ...first,
  id: 'hue:001788fffe654321',
  hardwareId: '001788fffe654321',
  address: '10.100.20.81',
};

function builtIn(
  maker: ConnectorFamily['maker'],
  setup: ConnectorFamily['setup'],
  fields: Partial<ConnectorFamily> = {},
): ConnectorFamily {
  return {
    id: `c-${maker}`,
    title: maker,
    brand: maker,
    maker,
    installed: true,
    local: true,
    origin: 'built_in',
    aliases: [],
    models: [],
    protocols: [],
    requires: [],
    limits: [],
    reads: [],
    controls: [],
    setup,
    ...fields,
  };
}

const lan: ConnectorFamily['setup'] = ['discovery.add', 'discovery.addManual', 'sources.set'];
const knx = builtIn('knx', [...lan, 'knx.mapping'], {
  protocols: ['KNXnet/IP'],
  aliases: ['EIB'],
  requires: ['free_tunnel'],
});
const installed = ConnectorRow.parse(
  CONNECTOR_CALL_EXAMPLES.connectors.output.connectors.find((r) => r.origin === 'this_home'),
);
const learned = builtIn('connector', [], { ...installed, maker: 'connector', origin: 'this_home' });
const download = builtIn('connector', ['connectors.install'], {
  id: 'c-wled',
  brand: 'wled',
  title: 'WLED',
  origin: 'catalog',
  installed: false,
  reads: null,
  controls: null,
  requires: ['own_link', 'matching_device'],
  limits: ['details_after_install'],
});
const families = [
  hue,
  knx,
  builtIn('shelly', lan, {
    models: [{ model: 'SHSW-25', evidence: 'hardware' }],
    reads: ['power-l1'],
    controls: ['power_on'],
  }),
  builtIn('matter', ['matter.commission']),
  builtIn('zigbee', ['zigbee.permitJoin', 'discovery.add', 'sources.set']),
  builtIn('p1', ['discovery.add', 'sources.set']),
  builtIn('menerga', lan),
  builtIn('homewizard', lan),
  builtIn('victron', lan),
  builtIn('charger', lan, { id: 'c-victron-charger', aliases: ['EVCS'], protocols: ['Modbus TCP'] }),
  builtIn('mqtt', ['push.setup'], { id: 'mqtt', requires: ['owner', 'mqtt_broker'] }),
  builtIn('esphome', ['push.setup'], { id: 'esphome', requires: ['owner', 'esphome_key'] }),
  learned,
  download,
];

function home(items: DiscoveredDevice[] = []): Required<{
  [K in Exclude<keyof ConnectorDirectoryData, 'connections'>]: NonNullable<ConnectorDirectoryData[K]>;
}> {
  return {
    api: { major: 2, minor: 47 },
    role: 'owner',
    route: 'home_network',
    connectors: {
      connectors: [installed],
      code: { max: 4, used: 1 },
      setup: { directory: true, hue: true, knx: true },
    },
    directory: { families, connections: [], pending: [] },
    discovery: { items, scanning: false, lastScanAt: null, shellyPushUrl: null },
  };
}
function search(query: string, filter: ConnectorDirectoryFilter = {}) {
  return connectorDirectoryView(home(), { query, ...filter }).browse;
}

describe('browsing before adding anything', () => {
  it('finds families by Dutch or English task, maker, alias, model, protocol and category', () => {
    for (const query of [
      'lights',
      'LAMPEN',
      'verlichting',
      'dimmen',
      'Philips Hue',
      'Phillips HUE',
      'CLIP v2',
      'BSB002',
    ])
      expect(search(query, { locale: 'nl-NL' }).map((f) => f.id)).toContain(HUE_FAMILY);
    for (const query of ['autolader', 'EVCS', 'laadpaal', 'modbus tcp'])
      expect(search(query).map((f) => f.maker)).toContain('charger');
    expect(search('eib')[0]?.maker).toBe('knx');
    expect(search('knxnet ip')[0]?.maker).toBe('knx');
    expect(search('lights', { category: 'energy' }).map((f) => f.maker)).not.toContain('hue');
    expect(search('hiervoor bestaat geen match')).toEqual([]);
  });

  it('keeps hardware tests separate from simulator results, partial numbers and an unknown model', () => {
    const match = (query: string) => search(query).find((f) => f.id === HUE_FAMILY);
    expect(match('Phillips Hue')?.evidence).toBe('family');
    expect(match('Hue BSB 002')).toMatchObject({ model: 'BSB002', evidence: 'simulated' });
    for (const query of ['BSB0', 'BSB999', 'Philips Hue BSB002X', 'Hue XL', 'Hue BSB002 2027'])
      expect(match(query)?.evidence).toBe('unverified');
    const shelly = search('shelly SHSW25', { locale: 'nl' })[0];
    expect(shelly).toMatchObject({ evidence: 'hardware', reads: ['Vermogen L1'] });
    expect(shelly?.controls?.[0]).toContain('uitzetten');
    expect(match('Hue')?.requires[0]).toContain('Bridge');
    expect(search('Hue', { locale: 'nl' })[0]?.limits.join(' ')).toContain('acht');
    expect(search('Hue', { locale: 'nl' })[0]?.controls).toContain('Helderheid');
    expect(search('Hue', { locale: 'nl' })[0]?.operation).toContain('thuisnetwerk');
  });

  it('has a form or a specific next step for every built-in, push and installed family', () => {
    const view = connectorDirectoryView(home());
    const steps = Object.fromEntries(view.families.map((f) => [f.id, f.actions.map((a) => a.kind)]));
    expect(steps).toEqual({
      'c-philips-hue': ['hue'],
      'c-knx': ['knx'],
      'c-shelly': ['discovery', 'sources'],
      'c-matter': ['device'],
      'c-zigbee': ['device'],
      'c-p1': ['discovery'],
      'c-menerga': ['discovery', 'sources'],
      'c-homewizard': ['discovery'],
      'c-victron': ['discovery', 'sources'],
      'c-victron-charger': ['discovery', 'sources'],
      mqtt: ['push'],
      esphome: ['push'],
      [installed.id]: ['manage'],
      'c-wled': ['found'],
    });
    const details = search('WLED')[0];
    expect(details).toMatchObject({
      installed: false,
      reads: null,
      controls: null,
      note: connectorDirectoryWords().note.match,
    });
    expect(details?.requires[0]).toContain('Whombat Link');
    expect(view.shortcuts.map((a) => a.kind)).toEqual(['discovery', 'sources', 'learning']);
    expect(view.families.find((f) => f.maker === 'knx')?.requires).toContain(
      connectorDirectoryWords().requirement.free_tunnel,
    );
  });

  it('does not turn a model reported by a discovery into a tested model or a Chat setup offer', () => {
    const data = home([DISCOVERED_KNX]);
    const d = connectorDirectoryView(data, { query: 'SCN-IP000.03' });
    expect(d.found[0]?.item).toBe(DISCOVERED_KNX);
    expect(d.browse).toHaveLength(1);
    expect(d.browse[0]).toMatchObject({ maker: 'knx', evidence: 'unverified' });
    expect(d.browse.map(connectorDirectoryIntents)).toEqual([['compatibility', 'find']]);
  });

  it('offers only the owner direct push setup and protects data on a cached change of role', () => {
    const data = home([first]);
    const endpoint = { ...saved, family: 'mqtt', bridgeId: null };
    data.directory.connections = [endpoint];
    expect(connectorDirectoryView(data).connected).toHaveLength(1);
    const admin = connectorDirectoryView({ ...data, role: 'admin' });
    expect(admin.connected).toEqual([]);
    expect(admin.families.find((f) => f.maker === 'mqtt')).toMatchObject({
      actions: [],
      note: connectorDirectoryWords().note.owner,
    });
    expect(admin.found[0]?.action?.kind).toBe('hue');
    const tunneled = connectorDirectoryView({ ...data, route: 'whombat' });
    expect(tunneled.families.find((f) => f.maker === 'esphome')?.actions).toEqual([]);
    expect(connectorDirectoryView({ ...data, role: 'member' })).toMatchObject({
      found: [],
      connected: [],
      shortcuts: [],
      families: [],
      canScan: false,
    });
  });
});

describe('equipment and discoveries', () => {
  it('keeps the problem with the right bridge, filters by equipment name and keeps saved disabled targets', () => {
    const data = home([first, second]);
    const broken = { ...saved, name: 'Hue upstairs' };
    const working = {
      ...broken,
      id: first.id,
      name: 'Hue downstairs',
      bridgeId: first.hardwareId,
      address: first.address,
      state: 'reading' as const,
      problem: null,
      devices: 3,
    };
    const disabled = {
      ...working,
      id: 'hue:001788fffe654322',
      name: 'Garage',
      bridgeId: '001788fffe654322',
      address: '10.100.20.85',
      readiness: 'disabled' as const,
      state: 'stopped' as const,
      devices: 0,
    };
    data.directory.connections = [working, broken, disabled];
    const d = connectorDirectoryView(data);
    expect(d.found).toEqual([]);
    expect(d.connected.map((c) => [c.name, c.attention, c.devices])).toEqual([
      ['Hue downstairs', false, 3],
      ['Hue upstairs', true, 1],
      ['Garage', true, 0],
    ]);
    expect(d.connected[1]?.action).toMatchObject({ kind: 'hue', target: { connection: broken.id } });
    expect(d.connected[2]?.status).toBe(connectorDirectoryWords().status.disabled);
    expect(d.browse[0]?.actions[0]?.label).toBe(connectorDirectoryWords().action.anotherBridge);
    expect(connectorDirectoryView(data, { query: 'Hue upstairs' }).connected.map((c) => c.id)).toEqual([
      broken.id,
    ]);
  });

  it('matches a family plus a custom name even when the name omits the maker', () => {
    const data = home([{ ...first, name: 'Downstairs' }]);
    data.directory.connections = [{ ...saved, name: 'Upstairs' }];
    const upper = connectorDirectoryView(data, { query: 'Phillips Hue upstairs' });
    expect(upper.connected.map((c) => c.id)).toEqual([saved.id]);
    expect(upper.found).toEqual([]);
    expect(upper.browse[0]?.evidence).toBe('family');
    const lower = connectorDirectoryView(data, { query: 'Hue downstairs' });
    expect(lower.found.map((f) => f.item.id)).toEqual([first.id]);
    expect(lower.connected).toEqual([]);
    expect(lower.browse[0]?.evidence).toBe('family');
    expect(connectorDirectoryView(data, { query: 'Hue BSB999' }).browse[0]?.evidence).toBe('unverified');
  });

  it('counts a Hue MAC and its full bridge ID once, including a saved legacy bridge', () => {
    const dhcp = {
      ...second,
      id: 'philips-hue:001788654321',
      hardwareId: '001788654321',
      via: 'dhcp' as const,
    };
    for (const sightings of [
      [dhcp, second],
      [second, dhcp],
    ]) {
      const data = home([...sightings, first]);
      expect(connectorDirectoryView(data).found.map((f) => f.item.id)).toEqual([second.id, first.id]);
      for (const bridgeId of [dhcp.hardwareId, second.hardwareId]) {
        data.directory.connections = [{ ...saved, bridgeId }];
        expect(connectorDirectoryView(data).found.map((f) => f.item.id)).toEqual([first.id]);
      }
    }
    const moved = { ...dhcp, address: '10.100.20.99' };
    expect(connectorDirectoryView(home([moved, second])).found.map((f) => f.item)).toEqual([moved]);
    const data = home([moved, second, first]);
    data.directory.pending = [
      {
        family: HUE_FAMILY,
        setup: 'cs_12345678',
        name: moved.name,
        address: moved.address,
        expires: new Date(Date.now() + 60_000).toISOString(),
      },
    ];
    const view = connectorDirectoryView(data);
    expect(view.pending).toHaveLength(1);
    expect(view.found.map((f) => f.item)).toEqual([first]);
  });

  it('uses the bridge ID before its network address and hides repeats, ignored and added rows', () => {
    const data = home([
      first,
      second,
      { ...first, id: 'duplicate' },
      DISCOVERED_HA,
      { ...DISCOVERED_SHELLY, state: 'added' },
      { ...DISCOVERED_KNX, state: 'ignored' },
      { ...DISCOVERED_2_9.heatPump, support: 'none' },
    ]);
    data.directory.connections = [{ ...saved, address: first.address }];
    const d = connectorDirectoryView(data);
    expect(d.found.map((f) => f.item.id)).toEqual([first.id]);
    expect(d.found[0]?.action).toMatchObject({ kind: 'hue', target: { discovery: first.id } });
    expect(d.families[0]?.found).toEqual(d.found);
    expect(connectorDirectoryView(data, { query: '10.100.20.80' }).found[0]?.item).toEqual(first);
  });

  it('sends the right equipment to each form and never guesses a family or grants learning from a brand', () => {
    const { wled, airGradient, heatPump } = DISCOVERED_2_9;
    const items = [
      DISCOVERED_SHELLY,
      DISCOVERED_KNX,
      DISCOVERED_2_8.homewizard,
      { ...first, maker: 'matter' as const, brand: 'matter', id: 'matter:test' },
      { ...first, maker: 'zigbee' as const, brand: 'zigbee', id: 'usb:stick', via: 'usb' as const },
      { ...first, maker: 'p1' as const, brand: 'p1', id: 'usb:p1', via: 'usb' as const },
      wled,
      airGradient,
      heatPump,
    ];
    const view = connectorDirectoryView(home(items));
    expect(view.found.map((f) => f.action?.kind)).toEqual([
      'discovery',
      'knx',
      'discovery',
      'device',
      'discovery',
      'discovery',
      'install',
      'teach',
      undefined,
    ]);
    expect(view.found[1]?.action).toMatchObject({ discovery: DISCOVERED_KNX.id });
    expect(view.found[6]?.family).toBeNull();
    expect(view.found[7]?.action).toMatchObject({ kind: 'teach', item: airGradient });
    expect(view.found[8]?.note).toBe(connectorDirectoryWords().note.unsupported);
    expect(view.families.flatMap((f) => f.actions).some((a) => a.kind === 'teach')).toBe(false);
  });

  it('keeps current forms available when a 2.47 box did not advertise Hue or KNX', () => {
    const data = home([first, DISCOVERED_KNX]);
    data.connectors.setup = { directory: true };
    const d = connectorDirectoryView(data);
    expect(d.found[0]?.action).toMatchObject({ kind: 'device', maker: 'hue', item: first });
    expect(d.found[1]?.action).toMatchObject({ kind: 'discovery', maker: 'knx' });
    expect(d.families[1]?.actions.map((a) => a.kind)).toEqual(['discovery', 'sources']);
  });
});
