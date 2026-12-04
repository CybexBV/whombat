import { describe, expect, it } from 'vitest';
import type { HouseEnergyPicks, HouseHaEnergyPrefs } from '../domain/house-history.js';
import {
  allEnergyPickIds,
  EMPTY_HOUSE_ENERGY_PICKS,
  energyPickRoleOf,
  energyPicksFromClassified,
  energyPicksOnSource,
  energyPicksWithin,
  mapHaEnergyPrefsToPicks,
  normalizeHouseEnergyPicks,
  parseHouseEnergyPicksSetting,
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
});
