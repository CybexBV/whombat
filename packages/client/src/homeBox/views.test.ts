import { describe, expect, it } from 'vitest';
import {
  buildCompare,
  buildDevicePage,
  buildDevicesList,
  buildEnergy,
  buildHistory,
  buildOverview,
  buildRoomPage,
  buildSettings,
  createFakeHomeState,
} from './fakeHome';
import type { DevicePage, History, Overview, RoomPage } from './index';
import {
  homeBoxChannelChoice,
  homeBoxSettingsRows,
  homeChartDay,
  homeChartScale,
  homeCompareView,
  homeDevicePageView,
  homeDevicesView,
  homeDeviceValue,
  homeEnergyView,
  homeFloorsView,
  homeHeaderView,
  homeList,
  homeNoRoomView,
  homeRoomPageView,
  homeRoomPreviewView,
  homeSince,
  homeTabsView,
  homeWhereFrom,
  overviewTiles,
  roomFactView,
} from './views';

const NOW = new Date('2026-12-12T14:32:00+01:00');
const TZ = 'Europe/Amsterdam';
const EN = { locale: 'en-GB', now: NOW, timeZone: TZ };
const NL = { locale: 'nl-NL', now: NOW, timeZone: TZ };

const state = () => createFakeHomeState(() => NOW);
const ok = <T>(answer: T): Exclude<T, { code: string }> => {
  if (answer && typeof answer === 'object' && 'code' in answer) throw new Error(String(answer.code));
  return answer as Exclude<T, { code: string }>;
};

describe('a list in words', () => {
  it('still joins where the engine has no list format (the iPhone app’s)', () => {
    const real = Intl.ListFormat;
    try {
      (Intl as { ListFormat?: unknown }).ListFormat = undefined;
      expect(homeList(['Kitchen', 'Hall', 'Garage'], 'en')).toMatch(/Kitchen.*Hall.*Garage/);
    } finally {
      (Intl as { ListFormat?: unknown }).ListFormat = real;
    }
  });
});

describe('the header and the tabs', () => {
  it('says the Home box is live, or since when it can’t be reached', () => {
    const box = {
      paired: true as const,
      homeBox: { name: 'Home box', fingerprint: 'a'.repeat(64), version: '0.1.0', api: '1.0' },
      pairedAt: '2026-12-09T10:00:00+01:00',
      pairedBy: 'Mara Okafor',
      link: { state: 'connected' as const, since: '2026-12-12T09:00:00+01:00' },
      mode: 'watching' as const,
    };
    const live = homeHeaderView(box as never, { devices: 145, values: 312 }, EN);
    expect(live.tone).toBe('ok');
    expect(live.counts).toContain('145');
    expect(live.counts).toContain('312');
    const away = homeHeaderView(
      { ...box, link: { state: 'unreachable', since: '2026-12-12T14:20:00+01:00' } } as never,
      null,
      EN,
    );
    expect(away.tone).toBe('warn');
    expect(away.live).toContain('14:20');
    expect(away.counts).toBeNull();
    // While the session is still being set up, not reaching the Home box isn't news yet.
    const setting = homeHeaderView(
      { ...box, link: { state: 'unreachable', since: '2026-12-12T14:20:00+01:00' } } as never,
      null,
      EN,
      true,
    );
    expect(setting.tone).toBe('wait');
    expect(setting.state).not.toBe(away.state);
    expect(setting.live).toContain('14:20');
  });

  it('shows Compare with today’s count while the check runs, and leaves it out once it has ended', () => {
    const running = homeTabsView({ compare: { toExplain: 3 } }, EN);
    expect(running.map((t) => t.id)).toEqual(['rooms', 'devices', 'energy', 'compare']);
    expect(running.find((t) => t.id === 'compare')?.count).toBe(3);
    expect(running.find((t) => t.id === 'rooms')?.count).toBeNull();
    expect(homeTabsView({ compare: null }, EN).map((t) => t.id)).not.toContain('compare');
    // Before the overview is read, Compare stays (without a count) rather than jumping in later.
    expect(homeTabsView(undefined, EN).map((t) => t.id)).toContain('compare');
  });
});

