/**
 * Unit tests for Home Assistant desk widget integration with Whombat House (`house-ha.ts`):
 * - House-backed `controls`, `home-now`, `rooms`, `cameras`, and `forecast` overlay match `ThingPage` contract
 *   and resolve cleanly through the desk widgets pipeline (`thing-views.ts` / `thing-kinds.ts`).
 * - Privacy flags remain intact on locked desk screens (`home-now`, `cameras`, doors/locks/alarms stay private;
 *   everyday lights/blinds stay visible).
 * - Control action mapping separates everyday `house.act` from guarded `house.door`.
 */
import {
  type HouseCapability,
  type HouseDevice,
  type HouseSnapshot,
  type ThingControl,
  ThingPage,
} from '@whombat/core';
import { describe, expect, it } from 'vitest';
import type { CatalogConnectionRow } from '../../connections/types';
import { applyHouseToHaPage, buildHouseHaControlsPanel, mapHaControlButtonToHouseAction } from './house-ha';
import { as, groupOn, NOW, pageOf, panelOn, pictureRef, TZ } from './thing-testing';

const SOURCE_ID = 'hsrc_ha_main';
const HA_ROW = {
  id: 'con_homeassistant',
  access: 'manage',
  label: 'Home Assistant',
  catalogId: 'homeassistant',
  fields: {},
} as unknown as CatalogConnectionRow;

function makeMapping(externalId: string, entityId: string | null) {
  return {
    engine: 'homeassistant' as const,
    sourceId: SOURCE_ID,
    externalId,
    deviceExternalId: null,
    entityId,
    unregistered: false,
    ambiguous: false,
    temperatureUnit: 'C' as const,
  };
}

function makeCap(params: {
  id: string;
  deviceId: string;
  kind: HouseCapability['kind'];
  name: string;
  entityId: string;
  readOnly?: boolean;
  seenWith?: HouseCapability['seenWith'];
  actedWith?: HouseCapability['actedWith'];
  meta?: Partial<HouseCapability['meta']>;
  state?: Partial<HouseCapability['state']>;
}): HouseCapability {
  return {
    id: params.id,
    deviceId: params.deviceId,
    kind: params.kind,
    name: params.name,
    available: true,
    readOnly: params.readOnly ?? false,
    seenWith: params.seenWith ?? 'see',
    actedWith: params.actedWith ?? 'use',
    meta: {
      deviceClass: null,
      unit: null,
      min: null,
      max: null,
      step: null,
      ...params.meta,
    },
    source: makeMapping(`ext_${params.id}`, params.entityId),
    state: {
      available: true,
      stale: false,
      lastChanged: NOW.toISOString(),
      ...params.state,
    },
  };
}

function makeDev(params: {
  id: string;
  name: string;
  roomId: string | null;
  position: number;
  placement?: HouseDevice['placement'];
  deviceClass?: HouseDevice['deviceClass'];
  hidden?: boolean;
  capabilities: HouseCapability[];
}): HouseDevice {
  return {
    id: params.id,
    placement: params.placement ?? 'room',
    roomId: params.roomId,
    position: params.position,
    name: params.name,
    deviceClass: params.deviceClass ?? 'everyday',
    ownerSetClass: false,
    hidden: params.hidden ?? false,
    available: true,
    stale: false,
    ambiguous: false,
    missingSince: null,
    gone: false,
    climateLimits: null,
    source: makeMapping(`dev_${params.id}`, null),
    capabilities: params.capabilities,
  };
}

