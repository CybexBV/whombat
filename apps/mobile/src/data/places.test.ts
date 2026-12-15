import { type ThingSummary, thingHref } from '@whombat/core';
import { HostServer } from '@whombat/core/domain';
import { describe, expect, it } from 'vitest';
import {
  listPlaceOfScreen,
  PLACES,
  placeLabel,
  placeLine,
  placeLists,
  placeOfScreen,
  placeRoute,
  placesThings,
  sheetPlaces,
} from './places';
import { TABS } from './shell';

const thing = (kind: ThingSummary['kind'], id: string, extra: Partial<ThingSummary> = {}): ThingSummary => ({
  id: `${kind}:${id}`,
  kind,
  name: id,
  icon: kind === 'server' ? 'proxmox' : 'home',
  status: 'ok',
  facts: [],
  href: thingHref(kind, id),
  ...extra,
});

describe('Places (phone-shell-final.md)', () => {
  it('keeps the bar’s tabs as the places that are tabs, in the bar’s order', () => {
    const tabs = PLACES.map((p) => placeRoute(p, 'Chat')).flatMap((r) => (r.kind === 'tab' ? [r.tab] : []));
    expect(tabs).toEqual([...TABS]);
  });

  it('marks the place on screen, a tab or a page it opens; Search and Usage are no place of the sheet', () => {
    expect(placeOfScreen('ChatRoom')).toBe('chat');
    expect(placeOfScreen('Spend')).toBeNull();
    expect(placeOfScreen('Search')).toBeNull();
    expect(placeOfScreen('Dashboard')).toBeNull();
    expect(placeOfScreen('ServersPlace')).toBe('servers');
    expect(placeOfScreen('ConnectionsPlace')).toBe('connections');
    expect(placeOfScreen('Thread')).toBeNull();
  });

  it('pushes pages with “‹ …” naming where they were opened; Servers and Connections on their list screens', () => {
    expect(placeRoute('vault', 'Search')).toEqual({
      kind: 'page',
      name: 'Vault',
      params: { back: 'Search' },
    });
    expect(placeRoute('servers', 'Chat')).toEqual({
      kind: 'page',
      name: 'ServersPlace',
      params: { back: 'Chat' },
    });
    expect(placeRoute('connections', 'Inbox')).toEqual({
      kind: 'page',
      name: 'ConnectionsPlace',
      params: { back: 'Inbox' },
    });
    expect(listPlaceOfScreen('ServersPlace')).toBe('servers');
    expect(listPlaceOfScreen('ConnectionsPlace')).toBe('connections');
    expect(listPlaceOfScreen('Connections')).toBeNull();
  });

  it('opens Feedback as a page from Places, only once its room exists', () => {
    expect(placeRoute('feedback', 'Inbox')).toEqual({
      kind: 'page',
      name: 'Feedback',
      params: { back: 'Inbox' },
    });
    expect(placeOfScreen('Feedback')).toBe('feedback');
    expect(sheetPlaces({ servers: false, connections: true })).not.toContain('feedback');
    expect(sheetPlaces({ servers: false, connections: true, feedback: true }).slice(0, 3)).toEqual([
      'chat',
      'feedback',
      'inbox',
    ]);
  });

  it('shows Projects only while it is a tab, after Feedback, and marks its pages as the place', () => {
    expect(sheetPlaces({ servers: false, connections: true })).not.toContain('projects');
    const shown = sheetPlaces({ servers: false, connections: true, feedback: true, projects: true });
    expect(shown.slice(0, 4)).toEqual(['chat', 'feedback', 'projects', 'inbox']);
    expect(placeRoute('projects', 'Chat')).toEqual({ kind: 'tab', tab: 'Projects' });
    for (const screen of [
      'Projects',
      'CodeProject',
      'CodeProjectChat',
      'CodeProjectTile',
      'CodeProjectSettings',
    ])
      expect(placeOfScreen(screen)).toBe('projects');
  });

  it('shows Home only while a Home box is paired, after Automations and before Files, opening its page', () => {
    expect(sheetPlaces({ servers: false, connections: true })).not.toContain('home');
    expect(sheetPlaces({ servers: false, connections: true, home: false })).not.toContain('home');
    const shown = sheetPlaces({ servers: false, connections: true, home: true });
    expect(shown.slice(shown.indexOf('automations'), shown.indexOf('automations') + 3)).toEqual([
      'automations',
      'home',
      'files',
    ]);
    expect(placeRoute('home', 'Chat')).toEqual({ kind: 'page', name: 'Home', params: { back: 'Chat' } });
    for (const screen of ['Home', 'HomeRoom', 'HomeDevice'] as const)
      expect(placeOfScreen(screen)).toBe('home');
    expect(placeLine('home', 'Neo')).toBeTruthy();
  });

  it('opens Finance as a page from Places, only while the phone shows it, before Files', () => {
    expect(placeRoute('finance', 'Inbox')).toEqual({
      kind: 'page',
      name: 'Finance',
      params: { back: 'Inbox' },
    });
    expect(placeOfScreen('Finance')).toBe('finance');
    expect(placeOfScreen('FinanceQuestions')).toBe('finance');
    expect(sheetPlaces({ servers: false, connections: true })).not.toContain('finance');
    const shown = sheetPlaces({ servers: false, connections: true, finance: true });
    expect(shown.indexOf('finance')).toBe(shown.indexOf('files') - 1);
  });

  it('shows Servers in the sheet only when it holds something', () => {
    expect(sheetPlaces({ servers: false, connections: true })).not.toContain('servers');
    const all = sheetPlaces({ servers: true, connections: true });
    expect(all.slice(all.indexOf('inbox'), all.indexOf('automations') + 1)).toEqual([
      'inbox',
      'servers',
      'connections',
      'automations',
    ]);
  });

  it('says a count once, in words, and that something isn’t working only when it is so', () => {
    expect(placeLine('chat', 'Neo')).toContain('Neo');
    expect(placeLabel('chat', 1)).toBe('Chat, 1 unread reply');
    expect(placeLabel('inbox', 3)).toBe('Inbox, 3 things need you');
    expect(placeLabel('inbox', 3, true)).toContain('isn’t working');
    expect(placeLabel('inbox', 0)).toBe('Inbox');
    expect(placeLabel('vault', 4)).toBe('Vault');
  });

  it('gives a shortcut to every server and connection with its logo, parts of a server left out', () => {
    const things = placesThings([
      thing('server', 'pve-02'),
      thing('connection', 'con_ha', { catalogId: 'homeassistant', name: 'Home Assistant' }),
      thing('connection', 'con_pve', { catalogId: 'proxmox', partOf: 'server:pve-02' }),
    ]);
    expect(things.servers.map((t) => t.name)).toEqual(['pve-02']);
    expect(things.servers[0]?.mark).not.toBeNull();
    expect(things.connections.map((t) => t.name)).toEqual(['Home Assistant']);
    expect(things.connections[0]?.mark).not.toBeNull();
    expect(placesThings(undefined)).toEqual({ servers: [], connections: [] });
  });
});

