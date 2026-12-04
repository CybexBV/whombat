import type { HouseTile } from '@whombat/core';
import { api } from '@whombat/core/contracts';
import { describe, expect, it } from 'vitest';
import { createHouseFixtureWorld } from './fixtures';
import {
  formatHouseDeviceTileStatus,
  formatHouseTechnicalLine,
  formatHouseTechnicalName,
  formatHouseTechnicalTileLines,
  houseDeviceTileLit,
  houseDeviceTileQuick,
  houseDoorButtons,
  houseDoorRowMark,
  houseMoveInList,
  houseSettingsRowLine,
  houseTechnicalLineParts,
} from './page';
import { houseForYouOptions } from './sheet';

const BASE = 'http://fixtures.local/api/v1/burrows/thuis';

async function overviewOf(kind: 'seeded' | 'down') {
  const world = createHouseFixtureWorld({ kind });
  const res = await world.handle(new Request(`${BASE}/house/overview`));
  if (!res) throw new Error('no overview');
  return api.house.overview.response.parse(await res.json());
}

type DeviceTile = Extract<HouseTile, { kind: 'device' }>;

function deviceTile(over: Partial<DeviceTile>): DeviceTile {
  return {
    kind: 'device',
    deviceId: 'hdv_1',
    roomId: 'hrm_1',
    roomName: 'Woonkamer',
    name: 'Thing',
    capabilityId: 'hcp_1',
    capabilityKind: 'light',
    on: false,
    available: true,
    stale: false,
    canAct: true,
    status: null,
    ...over,
  };
}

