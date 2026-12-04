/**
 * Postgres integration tests for Whombat House milestone 2: the Home Assistant inventory.
 *
 * Needs Postgres: exercises migration `0083_house_inventory`, sealed admin token storage & 24-hour
 * expiry/drop-on-close/housekeeping sweep, secret receipt redaction (`command_receipts`), commit-pipeline
 * owner decisions (`house_inventory_decisions`) surviving refreshes, on-demand `search/related` merged
 * with Whombat automations (`automations` + `automation_versions`), 64 KiB session-safe paging, and
 * older-app (minor < 46) / non-owner gating over the encrypted session dispatcher.
 */
import { createServer } from 'node:http';
import {
  type HouseInventoryDecideResponse,
  type HouseInventoryReadResponse,
  type HouseInventoryRefreshResponse,
  type HouseInventoryRelatedResponse,
  type HouseInventoryTokenResponse,
  type HouseStatusResponse,
  newId,
} from '@whombat/core';
import { SESSION_MAX_RESULT_BYTES } from '@whombat/protocol';
import { HOUSE_INVENTORY_MINOR, requestDigest } from '@whombat/protocol/session';
import { and, desc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WebSocket, WebSocketServer } from 'ws';
import {
  accounts,
  automations,
  automationVersions,
  commandReceipts,
  events,
  houseInventories,
  houseInventoryDecisions,
  principals,
} from '../db/schema/index';
import { IDS, TEST_BURROW_ID } from '../seed/test-world';
import { insertConnection } from '../test/connections';
import { useManagedRuntime } from '../test/managed';
import { HaLivePool, haLivePoolFor, setHaLivePoolForTest } from '../things/kinds/ha-live';
import {
  bufferMessages,
  HA_REGISTRY_MAX_BYTES,
  haSession,
  type OpenHomeAssistantOptions,
} from '../things/kinds/ha-socket';
import {
  HOMEKIT_DIAGNOSTICS_MAX_BYTES,
  HOUSE_INVENTORY_TOKEN_TTL_MS,
  openInventoryAdminToken,
  setInventoryRefreshDeadlineForTest,
  setInventoryRestFetcherForTest,
} from './ha-inventory';
import { bindHouseService, closeHouseService } from './index';
import {
  pruneExpiredInventoryTokens,
  readHaAppleHomeBridges,
  setInventoryRefreshJoinListenerForTest,
} from './inventory-reads';
import { HouseService, setHouseServiceForTest } from './service';

const B = { burrow: 'burrow-hq' };
const CONN_TOKEN = 'ha-conn-nonadmin-token';
const ADMIN_TOKEN = 'ha-admin-secret-canary-987654321';
const NONADMIN_CANDIDATE = 'ha-other-nonadmin-token';

