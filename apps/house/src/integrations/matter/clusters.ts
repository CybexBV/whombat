// Pure Matter node-to-Whombat device & capability mapper (`mapNodeToDevices`). Re-exports shared model types,
// state projection (`state.ts`), and action planning (`actions.ts`).
import type { HouseCapabilityState } from '@whombat/core';
import type { NativeCapability, NativeDevice } from '../integration.js';
import { miredsToKelvin } from './color.js';
import {
  bindingId,
  type CapabilityDriver,
  CONCENTRATION_UNITS,
  type MappedCapabilityBinding,
  type MappedNodeResult,
  type MatterClusterSnapshot,
  type MatterEndpointSnapshot,
  type MatterNodeSnapshot,
  num,
  str,
} from './model.js';
import { buildCapabilityState } from './state.js';

export { classifyActionError, planMatterAction } from './actions.js';
export {
  bindingId,
  type CapabilityDriver,
  type MappedCapabilityBinding,
  type MappedNodeResult,
  type MatterClusterSnapshot,
  type MatterEndpointSnapshot,
  type MatterNodeSnapshot,
  type MatterOperation,
  type PlanActionResult,
} from './model.js';
export { buildCapabilityState, mapSwitchEvent } from './state.js';

// Matter Device Type IDs (Matter Device Library §2–§12).
const DT_BRIDGED_NODE = 0x0013;
const DT_CONTACT_SENSOR = 0x0015;
const DT_WATER_FREEZE_DETECTOR = 0x0041;
const DT_WATER_VALVE = 0x0042;
const DT_WATER_LEAK_DETECTOR = 0x0043;
const DT_RAIN_SENSOR = 0x0044;
const DT_IRRIGATION_SYSTEM = 0x0040;
const DT_ON_OFF_LIGHT = 0x0100;
const DT_DIMMABLE_LIGHT = 0x0101;
const DT_ON_OFF_PLUG = 0x010a;
const DT_DIMMABLE_PLUG = 0x010b;
const DT_COLOR_TEMP_LIGHT = 0x010c;
const DT_EXTENDED_COLOR_LIGHT = 0x010d;
const DT_MOUNTED_DIMMABLE = 0x0110;

const LIGHT_DEVICE_TYPES = new Set([
  DT_ON_OFF_LIGHT,
  DT_DIMMABLE_LIGHT,
  DT_COLOR_TEMP_LIGHT,
  DT_EXTENDED_COLOR_LIGHT,
  DT_DIMMABLE_PLUG,
  DT_MOUNTED_DIMMABLE,
]);

const PLUG_DEVICE_TYPES = new Set([DT_ON_OFF_PLUG, DT_DIMMABLE_PLUG]);

const CONCENTRATION_CLUSTERS: readonly {
  clusterId: string;
  key: string;
  name: string;
  deviceClass: string;
  defaultUnit: string;
  matter: boolean;
}[] = [
  {
    clusterId: 'carbonDioxideConcentrationMeasurement',
    key: 'co2',
    name: 'CO2',
    deviceClass: 'carbon_dioxide',
    defaultUnit: 'ppm',
    matter: true,
  },
  {
    clusterId: 'pm25ConcentrationMeasurement',
    key: 'pm25',
    name: 'PM2.5',
    deviceClass: 'pm25',
    defaultUnit: 'µg/m³',
    matter: true,
  },
  {
    clusterId: 'carbonMonoxideConcentrationMeasurement',
    key: 'co_ppm',
    name: 'Carbon monoxide level',
    deviceClass: 'carbon_monoxide',
    defaultUnit: 'ppm',
    matter: true,
  },
  {
    clusterId: 'pm10ConcentrationMeasurement',
    key: 'pm10',
    name: 'PM10',
    deviceClass: 'pm10',
    defaultUnit: 'µg/m³',
    matter: false,
  },
  {
    clusterId: 'pm1ConcentrationMeasurement',
    key: 'pm1',
    name: 'PM1',
    deviceClass: 'pm1',
    defaultUnit: 'µg/m³',
    matter: false,
  },
  {
    clusterId: 'totalVolatileOrganicCompoundsConcentrationMeasurement',
    key: 'tvoc',
    name: 'VOCs',
    deviceClass: 'volatile_organic_compounds',
    defaultUnit: 'µg/m³',
    matter: false,
  },
  {
    clusterId: 'nitrogenDioxideConcentrationMeasurement',
    key: 'no2',
    name: 'Nitrogen dioxide',
    deviceClass: 'nitrogen_dioxide',
    defaultUnit: 'µg/m³',
    matter: false,
  },
  {
    clusterId: 'ozoneConcentrationMeasurement',
    key: 'ozone',
    name: 'Ozone',
    deviceClass: 'ozone',
    defaultUnit: 'µg/m³',
    matter: false,
  },
  {
    clusterId: 'formaldehydeConcentrationMeasurement',
    key: 'formaldehyde',
    name: 'Formaldehyde',
    deviceClass: 'volatile_organic_compounds',
    defaultUnit: 'µg/m³',
    matter: false,
  },
  {
    clusterId: 'radonConcentrationMeasurement',
    key: 'radon',
    name: 'Radon',
    deviceClass: 'aqi',
    defaultUnit: 'Bq/m³',
    matter: false,
  },
];

