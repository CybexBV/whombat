import {
  type ConnectorConnection,
  type ConnectorFamily,
  type ConnectorsDirectoryOutput,
  DiscoveredDevice,
  type DiscoveryList,
  type HomeRole,
} from '@whombat/home-api/v2';
import { describe, expect, it } from 'vitest';
import { connectorAdd } from './connectorAdd';
import {
  type ConnectorDirectoryData,
  connectorDirectoryIntents,
  connectorDirectoryView,
  connectorPublicName,
} from './connectorDirectory';
import { connectorFromWhombat, connectorPage, connectorQuestions } from './connectorPage';
import { connectorStartAt } from './connectorStart';
import { homeBrandLabel } from './discovery';
import { BOX_FAMILIES as SAID } from './fakeConnectorFamilies';
import older from './fixtures/homeApi261.json';

/** The list comes from a box whose own Link is off. Here it is on, unless a test is about that. */
const BOX_FAMILIES = SAID.map(
  (f): ConnectorFamily => (f.byAddress ? { ...f, byAddress: { ...f.byAddress, state: 'download' } } : f),
);
const items = older.discovery.items.map((item) => DiscoveredDevice.parse(item));
const LIMITS = [
  'unifi_protect',
  'frigate',
  'heos',
  'avr_ip',
  'pjlink',
  'home_screen',
  'mqtt',
  'esphome',
] as const;
interface Home {
  minor?: number;
  families?: readonly ConnectorFamily[];
  items?: DiscoveredDevice[];
  connections?: ConnectorConnection[];
  pending?: ConnectorsDirectoryOutput['pending'];
  role?: HomeRole;
  discovery?: Partial<DiscoveryList>;
}
/** A home on a 2.61 box, as the owner sees it, unless told otherwise. */
function home(given: Home = {}): ConnectorDirectoryData {
  const { minor = 61, role = 'owner' } = given;
  const families = given.families ?? (older.families as unknown as ConnectorFamily[]);
  return {
    api: { major: 2, minor },
    role,
    route: 'home_network',
    connectors: {
      connectors: [],
      code: { max: 4, used: 0 },
      setup: { directory: true, hue: true, knx: true, connections: true, address: true },
    } as unknown as ConnectorDirectoryData['connectors'],
    directory: {
      families: [...families],
      connections: given.connections ?? [],
      pending: given.pending ?? [],
    },
    discovery: {
      scanning: false,
      lastScanAt: '2026-12-23T07:57:00+01:00',
      shellyPushUrl: null,
      items: given.items ?? items,
      ...given.discovery,
    },
    connections: {
      revision: 1,
      limits: LIMITS.map((family) => ({ family, used: 0, max: 8 })),
      connections: [],
      next: null,
      room: 60,
      older: [],
    } as unknown as ConnectorDirectoryData['connections'],
  };
}
const now = new Date('2026-12-23T08:00:00+01:00');
function page(family: string, given?: Home, known?: Parameters<typeof connectorPage>[0]['known']) {
  const view = connectorDirectoryView(home(given), { now: now.getTime() });
  const made = connectorPage({ view, family, known, now, timeZone: 'Europe/Amsterdam' });
  if (!made) throw new Error(`No ${family}`);
  return made;
}
const saved = (family: string, address: string | null, id = `${family}:1`): ConnectorConnection => ({
  id,
  family,
  name: 'Linden Lane',
  address,
  bridgeId: null,
  readiness: 'ready',
  state: 'reading',
  problem: null,
  lastAt: null,
  devices: 3,
  deviceIds: [],
});

