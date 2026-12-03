import { existsSync } from 'node:fs';
import type {
  HouseActionCommand,
  HouseCapability,
  HouseCapabilityId,
  HouseCapabilityMeta,
  HouseCapabilityState,
  HouseDevice,
  HouseDeviceId,
  HouseRoom,
} from '@whombat/core';
import { Characteristic, type CharacteristicChange, type HAPConnection, Service } from 'hap-nodejs';
import { describe, expect, it } from 'vitest';
import {
  createHomeKitBridge,
  createMemoryHomeKitStorage,
  createMemoryTransport,
  HAP_STATUS,
  HOMEKIT_MAX_BRIDGED_ACCESSORIES,
  HOMEKIT_NETWORK_NEEDS,
  type HomeKitActionOutcome,
  type HomeKitEventStream,
  type HomeKitHouseEvent,
  type HomeKitHouseSnapshot,
  isHapStorageRouterInstalled,
  STORAGE_KEYS,
} from './index.js';

// ---------------------------------------------------------------------------------------------------------------
// Test fixtures & helpers
// ---------------------------------------------------------------------------------------------------------------

const ROOM_KITCHEN: HouseRoom = {
  id: 'hrm_kitchen',
  groupId: 'hgp_downstairs',
  name: 'Kitchen',
  icon: null,
  position: 0,
  externalAreaId: null,
};

const ROOM_HALL: HouseRoom = {
  id: 'hrm_hall',
  groupId: 'hgp_downstairs',
  name: 'Hallway',
  icon: null,
  position: 1,
  externalAreaId: null,
};

const ROOM_LIVING: HouseRoom = {
  id: 'hrm_living',
  groupId: 'hgp_downstairs',
  name: 'Living room',
  icon: null,
  position: 2,
  externalAreaId: null,
};

function makeMeta(overrides: Partial<HouseCapabilityMeta> = {}): HouseCapabilityMeta {
  return {
    deviceClass: null,
    unit: null,
    min: null,
    max: null,
    step: null,
    ...overrides,
  };
}

function makeState(overrides: Partial<HouseCapabilityState> = {}): HouseCapabilityState {
  return {
    available: true,
    stale: false,
    lastChanged: '2026-09-23T09:00:00.000Z',
    ...overrides,
  };
}

function makeCap(
  deviceId: HouseDeviceId,
  id: HouseCapabilityId,
  kind: HouseCapability['kind'],
  opts: {
    name?: string;
    available?: boolean;
    readOnly?: boolean;
    seenWith?: HouseCapability['seenWith'];
    actedWith?: HouseCapability['actedWith'];
    modeActedWith?: HouseCapability['modeActedWith'];
    meta?: Partial<HouseCapabilityMeta>;
    state?: Partial<HouseCapabilityState>;
    temperatureUnit?: 'C' | 'F';
  } = {},
): HouseCapability {
  return {
    id,
    deviceId,
    kind,
    name: opts.name ?? kind,
    available: opts.available ?? true,
    readOnly: opts.readOnly ?? false,
    seenWith: opts.seenWith ?? 'see',
    actedWith: opts.actedWith ?? (kind === 'sensor' || kind === 'binary' ? 'none' : 'use'),
    ...(opts.modeActedWith ? { modeActedWith: opts.modeActedWith } : {}),
    meta: makeMeta(opts.meta),
    source: {
      engine: 'native',
      sourceId: 'hsr_native1',
      externalId: id,
      deviceExternalId: deviceId,
      entityId: null,
      unregistered: false,
      ambiguous: false,
      ...(opts.temperatureUnit ? { temperatureUnit: opts.temperatureUnit } : {}),
    },
    state: makeState(opts.state),
  };
}

function makeDevice(
  id: HouseDeviceId,
  name: string,
  capabilities: HouseCapability[],
  opts: Partial<Omit<HouseDevice, 'id' | 'name' | 'capabilities'>> = {},
): HouseDevice {
  return {
    id,
    placement: opts.placement ?? 'room',
    roomId: opts.roomId === undefined ? ROOM_KITCHEN.id : opts.roomId,
    name,
    deviceClass: opts.deviceClass ?? 'everyday',
    ownerSetClass: opts.ownerSetClass ?? false,
    hidden: opts.hidden ?? false,
    available: opts.available ?? true,
    stale: opts.stale ?? false,
    ambiguous: opts.ambiguous ?? false,
    missingSince: opts.missingSince ?? null,
    gone: opts.gone ?? false,
    climateLimits: opts.climateLimits ?? null,
    source: opts.source ?? {
      engine: 'native',
      sourceId: 'hsr_native1',
      externalId: id,
      deviceExternalId: id,
      entityId: null,
      unregistered: false,
      ambiguous: false,
    },
    capabilities,
  };
}

function createPushBus(): HomeKitEventStream & { emit(event: HomeKitHouseEvent): void } {
  const listeners = new Set<(event: HomeKitHouseEvent) => void>();
  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    emit(event) {
      for (const listener of listeners) listener(event);
    },
  };
}

interface RecordedAct {
  deviceId: HouseDeviceId;
  capabilityId: HouseCapabilityId;
  command: HouseActionCommand;
}

function createActSpy(handler?: (call: RecordedAct) => HomeKitActionOutcome | Promise<HomeKitActionOutcome>) {
  const calls: RecordedAct[] = [];
  const act = async (
    deviceId: HouseDeviceId,
    capabilityId: HouseCapabilityId,
    command: HouseActionCommand,
  ): Promise<HomeKitActionOutcome> => {
    const entry: RecordedAct = { deviceId, capabilityId, command };
    calls.push(entry);
    if (handler) return handler(entry);
    return { outcome: 'done' };
  };
  return { calls, act };
}

/** Fake HAPConnection stub so `handleSetRequest` also runs HAP client input validation. */
const FAKE_HAP_CONNECTION = { sessionID: 'test-session' } as unknown as HAPConnection;

