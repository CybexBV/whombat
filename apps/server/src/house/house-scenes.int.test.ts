/**
 * Postgres integration tests for Whombat House scenes, built-in room All off, and Dusty's House MCP tools.
 *
 * Needs Postgres: exercises migration `0084_house_scenes` (`house_scenes` + `house_actions.scene_id`),
 * commit-then-act `house.scene.run` with session command receipts, per-action `house_actions` records and
 * "Why it's on" attribution, dynamic member capability rules, Dusty's 6 House MCP tools (serving rules,
 * direct taps for Ask/capped members within House permissions, approval cards for doors and out-of-bounds
 * member requests, and connection `callTarget` binding across approval).
 */
import { EventEmitter } from 'node:events';
import { createServer } from 'node:http';
import {
  allOffSceneId,
  fingerprintOf,
  generateKeypair,
  HOUSE_TOOL_MAX_BYTES,
  type HouseOverview,
  type HouseRoomDetail,
  type HouseSceneRunResult,
  type HouseSceneSetResponse,
  type HouseScenesPageResponse,
  newId,
  utf8ByteLength,
} from '@whombat/core';
import { SESSION_MAX_RESULT_BYTES } from '@whombat/protocol';
import { HOUSE_SCENES_MINOR } from '@whombat/protocol/session';
import { and, desc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WebSocket, WebSocketServer } from 'ws';
import { grantedResultOf } from '../approvals/granted-result';
import { decideApproval } from '../commands/approvals';
import {
  agentSchedules,
  approvals,
  catalogConnections,
  dispatches,
  events,
  grants,
  houseActions,
  houseDevices,
  houseForYou,
  housePermissions,
  houses,
  principals,
} from '../db/schema/index';
import { callTool, mcpToolList } from '../mcp/server';
import { IDS, TEST_BURROW_ID } from '../seed/test-world';
import { insertConnection } from '../test/connections';
import { useManagedRuntime } from '../test/managed';
import { HaLivePool, haLivePoolFor, setHaLivePoolForTest } from '../things/kinds/ha-live';
import { bufferMessages, haSession, type OpenHomeAssistantOptions } from '../things/kinds/ha-socket';
import { houseDevicesSet, houseRoomsSet, houseSceneRun, houseSceneSet } from './commands';
import type { RawHaArea, RawHaDevice, RawHaEntity, RawHaExtendedEntity, RawHaFullState } from './ha-mapper';
import { bindHouseService, closeHouseService } from './index';
import { HouseService, setHouseServiceForTest } from './service';

const B = { burrow: 'burrow-hq' };

function must<T>(value: T | null | undefined, label: string): T {
  if (value == null) throw new Error(`Expected ${label}`);
  return value;
}

function resultOf<T>(answer: { t: string }): T {
  expect(answer.t).toBe('result');
  return (answer as unknown as { output: T }).output;
}

interface FakeServiceCall {
  domain: string;
  service: string;
  service_data: Record<string, unknown>;
  contextId: string;
}