describe('Rooms', () => {
  const overview = (): Overview => buildOverview(state());

  it('draws five tiles, each opening what explains it', () => {
    const tiles = overviewTiles(overview(), EN);
    expect(tiles.map((t) => t.id)).toEqual(['lights', 'open', 'using', 'battery', 'outside']);
    const using = tiles.find((t) => t.id === 'using');
    expect(using?.figure.unit).toBe('kW');
    expect(using?.to).toEqual({ kind: 'tab', tab: 'energy' });
    expect(tiles.find((t) => t.id === 'outside')?.to?.kind).toBe('room');
    // One window open opens that window's page.
    const open = tiles.find((t) => t.id === 'open');
    expect(open?.to?.kind).toBe('device');
  });

  it('leaves out a tile the home has nothing for', () => {
    const o = overview();
    const tiles = overviewTiles({ ...o, tiles: { ...o.tiles, battery: null, outside: null } }, EN);
    expect(tiles.map((t) => t.id)).toEqual(['lights', 'open', 'using']);
  });

  it('writes a room’s facts: lights on lit, blinds as a share, a difference in amber', () => {
    expect(roomFactView({ fact: 'lights', on: 3, of: 6 }, EN)).toMatchObject({ tone: 'on', icon: 'lights' });
    expect(roomFactView({ fact: 'lights', on: 0, of: 6 }, EN).tone).toBeNull();
    expect(roomFactView({ fact: 'blinds', closed: 30 }, EN).text).toContain('30 %');
    expect(roomFactView({ fact: 'blinds', closed: 30 }, NL).text).toContain('30 %');
    const gate = roomFactView(
      {
        fact: 'stands_out',
        device: 'gate',
        value: 'gate.open',
        name: 'Gate',
        reading: { kind: 'open', open: false },
        since: null,
        compare: 'differs',
      },
      EN,
    );
    expect(gate.tone).toBe('warn');
    expect(gate.text).toContain('Gate');
  });

  it('lists each floor’s rooms, and the devices without a room by maker and kind', () => {
    const o = overview();
    const floors = homeFloorsView(o, EN);
    expect(floors.length).toBeGreaterThan(0);
    expect(floors.every((f) => f.rooms.length > 0)).toBe(true);
    const kitchen = floors.flatMap((f) => f.rooms).find((r) => r.id === 'kitchen');
    expect(kitchen?.temperature).toContain('°C');
    const noRoom = homeNoRoomView(o, EN);
    expect(noRoom?.line).toContain('KNX');
    expect(homeNoRoomView({ noRoom: { devices: 0, kinds: [] } }, EN)).toBeNull();
  });
});

describe('a room and its devices', () => {
  it('previews only the selected room’s figures, without controls or a cached all-clear', () => {
    const room = {
      id: 'guest',
      name: 'Bedroom',
      floor: 'up',
      devices: 4,
      outside: false,
      temperature: 0,
      facts: [
        { fact: 'lights', on: 0, of: 2 },
        {
          fact: 'stands_out',
          device: 'gate',
          value: 'gate.open',
          name: 'Gate',
          reading: { kind: 'open', open: false },
          since: null,
          compare: 'matches',
        },
      ],
    } satisfies RoomPage['room'];
    const overview = {
      floors: [
        { id: 'down', name: 'Downstairs', rooms: [{ ...room, floor: 'down', id: 'other', temperature: 20 }] },
        { id: 'up', name: 'Upstairs', rooms: [room] },
      ],
    };
    expect(homeRoomPreviewView(undefined, 'guest', EN)).toBeNull();
    expect(homeRoomPreviewView(overview, 'missing', EN)).toBeNull();
    const preview = homeRoomPreviewView(overview, 'guest', NL);
    expect(preview).toMatchObject({ name: 'Bedroom', floor: 'Upstairs', art: 'bedroom' });
    expect(preview?.tiles.map((t) => [t.id, t.figure.value, t.to])).toEqual([
      ['temperature', '0,0', null],
      ['lights', '0', null],
    ]);
    expect(preview?.tiles[1]?.after).toContain('2');
    expect(preview).not.toHaveProperty('cards');
  });

  it('puts Lights and Blinds in the first column, the rest in the second', () => {
    const page: RoomPage = ok(buildRoomPage(state(), 'kitchen'));
    const view = homeRoomPageView(page, EN);
    expect(view.columns[0].map((g) => g.group)).toEqual(['lights', 'blinds']);
    expect(view.columns[1].map((g) => g.group)).toEqual(expect.arrayContaining(['climate', 'power']));
    expect(view.columns[0][0]?.lit).toBe(true);
    expect(view.tiles.map((t) => t.id)).toContain('temperature');
  });

  it('says what a device is now: a dimmed light, a light off, a blind’s position', () => {
    const value = (id: string, reading: object) => ({
      id,
      name: id,
      reading: reading as never,
      since: null,
      compare: 'matches' as const,
    });
    const dimmed = homeDeviceValue(
      {
        kind: 'light',
        main: value('on', { kind: 'on', on: true }),
        more: [value('level', { kind: 'number', value: 80, unit: '%' })],
      },
      EN,
    );
    expect(dimmed.value).toContain('80 %');
    expect(dimmed.off).toBe(false);
    const off = homeDeviceValue(
      { kind: 'light', main: value('on', { kind: 'on', on: false }), more: [] },
      EN,
    );
    expect(off.off).toBe(true);
    const blind = homeDeviceValue(
      { kind: 'blind', main: value('pos', { kind: 'number', value: 30, unit: '%' }), more: [] },
      EN,
    );
    expect(blind.value).toContain('30 %');
    expect(
      homeDeviceValue(
        { kind: 'blind', main: value('pos', { kind: 'number', value: 0, unit: '%' }), more: [] },
        EN,
      ).value,
    ).toBe(
      homeDeviceValue({ kind: 'contact', main: value('c', { kind: 'open', open: true }), more: [] }, EN)
        .value,
    );
  });

  it('says where a device is read from: a KNX address, a Shelly’s model, the maker for Modbus', () => {
    expect(homeWhereFrom({ maker: 'knx', where: '1/1/4' }, 'en-GB')).toBe('KNX 1/1/4');
    expect(homeWhereFrom({ maker: 'shelly', where: 'Shelly Plug S' }, 'en-GB')).toBe('Shelly Plug S');
    expect(homeWhereFrom({ maker: 'victron', where: '10.100.0.112' }, 'en-GB')).toBe('Victron');
  });
});