describe('a connector’s page', () => {
  it('asks about UniFi equipment instead of saying it found a recorder, and takes its address', () => {
    const protect = page('c-unifi-protect');
    expect(protect).toMatchObject({ next: 'maybe', helpFound: 'maker', logo: { marks: ['unifi_protect'] } });
    expect(protect.found).toEqual([]);
    expect(protect.maybe.length).toBeGreaterThan(0);
    expect(protect.maybe[0]?.action).toMatchObject({ kind: 'connection', family: 'unifi_protect' });
    // With several of one maker around, only the address says which is which.
    for (const row of protect.maybe) expect(row.detail).toBe(row.source.item.address);
    expect(protect.text).toBe(protect.story?.ask?.text);
    expect(protect.start).toMatchObject({ how: 'address', look: true, why: null });
    expect(connectorStartAt(protect.start, '192.168.20.10')).toMatchObject({
      kind: 'connection',
      family: 'unifi_protect',
      target: { address: '192.168.20.10' },
    });
  });

  it('says plainly that it isn’t there, what Home did see and which networks it hears', () => {
    const nothing = page('c-unifi-protect', {
      minor: 62,
      families: BOX_FAMILIES,
      discovery: { networks: ['10.0.0.0/24'] },
    });
    expect(nothing).toMatchObject({ next: 'missing', helpFound: 'none', networks: ['10.0.0.0/24'] });
    expect(nothing.title).toBe(nothing.story?.missing);
    for (const fact of ['07:57', String(items.length), '10.0.0.0/24']) expect(nothing.text).toContain(fact);
    expect(nothing.heard.brands).toContain('Sonos');
    const never = page('c-unifi-protect', { items: [], discovery: { lastScanAt: null } });
    expect(never).toMatchObject({ next: 'missing', helpFound: null });
    expect(never.text).not.toMatch(/\d\d:\d\d/);
  });

  describe('a UniFi camera here and its recorder elsewhere', () => {
    // As a real home answered: a camera, an access point, and a router Home knows by its network card.
    const [card] = items.filter((i) => i.brand === 'network' && /ubiquiti/i.test(i.model ?? ''));
    const unifi = (id: string, model: string, address: string, via: DiscoveredDevice['via'] = 'ssdp') =>
      ({
        ...(card as DiscoveredDevice),
        id: `unifi:${id}`,
        brand: 'unifi',
        name: `Garden ${model}`,
        model,
        address,
        via,
        hardwareId: id,
        family: 'c-unifi-protect',
        fit: 'maybe',
      }) satisfies DiscoveredDevice;
    const camera = unifi('02005e0000a1', 'UVC G5 Pro', '10.100.20.83');
    const others = [
      unifi('02005e0000a2', 'UFP-UAP-B', '10.100.20.84'),
      unifi('02005e0000a3', 'UniFi', '10.100.20.1', 'dhcp'),
    ];
    const at = (...found: DiscoveredDevice[]): Home => ({ minor: 62, families: BOX_FAMILIES, items: found });

    it('asks for the recorder’s address, and offers no router, access point or camera as one', () => {
      const made = page('c-unifi-protect', at(camera, ...others));
      expect(made).toMatchObject({ next: 'missing', maybe: [], found: [], helpFound: 'maker' });
      expect([made.title, made.text]).toEqual([made.story?.camera?.title, made.story?.camera?.text]);
      expect(made.start).toMatchObject({ how: 'address', look: true });
      // The same on a box that names no connector.
      const { family: _f, fit: _t, ...older } = camera;
      expect(page('c-unifi-protect', { items: [older] })).toMatchObject({
        next: 'missing',
        title: made.title,
      });
    });

    it('still asks about one that says it is a console, and finds the recorder when it does', () => {
      const console_ = unifi('02005e0000a4', 'Dream Machine Pro', '10.100.20.2');
      const asks = page('c-unifi-protect', at(camera, ...others, console_));
      expect(asks.next).toBe('maybe');
      expect(asks.maybe.map((r) => r.name)).toEqual(expect.arrayContaining([console_.name]));
      expect(asks.maybe.map((r) => r.source.item.model)).not.toContain('UFP-UAP-B');
      expect(page('c-unifi-protect', at(camera, { ...console_, fit: 'is' }))).toMatchObject({
        next: 'found',
      });
    });

    it('says nothing of it without a camera, or once theirs is connected', () => {
      expect(page('c-unifi-protect', at(...others))).toMatchObject({ next: 'maybe', maybe: [{}] });
      expect(page('c-unifi-protect', at(others[0] as DiscoveredDevice))).toMatchObject({ next: 'missing' });
      expect(page('c-unifi-protect', at(others[0] as DiscoveredDevice)).title).not.toBe(
        page('c-unifi-protect').story?.camera?.title,
      );
      const connections = [saved('c-unifi-protect', '10.100.20.250')];
      expect(page('c-unifi-protect', { ...at(camera), connections })).toMatchObject({ next: 'connected' });
    });

    it('is a card of its own on Add a device', () => {
      const view = connectorDirectoryView(home(at(camera, ...others)), { now: now.getTime() });
      const [one, ...rest] = connectorAdd({ view }).found;
      expect(rest).toEqual([]);
      expect(one).toMatchObject({
        family: 'c-unifi-protect',
        fit: 'maybe',
        action: null,
        text: page('c-unifi-protect').story?.camera?.title,
      });
    });
  });

  it('puts a half finished setup, then what is connected, before anything found', () => {
    const bridge = items.find((i) => i.brand === 'philips-hue') as DiscoveredDevice;
    const pending = [
      {
        setup: 'cs_12345678',
        family: 'c-philips-hue' as const,
        name: 'Upstairs',
        address: '10.100.20.200',
        expires: new Date(now.getTime() + 60_000).toISOString(),
      },
    ];
    const connections = [{ ...saved('c-philips-hue', '10.100.20.201'), bridgeId: '001788fffe000001' }];
    expect(page('c-philips-hue')).toMatchObject({ next: 'found' });
    expect(page('c-philips-hue').found.map((r) => r.source.item.brand)).toEqual([bridge.brand, bridge.brand]);
    expect(page('c-philips-hue', { connections })).toMatchObject({ next: 'connected', before: null });
    const half = page('c-philips-hue', { connections, pending });
    expect(half.next).toBe('half');
    expect(half.pending[0]).toMatchObject({ name: 'Upstairs', action: { kind: 'resume' } });
    expect(half.connected).toHaveLength(1);
  });

  it('offers what the person’s Whombat knows before looking for it', () => {
    const known = [{ id: 'k1', name: 'Linden Lane recorder', detail: 'UNVR Pro' }];
    expect(page('c-unifi-protect', {}, known)).toMatchObject({
      next: 'known',
      helpFound: 'whombat',
      known: [{ key: 'k1', name: 'Linden Lane recorder', detail: 'UNVR Pro' }],
    });
  });

  it('does not ask again once theirs is connected, nor shows a connected one as found', () => {
    const connections = [saved('c-unifi-protect', '10.100.20.250', 'co_aaaaaaaaaaaaaaaa')];
    expect(page('c-unifi-protect', { connections })).toMatchObject({ next: 'connected', maybe: [] });
    const gx = items.find((i) => i.brand === 'victron-gx') as DiscoveredDevice;
    expect(page('c-victron').found.map((r) => r.key)).toEqual([gx.id]);
    expect(page('c-victron', { connections: [saved('c-victron', gx.address)] }).found).toEqual([]);
  });

  it('shows only a chip about real equipment that the box itself knows about', () => {
    const chips = (minor: number, families: readonly ConnectorFamily[], id: string) =>
      page(id, { minor, families }).chips.map((c) => c.key);
    expect(chips(62, BOX_FAMILIES, 'c-unifi-protect')).toEqual(['home', 'reads', 'untried']);
    // Connected here: this home has tried it.
    const connections = [saved('c-unifi-protect', '10.100.20.10')];
    const connected = page('c-unifi-protect', { minor: 62, families: BOX_FAMILIES, connections });
    expect(connected.chips.map((c) => c.key)).toEqual(['home', 'reads']);
    expect(chips(62, BOX_FAMILIES, 'c-knx')).toEqual(['home', 'both']);
    expect(chips(62, BOX_FAMILIES, 'c-solaredge')).toEqual(['home', 'both', 'download', 'untried']);
    expect(chips(61, older.families as unknown as ConnectorFamily[], 'c-unifi-protect')).toEqual([
      'home',
      'reads',
    ]);
  });

  it('always has a next step or says why not', () => {
    for (const role of ['owner', 'admin'] as const)
      for (const family of BOX_FAMILIES) {
        const { start, next, text } = page(family.id, { minor: 62, families: BOX_FAMILIES, items: [], role });
        const forward = start.action || start.look;
        expect(forward || start.why, `${role} ${family.id}`).toBeTruthy();
        if (next === 'blocked') expect(text, family.id).toBeTruthy();
      }
    expect(page('c-unifi-protect', { role: 'admin', items: [] })).toMatchObject({ next: 'blocked' });
  });

  it('sends the owner to Link first where a download needs it, and tells an admin whom to ask', () => {
    const solar = (role: HomeRole) => page('c-solaredge', { minor: 62, families: SAID, items: [], role });
    expect(solar('owner')).toMatchObject({ next: 'start', start: { how: 'link', action: { kind: 'link' } } });
    expect(solar('owner').text).toBe(solar('owner').start.why);
    expect(solar('admin')).toMatchObject({ next: 'blocked', start: { how: 'none', action: null } });
    expect(solar('admin').text).toBeTruthy();
  });

  it('gives each kind of setup its own start', () => {
    const how = Object.fromEntries(
      BOX_FAMILIES.map((f) => [f.id, page(f.id, { minor: 62, families: BOX_FAMILIES, items: [] }).start.how]),
    );
    expect(how).toEqual({
      'c-knx': 'project',
      'c-shelly': 'address',
      'c-victron': 'address',
      'c-menerga': 'address',
      'c-victron-charger': 'address',
      'c-zigbee': 'stick',
      'c-philips-hue': 'button',
      'c-matter': 'code',
      'c-homewizard': 'address',
      'c-p1': 'cable',
      mqtt: 'address',
      esphome: 'address',
      'c-unifi-protect': 'address',
      'c-frigate': 'address',
      'c-heos': 'address',
      'c-av-receiver': 'address',
      'c-pjlink': 'address',
      'c-home-screen': 'pick',
      'c-nibe-s-series': 'address',
      'c-nibe-modbus-40': 'address',
      'c-solaredge': 'address',
      'c-orcon': 'address',
      'c-motion-blinds': 'address',
    });
  });

  it.each(['en', 'nl'])('prints no raw key on any page (%s)', (locale) => {
    const unknown = {
      ...(BOX_FAMILIES[0] as ConnectorFamily),
      id: 'c-pool-pump',
      maker: 'connector' as const,
      title: 'Pool pump',
      brand: 'pool-pump',
      origin: 'catalog' as const,
      reads: ['hot-water-boost', 'filter-left', 'flux-capacitor'],
      controls: ['power_on'],
      setup: ['connectors.install' as const],
    };
    const families = [...BOX_FAMILIES, unknown];
    const keys = new Set(
      families.flatMap((f) => [...(f.reads ?? []), ...(f.controls ?? []), ...f.limits, ...f.requires]),
    );
    const raw = [...keys].filter((key) => /[-_]/.test(key));
    const view = connectorDirectoryView(home({ minor: 62, families }), { locale, now: now.getTime() });
    for (const { id } of families) {
      const made = connectorPage({ view, family: id, locale, now });
      if (!made) throw new Error(id);
      const { found: _f, maybe: _m, start: _s, family: _id, logo: _l, ...words } = made;
      const shown = JSON.stringify([words, connectorQuestions(made, 'find', locale)]);
      expect(
        raw.filter((key) => shown.includes(key)),
        id,
      ).toEqual([]);
      expect(made.line, id).toBeTruthy();
      expect(made.gets.length, id).toBeGreaterThan(0);
    }
    expect(JSON.stringify(connectorPage({ view, family: 'c-pool-pump', locale }))).not.toContain('flux');
  });
});