async function startFakeHaServer() {
  const server = createServer();
  const wss = new WebSocketServer({ server, path: '/api/websocket' });
  const subs = new Map<number, { id: number; type: string; entityIds: string[]; ws: WebSocket }>();
  const serviceCalls: FakeServiceCall[] = [];
  let nextCallFailure: { code: string; message: string } | null = null;
  let ctxSeq = 1;

  const floors = [{ floor_id: 'ground', name: 'Ground floor', level: 0 }];
  const areas: RawHaArea[] = [
    { area_id: 'living', name: 'Living room', floor_id: 'ground', icon: 'mdi:sofa' },
    { area_id: 'hallway', name: 'Hallway', floor_id: 'ground', icon: 'mdi:door' },
  ];
  const devices: RawHaDevice[] = [
    { id: 'ha_dev_ceiling', name: 'Ceiling light', area_id: 'living' },
    { id: 'ha_dev_rack_lamp', name: 'Server rack lamp', area_id: 'living' },
    { id: 'ha_dev_fan', name: 'Ceiling fan', area_id: 'living' },
    { id: 'ha_dev_tv', name: 'Living TV', area_id: 'living' },
    { id: 'ha_dev_blind', name: 'Window blind', area_id: 'living' },
    { id: 'ha_dev_coffee', name: 'Coffee maker', area_id: 'living' },
    { id: 'ha_dev_boiler', name: 'Boiler switch', area_id: 'living' },
    { id: 'ha_dev_thermo', name: 'Thermostat', area_id: 'living' },
    { id: 'ha_dev_lock', name: 'Front door', area_id: 'hallway' },
    { id: 'ha_dev_valve', name: 'Main water valve', area_id: 'hallway' },
    { id: 'ha_dev_kitchen', name: 'Kitchen', area_id: 'living' },
    { id: 'ha_dev_driveway', name: 'Driveway', area_id: 'hallway' },
    { id: 'ha_dev_porch_door', name: 'Porch door', area_id: 'living' },
    { id: 'ha_dev_inverter', name: 'Solar inverter', area_id: 'hallway' },
    { id: 'ha_dev_back_contact', name: 'Back door sensor', area_id: 'hallway' },
  ];

  const entities: RawHaEntity[] = [
    {
      id: 'reg_ceiling',
      entity_id: 'light.ceiling',
      device_id: 'ha_dev_ceiling',
      area_id: null,
      name: 'Ceiling light',
      original_name: 'Ceiling light',
      platform: 'hue',
    },
    {
      id: 'reg_rack_lamp',
      entity_id: 'light.rack_lamp',
      device_id: 'ha_dev_rack_lamp',
      area_id: null,
      name: 'Server rack lamp',
      original_name: 'Server rack lamp',
      platform: 'hue',
    },
    {
      id: 'reg_fan',
      entity_id: 'fan.living',
      device_id: 'ha_dev_fan',
      area_id: null,
      name: 'Ceiling fan',
      original_name: 'Ceiling fan',
      platform: 'mqtt',
    },
    {
      id: 'reg_tv',
      entity_id: 'media_player.living_tv',
      device_id: 'ha_dev_tv',
      area_id: null,
      name: 'Living TV',
      original_name: 'Living TV',
      platform: 'apple_tv',
    },
    {
      id: 'reg_blind',
      entity_id: 'cover.window_blind',
      device_id: 'ha_dev_blind',
      area_id: null,
      name: 'Window blind',
      original_name: 'Window blind',
      platform: 'somfy',
    },
    {
      id: 'reg_coffee',
      entity_id: 'switch.coffee_maker',
      device_id: 'ha_dev_coffee',
      area_id: null,
      name: 'Coffee maker',
      original_name: 'Coffee maker',
      platform: 'shelly',
    },
    {
      id: 'reg_boiler',
      entity_id: 'switch.boiler_relay',
      device_id: 'ha_dev_boiler',
      area_id: null,
      name: 'Boiler switch',
      original_name: 'Boiler switch',
      platform: 'shelly',
    },
    {
      id: 'reg_thermo',
      entity_id: 'climate.living',
      device_id: 'ha_dev_thermo',
      area_id: null,
      name: 'Thermostat',
      original_name: 'Thermostat',
      platform: 'tado',
    },
    {
      id: 'reg_lock',
      entity_id: 'lock.front_door',
      device_id: 'ha_dev_lock',
      area_id: null,
      name: 'Front door',
      original_name: 'Front door',
      platform: 'nuki',
    },
    {
      id: 'reg_ha_scene',
      entity_id: 'scene.ha_movie',
      device_id: null,
      area_id: 'living',
      name: 'HA Movie',
      original_name: 'HA Movie',
      platform: 'homeassistant',
    },
    {
      id: 'reg_ha_script',
      entity_id: 'script.goodnight_routine',
      device_id: null,
      area_id: 'living',
      name: 'Goodnight routine',
      original_name: 'Goodnight routine',
      platform: 'script',
    },
    {
      id: 'reg_valve',
      entity_id: 'valve.water_main',
      device_id: 'ha_dev_valve',
      area_id: null,
      name: 'Main water valve',
      original_name: 'Main water valve',
      platform: 'mqtt',
    },
    {
      id: 'reg_kitchen_boiler',
      entity_id: 'switch.kitchen_boiler',
      device_id: 'ha_dev_kitchen',
      area_id: null,
      name: 'Boiler outlet',
      original_name: 'Boiler outlet',
      platform: 'shelly',
    },
    {
      id: 'reg_driveway_gate',
      entity_id: 'cover.driveway_gate',
      device_id: 'ha_dev_driveway',
      area_id: null,
      name: 'Driveway',
      original_name: 'Driveway',
      platform: 'somfy',
    },
    {
      id: 'reg_porch_door_lamp',
      entity_id: 'light.porch_door_lamp',
      device_id: 'ha_dev_porch_door',
      area_id: null,
      name: 'Porch lamp',
      original_name: 'Porch lamp',
      platform: 'hue',
    },
    {
      id: 'reg_inverter_temp',
      entity_id: 'sensor.inverter_temp',
      device_id: 'ha_dev_inverter',
      area_id: null,
      name: 'Inverter temperature',
      original_name: 'Inverter temperature',
      platform: 'modbus',
    },
    {
      id: 'reg_back_contact',
      entity_id: 'binary_sensor.back_door_contact',
      device_id: 'ha_dev_back_contact',
      area_id: null,
      name: 'Back door contact',
      original_name: 'Back door contact',
      platform: 'zha',
    },
    {
      id: 'reg_back_battery',
      entity_id: 'sensor.back_door_battery',
      device_id: 'ha_dev_back_contact',
      area_id: null,
      name: 'Back door battery',
      original_name: 'Back door battery',
      platform: 'zha',
    },
    {
      id: 'reg_back_voltage',
      entity_id: 'sensor.back_door_voltage',
      device_id: 'ha_dev_back_contact',
      area_id: null,
      name: 'Back door voltage',
      original_name: 'Back door voltage',
      platform: 'zha',
    },
    {
      id: 'reg_back_lqi',
      entity_id: 'sensor.back_door_linkquality',
      device_id: 'ha_dev_back_contact',
      area_id: null,
      name: 'Back door link quality',
      original_name: 'Back door link quality',
      platform: 'zha',
    },
  ];

  const extendedEntries: Record<string, RawHaExtendedEntity> = {
    'light.ceiling': { entity_id: 'light.ceiling', name: 'Ceiling light', original_name: 'Ceiling light' },
    'light.rack_lamp': {
      entity_id: 'light.rack_lamp',
      name: 'Server rack lamp',
      original_name: 'Server rack lamp',
    },
    'fan.living': { entity_id: 'fan.living', name: 'Ceiling fan', original_name: 'Ceiling fan' },
    'media_player.living_tv': {
      entity_id: 'media_player.living_tv',
      name: 'Living TV',
      original_name: 'Living TV',
    },
    'cover.window_blind': {
      entity_id: 'cover.window_blind',
      name: 'Window blind',
      device_class: 'blind',
      original_device_class: 'blind',
    },
    'switch.coffee_maker': {
      entity_id: 'switch.coffee_maker',
      name: 'Coffee maker',
      device_class: 'outlet',
      original_device_class: 'outlet',
    },
    'switch.boiler_relay': { entity_id: 'switch.boiler_relay', name: 'Boiler switch' },
    'climate.living': { entity_id: 'climate.living', name: 'Thermostat' },
    'lock.front_door': { entity_id: 'lock.front_door', name: 'Front door' },
    'scene.ha_movie': { entity_id: 'scene.ha_movie', name: 'HA Movie' },
    'script.goodnight_routine': { entity_id: 'script.goodnight_routine', name: 'Goodnight routine' },
    'valve.water_main': { entity_id: 'valve.water_main', name: 'Main water valve' },
    'switch.kitchen_boiler': {
      entity_id: 'switch.kitchen_boiler',
      name: 'Boiler outlet',
      device_class: 'outlet',
      original_device_class: 'outlet',
    },
    'cover.driveway_gate': {
      entity_id: 'cover.driveway_gate',
      name: 'Driveway',
      device_class: 'gate',
      original_device_class: 'gate',
    },
    'light.porch_door_lamp': { entity_id: 'light.porch_door_lamp', name: 'Porch lamp' },
    'sensor.inverter_temp': {
      entity_id: 'sensor.inverter_temp',
      name: 'Inverter temperature',
      device_class: 'temperature',
      original_device_class: 'temperature',
    },
    'binary_sensor.back_door_contact': {
      entity_id: 'binary_sensor.back_door_contact',
      name: 'Back door contact',
      device_class: 'door',
      original_device_class: 'door',
    },
    'sensor.back_door_battery': {
      entity_id: 'sensor.back_door_battery',
      name: 'Back door battery',
      device_class: 'battery',
      original_device_class: 'battery',
    },
    'sensor.back_door_voltage': {
      entity_id: 'sensor.back_door_voltage',
      name: 'Back door voltage',
      device_class: 'voltage',
      original_device_class: 'voltage',
    },
    'sensor.back_door_linkquality': {
      entity_id: 'sensor.back_door_linkquality',
      name: 'Back door link quality',
    },
  };

  const nowSec = Math.floor(Date.now() / 1000);
  const states: Record<string, { s: string; a: Record<string, unknown>; lc: number; c: { id: string } }> = {
    'light.ceiling': {
      s: 'off',
      a: {
        friendly_name: 'Ceiling light',
        supported_color_modes: ['color_temp', 'brightness'],
        min_color_temp_kelvin: 2200,
        max_color_temp_kelvin: 6500,
      },
      lc: nowSec,
      c: { id: 'ctx_init_ceiling' },
    },
    'light.rack_lamp': {
      s: 'on',
      a: { friendly_name: 'Server rack lamp', supported_color_modes: ['onoff'] },
      lc: nowSec,
      c: { id: 'ctx_init_rack' },
    },
    'fan.living': {
      s: 'on',
      a: { friendly_name: 'Ceiling fan' },
      lc: nowSec,
      c: { id: 'ctx_init_fan' },
    },
    'media_player.living_tv': {
      s: 'playing',
      a: { friendly_name: 'Living TV' },
      lc: nowSec,
      c: { id: 'ctx_init_tv' },
    },
    'cover.window_blind': {
      s: 'open',
      a: {
        friendly_name: 'Window blind',
        device_class: 'blind',
        current_position: 100,
        supported_features: 15,
      },
      lc: nowSec,
      c: { id: 'ctx_init_blind' },
    },
    'switch.coffee_maker': {
      s: 'on',
      a: { friendly_name: 'Coffee maker', device_class: 'outlet' },
      lc: nowSec,
      c: { id: 'ctx_init_coffee' },
    },
    'switch.boiler_relay': {
      s: 'off',
      a: { friendly_name: 'Boiler switch' },
      lc: nowSec,
      c: { id: 'ctx_init_boiler' },
    },
    'climate.living': {
      s: 'heat',
      a: {
        friendly_name: 'Thermostat',
        current_temperature: 20.0,
        temperature: 20.0,
        min_temp: 7,
        max_temp: 30,
        target_temp_step: 0.5,
        hvac_modes: ['heat', 'off'],
      },
      lc: nowSec,
      c: { id: 'ctx_init_thermo' },
    },
    'lock.front_door': {
      s: 'locked',
      a: { friendly_name: 'Front door' },
      lc: nowSec,
      c: { id: 'ctx_init_lock' },
    },
    'scene.ha_movie': {
      s: 'scening',
      a: { friendly_name: 'HA Movie' },
      lc: nowSec,
      c: { id: 'ctx_init_scene' },
    },
    'script.goodnight_routine': {
      s: 'off',
      a: { friendly_name: 'Goodnight routine' },
      lc: nowSec,
      c: { id: 'ctx_init_script' },
    },
    'valve.water_main': {
      s: 'closed',
      a: { friendly_name: 'Main water valve' },
      lc: nowSec,
      c: { id: 'ctx_init_valve' },
    },
    'switch.kitchen_boiler': {
      s: 'off',
      a: { friendly_name: 'Boiler outlet', device_class: 'outlet' },
      lc: nowSec,
      c: { id: 'ctx_init_kitchen_boiler' },
    },
    'cover.driveway_gate': {
      s: 'closed',
      a: { friendly_name: 'Driveway', device_class: 'gate', supported_features: 11 },
      lc: nowSec,
      c: { id: 'ctx_init_driveway' },
    },
    'light.porch_door_lamp': {
      s: 'on',
      a: { friendly_name: 'Porch lamp', supported_color_modes: ['onoff'] },
      lc: nowSec,
      c: { id: 'ctx_init_porch' },
    },
    'sensor.inverter_temp': {
      s: '38.5',
      a: { friendly_name: 'Inverter temperature', device_class: 'temperature', unit_of_measurement: '°C' },
      lc: nowSec,
      c: { id: 'ctx_init_inverter' },
    },
    'binary_sensor.back_door_contact': {
      s: 'off',
      a: { friendly_name: 'Back door contact', device_class: 'door' },
      lc: nowSec,
      c: { id: 'ctx_init_back_contact' },
    },
    'sensor.back_door_battery': {
      s: '95',
      a: { friendly_name: 'Back door battery', device_class: 'battery', unit_of_measurement: '%' },
      lc: nowSec,
      c: { id: 'ctx_init_back_bat' },
    },
    'sensor.back_door_voltage': {
      s: '3.0',
      a: { friendly_name: 'Back door voltage', device_class: 'voltage', unit_of_measurement: 'V' },
      lc: nowSec,
      c: { id: 'ctx_init_back_volt' },
    },
    'sensor.back_door_linkquality': {
      s: '120',
      a: { friendly_name: 'Back door link quality', unit_of_measurement: 'lqi' },
      lc: nowSec,
      c: { id: 'ctx_init_back_lqi' },
    },
  };

  function buildFullStates(): RawHaFullState[] {
    return Object.entries(states).map(([entity_id, st]) => {
      const iso = new Date(st.lc * 1000).toISOString();
      return {
        entity_id,
        state: st.s,
        attributes: st.a,
        last_changed: iso,
        last_updated: iso,
        context: st.c,
      };
    });
  }

  function pushEntityUpdate(
    entityId: string,
    patch: { s: string; a?: Record<string, unknown>; lc?: number; c?: { id: string } },
  ) {
    const prev = states[entityId] ?? {
      s: 'unknown',
      a: {},
      lc: Math.floor(Date.now() / 1000),
      c: { id: 'c' },
    };
    const next = {
      s: patch.s,
      a: { ...prev.a, ...(patch.a ?? {}) },
      lc: patch.lc ?? Math.floor(Date.now() / 1000),
      c: patch.c ?? prev.c,
    };
    states[entityId] = next;
    for (const sub of subs.values()) {
      if (sub.ws.readyState !== WebSocket.OPEN) continue;
      if (sub.type === 'subscribe_entities' && sub.entityIds.includes(entityId)) {
        sub.ws.send(
          JSON.stringify({
            id: sub.id,
            type: 'event',
            event: {
              c: {
                [entityId]: {
                  '+': { s: next.s, a: next.a, lc: next.lc, c: next.c },
                },
              },
            },
          }),
        );
      }
    }
  }

  wss.on('connection', (ws) => {
    ws.send(JSON.stringify({ type: 'auth_required', ha_version: '2026.11.0' }));
    ws.on('message', (raw) => {
      const m = JSON.parse(String(raw)) as Record<string, unknown>;
      if (m.type === 'auth') {
        ws.send(JSON.stringify({ type: 'auth_ok', ha_version: '2026.11.0' }));
        return;
      }
      const id = m.id as number;
      switch (m.type) {
        case 'config/floor_registry/list':
          ws.send(JSON.stringify({ id, type: 'result', success: true, result: floors }));
          return;
        case 'config/area_registry/list':
          ws.send(JSON.stringify({ id, type: 'result', success: true, result: areas }));
          return;
        case 'config/device_registry/list':
          ws.send(JSON.stringify({ id, type: 'result', success: true, result: devices }));
          return;
        case 'config/entity_registry/list_for_display':
          ws.send(
            JSON.stringify({
              id,
              type: 'result',
              success: true,
              result: {
                entities: entities.map((e) => ({
                  ei: e.entity_id,
                  di: e.device_id,
                  ai: e.area_id,
                  en: e.name,
                  pl: e.platform,
                })),
              },
            }),
          );
          return;
        case 'config/entity_registry/list':
          ws.send(JSON.stringify({ id, type: 'result', success: true, result: entities }));
          return;
        case 'config/entity_registry/get_entries': {
          const requested = Array.isArray(m.entity_ids) ? (m.entity_ids as string[]) : [];
          const result: Record<string, RawHaExtendedEntity | null> = {};
          for (const eid of requested) result[eid] = extendedEntries[eid] ?? null;
          ws.send(JSON.stringify({ id, type: 'result', success: true, result }));
          return;
        }
        case 'get_states':
          ws.send(JSON.stringify({ id, type: 'result', success: true, result: buildFullStates() }));
          return;
        case 'get_config':
          ws.send(
            JSON.stringify({
              id,
              type: 'result',
              success: true,
              result: { unit_system: { temperature: '°C' }, state: 'RUNNING' },
            }),
          );
          return;
        case 'subscribe_entities': {
          const entityIds = Array.isArray(m.entity_ids) ? (m.entity_ids as string[]) : [];
          subs.set(id, { id, type: 'subscribe_entities', entityIds, ws });
          ws.send(JSON.stringify({ id, type: 'result', success: true, result: null }));
          const a: Record<string, unknown> = {};
          for (const eid of entityIds) {
            if (states[eid]) a[eid] = states[eid];
          }
          ws.send(JSON.stringify({ id, type: 'event', event: { a } }));
          return;
        }
        case 'subscribe_events':
          subs.set(id, { id, type: 'subscribe_events', entityIds: [], ws });
          ws.send(JSON.stringify({ id, type: 'result', success: true, result: null }));
          return;
        case 'unsubscribe_events':
          subs.delete(m.subscription as number);
          ws.send(JSON.stringify({ id, type: 'result', success: true, result: null }));
          return;
        case 'call_service': {
          const domain = m.domain as string;
          const service = m.service as string;
          const serviceData = (m.service_data ?? {}) as Record<string, unknown>;
          const contextId = `ha_ctx_scene_${ctxSeq++}`;
          if (nextCallFailure) {
            const fail = nextCallFailure;
            nextCallFailure = null;
            ws.send(
              JSON.stringify({
                id,
                type: 'result',
                success: false,
                error: { code: fail.code, message: fail.message },
              }),
            );
            return;
          }
          serviceCalls.push({ domain, service, service_data: serviceData, contextId });
          const eid = serviceData.entity_id as string | undefined;
          if (eid && states[eid]) {
            if (service === 'turn_on') pushEntityUpdate(eid, { s: 'on', c: { id: contextId } });
            else if (service === 'turn_off') pushEntityUpdate(eid, { s: 'off', c: { id: contextId } });
            else if (service === 'set_cover_position' && typeof serviceData.position === 'number') {
              pushEntityUpdate(eid, {
                s: serviceData.position === 0 ? 'closed' : 'open',
                a: { current_position: serviceData.position },
                c: { id: contextId },
              });
            } else if (service === 'set_temperature' && typeof serviceData.temperature === 'number') {
              pushEntityUpdate(eid, {
                s: 'heat',
                a: { temperature: serviceData.temperature },
                c: { id: contextId },
              });
            } else if (service === 'unlock') {
              pushEntityUpdate(eid, { s: 'unlocked', c: { id: contextId } });
            } else if (service === 'lock') {
              pushEntityUpdate(eid, { s: 'locked', c: { id: contextId } });
            }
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
        default:
          ws.send(JSON.stringify({ id, type: 'result', success: true, result: [] }));
      }
    });
    ws.on('close', () => {
      for (const [k, s] of subs) if (s.ws === ws) subs.delete(k);
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  return {
    port,
    baseUrl: `http://10.100.0.10:${port}`,
    serviceCalls,
    subscribedEntityIds: (): string[] => {
      const ids = new Set<string>();
      for (const s of subs.values()) {
        if (s.type === 'subscribe_entities') {
          for (const eid of s.entityIds) ids.add(eid);
        }
      }
      return [...ids];
    },
    pushEntityUpdate,
    failNextCall: (code: string, message: string) => {
      nextCallFailure = { code, message };
    },
    close: () =>
      new Promise<void>((resolve) => {
        for (const ws of wss.clients) ws.close();
        wss.close(() => server.close(() => resolve()));
      }),
  };
}

const m = useManagedRuntime({ seed: true });

describe('Whombat House scenes & Dusty house tools (Postgres)', () => {
  let ha: Awaited<ReturnType<typeof startFakeHaServer>>;
  let houseSvc: HouseService;
  let haConnId: string;
  let mara: Awaited<ReturnType<typeof m.enroll>>;

  let houseId: string;
  let livingRoomId: string;
  let ceilingDevId: string;
  let ceilingCapId: string;
  let rackLampDevId: string;
  let rackLampCapId: string;
  let fanCapId: string;
  let tvCapId: string;
  let blindDevId: string;
  let blindCapId: string;
  let coffeeDevId: string;
  let coffeeCapId: string;
  let boilerDevId: string;
  let boilerCapId: string;
  let thermoDevId: string;
  let thermoCapId: string;
  let lockDevId: string;
  let haSceneDevId: string;
  let haSceneCapId: string;
  let porchDoorDevId: string;
  let porchLampCapId: string;
  let drivewayDevId: string;
  let inverterDevId: string;

  let memberAskUseId: string;
  let memberAskSeeOnlyId: string;
  let memberAskDoorsId: string;
  let memberAskTechId: string;
  let memberNoHouseId: string;
  let ownerAccountId: string;
  const stateEvents = new EventEmitter();

  function waitForEntityState(entityId: string, timeoutMs = 3_000): Promise<void> {
    const ready = () => {
      const src = houseSvc.ha.sourcesByConnectionId(haConnId)[0];
      return src != null && houseSvc.ha.rawStateOf(src, entityId) !== null;
    };
    if (ready()) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        stateEvents.off('changed', onChanged);
        reject(new Error(`Timed out waiting for entity state ${entityId}`));
      }, timeoutMs);
      const onChanged = () => {
        if (ready()) {
          clearTimeout(timer);
          stateEvents.off('changed', onChanged);
          resolve();
        }
      };
      stateEvents.on('changed', onChanged);
    });
  }

  function subscribeApprovalExecution(
    approvalId: string,
    expectedState: 'succeeded' | 'failed',
    timeoutMs = 3_000,
  ): Promise<{ state: string; error: string | null }> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        off();
        reject(new Error(`Timed out waiting for approval ${approvalId} -> ${expectedState}`));
      }, timeoutMs);
      const off = m.t.services.bus.onFrame((frame) => {
        const ev = frame.event as {
          type?: string;
          approval?: { id?: string; execution?: { state?: string; error?: string | null } };
        };
        if (ev.type === 'approval.updated' && ev.approval?.id === approvalId) {
          const st = ev.approval.execution?.state;
          if (st === expectedState) {
            clearTimeout(timer);
            off();
            resolve({ state: st, error: ev.approval.execution?.error ?? null });
          }
        }
      });
    });
  }

  async function createMember(
    name: string,
    handle: string,
    access: 'ask' | 'work',
    perms: { see: boolean; use: boolean; doors: boolean; technical?: boolean } | null,
  ): Promise<string> {
    const id = newId('principal');
    const kp = generateKeypair();
    const fingerprint = fingerprintOf(kp.publicKey);
    const secretKeyEnc = m.t.services.custody.encrypt(id, kp.secretKey);
    await m.t.services.db.insert(principals).values({
      id,
      burrowId: TEST_BURROW_ID,
      kind: 'person',
      name,
      shortName: name,
      handle,
      publicKey: kp.publicKey,
      fingerprint,
      secretKeyEnc,
      memberAccess: access,
      createdAt: m.t.services.clock(),
    });
    if (perms) {
      await m.t.services.db.insert(housePermissions).values({
        houseId,
        principalId: id,
        permissions: {
          see: perms.see,
          use: perms.use,
          doors: perms.doors,
          cameras: false,
          alerts: false,
          technical: perms.technical ?? false,
        },
        defaultForYou: [],
        updatedAt: m.t.services.clock(),
      });
    }
    return id;
  }

  async function createDispatch(opts: {
    askedById?: string | null;
    capped?: boolean;
    onBehalfOfAccountId?: string | null;
    trigger?: typeof dispatches.$inferInsert.trigger;
    mode?: 'reply' | 'answer' | 'run';
    finance?: boolean;
    conversationId?: string;
    scheduleId?: string | null;
    approvalId?: string | null;
    retryOfId?: string | null;
  }): Promise<string> {
    const id = newId('dispatch');
    await m.t.services.db.insert(dispatches).values({
      id,
      burrowId: TEST_BURROW_ID,
      agentId: IDS.dusty,
      trigger: opts.trigger ?? 'mention',
      mode: opts.mode ?? 'reply',
      conversationId: opts.conversationId ?? IDS.billing,
      state: 'running',
      onBehalfOfAccountId: opts.onBehalfOfAccountId === undefined ? ownerAccountId : opts.onBehalfOfAccountId,
      askedById: opts.askedById ?? null,
      capped: opts.capped ?? false,
      finance: opts.finance ?? false,
      scheduleId: opts.scheduleId ?? null,
      approvalId: opts.approvalId ?? null,
      retryOfId: opts.retryOfId ?? null,
      createdAt: m.t.services.clock(),
    });
    return id;
  }

  async function mcpCall(dispatchId: string, name: string, args: Record<string, unknown> = {}) {
    return callTool(m.t.services, { agentId: IDS.dusty, burrowId: TEST_BURROW_ID, dispatchId }, name, args);
  }

  beforeAll(async () => {
    ha = await startFakeHaServer();
    const pool = new HaLivePool(
      m.t.services,
      async (_services, _row, deadlineMs, options?: OpenHomeAssistantOptions) => {
        const ws = new WebSocket(`ws://127.0.0.1:${ha.port}/api/websocket`, {
          maxPayload: options?.maxPayload,
        });
        const q = bufferMessages(ws);
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error('fake ha open timeout')), deadlineMs);
          ws.once('open', () => {
            clearTimeout(timer);
            resolve();
          });
          ws.once('error', (err) => {
            clearTimeout(timer);
            reject(err);
          });
        });
        return haSession(q, 'ha-scenes-test-token', deadlineMs);
      },
      { backoffFirstMs: 30, backoffMaxMs: 100, subRetryFirstMs: 25, subRetryMaxMs: 60 },
    );
    setHaLivePoolForTest(m.t.services, pool);
    houseSvc = new HouseService(m.t.services, {
      debounceMs: 40,
      frameThrottleMs: 100,
      onStateChanged: () => stateEvents.emit('changed'),
    });
    setHouseServiceForTest(m.t.services, houseSvc);
    bindHouseService(m.t.services);

    mara = await m.enroll(IDS.mara);
    const [ownerRow] = await m.t.services.db.select().from(principals).where(eq(principals.id, IDS.mara));
    ownerAccountId = must(ownerRow?.accountId, 'owner account id');

    // Give Dusty `connections.write` at `'can'` so we prove house_door and member-over-limit house_act
    // ALWAYS clamp `'can'` down to `'ask'`!
    await m.t.services.db
      .insert(grants)
      .values({
        burrowId: TEST_BURROW_ID,
        agentId: IDS.dusty,
        keyId: 'connections.write',
        tier: 'can',
      })
      .onConflictDoUpdate({
        target: [grants.agentId, grants.keyId],
        set: { tier: 'can' },
      });

    haConnId = await insertConnection(m.t.services, {
      burrowId: TEST_BURROW_ID,
      catalogId: 'homeassistant',
      label: 'Home Assistant',
      fields: { url: ha.baseUrl },
      secret: 'ha-scenes-test-token',
    });

    const client = await m.client(mara);
    try {
      const setup = await client.request('house.setup', {
        params: B,
        body: { name: 'Home', connectionIds: [haConnId] },
      });
      expect(setup.t).toBe('result');

      const [hRow] = await m.t.services.db.select().from(houses).where(eq(houses.burrowId, TEST_BURROW_ID));
      houseId = must(hRow?.id, 'house id');

      // Set member house climate limits to 18–22°C.
      const settingsRes = await client.request('house.settings', { params: B });
      const settings = resultOf<{
        revision: number;
        groups: {
          id: string;
          name: string;
          kind: string;
          position: number;
          externalFloorId: string | null;
        }[];
        rooms: {
          id: string;
          groupId: string;
          name: string;
          icon: string | null;
          position: number;
          externalAreaId: string | null;
        }[];
      }>(settingsRes);
      livingRoomId = must(
        settings.rooms.find((r) => r.name === 'Living room'),
        'Living room',
      ).id;

      await m.t.services.pipeline.commit(
        houseRoomsSet,
        {
          revision: settings.revision,
          groups: settings.groups
            .filter((g) => g.kind === 'rooms')
            .map((g) => ({ id: g.id, name: g.name, position: g.position })),
          rooms: settings.rooms.map((r) => ({
            id: r.id,
            groupId: r.groupId,
            name: r.name,
            icon: r.icon,
            position: r.position,
            externalAreaId: r.externalAreaId,
          })),
          climateLimits: { minTemp: 18, maxTemp: 22, unit: 'C' },
        },
        { burrowId: TEST_BURROW_ID, actorId: IDS.mara },
      );

      // Load device/capability ids.
      const roomRes = await client.request('house.room', {
        params: { ...B, roomId: livingRoomId },
        query: {},
      });
      const room = resultOf<HouseRoomDetail>(roomRes);
      const byName = (name: string) =>
        must(
          room.devices.find((d) => d.name === name),
          `device ${name}`,
        );
      const firstCapId = (name: string) => must(byName(name).capabilities[0], `capability of ${name}`).id;

      ceilingDevId = byName('Ceiling light').id;
      ceilingCapId = firstCapId('Ceiling light');
      rackLampDevId = byName('Server rack lamp').id;
      rackLampCapId = firstCapId('Server rack lamp');
      fanCapId = firstCapId('Ceiling fan');
      tvCapId = firstCapId('Living TV');
      blindDevId = byName('Window blind').id;
      blindCapId = firstCapId('Window blind');
      coffeeDevId = byName('Coffee maker').id;
      coffeeCapId = firstCapId('Coffee maker');
      boilerDevId = byName('Boiler switch').id;
      boilerCapId = firstCapId('Boiler switch');
      thermoDevId = byName('Thermostat').id;
      thermoCapId = firstCapId('Thermostat');
      haSceneDevId = byName('HA Movie').id;
      haSceneCapId = firstCapId('HA Movie');
      porchDoorDevId = byName('Porch door').id;
      porchLampCapId = firstCapId('Porch door');

      const hallwayId = must(
        settings.rooms.find((r) => r.name === 'Hallway'),
        'Hallway',
      ).id;
      const hallRes = await client.request('house.room', { params: { ...B, roomId: hallwayId }, query: {} });
      const hallDevices = resultOf<HouseRoomDetail>(hallRes).devices;
      lockDevId = must(
        hallDevices.find((d) => d.name === 'Front door'),
        'Front door',
      ).id;
      drivewayDevId = must(
        hallDevices.find((d) => d.name === 'Driveway'),
        'Driveway',
      ).id;
      inverterDevId = must(
        hallDevices.find((d) => d.name === 'Solar inverter'),
        'Solar inverter',
      ).id;

      // Mark Server rack lamp as owner-only, Porch door + Driveway as owner-marked door devices,
      // and Solar inverter in Technical so we test every projection & door-device rule.
      await m.t.services.pipeline.commit(
        houseDevicesSet,
        { deviceId: rackLampDevId, deviceClass: 'owner' },
        { burrowId: TEST_BURROW_ID, actorId: IDS.mara },
      );
      await m.t.services.pipeline.commit(
        houseDevicesSet,
        { deviceId: porchDoorDevId, deviceClass: 'door' },
        { burrowId: TEST_BURROW_ID, actorId: IDS.mara },
      );
      await m.t.services.pipeline.commit(
        houseDevicesSet,
        { deviceId: drivewayDevId, deviceClass: 'door' },
        { burrowId: TEST_BURROW_ID, actorId: IDS.mara },
      );
      await m.t.services.pipeline.commit(
        houseDevicesSet,
        { deviceId: inverterDevId, placement: 'technical' },
        { burrowId: TEST_BURROW_ID, actorId: IDS.mara },
      );

      // Wait on state change events until HA base subscription has populated live states.
      await waitForEntityState('light.ceiling');
      await waitForEntityState('cover.driveway_gate');
    } finally {
      await client.close();
    }

    memberAskUseId = await createMember('Lia', 'lia', 'ask', { see: true, use: true, doors: false });
    memberAskSeeOnlyId = await createMember('Noa', 'noa', 'ask', { see: true, use: false, doors: false });
    memberAskDoorsId = await createMember('Bram', 'bram', 'ask', { see: true, use: true, doors: true });
    memberAskTechId = await createMember('Tessa', 'tessa', 'ask', {
      see: true,
      use: false,
      doors: false,
      technical: true,
    });
    memberNoHouseId = await createMember('Otis', 'otis', 'ask', null);
  });

  afterAll(async () => {
    closeHouseService(m.t.services);
    haLivePoolFor(m.t.services).close();
    await ha?.close();
  });

  it('gates scene ops and HouseRoomDetail.scenes behind session minor 48', async () => {
    const older = await m.client(mara, { minor: HOUSE_SCENES_MINOR - 1 });
    const current = await m.client(mara, { minor: HOUSE_SCENES_MINOR });
    try {
      const oldScenes = await older.request('house.scenes', { params: B, query: {} });
      expect(oldScenes).toMatchObject({ t: 'error', code: 'not_found' });

      const oldRoom = await older.request('house.room', {
        params: { ...B, roomId: livingRoomId },
        query: {},
      });
      expect(resultOf<HouseRoomDetail>(oldRoom).scenes).toBeUndefined();

      const newRoom = await current.request('house.room', {
        params: { ...B, roomId: livingRoomId },
        query: {},
      });
      const roomOut = resultOf<HouseRoomDetail>(newRoom);
      expect(
        roomOut.scenes?.some((s) => s.id === allOffSceneId(livingRoomId) && s.builtIn === 'all_off'),
      ).toBe(true);
    } finally {
      await older.close();
      await current.close();
    }
  });

  it('creates, updates, pins, refuses unsafe actions, and removes Whombat scenes cleanly', async () => {
    const client = await m.client(mara);
    try {
      // Refuses door lock in a scene.
      const lockCap = must(
        await m.t.services.db.query.houseCapabilities.findFirst({
          where: (c, { eq: e }) => e(c.deviceId, lockDevId),
        }),
        'lock capability',
      );
      const doorBad = await client.request('house.scene.set', {
        params: B,
        body: {
          name: 'Bad door scene',
          roomId: null,
          actions: [
            {
              deviceId: lockDevId,
              capabilityId: lockCap.id,
              action: { kind: 'turn_off' },
            },
          ],
        },
      });
      expect(doorBad).toMatchObject({
        t: 'error',
        code: 'bad_request',
        details: { code: 'invalid_scene_action' },
      });

      // Refuses HA scene in a Whombat scene.
      const haSceneBad = await client.request('house.scene.set', {
        params: B,
        body: {
          name: 'Bad HA scene',
          roomId: livingRoomId,
          actions: [{ deviceId: haSceneDevId, capabilityId: haSceneCapId, action: { kind: 'turn_on' } }],
        },
      });
      expect(haSceneBad).toMatchObject({
        t: 'error',
        code: 'bad_request',
        details: { code: 'invalid_scene_action' },
      });

      // A switch nobody marked is everyday, so it may join a scene.
      const boilerOk = await client.request('house.scene.set', {
        params: B,
        body: {
          name: 'Boiler off',
          roomId: livingRoomId,
          actions: [{ deviceId: boilerDevId, capabilityId: boilerCapId, action: { kind: 'turn_off' } }],
        },
      });
      const boilerSceneId = resultOf<HouseSceneSetResponse>(boilerOk).scene.id;
      expect(
        await client.request('house.scene.remove', { params: B, body: { sceneId: boilerSceneId } }),
      ).toMatchObject({ t: 'result', output: { removed: true, sceneId: boilerSceneId } });

      // Refuses a switch the owner marked Only me.
      await m.t.services.pipeline.commit(
        houseDevicesSet,
        { deviceId: boilerDevId, deviceClass: 'owner' },
        { burrowId: TEST_BURROW_ID, actorId: IDS.mara },
      );
      const boilerBad = await client.request('house.scene.set', {
        params: B,
        body: {
          name: 'Bad owner-only switch',
          roomId: livingRoomId,
          actions: [{ deviceId: boilerDevId, capabilityId: boilerCapId, action: { kind: 'turn_off' } }],
        },
      });
      expect(boilerBad).toMatchObject({
        t: 'error',
        code: 'bad_request',
        details: { code: 'invalid_scene_action' },
      });

      // Refuses duplicate (deviceId, capabilityId).
      const dupBad = await client.request('house.scene.set', {
        params: B,
        body: {
          name: 'Duplicate',
          roomId: livingRoomId,
          actions: [
            { deviceId: ceilingDevId, capabilityId: ceilingCapId, action: { kind: 'turn_on' } },
            { deviceId: ceilingDevId, capabilityId: ceilingCapId, action: { kind: 'turn_off' } },
          ],
        },
      });
      expect(dupBad).toMatchObject({
        t: 'error',
        code: 'bad_request',
        details: { code: 'duplicate_action' },
      });

      // Refuses editing or removing built-in All off.
      const editBuiltIn = await client.request('house.scene.set', {
        params: B,
        body: {
          sceneId: allOffSceneId(livingRoomId),
          name: 'Renamed All off',
          roomId: livingRoomId,
          actions: [{ deviceId: ceilingDevId, capabilityId: ceilingCapId, action: { kind: 'turn_off' } }],
        },
      });
      expect(editBuiltIn).toMatchObject({
        t: 'error',
        code: 'bad_request',
        details: { code: 'built_in_scene' },
      });

      const removeBuiltIn = await client.request('house.scene.remove', {
        params: B,
        body: { sceneId: allOffSceneId(livingRoomId) },
      });
      expect(removeBuiltIn).toMatchObject({
        t: 'error',
        code: 'bad_request',
        details: { code: 'built_in_scene' },
      });

      // Refuses a light on an owner-marked door device (`actedWith === 'doors'`) in a scene.
      const doorLampBad = await client.request('house.scene.set', {
        params: B,
        body: {
          name: 'Bad door lamp scene',
          roomId: livingRoomId,
          actions: [{ deviceId: porchDoorDevId, capabilityId: porchLampCapId, action: { kind: 'turn_off' } }],
        },
      });
      expect(doorLampBad).toMatchObject({
        t: 'error',
        code: 'bad_request',
        details: { code: 'invalid_scene_action' },
      });

      // Wait on state change events for refreshBurrow to add scene entities (like cover.window_blind) into HA base entities!
      const blindStateReady = waitForEntityState('cover.window_blind');

      // Create valid Evening scene (light + blind + everyday outlet switch + climate within 18-22°C).
      const created = await client.request('house.scene.set', {
        params: B,
        body: {
          name: 'Evening',
          roomId: livingRoomId,
          icon: 'moon',
          actions: [
            {
              deviceId: ceilingDevId,
              capabilityId: ceilingCapId,
              action: { kind: 'turn_on', brightness: 40, colorTempK: 2700 },
            },
            { deviceId: blindDevId, capabilityId: blindCapId, action: { kind: 'set_cover', position: 10 } },
            { deviceId: coffeeDevId, capabilityId: coffeeCapId, action: { kind: 'turn_off' } },
            {
              deviceId: thermoDevId,
              capabilityId: thermoCapId,
              action: { kind: 'set_temperature', temperature: 21 },
            },
          ],
        },
      });
      const evening = resultOf<HouseSceneSetResponse>(created).scene;
      expect(evening.name).toBe('Evening');
      expect(evening.actionCount).toBe(4);
      // Climate action stores its unit explicitly.
      const climateAct = evening.actions.find((a) => a.capabilityId === thermoCapId)?.action;
      expect(climateAct).toEqual({ kind: 'set_temperature', temperature: 21, unit: 'C' });

      await blindStateReady;

      // Updating Evening without specifying `roomId` preserves its existing roomId.
      const renamedKeepRoom = await client.request('house.scene.set', {
        params: B,
        body: {
          sceneId: evening.id,
          name: 'Evening',
          actions: evening.actions.map((a) => ({
            deviceId: a.deviceId,
            capabilityId: a.capabilityId,
            action: a.action,
          })),
        },
      });
      expect(resultOf<HouseSceneSetResponse>(renamedKeepRoom).scene.roomId).toBe(livingRoomId);

      // `includeBuiltIn: false` (and string `"false"`) filters out built-in All off scenes.
      const noBuiltIn = resultOf<HouseScenesPageResponse>(
        await client.request('house.scenes', { params: B, query: { includeBuiltIn: false } }),
      );
      expect(noBuiltIn.scenes.map((s) => s.name)).toContain('Evening');
      expect(noBuiltIn.scenes.some((s) => s.builtIn === 'all_off')).toBe(false);

      // Room sheet includes short scene summaries (no `actions`) on first page only, and omits `scenes` on cursor page 2.
      const roomPage1 = resultOf<HouseRoomDetail>(
        await client.request('house.room', { params: { ...B, roomId: livingRoomId }, query: { limit: 2 } }),
      );
      expect(roomPage1.scenes?.length).toBeGreaterThanOrEqual(2);
      for (const s of roomPage1.scenes ?? []) {
        expect('actions' in s).toBe(false);
      }
      expect(roomPage1.nextCursor).toBeTruthy();
      const roomPage2 = resultOf<HouseRoomDetail>(
        await client.request('house.room', {
          params: { ...B, roomId: livingRoomId },
          query: { limit: 2, cursor: roomPage1.nextCursor ?? undefined },
        }),
      );
      expect(roomPage2.scenes).toBeUndefined();

      // Pin Evening in For you and verify tile appears in overview.
      const pinned = await client.request('house.forYou.set', {
        params: B,
        body: { tiles: [{ kind: 'scene', sceneId: evening.id }] },
      });
      expect(pinned.t).toBe('result');

      const ov = resultOf<HouseOverview>(await client.request('house.overview', { params: B }));
      expect(ov.forYou).toEqual([
        expect.objectContaining({ kind: 'scene', sceneId: evening.id, name: 'Evening' }),
      ]);

      // Create a temporary scene, pin it, and remove it → pin is stripped automatically!
      const tempRes = await client.request('house.scene.set', {
        params: B,
        body: {
          name: 'Temporary',
          roomId: null,
          actions: [{ deviceId: ceilingDevId, capabilityId: ceilingCapId, action: { kind: 'turn_off' } }],
        },
      });
      const tempId = resultOf<HouseSceneSetResponse>(tempRes).scene.id;
      await client.request('house.forYou.set', {
        params: B,
        body: {
          tiles: [
            { kind: 'scene', sceneId: evening.id },
            { kind: 'scene', sceneId: tempId },
          ],
        },
      });
      const removed = await client.request('house.scene.remove', { params: B, body: { sceneId: tempId } });
      expect(removed).toMatchObject({ t: 'result', output: { removed: true, sceneId: tempId } });

      const [fyRow] = await m.t.services.db
        .select()
        .from(houseForYou)
        .where(and(eq(houseForYou.houseId, houseId), eq(houseForYou.principalId, IDS.mara)));
      expect(fyRow?.tiles).toEqual([{ kind: 'scene', sceneId: evening.id }]);

      // List scenes shows Evening + Living room All off.
      const listRes = resultOf<HouseScenesPageResponse>(
        await client.request('house.scenes', { params: B, query: {} }),
      );
      expect(listRes.scenes.map((s) => s.name)).toContain('Evening');
      expect(listRes.scenes.map((s) => s.id)).toContain(allOffSceneId(livingRoomId));
    } finally {
      await client.close();
    }
  });

  it('runs scenes via commit-then-act with receipt idempotency, per-action records, Why it is on, partial failure, and member All off', async () => {
    const client = await m.client(mara);
    try {
      const list = resultOf<HouseScenesPageResponse>(
        await client.request('house.scenes', { params: B, query: {} }),
      );
      const eveningId = must(
        list.scenes.find((s) => s.name === 'Evening'),
        'Evening scene',
      ).id;

      ha.serviceCalls.length = 0;
      const reqId = `req_${newId('event').slice(4)}_scene1`;
      const run1 = await client.request(
        'house.scene.run',
        { params: B, body: { sceneId: eveningId } },
        { id: reqId },
      );
      const runOut = resultOf<HouseSceneRunResult>(run1);
      expect(runOut.outcome).toBe('done');
      expect(runOut.results).toHaveLength(4);
      expect(runOut.results.every((r) => r.outcome === 'done')).toBe(true);
      expect(ha.serviceCalls).toHaveLength(4);
      expect(ha.serviceCalls).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            domain: 'light',
            service: 'turn_on',
            service_data: expect.objectContaining({
              entity_id: 'light.ceiling',
              brightness_pct: 40,
              color_temp_kelvin: 2700,
            }),
          }),
          expect.objectContaining({
            domain: 'cover',
            service: 'set_cover_position',
            service_data: expect.objectContaining({ entity_id: 'cover.window_blind', position: 10 }),
          }),
          expect.objectContaining({
            domain: 'switch',
            service: 'turn_off',
            service_data: expect.objectContaining({ entity_id: 'switch.coffee_maker' }),
          }),
          expect.objectContaining({
            domain: 'climate',
            service: 'set_temperature',
            service_data: expect.objectContaining({ entity_id: 'climate.living', temperature: 21 }),
          }),
        ]),
      );

      // Resending the exact same request id answers from the session receipt without calling HA again!
      const runDup = await client.request(
        'house.scene.run',
        { params: B, body: { sceneId: eveningId } },
        { id: reqId },
      );
      expect(resultOf<HouseSceneRunResult>(runDup)).toEqual(runOut);
      expect(ha.serviceCalls).toHaveLength(4);

      // Verify one `house_actions` row per action with `sceneId`, `op: 'house.scene.run'`, and HA context id.
      const actionRows = await m.t.services.db
        .select()
        .from(houseActions)
        .where(and(eq(houseActions.houseId, houseId), eq(houseActions.sceneId, eveningId)));
      expect(actionRows).toHaveLength(4);
      expect(
        actionRows.every((r) => r.op === 'house.scene.run' && r.state === 'done' && r.haContextId !== null),
      ).toBe(true);

      // Signed `house.scene_ran` event carries `text: null` (out of chats and Done recently).
      const [ranEvent] = await m.t.services.db
        .select()
        .from(events)
        .where(and(eq(events.burrowId, TEST_BURROW_ID), eq(events.type, 'house.scene_ran')))
        .orderBy(desc(events.createdAt))
        .limit(1);
      expect(ranEvent?.text).toBeNull();

      // Lit ceiling light attributes "Why it's on" to Mara via the scene action's HA context id!
      const roomAfter = resultOf<HouseRoomDetail>(
        await client.request('house.room', {
          params: { ...B, roomId: livingRoomId },
          query: {},
        }),
      );
      const ceilingCap = roomAfter.devices
        .find((d) => d.id === ceilingDevId)
        ?.capabilities.find((c) => c.id === ceilingCapId);
      expect(ceilingCap?.state.on).toBe(true);
      expect(ceilingCap?.state.cause?.kind).toBe('whombat');

      // Built-in All off run as member (Lia, `use: true`): turns off ceiling light, fan, TV — NOT owner-only Server rack lamp!
      ha.serviceCalls.length = 0;
      const allOffMember = await m.t.services.pipeline.commit(
        houseSceneRun,
        { sceneId: allOffSceneId(livingRoomId) },
        { burrowId: TEST_BURROW_ID, actorId: memberAskUseId },
      );
      expect(allOffMember.status).toBe('ok');
      if (allOffMember.status === 'ok') {
        expect(allOffMember.result.outcome).toBe('done');
        expect(allOffMember.result.results.map((r) => r.capabilityId).sort()).toEqual(
          [ceilingCapId, fanCapId, tvCapId].sort(),
        );
        expect(allOffMember.result.results.some((r) => r.capabilityId === rackLampCapId)).toBe(false);
      }
      expect(ha.serviceCalls.map((c) => c.service_data.entity_id).sort()).toEqual([
        'fan.living',
        'light.ceiling',
        'media_player.living_tv',
      ]);

      // Partial unavailability: mark Coffee maker missingSince → Evening returns `partial`, other 3 still succeed!
      await m.t.services.db
        .update(houseDevices)
        .set({ missingSince: m.t.services.clock() })
        .where(eq(houseDevices.id, coffeeDevId));
      try {
        ha.serviceCalls.length = 0;
        const partial = await client.request('house.scene.run', { params: B, body: { sceneId: eveningId } });
        const pOut = resultOf<HouseSceneRunResult>(partial);
        expect(pOut.outcome).toBe('partial');
        expect(pOut.results.find((r) => r.deviceId === coffeeDevId)).toMatchObject({
          outcome: 'failed',
          errorCode: 'unavailable',
        });
        expect(pOut.results.filter((r) => r.outcome === 'done')).toHaveLength(3);
      } finally {
        await m.t.services.db
          .update(houseDevices)
          .set({ missingSince: null })
          .where(eq(houseDevices.id, coffeeDevId));
      }
    } finally {
      await client.close();
    }
  });

  it('serves Dusty house tools strictly by asker permissions and turn type', async () => {
    const ownerDisp = await createDispatch({ askedById: IDS.mara });
    const askUseDisp = await createDispatch({ askedById: memberAskUseId, capped: true });
    const askSeeDisp = await createDispatch({ askedById: memberAskSeeOnlyId, capped: true });
    const askDoorsDisp = await createDispatch({ askedById: memberAskDoorsId, capped: true });
    const noHouseDisp = await createDispatch({ askedById: memberNoHouseId, capped: true });
    const outsideDisp = await createDispatch({ onBehalfOfAccountId: null });
    const autoDisp = await createDispatch({ askedById: IDS.mara, trigger: 'automation' });
    const financeDisp = await createDispatch({ askedById: IDS.mara, finance: true });

    const namesOf = async (dispId: string) =>
      (await mcpToolList(m.t.services, IDS.dusty, dispId))
        .map((t) => t.name)
        .filter((n) => n.startsWith('house_'));

    expect((await namesOf(ownerDisp)).sort()).toEqual([
      'house_act',
      'house_device',
      'house_door',
      'house_overview',
      'house_room',
      'house_scene_run',
    ]);
    expect((await namesOf(askUseDisp)).sort()).toEqual([
      'house_act',
      'house_device',
      'house_overview',
      'house_room',
      'house_scene_run',
    ]);
    expect((await namesOf(askSeeDisp)).sort()).toEqual([
      'house_act',
      'house_device',
      'house_overview',
      'house_room',
    ]);
    expect((await namesOf(askDoorsDisp)).sort()).toEqual([
      'house_act',
      'house_device',
      'house_door',
      'house_overview',
      'house_room',
      'house_scene_run',
    ]);
    expect(await namesOf(noHouseDisp)).toEqual([]);
    expect(await namesOf(outsideDisp)).toEqual([]);
    expect(await namesOf(autoDisp)).toEqual([]);
    expect(await namesOf(financeDisp)).toEqual([]);

    // Calling an unserved tool (`house_door` for member without doors) is refused.
    const refusedDoor = await mcpCall(askUseDisp, 'house_door', { device: 'Front door', command: 'unlock' });
    expect(refusedDoor.isError).toBe(true);
  });

  it('runs permitted taps and scenes directly for owner and Ask members, asks on cards for doors and over-limit changes, and binds callTarget', async () => {
    // Create an owner-only Warm boost scene (25°C, above the 22°C member limit) so we can verify member hiding.
    const warmSave = await m.t.services.pipeline.commit(
      houseSceneSet,
      {
        name: 'Warm boost',
        roomId: livingRoomId,
        actions: [
          {
            deviceId: thermoDevId,
            capabilityId: thermoCapId,
            action: { kind: 'set_temperature', temperature: 25 },
          },
        ],
      },
      { burrowId: TEST_BURROW_ID, actorId: IDS.mara },
    );
    expect(warmSave.status).toBe('ok');

    const ownerDisp = await createDispatch({ askedById: IDS.mara });
    const askUseDisp = await createDispatch({ askedById: memberAskUseId, capped: true });
    const askSeeDisp = await createDispatch({ askedById: memberAskSeeOnlyId, capped: true });
    const askDoorsDisp = await createDispatch({ askedById: memberAskDoorsId, capped: true });

    // 1. Owner reads by name, stays under 48 KiB and 64 KiB limits.
    const ovOwner = await mcpCall(ownerDisp, 'house_overview');
    expect(ovOwner.isError).toBeFalsy();
    expect(utf8ByteLength(JSON.stringify(ovOwner.structuredContent))).toBeLessThanOrEqual(
      HOUSE_TOOL_MAX_BYTES,
    );
    expect(utf8ByteLength(JSON.stringify(ovOwner.structuredContent))).toBeLessThan(SESSION_MAX_RESULT_BYTES);
    const ovOwnerBody = ovOwner.structuredContent as {
      rooms: { name: string }[];
      doors: { name: string }[] | null;
      scenes: { name: string }[];
    };
    expect(ovOwnerBody.rooms.map((r) => r.name)).toContain('Living room');
    expect(ovOwnerBody.doors?.map((d) => d.name)).toContain('Front door');
    expect(ovOwnerBody.scenes.map((s) => s.name)).toEqual(
      expect.arrayContaining(['Evening', 'Warm boost', 'All off']),
    );

    const roomOwner = await mcpCall(ownerDisp, 'house_room', { room: 'Living room' });
    expect(roomOwner.isError).toBeFalsy();
    const devOwner = await mcpCall(ownerDisp, 'house_device', {
      device: 'Ceiling light',
      room: 'Living room',
    });
    expect(devOwner.isError).toBeFalsy();

    // 2. Ask member reads strictly their projected view (no doors, no Warm boost, no Server rack lamp, no HA Movie).
    const ovMember = await mcpCall(askUseDisp, 'house_overview');
    expect(ovMember.isError).toBeFalsy();
    const ovMemberBody = ovMember.structuredContent as {
      doors: unknown;
      scenes: { name: string }[];
    };
    expect(ovMemberBody.doors).toBeNull();
    expect(ovMemberBody.scenes.map((s) => s.name)).toContain('Evening');
    expect(ovMemberBody.scenes.map((s) => s.name)).not.toContain('Warm boost');

    const hiddenDev = await mcpCall(askUseDisp, 'house_device', { device: 'Server rack lamp' });
    expect(hiddenDev.isError).toBe(true);
    const hiddenHaScene = await mcpCall(askUseDisp, 'house_device', { device: 'HA Movie' });
    expect(hiddenHaScene.isError).toBe(true);

    // Dynamic capability hiding: reclassifying Coffee maker to owner-only immediately hides "Evening" from Lia.
    await m.t.services.pipeline.commit(
      houseDevicesSet,
      { deviceId: coffeeDevId, deviceClass: 'owner' },
      { burrowId: TEST_BURROW_ID, actorId: IDS.mara },
    );
    try {
      const ovAfterReclass = await mcpCall(askUseDisp, 'house_overview');
      expect(ovAfterReclass.isError).toBeFalsy();
      const scenesAfterReclass = (ovAfterReclass.structuredContent as { scenes: { name: string }[] }).scenes;
      expect(scenesAfterReclass.map((s) => s.name)).not.toContain('Evening');

      const blockedSceneRun = await mcpCall(askUseDisp, 'house_scene_run', { scene: 'Evening' });
      expect(blockedSceneRun.isError).toBe(true);
    } finally {
      await m.t.services.pipeline.commit(
        houseDevicesSet,
        { deviceId: coffeeDevId, deviceClass: 'everyday' },
        { burrowId: TEST_BURROW_ID, actorId: IDS.mara },
      );
    }

    // 3. Ask (capped) member with `use`: `house_act` on everyday light runs DIRECTLY as Lia's tap (no card!).
    ha.serviceCalls.length = 0;
    const memberTap = await mcpCall(askUseDisp, 'house_act', {
      device: 'Ceiling light',
      room: 'Living room',
      action: 'turn_on',
      brightness: 65,
    });
    expect(memberTap.isError).toBeFalsy();
    expect(memberTap.structuredContent).toMatchObject({
      status: 'ok',
      deviceId: ceilingDevId,
      result: { outcome: 'done' },
    });
    expect(ha.serviceCalls).toHaveLength(1);
    const tapActionId = (memberTap.structuredContent as { result: { actionId: string } }).result.actionId;
    const [tapRow] = await m.t.services.db
      .select()
      .from(houseActions)
      .where(eq(houseActions.id, tapActionId));
    expect(tapRow?.actorId).toBe(memberAskUseId);

    // 4. Ask (capped) member with `use`: `house_scene_run` on "Evening" runs DIRECTLY as Lia's tap (no card!),
    // while "Warm boost" (outside member's 22°C climate limit) is not found!
    ha.serviceCalls.length = 0;
    const memberScene = await mcpCall(askUseDisp, 'house_scene_run', {
      scene: 'Evening',
      room: 'Living room',
    });
    expect(memberScene.isError).toBeFalsy();
    expect(memberScene.structuredContent).toMatchObject({
      status: 'ok',
      sceneName: 'Evening',
      result: { outcome: 'done' },
    });
    expect(ha.serviceCalls).toHaveLength(4);

    const hiddenScene = await mcpCall(askUseDisp, 'house_scene_run', { scene: 'Warm boost' });
    expect(hiddenScene.isError).toBe(true);

    // 5. Ask member setting Thermostat to 25°C (beyond 22°C member limit, within device range) posts an approval card!
    ha.serviceCalls.length = 0;
    const overLimit = await mcpCall(askUseDisp, 'house_act', {
      device: 'Thermostat',
      action: 'set_temperature',
      temperature: 25,
    });
    expect(overLimit.isError).toBeFalsy();
    expect(overLimit.structuredContent).toMatchObject({ status: 'pending_approval' });
    expect(ha.serviceCalls).toHaveLength(0);

    const overApprovalId = (overLimit.structuredContent as { approvalId: string }).approvalId;
    const overApprovalNum = (overLimit.structuredContent as { approvalNumber: number }).approvalNumber;
    const overDone = subscribeApprovalExecution(overApprovalId, 'succeeded');
    const approveOver = await m.t.services.pipeline.commit(
      decideApproval,
      { number: overApprovalNum, decision: 'approve' },
      { burrowId: TEST_BURROW_ID, actorId: IDS.mara },
    );
    expect(approveOver.status).toBe('ok');
    await overDone;
    expect(
      ha.serviceCalls.some(
        (c) => c.domain === 'climate' && c.service === 'set_temperature' && c.service_data.temperature === 25,
      ),
    ).toBe(true);

    // 6. See-only Ask member asking to toggle Ceiling light posts an approval card to the owner!
    ha.serviceCalls.length = 0;
    const seeOnlyAct = await mcpCall(askSeeDisp, 'house_act', {
      device: 'Ceiling light',
      action: 'turn_off',
    });
    expect(seeOnlyAct.isError).toBeFalsy();
    expect(seeOnlyAct.structuredContent).toMatchObject({ status: 'pending_approval' });
    expect(ha.serviceCalls).toHaveLength(0);

    // 7. Owner calling `house_door` ALWAYS asks on an approval card (even when Dusty has `connections.write: can`!)
    ha.serviceCalls.length = 0;
    const ownerDoor = await mcpCall(ownerDisp, 'house_door', {
      device: 'Front door',
      command: 'unlock',
    });
    expect(ownerDoor.isError).toBeFalsy();
    expect(ownerDoor.structuredContent).toMatchObject({ status: 'pending_approval' });
    expect(ha.serviceCalls).toHaveLength(0);

    const doorApprovalId = (ownerDoor.structuredContent as { approvalId: string }).approvalId;
    const doorApprovalNum = (ownerDoor.structuredContent as { approvalNumber: number }).approvalNumber;
    const doorDone = subscribeApprovalExecution(doorApprovalId, 'succeeded');
    const approveDoor = await m.t.services.pipeline.commit(
      decideApproval,
      { number: doorApprovalNum, decision: 'approve' },
      { burrowId: TEST_BURROW_ID, actorId: IDS.mara },
    );
    expect(approveDoor.status).toBe('ok');
    await doorDone;
    expect(ha.serviceCalls.some((c) => c.domain === 'lock' && c.service === 'unlock')).toBe(true);

    const [woken] = await m.t.services.db
      .select()
      .from(dispatches)
      .where(and(eq(dispatches.burrowId, TEST_BURROW_ID), eq(dispatches.trigger, 'approval_granted')))
      .orderBy(desc(dispatches.createdAt))
      .limit(1);
    expect(woken).toBeDefined();

    // 8. Member with `doors: true` calling `house_door` posts a card bound to `callTarget`; if HA changes
    // before approval, approving fails cleanly and sends NOTHING to HA!
    ha.serviceCalls.length = 0;
    const memberDoor = await mcpCall(askDoorsDisp, 'house_door', {
      device: 'Front door',
      command: 'lock',
    });
    expect(memberDoor.isError).toBeFalsy();
    expect(memberDoor.structuredContent).toMatchObject({ status: 'pending_approval' });
    const boundApprovalId = (memberDoor.structuredContent as { approvalId: string }).approvalId;
    const boundApprovalNum = (memberDoor.structuredContent as { approvalNumber: number }).approvalNumber;

    // Change the HA connection URL (altering its `callTarget`) before the owner approves.
    await m.t.services.db
      .update(catalogConnections)
      .set({ fields: { url: 'http://198.51.100.99:8123' } })
      .where(eq(catalogConnections.id, haConnId));
    try {
      const boundFailed = subscribeApprovalExecution(boundApprovalId, 'failed');
      await m.t.services.pipeline.commit(
        decideApproval,
        { number: boundApprovalNum, decision: 'approve' },
        { burrowId: TEST_BURROW_ID, actorId: IDS.mara },
      );
      await boundFailed;
      expect(ha.serviceCalls).toHaveLength(0);
    } finally {
      await m.t.services.db
        .update(catalogConnections)
        .set({ fields: { url: ha.baseUrl } })
        .where(eq(catalogConnections.id, haConnId));
    }
  });

  it('enforces everyday-only card-free house_act, own-turn gating, clear card wording, House projection, door-device controls, and plain approval replies', async () => {
    const ownerDisp = await createDispatch({ askedById: IDS.mara });
    const lookDisp = await createDispatch({ askedById: IDS.mara, trigger: 'look' });
    const notifyDisp = await createDispatch({ askedById: IDS.mara, trigger: 'notify' });
    const noAskerDisp = await createDispatch({ askedById: null, trigger: 'notify' });
    const askDoorsDisp = await createDispatch({ askedById: memberAskDoorsId, capped: true });
    const askTechDisp = await createDispatch({ askedById: memberAskTechId, capped: true });

    // 1. SAFETY: HA script and valve through `house_act` BOTH end on a card even for the owner!
    ha.serviceCalls.length = 0;
    const scriptRes = await mcpCall(ownerDisp, 'house_act', {
      device: 'Goodnight routine',
      action: 'activate_scene',
    });
    expect(scriptRes.isError).toBeFalsy();
    expect(scriptRes.structuredContent).toMatchObject({ status: 'pending_approval' });

    const valveRes = await mcpCall(ownerDisp, 'house_act', {
      device: 'Main water valve',
      action: 'turn_on',
    });
    expect(valveRes.isError).toBeFalsy();
    expect(valveRes.structuredContent).toMatchObject({ status: 'pending_approval' });
    expect(ha.serviceCalls).toHaveLength(0);

    // 2. SAFETY: `look` and `notify` turns get a card for BOTH `house_act` and `house_scene_run` (even for everyday controls!).
    const lookAct = await mcpCall(lookDisp, 'house_act', {
      device: 'Ceiling light',
      action: 'turn_on',
    });
    expect(lookAct.isError).toBeFalsy();
    expect(lookAct.structuredContent).toMatchObject({ status: 'pending_approval' });

    const lookScene = await mcpCall(lookDisp, 'house_scene_run', {
      scene: 'Evening',
      room: 'Living room',
    });
    expect(lookScene.isError).toBeFalsy();
    expect(lookScene.structuredContent).toMatchObject({ status: 'pending_approval' });

    const notifyAct = await mcpCall(notifyDisp, 'house_act', {
      device: 'Ceiling light',
      action: 'turn_off',
    });
    expect(notifyAct.isError).toBeFalsy();
    expect(notifyAct.structuredContent).toMatchObject({ status: 'pending_approval' });

    const notifyScene = await mcpCall(notifyDisp, 'house_scene_run', {
      scene: 'Evening',
      room: 'Living room',
    });
    expect(notifyScene.isError).toBeFalsy();
    expect(notifyScene.structuredContent).toMatchObject({ status: 'pending_approval' });
    expect(ha.serviceCalls).toHaveLength(0);

    // A turn in a channel with NO recorded asker never becomes the owner (zero House tools served, calls refused).
    const noAskerTools = (await mcpToolList(m.t.services, IDS.dusty, noAskerDisp))
      .map((t) => t.name)
      .filter((n) => n.startsWith('house_'));
    expect(noAskerTools).toEqual([]);
    const noAskerOv = await mcpCall(noAskerDisp, 'house_overview');
    expect(noAskerOv.isError).toBe(true);

    // A schedule created from Mara's own turn runs everyday `house_act` card-free; one from a `look` turn gets a card.
    const ownSchedId = newId('agentSchedule');
    const lookSchedId = newId('agentSchedule');
    await m.t.services.db.insert(agentSchedules).values([
      {
        id: ownSchedId,
        burrowId: TEST_BURROW_ID,
        agentId: IDS.dusty,
        conversationId: IDS.billing,
        forAccountId: ownerAccountId,
        prompt: 'Turn off ceiling light',
        when: { kind: 'at', at: new Date().toISOString() },
        status: 'active',
        anchorAt: m.t.services.clock(),
        createdByDispatchId: ownerDisp,
        createdAt: m.t.services.clock(),
        updatedAt: m.t.services.clock(),
      },
      {
        id: lookSchedId,
        burrowId: TEST_BURROW_ID,
        agentId: IDS.dusty,
        conversationId: IDS.billing,
        forAccountId: ownerAccountId,
        prompt: 'Turn off ceiling light',
        when: { kind: 'at', at: new Date().toISOString() },
        status: 'active',
        anchorAt: m.t.services.clock(),
        createdByDispatchId: lookDisp,
        createdAt: m.t.services.clock(),
        updatedAt: m.t.services.clock(),
      },
    ]);
    const ownSchedDisp = await createDispatch({
      askedById: IDS.mara,
      trigger: 'schedule',
      scheduleId: ownSchedId,
    });
    const lookSchedDisp = await createDispatch({
      askedById: IDS.mara,
      trigger: 'schedule',
      scheduleId: lookSchedId,
    });
    const ownSchedAct = await mcpCall(ownSchedDisp, 'house_act', {
      device: 'Ceiling light',
      action: 'turn_off',
    });
    expect(ownSchedAct.isError).toBeFalsy();
    expect(ownSchedAct.structuredContent).toMatchObject({ status: 'ok' });

    const lookSchedAct = await mcpCall(lookSchedDisp, 'house_act', {
      device: 'Ceiling light',
      action: 'turn_on',
    });
    expect(lookSchedAct.isError).toBeFalsy();
    expect(lookSchedAct.structuredContent).toMatchObject({ status: 'pending_approval' });

    // 3. Card wording: names control + device ("Turn on Boiler outlet on Kitchen"), resolves toggle to turn_on/turn_off,
    // and names gate/garage/door ("Open gate Driveway").
    // When a switch's state is not yet known (room unwatched), `toggle` refuses instead of posting an ambiguous card.
    const unknownToggle = await mcpCall(lookDisp, 'house_act', {
      device: 'Kitchen',
      capability: 'Boiler outlet',
      action: 'toggle',
    });
    expect(unknownToggle.isError).toBe(true);

    // Watch Living room so `switch.kitchen_boiler`'s live state (`off`) is subscribed, then verify `toggle` -> `turn_on`!
    const watchClient = await m.client(mara);
    try {
      const boilerReady = waitForEntityState('switch.kitchen_boiler');
      const watchRes = await watchClient.request('house.watch', { roomId: livingRoomId });
      expect(watchRes.t).toBe('result');
      await boilerReady;

      const toggleCardRes = await mcpCall(lookDisp, 'house_act', {
        device: 'Kitchen',
        capability: 'Boiler outlet',
        action: 'toggle',
      });
      expect(toggleCardRes.isError).toBeFalsy();
      expect(toggleCardRes.structuredContent).toMatchObject({ status: 'pending_approval' });
      const toggleApprovalId = (toggleCardRes.structuredContent as { approvalId: string }).approvalId;
      const [toggleApproval] = await m.t.services.db
        .select()
        .from(approvals)
        .where(eq(approvals.id, toggleApprovalId));
      expect(toggleApproval?.title).toBe('Turn on Boiler outlet on Kitchen');
      expect(toggleApproval?.whatHappens[0]).toContain('Turn on Boiler outlet on Kitchen');
      expect((toggleApproval?.command?.input as { action?: { kind?: string } })?.action?.kind).toBe(
        'turn_on',
      );
    } finally {
      await watchClient.close();
    }

    // 4. House's own device projection: member with `doors` reaches owner-marked gate Driveway via `house_door`,
    // and card says "Open gate Driveway"; member with `technical` sees Technical Solar inverter via overview & device!
    const gateCardRes = await mcpCall(askDoorsDisp, 'house_door', {
      device: 'Driveway',
      command: 'open',
    });
    expect(gateCardRes.structuredContent).toMatchObject({ status: 'pending_approval' });
    expect(gateCardRes.isError).toBeFalsy();
    const gateApprovalId = (gateCardRes.structuredContent as { approvalId: string }).approvalId;
    const [gateApproval] = await m.t.services.db
      .select()
      .from(approvals)
      .where(eq(approvals.id, gateApprovalId));
    expect(gateApproval?.title).toBe('Open gate Driveway');
    expect(gateApproval?.whatHappens[0]).toContain('Open gate Driveway');

    const techOv = await mcpCall(askTechDisp, 'house_overview');
    expect(techOv.isError).toBeFalsy();
    const techList = (techOv.structuredContent as { technical: { name: string }[] | null }).technical;
    expect(techList?.map((d) => d.name)).toContain('Solar inverter');
    const techDev = await mcpCall(askTechDisp, 'house_device', { device: 'Solar inverter' });
    expect(techDev.isError).toBeFalsy();

    // 6. Light on an owner-marked door device (`actedWith === 'doors'`): excluded from owner's All off AND
    // always gets a card through `house_act` even for owner or member with `doors`.
    ha.serviceCalls.length = 0;
    const ownerAllOff = await m.t.services.pipeline.commit(
      houseSceneRun,
      { sceneId: allOffSceneId(livingRoomId) },
      { burrowId: TEST_BURROW_ID, actorId: IDS.mara },
    );
    expect(ownerAllOff.status).toBe('ok');
    if (ownerAllOff.status === 'ok') {
      expect(ownerAllOff.result.results.some((r) => r.capabilityId === porchLampCapId)).toBe(false);
    }

    ha.serviceCalls.length = 0;
    const ownerDoorLight = await mcpCall(ownerDisp, 'house_act', {
      device: 'Porch door',
      action: 'turn_off',
    });
    expect(ownerDoorLight.isError).toBeFalsy();
    expect(ownerDoorLight.structuredContent).toMatchObject({ status: 'pending_approval' });
    const memberDoorLight = await mcpCall(askDoorsDisp, 'house_act', {
      device: 'Porch door',
      action: 'turn_off',
    });
    expect(memberDoorLight.isError).toBeFalsy();
    expect(memberDoorLight.structuredContent).toMatchObject({ status: 'pending_approval' });
    expect(ha.serviceCalls).toHaveLength(0);

    // 9. Plain short lines in chat after approval failure: raw HA error detail NEVER leaks into grantedResult!
    const rawDetail = 'raw_ha_traceback_secret_502_entity_error';
    const failCardRes = await mcpCall(lookDisp, 'house_act', {
      device: 'Ceiling light',
      action: 'turn_on',
    });
    expect(failCardRes.isError).toBeFalsy();
    const failApprovalId = (failCardRes.structuredContent as { approvalId: string }).approvalId;
    const failApprovalNum = (failCardRes.structuredContent as { approvalNumber: number }).approvalNumber;

    ha.failNextCall('unknown_error', rawDetail);
    const failDone = subscribeApprovalExecution(failApprovalId, 'failed');
    await m.t.services.pipeline.commit(
      decideApproval,
      { number: failApprovalNum, decision: 'approve' },
      { burrowId: TEST_BURROW_ID, actorId: IDS.mara },
    );
    const execResult = await failDone;
    // More detail on the card's execution may carry the source detail...
    expect(execResult.error).toContain(rawDetail);
    // ...while the chat / woken-agent grantedResult is strictly a short plain English line without raw detail!
    const wokenResult = await grantedResultOf(m.t.services.db, m.t.services.custody, failApprovalId);
    expect(wokenResult?.outcome).toBe('failed');
    expect(wokenResult?.text).not.toContain(rawDetail);
    expect(wokenResult?.text.length).toBeLessThan(120);
  });

  it('keeps card follow-ups bound to their origin turn, tells on pre-send conflicts, narrows startup subscriptions, says Part of the scene ran, and binds member All off capability ids', async () => {
    const ownerDisp = await createDispatch({ askedById: IDS.mara });
    const lookDisp = await createDispatch({ askedById: IDS.mara, trigger: 'look' });
    const memberLookDisp = await createDispatch({
      askedById: memberAskUseId,
      capped: true,
      trigger: 'look',
    });

    // 1. SAFETY: A card from a `look` turn answered YES or NO wakes a follow-up turn that is STILL NOT an own turn!
    ha.serviceCalls.length = 0;
    const lookYesCard = await mcpCall(lookDisp, 'house_act', {
      device: 'Ceiling light',
      action: 'turn_on',
    });
    expect(lookYesCard.isError).toBeFalsy();
    expect(lookYesCard.structuredContent).toMatchObject({ status: 'pending_approval' });
    const lookYesId = (lookYesCard.structuredContent as { approvalId: string }).approvalId;
    const lookYesNum = (lookYesCard.structuredContent as { approvalNumber: number }).approvalNumber;

    const lookYesDone = subscribeApprovalExecution(lookYesId, 'succeeded');
    await m.t.services.pipeline.commit(
      decideApproval,
      { number: lookYesNum, decision: 'approve' },
      { burrowId: TEST_BURROW_ID, actorId: IDS.mara },
    );
    await lookYesDone;

    const [grantedFollowup] = await m.t.services.db
      .select()
      .from(dispatches)
      .where(and(eq(dispatches.approvalId, lookYesId), eq(dispatches.trigger, 'approval_granted')));
    expect(grantedFollowup).toBeDefined();
    const grantedId = must(grantedFollowup?.id, 'approval_granted followup dispatch');

    ha.serviceCalls.length = 0;
    const actAfterYes = await mcpCall(grantedId, 'house_act', {
      device: 'Ceiling light',
      action: 'turn_off',
    });
    expect(actAfterYes.isError).toBeFalsy();
    expect(actAfterYes.structuredContent).toMatchObject({ status: 'pending_approval' });

    const sceneAfterYes = await mcpCall(grantedId, 'house_scene_run', {
      scene: 'All off',
      room: 'Living room',
    });
    expect(sceneAfterYes.isError).toBeFalsy();
    expect(sceneAfterYes.structuredContent).toMatchObject({ status: 'pending_approval' });
    expect(ha.serviceCalls).toHaveLength(0);

    // Same for NO (`approval_declined`) and a retry of that `approval_declined` turn!
    const lookNoCard = await mcpCall(lookDisp, 'house_scene_run', {
      scene: 'All off',
      room: 'Living room',
    });
    expect(lookNoCard.isError).toBeFalsy();
    expect(lookNoCard.structuredContent).toMatchObject({ status: 'pending_approval' });
    const lookNoId = (lookNoCard.structuredContent as { approvalId: string }).approvalId;
    const lookNoNum = (lookNoCard.structuredContent as { approvalNumber: number }).approvalNumber;

    const [lookNoApproval] = await m.t.services.db
      .select({ messageId: approvals.messageId })
      .from(approvals)
      .where(eq(approvals.id, lookNoId));
    const lookNoCardMsgId = must(lookNoApproval?.messageId, 'declined approval card message id');

    await m.t.services.pipeline.commit(
      decideApproval,
      { number: lookNoNum, decision: 'decline' },
      { burrowId: TEST_BURROW_ID, actorId: IDS.mara },
    );
    const [declinedFollowup] = await m.t.services.db
      .select()
      .from(dispatches)
      .where(
        and(
          eq(dispatches.burrowId, TEST_BURROW_ID),
          eq(dispatches.trigger, 'approval_declined'),
          eq(dispatches.threadRootId, lookNoCardMsgId),
        ),
      );
    expect(declinedFollowup).toBeDefined();
    const declinedId = must(declinedFollowup?.id, 'approval_declined followup dispatch');

    ha.serviceCalls.length = 0;
    const actAfterNo = await mcpCall(declinedId, 'house_act', {
      device: 'Ceiling light',
      action: 'turn_off',
    });
    expect(actAfterNo.isError).toBeFalsy();
    expect(actAfterNo.structuredContent).toMatchObject({ status: 'pending_approval' });

    const sceneAfterNo = await mcpCall(declinedId, 'house_scene_run', {
      scene: 'All off',
      room: 'Living room',
    });
    expect(sceneAfterNo.isError).toBeFalsy();
    expect(sceneAfterNo.structuredContent).toMatchObject({ status: 'pending_approval' });

    const retryOfDeclined = await createDispatch({
      askedById: IDS.mara,
      trigger: 'retry',
      retryOfId: declinedId,
    });
    const actAfterRetry = await mcpCall(retryOfDeclined, 'house_act', {
      device: 'Ceiling light',
      action: 'turn_off',
    });
    expect(actAfterRetry.isError).toBeFalsy();
    expect(actAfterRetry.structuredContent).toMatchObject({ status: 'pending_approval' });
    expect(ha.serviceCalls).toHaveLength(0);

    // Positive control: a card asked by Mara's own turn (`ownerDisp`) keeps `ownTurn: true` in its `approval_granted` follow-up.
    const ownValveCard = await mcpCall(ownerDisp, 'house_act', {
      device: 'Main water valve',
      action: 'turn_on',
    });
    expect(ownValveCard.isError).toBeFalsy();
    const ownValveId = (ownValveCard.structuredContent as { approvalId: string }).approvalId;
    const ownValveNum = (ownValveCard.structuredContent as { approvalNumber: number }).approvalNumber;
    const ownValveDone = subscribeApprovalExecution(ownValveId, 'succeeded');
    await m.t.services.pipeline.commit(
      decideApproval,
      { number: ownValveNum, decision: 'approve' },
      { burrowId: TEST_BURROW_ID, actorId: IDS.mara },
    );
    await ownValveDone;

    const [ownFollowup] = await m.t.services.db
      .select()
      .from(dispatches)
      .where(and(eq(dispatches.approvalId, ownValveId), eq(dispatches.trigger, 'approval_granted')));
    const ownFollowupId = must(ownFollowup?.id, 'own-turn approval_granted followup');
    const actInOwnFollowup = await mcpCall(ownFollowupId, 'house_act', {
      device: 'Ceiling light',
      action: 'turn_off',
    });
    expect(actInOwnFollowup.isError).toBeFalsy();
    expect(actInOwnFollowup.structuredContent).toMatchObject({ status: 'ok' });

    // And a declined card asked by Mara's own turn (`ownerDisp`) also keeps `ownTurn: true` via its card message link.
    const ownDeclineCard = await mcpCall(ownerDisp, 'house_act', {
      device: 'Main water valve',
      action: 'turn_off',
    });
    expect(ownDeclineCard.isError).toBeFalsy();
    const ownDeclineId = (ownDeclineCard.structuredContent as { approvalId: string }).approvalId;
    const ownDeclineNum = (ownDeclineCard.structuredContent as { approvalNumber: number }).approvalNumber;
    const [ownDeclineRow] = await m.t.services.db
      .select({ messageId: approvals.messageId })
      .from(approvals)
      .where(eq(approvals.id, ownDeclineId));
    await m.t.services.pipeline.commit(
      decideApproval,
      { number: ownDeclineNum, decision: 'decline' },
      { burrowId: TEST_BURROW_ID, actorId: IDS.mara },
    );
    const [ownDeclineFollowup] = await m.t.services.db
      .select()
      .from(dispatches)
      .where(
        and(
          eq(dispatches.burrowId, TEST_BURROW_ID),
          eq(dispatches.trigger, 'approval_declined'),
          eq(dispatches.threadRootId, must(ownDeclineRow?.messageId, 'own decline card message id')),
        ),
      );
    const actInOwnDeclineFollowup = await mcpCall(
      must(ownDeclineFollowup?.id, 'own-turn approval_declined followup'),
      'house_act',
      {
        device: 'Ceiling light',
        action: 'turn_on',
      },
    );
    expect(actInOwnDeclineFollowup.isError).toBeFalsy();
    expect(actInOwnDeclineFollowup.structuredContent).toMatchObject({ status: 'ok' });

    // 2. A yes that fails in inner `pipeline.commit` with an ApiError `conflict` BEFORE sending to HA still tells Dusty!
    // (a) `house.assistant_act`: HA connection becomes inactive before approval -> conflict thrown before sending.
    ha.serviceCalls.length = 0;
    const preFailActCard = await mcpCall(lookDisp, 'house_act', {
      device: 'Ceiling light',
      action: 'turn_on',
    });
    expect(preFailActCard.isError).toBeFalsy();
    const preFailActId = (preFailActCard.structuredContent as { approvalId: string }).approvalId;
    const preFailActNum = (preFailActCard.structuredContent as { approvalNumber: number }).approvalNumber;

    await m.t.services.db
      .update(catalogConnections)
      .set({ status: 'needs_reauth' })
      .where(eq(catalogConnections.id, haConnId));
    try {
      const preFailDone = subscribeApprovalExecution(preFailActId, 'failed');
      await m.t.services.pipeline.commit(
        decideApproval,
        { number: preFailActNum, decision: 'approve' },
        { burrowId: TEST_BURROW_ID, actorId: IDS.mara },
      );
      await preFailDone;
      expect(ha.serviceCalls).toHaveLength(0);
      const preFailTold = await grantedResultOf(m.t.services.db, m.t.services.custody, preFailActId);
      expect(preFailTold?.outcome).toBe('failed');
      expect(preFailTold?.text).toContain('isn’t available');
    } finally {
      await m.t.services.db
        .update(catalogConnections)
        .set({ status: 'active' })
        .where(eq(catalogConnections.id, haConnId));
    }

    // (b) `house.assistant_scene_run`: a device in the scene is hidden before approval -> conflict thrown before sending.
    const preFailSceneCard = await mcpCall(lookDisp, 'house_scene_run', {
      scene: 'Evening',
      room: 'Living room',
    });
    expect(preFailSceneCard.isError).toBeFalsy();
    const preFailSceneId = (preFailSceneCard.structuredContent as { approvalId: string }).approvalId;
    const preFailSceneNum = (preFailSceneCard.structuredContent as { approvalNumber: number }).approvalNumber;

    await m.t.services.db.update(houseDevices).set({ hidden: true }).where(eq(houseDevices.id, ceilingDevId));
    try {
      const preFailSceneDone = subscribeApprovalExecution(preFailSceneId, 'failed');
      await m.t.services.pipeline.commit(
        decideApproval,
        { number: preFailSceneNum, decision: 'approve' },
        { burrowId: TEST_BURROW_ID, actorId: IDS.mara },
      );
      await preFailSceneDone;
      expect(ha.serviceCalls).toHaveLength(0);
      const sceneTold = await grantedResultOf(m.t.services.db, m.t.services.custody, preFailSceneId);
      expect(sceneTold?.outcome).toBe('failed');
      expect(sceneTold?.text).toContain('isn’t available');
    } finally {
      await m.t.services.db
        .update(houseDevices)
        .set({ hidden: false })
        .where(eq(houseDevices.id, ceilingDevId));
    }

    // 3. Narrow start-up base subscription: contact sensor subscribes its contact entity, NOT battery/voltage/link quality.
    const subscribed = ha.subscribedEntityIds();
    expect(subscribed).toContain('binary_sensor.back_door_contact');
    expect(subscribed).toContain('cover.driveway_gate');
    expect(subscribed).not.toContain('sensor.back_door_battery');
    expect(subscribed).not.toContain('sensor.back_door_voltage');
    expect(subscribed).not.toContain('sensor.back_door_linkquality');

    // 5. Partial-scene approval follow-up says "Part of the scene ran" (never "Most controls ran…").
    ha.serviceCalls.length = 0;
    const partialCard = await mcpCall(lookDisp, 'house_scene_run', {
      scene: 'Evening',
      room: 'Living room',
    });
    expect(partialCard.isError).toBeFalsy();
    const partialId = (partialCard.structuredContent as { approvalId: string }).approvalId;
    const partialNum = (partialCard.structuredContent as { approvalNumber: number }).approvalNumber;

    ha.failNextCall('unknown_error', 'one_device_failed_partial');
    const partialDone = subscribeApprovalExecution(partialId, 'succeeded');
    await m.t.services.pipeline.commit(
      decideApproval,
      { number: partialNum, decision: 'approve' },
      { burrowId: TEST_BURROW_ID, actorId: IDS.mara },
    );
    await partialDone;
    const partialTold = await grantedResultOf(m.t.services.db, m.t.services.custody, partialId);
    expect(partialTold?.outcome).toBe('done');
    expect(partialTold?.text).toContain('Part of the scene ran');
    expect(partialTold?.text.toLowerCase()).not.toContain('most controls');

    // 7. A member's All off card binds ONLY the member's visible capability ids so approving as owner never touches owner-only lights!
    ha.serviceCalls.length = 0;
    const memberAllOffCard = await mcpCall(memberLookDisp, 'house_scene_run', {
      scene: 'All off',
      room: 'Living room',
    });
    expect(memberAllOffCard.isError).toBeFalsy();
    expect(memberAllOffCard.structuredContent).toMatchObject({ status: 'pending_approval' });
    const memberAllOffId = (memberAllOffCard.structuredContent as { approvalId: string }).approvalId;
    const memberAllOffNum = (memberAllOffCard.structuredContent as { approvalNumber: number }).approvalNumber;

    const [memberAllOffRow] = await m.t.services.db
      .select()
      .from(approvals)
      .where(eq(approvals.id, memberAllOffId));
    const boundCaps = (
      memberAllOffRow?.action as { params?: { data?: { capabilityIds?: string[] } } } | undefined
    )?.params?.data?.capabilityIds;
    expect(boundCaps).toBeDefined();
    expect(boundCaps).toContain(ceilingCapId);
    expect(boundCaps).toContain(fanCapId);
    expect(boundCaps).toContain(tvCapId);
    expect(boundCaps).not.toContain(rackLampCapId);
    expect(boundCaps).not.toContain(porchLampCapId);
    expect(memberAllOffRow?.whatHappens[0]).toContain(`${boundCaps?.length} controls`);

    const memberAllOffDone = subscribeApprovalExecution(memberAllOffId, 'succeeded');
    await m.t.services.pipeline.commit(
      decideApproval,
      { number: memberAllOffNum, decision: 'approve' },
      { burrowId: TEST_BURROW_ID, actorId: IDS.mara },
    );
    await memberAllOffDone;

    const turnedOffEntities = ha.serviceCalls
      .filter((c) => c.service === 'turn_off')
      .map((c) => c.service_data.entity_id);
    expect(turnedOffEntities).toHaveLength(boundCaps?.length ?? 0);
    expect(turnedOffEntities).toContain('light.ceiling');
    expect(turnedOffEntities).toContain('fan.living');
    expect(turnedOffEntities).toContain('media_player.living_tv');
    expect(turnedOffEntities).not.toContain('light.rack_lamp');
    expect(turnedOffEntities).not.toContain('light.porch_door_lamp');
  });
});
