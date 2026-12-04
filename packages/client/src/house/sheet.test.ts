import { api } from '@whombat/core/contracts';
import { describe, expect, it } from 'vitest';
import { ApiError } from '../http/errors';
import { createHouseFixtureWorld } from './fixtures';
import { formatHouseError, formatHouseName } from './format';
import { houseSceneErrorMessage } from './scenes';
import {
  formatHouseReadingRow,
  formatHouseTechnicalNames,
  houseForYouOptions,
  houseRoomSheetEmpty,
  houseRoomSheetSections,
  houseTileRefKey,
  houseTileRefOf,
} from './sheet';

const BASE = 'http://fixtures.local/api/v1/burrows/thuis';

async function read(world: ReturnType<typeof createHouseFixtureWorld>, path: string): Promise<unknown> {
  const res = await world.handle(new Request(`${BASE}${path}`));
  if (!res) throw new Error(`missing response for ${path}`);
  return res.json();
}

async function room(world: ReturnType<typeof createHouseFixtureWorld>, id: string) {
  return api.house.room.response.parse(await read(world, `/house/rooms/${id}`));
}

describe('House sheets', () => {
  it('heads the freezer, the charger and the watering with their own names and words their rows as the reference', async () => {
    const world = createHouseFixtureWorld({ kind: 'seeded' });

    const bijkeuken = houseRoomSheetSections((await room(world, 'hrm_bijkeuken')).devices);
    expect(bijkeuken.lights).toHaveLength(1);
    expect(bijkeuken.readings.map((r) => r.device.name)).toEqual(['Freezer']);
    const freezer = bijkeuken.readings[0]?.caps[0];
    if (!freezer) throw new Error('no freezer reading');
    expect(formatHouseReadingRow(freezer, 'en')).toEqual({ value: '−8°', line: null });

    const laadpaal = houseRoomSheetSections((await room(world, 'hrm_laadpaal')).devices);
    expect(laadpaal.readings.map((r) => r.device.name)).toEqual(['Charging']);
    const charging = laadpaal.readings[0]?.caps[0];
    if (!charging) throw new Error('no charging reading');
    const chargingRow = formatHouseReadingRow(charging, 'en');
    expect(chargingRow.value).toBe('7.4 kW');
    expect(chargingRow.line).toContain('17:30');
    expect(chargingRow.line).toContain('9.6 kWh');
    expect(formatHouseReadingRow(charging, 'nl').line).toContain('9,6 kWh');

    const irrigatie = houseRoomSheetSections((await room(world, 'hrm_irrigatie')).devices);
    expect(irrigatie.readings.map((r) => r.device.name)).toEqual(['Watering']);
    const watering = irrigatie.readings[0]?.caps[0];
    if (!watering) throw new Error('no watering reading');
    const wateringRow = formatHouseReadingRow(watering, 'en');
    expect(wateringRow.value).toBe('Off');
    expect(wateringRow.line).toContain('06:35');
    expect(wateringRow.line).toContain('4 zones');
    expect(formatHouseReadingRow(watering, 'nl').value).toBe('Uit');
  });

  it('puts Mara’s blinds and temperature in their own sections and never a door cover', async () => {
    const world = createHouseFixtureWorld({ kind: 'seeded' });
    const mara = houseRoomSheetSections((await room(world, 'hrm_mara')).devices);
    expect(mara.covers.map((c) => c.cap.name)).toEqual(['Raam', 'Dakraam']);
    expect(mara.climates).toHaveLength(1);
    expect(mara.climates[0]?.device.name).toBe('Floor heating');
    expect(mara.readings).toEqual([]);
    expect(houseRoomSheetEmpty(mara)).toBe(false);
    expect(houseRoomSheetEmpty(houseRoomSheetSections([]))).toBe(true);

    const garage = houseRoomSheetSections((await room(world, 'hrm_garage')).devices);
    for (const entry of garage.covers) expect(entry.cap.meta.doorKind).toBeFalsy();
  });

  it('words an unanswering reading as unavailable', () => {
    const row = formatHouseReadingRow(
      {
        kind: 'sensor',
        available: false,
        meta: { deviceClass: 'temperature', unit: '°C', min: null, max: null, step: null, matter: true },
        state: { available: false, stale: true, lastChanged: null, temperature: 4 },
      },
      'en',
    );
    expect(row).toEqual({ value: 'Unavailable', line: null });
  });

  it('offers rooms with their group, devices with their room, then doors and Technical, without what is pinned', async () => {
    const world = createHouseFixtureWorld({ kind: 'seeded' });
    const overview = api.house.overview.response.parse(await read(world, '/house/overview'));
    const devices = api.house.devices.response.parse(await read(world, '/house/devices?filter=all')).devices;
    const options = houseForYouOptions(overview, devices);

    const pinned = new Set(overview.forYou.map((tile) => houseTileRefKey(houseTileRefOf(tile))));
    expect(options.some((o) => pinned.has(o.key))).toBe(false);
    expect(new Set(options.map((o) => o.key)).size).toBe(options.length);

    const woonkamer = options.find((o) => o.kind === 'room' && o.name === 'Woonkamer');
    expect(woonkamer?.where).toBe('Ruimtes');
    const light = options.find((o) => o.kind === 'light');
    expect(light?.where).toBeTruthy();

    const kinds = options.map((o) => o.kind);
    expect(kinds.indexOf('room')).toBeLessThan(kinds.indexOf('light'));
    const firstDoor = kinds.indexOf('door');
    if (firstDoor >= 0) expect(kinds.lastIndexOf('light')).toBeLessThan(firstDoor);
    // Technical is pinned in Sam's row already, so it isn't offered again.
    expect(pinned.has('technical') === !kinds.includes('technical')).toBe(true);

    const withoutPins = houseForYouOptions({ ...overview, forYou: [] }, devices);
    expect(withoutPins.at(-1)?.kind).toBe('technical');
    expect(withoutPins.at(-1)?.name).toBeNull();
  });

  it('keeps only the first Technical name capitalised, as one sentence', async () => {
    expect(formatHouseTechnicalNames(['Warmtepomp', 'Vloerverwarming', 'Ventilatie'])).toBe(
      'Warmtepomp, vloerverwarming, ventilatie',
    );
    expect(formatHouseTechnicalNames([])).toBe('');

    const world = createHouseFixtureWorld({ kind: 'seeded' });
    const overview = api.house.overview.response.parse(await read(world, '/house/overview'));
    const names = (overview.technical ?? []).map((d) =>
      formatHouseName(d.name, d.nameKey, d.nameNumber, null, 'en'),
    );
    expect(formatHouseTechnicalNames(names)).toBe(
      'Warmtepomp, vloerverwarming, ventilatie, zonnepanelen, thuisbatterij',
    );
  });
});

describe('Removing a Home Assistant source', () => {
  it('names the automation that still uses its devices, in both languages', () => {
    for (const locale of ['en', 'nl']) {
      const named = formatHouseError('automation_acts_on_source', locale, {
        automationName: 'Porch at night',
      });
      expect(named).toContain('“Porch at night”');
      expect(formatHouseError('automation_acts_on_source', locale)).not.toBe(named);
      expect(formatHouseError('automation_acts_on_source', locale)).not.toBe(
        formatHouseError('failed', locale),
      );

      const sceneInUse = houseSceneErrorMessage(
        new ApiError(
          409,
          'conflict',
          '“Hall warm” still uses this scene.',
          null,
          'house.scene.remove',
          {},
          { code: 'in_use', name: 'Hall warm' },
        ),
        locale,
      );
      expect(sceneInUse).toContain('“Hall warm”');
      expect(sceneInUse).not.toBe(formatHouseError('in_use', locale));
    }
  });
});