describe('House page rows', () => {
  it('words the Technical row from the house’s own devices', async () => {
    const seeded = await overviewOf('seeded');
    const line = formatHouseTechnicalLine(seeded.technical ?? [], seeded.sourcesNotAnswering, 'en');
    // The reference's line, with the fixture's own device names.
    expect(line).toBe('All running normally · vloerverwarming 34° · ventilatie normal');
    expect(formatHouseTechnicalLine(seeded.technical ?? [], [], 'nl')).toContain('Alles draait normaal');

    const down = await overviewOf('down');
    const downLine = formatHouseTechnicalLine(down.technical ?? [], down.sourcesNotAnswering, 'en');
    // Its first part stands on its own, for the Technical sheet's subtitle.
    expect(houseTechnicalLineParts(down.technical ?? [], down.sourcesNotAnswering, 'en')[0]).toMatch(
      /^Warmtepomp last heard \S+$/,
    );
    expect(downLine.startsWith('Warmtepomp last heard ')).toBe(true);
    expect(downLine).toContain('zonnepanelen and thuisbatterij live from Victron');
  });

  it('says nothing about Victron in a house without it, and names a device that stopped answering', async () => {
    const down = await overviewOf('down');
    const haOnly = (down.technical ?? []).filter((d) => d.engine === 'homeassistant');
    const line = formatHouseTechnicalLine(haOnly, down.sourcesNotAnswering, 'en');
    expect(line).not.toContain('Victron');
    expect(line.startsWith('Warmtepomp last heard')).toBe(true);

    const seeded = await overviewOf('seeded');
    const quiet = (seeded.technical ?? []).map((d, i) => (i === 1 ? { ...d, stale: true } : d));
    expect(formatHouseTechnicalLine(quiet, [], 'en')).toMatch(/^Vloerverwarming not answering · /);
    expect(formatHouseTechnicalLine([], [], 'en')).toBe('');
  });

  it('names the Technical tile as the house does, and “Technical” only when there is no single name', async () => {
    const seeded = await overviewOf('seeded');
    // The fixture's heating group, as the reference's tile is named.
    expect(formatHouseTechnicalName(seeded, 'en')).toBe('Verwarming');
    const technical = seeded.technical ?? [];
    const [first] = technical;
    if (!first) throw new Error('no Technical devices');
    // Several devices and no group name of the house's own: no single name, so the apps say “Technical”.
    expect(technical.length).toBeGreaterThan(1);
    expect(formatHouseTechnicalName({ technicalGroupName: null, technical }, 'en')).toBeNull();
    // One device names it, from the live list, worded per language when Whombat named it.
    const solar = { ...first, name: 'Solar', nameKey: 'solar' as const };
    expect(formatHouseTechnicalName({ technicalGroupName: null, technical: [solar] }, 'nl')).toBe(
      'Zonnepanelen',
    );
    expect(formatHouseTechnicalName({ technicalGroupName: null, technical: [first] }, 'en')).toBe(first.name);
  });

  it('keeps the Technical tile to two lines of at most two readings', () => {
    const tile = {
      statuses: [
        {
          deviceId: 'hdv_a',
          name: 'Solar',
          nameKey: 'solar' as const,
          status: { kind: 'power' as const, powerW: 400 },
        },
        {
          deviceId: 'hdv_b',
          name: 'Battery',
          nameKey: 'battery' as const,
          status: { kind: 'reading' as const, value: 78, unit: '%' },
        },
        {
          deviceId: 'hdv_c',
          name: 'Warmtepomp',
          status: { kind: 'text' as const, text: 'Heating · 3.1 kW' },
        },
        { deviceId: 'hdv_d', name: 'Ventilatie', status: { kind: 'text' as const, text: 'Normal' } },
      ],
      gridPowerW: 1200,
    };
    const lines = formatHouseTechnicalTileLines(tile, 'en');
    expect(lines).toHaveLength(2);
    expect(lines[0]).toBe('Solar 0.4 kW · Battery 78%');
    // Two readings take a line each, as the reference's tile has two lines.
    expect(
      formatHouseTechnicalTileLines({ statuses: tile.statuses.slice(0, 2), gridPowerW: null }, 'en'),
    ).toEqual(['Solar 0.4 kW', 'Battery 78%']);
    for (const line of lines) expect(line.split(' · ').length).toBeLessThanOrEqual(3);
    expect(
      formatHouseTechnicalTileLines({ statuses: [], gridPowerW: 1200 }, 'en', { gridAnswering: false }),
    ).toEqual([]);
    // A narrow tile that holds three lines gives each reading its own rather than cutting a pair.
    const narrow = formatHouseTechnicalTileLines(
      { statuses: tile.statuses.slice(0, 2), gridPowerW: 1200 },
      'en',
      { lineChars: 22, maxLines: 3 },
    );
    expect(narrow).toEqual(['Solar 0.4 kW', 'Battery 78%', 'Grid 1.2 kW']);
  });

  it('draws and acts on a pinned blind or thermostat as what it is, not as a light', () => {
    const light = deviceTile({ capabilityKind: 'light', on: true });
    expect(houseDeviceTileLit(light)).toBe(true);
    expect(houseDeviceTileQuick(light)).toEqual({ kind: 'toggle', on: true });
    expect(houseDeviceTileQuick(deviceTile({ capabilityKind: 'switch' }))).toEqual({
      kind: 'toggle',
      on: false,
    });

    const blind = deviceTile({
      capabilityKind: 'cover',
      status: { kind: 'cover', state: 'open', position: 100 },
    });
    expect(houseDeviceTileLit(blind)).toBe(false);
    expect(houseDeviceTileQuick(blind)).toEqual({ kind: 'cover', command: 'close' });
    expect(
      houseDeviceTileQuick(
        deviceTile({ capabilityKind: 'cover', status: { kind: 'cover', state: 'closed' } }),
      ),
    ).toEqual({ kind: 'cover', command: 'open' });
    expect(formatHouseDeviceTileStatus(blind, 'en')).not.toBe('Off');

    const thermostat = deviceTile({
      capabilityKind: 'climate',
      status: { kind: 'climate', action: 'heating', targetTemp: 21 },
    });
    expect(houseDeviceTileQuick(thermostat)).toBeNull();
    expect(houseDeviceTileLit(thermostat)).toBe(false);
    expect(formatHouseDeviceTileStatus(deviceTile({ capabilityKind: 'climate' }), 'en')).toBe('');

    expect(houseDeviceTileQuick(deviceTile({ stale: true }))).toBeNull();
    expect(houseDeviceTileQuick(deviceTile({ capabilityKind: 'cover', doorKind: 'cover' }))).toBeNull();
  });

  it('keeps a door’s buttons, switched off, while its source doesn’t answer', async () => {
    const seeded = await overviewOf('seeded');
    const poort = seeded.doors?.find((d) => d.name === 'Poort');
    if (!poort) throw new Error('no Poort');
    expect(houseDoorButtons(poort)).toEqual({ actions: poort.actions, disabled: false });

    const down = await overviewOf('down');
    for (const door of down.doors ?? []) {
      const buttons = houseDoorButtons(door);
      if (door.stale && door.available && !door.needsCode) {
        expect(buttons.actions.length).toBeGreaterThan(0);
        expect(buttons.disabled).toBe(true);
      }
    }
    const gate = { ...poort, stale: true, canAct: false, actions: [] };
    expect(houseDoorButtons(gate)).toEqual({ actions: [{ kind: 'open', asksFirst: true }], disabled: true });
    expect(houseDoorButtons({ ...gate, available: false }).actions).toEqual([]);
  });

  it('matches rooms, doors and Technical by name when the picker searches', async () => {
    const seeded = await overviewOf('seeded');
    const technicalNames = ['Verwarming', 'Technical'];
    const all = houseForYouOptions({ ...seeded, forYou: [] }, [], { technicalNames });
    const keuken = houseForYouOptions({ ...seeded, forYou: [] }, [], { query: 'keuk', technicalNames });
    expect(keuken.map((o) => o.name)).toEqual(['Keuken', 'Bijkeuken']);
    // Technical answers to the house's own name for it and to the app's word.
    for (const query of ['techn', 'verwarm']) {
      const tech = houseForYouOptions({ ...seeded, forYou: [] }, [], { query, technicalNames });
      expect(tech.map((o) => o.kind)).toEqual(['technical']);
    }
    expect(all.length).toBeGreaterThan(keuken.length);
  });
});