describe('Devices', () => {
  it('counts every maker’s chip and presses the one chosen', () => {
    const s = state();
    const all = buildDevicesList(s, { limit: 200 });
    const view = homeDevicesView(all, { kind: 'all' }, 312, EN);
    expect(view.chips[0]).toMatchObject({ id: 'all', pressed: true });
    expect(view.chips.at(-1)).toMatchObject({ id: 'differs', warn: true, pressed: false });
    expect(view.chips.map((c) => c.id)).toContain('knx');
    expect(view.rows).toHaveLength(all.rows.length);
    expect(view.values).toContain('312');
    // The Victron GX and the car charger open Energy, where their values are; every other device its own page.
    const opens = (maker: string) =>
      view.rows.filter((_, i) => all.rows[i]?.maker === maker).map((r) => r.to);
    expect(opens('victron')).toContainEqual({ kind: 'tab', tab: 'energy' });
    expect(opens('charger')).toContainEqual({ kind: 'tab', tab: 'energy' });
    expect(opens('knx')[0]).toMatchObject({ kind: 'device' });

    const differs = buildDevicesList(s, { differs: true, limit: 200 });
    const only = homeDevicesView(differs, { kind: 'differs' }, null, EN);
    expect(only.chips.find((c) => c.id === 'differs')?.pressed).toBe(true);
    expect(only.rows.every((r) => r.compare.tone === 'warn')).toBe(true);
    expect(only.showing).toContain(String(differs.total));
    expect(only.values).toBeNull();
  });

  it('drops Differs and the comparison while no listed device is compared', () => {
    const list = buildDevicesList(state(), { limit: 200 });
    expect(homeDevicesView(list, { kind: 'all' }, null, EN).compared).toBe(true);
    const none = {
      ...list,
      counts: { ...list.counts, differs: 0 },
      rows: list.rows.map((r) => ({ ...r, compare: 'not_compared' as const })),
    };
    const view = homeDevicesView(none, { kind: 'all' }, null, EN);
    expect(view.compared).toBe(false);
    expect(view.chips.map((c) => c.id)).not.toContain('differs');
    // One that is compared brings both back, and so does having chosen Differs: there must be a way out of it.
    const [first, ...others] = none.rows;
    const one = { ...none, rows: first ? [{ ...first, compare: 'matches' as const }, ...others] : [] };
    expect(homeDevicesView(one, { kind: 'all' }, null, EN).compared).toBe(true);
    const chosen = homeDevicesView({ ...none, rows: [] }, { kind: 'differs' }, null, EN);
    expect(chosen.chips.find((c) => c.id === 'differs')?.pressed).toBe(true);
  });
});

describe('a device', () => {
  it('groups the ventilation’s values in columns and says which differs', () => {
    const page: DevicePage = ok(buildDevicePage(state(), 'menerga-ventilation'));
    const view = homeDevicePageView(page, EN);
    expect(view.tiles).toEqual([]);
    expect(view.columns.length).toBeGreaterThan(1);
    expect(view.columns.flat().map((g) => g.group)).toContain('filters');
    expect(view.chip?.tone).toBe('warn');
    expect(
      view.columns
        .flat()
        .flatMap((g) => g.rows)
        .some((r) => r.differs !== null),
    ).toBe(true);
    expect(view.source.via).toBe('modbus');
  });

  it('shows a thermostat’s values as tiles, where Home reads them on the bus, and how it compares', () => {
    const page: DevicePage = ok(buildDevicePage(state(), 'kitchen-thermostat'));
    const view = homeDevicePageView(page, EN);
    expect(view.tiles.length).toBeGreaterThan(0);
    expect(view.source.via).toBe('knx');
    expect(view.source.groups.length).toBeGreaterThan(0);
    expect(view.source.groups[0]?.address).toMatch(/^\d+\/\d+\/\d+$/);
    expect(view.comparison?.entities).toContain('climate.');
    expect(view.chart.length).toBeGreaterThan(0);
  });
});