const NOW = Date.parse('2026-11-27T10:00:00.000Z');

const fleetServer = (patch: Partial<HostServer> = {}): HostServer =>
  HostServer.parse({
    id: 'pve-02',
    name: 'pve-02',
    group: '',
    status: 'ok',
    platform: 'proxmox',
    os: 'Proxmox VE 9.2.11',
    cpu: { model: 'AMD Ryzen AI MAX+ PRO 395', cores: 16, threads: 32 },
    uptimeS: 23 * 86_400,
    cpuPct: 10.4,
    memory: { usedPct: 64.4, usedGb: 76, totalGb: 118 },
    storage: { usedPct: 44, usedTb: 0.9, capacityTb: 2 },
    temperature: { maxC: 60, limitC: 85 },
    guests: [{ platform: 'pve', running: 19, total: 22 }],
    agent: { version: '1.0.0', connected: true },
    lastSeen: new Date(NOW - 60_000).toISOString(),
    cpu24h: [5, 7, 9],
    remoteControl: { console: false, power: false },
    ...patch,
  });

describe('the Servers and Connections lists (servers-connections-places.md)', () => {
  const things = [
    thing('server', 'pve-02', { status: 'warn', reason: 'one disk is nearly full' }),
    thing('server', 'pve-01'),
    thing('connection', 'con_ha', { catalogId: 'homeassistant', name: 'Home Assistant', status: 'bad' }),
    thing('connection', 'feedback', { catalogId: 'feedback', icon: 'feedback', name: 'Website feedback' }),
    thing('connection', 'con_old', {
      catalogId: 'imap',
      icon: 'imap',
      name: 'Email',
      href: '/settings?tab=connections&connection=imap',
    }),
  ];
  const fleet = [
    fleetServer({ id: 'pve-01', name: 'pve-01' }),
    fleetServer({ id: 'pve-02', name: 'pve-02', status: 'warn' }),
  ];

  it('lists the fleet’s servers worst first and the connections, each opening its page', () => {
    const lists = placeLists({ things, fleet, hosts: true, tiles: null, now: NOW, timeZone: 'UTC' });
    expect(lists.servers.map((r) => r.id)).toEqual(['server:pve-02', 'server:pve-01']);
    expect(lists.servers[0]?.line).toBe('One disk is nearly full');
    expect(lists.servers[1]?.figure).toMatch(/^10/);
    expect(lists.connections.map((r) => r.id)).toEqual([
      'connection:con_ha',
      'connection:feedback',
      'connection:con_old',
    ]);
    expect(lists.connections.map((r) => r.opens)).toEqual([
      null,
      null,
      '/settings?tab=connections&connection=imap',
    ]);
    // Website feedback draws its bubble where it has no logo.
    expect(lists.connections[1]?.phoneGlyph).toBe('message');
  });

  it('marks each place with the worst of what it holds', () => {
    const lists = placeLists({ things, fleet, hosts: true, tiles: null, now: NOW, timeZone: 'UTC' });
    expect(lists.tone).toEqual({ servers: 'warn', connections: 'bad' });
    const fine = placeLists({
      things: [thing('server', 'pve-01')],
      fleet: null,
      hosts: false,
      tiles: null,
      now: NOW,
      timeZone: 'UTC',
    });
    expect(fine.tone).toEqual({ servers: null, connections: null });
  });

  it('shows Servers with a server or the hosts service, Connections always (where the first one is added)', () => {
    const none = placeLists({
      things: [],
      fleet: null,
      hosts: false,
      tiles: null,
      now: NOW,
      timeZone: 'UTC',
    });
    expect(none.shown).toEqual({ servers: false, connections: true });
    const hosts = placeLists({ things: [], fleet: [], hosts: true, tiles: null, now: NOW, timeZone: 'UTC' });
    expect(hosts.shown).toEqual({ servers: true, connections: true });
    const one = placeLists({
      things: [thing('connection', 'con_ha', { catalogId: 'homeassistant', name: 'Home Assistant' })],
      fleet: null,
      hosts: false,
      tiles: null,
      now: NOW,
      timeZone: 'UTC',
    });
    expect(one.shown).toEqual({ servers: false, connections: true });
  });
});
