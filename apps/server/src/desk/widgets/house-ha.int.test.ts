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
import { type HouseSetupResponse, type ThingPage, thingId } from '@whombat/core';
import { desc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WebSocket, WebSocketServer } from 'ws';
import { catalogConnections, houseActions } from '../../db/schema/index';
import type { RawHaArea, RawHaDevice, RawHaEntity, RawHaExtendedEntity } from '../../house/ha-mapper';
import { bindHouseService, closeHouseService } from '../../house/index';
import { HouseService, houseServiceFor, setHouseServiceForTest } from '../../house/service';
import { loadPrincipalRow } from '../../read/principals';
import { IDS, TEST_BURROW_ID } from '../../seed/test-world';
import { insertConnection } from '../../test/connections';
import { useManagedRuntime } from '../../test/managed';
import { runThingAction } from '../../things/actions';
import { HaLivePool, haLivePoolFor, setHaLivePoolForTest } from '../../things/kinds/ha-live';
import { bufferMessages, haSession, type OpenHomeAssistantOptions } from '../../things/kinds/ha-socket';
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
  pushState(entityId: string, state: string, attrs?: Record<string, unknown>, contextId?: string): void;
}

async function startMockHa(): Promise<MockHa> {
  const calls: Array<{ domain: string; service: string; data: Record<string, unknown> }> = [];
  const subs = new Map<WebSocket, Map<number, Set<string>>>();

  const areas: RawHaArea[] = [{ area_id: 'kitchen', name: 'Kitchen', floor_id: null, icon: null }];
  const devices: RawHaDevice[] = [
    { id: 'dev_klight', name: 'Kitchen ceiling', area_id: 'kitchen' },
    { id: 'dev_klock', name: 'Back door lock', area_id: 'kitchen' },
    { id: 'dev_ktemp', name: 'Kitchen temp', area_id: 'kitchen' },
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
      id: 'ent_klock',
      entity_id: 'lock.back_door',
      device_id: 'dev_klock',
      area_id: null,
      name: 'Back door',
      platform: 'zwave',
    },
    {
      id: 'ent_ktemp',
      entity_id: 'sensor.kitchen_temperature',
      device_id: 'dev_ktemp',
      area_id: null,
      name: 'Temperature',
      platform: 'zigbee',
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
    ['lock.back_door', { s: 'locked', a: { friendly_name: 'Back door lock' }, lc: 1_700_000_000 }],
    [
      'sensor.kitchen_temperature',
      {
        s: '22.5',
        a: { friendly_name: 'Kitchen temp', device_class: 'temperature', unit_of_measurement: '°C' },
        lc: 1_700_000_000,
      },
    ],
  ]);

  const server = createServer((_req, res) => {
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
        } else if (domain === 'lock' && service === 'unlock' && eid) {
          pushState(eid, 'unlocked', {}, contextId);
        } else if (domain === 'lock' && service === 'lock' && eid) {
          pushState(eid, 'locked', {}, contextId);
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

  haConnId = await insertConnection(m.t.services, {
    burrowId: TEST_BURROW_ID,
    catalogId: 'homeassistant',
    label: 'Home Assistant',
    handle: 'homeassistant',
    fields: { url: ha.url },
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
      const roomsView = as(roomsResolved, 'list');
      expect(roomsView.rows).toContainEqual(
        expect.objectContaining({ title: 'Chef Kitchen', meta: '22.5 °C' }),
      );

      // 4. Running `things.action` (`ha-switch` and `ha-lock`) routes through House (`house.act` / `house.door`)
      // and records `house_actions` with the Home Assistant context id.
      const switchOutcome = await runThingAction(
        m.t.services,
        viewer,
        thing,
        { action: 'ha-switch', target: 'light.kitchen_ceiling', value: false },
        TZ,
      );
      expect(switchOutcome.message).toContain('Turned off Overhead Bar');
      expect(ha.calls.at(-1)).toEqual({
        domain: 'light',
        service: 'turn_off',
        data: { entity_id: 'light.kitchen_ceiling' },
      });

      const lockOutcome = await runThingAction(
        m.t.services,
        viewer,
        thing,
        { action: 'ha-lock', target: 'lock.back_door', value: 'unlock' },
        TZ,
      );
      expect(lockOutcome.message).toContain('Back door lock');
      expect(ha.calls.at(-1)).toEqual({
        domain: 'lock',
        service: 'unlock',
        data: { entity_id: 'lock.back_door' },
      });

      const recorded = await m.t.services.db
        .select()
        .from(houseActions)
        .where(eq(houseActions.burrowId, TEST_BURROW_ID))
        .orderBy(desc(houseActions.createdAt));
      expect(recorded.length).toBeGreaterThanOrEqual(2);
      expect(recorded[0]).toMatchObject({
        op: 'house.door',
        state: 'done',
      });
      expect(recorded[0]?.haContextId).toMatch(/^ctx_ha_/);
      expect(recorded[1]).toMatchObject({
        op: 'house.act',
        state: 'done',
      });
      expect(recorded[1]?.haContextId).toMatch(/^ctx_ha_/);

      // 5. After removing House, the HA connection falls back cleanly to non-House behavior.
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
