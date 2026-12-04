/**
 * A made-up “what still needs Home Assistant” for the fixture house (`house.ha.needs`, `house.ha.pause`,
 * `house.ha.remove`), over Sam's house and its made-up Home Assistant inventory. Leaving something behind drops it
 * from the list; pausing marks the source paused in House settings; removing refuses, naming what is left, until the
 * list is empty, and then keeps the unmoved devices on a source of their own. Everything here is made up.
 */
import type {
  HouseHaNeedItem,
  HouseHaNeedKind,
  HouseHaNeedsResponse,
  HouseHaNeedTally,
  HouseSettingsResponse,
  HouseSourceSummary,
} from '@whombat/core';
import { api, matchPath } from '@whombat/core/contracts';
import { houseHaBlockers } from '@whombat/core/house';

const HOUSE_ID = 'hse_fixture_thuis';
const HA_SOURCE_ID = 'hsr_ha_thuis';
const HA_CONN_ID = 'con_ha_thuis';
const KEPT_SOURCE_ID = 'hsr_ha_thuis_kept';
const SOURCE_NAME = 'Home Assistant · Thuis';

export type HouseSwitchOffFixtureKind = 'off' | 'seeded' | 'ready';

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
}

function errJson(status: number, code: string, message: string, details?: Record<string, unknown>): Response {
  return json({ error: { code, message, ...(details ? { details } : {}) } }, status);
}

const tally = (total: number, moved: number, dropped: number): HouseHaNeedTally => ({
  total,
  moved,
  dropped,
  needed: total - moved - dropped,
});

/** What the made-up Home Assistant still does for Sam's house. */
function seedItems(): HouseHaNeedItem[] {
  return [
    {
      kind: 'device',
      key: 'dev:hue_eettafel',
      name: 'Hanglamp eettafel',
      reason: 'on_ha',
      todo: 'move',
      roomName: 'Keuken',
      entityCount: 2,
      decide: { itemKind: 'device', itemKey: 'dev:hue_eettafel' },
    },
    {
      kind: 'device',
      key: 'dev:shelly_pomp',
      name: 'Pomp vijver',
      reason: 'on_ha',
      todo: 'move',
      roomName: 'Tuinhuis',
      entityCount: 1,
      decide: { itemKind: 'device', itemKey: 'dev:shelly_pomp' },
    },
    {
      kind: 'device',
      key: 'dev:hue_spots',
      name: 'Spots keuken',
      reason: 'dropped_in_move',
      todo: 'drop',
      roomName: 'Keuken',
      entityCount: 1,
      decide: { itemKind: 'device', itemKey: 'dev:hue_spots' },
    },
    {
      kind: 'reference',
      key: 'house_automation:aut_tuin',
      name: 'Tuinverlichting bij zonsondergang',
      reason: 'uses_ha',
      todo: 'change',
      refKind: 'house_automation',
      usesName: 'Tuinspots',
    },
    {
      kind: 'reference',
      key: 'for_you:sam',
      name: 'Sam',
      reason: 'uses_ha',
      todo: 'change',
      refKind: 'for_you',
      usesName: 'Hanglamp eettafel',
    },
    {
      kind: 'reference',
      key: 'alarm_sensor:hdv_pomp',
      name: 'Alarm',
      reason: 'uses_ha',
      todo: 'change',
      refKind: 'alarm_sensor',
      usesName: 'Pomp vijver',
    },
    {
      kind: 'automation',
      key: 'aut:poort',
      name: 'Poort dicht na tien minuten',
      reason: 'kept_in_ha',
      todo: 'decide',
      decide: { itemKind: 'automation', itemKey: 'aut:poort' },
    },
    {
      kind: 'scene',
      key: 'scene.film',
      name: 'Film kijken',
      reason: 'not_adopted',
      todo: 'drop',
      decide: { itemKind: 'scene', itemKey: 'scene.film' },
    },
  ];
}

type TallyKey = 'entities' | 'automations' | 'scripts' | 'scenes' | 'helpers' | 'appleHome';

/** The tally an item counts in, when it counts in one. */
function tallyKey(kind: HouseHaNeedKind): TallyKey | null {
  switch (kind) {
    case 'device':
      return 'entities';
    case 'automation':
      return 'automations';
    case 'script':
      return 'scripts';
    case 'scene':
      return 'scenes';
    case 'helper':
      return 'helpers';
    case 'apple_home':
      return 'appleHome';
    default:
      return null;
  }
}

