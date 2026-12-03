/**
 * Unit tests for Home Assistant desk widget integration with Whombat House (`house-ha.ts`):
 * - House-backed `controls`, `home-now`, `rooms`, `cameras`, and `forecast` overlay match `ThingPage` contract
 *   and resolve cleanly through the desk widgets pipeline (`thing-views.ts` / `thing-kinds.ts`).
 * - Privacy flags remain intact on locked desk screens (`home-now`, `cameras`, doors/locks/alarms stay private;
 *   everyday lights/blinds stay visible).
 * - Control action mapping separates everyday `house.act` from guarded `house.door`.
 */
import { type HouseSnapshot, type ThingControl, ThingPage } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import type { CatalogConnectionRow } from '../../connections/types';
import {
  applyHouseToHaPage,
  buildHouseHaControlsPanel,
  mapHaControlButtonToHouseAction,
} from './house-ha';
import { as, groupOn, NOW, pageOf, panelOn, pictureRef, TZ } from './thing-testing';

const SOURCE_ID = 'hsrc_ha_main';
const HA_ROW = {
  id: 'con_homeassistant',
  access: 'manage',
  label: 'Home Assistant',
  catalogId: 'homeassistant',
  fields: {},
} as unknown as CatalogConnectionRow;

function makeSnapshot(overrides: Partial<HouseSnapshot> = {}): HouseSnapshot {
  return {
    id: 'house_01',
    name: 'Our House',
    temperatureUnit: 'C',
    revision: 3,
    liveVersion: 12,
    serverStartId: 'srv_01',
    sourcesNotAnswering: [],
    outsideWeather: {
      temp: 14.2,
      unit: 'C',
      condition: 'partlycloudy',
      sourceName: 'Home Assistant',
    },
    rooms: [
      { id: 'room_kitchen', name: 'Galley Kitchen', floorId: null, icon: null, position: 0 },
      { id: 'room_bedroom', name: 'Master Bedroom', floorId: null, icon: null, position: 1 },
      { id: 'room_garden', name: 'Garden', floorId: null, icon: null, position: 2 },
    ],
    floors: [],
    sources: [
      {
        id: SOURCE_ID,
        name: 'Home Assistant',
        engine: 'homeassistant',
        connectionId: HA_ROW.id,
        enabled: true,
        readOnly: false,
        answering: true,
        lastSyncAt: NOW.toISOString(),
        lastError: null,
        temperatureUnit: 'C',
        deviceCount: 8,
      },
    ],
    devices: [
      {
        id: 'hdev_klight',
        name: 'Island Pendant',
        roomId: 'room_kitchen',
        placement: 'room',
        deviceClass: 'everyday',
        ownerSetClass: false,
        hidden: false,
        gone: false,
        available: true,
        ambiguous: false,
        position: 0,
        climateLimits: null,
        source: { sourceId: SOURCE_ID, engine: 'homeassistant', externalId: 'dev_klight' },
        capabilities: [
          {
            id: 'hcap_klight',
            kind: 'light',
            name: 'Island Pendant',
            available: true,
            ambiguous: false,
            readOnly: false,
            actedWith: 'act',
            modeActedWith: null,
            meta: {
              deviceClass: null,
              haDomain: 'light',
              unit: null,
              min: null,
              max: null,
              step: null,
              needsCode: false,
              needsClass: false,
              doorKind: null,
              isContact: false,
              supportedFeatures: 0,
              hvacModes: [],
            },
            state: { on: true, brightness: 80, lastChanged: NOW.toISOString() },
            source: { sourceId: SOURCE_ID, engine: 'homeassistant', entityId: 'light.kitchen_pendant', temperatureUnit: 'C' },
          },
        ],
      },
      {
        id: 'hdev_blight',
        name: 'Reading Lamp',
        roomId: 'room_bedroom',
        placement: 'room',
        deviceClass: 'everyday',
        ownerSetClass: false,
        hidden: false,
        gone: false,
        available: true,
        ambiguous: false,
        position: 0,
        climateLimits: null,
        source: { sourceId: SOURCE_ID, engine: 'homeassistant', externalId: 'dev_blight' },
        capabilities: [
          {
            id: 'hcap_blight',
            kind: 'light',
            name: 'Reading Lamp',
            available: true,
            ambiguous: false,
            readOnly: false,
            actedWith: 'act',
            modeActedWith: null,
            meta: {
              deviceClass: null,
              haDomain: 'light',
              unit: null,
              min: null,
              max: null,
              step: null,
              needsCode: false,
              needsClass: false,
              doorKind: null,
              isContact: false,
              supportedFeatures: 0,
              hvacModes: [],
            },
            state: { on: false, lastChanged: NOW.toISOString() },
            source: { sourceId: SOURCE_ID, engine: 'homeassistant', entityId: 'light.bedroom_lamp', temperatureUnit: 'C' },
          },
        ],
      },
      {
        id: 'hdev_hidden',
        name: 'Hidden Test Plug',
        roomId: 'room_kitchen',
        placement: 'room',
        deviceClass: 'everyday',
        ownerSetClass: false,
        hidden: true,
        gone: false,
        available: true,
        ambiguous: false,
        position: 1,
        climateLimits: null,
        source: { sourceId: SOURCE_ID, engine: 'homeassistant', externalId: 'dev_hidden' },
        capabilities: [
          {
            id: 'hcap_hidden',
            kind: 'switch',
            name: 'Hidden Test Plug',
            available: true,
            ambiguous: false,
            readOnly: false,
            actedWith: 'act',
            modeActedWith: null,
            meta: {
              deviceClass: 'outlet',
              haDomain: 'switch',
              unit: null,
              min: null,
              max: null,
              step: null,
              needsCode: false,
              needsClass: false,
              doorKind: null,
              isContact: false,
              supportedFeatures: 0,
              hvacModes: [],
            },
            state: { on: true },
            source: { sourceId: SOURCE_ID, engine: 'homeassistant', entityId: 'switch.hidden_plug', temperatureUnit: 'C' },
          },
        ],
      },
      {
        id: 'hdev_tech',
        name: 'Boiler Relay',
        roomId: null,
        placement: 'technical',
        deviceClass: 'technical',
        ownerSetClass: false,
        hidden: false,
        gone: false,
        available: true,
        ambiguous: false,
        position: 2,
        climateLimits: null,
        source: { sourceId: SOURCE_ID, engine: 'homeassistant', externalId: 'dev_tech' },
        capabilities: [
          {
            id: 'hcap_tech',
            kind: 'switch',
            name: 'Boiler Relay',
            available: true,
            ambiguous: false,
            readOnly: false,
            actedWith: 'act',
            modeActedWith: null,
            meta: {
              deviceClass: null,
              haDomain: 'switch',
              unit: null,
              min: null,
              max: null,
              step: null,
              needsCode: false,
              needsClass: false,
              doorKind: null,
              isContact: false,
              supportedFeatures: 0,
              hvacModes: [],
            },
            state: { on: true },
            source: { sourceId: SOURCE_ID, engine: 'homeassistant', entityId: 'switch.boiler_relay', temperatureUnit: 'C' },
          },
        ],
      },
      {
        id: 'hdev_ktemp',
        name: 'Kitchen Climate Sensor',
        roomId: 'room_kitchen',
        placement: 'room',
        deviceClass: 'everyday',
        ownerSetClass: false,
        hidden: false,
        gone: false,
        available: true,
        ambiguous: false,
        position: 3,
        climateLimits: null,
        source: { sourceId: SOURCE_ID, engine: 'homeassistant', externalId: 'dev_ktemp' },
        capabilities: [
          {
            id: 'hcap_ktemp',
            kind: 'sensor',
            name: 'Temperature',
            available: true,
            ambiguous: false,
            readOnly: true,
            actedWith: 'none',
            modeActedWith: null,
            meta: {
              deviceClass: 'temperature',
              haDomain: 'sensor',
              unit: '°C',
              min: null,
              max: null,
              step: null,
              needsCode: false,
              needsClass: false,
              doorKind: null,
              isContact: false,
              supportedFeatures: 0,
              hvacModes: [],
            },
            state: { value: 21.4 },
            source: { sourceId: SOURCE_ID, engine: 'homeassistant', entityId: 'sensor.kitchen_temp', temperatureUnit: 'C' },
          },
          {
            id: 'hcap_khum',
            kind: 'sensor',
            name: 'Humidity',
            available: true,
            ambiguous: false,
            readOnly: true,
            actedWith: 'none',
            modeActedWith: null,
            meta: {
              deviceClass: 'humidity',
              haDomain: 'sensor',
              unit: '%',
              min: null,
              max: null,
              step: null,
              needsCode: false,
              needsClass: false,
              doorKind: null,
              isContact: false,
              supportedFeatures: 0,
              hvacModes: [],
            },
            state: { value: 48 },
            source: { sourceId: SOURCE_ID, engine: 'homeassistant', entityId: 'sensor.kitchen_humidity', temperatureUnit: 'C' },
          },
        ],
      },
      {
        id: 'hdev_lock',
        name: 'Front Door',
        roomId: 'room_kitchen',
        placement: 'room',
        deviceClass: 'door',
        ownerSetClass: false,
        hidden: false,
        gone: false,
        available: true,
        ambiguous: false,
        position: 4,
        climateLimits: null,
        source: { sourceId: SOURCE_ID, engine: 'homeassistant', externalId: 'dev_lock' },
        capabilities: [
          {
            id: 'hcap_lock',
            kind: 'lock',
            name: 'Front Door',
            available: true,
            ambiguous: false,
            readOnly: false,
            actedWith: 'door',
            modeActedWith: null,
            meta: {
              deviceClass: null,
              haDomain: 'lock',
              unit: null,
              min: null,
              max: null,
              step: null,
              needsCode: false,
              needsClass: false,
              doorKind: 'lock',
              isContact: false,
              supportedFeatures: 0,
              hvacModes: [],
            },
            state: { lockState: 'unlocked', lastChanged: new Date(NOW.getTime() - 10 * 60_000).toISOString() },
            source: { sourceId: SOURCE_ID, engine: 'homeassistant', entityId: 'lock.front_door', temperatureUnit: 'C' },
          },
        ],
      },
      {
        id: 'hdev_cam',
        name: 'Driveway Camera',
        roomId: 'room_garden',
        placement: 'room',
        deviceClass: 'everyday',
        ownerSetClass: false,
        hidden: false,
        gone: false,
        available: true,
        ambiguous: false,
        position: 5,
        climateLimits: null,
        source: { sourceId: SOURCE_ID, engine: 'homeassistant', externalId: 'dev_cam' },
        capabilities: [
          {
            id: 'hcap_cam',
            kind: 'camera',
            name: 'Driveway Camera',
            available: true,
            ambiguous: false,
            readOnly: true,
            actedWith: 'none',
            modeActedWith: null,
            meta: {
              deviceClass: null,
              haDomain: 'camera',
              unit: null,
              min: null,
              max: null,
              step: null,
              needsCode: false,
              needsClass: false,
              doorKind: null,
              isContact: false,
              supportedFeatures: 0,
              hvacModes: [],
            },
            state: {},
            source: { sourceId: SOURCE_ID, engine: 'homeassistant', entityId: 'camera.driveway', temperatureUnit: 'C' },
          },
        ],
      },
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
                  toggle: { action: 'ha-switch', target: 'light.kitchen_pendant', label: 'Turn on', allowed: true },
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
      devices: makeSnapshot().devices.filter((d) => d.id === 'hdev_klight' || d.id === 'hdev_blight'),
    });
    const decorated = applyHouseToHaPage(baseHaPage(), lightsOnlySnap, SOURCE_ID, {
      now: NOW,
      timeZone: TZ,
      connectionRow: HA_ROW,
    });
    const controlsGot = await panelOn(decorated, 'controls');
    expect(controlsGot.private).toBe(false);

    // When House marks the source as not answering, controls say "Not answering" and page becomes degraded.
    const downSnap = makeSnapshot({
      sourcesNotAnswering: [{ sourceId: SOURCE_ID, name: 'Home Assistant', since: NOW.toISOString() }],
    });
    const downPage = applyHouseToHaPage(baseHaPage(), downSnap, SOURCE_ID, {
      now: NOW,
      timeZone: TZ,
      connectionRow: HA_ROW,
    });
    expect(downPage.status).toBe('degraded');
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
      mapHaControlButtonToHouseAction({ action: 'ha-switch', capKind: 'light', doorKind: null, value: false }),
    ).toEqual({ op: 'house.act', command: { kind: 'turn_off' }, everyday: true });

    expect(
      mapHaControlButtonToHouseAction({ action: 'ha-cover', capKind: 'cover', doorKind: null, value: 'open' }),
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
      mapHaControlButtonToHouseAction({ action: 'ha-lock', capKind: 'lock', doorKind: 'lock', value: 'unlock' }),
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

    expect(
      mapHaControlButtonToHouseAction({ action: 'ha-press', capKind: 'scene', doorKind: null }),
    ).toEqual({ op: 'house.act', command: { kind: 'activate_scene' }, everyday: true });

    // Refuses cross-kind/door mismatches.
    expect(
      mapHaControlButtonToHouseAction({ action: 'ha-switch', capKind: 'lock', doorKind: 'lock', value: true }),
    ).toBeNull();
  });
});