describe('houseMoveInList', () => {
  const list = (...positions: number[]) => positions.map((position, i) => ({ id: `d${i}`, position }));

  it('numbers the list by its new order and saves only what changes', () => {
    expect(houseMoveInList(list(0, 1, 2), 'd2', -1)).toEqual([
      { deviceId: 'd2', position: 1 },
      { deviceId: 'd1', position: 2 },
    ]);
    expect(houseMoveInList(list(0, 1, 2), 'd0', 1)).toEqual([
      { deviceId: 'd1', position: 0 },
      { deviceId: 'd0', position: 1 },
    ]);
  });

  it('gives devices that all sat at 0 an order of their own on the first move', () => {
    expect(houseMoveInList(list(0, 0, 0), 'd1', -1)).toEqual([
      { deviceId: 'd0', position: 1 },
      { deviceId: 'd2', position: 2 },
    ]);
  });

  it('saves nothing for a move off either end or for a device not in the list', () => {
    expect(houseMoveInList(list(0, 1), 'd0', -1)).toEqual([]);
    expect(houseMoveInList(list(0, 1), 'd1', 1)).toEqual([]);
    expect(houseMoveInList(list(0, 1), 'dx', 1)).toEqual([]);
  });
});

describe('House settings rows', () => {
  const words = {
    technical: 'Verwarming',
    notInRoom: 'Not in a room',
    always: 'Always shown',
    onlyYou: 'Only you',
  };
  const rooms = [{ id: 'hrm_hal', name: 'Hal' }];

  it('gives a switch only where the owner may turn it, and says why the others have none', () => {
    expect(houseDoorRowMark({ doorChoice: true, deviceClass: 'door', ownerSetClass: false })).toBe('switch');
    expect(houseDoorRowMark({ doorChoice: false, deviceClass: 'door', ownerSetClass: false })).toBe('always');
    expect(houseDoorRowMark({ doorChoice: false, deviceClass: 'owner', ownerSetClass: true })).toBe(
      'only_you',
    );
    expect(houseDoorRowMark({ deviceClass: 'owner', ownerSetClass: false })).toBe('always');
  });

  it('says where a device is, and nothing for the alarm, which has no room', () => {
    const line = (
      dev: { placement: string; roomId: string | null },
      mark?: 'switch' | 'always' | 'only_you',
    ) => houseSettingsRowLine(dev, { rooms, words, mark });
    expect(line({ placement: 'room', roomId: 'hrm_hal' }, 'always')).toBe('Hal · Always shown');
    expect(line({ placement: 'room', roomId: 'hrm_hal' }, 'switch')).toBe('Hal');
    expect(line({ placement: 'room', roomId: null }, 'always')).toBe('Always shown');
    expect(line({ placement: 'technical', roomId: null }, 'only_you')).toBe('Verwarming · Only you');
    expect(line({ placement: 'unplaced', roomId: null })).toBe('Not in a room');
  });
});
