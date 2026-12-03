// Builds and updates bridged `hap-nodejs` Accessories from Whombat's `HouseDevice` model.
import type {
  HouseActionCommand,
  HouseCapability,
  HouseCapabilityId,
  HouseCapabilityState,
  HouseClimateLimits,
  HouseDevice,
  HouseTempUnit,
} from '@whombat/core';
import { Accessory, type Categories, Characteristic, HapStatusError, Service, uuid } from 'hap-nodejs';
import { buttonPressToHapEvent, formatAccessoryName } from './convert.js';
import {
  isCapabilityExposed,
  type MappedServiceKind,
  mapActionErrorToHapStatus,
  mapCapabilityToServiceKind,
} from './policy.js';
import {
  asBool,
  attachEverydayCoverService,
  attachFanService,
  attachLightService,
  attachThermostatService,
  type CapabilityUpdater,
  type MutableDeviceRef,
} from './services-controls.js';
import {
  attachAlarmService,
  attachDoorCoverService,
  attachLockService,
  attachSensorService,
} from './services-sensors.js';
import {
  HAP_CATEGORIES,
  HAP_STATUS,
  HOMEKIT_MAX_SERVICES_PER_ACCESSORY,
  type HomeKitActFn,
  type HomeKitButtonPressKind,
  type HomeKitExposureConfig,
} from './types.js';

export interface BridgedDeviceContext extends MutableDeviceRef {
  act: HomeKitActFn;
}

export interface BridgedDeviceHandle {
  readonly deviceId: HouseDevice['id'];
  readonly accessory: Accessory;
  readonly signature: string;
  applyState(capabilityId: HouseCapabilityId, state: HouseCapabilityState): void;
  emitButton(capabilityId: HouseCapabilityId, press: HomeKitButtonPressKind, at?: number): void;
  updateContext(next: MutableDeviceRef): void;
  findService(capabilityId: HouseCapabilityId): Service | undefined;
}

const SERVICE_KIND_TO_CATEGORY: Readonly<Record<MappedServiceKind, Categories>> = {
  light: HAP_CATEGORIES.LIGHTBULB,
  outlet: HAP_CATEGORIES.OUTLET,
  switch: HAP_CATEGORIES.SWITCH,
  fan: HAP_CATEGORIES.FAN,
  window_covering: HAP_CATEGORIES.WINDOW_COVERING,
  window: HAP_CATEGORIES.WINDOW,
  door_cover: HAP_CATEGORIES.DOOR,
  garage_door: HAP_CATEGORIES.GARAGE_DOOR_OPENER,
  thermostat: HAP_CATEGORIES.THERMOSTAT,
  lock: HAP_CATEGORIES.DOOR_LOCK,
  alarm: HAP_CATEGORIES.SECURITY_SYSTEM,
  button: HAP_CATEGORIES.PROGRAMMABLE_SWITCH,
  temperature: HAP_CATEGORIES.SENSOR,
  humidity: HAP_CATEGORIES.SENSOR,
  light_sensor: HAP_CATEGORIES.SENSOR,
  contact: HAP_CATEGORIES.SENSOR,
  motion: HAP_CATEGORIES.SENSOR,
  occupancy: HAP_CATEGORIES.SENSOR,
  leak: HAP_CATEGORIES.SENSOR,
  smoke: HAP_CATEGORIES.SENSOR,
  co_binary: HAP_CATEGORIES.SENSOR,
  co_level: HAP_CATEGORIES.SENSOR,
};

/** Derives a stable HomeKit accessory UUID from a Whombat device id. */
export function accessoryUuidForDevice(deviceId: string): string {
  return uuid.generate(`whombat:house:device:${deviceId}`);
}