function createHouseSnapshot(
  devices: HouseDevice[],
  overrides: Partial<HomeKitHouseSnapshot> = {},
): HomeKitHouseSnapshot {
  return {
    houseName: 'Elm Street',
    temperatureUnit: 'C',
    climateLimits: { minTemp: 16, maxTemp: 23, unit: 'C' },
    rooms: [ROOM_KITCHEN, ROOM_HALL, ROOM_LIVING],
    devices,
    ...overrides,
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Exposure, defaults, room naming, port validation
// ---------------------------------------------------------------------------------------------------------------

describe('homekit bridge exposure, naming and ports', () => {
  it('exposes nothing by default and validates listener-block ports', async () => {
    const light = makeDevice('hdv_light1', 'Ceiling light', [
      makeCap('hdv_light1', 'hcp_light1', 'light', { state: { on: true } }),
    ]);
    const storage = createMemoryHomeKitStorage();
    const transport = createMemoryTransport();
    const { act } = createActSpy();

    expect(() =>
      createHomeKitBridge({
        initialHouse: createHouseSnapshot([light]),
        act,
        storage,
        port: 80,
        transport,
      }),
    ).toThrow(RangeError);

    const bridge = createHomeKitBridge({
      initialHouse: createHouseSnapshot([light]),
      act,
      storage,
      port: 21500,
      transport,
    });
    const info = await bridge.start();

    expect(HOMEKIT_NETWORK_NEEDS.listenerPorts).toBe(1);
    expect(HOMEKIT_NETWORK_NEEDS.mdns).toEqual(['_hap._tcp']);
    expect(transport.port).toBe(21500);
    expect(info.port).toBe(21500);
    expect(bridge.exposedDeviceIds()).toEqual([]);

    await bridge.stop();
  });

  it('prefixes accessory names with room names and skips unclassified, hidden, technical and door-only items', async () => {
    const ceiling = makeDevice('hdv_light1', 'Ceiling light', [
      makeCap('hdv_light1', 'hcp_l1', 'light', { state: { on: false } }),
    ]);
    const alreadyNamed = makeDevice('hdv_light2', 'Kitchen island', [
      makeCap('hdv_light2', 'hcp_l2', 'light', { state: { on: true } }),
    ]);
    const unclassifiedSwitch = makeDevice('hdv_sw_raw', 'Mystery relay', [
      makeCap('hdv_sw_raw', 'hcp_sw_raw', 'switch', {
        seenWith: 'owner',
        actedWith: 'owner',
        meta: { needsClass: true },
        state: { on: false },
      }),
    ]);
    const technicalDevice = makeDevice(
      'hdv_tech',
      'Heat pump',
      [
        makeCap('hdv_tech', 'hcp_tech', 'sensor', {
          meta: { deviceClass: 'temperature' },
          state: { value: 35 },
        }),
      ],
      { placement: 'technical', roomId: null },
    );
    const mixedDevice = makeDevice('hdv_mixed', 'Porch unit', [
      makeCap('hdv_mixed', 'hcp_outlet', 'switch', {
        meta: { deviceClass: 'outlet' },
        state: { on: true },
      }),
      makeCap('hdv_mixed', 'hcp_door_contact', 'binary', {
        seenWith: 'doors',
        actedWith: 'none',
        meta: { deviceClass: 'door', isContact: true },
        state: { contactOpen: true, on: true },
      }),
    ]);

    const bridge = createHomeKitBridge({
      initialHouse: createHouseSnapshot([
        ceiling,
        alreadyNamed,
        unclassifiedSwitch,
        technicalDevice,
        mixedDevice,
      ]),
      act: createActSpy().act,
      storage: createMemoryHomeKitStorage(),
      exposure: {
        exposedDeviceIds: ['hdv_light1', 'hdv_light2', 'hdv_sw_raw', 'hdv_tech', 'hdv_mixed'],
      },
      port: 0,
      transport: createMemoryTransport(),
    });

    expect(bridge.exposedDeviceIds()).toEqual(['hdv_light1', 'hdv_light2', 'hdv_mixed']);
    expect(bridge.bridgedAccessory('hdv_light1')?.displayName).toBe('Kitchen Ceiling light');
    expect(bridge.bridgedAccessory('hdv_light2')?.displayName).toBe('Kitchen island');

    // Mixed device in everyday allowlist exposes ONLY the outlet, never its door contact.
    const mixedAcc = bridge.bridgedAccessory('hdv_mixed');
    expect(mixedAcc?.getServiceById(Service.Outlet, 'hcp_outlet')).toBeDefined();
    expect(mixedAcc?.getServiceById(Service.ContactSensor, 'hcp_door_contact')).toBeUndefined();

    // Reconciling exposure live removes unpicked accessories and adds newly picked ones.
    await bridge.start();
    bridge.updateExposure({ exposedDeviceIds: ['hdv_light1'] });
    expect(bridge.exposedDeviceIds()).toEqual(['hdv_light1']);
    await bridge.stop();
  });

  it('caps exposed accessories at the HAP 149-accessory bridge limit and warns without crashing', () => {
    const devices: HouseDevice[] = [];
    const ids: HouseDeviceId[] = [];
    for (let i = 0; i < HOMEKIT_MAX_BRIDGED_ACCESSORIES + 5; i += 1) {
      const id = `hdv_dev_${i}` as HouseDeviceId;
      ids.push(id);
      devices.push(
        makeDevice(id, `Lamp ${i}`, [
          makeCap(id, `hcp_cap_${i}` as HouseCapabilityId, 'light', { state: { on: false } }),
        ]),
      );
    }
    const warnings: string[] = [];
    const bridge = createHomeKitBridge({
      initialHouse: createHouseSnapshot(devices),
      act: createActSpy().act,
      storage: createMemoryHomeKitStorage(),
      exposure: { exposedDeviceIds: ids },
      port: 0,
      transport: createMemoryTransport(),
      log: { info() {}, warn: (msg) => warnings.push(msg), error() {} },
    });

    expect(bridge.exposedDeviceIds()).toHaveLength(HOMEKIT_MAX_BRIDGED_ACCESSORIES);
    expect(warnings.length).toBe(1);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Bidirectional mapping of every capability kind
// ---------------------------------------------------------------------------------------------------------------

describe('homekit bidirectional capability mapping', () => {
  it('maps lights both ways and coalesces parallel HAP writes into one act call', async () => {
    const dev = makeDevice('hdv_bulb', 'Desk lamp', [
      makeCap('hdv_bulb', 'hcp_bulb', 'light', {
        meta: {
          supportsBrightness: true,
          supportsColorTemp: true,
          supportsColor: true,
          minColorTempK: 2000,
          maxColorTempK: 6500,
        },
        state: { on: true, brightness: 75, colorTempK: 4000, rgb: [0, 255, 0] },
      }),
    ]);

    const spy = createActSpy();
    const bus = createPushBus();
    const bridge = createHomeKitBridge({
      initialHouse: createHouseSnapshot([dev]),
      events: bus,
      act: spy.act,
      storage: createMemoryHomeKitStorage(),
      exposure: { exposedDeviceIds: ['hdv_bulb'] },
      port: 0,
      transport: createMemoryTransport(),
    });
    await bridge.start();

    const svc = bridge.bridgedAccessory('hdv_bulb')?.getServiceById(Service.Lightbulb, 'hcp_bulb');
    expect(svc).toBeDefined();

    // Whombat state -> HAP reads
    expect(await svc?.getCharacteristic(Characteristic.On).handleGetRequest()).toBe(true);
    expect(await svc?.getCharacteristic(Characteristic.Brightness).handleGetRequest()).toBe(75);
    expect(await svc?.getCharacteristic(Characteristic.ColorTemperature).handleGetRequest()).toBe(250);
    expect(await svc?.getCharacteristic(Characteristic.Hue).handleGetRequest()).toBe(120);
    expect(await svc?.getCharacteristic(Characteristic.Saturation).handleGetRequest()).toBe(100);

    // Live state change reaches HAP characteristics
    bus.emit({
      kind: 'state',
      deviceId: 'hdv_bulb',
      capabilityId: 'hcp_bulb',
      state: makeState({ on: false, brightness: 30, colorTempK: 2700, rgb: [0, 0, 255] }),
    });
    expect(svc?.getCharacteristic(Characteristic.On).value).toBe(false);
    expect(svc?.getCharacteristic(Characteristic.Brightness).value).toBe(30);
    expect(svc?.getCharacteristic(Characteristic.ColorTemperature).value).toBe(370);
    expect(svc?.getCharacteristic(Characteristic.Hue).value).toBe(240);
    expect(svc?.getCharacteristic(Characteristic.Saturation).value).toBe(100);

    // Single HAP writes -> one act call each
    await svc?.getCharacteristic(Characteristic.On).handleSetRequest(true, FAKE_HAP_CONNECTION);
    await svc?.getCharacteristic(Characteristic.Brightness).handleSetRequest(45, FAKE_HAP_CONNECTION);
    await svc?.getCharacteristic(Characteristic.ColorTemperature).handleSetRequest(250, FAKE_HAP_CONNECTION);

    // Parallel Hue + Saturation write (as Apple Home sends on colour pick) -> ONE set_color call
    await Promise.all([
      svc?.getCharacteristic(Characteristic.Hue).handleSetRequest(0, FAKE_HAP_CONNECTION),
      svc?.getCharacteristic(Characteristic.Saturation).handleSetRequest(100, FAKE_HAP_CONNECTION),
    ]);

    // Parallel On=true + Brightness=80 -> ONE turn_on call carrying brightness
    await Promise.all([
      svc?.getCharacteristic(Characteristic.On).handleSetRequest(true, FAKE_HAP_CONNECTION),
      svc?.getCharacteristic(Characteristic.Brightness).handleSetRequest(80, FAKE_HAP_CONNECTION),
    ]);

    // Parallel On=false + Brightness=0 -> ONE turn_off call
    await Promise.all([
      svc?.getCharacteristic(Characteristic.On).handleSetRequest(false, FAKE_HAP_CONNECTION),
      svc?.getCharacteristic(Characteristic.Brightness).handleSetRequest(0, FAKE_HAP_CONNECTION),
    ]);

    expect(spy.calls).toEqual([
      { deviceId: 'hdv_bulb', capabilityId: 'hcp_bulb', command: { kind: 'turn_on' } },
      { deviceId: 'hdv_bulb', capabilityId: 'hcp_bulb', command: { kind: 'set_brightness', brightness: 45 } },
      {
        deviceId: 'hdv_bulb',
        capabilityId: 'hcp_bulb',
        command: { kind: 'set_color_temp', colorTempK: 4000 },
      },
      { deviceId: 'hdv_bulb', capabilityId: 'hcp_bulb', command: { kind: 'set_color', rgb: [255, 0, 0] } },
      { deviceId: 'hdv_bulb', capabilityId: 'hcp_bulb', command: { kind: 'turn_on', brightness: 80 } },
      { deviceId: 'hdv_bulb', capabilityId: 'hcp_bulb', command: { kind: 'turn_off' } },
    ]);

    await bridge.stop();
  });

  it('maps everyday switches, outlets (with power in-use), and fans both ways', async () => {
    const sw = makeDevice('hdv_sw', 'Coffee maker', [
      makeCap('hdv_sw', 'hcp_sw', 'switch', { state: { on: false } }),
    ]);
    const outlet = makeDevice('hdv_plug', 'Desk plug', [
      makeCap('hdv_plug', 'hcp_plug', 'switch', {
        meta: { deviceClass: 'outlet' },
        state: { on: true },
      }),
      makeCap('hdv_plug', 'hcp_plug_w', 'energy', {
        actedWith: 'none',
        meta: { deviceClass: 'power', unit: 'W' },
        state: { powerW: 42, value: 42 },
      }),
    ]);
    const fan = makeDevice('hdv_fan', 'Bedroom fan', [
      makeCap('hdv_fan', 'hcp_fan', 'fan', {
        meta: { unit: '%' },
        state: { on: true, value: 50 },
      }),
    ]);

    const spy = createActSpy();
    const bridge = createHomeKitBridge({
      initialHouse: createHouseSnapshot([sw, outlet, fan]),
      act: spy.act,
      storage: createMemoryHomeKitStorage(),
      exposure: { exposedDeviceIds: ['hdv_sw', 'hdv_plug', 'hdv_fan'] },
      port: 0,
      transport: createMemoryTransport(),
    });
    await bridge.start();

    const swSvc = bridge.bridgedAccessory('hdv_sw')?.getServiceById(Service.Switch, 'hcp_sw');
    expect(await swSvc?.getCharacteristic(Characteristic.On).handleGetRequest()).toBe(false);
    await swSvc?.getCharacteristic(Characteristic.On).handleSetRequest(true, FAKE_HAP_CONNECTION);

    const outSvc = bridge.bridgedAccessory('hdv_plug')?.getServiceById(Service.Outlet, 'hcp_plug');
    expect(await outSvc?.getCharacteristic(Characteristic.On).handleGetRequest()).toBe(true);
    expect(await outSvc?.getCharacteristic(Characteristic.OutletInUse).handleGetRequest()).toBe(true);
    bridge.applyStateChange('hdv_plug', 'hcp_plug_w', makeState({ powerW: 0, value: 0 }));
    expect(outSvc?.getCharacteristic(Characteristic.OutletInUse).value).toBe(false);
    await outSvc?.getCharacteristic(Characteristic.On).handleSetRequest(false, FAKE_HAP_CONNECTION);

    const fanSvc = bridge.bridgedAccessory('hdv_fan')?.getServiceById(Service.Fanv2, 'hcp_fan');
    expect(await fanSvc?.getCharacteristic(Characteristic.Active).handleGetRequest()).toBe(
      Characteristic.Active.ACTIVE,
    );
    expect(await fanSvc?.getCharacteristic(Characteristic.RotationSpeed).handleGetRequest()).toBe(50);

    // Coalesced Active=1 + RotationSpeed=70 -> ONE set_value call
    await Promise.all([
      fanSvc?.getCharacteristic(Characteristic.Active).handleSetRequest(1, FAKE_HAP_CONNECTION),
      fanSvc?.getCharacteristic(Characteristic.RotationSpeed).handleSetRequest(70, FAKE_HAP_CONNECTION),
    ]);
    await fanSvc?.getCharacteristic(Characteristic.Active).handleSetRequest(0, FAKE_HAP_CONNECTION);

    expect(spy.calls).toEqual([
      { deviceId: 'hdv_sw', capabilityId: 'hcp_sw', command: { kind: 'turn_on' } },
      { deviceId: 'hdv_plug', capabilityId: 'hcp_plug', command: { kind: 'turn_off' } },
      { deviceId: 'hdv_fan', capabilityId: 'hcp_fan', command: { kind: 'set_value', value: 70 } },
      { deviceId: 'hdv_fan', capabilityId: 'hcp_fan', command: { kind: 'turn_off' } },
    ]);

    await bridge.stop();
  });

  it('maps covers (position, tilt, stop and window) both ways', async () => {
    const blind = makeDevice('hdv_blind', 'Living blind', [
      makeCap('hdv_blind', 'hcp_blind', 'cover', {
        meta: {
          deviceClass: 'blind',
          supportsPosition: true,
          supportsTilt: true,
          supportsStop: true,
        },
        state: { coverState: 'open', position: 80, tilt: 50 },
      }),
    ]);
    const skylight = makeDevice('hdv_win', 'Skylight', [
      makeCap('hdv_win', 'hcp_win', 'cover', {
        meta: { deviceClass: 'window', supportsPosition: false },
        state: { coverState: 'closed' },
      }),
    ]);

    const spy = createActSpy();
    const bridge = createHomeKitBridge({
      initialHouse: createHouseSnapshot([blind, skylight]),
      act: spy.act,
      storage: createMemoryHomeKitStorage(),
      exposure: { exposedDeviceIds: ['hdv_blind', 'hdv_win'] },
      port: 0,
      transport: createMemoryTransport(),
    });
    await bridge.start();

    const blindSvc = bridge
      .bridgedAccessory('hdv_blind')
      ?.getServiceById(Service.WindowCovering, 'hcp_blind');
    expect(await blindSvc?.getCharacteristic(Characteristic.CurrentPosition).handleGetRequest()).toBe(80);
    expect(
      await blindSvc?.getCharacteristic(Characteristic.CurrentHorizontalTiltAngle).handleGetRequest(),
    ).toBe(0);
    expect(await blindSvc?.getCharacteristic(Characteristic.PositionState).handleGetRequest()).toBe(
      Characteristic.PositionState.STOPPED,
    );

    bridge.applyStateChange(
      'hdv_blind',
      'hcp_blind',
      makeState({ coverState: 'closing', position: 40, tilt: 0 }),
    );
    expect(blindSvc?.getCharacteristic(Characteristic.CurrentPosition).value).toBe(40);
    expect(blindSvc?.getCharacteristic(Characteristic.CurrentHorizontalTiltAngle).value).toBe(-90);
    expect(blindSvc?.getCharacteristic(Characteristic.PositionState).value).toBe(
      Characteristic.PositionState.DECREASING,
    );

    await blindSvc
      ?.getCharacteristic(Characteristic.TargetPosition)
      .handleSetRequest(25, FAKE_HAP_CONNECTION);
    await blindSvc
      ?.getCharacteristic(Characteristic.TargetHorizontalTiltAngle)
      .handleSetRequest(90, FAKE_HAP_CONNECTION);
    await blindSvc
      ?.getCharacteristic(Characteristic.HoldPosition)
      .handleSetRequest(true, FAKE_HAP_CONNECTION);

    const winSvc = bridge.bridgedAccessory('hdv_win')?.getServiceById(Service.Window, 'hcp_win');
    expect(await winSvc?.getCharacteristic(Characteristic.CurrentPosition).handleGetRequest()).toBe(0);
    await winSvc?.getCharacteristic(Characteristic.TargetPosition).handleSetRequest(100, FAKE_HAP_CONNECTION);

    expect(spy.calls).toEqual([
      { deviceId: 'hdv_blind', capabilityId: 'hcp_blind', command: { kind: 'set_cover', position: 25 } },
      { deviceId: 'hdv_blind', capabilityId: 'hcp_blind', command: { kind: 'set_cover', tilt: 100 } },
      { deviceId: 'hdv_blind', capabilityId: 'hcp_blind', command: { kind: 'set_cover', command: 'stop' } },
      { deviceId: 'hdv_win', capabilityId: 'hcp_win', command: { kind: 'set_cover', command: 'open' } },
    ]);

    await bridge.stop();
  });

  it('maps thermostats with owner climate limits, °F/°C conversion and safe mode gating', async () => {
    const thermostat = makeDevice(
      'hdv_thermo',
      'Wall thermostat',
      [
        makeCap('hdv_thermo', 'hcp_thermo', 'climate', {
          modeActedWith: 'owner',
          meta: { min: 7, max: 30, step: 0.5, unit: '°C', hvacModes: ['off', 'heat', 'cool'] },
          state: { temperature: 19.5, targetTemp: 20.5, hvacMode: 'heat', hvacAction: 'heating' },
        }),
      ],
      {
        roomId: ROOM_LIVING.id,
        climateLimits: { minTemp: 17, maxTemp: 22, unit: 'C' },
      },
    );

    const spy = createActSpy();
    const bridge = createHomeKitBridge({
      initialHouse: createHouseSnapshot([thermostat]),
      act: spy.act,
      storage: createMemoryHomeKitStorage(),
      exposure: { exposedDeviceIds: ['hdv_thermo'] },
      port: 0,
      transport: createMemoryTransport(),
    });
    await bridge.start();

    const svc = bridge.bridgedAccessory('hdv_thermo')?.getServiceById(Service.Thermostat, 'hcp_thermo');
    const targetTemp = svc?.getCharacteristic(Characteristic.TargetTemperature);
    const targetMode = svc?.getCharacteristic(Characteristic.TargetHeatingCoolingState);

    expect(targetTemp?.props.minValue).toBe(17);
    expect(targetTemp?.props.maxValue).toBe(22);
    expect(await svc?.getCharacteristic(Characteristic.CurrentTemperature).handleGetRequest()).toBe(19.5);
    expect(await targetTemp?.handleGetRequest()).toBe(20.5);
    expect(await svc?.getCharacteristic(Characteristic.CurrentHeatingCoolingState).handleGetRequest()).toBe(
      Characteristic.CurrentHeatingCoolingState.HEAT,
    );
    expect(await targetMode?.handleGetRequest()).toBe(Characteristic.TargetHeatingCoolingState.HEAT);

    // Target within owner limits succeeds.
    await targetTemp?.handleSetRequest(21.5, FAKE_HAP_CONNECTION);
    expect(spy.calls).toEqual([
      {
        deviceId: 'hdv_thermo',
        capabilityId: 'hcp_thermo',
        command: { kind: 'set_temperature', temperature: 21.5 },
      },
    ]);

    // Target outside owner limits is refused both via HAP client bounds and direct onSet check.
    await expect(targetTemp?.handleSetRequest(25, FAKE_HAP_CONNECTION)).rejects.toBe(
      HAP_STATUS.INVALID_VALUE_IN_REQUEST,
    );
    await expect(targetTemp?.handleSetRequest(25)).rejects.toBe(HAP_STATUS.INSUFFICIENT_PRIVILEGES);
    expect(spy.calls).toHaveLength(1);

    // Same-mode write is accepted as a no-op (for Siri / Apple Home combined writes); mode change is refused.
    await targetMode?.handleSetRequest(Characteristic.TargetHeatingCoolingState.HEAT, FAKE_HAP_CONNECTION);
    expect(spy.calls).toHaveLength(1);

    await expect(
      targetMode?.handleSetRequest(Characteristic.TargetHeatingCoolingState.OFF, FAKE_HAP_CONNECTION),
    ).rejects.toBe(HAP_STATUS.INSUFFICIENT_PRIVILEGES);
    expect(spy.calls).toHaveLength(1);

    // Opting into safe climate mode changes allows supported modes and still refuses unsupported ones (AUTO).
    bridge.updateExposure({ exposedDeviceIds: ['hdv_thermo'], allowClimateModeChanges: true });
    const updatedMode = bridge
      .bridgedAccessory('hdv_thermo')
      ?.getServiceById(Service.Thermostat, 'hcp_thermo')
      ?.getCharacteristic(Characteristic.TargetHeatingCoolingState);
    await updatedMode?.handleSetRequest(Characteristic.TargetHeatingCoolingState.COOL, FAKE_HAP_CONNECTION);
    expect(spy.calls).toHaveLength(2);
    expect(spy.calls[1]?.command).toEqual({ kind: 'set_climate_mode', mode: 'cool' });

    await expect(
      updatedMode?.handleSetRequest(Characteristic.TargetHeatingCoolingState.AUTO, FAKE_HAP_CONNECTION),
    ).rejects.toBe(HAP_STATUS.INVALID_VALUE_IN_REQUEST);

    await bridge.stop();
  });

  it('converts Fahrenheit thermostats to HAP Celsius and back to house Fahrenheit on act', async () => {
    const thermoF = makeDevice(
      'hdv_thermo_f',
      'Hallway thermostat',
      [
        makeCap('hdv_thermo_f', 'hcp_thermo_f', 'climate', {
          meta: { min: 50, max: 85, step: 1, unit: '°F', hvacModes: ['heat'] },
          state: { temperature: 68, targetTemp: 70, hvacMode: 'heat', hvacAction: 'idle' },
          temperatureUnit: 'F',
        }),
      ],
      {
        roomId: ROOM_HALL.id,
        climateLimits: { minTemp: 62, maxTemp: 72, unit: 'F' },
      },
    );

    const spy = createActSpy();
    const bridge = createHomeKitBridge({
      initialHouse: createHouseSnapshot([thermoF], { temperatureUnit: 'F', climateLimits: null }),
      act: spy.act,
      storage: createMemoryHomeKitStorage(),
      exposure: { exposedDeviceIds: ['hdv_thermo_f'] },
      port: 0,
      transport: createMemoryTransport(),
    });
    await bridge.start();

    const svc = bridge.bridgedAccessory('hdv_thermo_f')?.getServiceById(Service.Thermostat, 'hcp_thermo_f');
    expect(await svc?.getCharacteristic(Characteristic.CurrentTemperature).handleGetRequest()).toBe(20);
    expect(await svc?.getCharacteristic(Characteristic.TemperatureDisplayUnits).handleGetRequest()).toBe(
      Characteristic.TemperatureDisplayUnits.FAHRENHEIT,
    );

    // 20 °C -> 68 °F (within 62..72 °F)
    await svc?.getCharacteristic(Characteristic.TargetTemperature).handleSetRequest(20, FAKE_HAP_CONNECTION);
    expect(spy.calls).toEqual([
      {
        deviceId: 'hdv_thermo_f',
        capabilityId: 'hcp_thermo_f',
        command: { kind: 'set_temperature', temperature: 68 },
      },
    ]);

    // 25 °C (77 °F > 72 °F) is refused
    await expect(svc?.getCharacteristic(Characteristic.TargetTemperature).handleSetRequest(25)).rejects.toBe(
      HAP_STATUS.INSUFFICIENT_PRIVILEGES,
    );
    expect(spy.calls).toHaveLength(1);

    await bridge.stop();
  });

  it('maps temperature, humidity, light, contact, motion, occupancy, leak, smoke and CO sensors', async () => {
    const sensorPod = makeDevice('hdv_sensors', 'Multi sensor', [
      makeCap('hdv_sensors', 'hcp_temp', 'sensor', {
        meta: { deviceClass: 'temperature', unit: '°C' },
        state: { value: 21.4, temperature: 21.4 },
      }),
      makeCap('hdv_sensors', 'hcp_hum', 'sensor', {
        meta: { deviceClass: 'humidity', unit: '%' },
        state: { value: 52 },
      }),
      makeCap('hdv_sensors', 'hcp_lux', 'sensor', {
        meta: { deviceClass: 'illuminance', unit: 'lx' },
        state: { value: 0 },
      }),
      makeCap('hdv_sensors', 'hcp_win_contact', 'binary', {
        meta: { deviceClass: 'window' },
        state: { contactOpen: false, on: false },
      }),
      makeCap('hdv_sensors', 'hcp_motion', 'binary', {
        meta: { deviceClass: 'motion' },
        state: { on: true },
      }),
      makeCap('hdv_sensors', 'hcp_occ', 'binary', {
        meta: { deviceClass: 'occupancy' },
        state: { on: false },
      }),
      makeCap('hdv_sensors', 'hcp_leak', 'binary', {
        meta: { deviceClass: 'moisture' },
        state: { on: false },
      }),
      makeCap('hdv_sensors', 'hcp_smoke', 'binary', {
        meta: { deviceClass: 'smoke' },
        state: { on: false },
      }),
      makeCap('hdv_sensors', 'hcp_co_bin', 'binary', {
        meta: { deviceClass: 'carbon_monoxide' },
        state: { on: false },
      }),
      makeCap('hdv_sensors', 'hcp_co_ppm', 'sensor', {
        meta: { deviceClass: 'carbon_monoxide', unit: 'ppm' },
        state: { value: 12 },
      }),
    ]);

    const bridge = createHomeKitBridge({
      initialHouse: createHouseSnapshot([sensorPod]),
      act: createActSpy().act,
      storage: createMemoryHomeKitStorage(),
      exposure: { exposedDeviceIds: ['hdv_sensors'] },
      port: 0,
      transport: createMemoryTransport(),
    });
    await bridge.start();

    const acc = bridge.bridgedAccessory('hdv_sensors');
    expect(
      await acc
        ?.getServiceById(Service.TemperatureSensor, 'hcp_temp')
        ?.getCharacteristic(Characteristic.CurrentTemperature)
        .handleGetRequest(),
    ).toBeCloseTo(21.4, 5);
    expect(
      await acc
        ?.getServiceById(Service.HumiditySensor, 'hcp_hum')
        ?.getCharacteristic(Characteristic.CurrentRelativeHumidity)
        .handleGetRequest(),
    ).toBe(52);
    // 0 lux clamps to HAP's 0.0001 minimum
    expect(
      await acc
        ?.getServiceById(Service.LightSensor, 'hcp_lux')
        ?.getCharacteristic(Characteristic.CurrentAmbientLightLevel)
        .handleGetRequest(),
    ).toBe(0.0001);
    expect(
      await acc
        ?.getServiceById(Service.ContactSensor, 'hcp_win_contact')
        ?.getCharacteristic(Characteristic.ContactSensorState)
        .handleGetRequest(),
    ).toBe(Characteristic.ContactSensorState.CONTACT_DETECTED);
    expect(
      await acc
        ?.getServiceById(Service.MotionSensor, 'hcp_motion')
        ?.getCharacteristic(Characteristic.MotionDetected)
        .handleGetRequest(),
    ).toBe(true);
    expect(
      await acc
        ?.getServiceById(Service.OccupancySensor, 'hcp_occ')
        ?.getCharacteristic(Characteristic.OccupancyDetected)
        .handleGetRequest(),
    ).toBe(Characteristic.OccupancyDetected.OCCUPANCY_NOT_DETECTED);
    expect(
      await acc
        ?.getServiceById(Service.LeakSensor, 'hcp_leak')
        ?.getCharacteristic(Characteristic.LeakDetected)
        .handleGetRequest(),
    ).toBe(Characteristic.LeakDetected.LEAK_NOT_DETECTED);
    expect(
      await acc
        ?.getServiceById(Service.SmokeSensor, 'hcp_smoke')
        ?.getCharacteristic(Characteristic.SmokeDetected)
        .handleGetRequest(),
    ).toBe(Characteristic.SmokeDetected.SMOKE_NOT_DETECTED);
    expect(
      await acc
        ?.getServiceById(Service.CarbonMonoxideSensor, 'hcp_co_bin')
        ?.getCharacteristic(Characteristic.CarbonMonoxideDetected)
        .handleGetRequest(),
    ).toBe(Characteristic.CarbonMonoxideDetected.CO_LEVELS_NORMAL);
    expect(
      await acc
        ?.getServiceById(Service.CarbonMonoxideSensor, 'hcp_co_ppm')
        ?.getCharacteristic(Characteristic.CarbonMonoxideLevel)
        .handleGetRequest(),
    ).toBe(12);

    // Live alerts propagate into every safety sensor
    bridge.applyStateChange('hdv_sensors', 'hcp_win_contact', makeState({ contactOpen: true, on: true }));
    bridge.applyStateChange('hdv_sensors', 'hcp_leak', makeState({ on: true }));
    bridge.applyStateChange('hdv_sensors', 'hcp_smoke', makeState({ on: true }));
    bridge.applyStateChange('hdv_sensors', 'hcp_co_bin', makeState({ on: true }));
    bridge.applyStateChange('hdv_sensors', 'hcp_co_ppm', makeState({ value: 65 }));

    expect(
      acc
        ?.getServiceById(Service.ContactSensor, 'hcp_win_contact')
        ?.getCharacteristic(Characteristic.ContactSensorState).value,
    ).toBe(Characteristic.ContactSensorState.CONTACT_NOT_DETECTED);
    expect(
      acc?.getServiceById(Service.LeakSensor, 'hcp_leak')?.getCharacteristic(Characteristic.LeakDetected)
        .value,
    ).toBe(Characteristic.LeakDetected.LEAK_DETECTED);
    expect(
      acc?.getServiceById(Service.SmokeSensor, 'hcp_smoke')?.getCharacteristic(Characteristic.SmokeDetected)
        .value,
    ).toBe(Characteristic.SmokeDetected.SMOKE_DETECTED);
    expect(
      acc
        ?.getServiceById(Service.CarbonMonoxideSensor, 'hcp_co_bin')
        ?.getCharacteristic(Characteristic.CarbonMonoxideDetected).value,
    ).toBe(Characteristic.CarbonMonoxideDetected.CO_LEVELS_ABNORMAL);
    expect(
      acc
        ?.getServiceById(Service.CarbonMonoxideSensor, 'hcp_co_ppm')
        ?.getCharacteristic(Characteristic.CarbonMonoxideDetected).value,
    ).toBe(Characteristic.CarbonMonoxideDetected.CO_LEVELS_ABNORMAL);

    await bridge.stop();
  });

  it('maps buttons as stateless programmable switches with ServiceLabel and ignores startup timestamps', async () => {
    const dimmer = makeDevice('hdv_dimmer', 'Wall dimmer', [
      makeCap('hdv_dimmer', 'hcp_btn1', 'button', {
        name: 'Top button',
        seenWith: 'owner',
        actedWith: 'owner',
        meta: { needsClass: true },
        state: { lastPressedAt: '2026-09-23T08:00:00.000Z' },
      }),
      makeCap('hdv_dimmer', 'hcp_btn2', 'button', {
        name: 'Bottom button',
        seenWith: 'see',
        actedWith: 'use',
        state: { lastPressedAt: null },
      }),
      // Home Assistant number setting mapped to kind 'button' must stay out.
      makeCap('hdv_dimmer', 'hcp_setting', 'button', {
        name: 'LED timeout',
        seenWith: 'owner',
        actedWith: 'owner',
        meta: { haDomain: 'number' },
      }),
    ]);

    const bus = createPushBus();
    const bridge = createHomeKitBridge({
      initialHouse: createHouseSnapshot([dimmer]),
      events: bus,
      act: createActSpy().act,
      storage: createMemoryHomeKitStorage(),
      exposure: { exposedDeviceIds: ['hdv_dimmer'] },
      port: 0,
      transport: createMemoryTransport(),
    });
    await bridge.start();

    const acc = bridge.bridgedAccessory('hdv_dimmer');
    expect(acc?.getService(Service.ServiceLabel)).toBeDefined();
    expect(acc?.getServiceById(Service.StatelessProgrammableSwitch, 'hcp_setting')).toBeUndefined();

    const btn1 = acc?.getServiceById(Service.StatelessProgrammableSwitch, 'hcp_btn1');
    const btn2 = acc?.getServiceById(Service.StatelessProgrammableSwitch, 'hcp_btn2');
    expect(btn1?.getCharacteristic(Characteristic.ServiceLabelIndex).value).toBe(1);
    expect(btn2?.getCharacteristic(Characteristic.ServiceLabelIndex).value).toBe(2);

    const events: (number | null)[] = [];
    btn1
      ?.getCharacteristic(Characteristic.ProgrammableSwitchEvent)
      .on('change', (change: CharacteristicChange) => {
        events.push(change.newValue as number | null);
      });

    // Duplicate of historical timestamp does not trigger a press.
    bus.emit({
      kind: 'state',
      deviceId: 'hdv_dimmer',
      capabilityId: 'hcp_btn1',
      state: makeState({ lastPressedAt: '2026-09-23T08:00:00.000Z' }),
    });
    expect(events).toEqual([]);

    // Explicit double & long press events and a newer lastPressedAt timestamp trigger HAP events.
    bus.emit({ kind: 'button', deviceId: 'hdv_dimmer', capabilityId: 'hcp_btn1', press: 'double', at: 1000 });
    bus.emit({ kind: 'button', deviceId: 'hdv_dimmer', capabilityId: 'hcp_btn1', press: 'long', at: 2000 });
    bus.emit({
      kind: 'state',
      deviceId: 'hdv_dimmer',
      capabilityId: 'hcp_btn1',
      state: makeState({ lastPressedAt: '2026-09-23T09:15:00.000Z' }),
    });

    expect(events).toEqual([
      Characteristic.ProgrammableSwitchEvent.DOUBLE_PRESS,
      Characteristic.ProgrammableSwitchEvent.LONG_PRESS,
      Characteristic.ProgrammableSwitchEvent.SINGLE_PRESS,
    ]);

    await bridge.stop();
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Doors, locks, garage doors, alarms and refusals
// ---------------------------------------------------------------------------------------------------------------

describe('homekit door, lock, garage and alarm rules', () => {
  it('excludes locks unless picked in doors, and refuses writes on a picked lock without a door action rule', async () => {
    const frontLock = makeDevice(
      'hdv_lock',
      'Front door lock',
      [
        makeCap('hdv_lock', 'hcp_lock', 'lock', {
          seenWith: 'doors',
          actedWith: 'doors',
          meta: { doorKind: 'lock' },
          state: { lockState: 'locked' },
        }),
      ],
      { roomId: ROOM_HALL.id, deviceClass: 'door' },
    );
    const codedLock = makeDevice(
      'hdv_coded_lock',
      'Back door keypad',
      [
        makeCap('hdv_coded_lock', 'hcp_coded_lock', 'lock', {
          seenWith: 'doors',
          actedWith: 'none',
          meta: { doorKind: 'lock', needsCode: true },
          state: { lockState: 'locked' },
        }),
      ],
      { roomId: ROOM_HALL.id, deviceClass: 'door' },
    );
    const pulseGate = makeDevice(
      'hdv_gate_pulse',
      'Poort relay',
      [
        makeCap('hdv_gate_pulse', 'hcp_gate_pulse', 'switch', {
          seenWith: 'doors',
          actedWith: 'doors',
          meta: { doorKind: 'pulse' },
          state: { on: false },
        }),
      ],
      { roomId: ROOM_HALL.id, deviceClass: 'door' },
    );

    const spy = createActSpy();
    const bridge = createHomeKitBridge({
      initialHouse: createHouseSnapshot([frontLock, codedLock, pulseGate]),
      act: spy.act,
      storage: createMemoryHomeKitStorage(),
      // Putting a lock in everyday exposedDeviceIds alone must NOT expose it.
      exposure: { exposedDeviceIds: ['hdv_lock', 'hdv_gate_pulse'] },
      port: 0,
      transport: createMemoryTransport(),
    });
    await bridge.start();
    expect(bridge.exposedDeviceIds()).toEqual([]);

    // Pick the lock explicitly WITHOUT setting actionPolicy -> defaults to read-only!
    bridge.updateExposure({
      exposedDeviceIds: [],
      doors: { exposedDeviceIds: ['hdv_lock', 'hdv_coded_lock', 'hdv_gate_pulse'] },
    });
    // Pulse gate stays excluded; locks are exposed read-only.
    expect(bridge.exposedDeviceIds()).toEqual(['hdv_lock', 'hdv_coded_lock']);

    const lockSvc = bridge.bridgedAccessory('hdv_lock')?.getServiceById(Service.LockMechanism, 'hcp_lock');
    expect(await lockSvc?.getCharacteristic(Characteristic.LockCurrentState).handleGetRequest()).toBe(
      Characteristic.LockCurrentState.SECURED,
    );

    // Attempting to unlock or lock a picked lock without a door rule is refused; act is NEVER called.
    await expect(
      lockSvc
        ?.getCharacteristic(Characteristic.LockTargetState)
        .handleSetRequest(Characteristic.LockTargetState.UNSECURED, FAKE_HAP_CONNECTION),
    ).rejects.toBe(HAP_STATUS.INSUFFICIENT_PRIVILEGES);
    await expect(
      lockSvc
        ?.getCharacteristic(Characteristic.LockTargetState)
        .handleSetRequest(Characteristic.LockTargetState.SECURED, FAKE_HAP_CONNECTION),
    ).rejects.toBe(HAP_STATUS.INSUFFICIENT_PRIVILEGES);
    expect(spy.calls).toEqual([]);

    // Under safe_only: locking calls act({ kind: 'door', command: 'lock' }); unlocking is still refused!
    bridge.updateExposure({
      exposedDeviceIds: [],
      doors: { exposedDeviceIds: ['hdv_lock', 'hdv_coded_lock'], actionPolicy: 'safe_only' },
    });
    const safeSvc = bridge.bridgedAccessory('hdv_lock')?.getServiceById(Service.LockMechanism, 'hcp_lock');
    await safeSvc
      ?.getCharacteristic(Characteristic.LockTargetState)
      .handleSetRequest(Characteristic.LockTargetState.SECURED, FAKE_HAP_CONNECTION);
    await expect(
      safeSvc
        ?.getCharacteristic(Characteristic.LockTargetState)
        .handleSetRequest(Characteristic.LockTargetState.UNSECURED, FAKE_HAP_CONNECTION),
    ).rejects.toBe(HAP_STATUS.INSUFFICIENT_PRIVILEGES);
    expect(spy.calls).toEqual([
      { deviceId: 'hdv_lock', capabilityId: 'hcp_lock', command: { kind: 'door', command: 'lock' } },
    ]);

    // Under allow_act: unlock goes through house.door, while a code-protected lock is STILL refused.
    bridge.updateExposure({
      exposedDeviceIds: [],
      doors: { exposedDeviceIds: ['hdv_lock', 'hdv_coded_lock'], actionPolicy: 'allow_act' },
    });
    const fullSvc = bridge.bridgedAccessory('hdv_lock')?.getServiceById(Service.LockMechanism, 'hcp_lock');
    await fullSvc
      ?.getCharacteristic(Characteristic.LockTargetState)
      .handleSetRequest(Characteristic.LockTargetState.UNSECURED, FAKE_HAP_CONNECTION);
    expect(spy.calls).toHaveLength(2);
    expect(spy.calls[1]).toEqual({
      deviceId: 'hdv_lock',
      capabilityId: 'hcp_lock',
      command: { kind: 'door', command: 'unlock' },
    });

    const codedSvc = bridge
      .bridgedAccessory('hdv_coded_lock')
      ?.getServiceById(Service.LockMechanism, 'hcp_coded_lock');
    await expect(
      codedSvc
        ?.getCharacteristic(Characteristic.LockTargetState)
        .handleSetRequest(Characteristic.LockTargetState.UNSECURED, FAKE_HAP_CONNECTION),
    ).rejects.toBe(HAP_STATUS.NOT_ALLOWED_IN_CURRENT_STATE);
    expect(spy.calls).toHaveLength(2);

    await bridge.stop();
  });

  it('enforces door rules on garage doors and alarms and propagates server house.door refusals', async () => {
    const garage = makeDevice(
      'hdv_garage',
      'Garage door',
      [
        makeCap('hdv_garage', 'hcp_garage', 'cover', {
          seenWith: 'doors',
          actedWith: 'doors',
          meta: { deviceClass: 'garage', doorKind: 'cover' },
          state: { coverState: 'closed' },
        }),
      ],
      { roomId: ROOM_HALL.id, deviceClass: 'door' },
    );
    const alarm = makeDevice(
      'hdv_alarm',
      'House alarm',
      [
        makeCap('hdv_alarm', 'hcp_alarm', 'alarm', {
          seenWith: 'doors',
          actedWith: 'doors',
          meta: { doorKind: 'alarm' },
          state: { alarmState: 'disarmed' },
        }),
      ],
      { roomId: ROOM_HALL.id, deviceClass: 'door' },
    );

    let refuseFromServer = false;
    const spy = createActSpy(() =>
      refuseFromServer ? { outcome: 'failed', errorCode: 'not_allowed' } : { outcome: 'done' },
    );
    const bridge = createHomeKitBridge({
      initialHouse: createHouseSnapshot([garage, alarm]),
      act: spy.act,
      storage: createMemoryHomeKitStorage(),
      exposure: {
        exposedDeviceIds: [],
        doors: { exposedDeviceIds: ['hdv_garage', 'hdv_alarm'], actionPolicy: 'safe_only' },
      },
      port: 0,
      transport: createMemoryTransport(),
    });
    await bridge.start();

    const garageSvc = bridge
      .bridgedAccessory('hdv_garage')
      ?.getServiceById(Service.GarageDoorOpener, 'hcp_garage');
    const alarmSvc = bridge
      .bridgedAccessory('hdv_alarm')
      ?.getServiceById(Service.SecuritySystem, 'hcp_alarm');

    // safe_only allows arming the alarm, refuses disarming and refuses moving the garage door.
    await alarmSvc
      ?.getCharacteristic(Characteristic.SecuritySystemTargetState)
      .handleSetRequest(Characteristic.SecuritySystemTargetState.AWAY_ARM, FAKE_HAP_CONNECTION);
    await expect(
      alarmSvc
        ?.getCharacteristic(Characteristic.SecuritySystemTargetState)
        .handleSetRequest(Characteristic.SecuritySystemTargetState.DISARM, FAKE_HAP_CONNECTION),
    ).rejects.toBe(HAP_STATUS.INSUFFICIENT_PRIVILEGES);
    await expect(
      garageSvc
        ?.getCharacteristic(Characteristic.TargetDoorState)
        .handleSetRequest(Characteristic.TargetDoorState.OPEN, FAKE_HAP_CONNECTION),
    ).rejects.toBe(HAP_STATUS.INSUFFICIENT_PRIVILEGES);
    expect(spy.calls).toEqual([
      { deviceId: 'hdv_alarm', capabilityId: 'hcp_alarm', command: { kind: 'door', command: 'arm_away' } },
    ]);

    // Under allow_act, a server-side house.door refusal propagates cleanly as INSUFFICIENT_PRIVILEGES.
    bridge.updateExposure({
      exposedDeviceIds: [],
      doors: { exposedDeviceIds: ['hdv_garage', 'hdv_alarm'], actionPolicy: 'allow_act' },
    });
    refuseFromServer = true;
    const garageOpenSvc = bridge
      .bridgedAccessory('hdv_garage')
      ?.getServiceById(Service.GarageDoorOpener, 'hcp_garage');
    await expect(
      garageOpenSvc
        ?.getCharacteristic(Characteristic.TargetDoorState)
        .handleSetRequest(Characteristic.TargetDoorState.OPEN, FAKE_HAP_CONNECTION),
    ).rejects.toBe(HAP_STATUS.INSUFFICIENT_PRIVILEGES);

    refuseFromServer = false;
    await garageOpenSvc
      ?.getCharacteristic(Characteristic.TargetDoorState)
      .handleSetRequest(Characteristic.TargetDoorState.OPEN, FAKE_HAP_CONNECTION);
    expect(spy.calls.at(-1)).toEqual({
      deviceId: 'hdv_garage',
      capabilityId: 'hcp_garage',
      command: { kind: 'door', command: 'open' },
    });

    await bridge.stop();
  });

  it('maps door covers to Service.Door and exposes door contacts only when picked in doors', async () => {
    const frontDoor = makeDevice(
      'hdv_door',
      'Side door',
      [
        makeCap('hdv_door', 'hcp_door_cov', 'cover', {
          seenWith: 'doors',
          actedWith: 'doors',
          meta: { deviceClass: 'door', doorKind: 'cover' },
          state: { coverState: 'closed', position: 0 },
        }),
        makeCap('hdv_door', 'hcp_door_cnt', 'binary', {
          seenWith: 'doors',
          actedWith: 'none',
          meta: { deviceClass: 'door', isContact: true },
          state: { contactOpen: true, on: true },
        }),
      ],
      { roomId: ROOM_HALL.id, deviceClass: 'door' },
    );

    const spy = createActSpy();
    const bridge = createHomeKitBridge({
      initialHouse: createHouseSnapshot([frontDoor]),
      act: spy.act,
      storage: createMemoryHomeKitStorage(),
      exposure: {
        exposedDeviceIds: [],
        doors: { exposedDeviceIds: ['hdv_door'], actionPolicy: 'read_only' },
      },
      port: 0,
      transport: createMemoryTransport(),
    });
    await bridge.start();

    const acc = bridge.bridgedAccessory('hdv_door');
    const doorSvc = acc?.getServiceById(Service.Door, 'hcp_door_cov');
    const contactSvc = acc?.getServiceById(Service.ContactSensor, 'hcp_door_cnt');
    expect(doorSvc).toBeDefined();
    expect(await contactSvc?.getCharacteristic(Characteristic.ContactSensorState).handleGetRequest()).toBe(
      Characteristic.ContactSensorState.CONTACT_NOT_DETECTED,
    );
    await expect(
      doorSvc?.getCharacteristic(Characteristic.TargetPosition).handleSetRequest(100, FAKE_HAP_CONNECTION),
    ).rejects.toBe(HAP_STATUS.INSUFFICIENT_PRIVILEGES);

    bridge.updateExposure({
      exposedDeviceIds: [],
      doors: { exposedDeviceIds: ['hdv_door'], actionPolicy: 'allow_act' },
    });
    const writableDoor = bridge.bridgedAccessory('hdv_door')?.getServiceById(Service.Door, 'hcp_door_cov');
    await writableDoor
      ?.getCharacteristic(Characteristic.TargetPosition)
      .handleSetRequest(100, FAKE_HAP_CONNECTION);
    await writableDoor
      ?.getCharacteristic(Characteristic.TargetPosition)
      .handleSetRequest(0, FAKE_HAP_CONNECTION);
    expect(spy.calls).toEqual([
      { deviceId: 'hdv_door', capabilityId: 'hcp_door_cov', command: { kind: 'door', command: 'open' } },
      { deviceId: 'hdv_door', capabilityId: 'hcp_door_cov', command: { kind: 'door', command: 'close' } },
    ]);

    await bridge.stop();
  });
});

// ---------------------------------------------------------------------------------------------------------------
// AsyncIterable stream, availability/stale handling
// ---------------------------------------------------------------------------------------------------------------

describe('homekit live streams and availability', () => {
  it('consumes an AsyncIterable stream, retains updates for later exposure and surfaces unavailable devices', async () => {
    const light = makeDevice('hdv_live', 'Corner lamp', [
      makeCap('hdv_live', 'hcp_live', 'light', { state: { on: false } }),
    ]);
    const hiddenFirst = makeDevice('hdv_later', 'Shelf light', [
      makeCap('hdv_later', 'hcp_later', 'light', { state: { on: false } }),
    ]);

    const queue: HomeKitHouseEvent[] = [];
    let wake: (() => void) | null = null;
    let closed = false;
    const push = (ev: HomeKitHouseEvent) => {
      queue.push(ev);
      wake?.();
      wake = null;
    };
    const stream: AsyncIterable<HomeKitHouseEvent> = {
      [Symbol.asyncIterator]() {
        return {
          async next() {
            while (queue.length === 0 && !closed) {
              await new Promise<void>((r) => {
                wake = r;
              });
            }
            const value = queue.shift();
            if (!value) return { done: true, value: undefined };
            return { done: false, value };
          },
          async return() {
            closed = true;
            wake?.();
            return { done: true, value: undefined };
          },
        };
      },
    };

    const spy = createActSpy();
    const bridge = createHomeKitBridge({
      initialHouse: createHouseSnapshot([light, hiddenFirst]),
      events: stream,
      act: spy.act,
      storage: createMemoryHomeKitStorage(),
      exposure: { exposedDeviceIds: ['hdv_live'] },
      port: 0,
      transport: createMemoryTransport(),
    });
    await bridge.start();

    const svc = bridge.bridgedAccessory('hdv_live')?.getServiceById(Service.Lightbulb, 'hcp_live');
    const changed = new Promise<boolean>((resolve) => {
      svc?.getCharacteristic(Characteristic.On).once('change', (c: CharacteristicChange) => {
        resolve(Boolean(c.newValue));
      });
    });

    // Send the unexposed device's update first so `await changed` proves both events were consumed in order.
    push({
      kind: 'state',
      deviceId: 'hdv_later',
      capabilityId: 'hcp_later',
      state: makeState({ on: true }),
    });
    push({
      kind: 'state',
      deviceId: 'hdv_live',
      capabilityId: 'hcp_live',
      state: makeState({ on: true }),
    });

    expect(await changed).toBe(true);

    // Exposing the second light later reflects the live state received while unexposed.
    bridge.updateExposure({ exposedDeviceIds: ['hdv_live', 'hdv_later'] });
    const laterSvc = bridge.bridgedAccessory('hdv_later')?.getServiceById(Service.Lightbulb, 'hcp_later');
    expect(await laterSvc?.getCharacteristic(Characteristic.On).handleGetRequest()).toBe(true);

    // Going unavailable fails both reads and writes with SERVICE_COMMUNICATION_FAILURE (no act call).
    bridge.applyStateChange('hdv_live', 'hcp_live', makeState({ available: false, stale: true, on: true }));
    await expect(svc?.getCharacteristic(Characteristic.On).handleGetRequest()).rejects.toBe(
      HAP_STATUS.SERVICE_COMMUNICATION_FAILURE,
    );
    await expect(
      svc?.getCharacteristic(Characteristic.On).handleSetRequest(false, FAKE_HAP_CONNECTION),
    ).rejects.toBe(HAP_STATUS.SERVICE_COMMUNICATION_FAILURE);
    expect(spy.calls).toEqual([]);

    // Recovering restores read/write immediately.
    bridge.applyStateChange('hdv_live', 'hcp_live', makeState({ available: true, stale: false, on: false }));
    expect(await svc?.getCharacteristic(Characteristic.On).handleGetRequest()).toBe(false);

    await bridge.stop();
    expect(closed).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Pairing data round-trip through injected storage, unpair, reset, rebind
// ---------------------------------------------------------------------------------------------------------------

describe('homekit pairing storage round-trip, unpair and reset', () => {
  it('persists identity, accessory keys, paired controllers and AID/IID cache through injected storage', async () => {
    const light = makeDevice('hdv_p1', 'Kitchen lamp', [
      makeCap('hdv_p1', 'hcp_p1', 'light', { state: { on: true } }),
    ]);

    const storage = createMemoryHomeKitStorage();
    const transport1 = createMemoryTransport();
    const bridge1 = createHomeKitBridge({
      initialHouse: createHouseSnapshot([light]),
      act: createActSpy().act,
      storage,
      exposure: { exposedDeviceIds: ['hdv_p1'] },
      port: 21501,
      bind: ['eth0'],
      transport: transport1,
    });

    const initialInfo = await bridge1.start();
    expect(isHapStorageRouterInstalled()).toBe(true);
    expect(initialInfo.paired).toBe(false);
    expect(initialInfo.setupUri).toBe(bridge1.hapBridge().setupURI());
    expect(transport1.lastTxt?.sf).toBe(1);
    expect(transport1.bind).toEqual(['eth0']);

    const aidBefore = bridge1.bridgedAccessory('hdv_p1')?.aid;
    expect(aidBefore).toBeGreaterThan(1);

    // Simulate Apple Home admin and user controllers pairing with the bridge.
    const adminKey = Buffer.alloc(32, 0xaa);
    const guestKey = Buffer.alloc(32, 0xbb);
    transport1.simulatePair(bridge1.hapBridge(), 'controller-admin-1', adminKey, true);
    transport1.simulatePair(bridge1.hapBridge(), 'controller-guest-1', guestKey, false);

    expect(transport1.lastTxt?.sf).toBe(0);
    expect(bridge1.pairingInfo().paired).toBe(true);
    expect(bridge1.pairingInfo().pairedControllers).toEqual([
      { id: 'controller-admin-1', isAdmin: true, publicKeyHex: adminKey.toString('hex') },
      { id: 'controller-guest-1', isAdmin: false, publicKeyHex: guestKey.toString('hex') },
    ]);

    // All pairing state lives in injected storage under logical keys (no disk files).
    const persisted = storage.snapshot();
    expect(Object.keys(persisted).sort()).toEqual([
      STORAGE_KEYS.accessoryInfo,
      STORAGE_KEYS.identifierCache,
      STORAGE_KEYS.identity,
    ]);
    const savedInfo = JSON.parse(persisted[STORAGE_KEYS.accessoryInfo] ?? '{}') as {
      signPk?: string;
      signSk?: string;
      pairedClients?: Record<string, string>;
    };
    expect(savedInfo.signPk).toMatch(/^[0-9a-f]{64}$/);
    expect(savedInfo.signSk).toMatch(/^[0-9a-f]{128}$/);
    expect(savedInfo.pairedClients?.['controller-admin-1']).toBe(adminKey.toString('hex'));

    await bridge1.stop();

    // Start a brand-new bridge instance against the SAME storage -> full round-trip preserved!
    const transport2 = createMemoryTransport();
    const bridge2 = createHomeKitBridge({
      initialHouse: createHouseSnapshot([light]),
      act: createActSpy().act,
      storage,
      exposure: { exposedDeviceIds: ['hdv_p1'] },
      port: 21501,
      transport: transport2,
    });
    const restoredInfo = await bridge2.start();
    expect(restoredInfo.username).toBe(initialInfo.username);
    expect(restoredInfo.pincode).toBe(initialInfo.pincode);
    expect(restoredInfo.setupId).toBe(initialInfo.setupId);
    expect(restoredInfo.setupUri).toBe(initialInfo.setupUri);
    expect(restoredInfo.paired).toBe(true);
    expect(restoredInfo.pairedControllers).toEqual([
      { id: 'controller-admin-1', isAdmin: true, publicKeyHex: adminKey.toString('hex') },
      { id: 'controller-guest-1', isAdmin: false, publicKeyHex: guestKey.toString('hex') },
    ]);
    expect(bridge2.bridgedAccessory('hdv_p1')?.aid).toBe(aidBefore);
    expect(transport2.lastTxt?.sf).toBe(0);

    // Rebinding after a network move keeps identity & pairings while updating bind interfaces.
    await bridge2.rebind(['wlan0']);
    expect(transport2.bind).toEqual(['wlan0']);
    expect(bridge2.pairingInfo().paired).toBe(true);

    // Moving a device off Home Assistant to a native integration preserves its HomeKit UUID and AID.
    const uuidBeforeMove = bridge2.bridgedAccessory('hdv_p1')?.UUID;
    const movedLight: HouseDevice = {
      ...light,
      source: { ...light.source, engine: 'homeassistant', sourceId: 'hsr_ha1' },
    };
    bridge2.updateHouse(createHouseSnapshot([movedLight]));
    expect(bridge2.bridgedAccessory('hdv_p1')?.UUID).toBe(uuidBeforeMove);
    expect(bridge2.bridgedAccessory('hdv_p1')?.aid).toBe(aidBefore);

    // Unpairing a non-admin controller leaves the admin controller paired.
    const afterGuestUnpair = await bridge2.unpair('controller-guest-1');
    expect(afterGuestUnpair.paired).toBe(true);
    expect(afterGuestUnpair.pairedControllers).toEqual([
      { id: 'controller-admin-1', isAdmin: true, publicKeyHex: adminKey.toString('hex') },
    ]);

    // Unpairing the only admin drops all controllers, bounces transport and advertises NOT_PAIRED,
    // while keeping the bridge's MAC, pincode and setup URI.
    const afterUnpair = await bridge2.unpair('controller-admin-1');
    expect(afterUnpair.paired).toBe(false);
    expect(afterUnpair.pairedControllers).toEqual([]);
    expect(afterUnpair.username).toBe(initialInfo.username);
    expect(afterUnpair.pincode).toBe(initialInfo.pincode);
    expect(transport2.lastTxt?.sf).toBe(1);
    expect(transport2.unpublishCount).toBeGreaterThanOrEqual(3);

    // Re-pair, test unpair() without arguments, then factory reset.
    transport2.simulatePair(bridge2.hapBridge(), 'controller-admin-2', adminKey, true);
    expect((await bridge2.unpair()).paired).toBe(false);

    transport2.simulatePair(bridge2.hapBridge(), 'controller-admin-3', adminKey, true);
    expect(bridge2.pairingInfo().paired).toBe(true);

    const afterReset = await bridge2.reset();
    expect(afterReset.paired).toBe(false);
    expect(afterReset.pairedControllers).toEqual([]);
    expect(afterReset.username).not.toBe(initialInfo.username);
    expect(afterReset.setupUri).toBe(bridge2.hapBridge().setupURI());
    expect(transport2.published).toBe(true);
    expect(transport2.lastTxt?.sf).toBe(1);

    // HAP /accessories serialization succeeds with valid AIDs/IIDs and zero disk persist directory.
    const toHap = (
      bridge2.hapBridge() as unknown as {
        toHAP(conn: HAPConnection, contactGetHandlers: boolean): Promise<{ aid: number }[]>;
      }
    ).toHAP.bind(bridge2.hapBridge());
    const hapPayload = await toHap(FAKE_HAP_CONNECTION, false);
    expect(hapPayload).toHaveLength(2);
    expect(hapPayload[0]?.aid).toBe(1);
    expect(hapPayload[1]?.aid).toBeGreaterThan(1);
    expect(existsSync('persist')).toBe(false);

    await bridge2.stop();
  });

  it('isolates concurrent bridges using separate injected stores and recovers from corrupt identity JSON', async () => {
    const devA = makeDevice('hdv_a', 'Lamp A', [makeCap('hdv_a', 'hcp_a', 'light', { state: { on: true } })]);
    const devB = makeDevice('hdv_b', 'Lamp B', [
      makeCap('hdv_b', 'hcp_b', 'light', { state: { on: false } }),
    ]);

    const storeA = createMemoryHomeKitStorage({ [STORAGE_KEYS.identity]: '{not valid json' });
    const storeB = createMemoryHomeKitStorage();
    const tA = createMemoryTransport();
    const tB = createMemoryTransport();

    const bridgeA = createHomeKitBridge({
      initialHouse: createHouseSnapshot([devA]),
      act: createActSpy().act,
      storage: storeA,
      exposure: { exposedDeviceIds: ['hdv_a'] },
      port: 21510,
      transport: tA,
    });
    const bridgeB = createHomeKitBridge({
      initialHouse: createHouseSnapshot([devB]),
      act: createActSpy().act,
      storage: storeB,
      exposure: { exposedDeviceIds: ['hdv_b'] },
      port: 21511,
      transport: tB,
    });

    const infoA = await bridgeA.start();
    const infoB = await bridgeB.start();
    expect(infoA.username).not.toBe(infoB.username);

    tA.simulatePair(bridgeA.hapBridge(), 'controller-a', Buffer.alloc(32, 0x11), true);
    expect(bridgeA.pairingInfo().paired).toBe(true);
    expect(bridgeB.pairingInfo().paired).toBe(false);

    await bridgeA.stop();
    await bridgeB.stop();
  });
});