function endpointLabel(ep: MatterEndpointSnapshot): string | null {
  const userLabel = ep.clusters.userLabel?.attributes.labelList;
  const fixedLabel = ep.clusters.fixedLabel?.attributes.labelList;
  for (const list of [userLabel, fixedLabel]) {
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      if (item && typeof item === 'object') {
        const val = str((item as { value?: unknown }).value);
        if (val) return val;
      }
    }
  }
  return null;
}

function coverDeviceClass(cluster: MatterClusterSnapshot): string {
  const type = num(cluster.attributes.type);
  switch (type) {
    case 0:
    case 1:
    case 2:
    case 3:
      return 'shade';
    case 4:
      return 'curtain';
    case 5:
      return 'awning';
    case 6:
      return 'shutter';
    case 7:
    case 8:
      return 'blind';
    default:
      return 'blind';
  }
}

function thermostatSupportedModes(cluster: MatterClusterSnapshot): string[] {
  const modes = ['off'];
  const f = cluster.features;
  const seq = num(cluster.attributes.controlSequenceOfOperation);
  const heating = Boolean(f.heating) || seq === 2 || seq === 3 || seq === 4 || seq === 5;
  const cooling = Boolean(f.cooling) || seq === 0 || seq === 1 || seq === 4 || seq === 5;
  const auto = Boolean(f.autoMode) || (heating && cooling);
  if (heating) modes.push('heat');
  if (cooling) modes.push('cool');
  if (auto) modes.push('auto');
  if (modes.length === 1) modes.push('heat');
  return modes;
}

function isBridgedEndpoint(ep: MatterEndpointSnapshot): boolean {
  return (
    ep.number > 0 &&
    (ep.deviceTypes.includes(DT_BRIDGED_NODE) || Boolean(ep.clusters.bridgedDeviceBasicInformation))
  );
}

function hasBatteryPowerSource(cluster: MatterClusterSnapshot): boolean {
  return Boolean(cluster.features.battery) || cluster.attributes.batPercentRemaining !== undefined;
}

/**
 * Maps one Matter peer node snapshot into Whombat `NativeDevice`s (one device for a standalone node, or one per
 * bridged node for a Matter bridge) together with capability bindings and initial states.
 */