/** Computes a structural signature for a device so unchanged devices update in place without HAP churn. */
export function computeDeviceSignature(
  device: HouseDevice,
  roomName: string | null,
  houseTempUnit: HouseTempUnit,
  houseClimateLimits: HouseClimateLimits | null,
  exposure: HomeKitExposureConfig,
): string | null {
  const exposedCaps: { id: string; mapped: MappedServiceKind; meta: unknown }[] = [];
  for (const cap of device.capabilities) {
    if (!isCapabilityExposed(device, cap, exposure)) continue;
    const mapped = mapCapabilityToServiceKind(device, cap);
    if (!mapped) continue;
    exposedCaps.push({
      id: cap.id,
      mapped,
      meta: {
        deviceClass: cap.meta.deviceClass,
        unit: cap.meta.unit,
        min: cap.meta.min,
        max: cap.meta.max,
        step: cap.meta.step,
        supportsBrightness: cap.meta.supportsBrightness,
        supportsColorTemp: cap.meta.supportsColorTemp,
        supportsColor: cap.meta.supportsColor,
        minColorTempK: cap.meta.minColorTempK,
        maxColorTempK: cap.meta.maxColorTempK,
        supportsPosition: cap.meta.supportsPosition,
        supportsTilt: cap.meta.supportsTilt,
        supportsStop: cap.meta.supportsStop,
        hvacModes: cap.meta.hvacModes,
        needsCode: cap.meta.needsCode,
        doorKind: cap.meta.doorKind,
        readOnly: cap.readOnly,
        modeActedWith: cap.modeActedWith,
      },
    });
    if (exposedCaps.length >= HOMEKIT_MAX_SERVICES_PER_ACCESSORY) break;
  }
  if (exposedCaps.length === 0) return null;

  return JSON.stringify({
    name: formatAccessoryName(device.name, roomName),
    houseTempUnit,
    deviceLimits: device.climateLimits,
    houseLimits: houseClimateLimits,
    doorPolicy: exposure.doors?.actionPolicy ?? 'read_only',
    inDoors: exposure.doors?.exposedDeviceIds.includes(device.id) ?? false,
    allowClimateModeChanges: Boolean(exposure.allowClimateModeChanges),
    caps: exposedCaps,
  });
}

/**
 * Builds one bridged `hap-nodejs` Accessory for an exposed Whombat device, or returns `null` when the
 * device has no exposed mapped capabilities.
 */