export function createHouseSwitchOffFixtureWorld(
  options: { kind?: HouseSwitchOffFixtureKind | undefined } = {},
  inner: (req: Request) => Promise<Response | null> = async () => null,
) {
  const kind = options.kind ?? 'seeded';
  const on = kind !== 'off';
  let items: HouseHaNeedItem[] = kind === 'ready' ? [] : seedItems();
  // Readings and controls go by entity; the rest one by one.
  const totals: Record<TallyKey, HouseHaNeedTally> = {
    entities: kind === 'ready' ? tally(24, 20, 4) : tally(24, 18, 2),
    automations: kind === 'ready' ? tally(6, 5, 1) : tally(6, 4, 1),
    scripts: tally(2, 1, 1),
    scenes: kind === 'ready' ? tally(3, 1, 2) : tally(3, 1, 1),
    helpers: tally(0, 0, 0),
    appleHome: tally(2, 2, 0),
  };
  let readAt = new Date(2026, 11, 4, 9, 12).toISOString();
  let pausedAt: string | null = null;
  let removed = false;
  let keptRemoved = false;

  const response = (): HouseHaNeedsResponse => {
    const count = (k: HouseHaNeedKind) => items.filter((i) => i.kind === k).length;
    return {
      houseId: HOUSE_ID,
      sourceId: HA_SOURCE_ID,
      name: SOURCE_NAME,
      connectionId: HA_CONN_ID,
      paused: pausedAt !== null,
      pausedAt,
      readAt,
      ready: items.length === 0,
      totals: {
        ...totals,
        devices: count('device'),
        references: count('reference'),
        moves: count('move'),
        historyImports: count('history_import'),
        needed: items.length,
      },
      items,
      nextCursor: null,
      total: items.length,
    };
  };

  const readBody = async (req: Request): Promise<Record<string, unknown>> => {
    try {
      return (await req.clone().json()) as Record<string, unknown>;
    } catch {
      return {};
    }
  };

  /** House settings: the source paused, or, once removed, the source keeping its devices in its place. */
  const settingsSources = (sources: HouseSourceSummary[]): HouseSourceSummary[] =>
    sources.flatMap((s): HouseSourceSummary[] => {
      if (s.id !== HA_SOURCE_ID) return [s];
      if (!removed) return [pausedAt ? { ...s, paused: true } : s];
      if (keptRemoved) return [];
      return [
        {
          ...s,
          id: KEPT_SOURCE_ID,
          connectionId: null,
          readOnly: true,
          answering: true,
          downSince: null,
          deviceCount: 2,
          roomCount: 2,
          retired: true,
        },
      ];
    });

  async function handle(req: Request): Promise<Response | null> {
    if (!on) return inner(req);
    const url = new URL(req.url);
    const path = url.pathname.replace(/^\/api\/v1/, '');
    const method = req.method.toUpperCase();

    if (method === 'GET' && matchPath(api.house.settings.path, path)) {
      const res = await inner(req);
      if (!res?.ok) return res;
      const settings = (await res.json()) as HouseSettingsResponse;
      return json({ ...settings, sources: settingsSources(settings.sources) });
    }

    if (method === 'GET' && matchPath(api.house['ha.needs'].path, path)) {
      if (removed) {
        return errJson(400, 'bad_request', 'This house has no Home Assistant source.', {
          code: 'no_ha_source',
        });
      }
      return json(response());
    }

    if (method === 'POST' && matchPath(api.house['ha.pause'].path, path)) {
      const body = await readBody(req);
      pausedAt = body.paused === true ? (pausedAt ?? new Date().toISOString()) : null;
      return json({ sourceId: HA_SOURCE_ID, paused: pausedAt !== null, pausedAt, readAt });
    }

    if (method === 'POST' && matchPath(api.house['ha.remove'].path, path)) {
      const body = await readBody(req);
      if (removed && body.sourceId === KEPT_SOURCE_ID) {
        keptRemoved = true;
        return json({ removedSourceId: KEPT_SOURCE_ID, retiredDevices: 0, keptSourceId: null });
      }
      if (removed) return errJson(404, 'not_found', 'Home Assistant source not found', { code: 'not_found' });
      if (items.length > 0) {
        return errJson(409, 'conflict', 'Home Assistant is still needed.', {
          code: 'ha_still_needed',
          count: items.length,
          blockers: houseHaBlockers(items),
        });
      }
      removed = true;
      return json({ removedSourceId: HA_SOURCE_ID, retiredDevices: 2, keptSourceId: KEPT_SOURCE_ID });
    }

    // Check again reads Home Assistant first: the list counts from that read.
    if (method === 'POST' && matchPath(api.house['inventory.refresh'].path, path)) {
      const res = await inner(req);
      if (res?.ok) readAt = ((await res.clone().json()) as { readAt: string }).readAt;
      return res;
    }

    if (method === 'POST' && matchPath(api.house['inventory.decide'].path, path)) {
      const body = await readBody(req);
      if (body.decision === 'drop') {
        const left = items.find(
          (i) => i.decide && i.decide.itemKind === body.itemKind && i.decide.itemKey === body.itemKey,
        );
        if (left) {
          items = items.filter((i) => i !== left);
          const key = tallyKey(left.kind);
          if (key) {
            const t = totals[key];
            const n = key === 'entities' ? (left.entityCount ?? 1) : 1;
            totals[key] = tally(t.total, t.moved, t.dropped + n);
          }
        }
      }
      return inner(req);
    }

    return inner(req);
  }

  return { handle };
}
