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
  type HouseViewer,
  type ThingControl,
  ThingPage,
} from '@whombat/core';
import { describe, expect, it } from 'vitest';
import type { CatalogConnectionRow } from '../../connections/types';
import { applyHouseToHaPage, buildHouseHaControlsPanel, mapHaControlButtonToHouseAction } from './house-ha';
import { as, groupOn, NOW, pageOf, panelOn, pictureRef, TZ } from './thing-testing';

const OWNER_VIEWER: HouseViewer = { role: 'owner' };
const MEMBER_LIGHT_ONLY: HouseViewer = {
  role: 'member',
  permissions: { see: true, use: true, doors: false, cameras: false, alerts: false, technical: false },
};
const MEMBER_READ_ONLY: HouseViewer = {
  role: 'member',
  permissions: { see: true, use: false, doors: false, cameras: false, alerts: false, technical: false },
};
const MEMBER_WITH_CAMERAS: HouseViewer = {
  role: 'member',
  permissions: { see: true, use: true, doors: false, cameras: true, alerts: false, technical: false },
};

const SOURCE_ID = 'hsrc_ha_main';
const HA_ROW = {
  id: 'con_homeassistant',
  access: 'manage',
  label: 'Home Assistant',
  catalogId: 'homeassistant',
  fields: {},
} as unknown as CatalogConnectionRow;