function makeSnapshot(overrides: Partial<HouseSnapshot> = {}): HouseSnapshot {
  return {
    houseId: 'hse_01',
    name: 'Our House',
    temperatureUnit: 'C',
    revision: 3,
    liveVersion: 12,
    serverStartId: 'srv_01',
    climateLimits: null,
    insideSensorIds: [],
    groups: [{ id: 'hgp_ground', name: 'Ground floor', kind: 'rooms', position: 0, externalFloorId: null }],
    scenes: [],
    gridPower: null,
    needsLookCount: 0,
    sourcesNotAnswering: [],
    outsideWeather: {
      temp: 14.2,
      unit: 'C',
      condition: 'partlycloudy',
      source: 'homeassistant',
    },
    rooms: [
      {
        id: 'hrm_kitchen',
        groupId: 'hgp_ground',
        name: 'Galley Kitchen',
        icon: null,
        position: 0,
        externalAreaId: null,
      },
      {
        id: 'hrm_bedroom',
        groupId: 'hgp_ground',
        name: 'Master Bedroom',
        icon: null,
        position: 1,
        externalAreaId: null,
      },
      {
        id: 'hrm_garden',
        groupId: 'hgp_ground',
        name: 'Garden',
        icon: null,
        position: 2,
        externalAreaId: null,
      },
    ],
    devices: [
      makeDev({
        id: 'hdv_klight',
        name: 'Island Pendant',
        roomId: 'hrm_kitchen',
        position: 0,
        capabilities: [
          makeCap({
            id: 'hcp_klight',
            deviceId: 'hdv_klight',
            kind: 'light',
            name: 'Island Pendant',
            entityId: 'light.kitchen_pendant',
            meta: { haDomain: 'light', doorKind: null },
            state: { on: true, brightness: 80 },
          }),
        ],
      }),
      makeDev({
        id: 'hdv_blight',
        name: 'Reading Lamp',
        roomId: 'hrm_bedroom',
        position: 0,
        capabilities: [
          makeCap({
            id: 'hcp_blight',
            deviceId: 'hdv_blight',
            kind: 'light',
            name: 'Reading Lamp',
            entityId: 'light.bedroom_lamp',
            meta: { haDomain: 'light', doorKind: null },
            state: { on: false },
          }),
        ],
      }),
      makeDev({
        id: 'hdv_hidden',
        name: 'Hidden Test Plug',
        roomId: 'hrm_kitchen',
        position: 1,
        hidden: true,
        capabilities: [
          makeCap({
            id: 'hcp_hidden',
            deviceId: 'hdv_hidden',
            kind: 'switch',
            name: 'Hidden Test Plug',
            entityId: 'switch.hidden_plug',
            meta: { deviceClass: 'outlet', haDomain: 'switch', doorKind: null },
            state: { on: true },
          }),
        ],
      }),
      makeDev({
        id: 'hdv_tech',
        name: 'Boiler Relay',
        roomId: null,
        position: 2,
        placement: 'technical',
        deviceClass: 'owner',
        capabilities: [
          makeCap({
            id: 'hcp_tech',
            deviceId: 'hdv_tech',
            kind: 'switch',
            name: 'Boiler Relay',
            entityId: 'switch.boiler_relay',
            meta: { haDomain: 'switch', doorKind: null },
            state: { on: true },
          }),
        ],
      }),
      makeDev({
        id: 'hdv_ktemp',
        name: 'Kitchen Climate Sensor',
        roomId: 'hrm_kitchen',
        position: 3,
        capabilities: [
          makeCap({
            id: 'hcp_ktemp',
            deviceId: 'hdv_ktemp',
            kind: 'sensor',
            name: 'Temperature',
            entityId: 'sensor.kitchen_temp',
            readOnly: true,
            actedWith: 'none',
            meta: { deviceClass: 'temperature', haDomain: 'sensor', unit: '°C' },
            state: { value: 21.4 },
          }),
          makeCap({
            id: 'hcp_khum',
            deviceId: 'hdv_ktemp',
            kind: 'sensor',
            name: 'Humidity',
            entityId: 'sensor.kitchen_humidity',
            readOnly: true,
            actedWith: 'none',
            meta: { deviceClass: 'humidity', haDomain: 'sensor', unit: '%' },
            state: { value: 48 },
          }),
        ],
      }),
      makeDev({
        id: 'hdv_lock',
        name: 'Front Door',
        roomId: 'hrm_kitchen',
        position: 4,
        deviceClass: 'door',
        capabilities: [
          makeCap({
            id: 'hcp_lock',
            deviceId: 'hdv_lock',
            kind: 'lock',
            name: 'Front Door',
            entityId: 'lock.front_door',
            seenWith: 'doors',
            actedWith: 'doors',
            meta: { haDomain: 'lock', doorKind: 'lock' },
            state: {
              lockState: 'unlocked',
              lastChanged: new Date(NOW.getTime() - 10 * 60_000).toISOString(),
            },
          }),
        ],
      }),
      makeDev({
        id: 'hdv_cam',
        name: 'Driveway Camera',
        roomId: 'hrm_garden',
        position: 5,
        capabilities: [
          makeCap({
            id: 'hcp_cam',
            deviceId: 'hdv_cam',
            kind: 'camera',
            name: 'Driveway Camera',
            entityId: 'camera.driveway',
            readOnly: true,
            seenWith: 'cameras',
            actedWith: 'none',
            meta: { haDomain: 'camera' },
          }),
        ],
      }),
    ],
    ...overrides,
  };
}

