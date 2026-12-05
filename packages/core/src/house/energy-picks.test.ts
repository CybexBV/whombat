import { describe, expect, it } from 'vitest';
import type { HouseEnergyPicks, HouseHaEnergyPrefs } from '../domain/house-history.js';
import {
  allEnergyPickIds,
  EMPTY_HOUSE_ENERGY_PICKS,
  energyPickRoleOf,
  energyPicksFromClassified,
  energyPicksOnSource,
  energyPicksWithin,
  haPrefsMapFromSources,
  mapHaEnergyPrefsToPicks,
  normalizeHouseEnergyPicks,
  parseHouseEnergyPicksSetting,
  remapHouseEnergyPicks,
  sameHouseEnergyPicks,
  setEnergyPickRole,
  suggestEnergyPicks,
} from './energy-picks.js';
import { type EnergyCapabilityCandidate, selectEnergyCapabilities } from './history-energy.js';

function candidate(
  overrides: Partial<EnergyCapabilityCandidate> & { capabilityId: string; deviceId: string },
): EnergyCapabilityCandidate {
  return {
    sourceId: 'hsr_ha',
    deviceName: 'Device',
    devicePlacement: 'technical',
    roomId: null,
    roomName: null,
    capName: 'Energy',
    externalId: `ext:${overrides.capabilityId}`,
    entityId: null,
    deviceClass: 'energy',
    statKind: 'total',
    canonicalUnit: 'kWh',
    visibleToViewer: true,
    ...overrides,
  };
}