export function buildBridgedDevice(initialCtx: BridgedDeviceContext): BridgedDeviceHandle | null {
  const signature = computeDeviceSignature(
    initialCtx.device,
    initialCtx.roomName,
    initialCtx.houseTempUnit,
    initialCtx.houseClimateLimits,
    initialCtx.exposure,
  );
  if (!signature) return null;

  const ctx: BridgedDeviceContext = {
    device: initialCtx.device,
    roomName: initialCtx.roomName,
    houseTempUnit: initialCtx.houseTempUnit,
    houseClimateLimits: initialCtx.houseClimateLimits,
    exposure: initialCtx.exposure,
    act: initialCtx.act,
  };

  const exposedEntries: { cap: HouseCapability; kind: MappedServiceKind }[] = [];
  for (const cap of ctx.device.capabilities) {
    if (!isCapabilityExposed(ctx.device, cap, ctx.exposure)) continue;
    const kind = mapCapabilityToServiceKind(ctx.device, cap);
    if (!kind) continue;
    exposedEntries.push({ cap, kind });
    if (exposedEntries.length >= HOMEKIT_MAX_SERVICES_PER_ACCESSORY) break;
  }
  if (exposedEntries.length === 0) return null;

  const displayName = formatAccessoryName(ctx.device.name, ctx.roomName);
  const accessory = new Accessory(displayName, accessoryUuidForDevice(ctx.device.id));
  const primaryEntry = exposedEntries[0];
  accessory.category = primaryEntry ? SERVICE_KIND_TO_CATEGORY[primaryEntry.kind] : HAP_CATEGORIES.OTHER;

  const infoService = accessory.getService(Service.AccessoryInformation);
  if (infoService) {
    infoService
      .setCharacteristic(Characteristic.Manufacturer, 'Whombat')
      .setCharacteristic(Characteristic.Model, primaryEntry ? primaryEntry.kind : 'device')
      .setCharacteristic(Characteristic.SerialNumber, ctx.device.id)
      .setCharacteristic(Characteristic.FirmwareRevision, '1.0.0')
      .setCharacteristic(Characteristic.Name, displayName);
  }

  const stateByCap = new Map<HouseCapabilityId, HouseCapabilityState>();
  const capById = new Map<HouseCapabilityId, HouseCapability>();
  for (const cap of ctx.device.capabilities) {
    const initialAvailable = ctx.device.available && cap.available && cap.state.available;
    const initialStale = ctx.device.stale || cap.state.stale;
    stateByCap.set(cap.id, { ...cap.state, available: initialAvailable, stale: initialStale });
    capById.set(cap.id, cap);
  }

  const getState = (capId: HouseCapabilityId): HouseCapabilityState =>
    stateByCap.get(capId) ?? { available: false, stale: true, lastChanged: null };

  const getCap = (capId: HouseCapabilityId): HouseCapability => {
    const found = capById.get(capId);
    if (!found) throw new HapStatusError(HAP_STATUS.RESOURCE_DOES_NOT_EXIST);
    return found;
  };

  const assertAvailable = (capId: HouseCapabilityId): HouseCapabilityState => {
    const state = getState(capId);
    if (!state.available || state.stale) {
      throw new HapStatusError(HAP_STATUS.SERVICE_COMMUNICATION_FAILURE);
    }
    return state;
  };

  const assertWritable = (capId: HouseCapabilityId): HouseCapability => {
    assertAvailable(capId);
    const cap = getCap(capId);
    if (cap.readOnly) {
      throw new HapStatusError(HAP_STATUS.READ_ONLY_CHARACTERISTIC);
    }
    return cap;
  };

  const executeAct = async (capId: HouseCapabilityId, command: HouseActionCommand): Promise<void> => {
    let outcome: Awaited<ReturnType<HomeKitActFn>>;
    try {
      outcome = await ctx.act(ctx.device.id, capId, command);
    } catch {
      throw new HapStatusError(HAP_STATUS.SERVICE_COMMUNICATION_FAILURE);
    }
    if (outcome.outcome !== 'done') {
      const code = outcome.errorCode ?? (outcome.outcome === 'not_confirmed' ? 'not_confirmed' : 'failed');
      throw new HapStatusError(mapActionErrorToHapStatus(code));
    }
  };

  const devicePowerWatts = (): number | null => {
    for (const cap of ctx.device.capabilities) {
      if (cap.kind !== 'energy') continue;
      const st = getState(cap.id);
      if (typeof st.powerW === 'number' && Number.isFinite(st.powerW)) return st.powerW;
    }
    return null;
  };

  const buttonEntries = exposedEntries.filter((e) => e.kind === 'button');
  const needsServiceLabel = buttonEntries.length > 1;
  if (needsServiceLabel) {
    const labelService = accessory.addService(Service.ServiceLabel, displayName, 'service-label');
    labelService.setCharacteristic(
      Characteristic.ServiceLabelNamespace,
      Characteristic.ServiceLabelNamespace.ARABIC_NUMERALS,
    );
  }
  let nextButtonIndex = 1;

  const updaters = new Map<HouseCapabilityId, CapabilityUpdater>();
  const outletInUseHooks: (() => void)[] = [];

  for (const { cap, kind } of exposedEntries) {
    const serviceName = exposedEntries.length === 1 ? displayName : cap.name.slice(0, 64);

    switch (kind) {
      case 'light':
        updaters.set(
          cap.id,
          attachLightService(
            accessory,
            cap,
            serviceName,
            () => getState(cap.id),
            () => assertAvailable(cap.id),
            () => assertWritable(cap.id),
            (cmd) => executeAct(cap.id, cmd),
          ),
        );
        break;

      case 'switch': {
        const service = accessory.addService(Service.Switch, serviceName, cap.id);
        const onChar = service.getCharacteristic(Characteristic.On);
        onChar.updateValue(Boolean(getState(cap.id).on));
        onChar
          .onGet(() => Boolean(assertAvailable(cap.id).on))
          .onSet(async (val) => {
            assertWritable(cap.id);
            await executeAct(cap.id, { kind: asBool(val) ? 'turn_on' : 'turn_off' });
          });
        updaters.set(cap.id, {
          service,
          kind,
          applyState(st) {
            if (typeof st.on === 'boolean') onChar.updateValue(st.on);
          },
        });
        break;
      }

      case 'outlet': {
        const service = accessory.addService(Service.Outlet, serviceName, cap.id);
        const onChar = service.getCharacteristic(Characteristic.On);
        const inUseChar = service.getCharacteristic(Characteristic.OutletInUse);
        const computeInUse = (): boolean => {
          const watts = devicePowerWatts();
          if (watts !== null) return watts > 1;
          return Boolean(getState(cap.id).on);
        };
        onChar.updateValue(Boolean(getState(cap.id).on));
        inUseChar.updateValue(computeInUse());
        onChar
          .onGet(() => Boolean(assertAvailable(cap.id).on))
          .onSet(async (val) => {
            assertWritable(cap.id);
            await executeAct(cap.id, { kind: asBool(val) ? 'turn_on' : 'turn_off' });
          });
        inUseChar.onGet(() => {
          assertAvailable(cap.id);
          return computeInUse();
        });
        outletInUseHooks.push(() => inUseChar.updateValue(computeInUse()));
        updaters.set(cap.id, {
          service,
          kind,
          applyState(st) {
            if (typeof st.on === 'boolean') onChar.updateValue(st.on);
            inUseChar.updateValue(computeInUse());
          },
        });
        break;
      }

      case 'fan':
        updaters.set(
          cap.id,
          attachFanService(
            accessory,
            cap,
            serviceName,
            () => getState(cap.id),
            () => assertAvailable(cap.id),
            () => assertWritable(cap.id),
            (cmd) => executeAct(cap.id, cmd),
          ),
        );
        break;

      case 'window_covering':
      case 'window':
        updaters.set(
          cap.id,
          attachEverydayCoverService(
            accessory,
            cap,
            kind,
            serviceName,
            () => getState(cap.id),
            () => assertAvailable(cap.id),
            () => assertWritable(cap.id),
            (cmd) => executeAct(cap.id, cmd),
          ),
        );
        break;

      case 'garage_door':
      case 'door_cover':
        updaters.set(
          cap.id,
          attachDoorCoverService(
            accessory,
            cap,
            kind,
            serviceName,
            ctx,
            () => getCap(cap.id),
            () => getState(cap.id),
            () => assertAvailable(cap.id),
            (cmd) => executeAct(cap.id, cmd),
          ),
        );
        break;

      case 'thermostat':
        updaters.set(
          cap.id,
          attachThermostatService(
            accessory,
            cap,
            serviceName,
            ctx,
            () => getCap(cap.id),
            () => getState(cap.id),
            () => assertAvailable(cap.id),
            (cmd) => executeAct(cap.id, cmd),
          ),
        );
        break;

      case 'lock':
        updaters.set(
          cap.id,
          attachLockService(
            accessory,
            cap,
            serviceName,
            ctx,
            () => getCap(cap.id),
            () => getState(cap.id),
            () => assertAvailable(cap.id),
            (cmd) => executeAct(cap.id, cmd),
          ),
        );
        break;

      case 'alarm':
        updaters.set(
          cap.id,
          attachAlarmService(
            accessory,
            cap,
            serviceName,
            ctx,
            () => getCap(cap.id),
            () => getState(cap.id),
            () => assertAvailable(cap.id),
            (cmd) => executeAct(cap.id, cmd),
          ),
        );
        break;

      case 'button': {
        const service = accessory.addService(Service.StatelessProgrammableSwitch, serviceName, cap.id);
        const eventChar = service.getCharacteristic(Characteristic.ProgrammableSwitchEvent);
        if (needsServiceLabel) {
          service.setCharacteristic(Characteristic.ServiceLabelIndex, nextButtonIndex);
          nextButtonIndex += 1;
        }
        // Record initial timestamp as baseline so startup never emits a stale historical button press.
        let lastSeenPressAt = getState(cap.id).lastPressedAt ?? null;
        updaters.set(cap.id, {
          service,
          kind,
          applyState(st) {
            if (st.lastPressedAt && st.lastPressedAt !== lastSeenPressAt) {
              lastSeenPressAt = st.lastPressedAt;
              eventChar.updateValue(buttonPressToHapEvent('single'));
            }
          },
          emitButton(press, at) {
            if (at !== undefined) {
              lastSeenPressAt = new Date(at).toISOString();
            }
            eventChar.updateValue(buttonPressToHapEvent(press));
          },
        });
        break;
      }

      case 'temperature':
      case 'humidity':
      case 'light_sensor':
      case 'contact':
      case 'motion':
      case 'occupancy':
      case 'leak':
      case 'smoke':
      case 'co_binary':
      case 'co_level':
        updaters.set(
          cap.id,
          attachSensorService(
            accessory,
            cap,
            kind,
            serviceName,
            ctx,
            () => getCap(cap.id),
            () => getState(cap.id),
            () => assertAvailable(cap.id),
          ),
        );
        break;
    }
  }

  return {
    deviceId: ctx.device.id,
    accessory,
    signature,
    applyState(capabilityId, state) {
      stateByCap.set(capabilityId, { ...state });
      const updater = updaters.get(capabilityId);
      if (updater) {
        updater.applyState(state);
      }
      // Power changes on an outlet device can flip `OutletInUse`.
      const cap = capById.get(capabilityId);
      if (cap?.kind === 'energy') {
        for (const hook of outletInUseHooks) hook();
      }
    },
    emitButton(capabilityId, press, at) {
      const updater = updaters.get(capabilityId);
      updater?.emitButton?.(press, at);
    },
    updateContext(next) {
      ctx.device = next.device;
      ctx.roomName = next.roomName;
      ctx.houseTempUnit = next.houseTempUnit;
      ctx.houseClimateLimits = next.houseClimateLimits;
      ctx.exposure = next.exposure;
      for (const cap of next.device.capabilities) {
        capById.set(cap.id, cap);
        const merged: HouseCapabilityState = {
          ...cap.state,
          available: next.device.available && cap.available && cap.state.available,
          stale: next.device.stale || cap.state.stale,
        };
        stateByCap.set(cap.id, merged);
        updaters.get(cap.id)?.applyState(merged);
      }
      for (const hook of outletInUseHooks) hook();
    },
    findService(capabilityId) {
      return updaters.get(capabilityId)?.service;
    },
  };
}