function makeMapping(externalId: string, entityId: string | null, temperatureUnit: 'C' | 'F' = 'C') {
  return {
    engine: 'homeassistant' as const,
    sourceId: SOURCE_ID,
    externalId,
    deviceExternalId: null,
    entityId,
    unregistered: false,
    ambiguous: false,
    temperatureUnit,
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
  temperatureUnit?: 'C' | 'F';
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
    source: makeMapping(`ext_${params.id}`, params.entityId, params.temperatureUnit ?? 'C'),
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
                  id: 'lock.front_door',
                  label: 'Old Lock Name',
                  icon: 'lock',
                  private: true,
                  on: false,
                  state: 'Locked',
                },
                {
                  id: 'switch.hidden_plug',
                  label: 'Hidden Test Plug',
                  icon: 'plug',
                  on: true,
                  state: 'On',
                },
                {
                  id: 'switch.boiler_relay',
                  label: 'Boiler Relay',
                  icon: 'switch',
                  on: true,
                  state: 'On',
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
  it('preserves pinned favourites, refreshes them from House, and overlays home-now, rooms, cameras, and forecast', async () => {
    const snap = makeSnapshot();
    const decorated = applyHouseToHaPage(baseHaPage(), snap, SOURCE_ID, {
      now: NOW,
      timeZone: TZ,
      viewer: OWNER_VIEWER,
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

    // Controls widget keeps ONLY pinned favourites (never injects unpinned Reading Lamp), refreshes names/rooms/states,
    // and drops hidden/technical devices.
    const controlsGot = await panelOn(decorated, 'controls');
    const controlsView = as(controlsGot, 'list');
    expect(controlsGot.private).toBe(true); // Pinned Front Door lock -> private on locked desk screens.
    expect(controlsView.head).toBe('1 on'); // Only lights/switches count as on, not unlocked locks.
    const controlsPanel = decorated.tabs[0]?.panels.find((p) => p.id === 'controls');
    expect(controlsPanel?.kind).toBe('controls');
    if (controlsPanel?.kind === 'controls') {
      expect(controlsPanel.groups.map((g) => g.title)).toEqual(['Galley Kitchen']);
    }
    const pendantRow = controlsView.rows.find((r) => r.title === 'Island Pendant');
    expect(pendantRow).toMatchObject({ state: 'on', detail: 'On · 80 %' });
    // Unpinned bedroom light must NOT be injected into Favourites!
    expect(controlsView.rows.some((r) => r.title === 'Reading Lamp')).toBe(false);
    expect(controlsView.rows.some((r) => r.title === 'Hidden Test Plug')).toBe(false);
    expect(controlsView.rows.some((r) => r.title === 'Boiler Relay')).toBe(false);

    // When no existing HA controls panel exists, buildHouseHaControlsPanel returns null (never dumps whole house).
    expect(
      buildHouseHaControlsPanel(snap, SOURCE_ID, {
        now: NOW,
        timeZone: TZ,
        viewer: OWNER_VIEWER,
        connectionRow: HA_ROW,
      }),
    ).toBeNull();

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

  it('filters every desk widget and button strictly by viewer permissions and never shows Technical cameras', async () => {
    const snap = makeSnapshot({
      devices: [
        ...makeSnapshot().devices,
        makeDev({
          id: 'hdv_tech_cam',
          name: 'Server Rack Camera',
          roomId: null,
          position: 9,
          placement: 'technical',
          capabilities: [
            makeCap({
              id: 'hcp_tech_cam',
              deviceId: 'hdv_tech_cam',
              kind: 'camera',
              name: 'Server Rack Camera',
              entityId: 'camera.server_rack',
              readOnly: true,
              seenWith: 'cameras',
              actedWith: 'none',
              meta: { haDomain: 'camera' },
            }),
          ],
        }),
      ],
    });
    const cameraImage = (entityId: string, alt: string) => ({
      ref: pictureRef(`api/camera_proxy/${entityId}`, true),
      alt,
      shape: 'wide' as const,
    });
    const pageWithCamerasPinned = baseHaPage([
      { id: 'camera.driveway', label: 'Driveway', icon: 'camera', private: true, state: 'Live' },
      { id: 'camera.server_rack', label: 'Rack', icon: 'camera', private: true, state: 'Live' },
    ]);

    // Member with see+use (no doors, no cameras): sees Island Pendant with toggle allowed, NO lock, NO cameras.
    const memberPage = applyHouseToHaPage(pageWithCamerasPinned, snap, SOURCE_ID, {
      now: NOW,
      timeZone: TZ,
      viewer: MEMBER_LIGHT_ONLY,
      connectionRow: HA_ROW,
      cameraImage,
    });
    const memberControls = memberPage.tabs[0]?.panels.find((p) => p.id === 'controls');
    expect(memberControls?.kind).toBe('controls');
    if (memberControls?.kind === 'controls') {
      const items = memberControls.groups.flatMap((g) => g.items);
      expect(items.map((i) => i.id)).toEqual(['light.kitchen_pendant', 'sensor.kitchen_temp']);
      expect(items[0]?.toggle?.allowed).toBe(true);
    }
    const memberHomeNow = memberPage.tabs[0]?.panels.find((p) => p.id === 'home-now');
    expect(memberHomeNow?.kind).toBe('list');
    if (memberHomeNow?.kind === 'list') {
      expect(memberHomeNow.meta).not.toContain('Front Door');
      expect(memberHomeNow.items.some((i) => i.id === 'lock.front_door')).toBe(false);
    }
    expect(memberPage.tabs[0]?.panels.some((p) => p.id === 'cameras')).toBe(false);

    // Member with see only (use: false): sees light but toggle is disallowed.
    const readOnlyMemberPage = applyHouseToHaPage(baseHaPage(), snap, SOURCE_ID, {
      now: NOW,
      timeZone: TZ,
      viewer: MEMBER_READ_ONLY,
      connectionRow: HA_ROW,
      cameraImage,
    });
    const roControls = readOnlyMemberPage.tabs[0]?.panels.find((p) => p.id === 'controls');
    if (roControls?.kind === 'controls') {
      const light = roControls.groups.flatMap((g) => g.items).find((i) => i.id === 'light.kitchen_pendant');
      expect(light?.toggle?.allowed).toBe(false);
    }

    // Member with cameras permission (and owner too) sees Driveway Camera, NEVER Technical Server Rack Camera.
    for (const viewer of [MEMBER_WITH_CAMERAS, OWNER_VIEWER]) {
      const camPage = applyHouseToHaPage(pageWithCamerasPinned, snap, SOURCE_ID, {
        now: NOW,
        timeZone: TZ,
        viewer,
        connectionRow: HA_ROW,
        cameraImage,
      });
      const camGallery = camPage.tabs[0]?.panels.find((p) => p.id === 'cameras');
      expect(camGallery?.kind).toBe('gallery');
      if (camGallery?.kind === 'gallery') {
        expect(camGallery.items.map((i) => i.id)).toEqual(['camera.driveway']);
      }
      const ctrlPanel = camPage.tabs[0]?.panels.find((p) => p.id === 'controls');
      if (ctrlPanel?.kind === 'controls') {
        const ids = ctrlPanel.groups.flatMap((g) => g.items).map((i) => i.id);
        expect(ids).toContain('camera.driveway');
        expect(ids).not.toContain('camera.server_rack');
      }
    }
  });

  it('draws door-marked switches as doors, hides buttons on code-requiring locks, allows owner unclassified switches, and keeps climate stepper in capability unit', () => {
    const snap = makeSnapshot({
      temperatureUnit: 'C',
      devices: [
        makeDev({
          id: 'hdv_gate',
          name: 'Side Gate',
          roomId: 'hrm_garden',
          position: 0,
          deviceClass: 'door',
          capabilities: [
            makeCap({
              id: 'hcp_gate_pulse',
              deviceId: 'hdv_gate',
              kind: 'switch',
              name: 'Relay',
              entityId: 'switch.side_gate',
              seenWith: 'doors',
              actedWith: 'doors',
              meta: { haDomain: 'switch', doorKind: 'pulse', pairedContactId: 'hcp_gate_contact' },
              state: { on: false },
            }),
            makeCap({
              id: 'hcp_gate_contact',
              deviceId: 'hdv_gate',
              kind: 'binary',
              name: 'Contact',
              entityId: 'binary_sensor.side_gate',
              readOnly: true,
              seenWith: 'doors',
              actedWith: 'none',
              meta: { haDomain: 'binary_sensor', deviceClass: 'door', isContact: true },
              state: { contactOpen: true },
            }),
          ],
        }),
        makeDev({
          id: 'hdv_codelock',
          name: 'Vault Lock',
          roomId: 'hrm_kitchen',
          position: 1,
          deviceClass: 'door',
          capabilities: [
            makeCap({
              id: 'hcp_codelock',
              deviceId: 'hdv_codelock',
              kind: 'lock',
              name: 'Vault Lock',
              entityId: 'lock.vault',
              readOnly: true,
              seenWith: 'doors',
              actedWith: 'none',
              meta: { haDomain: 'lock', doorKind: 'lock', needsCode: true },
              state: { lockState: 'locked' },
            }),
          ],
        }),
        makeDev({
          id: 'hdv_unclass',
          name: 'Garden Pump',
          roomId: 'hrm_garden',
          position: 2,
          deviceClass: 'owner',
          capabilities: [
            makeCap({
              id: 'hcp_unclass',
              deviceId: 'hdv_unclass',
              kind: 'switch',
              name: 'Garden Pump',
              entityId: 'switch.garden_pump',
              seenWith: 'owner',
              actedWith: 'owner',
              meta: { haDomain: 'switch', doorKind: null, needsClass: true },
              state: { on: false },
            }),
          ],
        }),
        makeDev({
          id: 'hdv_therm_f',
          name: 'Hall Thermostat',
          roomId: 'hrm_kitchen',
          position: 3,
          capabilities: [
            makeCap({
              id: 'hcp_therm_f',
              deviceId: 'hdv_therm_f',
              kind: 'climate',
              name: 'Hall Thermostat',
              entityId: 'climate.hall_f',
              temperatureUnit: 'F',
              meta: { haDomain: 'climate', unit: '°F', min: 45, max: 95, step: 1 },
              state: { temperature: 68, targetTemp: 70, hvacMode: 'heat' },
            }),
          ],
        }),
      ],
    });

    const pinned = baseHaPage([
      { id: 'switch.side_gate', label: 'Side Gate', icon: 'switch', state: 'Off' },
      { id: 'lock.vault', label: 'Vault Lock', icon: 'lock', state: 'Locked' },
      { id: 'switch.garden_pump', label: 'Garden Pump', icon: 'switch', state: 'Off' },
      { id: 'climate.hall_f', label: 'Hall Thermostat', icon: 'thermostat', state: '70 °F' },
    ]);
    const existingControls = pinned.tabs[0]?.panels.find(
      (p): p is Extract<ThingPage['tabs'][number]['panels'][number], { kind: 'controls' }> =>
        p.id === 'controls' && p.kind === 'controls',
    );
    const panel = buildHouseHaControlsPanel(
      snap,
      SOURCE_ID,
      { now: NOW, timeZone: TZ, viewer: OWNER_VIEWER, connectionRow: HA_ROW },
      existingControls,
    );
    const items = panel?.groups.flatMap((g) => g.items) ?? [];

    // Door-marked switch: drawn as door, private, NO toggle, single confirmed Open button, paired contact state.
    const gate = items.find((i) => i.id === 'switch.side_gate');
    expect(gate).toMatchObject({
      icon: 'door',
      private: true,
      state: 'Open',
      tone: 'warn',
    });
    expect(gate?.toggle).toBeUndefined();
    expect(gate?.buttons).toHaveLength(1);
    expect(gate?.buttons?.[0]).toMatchObject({
      label: 'Open',
      icon: 'open',
      action: 'ha-switch',
      target: 'switch.side_gate',
      value: true,
      allowed: true,
    });
    expect(gate?.buttons?.[0]?.confirm).toBeDefined();

    // Code-requiring lock: NO buttons, notes code needed in Home Assistant.
    const vault = items.find((i) => i.id === 'lock.vault');
    expect(vault?.buttons).toBeUndefined();
    expect(vault?.state).toContain('needs its code in Home Assistant');

    // A switch the owner keeps (`seenWith: 'owner'`): usable by owner, hidden from members.
    const pump = items.find((i) => i.id === 'switch.garden_pump');
    expect(pump?.toggle?.allowed).toBe(true);
    const memberPanel = buildHouseHaControlsPanel(
      snap,
      SOURCE_ID,
      { now: NOW, timeZone: TZ, viewer: MEMBER_LIGHT_ONLY, connectionRow: HA_ROW },
      existingControls,
    );
    expect(memberPanel?.groups.flatMap((g) => g.items).some((i) => i.id === 'switch.garden_pump')).toBe(
      false,
    );

    // Climate stepper stays in capability unit (°F) even when House is °C, matching ha-controls.ts.
    const therm = items.find((i) => i.id === 'climate.hall_f');
    expect(therm?.stepper).toMatchObject({
      value: 70,
      min: 45,
      max: 95,
      step: 1,
      unit: '°F',
      button: { action: 'ha-temp', target: 'climate.hall_f', allowed: true },
    });
  });

  it('keeps everyday light-only controls non-private on locked desk screens and reflects source outages', async () => {
    const lightsOnlySnap = makeSnapshot({
      devices: makeSnapshot().devices.filter((d) => d.id === 'hdv_klight' || d.id === 'hdv_blight'),
    });
    const lightsOnlyPage = pageOf(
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
                title: 'Kitchen',
                items: [
                  {
                    id: 'light.kitchen_pendant',
                    label: 'Kitchen Pendant',
                    icon: 'light',
                    on: true,
                    state: 'On',
                  },
                ],
              },
            ],
          },
        ],
      },
      { catalogId: 'homeassistant', name: 'Home Assistant' },
    );
    const decorated = applyHouseToHaPage(lightsOnlyPage, lightsOnlySnap, SOURCE_ID, {
      now: NOW,
      timeZone: TZ,
      viewer: OWNER_VIEWER,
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
      viewer: OWNER_VIEWER,
      connectionRow: HA_ROW,
    });
    expect(downPage.status).toBe('warn');
    const existingControls = baseHaPage().tabs[0]?.panels.find(
      (p): p is Extract<ThingPage['tabs'][number]['panels'][number], { kind: 'controls' }> =>
        p.id === 'controls' && p.kind === 'controls',
    );
    const downPanel = buildHouseHaControlsPanel(
      downSnap,
      SOURCE_ID,
      {
        now: NOW,
        timeZone: TZ,
        viewer: OWNER_VIEWER,
        connectionRow: HA_ROW,
      },
      existingControls,
    );
    expect(downPanel?.groups[0]?.items[0]).toMatchObject({ state: 'Not answering', tone: 'warn' });
  });

  it('keeps Home Assistant’s own buttons on desk widgets when the House source is read-only', () => {
    const readOnlySnap = makeSnapshot({
      devices: makeSnapshot().devices.map((dev) => ({
        ...dev,
        capabilities: dev.capabilities.map((cap) => ({
          ...cap,
          readOnly: true,
          actedWith: 'none' as const,
        })),
      })),
    });
    const haPage = pageOf(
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
                    label: 'Old HA Light',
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
                    id: 'lock.front_door',
                    label: 'Old Lock',
                    icon: 'lock',
                    private: true,
                    on: false,
                    state: 'Locked',
                    buttons: [
                      {
                        action: 'ha-lock',
                        target: 'lock.front_door',
                        value: 'unlock',
                        label: 'Unlock',
                        icon: 'unlock',
                        allowed: true,
                      },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      },
      { catalogId: 'homeassistant', name: 'Home Assistant' },
    );

    const decoratedOwner = applyHouseToHaPage(haPage, readOnlySnap, SOURCE_ID, {
      now: NOW,
      timeZone: TZ,
      viewer: OWNER_VIEWER,
      connectionRow: HA_ROW,
      sourceReadOnly: true,
    });
    const ownerControls = decoratedOwner.tabs[0]?.panels.find((p) => p.id === 'controls');
    expect(ownerControls?.kind).toBe('controls');
    if (ownerControls?.kind === 'controls') {
      expect(ownerControls.groups[0]?.title).toBe('Galley Kitchen');
      const items = ownerControls.groups.flatMap((g) => g.items);
      // House supplies live name/state/room, while HA's own working toggle & lock button stay enabled.
      expect(items.find((i) => i.id === 'light.kitchen_pendant')).toMatchObject({
        label: 'Island Pendant',
        state: 'On · 80 %',
        toggle: { action: 'ha-switch', target: 'light.kitchen_pendant', label: 'Turn off', allowed: true },
      });
      expect(items.find((i) => i.id === 'lock.front_door')).toMatchObject({
        label: 'Front Door',
        private: true,
        buttons: [{ action: 'ha-lock', target: 'lock.front_door', value: 'unlock', allowed: true }],
      });
    }

    // Members never inherit the owner's direct HA buttons on a read-only House source.
    const decoratedMember = applyHouseToHaPage(haPage, readOnlySnap, SOURCE_ID, {
      now: NOW,
      timeZone: TZ,
      viewer: MEMBER_LIGHT_ONLY,
      connectionRow: HA_ROW,
      sourceReadOnly: true,
    });
    const memberControls = decoratedMember.tabs[0]?.panels.find((p) => p.id === 'controls');
    if (memberControls?.kind === 'controls') {
      const light = memberControls.groups
        .flatMap((g) => g.items)
        .find((i) => i.id === 'light.kitchen_pendant');
      expect(light?.toggle?.allowed).toBe(false);
    }
  });

  it('maps HA control buttons cleanly between everyday house.act and guarded house.door (including pulse doors and ha-temp units)', () => {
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

    // Door-marked switch/button (`doorKind: 'pulse'`) routes through `house.door` Open only.
    expect(
      mapHaControlButtonToHouseAction({
        action: 'ha-switch',
        capKind: 'switch',
        doorKind: 'pulse',
        value: true,
      }),
    ).toEqual({ op: 'house.door', command: { kind: 'door', command: 'open' }, everyday: false });
    expect(
      mapHaControlButtonToHouseAction({
        action: 'ha-switch',
        capKind: 'switch',
        doorKind: 'pulse',
        value: false,
      }),
    ).toBeNull();
    expect(
      mapHaControlButtonToHouseAction({ action: 'ha-press', capKind: 'button', doorKind: 'pulse' }),
    ).toEqual({ op: 'house.door', command: { kind: 'door', command: 'open' }, everyday: false });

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
      mapHaControlButtonToHouseAction({
        action: 'ha-temp',
        capKind: 'climate',
        doorKind: null,
        value: 72,
        tempUnit: 'F',
      }),
    ).toEqual({
      op: 'house.act',
      command: { kind: 'set_temperature', temperature: 72, unit: 'F' },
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
