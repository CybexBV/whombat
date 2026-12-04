/**
 * Energy meter picks in the House fixture world (`house.energy.picks`, `house.energy.candidates`,
 * `house.energy.picks.set`): Sam's made-up meters seeded from Home Assistant, ready for tests and visual shots.
 * Members get `not_found`, matching the box.
 */
import {
  allEnergyPickIds,
  energyPickRoleOf,
  type HouseEnergyCandidate,
  type HouseEnergyCandidatesResponse,
  type HouseEnergyPicks,
  type HouseEnergyPicksResponse,
  type HouseEnergyPicksSource,
  normalizeHouseEnergyPicks,
} from '@whombat/core';
import { api, matchPath } from '@whombat/core/contracts';

const HOUSE_ID = 'hse_fixture_thuis';
const HA_SOURCE_ID = 'hsr_fixture_ha';
const VICTRON_SOURCE_ID = 'hsr_fixture_victron';

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

function errJson(status: number, code: string, message: string): Response {
  return json({ error: { code, message, details: { code } } }, status);
}

const SUGGESTED_PICKS: HouseEnergyPicks = {
  gridIn: ['hcp_p1_in'],
  gridOut: ['hcp_p1_out'],
  solar: ['hcp_pv_yield'],
  batteryIn: ['hcp_batt_in'],
  batteryOut: ['hcp_batt_out'],
  devices: ['hcp_hp_energy', 'hcp_washer_energy', 'hcp_ev_energy'],
};

type RawCandidate = Omit<HouseEnergyCandidate, 'suggestedRole'>;

const CANDIDATES: readonly RawCandidate[] = [
  {
    capabilityId: 'hcp_p1_in',
    deviceId: 'hdv_p1_meter',
    deviceName: 'Slimme meter',
    capName: 'Energie import',
    roomId: null,
    roomName: null,
    sourceId: HA_SOURCE_ID,
    sourceName: 'Home Assistant · Thuis',
    engine: 'homeassistant',
    sourceEnabled: true,
  },
  {
    capabilityId: 'hcp_p1_out',
    deviceId: 'hdv_p1_meter',
    deviceName: 'Slimme meter',
    capName: 'Energie export',
    roomId: null,
    roomName: null,
    sourceId: HA_SOURCE_ID,
    sourceName: 'Home Assistant · Thuis',
    engine: 'homeassistant',
    sourceEnabled: true,
  },
  {
    capabilityId: 'hcp_p1_t1',
    deviceId: 'hdv_p1_meter',
    deviceName: 'Slimme meter',
    capName: 'Energie tarief 1',
    roomId: null,
    roomName: null,
    sourceId: HA_SOURCE_ID,
    sourceName: 'Home Assistant · Thuis',
    engine: 'homeassistant',
    sourceEnabled: true,
  },
  {
    capabilityId: 'hcp_p1_t2',
    deviceId: 'hdv_p1_meter',
    deviceName: 'Slimme meter',
    capName: 'Energie tarief 2',
    roomId: null,
    roomName: null,
    sourceId: HA_SOURCE_ID,
    sourceName: 'Home Assistant · Thuis',
    engine: 'homeassistant',
    sourceEnabled: true,
  },
  {
    capabilityId: 'hcp_pv_yield',
    deviceId: 'hdv_pv_inverter',
    deviceName: 'Zonnepanelen',
    capName: 'Opbrengst',
    roomId: null,
    roomName: null,
    sourceId: HA_SOURCE_ID,
    sourceName: 'Home Assistant · Thuis',
    engine: 'homeassistant',
    sourceEnabled: true,
  },
  {
    capabilityId: 'hcp_batt_in',
    deviceId: 'hdv_battery',
    deviceName: 'Thuisbatterij',
    capName: 'Laden',
    roomId: null,
    roomName: null,
    sourceId: VICTRON_SOURCE_ID,
    sourceName: 'Victron GX',
    engine: 'victron',
    sourceEnabled: true,
  },
  {
    capabilityId: 'hcp_batt_out',
    deviceId: 'hdv_battery',
    deviceName: 'Thuisbatterij',
    capName: 'Ontladen',
    roomId: null,
    roomName: null,
    sourceId: VICTRON_SOURCE_ID,
    sourceName: 'Victron GX',
    engine: 'victron',
    sourceEnabled: true,
  },
  {
    capabilityId: 'hcp_hp_energy',
    deviceId: 'hdv_tech_heatpump',
    deviceName: 'Warmtepomp',
    capName: 'Verbruik',
    roomId: null,
    roomName: null,
    sourceId: HA_SOURCE_ID,
    sourceName: 'Home Assistant · Thuis',
    engine: 'homeassistant',
    sourceEnabled: true,
  },
  {
    capabilityId: 'hcp_washer_energy',
    deviceId: 'hdv_bijkeuken_washer',
    deviceName: 'Wasmachine',
    capName: 'Verbruik',
    roomId: 'hrm_bijkeuken',
    roomName: 'Bijkeuken',
    sourceId: HA_SOURCE_ID,
    sourceName: 'Home Assistant · Thuis',
    engine: 'homeassistant',
    sourceEnabled: true,
  },
  {
    capabilityId: 'hcp_ev_energy',
    deviceId: 'hdv_garage_ev',
    deviceName: 'Laadpaal',
    capName: 'Verbruik',
    roomId: 'hrm_garage',
    roomName: 'Garage',
    sourceId: HA_SOURCE_ID,
    sourceName: 'Home Assistant · Thuis',
    engine: 'homeassistant',
    sourceEnabled: true,
  },
  {
    capabilityId: 'hcp_dishwasher_energy',
    deviceId: 'hdv_keuken_dishwasher',
    deviceName: 'Vaatwasser',
    capName: 'Verbruik',
    roomId: 'hrm_keuken',
    roomName: 'Keuken',
    sourceId: HA_SOURCE_ID,
    sourceName: 'Home Assistant · Thuis',
    engine: 'homeassistant',
    sourceEnabled: true,
  },
];

