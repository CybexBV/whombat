/**
 * Postgres integration tests for Home Assistant desk widgets & control actions reading/acting through House:
 * - When a Home Assistant connection is an enabled House source:
 *   - Desk widgets (`controls`, `rooms`, `home-now`) reflect House's live snapshot, renamed rooms/devices,
 *     and hidden-device filters rather than stale HA labels.
 *   - Home Assistant control buttons (`things.action` with `ha-switch` / `ha-lock`) route through House's
 *     `house.act` / `house.door` commands and record `house_actions` with the Home Assistant context id.
 * - When the Home Assistant connection is NOT an enabled House source (before setup or after `house.remove`),
 *   `decorateHaThingPageFromHouse` leaves the page untouched and `tryHaControlViaHouse` returns `null`.
 */
import { createServer } from 'node:http';
import {
  fingerprintOf,
  generateKeypair,
  type HouseSetupResponse,
  newId,
  type ThingPage,
  thingId,
} from '@whombat/core';
import { and, desc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WebSocket, WebSocketServer } from 'ws';
import {
  catalogConnections,
  events,
  houseActions,
  houseDevices,
  housePermissions,
  houseSources,
  principals,
  vaultNetworks,
} from '../../db/schema/index';
import type { RawHaArea, RawHaDevice, RawHaEntity, RawHaExtendedEntity } from '../../house/ha-mapper';
import { bindHouseService, closeHouseService } from '../../house/index';
import { HouseService, houseServiceFor, setHouseServiceForTest } from '../../house/service';
import { loadPrincipalRow } from '../../read/principals';
import { IDS, TEST_BURROW_ID } from '../../seed/test-world';
import { insertConnection } from '../../test/connections';
import { useManagedRuntime } from '../../test/managed';
import { HaLivePool, haLivePoolFor, setHaLivePoolForTest } from '../../things/kinds/ha-live';
import { bufferMessages, haSession, type OpenHomeAssistantOptions } from '../../things/kinds/ha-socket';
import { useVaultNetForTests } from '../../vault/net';
import { decorateHaThingPageFromHouse, tryHaControlViaHouse } from './house-ha';
import { as, NOW, pageOf, TZ } from './thing-testing';
import { createThingWidgets } from './things';
import type { WidgetCtx } from './types';

const m = useManagedRuntime({ seed: true, env: { WHOMBAT_OUTBOUND_ALLOW_PRIVATE: 'true' } });
const B = { burrow: 'burrow-hq' };

interface MockHa {
  url: string;
  close(): Promise<void>;
  calls: Array<{ domain: string; service: string; data: Record<string, unknown> }>;
  httpCalls: Array<{ path: string; body: Record<string, unknown> }>;
  pushState(entityId: string, state: string, attrs?: Record<string, unknown>, contextId?: string): void;
}