describe('what the assistant hears', () => {
  const view = connectorDirectoryView(home({ minor: 62, families: BOX_FAMILIES }));
  it('is every connector’s public name, never “Built in” or “Signed download”', () => {
    const names = Object.fromEntries(view.families.map((f) => [f.id, connectorPublicName(f, 'nl')]));
    expect(names).toMatchObject({
      'c-unifi-protect': 'UniFi Protect',
      'c-solaredge': 'SolarEdge inverter',
      'c-nibe-modbus-40': 'NIBE with MODBUS 40',
      'c-victron-charger': 'Car charger',
      'c-home-screen': 'Screen or TV on a switch',
    });
    expect(Object.values(names).filter((name) => /built in|download|ingebouwd/i.test(name))).toEqual([]);
    const own = { id: 'c-my-thing', origin: 'this_home' as const, family: null };
    expect(
      connectorPublicName({ ...own, family: { title: 'Anna’s lamp' } as ConnectorFamily }),
    ).not.toContain('Anna');
  });

  it('is offered to help start every connector that has a start', () => {
    const without = view.families
      .filter((f) => !connectorDirectoryIntents(f).includes('start'))
      .map((f) => f.id);
    expect(without).toEqual([]);
  });
});

describe('Add a device', () => {
  const add = (given?: Home, options = {}) =>
    connectorAdd({ view: connectorDirectoryView(home(given), { now: now.getTime(), ...options }) });

  it('groups what an older box found by connector, and asks where it only knows the maker', () => {
    const { found, lead, title } = add();
    expect(title && lead).toBeTruthy();
    expect(found.map((c) => [c.family, c.count, c.fit])).toEqual([
      ['esphome', 3, 'is'],
      ['c-homewizard', 2, 'is'],
      ['c-av-receiver', 1, 'is'],
      ['c-matter', 1, 'is'],
      ['c-victron', 1, 'is'],
      ['c-philips-hue', 2, 'is'],
      ['c-unifi-protect', 1, 'maybe'],
      ['c-solaredge', 1, 'maybe'],
    ]);
    const by = Object.fromEntries(found.map((c) => [c.family, c]));
    expect(by['c-homewizard']?.addAll).toHaveLength(2);
    expect(by['c-av-receiver']).toMatchObject({
      action: {
        kind: 'connection',
        family: 'avr_ip',
        target: { address: by['c-av-receiver']?.items[0]?.item.address },
      },
    });
    expect(by['c-av-receiver']?.text).toContain('Marantz AV8805');
    expect(by['c-victron']?.action).toMatchObject({ kind: 'discovery', maker: 'victron', item: null });
    expect(by['c-victron']?.action).toHaveProperty('address');
    expect(by['c-unifi-protect']).toMatchObject({ action: null, text: expect.stringContaining('?') });
    expect(by.esphome).toMatchObject({ action: null, text: '3 devices' });
  });

  it('folds what Home could learn and what doesn’t work yet, counted by brand', () => {
    const { learn, notYet } = add();
    expect(learn).toMatchObject({ count: 7, title: expect.stringContaining('7') });
    expect(notYet).toMatchObject({ count: 3, title: expect.stringContaining('3') });
    for (const brand of ['Apple TV', 'Sonos', 'Google Cast']) expect(learn?.text).toContain(brand);
    // A connector reads these, so nobody is asked to teach them.
    expect(`${learn?.text}${notYet?.text}`).not.toMatch(/ESPHome|Marantz|Victron|UniFi/);
    expect(add({ items: [] })).toMatchObject({ found: [], learn: null, notYet: null });
  });

  it('lists every connector once by category, with its logo and a line, and finds them by search', () => {
    const { tiles, groups } = add();
    expect(tiles).toHaveLength(older.families.length);
    expect(groups.flatMap((g) => g.tiles)).toHaveLength(tiles.length);
    expect(groups.find((g) => g.category === 'climate')?.tiles.map((t) => t.family)).toEqual([
      'c-menerga',
      'c-nibe-s-series',
      'c-nibe-modbus-40',
      'c-orcon',
    ]);
    expect(tiles.every((t) => t.line && (t.logo.marks.length || t.logo.icon))).toBe(true);
    expect(add({}, { query: 'warmtepomp' }).tiles.map((t) => t.family)).toContain('c-nibe-s-series');
    expect(add({ items: [] }, { query: 'zzzz' }).empty).toBeTruthy();
  });

  it('stops asking about UniFi cameras once there are some', () => {
    const connections = [saved('c-unifi-protect', '10.100.20.250', 'co_aaaaaaaaaaaaaaaa')];
    expect(add({ connections }).found.map((c) => c.family)).not.toContain('c-unifi-protect');
  });
});

