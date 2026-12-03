/**
 * Pure unit tests for House scene receipt bounds, Dusty house tool reply trimming, base-subscription
 * classification, tool descriptions, and EN/NL partial-scene copy (no Postgres required).
 */
import {
  encodeHouseRoomCursor,
  HOUSE_ALL_OFF_MAX_ACTIONS,
  HOUSE_MCP_TOOLS,
  HOUSE_TOOL_MAX_BYTES,
  type HouseCapability,
  type HouseDevice,
  type HouseRoomToolOutput,
  type HouseSceneActionOutcome,
  type HouseSceneRunToolOutput,
  type HouseSnapshot,
  projectRoom,
  utf8ByteLength,
} from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { tServer } from '../i18n/catalog';
import { isBaseHouseCapability } from './base-capabilities';
import {
  boundSceneReceiptResults,
  HOUSE_SCENE_RECEIPT_DETAIL_MAX_BYTES,
  HOUSE_SCENE_RECEIPT_MAX_BYTES,
} from './commands-scenes';
import { trimHouseRoomOutput, trimHouseSceneRunOutput } from './tools';

function makeCap(id: string, deviceId: string, name: string): HouseCapability {
  return {
    id,
    deviceId,
    kind: 'light',
    name,
    available: true,
    readOnly: false,
    seenWith: 'see',
    actedWith: 'use',
    meta: {
      deviceClass: null,
      unit: null,
      min: null,
      max: null,
      step: null,
      supportsBrightness: true,
      supportsColorTemp: false,
      supportsColor: false,
      supportsPosition: false,
      supportsTilt: false,
      supportsStop: false,
      hvacModes: [],
      doorKind: null,
      isContact: false,
      needsClass: false,
      needsCode: false,
      pairedContactId: null,
      haDomain: 'light',
    },
    source: {
      engine: 'homeassistant',
      sourceId: 'hsr_1',
      externalId: `light.${id}`,
      deviceExternalId: `dev_${deviceId}`,
      entityId: `light.${id}`,
      unregistered: false,
      ambiguous: false,
      temperatureUnit: 'C',
    },
    state: {
      available: true,
      stale: false,
      on: true,
      lastChanged: '2026-12-03T10:00:00.000Z',
    },
  };
}

function makeRoomSnapshot(deviceCount: number): HouseSnapshot {
  const devices: HouseDevice[] = [];
  for (let i = 0; i < deviceCount; i++) {
    const devId = `hdv_${String(i).padStart(3, '0')}`;
    const capId = `hcp_${String(i).padStart(3, '0')}`;
    devices.push({
      id: devId,
      placement: 'room',
      roomId: 'hrm_living',
      position: i,
      name: `Lamp ${String(i).padStart(3, '0')} ${'x'.repeat(40)}`,
      deviceClass: 'everyday',
      ownerSetClass: false,
      hidden: false,
      available: true,
      stale: false,
      ambiguous: false,
      missingSince: null,
      gone: false,
      climateLimits: null,
      source: {
        engine: 'homeassistant',
        sourceId: 'hsr_1',
        externalId: `dev_${i}`,
        deviceExternalId: `dev_${i}`,
        entityId: null,
        unregistered: false,
        ambiguous: false,
        temperatureUnit: 'C',
      },
      capabilities: [makeCap(capId, devId, `Lamp ${i}`)],
    });
  }

  return {
    houseId: 'hse_1',
    name: 'Home',
    revision: 1,
    liveVersion: 1,
    serverStartId: 'test',
    temperatureUnit: 'C',
    climateLimits: null,
    insideSensorIds: [],
    outsideWeather: null,
    gridPower: null,
    groups: [{ id: 'hgr_1', name: 'Ground floor', kind: 'rooms', position: 0, externalFloorId: null }],
    rooms: [
      {
        id: 'hrm_living',
        groupId: 'hgr_1',
        name: 'Living room',
        icon: null,
        position: 0,
        externalAreaId: null,
      },
    ],
    devices,
    scenes: [],
    sourcesNotAnswering: [],
    needsLookCount: 0,
  };
}