export function mapNodeToDevices(
  node: MatterNodeSnapshot,
  nowIso: string,
  previousStates?: ReadonlyMap<string, HouseCapabilityState>,
): MappedNodeResult {
  const devices: NativeDevice[] = [];
  const bindings = new Map<string, MappedCapabilityBinding>();
  const states = new Map<string, HouseCapabilityState>();

  const epByNumber = new Map<number, MatterEndpointSnapshot>();
  for (const ep of node.endpoints) epByNumber.set(ep.number, ep);

  const rootEp = epByNumber.get(0);
  const rootBasic = rootEp?.clusters.basicInformation?.attributes ?? {};
  const nodeManufacturer = str(rootBasic.vendorName);
  const nodeModel = str(rootBasic.productName) ?? str(rootBasic.productLabel);
  const nodeName =
    str(rootBasic.nodeLabel) ??
    str(rootBasic.productLabel) ??
    str(rootBasic.productName) ??
    `Matter device ${node.nodeId}`;

  const bridgedEps = node.endpoints.filter(isBridgedEndpoint);

  if (bridgedEps.length > 0) {
    const claimed = new Set<number>();
    for (const bridgeEp of bridgedEps) {
      claimed.add(bridgeEp.number);
      const groupEps: MatterEndpointSnapshot[] = [bridgeEp];
      for (const childNum of bridgeEp.partsList ?? []) {
        const child = epByNumber.get(childNum);
        if (child && !claimed.has(childNum)) {
          claimed.add(childNum);
          groupEps.push(child);
        }
      }
      const bbi = bridgeEp.clusters.bridgedDeviceBasicInformation?.attributes ?? {};
      const stableId = str(bbi.uniqueId) ?? str(bbi.serialNumber) ?? `ep${bridgeEp.number}`;
      const deviceKey = `node:${node.nodeId}:bridge:${stableId}`;
      const deviceName = (
        str(bbi.nodeLabel) ??
        str(bbi.productLabel) ??
        str(bbi.productName) ??
        `${nodeName} ${bridgeEp.number}`
      ).slice(0, 120);
      const reachable = bbi.reachable !== false;
      const built = mapEndpointGroup({
        deviceKey,
        deviceName,
        manufacturer: str(bbi.vendorName) ?? nodeManufacturer,
        model: str(bbi.productName) ?? str(bbi.productLabel) ?? nodeModel,
        endpoints: groupEps,
        connected: node.connected,
        reachable,
        nowIso,
        previousStates,
      });
      if (built.device.capabilities.length > 0) {
        devices.push(built.device);
        for (const [k, b] of built.bindings) bindings.set(k, b);
        for (const [k, s] of built.states) states.set(k, s);
      }
    }
    return { devices, bindings, states };
  }

  const deviceKey = `node:${node.nodeId}`;
  const built = mapEndpointGroup({
    deviceKey,
    deviceName: nodeName.slice(0, 120),
    manufacturer: nodeManufacturer,
    model: nodeModel,
    endpoints: node.endpoints,
    connected: node.connected,
    reachable: rootBasic.reachable !== false,
    nowIso,
    previousStates,
  });
  if (built.device.capabilities.length > 0) {
    devices.push(built.device);
    for (const [k, b] of built.bindings) bindings.set(k, b);
    for (const [k, s] of built.states) states.set(k, s);
  }
  return { devices, bindings, states };
}