async function startMockHa(): Promise<MockHa> {
  const calls: Array<{ domain: string; service: string; data: Record<string, unknown> }> = [];
  const httpCalls: Array<{ path: string; body: Record<string, unknown> }> = [];
  const subs = new Map<WebSocket, Map<number, Set<string>>>();

  const areas: RawHaArea[] = [
    { area_id: 'kitchen', name: 'Kitchen', floor_id: null, icon: null },
    { area_id: 'bedroom', name: 'Bedroom', floor_id: null, icon: null },
  ];
  const devices: RawHaDevice[] = [
    { id: 'dev_klight', name: 'Kitchen ceiling', area_id: 'kitchen' },
    { id: 'dev_blight', name: 'Bedroom lamp', area_id: 'bedroom' },
    { id: 'dev_klock', name: 'Back door lock', area_id: 'kitchen' },
    { id: 'dev_gate', name: 'Side gate', area_id: 'kitchen' },
    { id: 'dev_therm', name: 'Hall thermostat', area_id: 'bedroom' },
    { id: 'dev_ktemp', name: 'Kitchen temp', area_id: 'kitchen' },
    { id: 'dev_cam', name: 'Front camera', area_id: 'kitchen' },
  ];
  const entities: RawHaEntity[] = [
    {
      id: 'ent_klight',
      entity_id: 'light.kitchen_ceiling',
      device_id: 'dev_klight',
      area_id: null,
      name: 'Ceiling',
      platform: 'hue',
    },
    {
      id: 'ent_blight',
      entity_id: 'light.bedroom_lamp',
      device_id: 'dev_blight',
      area_id: null,
      name: 'Bedroom lamp',
      platform: 'hue',
    },
    {
      id: 'ent_klock',
      entity_id: 'lock.back_door',
      device_id: 'dev_klock',
      area_id: null,
      name: 'Back door',
      platform: 'zwave',
    },
    {
      id: 'ent_gate',
      entity_id: 'switch.side_gate',
      device_id: 'dev_gate',
      area_id: null,
      name: 'Side gate',
      platform: 'shelly',
    },
    {
      id: 'ent_therm',
      entity_id: 'climate.hall_thermostat',
      device_id: 'dev_therm',
      area_id: null,
      name: 'Hall thermostat',
      platform: 'ecobee',
    },
    {
      id: 'ent_ktemp',
      entity_id: 'sensor.kitchen_temperature',
      device_id: 'dev_ktemp',
      area_id: null,
      name: 'Temperature',
      platform: 'zigbee',
    },
    {
      id: 'ent_cam',
      entity_id: 'camera.front_camera',
      device_id: 'dev_cam',
      area_id: null,
      name: 'Front camera',
      platform: 'generic',
    },
  ];
  const extended: Record<string, RawHaExtendedEntity> = {
    'sensor.kitchen_temperature': {
      id: 'ent_ktemp',
      entity_id: 'sensor.kitchen_temperature',
      original_device_class: 'temperature',
    },
  };

  const states = new Map<string, { s: string; a: Record<string, unknown>; lc: number }>([
    ['light.kitchen_ceiling', { s: 'off', a: { friendly_name: 'Kitchen ceiling' }, lc: 1_700_000_000 }],
    ['light.bedroom_lamp', { s: 'on', a: { friendly_name: 'Bedroom lamp' }, lc: 1_700_000_000 }],
    ['lock.back_door', { s: 'locked', a: { friendly_name: 'Back door lock' }, lc: 1_700_000_000 }],
    ['switch.side_gate', { s: 'off', a: { friendly_name: 'Side gate' }, lc: 1_700_000_000 }],
    [
      'climate.hall_thermostat',
      {
        s: 'heat',
        a: {
          friendly_name: 'Hall thermostat',
          temperature: 70,
          current_temperature: 68,
          min_temp: 45,
          max_temp: 95,
          target_temp_step: 1,
          temperature_unit: '°F',
          unit_of_measurement: '°F',
        },
        lc: 1_700_000_000,
      },
    ],
    [
      'sensor.kitchen_temperature',
      {
        s: '22.5',
        a: { friendly_name: 'Kitchen temp', device_class: 'temperature', unit_of_measurement: '°C' },
        lc: 1_700_000_000,
      },
    ],
    ['camera.front_camera', { s: 'idle', a: { friendly_name: 'Front camera' }, lc: 1_700_000_000 }],
  ]);

  const server = createServer((req, res) => {
    if (req.method === 'POST' && req.url?.startsWith('/api/services/')) {
      const chunks: Buffer[] = [];
      req.on('data', (c) => chunks.push(Buffer.from(c)));
      req.on('end', () => {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as Record<string, unknown>;
        httpCalls.push({ path: req.url ?? '', body });
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end('[]');
      });
      return;
    }
    res.writeHead(404);
    res.end();
  });
  const wss = new WebSocketServer({ server, path: '/api/websocket' });

  const pushState = (
    entityId: string,
    state: string,
    attrs: Record<string, unknown> = {},
    contextId?: string,
  ) => {
    const prev = states.get(entityId) ?? { s: state, a: {}, lc: Math.floor(Date.now() / 1000) };
    const next = { s: state, a: { ...prev.a, ...attrs }, lc: Math.floor(Date.now() / 1000) };
    states.set(entityId, next);
    for (const [ws, clientSubs] of subs) {
      if (ws.readyState !== WebSocket.OPEN) continue;
      for (const [subId, ids] of clientSubs) {
        if (!ids.has(entityId)) continue;
        ws.send(
          JSON.stringify({
            id: subId,
            type: 'event',
            event: {
              c: {
                [entityId]: {
                  '+': {
                    s: next.s,
                    a: next.a,
                    lc: next.lc,
                    ...(contextId ? { c: contextId } : {}),
                  },
                },
              },
            },
          }),
        );
      }
    }
  };

  wss.on('connection', (ws) => {
    const clientSubs = new Map<number, Set<string>>();
    subs.set(ws, clientSubs);
    ws.send(JSON.stringify({ type: 'auth_required', ha_version: '2026.10.0' }));
    ws.on('message', (raw) => {
      const msg = JSON.parse(String(raw)) as Record<string, unknown>;
      if (msg.type === 'auth') {
        ws.send(JSON.stringify({ type: 'auth_ok', ha_version: '2026.10.0' }));
        return;
      }
      const id = Number(msg.id);
      if (msg.type === 'get_config') {
        ws.send(
          JSON.stringify({
            id,
            type: 'result',
            success: true,
            result: { unit_system: { temperature: '°C' }, state: 'RUNNING' },
          }),
        );
        return;
      }
      if (msg.type === 'config/floor_registry/list') {
        ws.send(JSON.stringify({ id, type: 'result', success: true, result: [] }));
        return;
      }
      if (msg.type === 'config/area_registry/list') {
        ws.send(JSON.stringify({ id, type: 'result', success: true, result: areas }));
        return;
      }
      if (msg.type === 'config/device_registry/list') {
        ws.send(JSON.stringify({ id, type: 'result', success: true, result: devices }));
        return;
      }
      if (msg.type === 'config/entity_registry/list') {
        ws.send(JSON.stringify({ id, type: 'result', success: true, result: entities }));
        return;
      }
      if (msg.type === 'config/entity_registry/get_entries') {
        ws.send(JSON.stringify({ id, type: 'result', success: true, result: extended }));
        return;
      }
      if (msg.type === 'get_states') {
        const result = [...states.entries()].map(([entity_id, st]) => ({
          entity_id,
          state: st.s,
          attributes: st.a,
          last_changed: new Date(st.lc * 1000).toISOString(),
          last_updated: new Date(st.lc * 1000).toISOString(),
          context: { id: 'ctx_init', parent_id: null, user_id: null },
        }));
        ws.send(JSON.stringify({ id, type: 'result', success: true, result }));
        return;
      }
      if (msg.type === 'frontend/get_system_data') {
        const favs =
          msg.key === 'home'
            ? [
                'light.kitchen_ceiling',
                'light.bedroom_lamp',
                'switch.side_gate',
                'lock.back_door',
                'climate.hall_thermostat',
              ]
            : [];
        ws.send(
          JSON.stringify({
            id,
            type: 'result',
            success: true,
            result: { value: { favorite_entities: favs } },
          }),
        );
        return;
      }
      if (msg.type === 'config/entity_registry/list_for_display') {
        ws.send(
          JSON.stringify({
            id,
            type: 'result',
            success: true,
            result: { entities: entities.map((e) => ({ ei: e.entity_id })) },
          }),
        );
        return;
      }
      if (msg.type === 'subscribe_entities') {
        const entityIds = Array.isArray(msg.entity_ids) ? (msg.entity_ids as string[]) : [];
        clientSubs.set(id, new Set(entityIds));
        ws.send(JSON.stringify({ id, type: 'result', success: true, result: null }));
        const added: Record<string, unknown> = {};
        for (const eid of entityIds) {
          const st = states.get(eid);
          if (st) added[eid] = st;
        }
        ws.send(JSON.stringify({ id, type: 'event', event: { a: added } }));
        return;
      }
      if (msg.type === 'unsubscribe_events') {
        clientSubs.delete(Number(msg.subscription));
        ws.send(JSON.stringify({ id, type: 'result', success: true, result: null }));
        return;
      }
      if (msg.type === 'call_service') {
        const domain = String(msg.domain);
        const service = String(msg.service);
        const data = (msg.service_data ?? {}) as Record<string, unknown>;
        calls.push({ domain, service, data });
        const contextId = `ctx_ha_${calls.length}`;
        const eid = typeof data.entity_id === 'string' ? data.entity_id : '';
        if (domain === 'light' && service === 'turn_on' && eid) {
          pushState(eid, 'on', { brightness: 192 }, contextId);
        } else if (domain === 'light' && service === 'turn_off' && eid) {
          pushState(eid, 'off', {}, contextId);
        } else if (domain === 'switch' && service === 'turn_on' && eid) {
          pushState(eid, 'on', {}, contextId);
        } else if (domain === 'lock' && service === 'unlock' && eid) {
          pushState(eid, 'unlocked', {}, contextId);
        } else if (domain === 'lock' && service === 'lock' && eid) {
          pushState(eid, 'locked', {}, contextId);
        } else if (domain === 'climate' && service === 'set_temperature' && eid) {
          pushState(eid, 'heat', { temperature: Number(data.temperature ?? 70) }, contextId);
        }
        ws.send(
          JSON.stringify({
            id,
            type: 'result',
            success: true,
            result: { context: { id: contextId } },
          }),
        );
        return;
      }
      ws.send(JSON.stringify({ id, type: 'result', success: true, result: null }));
    });
    ws.on('close', () => subs.delete(ws));
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  return {
    url: `http://127.0.0.1:${port}`,
    calls,
    httpCalls,
    pushState,
    async close() {
      for (const ws of subs.keys()) ws.close();
      await new Promise<void>((resolve) => wss.close(() => resolve()));
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

let ha: MockHa;
let haConnId: string;

beforeAll(async () => {
  ha = await startMockHa();
  const wsUrl = `${ha.url.replace(/^http/, 'ws')}/api/websocket`;
  const pool = new HaLivePool(
    m.t.services,
    async (_services, _row, deadlineMs, options?: OpenHomeAssistantOptions) => {
      const ws = new WebSocket(wsUrl, { maxPayload: options?.maxPayload });
      const messages = bufferMessages(ws);
      await new Promise<void>((resolve, reject) => {
        ws.once('open', () => resolve());
        ws.once('error', reject);
      });
      return haSession(messages, 'test-token', deadlineMs);
    },
    { backoffFirstMs: 25, backoffMaxMs: 80, subRetryFirstMs: 25, subRetryMaxMs: 60 },
  );
  setHaLivePoolForTest(m.t.services, pool);
  setHouseServiceForTest(m.t.services, new HouseService(m.t.services));
  bindHouseService(m.t.services);

  const port = Number(new URL(ha.url).port);
  useVaultNetForTests(m.t.services, {
    resolve: async () => [{ address: '10.100.0.10', family: 4 }],
    dialAddress: () => '127.0.0.1',
    deadlineMs: 5000,
  });
  await m.t.services.db.insert(vaultNetworks).values({
    id: 'vnw_house_ha_test',
    cidr: '10.100.0.0/24',
    ports: [port],
    note: 'House HA test stub',
    addedAt: m.t.services.clock(),
  });

  haConnId = await insertConnection(m.t.services, {
    burrowId: TEST_BURROW_ID,
    catalogId: 'homeassistant',
    label: 'Home Assistant',
    handle: 'homeassistant',
    fields: { url: `http://ha.example.com:${port}` },
    secret: 'test-token',
  });
});

afterAll(async () => {
  await closeHouseService(m.t.services);
  await haLivePoolFor(m.t.services).close();
  await ha.close();
});

async function waitFor<T>(fn: () => T | undefined | false, timeoutMs = 4000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const val = fn();
    if (val) return val;
    if (Date.now() >= deadline) throw new Error('timed out waiting for condition');
    await new Promise((r) => setTimeout(r, 25));
  }
}

function rawHaPage(): ThingPage {
  return pageOf(
    {
      panels: [
        {
          kind: 'controls',
          id: 'controls',
          place: 'top',
          title: 'Controls',
          groups: [
            {
              id: 'kitchen',
              title: 'Raw HA Area',
              items: [
                {
                  id: 'light.kitchen_ceiling',
                  label: 'Raw HA Light',
                  icon: 'light',
                  on: false,
                  state: 'Off',
                  toggle: {
                    action: 'ha-switch',
                    target: 'light.kitchen_ceiling',
                    label: 'Turn on',
                    allowed: true,
                  },
                },
                {
                  id: 'switch.side_gate',
                  label: 'Raw Side Gate',
                  icon: 'switch',
                  on: false,
                  state: 'Off',
                },
                {
                  id: 'lock.back_door',
                  label: 'Raw Lock',
                  icon: 'lock',
                  private: true,
                  on: false,
                  state: 'Locked',
                },
                {
                  id: 'climate.hall_thermostat',
                  label: 'Raw Thermostat',
                  icon: 'thermostat',
                  on: true,
                  state: 'Now 68 °F',
                },
              ],
            },
          ],
        },
      ],
    },
    { catalogId: 'homeassistant', name: 'Home Assistant' },
  );
}

function ok<T>(res: unknown): T {
  const r = res as { t?: string; output?: unknown };
  expect(r.t, JSON.stringify(res)).toBe('result');
  return r.output as T;
}

describe('Home Assistant desk widgets & controls via House (integration)', () => {
  it('leaves non-House HA untouched, then switches desk widgets and control actions to House when enabled', async () => {
    const ownerIdentity = await m.enroll(IDS.mara);
    const owner = await m.client(ownerIdentity);
    try {
      const thing = thingId('connection', haConnId);
      const principalRow = await loadPrincipalRow(m.t.services.db, IDS.mara);
      if (!principalRow) throw new Error('expected mara principal');
      const viewer = {
        burrowId: TEST_BURROW_ID,
        accountId: ownerIdentity.accountId,
        principal: principalRow,
      };
      const widgetCtx: WidgetCtx = {
        services: m.t.services,
        viewer,
        now: NOW,
        timeZone: TZ,
        assistant: 'Dusty',
      };

      const [connRow] = await m.t.services.db
        .select()
        .from(catalogConnections)
        .where(eq(catalogConnections.id, haConnId));
      if (!connRow) throw new Error('expected connection row');

      // 1. Before House is set up: page is NOT overlaid, and tryHaControlViaHouse returns null.
      const untouched = await decorateHaThingPageFromHouse(m.t.services, widgetCtx, thing, rawHaPage());
      expect(untouched.tabs[0]?.panels[0]).toMatchObject({
        kind: 'controls',
        groups: [{ title: 'Raw HA Area' }],
      });
      const noHouse = await tryHaControlViaHouse(
        m.t.services,
        viewer,
        connRow,
        'ha-switch',
        'light.kitchen_ceiling',
        true,
      );
      expect(noHouse).toBeNull();

      // 2. Set up House using this HA connection, and rename the room and light in House.
      const setupRes = await owner.request('house.setup', {
        params: B,
        body: { name: 'Our House', connectionIds: [haConnId] },
      });
      const setup = ok<HouseSetupResponse>(setupRes);
      const sourceId = setup.sources[0]?.id;
      if (!sourceId) throw new Error('expected HA source');

      const svc = houseServiceFor(m.t.services);
      await waitFor(() => svc.ha.rawStateOf(sourceId, 'light.kitchen_ceiling'));

      const kitchenRoom = setup.rooms.find((r) => r.name === 'Kitchen');
      if (!kitchenRoom) throw new Error('expected Kitchen room');

      const devsRes = await owner.request('house.devices', { params: B, query: { limit: 60 } });
      const devs = ok<{ devices: Array<{ id: string; name: string }> }>(devsRes).devices;
      const kitchenLight = devs.find((d) => d.name === 'Kitchen ceiling');
      if (!kitchenLight) throw new Error('expected Kitchen ceiling light');

      const renameRoomRes = await owner.request('house.rooms.set', {
        params: B,
        body: {
          revision: setup.revision,
          groups: setup.groups.map((g) => ({
            id: g.id,
            name: g.name,
            position: g.position,
            externalFloorId: g.externalFloorId,
          })),
          rooms: setup.rooms.map((r) => ({
            id: r.id,
            name: r.id === kitchenRoom.id ? 'Chef Kitchen' : r.name,
            groupId: r.groupId,
            icon: r.icon,
            position: r.position,
            externalAreaId: r.externalAreaId,
          })),
        },
      });
      expect(renameRoomRes.t, JSON.stringify(renameRoomRes)).toBe('result');

      const renameDevRes = await owner.request('house.devices.set', {
        params: B,
        body: { deviceId: kitchenLight.id, name: 'Overhead Bar' },
      });
      expect(renameDevRes.t, JSON.stringify(renameDevRes)).toBe('result');

      // 3. Push a live light update from HA; desk widgets read House's live state and renamed names.
      ha.pushState('light.kitchen_ceiling', 'on', { brightness: 128 });
      await waitFor(() => svc.ha.rawStateOf(sourceId, 'light.kitchen_ceiling')?.s === 'on');

      const widgets = createThingWidgets(m.t.services, {
        things: async () => [{ ref: thing, name: 'Home Assistant', catalogId: 'homeassistant' }],
        page: async (ctx, ref) => decorateHaThingPageFromHouse(m.t.services, ctx, ref, rawHaPage()),
        serverDown: async () => () => false,
        clock: () => NOW.getTime(),
      });

      const resolved = await widgets.resolve(widgetCtx, [
        { id: 'w_ctrl', type: 'panel', ref: thing, opts: { panel: 'controls' } },
        { id: 'w_rooms', type: 'panel', ref: thing, opts: { panel: 'rooms' } },
      ]);
      const ctrlResolved = resolved.get('w_ctrl');
      const roomsResolved = resolved.get('w_rooms');
      if (!ctrlResolved || !roomsResolved) throw new Error('expected resolved widgets');
      const ctrlView = as(ctrlResolved, 'list');
      expect(ctrlView.rows.find((r) => r.title === 'Overhead Bar')).toMatchObject({
        state: 'on',
        detail: 'On · 50 %',
      });
      // Unpinned Bedroom lamp is NOT injected into Favourites.
      expect(ctrlView.rows.some((r) => r.title === 'Bedroom lamp')).toBe(false);
      // Door-marked switch (`switch.side_gate`, doorKind: 'pulse') is drawn as a door with one confirmed Open button!
      const decoratedOwner = await decorateHaThingPageFromHouse(m.t.services, widgetCtx, thing, rawHaPage());
      const ownerControls = decoratedOwner.tabs[0]?.panels.find((p) => p.id === 'controls');
      expect(ownerControls?.kind).toBe('controls');
      if (ownerControls?.kind === 'controls') {
        const gateCtrl = ownerControls.groups
          .flatMap((g) => g.items)
          .find((i) => i.id === 'switch.side_gate');
        expect(gateCtrl).toMatchObject({ icon: 'door', private: true });
        expect(gateCtrl?.toggle).toBeUndefined();
        expect(gateCtrl?.buttons?.[0]).toMatchObject({
          label: 'Open',
          icon: 'open',
          action: 'ha-switch',
          value: true,
          allowed: true,
        });
        expect(gateCtrl?.buttons?.[0]?.confirm).toBeDefined();
      }
      const roomsView = as(roomsResolved, 'list');
      expect(roomsView.rows).toContainEqual(
        expect.objectContaining({ title: 'Chef Kitchen', meta: '22.5 °C' }),
      );
      // Bedroom thermostat is in °F (68 °F) and House is °C -> Rooms panel converts to 20.0 °C!
      expect(roomsView.rows).toContainEqual(expect.objectContaining({ title: 'Bedroom', meta: '20.0 °C' }));

      // 4. Member viewer sees ONLY their permitted desk widgets (light yes; locks, pulse doors, cameras hidden).
      const memberId = newId('principal');
      const kp = generateKeypair();
      await m.t.services.db.insert(principals).values({
        id: memberId,
        burrowId: TEST_BURROW_ID,
        kind: 'person',
        name: 'Sam Member',
        shortName: 'Sam',
        handle: 'sam-ha-desk',
        publicKey: kp.publicKey,
        fingerprint: fingerprintOf(kp.publicKey),
        secretKeyEnc: m.t.services.custody.encrypt(memberId, kp.secretKey),
        memberAccess: 'talk',
        createdAt: m.t.services.clock(),
      });
      await m.t.services.db.insert(housePermissions).values({
        houseId: setup.houseId,
        principalId: memberId,
        permissions: { see: true, use: true, doors: false, cameras: false, alerts: false, technical: false },
        defaultForYou: [],
        updatedAt: m.t.services.clock(),
      });
      const memberPrincipal = await loadPrincipalRow(m.t.services.db, memberId);
      if (!memberPrincipal) throw new Error('expected member principal');
      const memberPage = await decorateHaThingPageFromHouse(
        m.t.services,
        {
          ...widgetCtx,
          viewer: { burrowId: TEST_BURROW_ID, accountId: 'acc_sam_member', principal: memberPrincipal },
        },
        thing,
        rawHaPage(),
      );
      const memberControls = memberPage.tabs[0]?.panels.find((p) => p.id === 'controls');
      expect(memberControls?.kind).toBe('controls');
      if (memberControls?.kind === 'controls') {
        const ids = memberControls.groups.flatMap((g) => g.items).map((i) => i.id);
        expect(ids).toContain('light.kitchen_ceiling');
        expect(ids).not.toContain('lock.back_door');
        expect(ids).not.toContain('switch.side_gate');
      }
      expect(memberPage.tabs[0]?.panels.some((p) => p.id === 'cameras')).toBe(false);

      // 5. Real session `things.action` requests route through House:
      //    - Everyday light switch -> `house.act`
      const switchRes = await owner.request('things.action', {
        params: { ...B, thing },
        body: { action: 'ha-switch', target: 'light.kitchen_ceiling', value: false },
      });
      expect(ok<{ message: string }>(switchRes).message).toContain('Turned off Overhead Bar');
      expect(ha.calls.at(-1)).toEqual({
        domain: 'light',
        service: 'turn_off',
        data: { entity_id: 'light.kitchen_ceiling' },
      });

      //    - Door-marked switch (`doorKind: 'pulse'`) -> `house.door` with ONE audit event titled `Opened …` (no duplicate `thing.action`)
      const beforeGateSeq =
        (
          await m.t.services.db
            .select({ seq: events.seq })
            .from(events)
            .where(eq(events.burrowId, TEST_BURROW_ID))
            .orderBy(desc(events.seq))
            .limit(1)
        )[0]?.seq ?? 0;

      const gateRes = await owner.request('things.action', {
        params: { ...B, thing },
        body: { action: 'ha-switch', target: 'switch.side_gate', value: true },
      });
      expect(ok<{ message: string }>(gateRes).message).toContain('Opened Side gate');
      expect(ha.calls.at(-1)).toEqual({
        domain: 'switch',
        service: 'turn_on',
        data: { entity_id: 'switch.side_gate' },
      });
      const gateEvents = (
        await m.t.services.db
          .select({ seq: events.seq, type: events.type, text: events.text })
          .from(events)
          .where(eq(events.burrowId, TEST_BURROW_ID))
          .orderBy(desc(events.seq))
      ).filter((e) => e.seq > beforeGateSeq && e.text !== null);
      expect(gateEvents).toHaveLength(1);
      expect(gateEvents[0]).toMatchObject({ type: 'house.door_acted', text: 'Opened Side gate' });

      //    - Lock (`ha-lock`) -> `house.door` with ONE audit event titled `Unlocked …` (no duplicate `thing.action`)
      const beforeLockSeq = gateEvents[0]?.seq ?? beforeGateSeq;
      const lockRes = await owner.request('things.action', {
        params: { ...B, thing },
        body: { action: 'ha-lock', target: 'lock.back_door', value: 'unlock' },
      });
      expect(ok<{ message: string }>(lockRes).message).toContain('Unlocked Back door lock');
      expect(ha.calls.at(-1)).toEqual({
        domain: 'lock',
        service: 'unlock',
        data: { entity_id: 'lock.back_door' },
      });
      const lockEvents = (
        await m.t.services.db
          .select({ seq: events.seq, type: events.type, text: events.text })
          .from(events)
          .where(eq(events.burrowId, TEST_BURROW_ID))
          .orderBy(desc(events.seq))
      ).filter((e) => e.seq > beforeLockSeq && e.text !== null);
      expect(lockEvents).toHaveLength(1);
      expect(lockEvents[0]?.type).toBe('house.door_acted');
      expect(lockEvents[0]?.text).toMatch(/^Unlocked /);

      //    - Climate `ha-temp` on a °F thermostat in a °C house converts cleanly without out-of-range failure
      const tempRes = await owner.request('things.action', {
        params: { ...B, thing },
        body: { action: 'ha-temp', target: 'climate.hall_thermostat', value: 72 },
      });
      expect(ok<{ message: string }>(tempRes).message).toContain('72 °F');
      expect(ha.calls.at(-1)).toEqual({
        domain: 'climate',
        service: 'set_temperature',
        data: { entity_id: 'climate.hall_thermostat', temperature: 72 },
      });

      const recorded = await m.t.services.db
        .select()
        .from(houseActions)
        .where(eq(houseActions.burrowId, TEST_BURROW_ID))
        .orderBy(desc(houseActions.createdAt));
      expect(recorded.slice(0, 4).map((r) => ({ op: r.op, state: r.state }))).toEqual([
        { op: 'house.act', state: 'done' },
        { op: 'house.door', state: 'done' },
        { op: 'house.door', state: 'done' },
        { op: 'house.act', state: 'done' },
      ]);
      expect(recorded.slice(0, 4).every((r) => Boolean(r.haContextId?.startsWith('ctx_ha_')))).toBe(true);

      // 6. Hidden device in House still works via Home Assistant's direct path; gone device is still refused!
      const bedroomLamp = devs.find((d) => d.name === 'Bedroom lamp');
      if (!bedroomLamp) throw new Error('expected Bedroom lamp');
      const hideRes = await owner.request('house.devices.set', {
        params: B,
        body: { deviceId: bedroomLamp.id, hidden: true },
      });
      expect(hideRes.t, JSON.stringify(hideRes)).toBe('result');

      const beforeHiddenHttp = ha.httpCalls.length;
      const hiddenDirectRes = await owner.request('things.action', {
        params: { ...B, thing },
        body: { action: 'ha-switch', target: 'light.bedroom_lamp', value: false },
      });
      expect(ok<{ message: string }>(hiddenDirectRes).message).toContain('Turned off');
      expect(ha.httpCalls.length).toBe(beforeHiddenHttp + 1);
      expect(ha.httpCalls.at(-1)).toEqual({
        path: '/api/services/light/turn_off',
        body: { entity_id: 'light.bedroom_lamp' },
      });

      // Mark the device gone: gone devices stay refused rather than falling back to direct HA.
      await m.t.services.db
        .update(houseDevices)
        .set({ hidden: false, goneAt: m.t.services.clock() })
        .where(eq(houseDevices.id, bedroomLamp.id));
      const goneRes = await owner.request('things.action', {
        params: { ...B, thing },
        body: { action: 'ha-switch', target: 'light.bedroom_lamp', value: false },
      });
      expect(goneRes).toMatchObject({ t: 'error', code: 'bad_request' });

      // 7. Read-only House source keeps HA's own working buttons on desk widgets AND lets `things.action` run directly!
      await m.t.services.db
        .update(houseSources)
        .set({ readOnly: true })
        .where(and(eq(houseSources.id, sourceId), eq(houseSources.burrowId, TEST_BURROW_ID)));

      const roDecorated = await decorateHaThingPageFromHouse(m.t.services, widgetCtx, thing, rawHaPage());
      const roControls = roDecorated.tabs[0]?.panels.find((p) => p.id === 'controls');
      expect(roControls?.kind).toBe('controls');
      if (roControls?.kind === 'controls') {
        expect(roControls.groups[0]?.title).toBe('Chef Kitchen');
        const lightCtrl = roControls.groups
          .flatMap((g) => g.items)
          .find((i) => i.id === 'light.kitchen_ceiling');
        expect(lightCtrl).toMatchObject({
          label: 'Overhead Bar',
          toggle: { action: 'ha-switch', target: 'light.kitchen_ceiling', allowed: true },
        });
      }

      const beforeHttpCount = ha.httpCalls.length;
      const directRes = await owner.request('things.action', {
        params: { ...B, thing },
        body: { action: 'ha-switch', target: 'light.kitchen_ceiling', value: true },
      });
      expect(ok<{ message: string }>(directRes).message).toContain('Turned on');
      expect(ha.httpCalls.length).toBe(beforeHttpCount + 1);
      expect(ha.httpCalls.at(-1)).toEqual({
        path: '/api/services/light/turn_on',
        body: { entity_id: 'light.kitchen_ceiling' },
      });

      // 8. After removing House, the HA connection falls back cleanly to non-House behavior.
      const rmRes = await owner.request('house.remove', {
        params: B,
        body: { name: 'Our House' },
      });
      expect(rmRes.t, JSON.stringify(rmRes)).toBe('result');
      const afterRemove = await decorateHaThingPageFromHouse(m.t.services, widgetCtx, thing, rawHaPage());
      expect(afterRemove.tabs[0]?.panels[0]).toMatchObject({
        kind: 'controls',
        groups: [{ title: 'Raw HA Area' }],
      });
      expect(
        await tryHaControlViaHouse(m.t.services, viewer, connRow, 'ha-switch', 'light.kitchen_ceiling', true),
      ).toBeNull();
    } finally {
      await owner.close();
    }
  });
});
