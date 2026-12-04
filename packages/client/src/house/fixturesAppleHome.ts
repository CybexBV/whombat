/**
 * Apple Home in the House fixture world (`house.appleHome*`): Sam's bridge, on and paired with one iPhone, showing a
 * few lights, the curtains and two doors, with a made-up setup code. What Home Assistant's own bridge showed (the
 * reading lamp and the garage door) can start the picks. A member gets `not_found`, as from the box.
 */
import {
  APPLE_HOME_MAX_BRIDGED,
  appleHomeDoorPolicy,
  appleHomePickedIds,
  type HouseAppleHomeBridgeStatus,
  type HouseAppleHomePicks,
  normalizeAppleHomePicks,
} from '@whombat/core';
import {
  api,
  type HouseAppleHomeDeviceItem,
  type HouseAppleHomeFromHaResponse,
  type HouseAppleHomeResponse,
  matchPath,
} from '@whombat/core/contracts';

const HOUSE_ID = 'hse_fixture_thuis';
const QUERY_TRUE = new Set(['true', '1']);

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

function errJson(status: number, code: string, message: string, details?: Record<string, unknown>): Response {
  return json({ error: { code, message, details: { code, ...details } } }, status);
}

type Candidate = Omit<HouseAppleHomeDeviceItem, 'picked' | 'doorPolicy'>;

const light = (slug: string, i: number, name: string): Candidate => ({
  id: `hdv_${slug}_l${i}`,
  name,
  roomId: `hrm_${slug}`,
  engine: 'homeassistant',
  everyday: true,
  door: null,
});

/** The devices Sam can show in Apple Home, from the house fixture's rooms and doors. */
const CANDIDATES: readonly Candidate[] = [
  light('keuken', 0, 'Spots'),
  light('keuken', 1, 'Kookeiland'),
  light('keuken', 2, 'Plint'),
  light('woonkamer', 0, 'Hanglamp'),
  light('woonkamer', 1, 'Leeslamp'),
  light('woonkamer', 2, 'Wandlampen'),
  {
    id: 'hdv_woonkamer_c0',
    name: 'Gordijnen',
    roomId: 'hrm_woonkamer',
    engine: 'homeassistant',
    everyday: true,
    door: null,
  },
  {
    id: 'hdv_door_achterdeur',
    name: 'Achterdeur',
    roomId: null,
    engine: 'homeassistant',
    everyday: false,
    door: { kind: 'lock', commands: ['lock', 'unlock'] },
  },
  {
    id: 'hdv_door_garagedeur',
    name: 'Garagedeur',
    roomId: null,
    engine: 'homeassistant',
    everyday: false,
    door: { kind: 'cover', commands: ['open', 'close', 'stop'] },
  },
  // A carport door with its own light: everyday and a door, each picked by itself.
  {
    id: 'hdv_door_carport',
    name: 'Carport',
    roomId: null,
    engine: 'homeassistant',
    everyday: true,
    door: { kind: 'cover', commands: ['open', 'close', 'stop'] },
  },
  // A pulse gate and a lock with a code only ever show in Apple Home.
  {
    id: 'hdv_door_poort',
    name: 'Poort',
    roomId: null,
    engine: 'homeassistant',
    everyday: false,
    door: { kind: 'pulse', commands: [] },
  },
  {
    id: 'hdv_door_voordeur',
    name: 'Voordeur',
    roomId: null,
    engine: 'homeassistant',
    everyday: false,
    door: { kind: 'lock', commands: [] },
  },
];

export interface HouseAppleHomeFixtureOptions {
  viewer?: 'owner' | 'member' | undefined;
}