function baseHaPage(extraControls: ThingControl[] = []) {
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
              title: 'Old HA Kitchen',
              items: [
                {
                  id: 'light.kitchen_pendant',
                  label: 'Old HA Light Name',
                  icon: 'light',
                  on: false,
                  state: 'Off',
                  toggle: {
                    action: 'ha-switch',
                    target: 'light.kitchen_pendant',
                    label: 'Turn on',
                    allowed: true,
                  },
                },
                {
                  id: 'sensor.kitchen_temp',
                  label: 'Old Temp Label',
                  icon: 'sensor',
                  state: '18.0 °C',
                },
                ...extraControls,
              ],
            },
          ],
        },
        {
          kind: 'list',
          id: 'home-now',
          place: 'main',
          title: 'Home now',
          items: [
            { id: 'person.mara', title: 'Mara', right: 'Home' },
            { id: 'lights', title: 'Lights', right: 'All off' },
          ],
        },
        {
          kind: 'list',
          id: 'forecast',
          place: 'main',
          title: 'Weather',
          items: [
            { id: 'now', title: 'Rainy', right: '9 °C' },
            { id: 'day-1', title: 'Tomorrow', right: '16° / 8°' },
          ],
        },
      ],
      refreshS: 30,
    },
    { catalogId: 'homeassistant', name: 'Home Assistant' },
  );
}