async function startInventoryFakeHa() {
  const server = createServer();
  const wss = new WebSocketServer({ server, path: '/api/websocket' });
  let adminTokenAccepted = true;
  let largeMode = false;
  let extraAutomationCount = 0;
  let automationConfigGate: Promise<void> | null = null;
  let scriptConfigErrorCode: string | null = null;
  let failRegistry: 'devices' | 'entities' | 'areas' | null = null;
  let rejectManifestIntegrationsParam = false;
  let denySearchRelated = false;
  let statesGate: Promise<void> | null = null;
  const seenCommands: { type: string; admin: boolean; payload?: Record<string, unknown> }[] = [];

  const buildData = () => {
    // Real Home Assistant returns config entries without `options` or `data`.
    const configEntries: Record<string, unknown>[] = [
      { entry_id: 'ce_hue', domain: 'hue', title: 'Hue Bridge Maple', state: 'loaded', source: 'zeroconf' },
      { entry_id: 'ce_shelly', domain: 'shelly', title: 'Shelly Plug', state: 'loaded', source: 'zeroconf' },
      { entry_id: 'ce_mqtt', domain: 'mqtt', title: 'Mosquitto', state: 'loaded', source: 'user' },
      { entry_id: 'ce_tado', domain: 'tado', title: 'Tado Climate', state: 'loaded', source: 'user' },
      {
        entry_id: 'ce_custom',
        domain: 'maple_custom_solar',
        title: 'Maple Solar Custom',
        state: 'loaded',
        source: 'user',
      },
      {
        entry_id: 'ce_hk_bridge',
        domain: 'homekit',
        title: 'Maple HomeKit Bridge',
        state: 'loaded',
        source: 'user',
      },
      {
        entry_id: 'ce_hk_accessory',
        domain: 'homekit',
        title: 'Maple HomeKit Accessory',
        state: 'loaded',
        source: 'user',
      },
      { entry_id: 'ce_tpl', domain: 'template', title: 'Power total', state: 'loaded', source: 'user' },
    ];

    const devices: Record<string, unknown>[] = [
      {
        id: 'ha_dev_kitchen_light',
        name: 'Kitchen ceiling',
        manufacturer: 'Signify',
        model: 'LCT015',
        area_id: 'area_kitchen',
        primary_config_entry: 'ce_hue',
        config_entries: ['ce_hue'],
      },
      {
        id: 'ha_dev_living_light',
        name: 'Living ceiling',
        manufacturer: 'Signify',
        model: 'LCT015',
        area_id: 'area_living',
        labels: ['label_night'],
        primary_config_entry: 'ce_hue',
        config_entries: ['ce_hue'],
      },
      {
        id: 'ha_dev_z2m_sensor',
        name: 'Garden temp',
        manufacturer: 'Aqara',
        model: 'WSDCGQ11LM',
        area_id: 'area_garden',
        primary_config_entry: 'ce_mqtt',
        config_entries: ['ce_mqtt'],
        identifiers: [['mqtt', 'zigbee2mqtt_0x00158d0001aabbcc']],
      },
      {
        id: 'ha_dev_tado_trv',
        name: 'Living radiator',
        manufacturer: 'Tado',
        model: 'SRT01',
        area_id: 'area_living',
        primary_config_entry: 'ce_tado',
        config_entries: ['ce_tado'],
      },
    ];

    const entities: Record<string, unknown>[] = [
      {
        id: 'er_kitchen_light',
        entity_id: 'light.kitchen_ceiling',
        device_id: 'ha_dev_kitchen_light',
        config_entry_id: 'ce_hue',
        platform: 'hue',
        area_id: 'area_kitchen',
      },
      {
        id: 'er_living_light',
        entity_id: 'light.living_ceiling',
        device_id: 'ha_dev_living_light',
        config_entry_id: 'ce_hue',
        platform: 'hue',
      },
      {
        id: 'er_garden_temp',
        entity_id: 'sensor.garden_temp',
        device_id: 'ha_dev_z2m_sensor',
        config_entry_id: 'ce_mqtt',
        platform: 'mqtt',
        area_id: 'area_garden',
      },
      {
        id: 'er_tado_trv',
        entity_id: 'climate.living_radiator',
        device_id: 'ha_dev_tado_trv',
        config_entry_id: 'ce_tado',
        platform: 'tado',
        area_id: 'area_living',
      },
    ];

    const states: Record<string, unknown>[] = [
      { entity_id: 'light.kitchen_ceiling', state: 'on', attributes: { friendly_name: 'Kitchen ceiling' } },
      { entity_id: 'light.living_ceiling', state: 'off', attributes: { friendly_name: 'Living ceiling' } },
      { entity_id: 'sensor.garden_temp', state: '11.4', attributes: { friendly_name: 'Garden temp' } },
      {
        entity_id: 'climate.living_radiator',
        state: 'heat',
        attributes: { friendly_name: 'Living radiator' },
      },
      {
        entity_id: 'automation.evening_lights',
        state: 'on',
        attributes: { friendly_name: 'Evening lights' },
      },
      {
        entity_id: 'automation.living_lights_off',
        state: 'on',
        attributes: { friendly_name: 'Turn off all lights in the living room' },
      },
      {
        entity_id: 'automation.night_label',
        state: 'on',
        attributes: { friendly_name: 'Dim night lights' },
      },
      { entity_id: 'script.goodnight', state: 'off', attributes: { friendly_name: 'Goodnight' } },
      {
        entity_id: 'script.ground_floor_off',
        state: 'off',
        attributes: { friendly_name: 'Turn off ground floor' },
      },
      {
        entity_id: 'scene.dinner',
        state: '2026-12-01T18:00:00Z',
        attributes: { friendly_name: 'Dinner', entity_id: ['light.kitchen_ceiling'] },
      },
      { entity_id: 'input_boolean.vacation', state: 'off', attributes: { friendly_name: 'Vacation mode' } },
      { entity_id: 'timer.sprinkler', state: 'idle', attributes: { friendly_name: 'Sprinkler timer' } },
    ];

    for (let i = 0; i < extraAutomationCount; i++) {
      states.push({
        entity_id: `automation.extra_${String(i).padStart(4, '0')}`,
        state: 'on',
        attributes: { friendly_name: `Extra automation ${i}` },
      });
    }

    if (largeMode) {
      configEntries.push({
        entry_id: 'ce_knx_large',
        domain: 'knx',
        title: 'Whole House KNX Bus',
        state: 'loaded',
        source: 'user',
      });
      for (let i = 0; i < 180; i++) {
        const did = `ha_knx_dev_${String(i).padStart(4, '0')}`;
        devices.push({
          id: did,
          name: `KNX Channel ${i} Building North Wing Relay`,
          manufacturer: 'MDT',
          model: 'AKD-0401.02',
          area_id: 'area_living',
          primary_config_entry: 'ce_knx_large',
          config_entries: ['ce_knx_large'],
        });
        entities.push({
          id: `er_knx_${i}`,
          entity_id: `light.knx_channel_${i}`,
          device_id: did,
          config_entry_id: 'ce_knx_large',
          platform: 'knx',
          area_id: 'area_living',
        });
      }
      for (let i = 0; i < 45; i++) {
        const ceId = `ce_extra_shelly_${String(i).padStart(3, '0')}`;
        configEntries.push({
          entry_id: ceId,
          domain: 'shelly',
          title: `Shelly Dimmer Node ${i} Hallway Panel`,
          state: 'loaded',
          source: 'zeroconf',
        });
        const did = `ha_extra_shelly_${String(i).padStart(3, '0')}`;
        devices.push({
          id: did,
          name: `Shelly Dimmer ${i}`,
          manufacturer: 'Shelly',
          model: 'Plus Dimmer',
          area_id: 'area_kitchen',
          primary_config_entry: ceId,
          config_entries: [ceId],
        });
        entities.push({
          id: `er_sh_${i}`,
          entity_id: `light.shelly_dimmer_${i}`,
          device_id: did,
          config_entry_id: ceId,
          platform: 'shelly',
          area_id: 'area_kitchen',
        });
      }
    }

    return { configEntries, devices, entities, states };
  };

  const allManifests = [
    { domain: 'hue', name: 'Philips Hue', is_built_in: true, iot_class: 'local_push' },
    { domain: 'shelly', name: 'Shelly', is_built_in: true, iot_class: 'local_push' },
    { domain: 'knx', name: 'KNX', is_built_in: true, iot_class: 'local_push' },
    { domain: 'mqtt', name: 'MQTT', is_built_in: true, iot_class: 'local_push' },
    { domain: 'tado', name: 'Tado', is_built_in: true, iot_class: 'cloud_polling' },
    {
      domain: 'maple_custom_solar',
      name: 'Maple Solar Custom',
      is_built_in: false,
      iot_class: 'cloud_polling',
    },
    { domain: 'homekit', name: 'HomeKit Bridge', is_built_in: true, iot_class: 'local_push' },
    { domain: 'template', name: 'Template', is_built_in: true, iot_class: 'calculated' },
  ];

  wss.on('connection', (ws) => {
    let authed = false;
    let isAdmin = false;
    ws.send(JSON.stringify({ type: 'auth_required', ha_version: '2026.11.2' }));
    ws.on('message', (raw) => {
      const msg = JSON.parse(String(raw)) as Record<string, unknown>;
      if (!authed) {
        if (msg.type !== 'auth') return;
        const tok = msg.access_token;
        if (tok === CONN_TOKEN || tok === NONADMIN_CANDIDATE) {
          authed = true;
          isAdmin = false;
          ws.send(JSON.stringify({ type: 'auth_ok', ha_version: '2026.11.2' }));
        } else if (tok === ADMIN_TOKEN && adminTokenAccepted) {
          authed = true;
          isAdmin = true;
          ws.send(JSON.stringify({ type: 'auth_ok', ha_version: '2026.11.2' }));
        } else {
          ws.send(JSON.stringify({ type: 'auth_invalid', message: 'Invalid access token' }));
        }
        return;
      }

      const id = msg.id as number;
      const type = String(msg.type);
      seenCommands.push({ type, admin: isAdmin, payload: msg });
      const ok = (result: unknown) => {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ id, type: 'result', success: true, result }));
        }
      };
      const fail = (code: string, message = code) => {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ id, type: 'result', success: false, error: { code, message } }));
        }
      };
      const data = buildData();

      switch (type) {
        case 'auth/current_user':
          return ok({
            id: isAdmin ? 'usr_admin' : 'usr_nonadmin',
            name: isAdmin ? 'Maple Admin' : 'Whombat Reader',
            is_owner: isAdmin,
            is_admin: isAdmin,
          });
        case 'get_config':
          return ok({ version: '2026.11.2', state: 'RUNNING', unit_system: { temperature: '°C' } });
        case 'config/floor_registry/list':
          return ok([]);
        case 'config/area_registry/list':
          if (failRegistry === 'areas') return fail('unknown_error');
          return ok([
            { area_id: 'area_kitchen', name: 'Kitchen' },
            { area_id: 'area_living', name: 'Living room', floor_id: 'floor_ground' },
            { area_id: 'area_garden', name: 'Garden' },
          ]);
        case 'config/device_registry/list':
          if (failRegistry === 'devices') return fail('unknown_error');
          return ok(data.devices);
        case 'config/entity_registry/list':
          if (failRegistry === 'entities') return fail('unknown_error');
          return ok(data.entities);
        case 'config/entity_registry/get_entries':
          return ok({});
        case 'get_states': {
          const gate = statesGate;
          if (gate) {
            void gate.then(() => ok(data.states));
            return;
          }
          return ok(data.states);
        }
        case 'get_services':
          return ok({
            notify: {
              send_message: { name: 'Send message' },
              mobile_app_mara_phone: { name: 'Mara’s phone', description: 'Mobile push' },
            },
          });
        // Real Home Assistant opens config_entries/get, manifest/list, and search/related to non-admins.
        case 'config_entries/get':
          return ok(data.configEntries);
        case 'manifest/list': {
          const filterIntegrations = Array.isArray(msg.integrations) ? (msg.integrations as string[]) : null;
          if (filterIntegrations) {
            if (rejectManifestIntegrationsParam) return fail('invalid_format');
            const wanted = new Set(filterIntegrations);
            return ok(allManifests.filter((m) => wanted.has(m.domain)));
          }
          return ok(allManifests);
        }
        case 'automation/config': {
          if (!isAdmin) return fail('unauthorized');
          const reply = () => {
            if (msg.entity_id === 'automation.evening_lights') {
              return ok({
                config: {
                  alias: 'Evening lights',
                  triggers: [{ trigger: 'sun', event: 'sunset' }],
                  actions: [{ action: 'light.turn_on', target: { entity_id: 'light.kitchen_ceiling' } }],
                },
              });
            }
            if (msg.entity_id === 'automation.living_lights_off') {
              return ok({
                config: {
                  alias: 'Turn off all lights in the living room',
                  triggers: [{ trigger: 'time', at: '23:00:00' }],
                  actions: [{ action: 'light.turn_off', target: { area_id: 'area_living' } }],
                },
              });
            }
            if (msg.entity_id === 'automation.night_label') {
              return ok({
                config: {
                  alias: 'Dim night lights',
                  triggers: [{ trigger: 'time', at: '22:00:00' }],
                  actions: [{ action: 'light.turn_on', target: { label_id: 'label_night' } }],
                },
              });
            }
            if (typeof msg.entity_id === 'string' && msg.entity_id.startsWith('automation.extra_')) {
              return ok({
                config: {
                  alias: msg.entity_id,
                  triggers: [],
                  actions: [],
                },
              });
            }
            return fail('not_found');
          };
          const gate = automationConfigGate;
          if (gate) {
            void gate.then(reply);
            return;
          }
          return reply();
        }
        case 'script/config':
          if (!isAdmin) return fail('unauthorized');
          if (scriptConfigErrorCode) return fail(scriptConfigErrorCode);
          if (msg.entity_id === 'script.goodnight') {
            return ok({
              config: {
                alias: 'Goodnight',
                sequence: [{ action: 'light.turn_off', target: { entity_id: 'light.kitchen_ceiling' } }],
              },
            });
          }
          if (msg.entity_id === 'script.ground_floor_off') {
            return ok({
              config: {
                alias: 'Turn off ground floor',
                sequence: [{ service: 'light.turn_off', data: { floor_id: 'floor_ground' } }],
              },
            });
          }
          return fail('not_found');
        case 'search/related':
          if (denySearchRelated) return fail('unauthorized');
          if (msg.item_type === 'device' && msg.item_id === 'ha_dev_kitchen_light') {
            return ok({
              automation: ['automation.evening_lights'],
              script: ['script.goodnight'],
              scene: ['scene.dinner'],
              area: ['area_kitchen'],
              config_entry: ['ce_hue'],
              entity: ['light.kitchen_ceiling'],
            });
          }
          // Real HA `_async_search_device` does NOT return automations/scripts targeting via area/floor/label.
          if (msg.item_type === 'device' && msg.item_id === 'ha_dev_living_light') {
            return ok({
              area: ['area_living'],
              config_entry: ['ce_hue'],
              entity: ['light.living_ceiling'],
            });
          }
          return ok({});
        case 'subscribe_entities':
        case 'subscribe_events':
          return ok(null);
        case 'unsubscribe_events':
          return ok(null);
        case 'ping':
          return ws.send(JSON.stringify({ id, type: 'pong' }));
        default:
          return fail('unknown_command');
      }
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;

  return {
    port,
    seenCommands,
    setAdminTokenAccepted(v: boolean) {
      adminTokenAccepted = v;
    },
    setLargeMode(v: boolean) {
      largeMode = v;
    },
    setExtraAutomationCount(n: number) {
      extraAutomationCount = n;
    },
    setAutomationConfigGate(p: Promise<void> | null) {
      automationConfigGate = p;
    },
    setScriptConfigErrorCode(code: string | null) {
      scriptConfigErrorCode = code;
    },
    setFailRegistry(which: 'devices' | 'entities' | 'areas' | null) {
      failRegistry = which;
    },
    setRejectManifestIntegrationsParam(v: boolean) {
      rejectManifestIntegrationsParam = v;
    },
    setDenySearchRelated(v: boolean) {
      denySearchRelated = v;
    },
    setStatesGate(p: Promise<void> | null) {
      statesGate = p;
    },
    async close() {
      for (const c of wss.clients) c.terminate();
      await new Promise<void>((resolve) => wss.close(() => resolve()));
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

const m = useManagedRuntime({ seed: true });
let mara: Awaited<ReturnType<typeof m.enroll>>;
let fakeHa: Awaited<ReturnType<typeof startInventoryFakeHa>>;
let haConnId = '';
let houseId = '';
let haSourceId = '';
const openedPayloads: (number | undefined)[] = [];
const restFetchCalls: { path: string; maxBytes?: number }[] = [];
const capturedLogEntries: string[] = [];
let nowMs = Date.parse('2026-12-03T18:00:00.000Z');

async function okResult<T>(
  client: Awaited<ReturnType<typeof m.client>>,
  op: string,
  input: unknown,
  options?: { id?: string },
): Promise<T> {
  const ans = await client.request(op, input, options);
  if (ans.t !== 'result') {
    throw new Error(`${op} failed: ${JSON.stringify(ans)}`);
  }
  return ans.output as T;
}

beforeAll(async () => {
  fakeHa = await startInventoryFakeHa();
  mara = await m.enroll(IDS.mara);

  // Use a controllable clock so we can verify 24-hour token expiry deterministically without sleeping.
  m.t.services.clock = () => new Date(nowMs);

  // Capture all server log writes to assert the admin token never appears in any log line.
  const origLog = m.t.services.log as unknown as Record<string, unknown>;
  for (const lvl of ['trace', 'debug', 'info', 'warn', 'error', 'fatal'] as const) {
    const existing = origLog[lvl];
    if (typeof existing !== 'function') continue;
    const fn = existing.bind(origLog);
    origLog[lvl] = (...args: unknown[]) => {
      capturedLogEntries.push(
        args
          .map((a) => {
            try {
              return typeof a === 'string' ? a : JSON.stringify(a);
            } catch {
              return String(a);
            }
          })
          .join(' '),
      );
      return fn(...args);
    };
  }

  const pool = new HaLivePool(
    m.t.services,
    async (_services, _row, deadlineMs, options?: OpenHomeAssistantOptions) => {
      openedPayloads.push(options?.maxPayload);
      const ws = new WebSocket(`ws://127.0.0.1:${fakeHa.port}/api/websocket`, {
        maxPayload: options?.maxPayload,
      });
      const q = bufferMessages(ws);
      await new Promise<void>((resolve, reject) => {
        const t = setTimeout(() => reject(new Error('fake ha open timeout')), deadlineMs);
        ws.once('open', () => {
          clearTimeout(t);
          resolve();
        });
        ws.once('error', (err) => {
          clearTimeout(t);
          reject(err);
        });
      });
      return haSession(q, options?.accessToken ?? CONN_TOKEN, deadlineMs);
    },
    { backoffFirstMs: 30, backoffMaxMs: 100, subRetryFirstMs: 25, subRetryMaxMs: 60 },
  );
  setHaLivePoolForTest(m.t.services, pool);

  // Stub HomeKit diagnostics REST endpoint in Home Assistant's real download shape (`data["config-entry"].options`,
  // `data.bridge[<aid>].entity_id`, `data.accessory.entity_id`, and raw pyhap `data.accessories` that must be ignored).
  setInventoryRestFetcherForTest(m.t.services, async (_row, path, bearer, opts) => {
    restFetchCalls.push({ path, maxBytes: opts?.maxBytes });
    if (path === '/api/diagnostics/config_entry/ce_hk_bridge' && bearer === ADMIN_TOKEN) {
      return {
        ok: true,
        status: 200,
        json: {
          data: {
            'config-entry': {
              entry_id: 'ce_hk_bridge',
              domain: 'homekit',
              options: {
                mode: 'bridge',
                filter: { include_domains: ['light'], exclude_entities: [] },
              },
            },
            bridge: {
              '1': { aid: 1, display_name: 'Maple HomeKit Bridge' },
              '101': { aid: 101, entity_id: 'light.kitchen_ceiling', display_name: 'Kitchen ceiling' },
            },
            accessories: [{ aid: 999, entity_id: 'light.pyhap_raw_ignored', services: [] }],
          },
        },
      };
    }
    if (path === '/api/diagnostics/config_entry/ce_hk_accessory' && bearer === ADMIN_TOKEN) {
      return {
        ok: true,
        status: 200,
        json: {
          data: {
            'config-entry': {
              entry_id: 'ce_hk_accessory',
              domain: 'homekit',
              options: { mode: 'accessory' },
            },
            accessory: { aid: 1, entity_id: 'sensor.garden_temp', display_name: 'Garden temp' },
            accessories: [{ aid: 1, entity_id: 'sensor.pyhap_raw_ignored', services: [] }],
          },
        },
      };
    }
    return { ok: false, status: 403, json: null };
  });

  const houseSvc = new HouseService(m.t.services, { debounceMs: 40 });
  setHouseServiceForTest(m.t.services, houseSvc);
  bindHouseService(m.t.services);

  haConnId = await insertConnection(m.t.services, {
    catalogId: 'homeassistant',
    burrowId: TEST_BURROW_ID,
    label: 'Maple Home Assistant',
    fields: { url: `http://10.100.0.10:${fakeHa.port}` },
    secret: CONN_TOKEN,
  });

  const owner = await m.client(mara);
  const setup = await okResult<{
    houseId: string;
    sources: { id: string; engine: string }[];
  }>(owner, 'house.setup', {
    params: B,
    body: { name: 'Maple House', connectionIds: [haConnId] },
  });
  houseId = setup.houseId;
  haSourceId = setup.sources.find((s) => s.engine === 'homeassistant')?.id ?? '';
});

afterAll(async () => {
  setInventoryRefreshDeadlineForTest(m.t.services, null);
  setInventoryRestFetcherForTest(m.t.services, null);
  closeHouseService(m.t.services);
  haLivePoolFor(m.t.services).close();
  await fakeHa?.close();
});

describe('Whombat House Home Assistant inventory end-to-end', () => {
  it('reads without an admin token, reports missing parts, persists last read, and hides from older apps', async () => {
    const owner = await m.client(mara);
    const older = await m.client(mara, { minor: HOUSE_INVENTORY_MINOR - 1 });

    // Before first refresh, read opens cleanly with hasRead: false.
    const initial = await okResult<HouseInventoryReadResponse>(owner, 'house.inventory.read', {
      params: B,
      query: {},
    });
    expect(initial.hasRead).toBe(false);
    expect(initial.sourceId).toBe(haSourceId);
    expect(initial.hasAdminToken).toBe(false);
    expect(initial.summary).toBeNull();

    // Older app (< minor 46) still sees House status, but gets not_found on every inventory op.
    const olderStatus = await okResult<HouseStatusResponse>(older, 'house.status', { params: B });
    expect(olderStatus.exists).toBe(true);
    for (const [op, input] of [
      ['house.inventory.read', { params: B, query: {} }],
      ['house.inventory.refresh', { params: B, body: {} }],
      ['house.inventory.token', { params: B, body: { token: null } }],
      [
        'house.inventory.decide',
        { params: B, body: { itemKind: 'integration', itemKey: 'entry:ce_hue', decision: 'drop' } },
      ],
      ['house.inventory.related', { params: B, query: { haDeviceId: 'ha_dev_kitchen_light' } }],
    ] as const) {
      const denied = await older.request(op, input);
      expect(denied.t, op).toBe('error');
      if (denied.t === 'error') expect(denied.code, op).toBe('not_found');
    }

    // Refresh without an admin token: auth/current_user says is_admin: false, config_entries/get and
    // manifest/list succeed as in real HA, while automation/script configs and HomeKit diagnostics are missing.
    fakeHa.seenCommands.length = 0;
    const limited = await okResult<HouseInventoryRefreshResponse>(owner, 'house.inventory.refresh', {
      params: B,
      body: {},
    });
    expect(limited.readWithAdminToken).toBe(false);
    expect(limited.hasAdminToken).toBe(false);
    expect(limited.missingParts).toEqual(['automation_configs', 'homekit_filters', 'script_configs']);
    // Bulk read opened with 32 MiB limit, checked auth/current_user, passed domains to manifest/list, and skipped search/related.
    expect(openedPayloads).toContain(HA_REGISTRY_MAX_BYTES);
    expect(fakeHa.seenCommands.some((c) => c.type === 'auth/current_user')).toBe(true);
    const manifestCall = fakeHa.seenCommands.find((c) => c.type === 'manifest/list');
    expect(Array.isArray(manifestCall?.payload?.integrations)).toBe(true);
    expect(fakeHa.seenCommands.some((c) => c.type === 'search/related')).toBe(false);

    // Subsequent read serves the persisted snapshot immediately without touching Home Assistant.
    fakeHa.seenCommands.length = 0;
    const stored = await okResult<HouseInventoryReadResponse>(owner, 'house.inventory.read', {
      params: B,
      query: { section: 'integrations' },
    });
    expect(fakeHa.seenCommands).toHaveLength(0);
    expect(stored.hasRead).toBe(true);
    expect(stored.readAt).toBe(limited.readAt);
    expect(stored.page.section).toBe('integrations');
    if (stored.page.section === 'integrations') {
      expect(stored.page.integrations.find((i) => i.domain === 'hue')?.nativeIntegration).toBe('hue');
      expect(stored.page.integrations.find((i) => i.zigbee2mqtt)?.nativeIntegration).toBe('zigbee');
    }
  });

  it('validates, seals, hides, and enforces the 24-hour lifetime and drop-on-close of the admin token', async () => {
    const owner = await m.client(mara);

    // 1. Invalid token -> rejected, nothing stored.
    const badAuth = await owner.request('house.inventory.token', {
      params: B,
      body: { token: 'definitely-wrong-token' },
    });
    expect(badAuth.t).toBe('error');
    if (badAuth.t === 'error') {
      expect((badAuth.details as Record<string, unknown> | undefined)?.code).toBe('admin_token_rejected');
    }

    // 2. Valid non-admin token -> refused as not_admin, nothing stored.
    const nonAdmin = await owner.request('house.inventory.token', {
      params: B,
      body: { token: NONADMIN_CANDIDATE },
    });
    expect(nonAdmin.t).toBe('error');
    if (nonAdmin.t === 'error') {
      expect((nonAdmin.details as Record<string, unknown> | undefined)?.code).toBe('admin_token_not_admin');
    }

    // 3. Valid admin token -> stored sealed, valid 24 hours, NEVER returned, logged, or put in receipts/events.
    capturedLogEntries.length = 0;
    const tokenReqId = `req_${newId('event').slice(4)}aaaa`;
    const setRes = await okResult<HouseInventoryTokenResponse>(
      owner,
      'house.inventory.token',
      { params: B, body: { token: ADMIN_TOKEN } },
      { id: tokenReqId },
    );
    expect(setRes.hasAdminToken).toBe(true);
    expect(setRes.adminTokenExpiresAt).toBe(new Date(nowMs + HOUSE_INVENTORY_TOKEN_TTL_MS).toISOString());
    expect(JSON.stringify(setRes)).not.toContain(ADMIN_TOKEN);

    // Check DB row: sealed ciphertext differs from plaintext and opens only with right AAD.
    const [invRow] = await m.t.services.db
      .select()
      .from(houseInventories)
      .where(and(eq(houseInventories.houseId, houseId), eq(houseInventories.sourceId, haSourceId)));
    const sealedEnc = invRow?.adminTokenEnc ?? '';
    expect(sealedEnc).toBeTruthy();
    expect(sealedEnc).not.toContain(ADMIN_TOKEN);
    expect(openInventoryAdminToken(m.t.services.custody, houseId, haSourceId, sealedEnc)).toBe(ADMIN_TOKEN);
    expect(openInventoryAdminToken(m.t.services.custody, houseId, 'hsr_wrongsource1', sealedEnc)).toBeNull();

    // Check secret receipt redaction: command_receipts keeps neither input digest nor token.
    const [receipt] = await m.t.services.db
      .select()
      .from(commandReceipts)
      .where(eq(commandReceipts.requestId, tokenReqId));
    expect(receipt).toBeDefined();
    expect(receipt?.digest).toBe(requestDigest('house.inventory.token', null));
    expect(JSON.stringify(receipt)).not.toContain(ADMIN_TOKEN);

    // Check audit events and server logs contain zero occurrences of the admin token.
    const recentEvents = await m.t.services.db
      .select()
      .from(events)
      .orderBy(desc(events.createdAt))
      .limit(20);
    expect(JSON.stringify(recentEvents)).not.toContain(ADMIN_TOKEN);
    expect(capturedLogEntries.join('\n')).not.toContain(ADMIN_TOKEN);

    // 4. Refresh with the held admin token reads full config entries, manifests, configs, and both HomeKit bridges.
    fakeHa.seenCommands.length = 0;
    const full = await okResult<HouseInventoryRefreshResponse>(owner, 'house.inventory.refresh', {
      params: B,
      body: {},
    });
    expect(full.readWithAdminToken).toBe(true);
    expect(full.hasAdminToken).toBe(true);
    expect(full.missingParts).toEqual([]);
    expect(JSON.stringify(full)).not.toContain(ADMIN_TOKEN);
    expect(fakeHa.seenCommands.some((c) => c.type === 'search/related')).toBe(false);

    const readCustom = await okResult<HouseInventoryReadResponse>(owner, 'house.inventory.read', {
      params: B,
      query: { section: 'integrations', takeover: 'custom' },
    });
    expect(JSON.stringify(readCustom)).not.toContain(ADMIN_TOKEN);
    expect(readCustom.page.section).toBe('integrations');
    if (readCustom.page.section === 'integrations') {
      expect(readCustom.page.integrations).toHaveLength(1);
      expect(readCustom.page.integrations[0]).toMatchObject({
        domain: 'maple_custom_solar',
        custom: true,
        takeover: 'none',
      });
    }

    const readHomeKit = await okResult<HouseInventoryReadResponse>(owner, 'house.inventory.read', {
      params: B,
      query: { section: 'apple_home' },
    });
    expect(readHomeKit.page.section).toBe('apple_home');
    if (readHomeKit.page.section === 'apple_home') {
      expect(readHomeKit.page.appleHomeBridges).toHaveLength(2);
      const bridgeEntry = readHomeKit.page.appleHomeBridges.find((b) => b.entryId === 'ce_hk_bridge');
      const accessoryEntry = readHomeKit.page.appleHomeBridges.find((b) => b.entryId === 'ce_hk_accessory');
      expect(bridgeEntry).toMatchObject({
        mode: 'bridge',
        filterReadable: true,
        exposedEntityCount: 1,
        sampleEntities: ['light.kitchen_ceiling'],
      });
      expect(accessoryEntry).toMatchObject({
        mode: 'accessory',
        filterReadable: true,
        exposedEntityCount: 1,
        sampleEntities: ['sensor.garden_temp'],
      });
    }

    // 5. Explicit drop on close (`token: null`) clears the sealed token immediately.
    const dropped = await okResult<HouseInventoryTokenResponse>(owner, 'house.inventory.token', {
      params: B,
      body: { token: null },
    });
    expect(dropped.hasAdminToken).toBe(false);
    expect(dropped.adminTokenExpiresAt).toBeNull();

    const [afterDrop] = await m.t.services.db
      .select()
      .from(houseInventories)
      .where(and(eq(houseInventories.houseId, houseId), eq(houseInventories.sourceId, haSourceId)));
    expect(afterDrop?.adminTokenEnc).toBeNull();
    expect(afterDrop?.adminTokenExpiresAt).toBeNull();

    // 6. Expiry after 24 hours: set token again, advance clock 24h + 1s -> read & housekeeping drop it.
    await okResult<HouseInventoryTokenResponse>(owner, 'house.inventory.token', {
      params: B,
      body: { token: ADMIN_TOKEN },
    });
    nowMs += HOUSE_INVENTORY_TOKEN_TTL_MS + 1_000;
    const afterExpiry = await okResult<HouseInventoryReadResponse>(owner, 'house.inventory.read', {
      params: B,
      query: {},
    });
    expect(afterExpiry.hasAdminToken).toBe(false);
    expect(afterExpiry.adminTokenExpiresAt).toBeNull();

    const [afterExpiryRow] = await m.t.services.db
      .select()
      .from(houseInventories)
      .where(and(eq(houseInventories.houseId, houseId), eq(houseInventories.sourceId, haSourceId)));
    expect(afterExpiryRow?.adminTokenEnc).toBeNull();

    // Also test housekeeping sweep clears expired tokens directly.
    await okResult<HouseInventoryTokenResponse>(owner, 'house.inventory.token', {
      params: B,
      body: { token: ADMIN_TOKEN },
    });
    nowMs += HOUSE_INVENTORY_TOKEN_TTL_MS + 5_000;
    const pruned = await pruneExpiredInventoryTokens(m.t.services, new Date(nowMs));
    expect(pruned).toBe(1);

    // 7. Revoked admin token on HA is dropped cleanly on refresh.
    await okResult<HouseInventoryTokenResponse>(owner, 'house.inventory.token', {
      params: B,
      body: { token: ADMIN_TOKEN },
    });
    fakeHa.setAdminTokenAccepted(false);
    const revokedRefresh = await owner.request('house.inventory.refresh', { params: B, body: {} });
    expect(revokedRefresh.t).toBe('error');
    if (revokedRefresh.t === 'error') {
      expect((revokedRefresh.details as Record<string, unknown> | undefined)?.code).toBe(
        'admin_token_rejected',
      );
    }
    const [afterRevokeRow] = await m.t.services.db
      .select()
      .from(houseInventories)
      .where(and(eq(houseInventories.houseId, houseId), eq(houseInventories.sourceId, haSourceId)));
    expect(afterRevokeRow?.adminTokenEnc).toBeNull();
    fakeHa.setAdminTokenAccepted(true);

    // Final log check after entire token lifecycle.
    expect(capturedLogEntries.join('\n')).not.toContain(ADMIN_TOKEN);
  });

  it('persists owner decisions through the commit pipeline across refreshes and computes on-demand dependants', async () => {
    const owner = await m.client(mara);

    await okResult<HouseInventoryTokenResponse>(owner, 'house.inventory.token', {
      params: B,
      body: { token: ADMIN_TOKEN },
    });
    await okResult<HouseInventoryRefreshResponse>(owner, 'house.inventory.refresh', {
      params: B,
      body: {},
    });

    // Save decisions: drop custom integration, keep Tado in HA with note.
    const dec1 = await okResult<HouseInventoryDecideResponse>(owner, 'house.inventory.decide', {
      params: B,
      body: {
        itemKind: 'integration',
        itemKey: 'entry:ce_custom',
        decision: 'drop',
        note: 'Replaced by Whombat weather',
      },
    });
    expect(dec1).toMatchObject({
      itemKind: 'integration',
      itemKey: 'entry:ce_custom',
      decision: 'drop',
      status: 'decided',
      note: 'Replaced by Whombat weather',
    });
    expect(dec1.summary?.integrations.drop).toBe(1);

    const dec2 = await okResult<HouseInventoryDecideResponse>(owner, 'house.inventory.decide', {
      params: B,
      body: {
        itemKind: 'integration',
        itemKey: 'entry:ce_tado',
        decision: 'keep_in_ha',
      },
    });
    expect(dec2.status).toBe('decided');
    expect(dec2.summary?.integrations.keepInHa).toBe(1);

    // Refreshing the inventory preserves all decisions in `house_inventory_decisions`.
    const refreshed = await okResult<HouseInventoryRefreshResponse>(owner, 'house.inventory.refresh', {
      params: B,
      body: {},
    });
    expect(refreshed.summary.integrations.decided).toBe(2);
    expect(refreshed.summary.integrations.drop).toBe(1);
    expect(refreshed.summary.integrations.keepInHa).toBe(1);

    // Clear a decision -> item returns to blocking and row is removed.
    const cleared = await okResult<HouseInventoryDecideResponse>(owner, 'house.inventory.decide', {
      params: B,
      body: {
        itemKind: 'integration',
        itemKey: 'entry:ce_custom',
        decision: null,
      },
    });
    expect(cleared.status).toBe('blocking');
    expect(cleared.decision).toBeNull();
    const dbDecs = await m.t.services.db
      .select()
      .from(houseInventoryDecisions)
      .where(eq(houseInventoryDecisions.houseId, houseId));
    expect(dbDecs).toHaveLength(1);
    expect(dbDecs[0]?.itemKey).toBe('entry:ce_tado');

    // Seed a published Whombat automation watching `light.kitchen_ceiling` (`home_state` trigger).
    const autoId = newId('automation');
    const autoPrincipalId = newId('principal');
    const now = new Date(nowMs);
    await m.t.services.db.insert(principals).values({
      id: autoPrincipalId,
      burrowId: TEST_BURROW_ID,
      kind: 'system',
      name: 'Kitchen watcher',
      handle: `auto_${autoId.slice(-6)}`,
      publicKey: '00'.repeat(32),
      fingerprint: '0000 0000',
      secretKeyEnc: 'v1:test_automation_principal_key',
      createdAt: now,
    });
    await m.t.services.db.insert(automations).values({
      id: autoId,
      burrowId: TEST_BURROW_ID,
      name: 'Alert if kitchen light left on',
      description: '',
      status: 'published',
      currentVersion: 1,
      principalId: autoPrincipalId,
      createdById: IDS.mara,
      createdAt: now,
      updatedAt: now,
    });
    await m.t.services.db.insert(automationVersions).values({
      automationId: autoId,
      n: 1,
      definition: {
        version: 1,
        conversationId: IDS.general,
        triggers: [
          {
            kind: 'home_state',
            connectionId: haConnId,
            entity: 'light.kitchen_ceiling',
            to: 'on',
            forMinutes: 60,
          },
        ],
        steps: [
          {
            id: 'step_1',
            kind: 'post_message',
            conversation: 'run',
            text: 'Kitchen light has been on for an hour.',
          },
        ],
        limits: { maxRunsPerHour: 2, maxSteps: 10 },
      } as never,
      definitionHash: 'hash_test_1',
      publishedById: IDS.mara,
      publishedAt: now,
    });

    // On-demand `house.inventory.related` combines HA `search/related`, Whombat automations, and Apple Home bridges!
    const rel = await okResult<HouseInventoryRelatedResponse>(owner, 'house.inventory.related', {
      params: B,
      query: { haDeviceId: 'ha_dev_kitchen_light' },
    });
    expect(rel.haAccessDenied).toBe(false);
    expect(rel.targetName).toBe('Kitchen ceiling');
    expect(rel.automations).toEqual([{ id: 'automation.evening_lights', name: 'Evening lights' }]);
    expect(rel.scripts).toEqual([{ id: 'script.goodnight', name: 'Goodnight' }]);
    expect(rel.scenes).toEqual([{ id: 'scene.dinner', name: 'Dinner' }]);
    expect(rel.areas).toEqual([{ id: 'area_kitchen', name: 'Kitchen' }]);
    expect(rel.configEntries).toEqual([{ id: 'ce_hue', name: 'Hue Bridge Maple' }]);
    expect(rel.whombatAutomations).toEqual([
      { automationId: autoId, name: 'Alert if kitchen light left on', enabled: true },
    ]);
    expect(rel.appleHomeBridges).toEqual([{ id: 'ce_hk_bridge', name: 'Maple HomeKit Bridge' }]);

    // Apple Home's “Start with what Home Assistant showed” reads the same stored bridges: the light bridge by its
    // filter, the accessory by its one entity.
    const haBridges = await readHaAppleHomeBridges(m.t.services, TEST_BURROW_ID);
    const lightBridge = haBridges?.find((b) => b.id === 'ce_hk_bridge');
    expect(lightBridge?.name).toBe('Maple HomeKit Bridge');
    expect(lightBridge?.entityIds).toContain('light.kitchen_ceiling');
    expect(lightBridge?.entityIds.every((e) => e.startsWith('light.'))).toBe(true);
    expect(haBridges?.find((b) => b.id === 'ce_hk_accessory')?.entityIds).toEqual(['sensor.garden_temp']);

    // Area, floor, and label targets (not returned by HA's `search/related`) still match the living-room light.
    const livingRel = await okResult<HouseInventoryRelatedResponse>(owner, 'house.inventory.related', {
      params: B,
      query: { haDeviceId: 'ha_dev_living_light' },
    });
    expect(livingRel.haAccessDenied).toBe(false);
    expect(livingRel.targetName).toBe('Living ceiling');
    expect(livingRel.automations).toEqual([
      { id: 'automation.night_label', name: 'Dim night lights' },
      { id: 'automation.living_lights_off', name: 'Turn off all lights in the living room' },
    ]);
    expect(livingRel.scripts).toEqual([{ id: 'script.ground_floor_off', name: 'Turn off ground floor' }]);

    // HomeKit diagnostics download used the 8 MiB cap.
    expect(
      restFetchCalls.some(
        (c) =>
          c.path === '/api/diagnostics/config_entry/ce_hk_bridge' &&
          c.maxBytes === HOMEKIT_DIAGNOSTICS_MAX_BYTES,
      ),
    ).toBe(true);

    // Without admin token, `search/related` still succeeds on real Home Assistant.
    await okResult<HouseInventoryTokenResponse>(owner, 'house.inventory.token', {
      params: B,
      body: { token: null },
    });
    const relNoAdmin = await okResult<HouseInventoryRelatedResponse>(owner, 'house.inventory.related', {
      params: B,
      query: { haDeviceId: 'ha_dev_kitchen_light' },
    });
    expect(relNoAdmin.haAccessDenied).toBe(false);
    expect(relNoAdmin.automations).toEqual([{ id: 'automation.evening_lights', name: 'Evening lights' }]);
    expect(relNoAdmin.whombatAutomations).toHaveLength(1);
    expect(relNoAdmin.appleHomeBridges).toHaveLength(1);

    // If Home Assistant denies `search/related`, it degrades cleanly while keeping Whombat + Apple Home dependants.
    fakeHa.setDenySearchRelated(true);
    try {
      const relDenied = await okResult<HouseInventoryRelatedResponse>(owner, 'house.inventory.related', {
        params: B,
        query: { haDeviceId: 'ha_dev_kitchen_light' },
      });
      expect(relDenied.haAccessDenied).toBe(true);
      expect(relDenied.automations).toEqual([]);
      expect(relDenied.whombatAutomations).toHaveLength(1);
      expect(relDenied.appleHomeBridges).toHaveLength(1);
    } finally {
      fakeHa.setDenySearchRelated(false);
    }

    // Invalid target (neither haDeviceId nor entityId) returns `invalid_target`.
    const badTarget = await owner.request('house.inventory.related', { params: B, query: {} });
    expect(badTarget.t).toBe('error');
    if (badTarget.t === 'error') {
      expect((badTarget.details as Record<string, unknown> | undefined)?.code).toBe('invalid_target');
    }
  });

  it('pages a large house over the encrypted session strictly under 64 KiB and rejects invalid cursors', async () => {
    const owner = await m.client(mara);
    fakeHa.setLargeMode(true);
    await okResult<HouseInventoryTokenResponse>(owner, 'house.inventory.token', {
      params: B,
      body: { token: ADMIN_TOKEN },
    });
    await okResult<HouseInventoryRefreshResponse>(owner, 'house.inventory.refresh', {
      params: B,
      body: {},
    });

    // Invalid cursor refused before loading.
    const badCursor = await owner.request('house.inventory.read', {
      params: B,
      query: { cursor: 'not-a-number' },
    });
    expect(badCursor.t).toBe('error');
    if (badCursor.t === 'error') {
      expect((badCursor.details as Record<string, unknown> | undefined)?.code).toBe('invalid_cursor');
    }

    // Walk all integrations pages over the encrypted session (each message must pass the 64 KiB wire cap).
    const seenIntKeys = new Set<string>();
    let cursor: string | null = null;
    let totalReported = 0;
    do {
      const res: HouseInventoryReadResponse = await okResult<HouseInventoryReadResponse>(
        owner,
        'house.inventory.read',
        {
          params: B,
          query: { section: 'integrations', limit: 50, ...(cursor ? { cursor } : {}) },
        },
      );
      const wireBytes = Buffer.byteLength(JSON.stringify(res), 'utf8');
      expect(wireBytes).toBeLessThan(SESSION_MAX_RESULT_BYTES);
      expect(res.page.section).toBe('integrations');
      if (res.page.section !== 'integrations') throw new Error('expected integrations');
      totalReported = res.page.total;
      for (const integ of res.page.integrations) {
        expect(seenIntKeys.has(integ.key)).toBe(false);
        seenIntKeys.add(integ.key);
      }
      cursor = res.page.nextCursor;
    } while (cursor !== null);
    expect(seenIntKeys.size).toBe(totalReported);
    expect(totalReported).toBeGreaterThanOrEqual(50);

    // Walk all 180 devices of the large KNX integration via `section: 'devices'`.
    const seenKnxDevs = new Set<string>();
    let devCursor: string | null = null;
    do {
      const res: HouseInventoryReadResponse = await okResult<HouseInventoryReadResponse>(
        owner,
        'house.inventory.read',
        {
          params: B,
          query: {
            section: 'devices',
            integrationKey: 'entry:ce_knx_large',
            limit: 50,
            ...(devCursor ? { cursor: devCursor } : {}),
          },
        },
      );
      expect(Buffer.byteLength(JSON.stringify(res), 'utf8')).toBeLessThan(SESSION_MAX_RESULT_BYTES);
      if (res.page.section !== 'devices') throw new Error('expected devices');
      for (const d of res.page.devices) {
        expect(seenKnxDevs.has(d.key)).toBe(false);
        seenKnxDevs.add(d.key);
      }
      devCursor = res.page.nextCursor;
    } while (devCursor !== null);
    expect(seenKnxDevs.size).toBe(180);

    // Clean up token and large mode.
    await okResult<HouseInventoryTokenResponse>(owner, 'house.inventory.token', {
      params: B,
      body: { token: null },
    });
    fakeHa.setLargeMode(false);
  });

  it('refuses household members and non-owner persons on every house.inventory.* op', async () => {
    const memberAccountId = newId('account');
    const memberPrincipalId = newId('principal');
    const nonOwnerAccountId = newId('account');
    const nonOwnerPrincipalId = newId('principal');
    const now = new Date(nowMs);
    await m.t.services.db.insert(accounts).values([
      {
        id: memberAccountId,
        email: 'member-inventory@example.com',
        name: 'Alex Member',
        createdAt: now,
        emailVerifiedAt: now,
      },
      {
        id: nonOwnerAccountId,
        email: 'nonowner-inventory@example.com',
        name: 'Pat Guest',
        createdAt: now,
        emailVerifiedAt: now,
      },
    ]);
    await m.t.services.db.insert(principals).values([
      {
        id: memberPrincipalId,
        burrowId: TEST_BURROW_ID,
        kind: 'person',
        name: 'Alex Member',
        handle: 'alex-member',
        publicKey: 'ed25519:member_inventory_key',
        fingerprint: 'fp_member_inv',
        secretKeyEnc: 'enc:member_inventory_secret',
        createdAt: new Date(nowMs + 10_000),
        accountId: memberAccountId,
        initials: 'AM',
        tone: 'sage',
        memberAccess: 'talk',
      },
      {
        id: nonOwnerPrincipalId,
        burrowId: TEST_BURROW_ID,
        kind: 'person',
        name: 'Pat Guest',
        handle: 'pat-guest',
        publicKey: 'ed25519:nonowner_inventory_key',
        fingerprint: 'fp_nonowner_inv',
        secretKeyEnc: 'enc:nonowner_inventory_secret',
        createdAt: new Date(nowMs + 20_000),
        accountId: nonOwnerAccountId,
        initials: 'PG',
        tone: 'slate',
        memberAccess: null,
      },
    ]);
    const member = await m.client(await m.enroll(memberPrincipalId));
    const nonOwner = await m.client(await m.enroll(nonOwnerPrincipalId));

    const ops = [
      ['house.inventory.read', { params: B, query: {} }],
      ['house.inventory.refresh', { params: B, body: {} }],
      ['house.inventory.token', { params: B, body: { token: ADMIN_TOKEN } }],
      [
        'house.inventory.decide',
        {
          params: B,
          body: { itemKind: 'integration', itemKey: 'entry:ce_hue', decision: 'keep_in_ha' },
        },
      ],
      ['house.inventory.related', { params: B, query: { haDeviceId: 'ha_dev_kitchen_light' } }],
    ] as const;

    try {
      // Household members are blocked at the session allowlist (owner-only ops hidden as `unknown_op`).
      for (const [op, payload] of ops) {
        const reply = await member.request(op, payload);
        expect(reply.t).toBe('error');
        if (reply.t === 'error') {
          expect(reply.code).toBe('unknown_op');
        }
      }
      // A non-owner person row bypassing the member filter is still refused by the route's owner check.
      for (const [op, payload] of ops) {
        const reply = await nonOwner.request(op, payload);
        expect(reply.t).toBe('error');
        if (reply.t === 'error') {
          expect(reply.code).toBe('not_allowed');
        }
      }
    } finally {
      member.close();
      nonOwner.close();
      await m.t.services.db.delete(principals).where(eq(principals.id, memberPrincipalId));
      await m.t.services.db.delete(principals).where(eq(principals.id, nonOwnerPrincipalId));
      await m.t.services.db.delete(accounts).where(eq(accounts.id, memberAccountId));
      await m.t.services.db.delete(accounts).where(eq(accounts.id, nonOwnerAccountId));
    }
  });

  it('enforces single-flight per source, overall refresh deadline, registry failure protection, non-not_found config errors, 300-cap, and manifest/list fallback', async () => {
    const owner = await m.client(mara);
    await okResult<HouseInventoryTokenResponse>(owner, 'house.inventory.token', {
      params: B,
      body: { token: ADMIN_TOKEN },
    });

    let releaseAutomationGate: () => void = () => undefined;
    try {
      // 1. `manifest/list` falls back to plain call when `{ integrations }` is rejected.
      fakeHa.seenCommands.length = 0;
      fakeHa.setRejectManifestIntegrationsParam(true);
      const fallbackRes = await okResult<HouseInventoryRefreshResponse>(owner, 'house.inventory.refresh', {
        params: B,
        body: {},
      });
      expect(fallbackRes.missingParts).toEqual([]);
      const manifestCalls = fakeHa.seenCommands.filter((c) => c.type === 'manifest/list');
      expect(manifestCalls).toHaveLength(2);
      expect(Array.isArray(manifestCalls[0]?.payload?.integrations)).toBe(true);
      expect(manifestCalls[1]?.payload?.integrations).toBeUndefined();
      fakeHa.setRejectManifestIntegrationsParam(false);

      // 2. Single-flight per source: await the second request actually joining via observer (no sleep).
      fakeHa.seenCommands.length = 0;
      let releaseStates: () => void = () => undefined;
      const gate = new Promise<void>((resolve) => {
        releaseStates = resolve;
      });
      let notifySecondJoined: () => void = () => undefined;
      const secondJoined = new Promise<void>((resolve) => {
        notifySecondJoined = resolve;
      });
      setInventoryRefreshJoinListenerForTest(m.t.services, () => notifySecondJoined());
      fakeHa.setStatesGate(gate);

      const p1 = okResult<HouseInventoryRefreshResponse>(owner, 'house.inventory.refresh', {
        params: B,
        body: {},
      });
      const p2 = okResult<HouseInventoryRefreshResponse>(owner, 'house.inventory.refresh', {
        params: B,
        body: {},
      });
      await secondJoined;
      releaseStates();
      fakeHa.setStatesGate(null);
      setInventoryRefreshJoinListenerForTest(m.t.services, null);

      const [r1, r2] = await Promise.all([p1, p2]);
      expect(r1.readAt).toBe(r2.readAt);
      expect(fakeHa.seenCommands.filter((c) => c.type === 'get_states')).toHaveLength(1);

      // 3. Failed device or entity registry read refuses with `source_unavailable` and preserves the good last read.
      const goodRead = await okResult<HouseInventoryReadResponse>(owner, 'house.inventory.read', {
        params: B,
        query: { section: 'devices' },
      });
      expect(goodRead.page.section).toBe('devices');
      if (goodRead.page.section !== 'devices') throw new Error('expected devices');
      const goodDeviceCount = goodRead.page.total;
      expect(goodDeviceCount).toBeGreaterThanOrEqual(4);

      for (const which of ['devices', 'entities'] as const) {
        fakeHa.setFailRegistry(which);
        const failed = await owner.request('house.inventory.refresh', { params: B, body: {} });
        expect(failed.t, which).toBe('error');
        if (failed.t === 'error') {
          expect((failed.details as Record<string, unknown> | undefined)?.code, which).toBe(
            'source_unavailable',
          );
        }
        const stillGood = await okResult<HouseInventoryReadResponse>(owner, 'house.inventory.read', {
          params: B,
          query: { section: 'devices' },
        });
        expect(stillGood.readAt).toBe(goodRead.readAt);
        expect(stillGood.page.total).toBe(goodDeviceCount);
      }

      // Failed area registry read marks `areas` missing while preserving area names from the previous snapshot.
      fakeHa.setFailRegistry('areas');
      const noAreasRes = await okResult<HouseInventoryRefreshResponse>(owner, 'house.inventory.refresh', {
        params: B,
        body: {},
      });
      expect(noAreasRes.missingParts).toContain('areas');
      const afterAreaFail = await okResult<HouseInventoryReadResponse>(owner, 'house.inventory.read', {
        params: B,
        query: { section: 'devices' },
      });
      expect(afterAreaFail.page.section).toBe('devices');
      if (afterAreaFail.page.section === 'devices') {
        expect(
          afterAreaFail.page.devices.find((d) => d.haDeviceId === 'ha_dev_kitchen_light')?.areaName,
        ).toBe('Kitchen');
        expect(afterAreaFail.page.devices.find((d) => d.haDeviceId === 'ha_dev_living_light')?.areaName).toBe(
          'Living room',
        );
      }
      fakeHa.setFailRegistry(null);

      // 4. Non-`not_found` per-entity config failure (`unknown_error`) marks `script_configs` missing.
      fakeHa.setScriptConfigErrorCode('unknown_error');
      const errScriptRes = await okResult<HouseInventoryRefreshResponse>(owner, 'house.inventory.refresh', {
        params: B,
        body: {},
      });
      expect(errScriptRes.missingParts).toContain('script_configs');
      fakeHa.setScriptConfigErrorCode(null);

      // 5. Overall refresh deadline: hold `automation/config` on a gate unreleased during the test (1.5 s deadline).
      const blockedGate = new Promise<void>((resolve) => {
        releaseAutomationGate = resolve;
      });
      setInventoryRefreshDeadlineForTest(m.t.services, 1_500);
      fakeHa.setAutomationConfigGate(blockedGate);
      const timed = await okResult<HouseInventoryRefreshResponse>(owner, 'house.inventory.refresh', {
        params: B,
        body: {},
      });
      expect(timed.missingParts).toContain('automation_configs');
      expect(timed.missingParts).not.toContain('config_entries');
      setInventoryRefreshDeadlineForTest(m.t.services, null);
      fakeHa.setAutomationConfigGate(null);
      releaseAutomationGate();

      // 6. Passing the 300-automation cap marks `automation_configs` as missing.
      fakeHa.setExtraAutomationCount(305);
      const capped = await okResult<HouseInventoryRefreshResponse>(owner, 'house.inventory.refresh', {
        params: B,
        body: {},
      });
      expect(capped.missingParts).toContain('automation_configs');
    } finally {
      releaseAutomationGate();
      fakeHa.setRejectManifestIntegrationsParam(false);
      fakeHa.setStatesGate(null);
      fakeHa.setAutomationConfigGate(null);
      fakeHa.setScriptConfigErrorCode(null);
      fakeHa.setFailRegistry(null);
      fakeHa.setExtraAutomationCount(0);
      setInventoryRefreshJoinListenerForTest(m.t.services, null);
      setInventoryRefreshDeadlineForTest(m.t.services, null);
      await okResult<HouseInventoryTokenResponse>(owner, 'house.inventory.token', {
        params: B,
        body: { token: null },
      });
    }
  });
});