/** Wraps `base` (the House fixture world) with Sam's Apple Home bridge. */
export function createHouseAppleHomeFixtureWorld(
  options: HouseAppleHomeFixtureOptions = {},
  base: (req: Request) => Promise<Response | null> = async () => null,
) {
  let enabled = true;
  let picks: HouseAppleHomePicks = {
    exposedDeviceIds: ['hdv_keuken_l0', 'hdv_keuken_l1', 'hdv_woonkamer_l0', 'hdv_woonkamer_c0'],
    doors: {
      exposedDeviceIds: ['hdv_door_achterdeur', 'hdv_door_poort'],
      actionPolicy: 'read_only',
      devicePolicies: {},
    },
  };
  let pairing = { setupCode: '284-17-593', setupUri: 'X-HM://0026B5Q8KWHMB' };
  let controllers: HouseAppleHomeBridgeStatus['controllers'] = [
    { id: 'C0FFEE00-0000-4000-8000-000000000001', isAdmin: true },
  ];
  const since = new Date(2026, 11, 3, 18, 2).toISOString();

  const bridge = (withPairing: boolean): HouseAppleHomeBridgeStatus => ({
    state: enabled ? 'running' : 'off',
    problem: null,
    since: enabled ? since : null,
    port: enabled ? 51827 : null,
    paired: enabled && controllers.length > 0,
    controllers: enabled ? controllers : [],
    bridgedCount: enabled ? appleHomePickedIds(picks).length : 0,
    houseId: HOUSE_ID,
    pairing: withPairing && enabled ? pairing : null,
  });

  const item = (c: Candidate): HouseAppleHomeDeviceItem => {
    const door = picks.doors.exposedDeviceIds.includes(c.id);
    return {
      ...c,
      picked: { everyday: picks.exposedDeviceIds.includes(c.id), door },
      doorPolicy: door ? appleHomeDoorPolicy(c.id, picks) : null,
    };
  };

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
    const ops = [
      api.house.appleHome,
      api.house['appleHome.devices'],
      api.house['appleHome.fromHa'],
      api.house['appleHome.unpair'],
      api.house['appleHome.reset'],
    ];
    if (!ops.some((ep) => matchPath(ep.path, path))) return base(req);
    if (options.viewer === 'member') return errJson(404, 'not_found', 'House not found');

    if (method === 'GET' && matchPath(api.house.appleHome.path, path)) {
      const res: HouseAppleHomeResponse = {
        available: true,
        enabled,
        picks,
        // The setup code only when asked for, as from the box.
        bridge: bridge(QUERY_TRUE.has(url.searchParams.get('code') ?? '')),
        maxBridged: APPLE_HOME_MAX_BRIDGED,
      };
      return json(res);
    }
    if (method === 'PUT' && matchPath(api.house['appleHome.set'].path, path)) {
      const body = await readBody(req);
      const next = body.picks ? normalizeAppleHomePicks(body.picks as HouseAppleHomePicks) : picks;
      const count = appleHomePickedIds(next).length;
      if (count > APPLE_HOME_MAX_BRIDGED) {
        return errJson(
          400,
          'bad_request',
          `Apple Home can show at most ${APPLE_HOME_MAX_BRIDGED} devices from Whombat. You picked ${count}.`,
          { code: 'too_many_devices', max: APPLE_HOME_MAX_BRIDGED },
        );
      }
      picks = next;
      if (typeof body.enabled === 'boolean') enabled = body.enabled;
      return json({ enabled, picks, bridge: bridge(false) });
    }
    if (method === 'GET' && matchPath(api.house['appleHome.devices'].path, path)) {
      const filter = url.searchParams.get('filter') ?? 'all';
      const q = (url.searchParams.get('q') ?? '').trim().toLowerCase();
      const ids = new Set(appleHomePickedIds(picks));
      const list = CANDIDATES.filter((c) => filter !== 'picked' || ids.has(c.id))
        .filter((c) => !q || c.name.toLowerCase().includes(q))
        .map(item);
      return json({ devices: list, nextCursor: null, total: list.length });
    }
    if (method === 'GET' && matchPath(api.house['appleHome.fromHa'].path, path)) {
      const res: HouseAppleHomeFromHaResponse = {
        available: true,
        bridges: [{ id: 'hk_entry', name: 'HASS Bridge' }],
        exposedDeviceIds: ['hdv_woonkamer_l1'],
        doorDeviceIds: ['hdv_door_garagedeur'],
        skippedCount: 1,
      };
      return json(res);
    }
    if (method === 'POST' && matchPath(api.house['appleHome.unpair'].path, path)) {
      controllers = [];
      return json({ bridge: bridge(false) });
    }
    if (method === 'POST' && matchPath(api.house['appleHome.reset'].path, path)) {
      controllers = [];
      pairing = { setupCode: '531-62-874', setupUri: 'X-HM://0026C7R2MWHMC' };
      return json({ bridge: bridge(false), pairing: enabled ? pairing : null });
    }
    return base(req);
  }

  return { handle };
}