describe('Home Assistant desk widgets reading House', () => {
  it('overlays controls, home-now, rooms, cameras, and forecast from House while passing ThingPage validation', async () => {
    const snap = makeSnapshot();
    const decorated = applyHouseToHaPage(baseHaPage(), snap, SOURCE_ID, {
      now: NOW,
      timeZone: TZ,
      connectionRow: HA_ROW,
      cameraImage: (entityId, alt) => ({
        ref: pictureRef(`api/camera_proxy/${entityId}`, true),
        alt,
        shape: 'wide',
      }),
    });

    // Must satisfy the strict ThingPage Zod contract.
    expect(() => ThingPage.parse(decorated)).not.toThrow();
    expect(decorated.refreshS).toBe(10);

    // Controls widget shows House's live light state, renamed device & room, and hides hidden/technical devices.
    const controlsGot = await panelOn(decorated, 'controls');
    const controlsView = as(controlsGot, 'list');
    expect(controlsGot.private).toBe(true); // Front Door lock is in controls -> private on locked desk screens.
    expect(controlsView.head).toBe('1 on'); // Only lights/switches count as on, not unlocked locks.
    const pendantRow = controlsView.rows.find((r) => r.title === 'Island Pendant');
    expect(pendantRow).toMatchObject({ state: 'on', detail: 'On · 80 %', meta: 'Galley Kitchen' });
    expect(controlsView.rows.find((r) => r.title === 'Reading Lamp')).toMatchObject({
      state: 'off',
      detail: 'Off',
      meta: 'Master Bedroom',
    });
    expect(controlsView.rows.some((r) => r.title === 'Hidden Test Plug')).toBe(false);
    expect(controlsView.rows.some((r) => r.title === 'Boiler Relay')).toBe(false);

    // Pinned sensor stays available as its own figure widget, refreshed with House's reading & renamed device.
    const sensorGot = await panelOn(decorated, 'controls', 'sensor.kitchen_temp');
    expect(sensorGot.private).toBe(false);
    const sensorView = as(sensorGot, 'figures');
    expect(sensorView.title).toBe('Kitchen Climate Sensor');
    expect(sensorView.items[0]).toMatchObject({ value: '21.4', unit: '°C' });

    // Home now preserves Mara's person entry and reflects House's live lights + unlocked lock, staying private.
    const homeNowGot = await panelOn(decorated, 'home-now');
    expect(homeNowGot.private).toBe(true);
    const homeNowView = as(homeNowGot, 'list');
    expect(homeNowView.head).toContain('Front Door unlocked');
    expect(homeNowView.rows.find((r) => r.title === 'Mara')).toMatchObject({ meta: 'Home' });
    expect(homeNowView.rows.find((r) => r.title === 'Lights')).toMatchObject({ meta: '1 on' });

    // Rooms widget uses House room names, temperature/humidity, and House outside weather.
    const roomsGot = await panelOn(decorated, 'rooms');
    expect(roomsGot.private).toBe(false);
    const roomsView = as(roomsGot, 'list');
    expect(roomsView.head).toBe('Inside 21 °C · outside 14 °C');
    expect(roomsView.rows).toContainEqual(
      expect.objectContaining({ title: 'Galley Kitchen', meta: '21.4 °C · 48 %' }),
    );

    // Cameras widget reflects House visible cameras and remains private on locked desk screens.
    const camsGot = await panelOn(decorated, 'cameras');
    expect(camsGot.private).toBe(true);
    const group = await groupOn(decorated);
    expect(group.items.find((i) => i.opts.item === 'camera.driveway')).toMatchObject({
      view: 'camera',
      private: true,
    });

    // Weather widget pulls House outside weather for `now` while keeping HA forecast days.
    const weatherGot = await panelOn(decorated, 'weather');
    const weatherView = as(weatherGot, 'figures');
    expect(weatherView.items[0]).toMatchObject({ value: '14', unit: '°C' });
    expect(weatherView.items[1]).toMatchObject({ label: 'Tomorrow', value: '16° / 8°' });
  });

  it('keeps everyday light-only controls non-private on locked desk screens and reflects source outages', async () => {
    const lightsOnlySnap = makeSnapshot({
      devices: makeSnapshot().devices.filter((d) => d.id === 'hdv_klight' || d.id === 'hdv_blight'),
    });
    const decorated = applyHouseToHaPage(baseHaPage(), lightsOnlySnap, SOURCE_ID, {
      now: NOW,
      timeZone: TZ,
      connectionRow: HA_ROW,
    });
    const controlsGot = await panelOn(decorated, 'controls');
    expect(controlsGot.private).toBe(false);

    // When House marks the source as not answering, controls say "Not answering" and page becomes warn.
    const downSnap = makeSnapshot({
      sourcesNotAnswering: [
        {
          sourceId: SOURCE_ID,
          engine: 'homeassistant',
          connectionId: HA_ROW.id,
          name: 'Home Assistant',
          since: NOW.toISOString(),
        },
      ],
    });
    const downPage = applyHouseToHaPage(baseHaPage(), downSnap, SOURCE_ID, {
      now: NOW,
      timeZone: TZ,
      connectionRow: HA_ROW,
    });
    expect(downPage.status).toBe('warn');
    const downPanel = buildHouseHaControlsPanel(downSnap, SOURCE_ID, {
      now: NOW,
      timeZone: TZ,
      connectionRow: HA_ROW,
    });
    expect(downPanel?.groups[0]?.items[0]).toMatchObject({ state: 'Not answering', tone: 'warn' });
  });

  it('maps HA control buttons cleanly between everyday house.act and guarded house.door', () => {
    expect(
      mapHaControlButtonToHouseAction({ action: 'ha-switch', capKind: 'light', doorKind: null, value: true }),
    ).toEqual({ op: 'house.act', command: { kind: 'turn_on' }, everyday: true });

    expect(
      mapHaControlButtonToHouseAction({
        action: 'ha-switch',
        capKind: 'light',
        doorKind: null,
        value: false,
      }),
    ).toEqual({ op: 'house.act', command: { kind: 'turn_off' }, everyday: true });

    expect(
      mapHaControlButtonToHouseAction({
        action: 'ha-cover',
        capKind: 'cover',
        doorKind: null,
        value: 'open',
      }),
    ).toEqual({ op: 'house.act', command: { kind: 'set_cover', command: 'open' }, everyday: true });

    expect(
      mapHaControlButtonToHouseAction({
        action: 'ha-cover',
        capKind: 'cover',
        doorKind: 'cover',
        value: 'open',
      }),
    ).toEqual({ op: 'house.door', command: { kind: 'door', command: 'open' }, everyday: false });

    expect(
      mapHaControlButtonToHouseAction({
        action: 'ha-lock',
        capKind: 'lock',
        doorKind: 'lock',
        value: 'unlock',
      }),
    ).toEqual({ op: 'house.door', command: { kind: 'door', command: 'unlock' }, everyday: false });

    expect(
      mapHaControlButtonToHouseAction({
        action: 'ha-alarm',
        capKind: 'alarm',
        doorKind: 'alarm',
        value: 'arm_home',
      }),
    ).toEqual({ op: 'house.door', command: { kind: 'door', command: 'arm_home' }, everyday: false });

    expect(
      mapHaControlButtonToHouseAction({ action: 'ha-temp', capKind: 'climate', doorKind: null, value: 21.5 }),
    ).toEqual({
      op: 'house.act',
      command: { kind: 'set_temperature', temperature: 21.5 },
      everyday: true,
    });

    expect(mapHaControlButtonToHouseAction({ action: 'ha-press', capKind: 'scene', doorKind: null })).toEqual(
      { op: 'house.act', command: { kind: 'activate_scene' }, everyday: true },
    );

    // Refuses cross-kind/door mismatches.
    expect(
      mapHaControlButtonToHouseAction({
        action: 'ha-switch',
        capKind: 'lock',
        doorKind: 'lock',
        value: true,
      }),
    ).toBeNull();
  });
});