describe('House scenes & Dusty house tool utilities', () => {
  it('classifies base HA subscriptions so contact sensors skip battery/voltage/link quality while doors and owner-marked door controls subscribe', () => {
    const empty = new Set<string>();
    const contactDev = {
      id: 'hdv_contact',
      engine: 'homeassistant' as const,
      placement: 'room' as const,
      deviceClass: 'door' as const,
      ownerSetClass: false,
    };
    const baseMeta = {
      deviceClass: null as string | null,
      unit: null,
      min: null,
      max: null,
      step: null,
      supportsBrightness: false,
      supportsColorTemp: false,
      supportsColor: false,
      supportsPosition: false,
      supportsTilt: false,
      supportsStop: false,
      hvacModes: [] as string[],
      doorKind: null,
      isContact: false,
      needsClass: false,
      needsCode: false,
      pairedContactId: null,
      haDomain: 'sensor' as string | null,
    };

    // Contact entity on a door contact sensor subscribes...
    expect(
      isBaseHouseCapability({
        cap: {
          id: 'hcp_c1',
          kind: 'binary',
          name: 'Back door contact',
          entityId: 'binary_sensor.back_door_contact',
          readOnly: true,
          meta: { ...baseMeta, deviceClass: 'door', haDomain: 'binary_sensor' },
        },
        dev: contactDev,
        sourceReadOnly: false,
        roomName: 'Hallway',
        insideSensorSet: empty,
        forYouDeviceIds: empty,
        sceneCapIds: empty,
      }),
    ).toBe(true);

    // ...while battery, voltage, and link quality sensors on the same contact device do NOT!
    for (const [id, name, entityId, deviceClass] of [
      ['hcp_bat', 'Battery', 'sensor.back_door_battery', 'battery'],
      ['hcp_volt', 'Voltage', 'sensor.back_door_voltage', 'voltage'],
      ['hcp_lqi', 'Link quality', 'sensor.back_door_linkquality', null],
    ] as const) {
      expect(
        isBaseHouseCapability({
          cap: {
            id,
            kind: 'sensor',
            name,
            entityId,
            readOnly: true,
            meta: { ...baseMeta, deviceClass, haDomain: 'sensor' },
          },
          dev: contactDev,
          sourceReadOnly: false,
          roomName: 'Hallway',
          insideSensorSet: empty,
          forYouDeviceIds: empty,
          sceneCapIds: empty,
        }),
      ).toBe(false);
    }

    // Owner-marked door device subscribes its door cover and controls (e.g. switch/fan), NOT battery or tamper!
    const ownerDoorDev = {
      id: 'hdv_gate',
      engine: 'homeassistant' as const,
      placement: 'room' as const,
      deviceClass: 'door' as const,
      ownerSetClass: true,
    };
    expect(
      isBaseHouseCapability({
        cap: {
          id: 'hcp_gate',
          kind: 'cover',
          name: 'Driveway',
          entityId: 'cover.driveway_gate',
          readOnly: false,
          meta: { ...baseMeta, deviceClass: 'gate', haDomain: 'cover' },
        },
        dev: ownerDoorDev,
        sourceReadOnly: false,
        roomName: 'Hallway',
        insideSensorSet: empty,
        forYouDeviceIds: empty,
        sceneCapIds: empty,
      }),
    ).toBe(true);

    expect(
      isBaseHouseCapability({
        cap: {
          id: 'hcp_gate_fan',
          kind: 'fan',
          name: 'Gate vent',
          entityId: 'fan.gate_vent',
          readOnly: false,
          meta: { ...baseMeta, haDomain: 'fan' },
        },
        dev: ownerDoorDev,
        sourceReadOnly: false,
        roomName: 'Hallway',
        insideSensorSet: empty,
        forYouDeviceIds: empty,
        sceneCapIds: empty,
      }),
    ).toBe(true);

    expect(
      isBaseHouseCapability({
        cap: {
          id: 'hcp_gate_bat',
          kind: 'sensor',
          name: 'Gate battery',
          entityId: 'sensor.gate_battery',
          readOnly: true,
          meta: { ...baseMeta, deviceClass: 'battery', haDomain: 'sensor' },
        },
        dev: ownerDoorDev,
        sourceReadOnly: false,
        roomName: 'Hallway',
        insideSensorSet: empty,
        forYouDeviceIds: empty,
        sceneCapIds: empty,
      }),
    ).toBe(false);

    expect(
      isBaseHouseCapability({
        cap: {
          id: 'hcp_gate_tamper',
          kind: 'binary',
          name: 'Gate tamper',
          entityId: 'binary_sensor.gate_tamper',
          readOnly: true,
          meta: { ...baseMeta, deviceClass: 'tamper', haDomain: 'binary_sensor' },
        },
        dev: ownerDoorDev,
        sourceReadOnly: false,
        roomName: 'Hallway',
        insideSensorSet: empty,
        forYouDeviceIds: empty,
        sceneCapIds: empty,
      }),
    ).toBe(false);
  });

  it('keeps house_act and house_scene_run descriptions accurate with pending_approval instructions', () => {
    expect(HOUSE_MCP_TOOLS.house_act.description).toContain('pending_approval');
    expect(HOUSE_MCP_TOOLS.house_act.description).toContain('owner’s yes');
    expect(HOUSE_MCP_TOOLS.house_act.description).toContain('own turn');
    expect(HOUSE_MCP_TOOLS.house_scene_run.description).toContain('pending_approval');
    expect(HOUSE_MCP_TOOLS.house_scene_run.description).toContain('owner’s yes');
    expect(HOUSE_MCP_TOOLS.house_scene_run.description).toContain('own turn');
  });

  it('phrases partial-scene chat lines as "Part of the scene ran" in EN and NL', () => {
    const en = tServer('en-GB', 'chat.house.scenePartial', { title: 'Run All off in Kitchen' });
    const nl = tServer('nl-NL', 'chat.house.scenePartial', { title: 'Run All off in Kitchen' });
    expect(en).toContain('Part of the scene ran');
    expect(en.toLowerCase()).not.toContain('most controls');
    expect(nl).toContain('Een deel van de scène');
  });

  it('bounds 200-action scene receipt details under 48 KiB and trims house_scene_run tool output to 48 KiB', () => {
    const longDetail = 'E'.repeat(300);
    const rawEntries: HouseSceneActionOutcome[] = Array.from(
      { length: HOUSE_ALL_OFF_MAX_ACTIONS },
      (_, i) => ({
        actionId: `hac_${String(i).padStart(20, '0')}`,
        deviceId: `hdv_${String(i).padStart(20, '0')}`,
        capabilityId: `hcp_${String(i).padStart(20, '0')}`,
        outcome: i === 0 ? 'failed' : 'done',
        errorCode: i === 0 ? 'not_answering' : null,
        detail: longDetail,
      }),
    );

    // Raw 200 x ~490 bytes easily exceeds 64 KiB before bounding.
    expect(
      utf8ByteLength(JSON.stringify({ sceneId: 'hsc_alloff_big', outcome: 'partial', results: rawEntries })),
    ).toBeGreaterThan(64 * 1024);

    const bounded = boundSceneReceiptResults('hsc_alloff_big', 'partial', rawEntries);
    expect(bounded).toHaveLength(HOUSE_ALL_OFF_MAX_ACTIONS);
    const receiptBytes = utf8ByteLength(
      JSON.stringify({ sceneId: 'hsc_alloff_big', outcome: 'partial', results: bounded }),
    );
    expect(receiptBytes).toBeLessThanOrEqual(HOUSE_SCENE_RECEIPT_MAX_BYTES);

    const detailBytes = bounded.reduce(
      (sum, entry) => sum + (entry.detail ? utf8ByteLength(JSON.stringify(entry.detail)) : 0),
      0,
    );
    expect(detailBytes).toBeLessThanOrEqual(HOUSE_SCENE_RECEIPT_DETAIL_MAX_BYTES);
    expect(bounded[0]?.detail).toBe(longDetail);
    expect(bounded[bounded.length - 1]?.detail).toBeNull();

    // Also verify `trimHouseSceneRunOutput` trims oversized outputs under `HOUSE_TOOL_MAX_BYTES` and under a tight cap,
    // dropping details first and then dropping `'done'` entries while preserving `'failed'` entries.
    const oversizedOut: HouseSceneRunToolOutput = {
      status: 'ok',
      sceneId: 'hsc_alloff_big',
      sceneName: 'All off',
      roomName: 'Living room',
      builtIn: 'all_off',
      result: {
        sceneId: 'hsc_alloff_big',
        outcome: 'partial',
        results: rawEntries,
      },
    };
    const trimmed48k = trimHouseSceneRunOutput(oversizedOut, HOUSE_TOOL_MAX_BYTES);
    expect(trimmed48k.status).toBe('ok');
    expect(utf8ByteLength(JSON.stringify(trimmed48k))).toBeLessThanOrEqual(HOUSE_TOOL_MAX_BYTES);
    if (trimmed48k.status === 'ok') {
      expect(trimmed48k.truncated).toBe(true);
      expect(trimmed48k.result.results.some((r) => r.outcome === 'failed')).toBe(true);
    }

    const tightCap = 4 * 1024;
    const trimmedTight = trimHouseSceneRunOutput(oversizedOut, tightCap);
    expect(utf8ByteLength(JSON.stringify(trimmedTight))).toBeLessThanOrEqual(tightCap);
    if (trimmedTight.status === 'ok') {
      expect(trimmedTight.truncated).toBe(true);
      expect(trimmedTight.result.results.length).toBeLessThan(HOUSE_ALL_OFF_MAX_ACTIONS);
      expect(trimmedTight.result.results.some((r) => r.outcome === 'failed')).toBe(true);
    }
  });

  it('recomputes house_room nextCursor from the last kept device when trimming drops devices', () => {
    const snapshot = makeRoomSnapshot(10);
    const viewer = { role: 'owner' as const };
    const detail = projectRoom(snapshot, 'hrm_living', viewer, { limit: 10, includeScenes: true });
    expect(detail).not.toBeNull();
    if (!detail) return;
    expect(detail.devices).toHaveLength(10);
    expect(detail.nextCursor).toBeNull();

    const out: HouseRoomToolOutput = {
      status: 'ok',
      room: {
        id: detail.room.id,
        name: detail.room.name,
        group: 'Ground floor',
        lightsOn: detail.room.lightsOn,
        lightsTotal: detail.room.lightsTotal,
        temperature: detail.room.temperature,
        tempUnit: detail.room.tempUnit,
        humidity: detail.room.humidity,
        deviceCount: detail.room.deviceCount,
        stale: detail.room.stale,
      },
      devices: [...detail.devices],
      totalDevices: detail.totalDevices ?? detail.devices.length,
      nextCursor: detail.nextCursor ?? null,
      scenes: [],
      sourcesNotAnswering: detail.sourcesNotAnswering,
    };

    const devicesById = new Map(snapshot.devices.map((d) => [d.id, d]));
    const fullBytes = utf8ByteLength(JSON.stringify(out));
    const tightBudget = Math.floor(fullBytes / 2);

    const trimmed = trimHouseRoomOutput(out, devicesById, tightBudget);
    expect(trimmed.devices.length).toBeGreaterThan(0);
    expect(trimmed.devices.length).toBeLessThan(10);
    expect(utf8ByteLength(JSON.stringify(trimmed))).toBeLessThanOrEqual(tightBudget);

    const lastKept = trimmed.devices[trimmed.devices.length - 1];
    const lastRaw = lastKept ? devicesById.get(lastKept.id) : undefined;
    expect(lastRaw).toBeDefined();
    expect(trimmed.nextCursor).toBe(
      encodeHouseRoomCursor({
        position: lastRaw?.position ?? 0,
        name: lastRaw?.name ?? '',
        id: lastRaw?.id ?? '',
      }),
    );

    // Resuming pagination with `trimmed.nextCursor` starts immediately at the first dropped device (zero skips/dupes)!
    const page2 = projectRoom(snapshot, 'hrm_living', viewer, {
      cursor: trimmed.nextCursor ?? undefined,
      limit: 20,
      includeScenes: true,
    });
    expect(page2).not.toBeNull();
    if (!page2) return;
    const allIds = [...trimmed.devices.map((d) => d.id), ...page2.devices.map((d) => d.id)];
    expect(allIds).toEqual(detail.devices.map((d) => d.id));
  });
});