describe('energy picks helpers', () => {
  it('normalizes duplicates and keeps flow roles ahead of devices', () => {
    const normalized = normalizeHouseEnergyPicks({
      gridIn: ['hcp_a', 'hcp_a'],
      gridOut: ['hcp_b', 'hcp_a'],
      solar: ['hcp_c'],
      batteryIn: ['hcp_d'],
      batteryOut: ['hcp_e'],
      devices: ['hcp_a', 'hcp_f', 'hcp_f'],
    });
    expect(normalized).toEqual({
      gridIn: ['hcp_a'],
      gridOut: ['hcp_b'],
      solar: ['hcp_c'],
      batteryIn: ['hcp_d'],
      batteryOut: ['hcp_e'],
      devices: ['hcp_f'],
    });
    expect(allEnergyPickIds(normalized)).toEqual(['hcp_a', 'hcp_b', 'hcp_c', 'hcp_d', 'hcp_e', 'hcp_f']);
    expect(energyPickRoleOf(normalized, 'hcp_a')).toBe('grid_in');
    expect(energyPickRoleOf(normalized, 'hcp_f')).toBe('device');
    expect(energyPickRoleOf(normalized, 'hcp_missing')).toBeNull();
  });

  it('moves a capability between roles cleanly and compares order-independently', () => {
    const start = setEnergyPickRole(EMPTY_HOUSE_ENERGY_PICKS, 'hcp_1', 'grid_in');
    const moved = setEnergyPickRole(start, 'hcp_1', 'solar');
    expect(moved.gridIn).toEqual([]);
    expect(moved.solar).toEqual(['hcp_1']);
    const cleared = setEnergyPickRole(moved, 'hcp_1', null);
    expect(sameHouseEnergyPicks(cleared, EMPTY_HOUSE_ENERGY_PICKS)).toBe(true);

    const a: HouseEnergyPicks = { ...EMPTY_HOUSE_ENERGY_PICKS, devices: ['hcp_2', 'hcp_1'] };
    const b: HouseEnergyPicks = { ...EMPTY_HOUSE_ENERGY_PICKS, devices: ['hcp_1', 'hcp_2'] };
    expect(sameHouseEnergyPicks(a, b)).toBe(true);
    expect(energyPicksWithin(a, new Set(['hcp_2'])).devices).toEqual(['hcp_2']);
  });

  it('puts picks from a backup file on the capabilities here, dropping the ones that didn’t come back', () => {
    const file = {
      picks: { ...EMPTY_HOUSE_ENERGY_PICKS, gridIn: ['hcp_grid'], solar: ['hcp_sun'], devices: ['hcp_oven'] },
      origin: 'owner' as const,
    };
    const here = new Map([
      ['hcp_grid', 'hcp_grid_here'],
      ['hcp_oven', 'hcp_oven_here'],
    ]);
    expect(remapHouseEnergyPicks(file, here)).toEqual({
      picks: { ...EMPTY_HOUSE_ENERGY_PICKS, gridIn: ['hcp_grid_here'], devices: ['hcp_oven_here'] },
      origin: 'owner',
    });
    // Two file meters that became one here keep it once, in the flow role.
    const merged = remapHouseEnergyPicks(file, new Map([...here, ['hcp_sun', 'hcp_oven_here']]));
    expect(merged?.picks.solar).toEqual(['hcp_oven_here']);
    expect(merged?.picks.devices).toEqual([]);
    // None came back: nothing is saved, so the house picks as it would with none.
    expect(remapHouseEnergyPicks(file, new Map())).toBeNull();
    // An owner who picked nothing keeps that choice.
    const none = { picks: EMPTY_HOUSE_ENERGY_PICKS, origin: 'owner' as const };
    expect(remapHouseEnergyPicks(none, new Map())).toEqual(none);
  });

  it('maps HA energy_prefs to capability ids across live and moved capabilities, and paused HA sources', () => {
    const prefs: HouseHaEnergyPrefs = {
      gridIn: ['sensor.p1_import_t1', 'sensor.p1_import_t2'],
      gridOut: ['sensor.p1_export'],
      solar: ['sensor.pv_yield'],
      batteryIn: [],
      batteryOut: [],
      devices: ['sensor.washer_kwh'],
    };
    const mapped = mapHaEnergyPrefsToPicks(
      [{ sourceId: 'hsr_ha', enabled: false, energyPrefs: prefs }],
      [
        // Moved P1 meter: now on native source with originHaEntityId
        {
          capabilityId: 'hcp_t1',
          sourceId: 'hsr_native',
          entityId: null,
          originHaSourceId: 'hsr_ha',
          originHaEntityId: 'sensor.p1_import_t1',
          statKind: 'total',
          canonicalUnit: 'kWh',
        },
        {
          capabilityId: 'hcp_t2',
          sourceId: 'hsr_native',
          entityId: null,
          originHaSourceId: 'hsr_ha',
          originHaEntityId: 'sensor.p1_import_t2',
          statKind: 'total',
          canonicalUnit: 'kWh',
        },
        // Still on HA
        {
          capabilityId: 'hcp_pv',
          sourceId: 'hsr_ha',
          entityId: 'sensor.pv_yield',
          statKind: 'total',
          canonicalUnit: 'kWh',
        },
        // Non-kWh reading must be ignored
        {
          capabilityId: 'hcp_bad',
          sourceId: 'hsr_ha',
          entityId: 'sensor.p1_export',
          statKind: 'measurement',
          canonicalUnit: 'W',
        },
        {
          capabilityId: 'hcp_washer',
          sourceId: 'hsr_ha',
          entityId: 'sensor.washer_kwh',
          statKind: 'total',
          canonicalUnit: 'kWh',
        },
      ],
    );
    expect(mapped).toEqual({
      gridIn: ['hcp_t1', 'hcp_t2'],
      gridOut: [],
      solar: ['hcp_pv'],
      batteryIn: [],
      batteryOut: [],
      devices: ['hcp_washer'],
    });
  });

  it('applies Whombat picks first, then HA energy_prefs, then name guesses', () => {
    const p1T1 = candidate({
      capabilityId: 'hcp_t1',
      deviceId: 'hdv_p1',
      sourceId: 'hsr_native',
      deviceName: 'Meter',
      capName: 'Channel A',
    });
    const p1Total = candidate({
      capabilityId: 'hcp_total',
      deviceId: 'hdv_p1',
      sourceId: 'hsr_native',
      deviceName: 'Slimme meter',
      capName: 'Energie import totaal',
    });
    const washer = candidate({
      capabilityId: 'hcp_washer',
      deviceId: 'hdv_washer',
      sourceId: 'hsr_native',
      deviceName: 'Wasmachine',
      capName: 'Verbruik',
    });
    const all = [p1T1, p1Total, washer];

    // Owner picks win over name guesses and do not guess unlisted devices.
    const ownerSelected = selectEnergyCapabilities(all, undefined, {
      origin: 'owner',
      picks: { ...EMPTY_HOUSE_ENERGY_PICKS, gridIn: ['hcp_t1'] },
    });
    expect(ownerSelected.map((c) => [c.capabilityId, c.role])).toEqual([['hcp_t1', 'grid_in']]);

    // Seeded HA picks with empty devices keep guessing non-flow devices (matching HA's dashboard).
    const seededSelected = selectEnergyCapabilities(all, undefined, {
      origin: 'ha_seed',
      picks: { ...EMPTY_HOUSE_ENERGY_PICKS, gridIn: ['hcp_t1'] },
    });
    expect(seededSelected.map((c) => [c.capabilityId, c.role])).toEqual([
      ['hcp_t1', 'grid_in'],
      ['hcp_washer', 'device'],
    ]);

    // Without picks or HA prefs, falls back to name guesses.
    const guessed = selectEnergyCapabilities(all);
    expect(energyPicksFromClassified(guessed)).toEqual({
      gridIn: ['hcp_total'],
      gridOut: [],
      solar: [],
      batteryIn: [],
      batteryOut: [],
      devices: ['hcp_t1', 'hcp_washer'],
    });

    // Suggestions reflect HA prefs when present, else name guesses.
    const fromGuess = suggestEnergyPicks(all);
    expect(fromGuess.fromHa).toBe(false);
    expect(fromGuess.picks.gridIn).toEqual(['hcp_total']);
  });

  it('reports only energy picks whose capabilities still belong to a given source', () => {
    const setting = parseHouseEnergyPicksSetting({
      origin: 'ha_seed',
      picks: {
        ...EMPTY_HOUSE_ENERGY_PICKS,
        gridIn: ['hcp_p1_in'],
        solar: ['hcp_pv'],
        devices: ['hcp_washer'],
      },
    });
    expect(setting).not.toBeNull();
    const caps = [
      { id: 'hcp_p1_in', deviceId: 'hdv_p1', sourceId: 'hsr_native', name: 'Import', deviceName: 'P1' },
      { id: 'hcp_pv', deviceId: 'hdv_pv', sourceId: 'hsr_ha', name: 'Yield', deviceName: 'Solar' },
      { id: 'hcp_washer', deviceId: 'hdv_w', sourceId: 'hsr_ha', name: 'Energy', deviceName: 'Washer' },
      { id: 'hcp_unpicked', deviceId: 'hdv_u', sourceId: 'hsr_ha', name: 'Other', deviceName: 'Other' },
    ];
    expect(energyPicksOnSource(setting, caps, 'hsr_ha')).toEqual([
      {
        capabilityId: 'hcp_pv',
        deviceId: 'hdv_pv',
        deviceName: 'Solar',
        capabilityName: 'Yield',
        role: 'solar',
      },
      {
        capabilityId: 'hcp_washer',
        deviceId: 'hdv_w',
        deviceName: 'Washer',
        capabilityName: 'Energy',
        role: 'device',
      },
    ]);
    expect(energyPicksOnSource(setting, caps, 'hsr_native')).toEqual([
      {
        capabilityId: 'hcp_p1_in',
        deviceId: 'hdv_p1',
        deviceName: 'P1',
        capabilityName: 'Import',
        role: 'grid_in',
      },
    ]);
  });

  it('keeps mixed-source name guesses in ha_seed mode while keeping picked and HA-setup devices exact', () => {
    const haPrefs: HouseHaEnergyPrefs = {
      gridIn: ['sensor.p1_import_t1', 'sensor.p1_import_t2'],
      gridOut: [],
      solar: [],
      batteryIn: [],
      batteryOut: [],
      devices: ['sensor.washer_kwh'],
    };
    const haSources = [{ sourceId: 'hsr_ha', enabled: true, energyPrefs: haPrefs }];
    const prefsBySource = haPrefsMapFromSources(haSources);

    // Moved P1 meter on native source: tariff 1 + 2 are picked; its extra total counter must NOT be guessed.
    const p1T1 = candidate({
      capabilityId: 'hcp_t1',
      deviceId: 'hdv_p1',
      sourceId: 'hsr_native',
      originHaSourceId: 'hsr_ha',
      originHaEntityId: 'sensor.p1_import_t1',
      deviceName: 'Slimme meter',
      capName: 'Tariff 1 import',
    });
    const p1T2 = candidate({
      capabilityId: 'hcp_t2',
      deviceId: 'hdv_p1',
      sourceId: 'hsr_native',
      originHaSourceId: 'hsr_ha',
      originHaEntityId: 'sensor.p1_import_t2',
      deviceName: 'Slimme meter',
      capName: 'Tariff 2 import',
    });
    const p1ExtraTotal = candidate({
      capabilityId: 'hcp_p1_total',
      deviceId: 'hdv_p1',
      sourceId: 'hsr_native',
      originHaSourceId: 'hsr_ha',
      originHaEntityId: 'sensor.p1_import_total',
      deviceName: 'Slimme meter',
      capName: 'Total import',
    });
    // Picked washer on HA.
    const haWasher = candidate({
      capabilityId: 'hcp_washer',
      deviceId: 'hdv_washer',
      sourceId: 'hsr_ha',
      entityId: 'sensor.washer_kwh',
      deviceName: 'Wasmachine',
      capName: 'Energie',
    });
    // Unpicked solar on HA and unpicked solar moved off HA: HA's setup intentionally left them out.
    const haUnpickedSolar = candidate({
      capabilityId: 'hcp_ha_pv',
      deviceId: 'hdv_ha_pv',
      sourceId: 'hsr_ha',
      entityId: 'sensor.ha_solar_yield',
      deviceName: 'Old inverter',
      capName: 'Solar yield',
    });
    const movedUnpickedSolar = candidate({
      capabilityId: 'hcp_moved_pv',
      deviceId: 'hdv_moved_pv',
      sourceId: 'hsr_native',
      originHaSourceId: 'hsr_ha',
      originHaEntityId: 'sensor.moved_solar_yield',
      deviceName: 'Moved inverter',
      capName: 'Solar yield',
    });
    // Unpicked plug on HA: HA listed devices (`washer`), so unlisted HA plugs stay out.
    const haUnpickedDryer = candidate({
      capabilityId: 'hcp_ha_dryer',
      deviceId: 'hdv_ha_dryer',
      sourceId: 'hsr_ha',
      entityId: 'sensor.dryer_kwh',
      deviceName: 'Droger',
      capName: 'Energie',
    });
    // Victron PV with daily + lifetime counters: guessed as solar and deduplicated to lifetime only.
    const victronPvDaily = candidate({
      capabilityId: 'hcp_victron_pv_daily',
      deviceId: 'hdv_victron_pv',
      sourceId: 'hsr_victron',
      deviceName: 'Victron GX',
      capName: 'Solar yield today',
    });
    const victronPvTotal = candidate({
      capabilityId: 'hcp_victron_pv_total',
      deviceId: 'hdv_victron_pv',
      sourceId: 'hsr_victron',
      deviceName: 'Victron GX',
      capName: 'Solar yield total',
    });
    // Native EV charger (not moved off HA): guessed as a device meter.
    const nativeEv = candidate({
      capabilityId: 'hcp_ev',
      deviceId: 'hdv_ev',
      sourceId: 'hsr_native',
      deviceName: 'Laadpaal',
      capName: 'Verbruik',
    });

    const all = [
      p1T1,
      p1T2,
      p1ExtraTotal,
      haWasher,
      haUnpickedSolar,
      movedUnpickedSolar,
      haUnpickedDryer,
      victronPvDaily,
      victronPvTotal,
      nativeEv,
    ];

    const mapped = mapHaEnergyPrefsToPicks(haSources, all);
    expect(mapped).not.toBeNull();
    if (!mapped) throw new Error('expected HA mapping');

    // Before seeding (HA prefs directly), after seeding (ha_seed), and suggestEnergyPicks all agree.
    const beforeSeed = energyPicksFromClassified(selectEnergyCapabilities(all, prefsBySource, null));
    const afterSeed = energyPicksFromClassified(
      selectEnergyCapabilities(all, prefsBySource, { origin: 'ha_seed', picks: mapped }),
    );
    const suggested = suggestEnergyPicks(all, haSources);

    const expected: HouseEnergyPicks = {
      gridIn: ['hcp_t1', 'hcp_t2'],
      gridOut: [],
      solar: ['hcp_victron_pv_total'],
      batteryIn: [],
      batteryOut: [],
      devices: ['hcp_washer', 'hcp_ev'],
    };
    expect(beforeSeed).toEqual(expected);
    expect(afterSeed).toEqual(expected);
    expect(suggested).toEqual({ picks: expected, fromHa: true });

    // If a seeded solar pick is later deleted, Victron's PV meter still fills solar.
    const withDeletedSolar = energyPicksFromClassified(
      selectEnergyCapabilities(all, prefsBySource, {
        origin: 'ha_seed',
        picks: { ...mapped, solar: ['hcp_deleted_ha_pv'] },
      }),
    );
    expect(withDeletedSolar).toEqual(expected);
  });
});