it('says which connectors a person’s Whombat could bring along, and only on a box that takes them', () => {
  const now = { major: 2, minor: 62 };
  expect(
    SAID.filter((f) => connectorFromWhombat(f.id, now))
      .map((f) => f.id)
      .sort(),
  ).toEqual(['c-frigate', 'c-unifi-protect', 'c-victron', 'c-victron-charger', 'esphome'].sort());
  expect(connectorFromWhombat('c-unifi-protect', { major: 2, minor: 61 })).toBe(false);
  expect(connectorFromWhombat('c-unifi-protect', null)).toBe(false);
});

describe('what a real box and a newer one can send', () => {
  const heard = (more: Partial<DiscoveredDevice>): DiscoveredDevice => ({
    ...(items[0] as DiscoveredDevice),
    category: 'unsupported',
    maker: null,
    brand: 'solaredge',
    model: 'SolarEdge Technologies',
    address: '10.100.20.65',
    port: null,
    hardwareId: '002702aabbcc',
    state: 'new',
    needs: null,
    existingDevice: null,
    support: 'ready',
    family: 'c-solaredge',
    ...more,
  });

  it('believes what a device said itself over what its network card says, whichever was heard last', () => {
    const card = heard({ id: 'dhcp:002702aabbcc', name: 'Inverter', via: 'dhcp', fit: 'maybe' });
    const said = heard({ id: 'mdns:002702aabbcc', name: 'SolarEdge SE10K', via: 'mdns', fit: 'is' });
    for (const both of [
      [card, said],
      [said, card],
    ]) {
      const view = connectorDirectoryView(home({ minor: 62, families: BOX_FAMILIES, items: both }));
      expect(connectorPage({ view, family: 'c-solaredge' })).toMatchObject({
        next: 'found',
        found: [{ name: 'SolarEdge SE10K' }],
        maybe: [],
      });
      expect(connectorAdd({ view }).found).toMatchObject([{ family: 'c-solaredge', fit: 'is', count: 1 }]);
    }
  });

  it('leaves out what this app has no words for yet', () => {
    const later: ConnectorFamily = {
      ...(BOX_FAMILIES[0] as ConnectorFamily),
      id: 'c-later',
      maker: 'connector',
      title: 'Zehnder / Q450 2027',
      brand: 'zehnder',
      origin: 'catalog',
      installed: false,
      setup: ['connectors.install'],
      requires: ['something_new' as never, 'matching_device'],
      limits: ['another_new' as never, 'action_permissions'],
    };
    const view = connectorDirectoryView(home({ minor: 62, families: [...BOX_FAMILIES, later] }));
    const family = view.families.find((f) => f.id === 'c-later');
    if (!family) throw new Error('not there');
    expect(family.requires).toHaveLength(1);
    expect(connectorPage({ view, family: 'c-later' })?.know).toHaveLength(1);
    expect([...family.requires, ...family.limits].every((line) => typeof line === 'string')).toBe(true);
    // The assistant hears its public name, without what a label can’t have: a year could be a code.
    expect(connectorPublicName(family)).toBe('Zehnder Q450');
  });

  it('says in the person’s language what is no maker’s name', () => {
    const odd = heard({
      id: 'x:1',
      brand: 'foo_bar',
      hardwareId: null,
      family: undefined,
      support: 'not_yet',
    });
    const view = connectorDirectoryView(home({ minor: 62, families: BOX_FAMILIES, items: [odd] }));
    expect(connectorAdd({ view, locale: 'nl' }).notYet?.text).toContain('Foo Bar');
    expect(homeBrandLabel('denonavr', null, 'nl')).toBe('Denon en Marantz');
    expect(homeBrandLabel('network', null, 'nl')).toBe('Netwerkapparaat');
  });
});