export interface HouseEnergyPicksFixtureOptions {
  viewer?: 'owner' | 'member' | undefined;
}

/** Wraps `base` (the House fixture world) with Sam's energy meter picks. */
export function createHouseEnergyPicksFixtureWorld(
  options: HouseEnergyPicksFixtureOptions = {},
  base: (req: Request) => Promise<Response | null> = async () => null,
) {
  let source: HouseEnergyPicksSource = 'ha_seed';
  let picks: HouseEnergyPicks = normalizeHouseEnergyPicks(SUGGESTED_PICKS);

  const response = (): HouseEnergyPicksResponse => ({
    houseId: HOUSE_ID,
    source,
    picks,
    suggested: SUGGESTED_PICKS,
    hasHaSuggestions: true,
    candidateCount: CANDIDATES.length,
  });

  async function readBody(req: Request): Promise<Record<string, unknown>> {
    try {
      return (await req.json()) as Record<string, unknown>;
    } catch {
      return {};
    }
  }

  async function handle(req: Request): Promise<Response | null> {
    const url = new URL(req.url);
    const path = url.pathname.replace(/^\/api\/v1/, '');
    const method = req.method.toUpperCase();
    const ops = [api.house['energy.picks'], api.house['energy.candidates'], api.house['energy.picks.set']];
    if (!ops.some((ep) => matchPath(ep.path, path))) return base(req);
    if (options.viewer === 'member') return errJson(404, 'not_found', 'House not found');

    if (method === 'GET' && matchPath(api.house['energy.picks'].path, path)) {
      return json(response());
    }
    if (method === 'PUT' && matchPath(api.house['energy.picks.set'].path, path)) {
      const body = await readBody(req);
      if (body.reset === true) {
        picks = normalizeHouseEnergyPicks(SUGGESTED_PICKS);
        source = 'ha_seed';
        return json(response());
      }
      if (body.picks && typeof body.picks === 'object') {
        const next = normalizeHouseEnergyPicks(body.picks as HouseEnergyPicks);
        const validIds = new Set(CANDIDATES.map((c) => c.capabilityId));
        for (const id of allEnergyPickIds(next)) {
          if (!validIds.has(id)) {
            return errJson(400, 'invalid_target', 'One of the chosen energy meters is not available.');
          }
        }
        picks = next;
        source = 'owner';
        return json(response());
      }
      return errJson(400, 'bad_request', 'Provide picks or reset.');
    }
    if (method === 'GET' && matchPath(api.house['energy.candidates'].path, path)) {
      const filter = url.searchParams.get('filter') ?? 'all';
      const q = (url.searchParams.get('q') ?? '').trim().toLowerCase();
      const pickedSet = new Set(allEnergyPickIds(picks));
      const list: HouseEnergyCandidate[] = CANDIDATES.filter(
        (c) => filter !== 'picked' || pickedSet.has(c.capabilityId),
      )
        .filter((c) => {
          if (!q) return true;
          return `${c.deviceName} ${c.capName} ${c.roomName ?? ''} ${c.sourceName}`.toLowerCase().includes(q);
        })
        .map((c) => ({
          ...c,
          suggestedRole: energyPickRoleOf(SUGGESTED_PICKS, c.capabilityId),
        }))
        .sort(
          (a, b) =>
            a.deviceName.localeCompare(b.deviceName) ||
            a.capName.localeCompare(b.capName) ||
            a.capabilityId.localeCompare(b.capabilityId),
        );
      const res: HouseEnergyCandidatesResponse = {
        candidates: list,
        total: list.length,
        nextCursor: null,
      };
      return json(res);
    }
    return base(req);
  }

  return { handle };
}