describe('Energy', () => {
  it('writes the flows in kW and how gently each device is read', () => {
    const view = homeEnergyView(buildEnergy(state()), {}, EN);
    expect(view.tiles.map((t) => t.id)).toEqual(['sun', 'battery', 'grid', 'using']);
    expect(view.tiles.every((t) => t.figure.unit === 'kW' || t.id === 'battery')).toBe(true);
    expect(view.readGently).toContain('5 s');
    expect(view.victron?.rows.length).toBeGreaterThan(0);
    expect(view.charger?.chip).toBeTruthy();
    const nl = homeEnergyView(buildEnergy(state()), {}, NL);
    expect(nl.tiles[0]?.figure.value).toMatch(/^\d+,\d$/);
  });
});

describe('Compare', () => {
  it('draws the week, today’s count and the differences', () => {
    const compare = buildCompare(state());
    const view = homeCompareView(compare, EN);
    expect(view.days).toHaveLength(7);
    expect(view.days.filter((d) => d.state === 'today')).toHaveLength(1);
    expect(view.days.filter((d) => d.state === 'later').every((d) => d.text === '')).toBe(true);
    expect(view.title).toContain(String(compare.check.day));
    expect(view.match).toBe(String(compare.values.match));
    expect(view.differences).toHaveLength(compare.differences.length);
    expect(view.rules).toHaveLength(5);
    expect(
      homeCompareView({ ...compare, check: { ...compare.check, ended: NOW.toISOString() } }, EN).title,
    ).not.toContain(String(compare.check.day));
  });
});

describe('charts', () => {
  it('picks a tidy axis', () => {
    expect(homeChartScale([18.9, 21.8])).toEqual({ min: 18, max: 22, ticks: [18, 19, 20, 21, 22] });
    expect(homeChartScale([0, 0.6, 2.9], 0).ticks).toEqual([0, 1, 2, 3]);
    expect(homeChartScale([]).ticks.length).toBeGreaterThan(1);
  });

  it('runs a day’s axis from 00:00 to 24:00 with “now” at the newest point read', () => {
    const history: History = ok(
      buildHistory(state(), { values: ['kitchen-thermostat.temperature'], day: '2026-12-12' }),
    );
    const day = homeChartDay(history);
    expect(day.points).toBe(96);
    expect(day.timeTicks.map((t) => t.label)).toEqual(['00:00', '06:00', '12:00', '18:00', '24:00']);
    expect(day.now).toBe((history.series[0]?.home.length ?? 0) - 1);
    expect(day.pointLabel(58)).toBe('14:30');
  });
});

describe('the Home box’s own rows in Settings', () => {
  it('names what it reads, its updates and its last backup', () => {
    const rows = homeBoxSettingsRows(buildSettings(state(), '0.1.0'), EN);
    expect(rows.reads).toContain('KNX');
    expect(rows.reads.endsWith('.')).toBe(true);
    expect(rows.backupLast).toBeTruthy();
    expect(rows.updates).toBeTruthy();
  });

  it('says which channel its updates come from, Production or Beta (HOM-109)', () => {
    const settings = buildSettings(state(), '0.1.0');
    const stable = homeBoxSettingsRows(settings, EN);
    expect(stable.channel).toBe('stable');
    expect(stable.updates).toBe(`Production updates. ${stable.updatesState}`);
    const beta = homeBoxSettingsRows({ ...settings, updates: { ...settings.updates, channel: 'beta' } }, NL);
    expect(beta.channel).toBe('beta');
    expect(beta.updates.startsWith('Bèta-updates. ')).toBe(true);
    const choice = homeBoxChannelChoice(EN);
    expect(choice.options.map((o) => [o.value, o.label])).toEqual([
      ['stable', 'Production'],
      ['beta', 'Beta'],
    ]);
    expect(choice.note).toContain('never installs an older version');
    expect(choice.switched('beta')).toBe('The Home box takes Beta updates.');
  });
});

describe('when', () => {
  it('says a time today, a weekday this week, else the date', () => {
    expect(homeSince('2026-12-12T09:14:00+01:00', EN)).toBe('09:14');
    expect(homeSince('2026-12-10T09:14:00+01:00', EN)).toBe('Thursday');
    expect(homeSince('2026-12-01T09:14:00+01:00', EN)).toContain('December');
    expect(homeSince('2026-12-10T09:14:00+01:00', NL)).toBe('donderdag');
  });
});