function mapEndpointGroup(input: {
  deviceKey: string;
  deviceName: string;
  manufacturer: string | null;
  model: string | null;
  endpoints: MatterEndpointSnapshot[];
  connected: boolean;
  reachable: boolean;
  nowIso: string;
  previousStates?: ReadonlyMap<string, HouseCapabilityState>;
}): {
  device: NativeDevice;
  bindings: Map<string, MappedCapabilityBinding>;
  states: Map<string, HouseCapabilityState>;
} {
  const capabilities: NativeCapability[] = [];
  const bindings = new Map<string, MappedCapabilityBinding>();
  const states = new Map<string, HouseCapabilityState>();

  const functionalEndpoints = input.endpoints.filter((ep) => ep.number > 0);
  const multiEndpoint = functionalEndpoints.length > 1;

  const pushCap = (ep: MatterEndpointSnapshot, cap: NativeCapability, driver: CapabilityDriver): void => {
    capabilities.push(cap);
    const binding: MappedCapabilityBinding = {
      deviceKey: input.deviceKey,
      capability: cap,
      endpointNumber: ep.number,
      kind: cap.kind,
      driver,
    };
    const id = bindingId(input.deviceKey, cap.key);
    bindings.set(id, binding);
    states.set(
      id,
      buildCapabilityState(binding, ep, {
        connected: input.connected,
        reachable: input.reachable,
        nowIso: input.nowIso,
        previous: input.previousStates?.get(id) ?? null,
      }),
    );
  };

  for (const ep of input.endpoints) {
    const c = ep.clusters;
    const label = endpointLabel(ep);
    const capName = (fallback: string): string => {
      if (label) return label.slice(0, 120);
      if (multiEndpoint && ep.number > 0) return `${fallback} ${ep.number}`.slice(0, 120);
      return fallback.slice(0, 120);
    };

    // Root endpoint 0 only contributes battery power source (if present).
    if (ep.number === 0) {
      if (c.powerSource && hasBatteryPowerSource(c.powerSource)) {
        pushCap(
          ep,
          {
            key: 'ep0:battery',
            kind: 'sensor',
            name: 'Battery',
            readOnly: true,
            meta: { deviceClass: 'battery', unit: '%', matter: false },
          },
          { type: 'battery' },
        );
      }
      continue;
    }

    const hasOnOff = Boolean(c.onOff);
    const hasLevel = Boolean(c.levelControl);
    const hasColor = Boolean(c.colorControl);
    const hasPrimaryNonSwitchControl = Boolean(
      c.windowCovering || c.doorLock || c.thermostat || c.fanControl || c.valveConfigurationAndControl,
    );

    const isLightDeviceType = ep.deviceTypes.some((dt) => LIGHT_DEVICE_TYPES.has(dt));
    const isPlugDeviceType = ep.deviceTypes.some((dt) => PLUG_DEVICE_TYPES.has(dt));

    // 1. Lights (On/Off + Level Control + Color Control) & Switches / Outlets.
    if (hasColor || isLightDeviceType || (hasOnOff && hasLevel && !hasPrimaryNonSwitchControl)) {
      const cc = c.colorControl;
      const hasColorTemp = Boolean(
        cc && (cc.features.colorTemperature || num(cc.attributes.colorTemperatureMireds) !== null),
      );
      const hasXy = Boolean(cc && (cc.features.xy || num(cc.attributes.currentX) !== null));
      const hasHueSat = Boolean(
        cc &&
          (cc.features.hueSaturation || cc.features.enhancedHue || num(cc.attributes.currentHue) !== null),
      );
      const minMireds = cc ? num(cc.attributes.colorTempPhysicalMinMireds) : null;
      const maxMireds = cc ? num(cc.attributes.colorTempPhysicalMaxMireds) : null;
      const minColorTempK = maxMireds ? miredsToKelvin(maxMireds) : null;
      const maxColorTempK = minMireds ? miredsToKelvin(minMireds) : null;

      pushCap(
        ep,
        {
          key: `ep${ep.number}:light`,
          kind: 'light',
          name: capName(isPlugDeviceType ? 'Dimmer plug' : 'Light'),
          readOnly: false,
          meta: {
            deviceClass: isPlugDeviceType ? 'outlet' : null,
            supportsBrightness: hasLevel,
            supportsColorTemp: hasColorTemp,
            supportsColor: hasXy || hasHueSat,
            ...(minColorTempK ? { minColorTempK } : {}),
            ...(maxColorTempK ? { maxColorTempK } : {}),
            matter: true,
          },
        },
        {
          type: 'light',
          hasOnOff,
          hasLevel,
          hasColor,
          hasColorTemp,
          hasXy,
          hasHueSat,
          minMireds,
          maxMireds,
        },
      );
    } else if (hasOnOff && !hasPrimaryNonSwitchControl) {
      pushCap(
        ep,
        {
          key: `ep${ep.number}:switch`,
          kind: 'switch',
          name: capName(isPlugDeviceType ? 'Outlet' : 'Switch'),
          readOnly: false,
          meta: {
            deviceClass: isPlugDeviceType ? 'outlet' : null,
            matter: true,
          },
        },
        { type: 'switch' },
      );
    }

    // 2. Window Covering.
    if (c.windowCovering) {
      const wc = c.windowCovering;
      const supportsPosition =
        Boolean(wc.features.positionAwareLift) ||
        wc.attributes.currentPositionLiftPercent100ths !== undefined ||
        wc.attributes.currentPositionLiftPercentage !== undefined;
      const supportsTilt =
        Boolean(wc.features.positionAwareTilt) ||
        wc.attributes.currentPositionTiltPercent100ths !== undefined ||
        wc.attributes.currentPositionTiltPercentage !== undefined;
      pushCap(
        ep,
        {
          key: `ep${ep.number}:cover`,
          kind: 'cover',
          name: capName('Blind'),
          readOnly: false,
          meta: {
            deviceClass: coverDeviceClass(wc),
            supportsPosition,
            supportsTilt,
            supportsStop: true,
            matter: true,
          },
        },
        { type: 'cover', supportsPosition, supportsTilt },
      );
    }

    // 3. Thermostat.
    if (c.thermostat) {
      const th = c.thermostat;
      const minCenti =
        num(th.attributes.minHeatSetpointLimit) ??
        num(th.attributes.absMinHeatSetpointLimit) ??
        num(th.attributes.minCoolSetpointLimit) ??
        num(th.attributes.absMinCoolSetpointLimit);
      const maxCenti =
        num(th.attributes.maxHeatSetpointLimit) ??
        num(th.attributes.absMaxHeatSetpointLimit) ??
        num(th.attributes.maxCoolSetpointLimit) ??
        num(th.attributes.absMaxCoolSetpointLimit);
      const hvacModes = thermostatSupportedModes(th);
      pushCap(
        ep,
        {
          key: `ep${ep.number}:climate`,
          kind: 'climate',
          name: capName('Thermostat'),
          readOnly: false,
          meta: {
            unit: '°C',
            min: minCenti !== null ? Math.round((minCenti / 100) * 10) / 10 : 5,
            max: maxCenti !== null ? Math.round((maxCenti / 100) * 10) / 10 : 35,
            step: 0.5,
            hvacModes,
            matter: true,
          },
        },
        {
          type: 'climate',
          hasHeating: hvacModes.includes('heat'),
          hasCooling: hvacModes.includes('cool'),
          hasAuto: hvacModes.includes('auto'),
        },
      );
    }

    // 4. Door Lock (always a door: `doorKind: 'lock'`).
    if (c.doorLock) {
      const dl = c.doorLock;
      const needsCode = Boolean(dl.attributes.requirePinForRemoteOperation);
      const remoteDisabled = num(dl.attributes.operatingMode) === 3;
      pushCap(
        ep,
        {
          key: `ep${ep.number}:lock`,
          kind: 'lock',
          name: capName('Lock'),
          readOnly: needsCode || remoteDisabled,
          meta: {
            doorKind: 'lock',
            needsCode,
            matter: true,
          },
        },
        { type: 'lock', needsCode },
      );
      if (dl.features.doorPositionSensor || dl.attributes.doorState !== undefined) {
        pushCap(
          ep,
          {
            key: `ep${ep.number}:door_contact`,
            kind: 'binary',
            name: capName('Door sensor'),
            readOnly: true,
            meta: {
              deviceClass: 'door',
              isContact: true,
              matter: true,
            },
          },
          { type: 'door_contact' },
        );
      }
    }

    // 5. Fan Control.
    if (c.fanControl) {
      pushCap(
        ep,
        {
          key: `ep${ep.number}:fan`,
          kind: 'fan',
          name: capName('Fan'),
          readOnly: false,
          meta: { min: 0, max: 100, step: 1, matter: true },
        },
        { type: 'fan' },
      );
    }

    // 6. Occupancy Sensing.
    if (c.occupancySensing) {
      pushCap(
        ep,
        {
          key: `ep${ep.number}:occupancy`,
          kind: 'binary',
          name: capName('Occupancy'),
          readOnly: true,
          meta: { deviceClass: 'occupancy', matter: true },
        },
        { type: 'occupancy' },
      );
    }

    // 7. Temperature, Humidity, Illuminance, Pressure measurements.
    if (c.temperatureMeasurement) {
      pushCap(
        ep,
        {
          key: `ep${ep.number}:temperature`,
          kind: 'sensor',
          name: capName('Temperature'),
          readOnly: true,
          meta: { deviceClass: 'temperature', unit: '°C', matter: true },
        },
        { type: 'temperature' },
      );
    }
    if (c.relativeHumidityMeasurement) {
      pushCap(
        ep,
        {
          key: `ep${ep.number}:humidity`,
          kind: 'sensor',
          name: capName('Humidity'),
          readOnly: true,
          meta: { deviceClass: 'humidity', unit: '%', matter: true },
        },
        { type: 'humidity' },
      );
    }
    if (c.illuminanceMeasurement) {
      pushCap(
        ep,
        {
          key: `ep${ep.number}:illuminance`,
          kind: 'sensor',
          name: capName('Illuminance'),
          readOnly: true,
          meta: { deviceClass: 'illuminance', unit: 'lx', matter: true },
        },
        { type: 'illuminance' },
      );
    }
    if (c.pressureMeasurement) {
      pushCap(
        ep,
        {
          key: `ep${ep.number}:pressure`,
          kind: 'sensor',
          name: capName('Pressure'),
          readOnly: true,
          meta: { deviceClass: 'pressure', unit: 'hPa', matter: true },
        },
        { type: 'pressure' },
      );
    }

    // 8. Boolean State (contact sensors, water leak, rain, freeze).
    if (c.booleanState) {
      const isLeak = ep.deviceTypes.includes(DT_WATER_LEAK_DETECTOR);
      const isRain = ep.deviceTypes.includes(DT_RAIN_SENSOR);
      const isFreeze = ep.deviceTypes.includes(DT_WATER_FREEZE_DETECTOR);
      const isContact = ep.deviceTypes.includes(DT_CONTACT_SENSOR) || (!isLeak && !isRain && !isFreeze);
      const deviceClass = isLeak || isRain ? 'moisture' : isFreeze ? 'cold' : 'opening';
      const defaultName = isLeak ? 'Water leak' : isRain ? 'Rain' : isFreeze ? 'Freeze' : 'Contact';
      pushCap(
        ep,
        {
          key: `ep${ep.number}:boolean_state`,
          kind: 'binary',
          name: capName(defaultName),
          readOnly: true,
          meta: {
            deviceClass,
            ...(isContact ? { isContact: true } : {}),
            matter: true,
          },
        },
        { type: 'boolean_state', inverted: isContact, isContact },
      );
    }

    // 9. Smoke / CO Alarm.
    if (c.smokeCoAlarm) {
      const sc = c.smokeCoAlarm;
      const hasSmoke = Boolean(sc.features.smokeAlarm) || sc.attributes.smokeState !== undefined;
      const hasCo = Boolean(sc.features.coAlarm) || sc.attributes.coState !== undefined;
      if (hasSmoke || !hasCo) {
        pushCap(
          ep,
          {
            key: `ep${ep.number}:smoke`,
            kind: 'binary',
            name: capName('Smoke'),
            readOnly: true,
            meta: { deviceClass: 'smoke', matter: true },
          },
          { type: 'smoke' },
        );
      }
      if (hasCo) {
        pushCap(
          ep,
          {
            key: `ep${ep.number}:co`,
            kind: 'binary',
            name: capName('Carbon monoxide'),
            readOnly: true,
            meta: { deviceClass: 'carbon_monoxide', matter: true },
          },
          { type: 'co' },
        );
      }
      if (sc.attributes.batteryAlert !== undefined) {
        pushCap(
          ep,
          {
            key: `ep${ep.number}:battery_alert`,
            kind: 'binary',
            name: capName('Battery alert'),
            readOnly: true,
            meta: { deviceClass: 'battery', matter: false },
          },
          { type: 'battery_alert' },
        );
      }
      if (sc.attributes.hardwareFaultAlert !== undefined) {
        pushCap(
          ep,
          {
            key: `ep${ep.number}:hardware_fault`,
            kind: 'binary',
            name: capName('Hardware fault'),
            readOnly: true,
            meta: { deviceClass: 'problem', matter: false },
          },
          { type: 'hardware_fault' },
        );
      }
    }

    // 10. Electrical Power & Energy Measurement.
    if (c.electricalPowerMeasurement) {
      const epw = c.electricalPowerMeasurement;
      if (epw.attributes.activePower !== undefined || epw.attributes.rmsPower !== undefined) {
        pushCap(
          ep,
          {
            key: `ep${ep.number}:power`,
            kind: 'energy',
            name: capName('Power'),
            readOnly: true,
            meta: { deviceClass: 'power', unit: 'W', matter: true },
          },
          { type: 'power' },
        );
      }
      if (epw.attributes.rmsVoltage !== undefined || epw.attributes.voltage !== undefined) {
        pushCap(
          ep,
          {
            key: `ep${ep.number}:voltage`,
            kind: 'sensor',
            name: capName('Voltage'),
            readOnly: true,
            meta: { deviceClass: 'voltage', unit: 'V', matter: false },
          },
          { type: 'voltage' },
        );
      }
      if (epw.attributes.rmsCurrent !== undefined || epw.attributes.activeCurrent !== undefined) {
        pushCap(
          ep,
          {
            key: `ep${ep.number}:current`,
            kind: 'sensor',
            name: capName('Current'),
            readOnly: true,
            meta: { deviceClass: 'current', unit: 'A', matter: false },
          },
          { type: 'current' },
        );
      }
    }

    if (c.electricalEnergyMeasurement) {
      const eem = c.electricalEnergyMeasurement;
      const hasImported =
        Boolean(eem.features.importedEnergy) ||
        eem.attributes.cumulativeEnergyImported !== undefined ||
        eem.attributes.periodicEnergyImported !== undefined;
      const hasExported =
        Boolean(eem.features.exportedEnergy) ||
        eem.attributes.cumulativeEnergyExported !== undefined ||
        eem.attributes.periodicEnergyExported !== undefined;
      if (hasImported || !hasExported) {
        pushCap(
          ep,
          {
            key: `ep${ep.number}:energy`,
            kind: 'energy',
            name: capName('Energy'),
            readOnly: true,
            meta: { deviceClass: 'energy', unit: 'kWh', matter: true },
          },
          { type: 'energy_imported' },
        );
      }
      if (hasExported) {
        pushCap(
          ep,
          {
            key: `ep${ep.number}:energy_exported`,
            kind: 'energy',
            name: capName('Energy exported'),
            readOnly: true,
            meta: { deviceClass: 'energy', unit: 'kWh', matter: false },
          },
          { type: 'energy_exported' },
        );
      }
    }

    // 11. Generic Switch (button events).
    if (c.switch) {
      const sw = c.switch;
      const hasRelease = Boolean(sw.features.momentarySwitchRelease || sw.features.actionSwitch);
      pushCap(
        ep,
        {
          key: `ep${ep.number}:button`,
          kind: 'button',
          name: capName('Button'),
          readOnly: true,
          meta: { matter: true },
        },
        { type: 'button', hasRelease },
      );
    }

    // 12. Valve Configuration and Control.
    if (c.valveConfigurationAndControl) {
      const vl = c.valveConfigurationAndControl;
      const hasValveLevel = Boolean(vl.features.level) || vl.attributes.currentLevel !== undefined;
      const isWater =
        ep.deviceTypes.includes(DT_WATER_VALVE) || ep.deviceTypes.includes(DT_IRRIGATION_SYSTEM);
      pushCap(
        ep,
        {
          key: `ep${ep.number}:valve`,
          kind: 'valve',
          name: capName(isWater ? 'Water valve' : 'Valve'),
          readOnly: false,
          meta: {
            deviceClass: isWater ? 'water' : null,
            min: hasValveLevel ? 0 : null,
            max: hasValveLevel ? 100 : null,
            step: hasValveLevel ? (num(vl.attributes.levelStep) ?? 1) : null,
            matter: true,
          },
        },
        { type: 'valve', hasLevel: hasValveLevel },
      );
    }

    // 13. Air Quality & Concentration Measurements.
    if (c.airQuality) {
      pushCap(
        ep,
        {
          key: `ep${ep.number}:air_quality`,
          kind: 'sensor',
          name: capName('Air quality'),
          readOnly: true,
          meta: { deviceClass: 'aqi', matter: true },
        },
        { type: 'air_quality' },
      );
    }

    for (const spec of CONCENTRATION_CLUSTERS) {
      const cm = c[spec.clusterId];
      if (!cm) continue;
      const unitCode = num(cm.attributes.measurementUnit);
      const unit = (unitCode !== null ? CONCENTRATION_UNITS[unitCode] : null) ?? spec.defaultUnit;
      pushCap(
        ep,
        {
          key: `ep${ep.number}:${spec.key}`,
          kind: 'sensor',
          name: capName(spec.name),
          readOnly: true,
          meta: { deviceClass: spec.deviceClass, unit, matter: spec.matter },
        },
        { type: 'concentration', clusterId: spec.clusterId, defaultUnit: unit },
      );
    }

    // 14. Power Source (battery on a non-root endpoint).
    if (c.powerSource && hasBatteryPowerSource(c.powerSource)) {
      pushCap(
        ep,
        {
          key: `ep${ep.number}:battery`,
          kind: 'sensor',
          name: capName('Battery'),
          readOnly: true,
          meta: { deviceClass: 'battery', unit: '%', matter: false },
        },
        { type: 'battery' },
      );
    }
  }

  return {
    device: {
      key: input.deviceKey,
      name: input.deviceName,
      manufacturer: input.manufacturer,
      model: input.model,
      suggestedRoom: null,
      capabilities,
    },
    bindings,
    states,
  };
}
