import { HOUSE_ENERGY_PICKS_MINOR, SESSION_PROTOCOL } from '@whombat/protocol/session';
import { describe, expect, it } from 'vitest';
import { createHouseEnergyPicksFixtureWorld } from './fixturesEnergyPicks';
import {
  energyPicksCount,
  energyRolePickCount,
  formatEnergyCandidateSubtitle,
  formatEnergyCandidateTitle,
  formatEnergyPicksRow,
  houseEnergyPicksAvailable,
  houseEnergyPicksWords,
  toggleEnergyPickInRole,
} from './index';

describe('energy meter picks client helpers', () => {
  it('gates availability on owner and HOUSE_ENERGY_PICKS_MINOR', () => {
    expect(
      houseEnergyPicksAvailable({
        protocol: { major: SESSION_PROTOCOL.major, minor: HOUSE_ENERGY_PICKS_MINOR },
        owner: true,
      }),
    ).toBe(true);
    expect(
      houseEnergyPicksAvailable({
        protocol: { major: SESSION_PROTOCOL.major, minor: HOUSE_ENERGY_PICKS_MINOR - 1 },
        owner: true,
      }),
    ).toBe(false);
    expect(
      houseEnergyPicksAvailable({
        protocol: { major: SESSION_PROTOCOL.major, minor: HOUSE_ENERGY_PICKS_MINOR },
        owner: false,
      }),
    ).toBe(false);
  });

  it('formats titles, subtitles, and row counts in English and Dutch', () => {
    const picks = {
      gridIn: ['hcp_1'],
      gridOut: [],
      solar: ['hcp_2'],
      batteryIn: [],
      batteryOut: [],
      devices: ['hcp_3'],
    };
    expect(energyPicksCount(picks)).toBe(3);
    expect(energyRolePickCount(picks, 'grid_in')).toBe(1);
    expect(formatEnergyPicksRow(picks, 'ha_seed', 'en')).toContain('Home Assistant');
    expect(formatEnergyPicksRow(picks, 'owner', 'nl')).toContain('Jouw keuzes');
    expect(formatEnergyPicksRow({ ...picks, gridIn: [], solar: [], devices: [] }, 'suggested', 'nl')).toBe(
      houseEnergyPicksWords('nl').row.none,
    );

    expect(formatEnergyCandidateTitle({ deviceName: 'Slimme meter', capName: 'Energie import' })).toBe(
      'Slimme meter · Energie import',
    );
    expect(formatEnergyCandidateTitle({ deviceName: 'Wasmachine', capName: 'Wasmachine' })).toBe(
      'Wasmachine',
    );
    expect(
      formatEnergyCandidateSubtitle(
        { roomName: 'Bijkeuken', sourceName: 'Home Assistant', sourceEnabled: false, suggestedRole: 'solar' },
        'solar',
        'grid_in',
        'en',
      ),
    ).toBe('Bijkeuken · Home Assistant · Paused · In Solar');

    const moved = toggleEnergyPickInRole(picks, 'hcp_1', 'grid_out');
    expect(moved.gridIn).toEqual([]);
    expect(moved.gridOut).toEqual(['hcp_1']);
    const removed = toggleEnergyPickInRole(moved, 'hcp_1', 'grid_out');
    expect(removed.gridOut).toEqual([]);
  });

  it('answers picks, candidates, save, and reset in the fixture world', async () => {
    const world = createHouseEnergyPicksFixtureWorld({ viewer: 'owner' });
    const req = (path: string, init?: RequestInit) =>
      world.handle(new Request(`http://fixtures.local/api/v1/burrows/thuis/house${path}`, init));

    const initial = await (await req('/energy/picks'))?.json();
    expect(initial.source).toBe('ha_seed');
    expect(initial.picks.gridIn).toEqual(['hcp_p1_in']);

    const list = await (await req('/energy/candidates?filter=picked'))?.json();
    expect(list.candidates.length).toBe(8);

    const saved = await (
      await req('/energy/picks', {
        method: 'PUT',
        body: JSON.stringify({
          picks: { ...initial.picks, gridIn: ['hcp_p1_t1', 'hcp_p1_t2'] },
        }),
      })
    )?.json();
    expect(saved.source).toBe('owner');
    expect(saved.picks.gridIn).toEqual(['hcp_p1_t1', 'hcp_p1_t2']);

    const reset = await (
      await req('/energy/picks', {
        method: 'PUT',
        body: JSON.stringify({ reset: true }),
      })
    )?.json();
    expect(reset.source).toBe('ha_seed');
    expect(reset.picks.gridIn).toEqual(['hcp_p1_in']);

    const memberWorld = createHouseEnergyPicksFixtureWorld({ viewer: 'member' });
    const denied = await memberWorld.handle(
      new Request('http://fixtures.local/api/v1/burrows/thuis/house/energy/picks'),
    );
    expect(denied?.status).toBe(404);
  });
});
