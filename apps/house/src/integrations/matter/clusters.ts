// Pure Matter node-to-Whombat device & capability mapper (`mapNodeToDevices`). Re-exports shared model types,
// state projection (`state.ts`), and action planning (`actions.ts`).
import type { HouseCapabilityState, HouseNameKey } from '@whombat/core';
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

/** Maximum number of reading capabilities (`sensor`, `binary`, `energy`) shown as `matter: true` per device. */
export const MAX_MATTER_READINGS_PER_DEVICE = 4;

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
  nameKey: HouseNameKey;
  fallbackName: string;
  deviceClass: string;
  defaultUnit: string;
  matter: boolean;
}[] = [
  {
    clusterId: 'carbonDioxideConcentrationMeasurement',
    key: 'co2',
    nameKey: 'co2',
    fallbackName: 'CO2',
    deviceClass: 'carbon_dioxide',
    defaultUnit: 'ppm',
    matter: true,
  },
  {
    clusterId: 'pm25ConcentrationMeasurement',
    key: 'pm25',
    nameKey: 'pm25',
    fallbackName: 'PM2.5',
    deviceClass: 'pm25',
    defaultUnit: 'µg/m³',
    matter: true,
  },
  {
    clusterId: 'carbonMonoxideConcentrationMeasurement',
    key: 'co_ppm',
    nameKey: 'co',
    fallbackName: 'Carbon monoxide',
    deviceClass: 'carbon_monoxide',
    defaultUnit: 'ppm',
    matter: true,
  },
  {
    clusterId: 'pm10ConcentrationMeasurement',
    key: 'pm10',
    nameKey: 'pm10',
    fallbackName: 'PM10',
    deviceClass: 'pm10',
    defaultUnit: 'µg/m³',
    matter: false,
  },
  {
    clusterId: 'pm1ConcentrationMeasurement',
    key: 'pm1',
    nameKey: 'pm1',
    fallbackName: 'PM1',
    deviceClass: 'pm1',
    defaultUnit: 'µg/m³',
    matter: false,
  },
  {
    clusterId: 'totalVolatileOrganicCompoundsConcentrationMeasurement',
    key: 'tvoc',
    nameKey: 'tvoc',
    fallbackName: 'VOCs',
    deviceClass: 'volatile_organic_compounds',
    defaultUnit: 'µg/m³',
    matter: false,
  },
  {
    clusterId: 'nitrogenDioxideConcentrationMeasurement',
    key: 'no2',
    nameKey: 'no2',
    fallbackName: 'Nitrogen dioxide',
    deviceClass: 'nitrogen_dioxide',
    defaultUnit: 'µg/m³',
    matter: false,
  },
  {
    clusterId: 'ozoneConcentrationMeasurement',
    key: 'ozone',
    nameKey: 'ozone',
    fallbackName: 'Ozone',
    deviceClass: 'ozone',
    defaultUnit: 'µg/m³',
    matter: false,
  },
  {
    clusterId: 'formaldehydeConcentrationMeasurement',
    key: 'formaldehyde',
    nameKey: 'formaldehyde',
    fallbackName: 'Formaldehyde',
    deviceClass: 'volatile_organic_compounds',
    defaultUnit: 'µg/m³',
    matter: false,
  },
  {
    clusterId: 'radonConcentrationMeasurement',
    key: 'radon',
    nameKey: 'radon',
    fallbackName: 'Radon',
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
  // Matter Thermostat §4.3: `auto` system mode is only valid when the AutoMode (AUTO) feature is active.
  const auto = Boolean(f.autoMode);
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

function isReadingKind(kind: NativeCapability['kind']): boolean {
  return kind === 'sensor' || kind === 'binary' || kind === 'energy';
}

function readingPriority(cap: NativeCapability): number {
  const dc = cap.meta.deviceClass ?? '';
  if (cap.kind === 'binary') {
    if (dc === 'smoke') return 1;
    if (dc === 'carbon_monoxide') return 2;
    if (dc === 'moisture') return 3;
    if (dc === 'door' || dc === 'opening') return 4;
    if (dc === 'cold') return 5;
    if (dc === 'occupancy') return 12;
    return 30;
  }
  if (cap.kind === 'energy') {
    if (dc === 'power') return 10;
    if (dc === 'energy') return 11;
    return 25;
  }
  switch (dc) {
    case 'temperature':
      return 8;
    case 'humidity':
      return 9;
    case 'aqi':
      return 14;
    case 'carbon_dioxide':
      return 15;
    case 'pm25':
      return 16;
    case 'carbon_monoxide':
      return 17;
    case 'illuminance':
      return 20;
    case 'pressure':
      return 21;
    default:
      return 40;
  }
}

/**
 * Enforces Whombat's calm card limit: at most `MAX_MATTER_READINGS_PER_DEVICE` (4) reading capabilities
 * (`sensor`, `binary`, `energy`) per device stay `matter: true`; lower-priority readings move under More detail.
 */
function capMatterReadings(capabilities: NativeCapability[]): void {
  const primaryReadingIndices: number[] = [];
  for (let i = 0; i < capabilities.length; i++) {
    const cap = capabilities[i];
    if (cap && isReadingKind(cap.kind) && cap.meta.matter === true) {
      primaryReadingIndices.push(i);
    }
  }
  if (primaryReadingIndices.length <= MAX_MATTER_READINGS_PER_DEVICE) return;

  primaryReadingIndices.sort((a, b) => {
    const capA = capabilities[a] as NativeCapability;
    const capB = capabilities[b] as NativeCapability;
    const diff = readingPriority(capA) - readingPriority(capB);
    return diff !== 0 ? diff : a - b;
  });

  const keep = new Set(primaryReadingIndices.slice(0, MAX_MATTER_READINGS_PER_DEVICE));
  for (const idx of primaryReadingIndices) {
    if (!keep.has(idx)) {
      const cap = capabilities[idx];
      if (cap) cap.meta = { ...cap.meta, matter: false };
    }
  }
}

/**
 * Assigns `meta.nameNumber` (and numbered English fallback `name`) only when multiple unlabeled Whombat-named
 * capabilities on the same device share the same `nameKey`. Capabilities named by the device itself carry no `nameKey`.
 */
function disambiguateNameKeys(capabilities: NativeCapability[]): void {
  const counts = new Map<HouseNameKey, number>();
  for (const cap of capabilities) {
    const key = cap.meta.nameKey;
    if (key) counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const seen = new Map<HouseNameKey, number>();
  for (const cap of capabilities) {
    const key = cap.meta.nameKey;
    if (!key) continue;
    if ((counts.get(key) ?? 0) <= 1) continue;
    const numIndex = (seen.get(key) ?? 0) + 1;
    seen.set(key, numIndex);
    cap.meta = { ...cap.meta, nameNumber: numIndex };
    cap.name = `${cap.name} ${numIndex}`.slice(0, 120);
  }
}

/**
 * Maps one Matter peer node snapshot into Whombat `NativeDevice`s (one device for a standalone node, or one per
 * bridged node for a Matter bridge) together with capability bindings and initial states.
 *
 * Leaves `haUniqueIds` and `channel` unset: Home Assistant 2026.12.0
 * (`homeassistant/components/matter/{entity,helpers}.py`) builds
 * `{compressed_fabric_id:016X}-{node_id:016X}-{postfix}-{endpoint_id}-{desc_key}-{cluster_id}-{attribute_id}`
 * from HA's own Matter fabric and node ids (distinct from Whombat's Matter fabric), ending in `attribute_id`.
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
    nodeManufacturer ??
    `Matter ${node.nodeId}`;

  const bridgedEps = node.endpoints.filter(isBridgedEndpoint);

  if (bridgedEps.length > 0) {
    const claimed = new Set<number>();
    const bridgedDevices: NativeDevice[] = [];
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
        bridgedDevices.push(built.device);
        for (const [k, b] of built.bindings) bindings.set(k, b);
        for (const [k, s] of built.states) states.set(k, s);
      }
    }

    // Emit the bridge node itself as its own removable device entry (`node:<nodeId>`) so removing the bridge
    // unpairs the entire bridge while individual bridged entries refuse standalone removal.
    const bridgeOwnEndpoints = node.endpoints.filter((ep) => !claimed.has(ep.number));
    const bridgeBuilt = mapEndpointGroup({
      deviceKey: `node:${node.nodeId}`,
      deviceName: nodeName.slice(0, 120),
      manufacturer: nodeManufacturer,
      model: nodeModel,
      endpoints: bridgeOwnEndpoints,
      connected: node.connected,
      reachable: rootBasic.reachable !== false,
      nowIso,
      previousStates,
    });
    devices.push(bridgeBuilt.device, ...bridgedDevices);
    for (const [k, b] of bridgeBuilt.bindings) bindings.set(k, b);
    for (const [k, s] of bridgeBuilt.states) states.set(k, s);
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
    const named = (
      nameKey: HouseNameKey,
      fallbackName: string,
    ): { name: string; nameMeta: { nameKey?: HouseNameKey } } =>
      label
        ? { name: label.slice(0, 120), nameMeta: {} }
        : { name: fallbackName.slice(0, 120), nameMeta: { nameKey } };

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
            meta: { deviceClass: 'battery', unit: '%', matter: false, nameKey: 'battery' },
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
      const { name, nameMeta } = isPlugDeviceType ? named('outlet', 'Outlet') : named('light', 'Light');

      pushCap(
        ep,
        {
          key: `ep${ep.number}:light`,
          kind: 'light',
          name,
          readOnly: false,
          meta: {
            deviceClass: isPlugDeviceType ? 'outlet' : null,
            supportsBrightness: hasLevel,
            supportsColorTemp: hasColorTemp,
            supportsColor: hasXy || hasHueSat,
            ...(minColorTempK ? { minColorTempK } : {}),
            ...(maxColorTempK ? { maxColorTempK } : {}),
            matter: true,
            ...nameMeta,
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
      const { name, nameMeta } = isPlugDeviceType ? named('outlet', 'Outlet') : named('switch', 'Switch');
      pushCap(
        ep,
        {
          key: `ep${ep.number}:switch`,
          kind: 'switch',
          name,
          readOnly: false,
          meta: {
            deviceClass: isPlugDeviceType ? 'outlet' : null,
            matter: true,
            ...nameMeta,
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
      const { name, nameMeta } = named('blind', 'Blind');
      pushCap(
        ep,
        {
          key: `ep${ep.number}:cover`,
          kind: 'cover',
          name,
          readOnly: false,
          meta: {
            deviceClass: coverDeviceClass(wc),
            supportsPosition,
            supportsTilt,
            supportsStop: true,
            matter: true,
            ...nameMeta,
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
      const { name, nameMeta } = named('thermostat', 'Thermostat');
      pushCap(
        ep,
        {
          key: `ep${ep.number}:climate`,
          kind: 'climate',
          name,
          readOnly: false,
          meta: {
            unit: '°C',
            min: minCenti !== null ? Math.round((minCenti / 100) * 10) / 10 : 5,
            max: maxCenti !== null ? Math.round((maxCenti / 100) * 10) / 10 : 35,
            step: 0.5,
            hvacModes,
            matter: true,
            ...nameMeta,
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
      const hasUnbolting = Boolean(dl.features.unbolting);
      const remoteDisabled = num(dl.attributes.operatingMode) === 3;
      const { name, nameMeta } = named('lock', 'Lock');
      pushCap(
        ep,
        {
          key: `ep${ep.number}:lock`,
          kind: 'lock',
          name,
          readOnly: needsCode || remoteDisabled,
          meta: {
            doorKind: 'lock',
            needsCode,
            matter: true,
            ...nameMeta,
          },
        },
        { type: 'lock', needsCode, hasUnbolting },
      );
      if (dl.features.doorPositionSensor || dl.attributes.doorState !== undefined) {
        const doorContactNamed = named('door', 'Door');
        pushCap(
          ep,
          {
            key: `ep${ep.number}:door_contact`,
            kind: 'binary',
            name: doorContactNamed.name,
            readOnly: true,
            meta: {
              deviceClass: 'door',
              isContact: true,
              matter: true,
              ...doorContactNamed.nameMeta,
            },
          },
          { type: 'door_contact' },
        );
      }
    }

    // 5. Fan Control.
    if (c.fanControl) {
      const { name, nameMeta } = named('fan', 'Fan');
      pushCap(
        ep,
        {
          key: `ep${ep.number}:fan`,
          kind: 'fan',
          name,
          readOnly: false,
          meta: { min: 0, max: 100, step: 1, matter: true, ...nameMeta },
        },
        { type: 'fan' },
      );
    }

    // 6. Occupancy Sensing.
    if (c.occupancySensing) {
      const { name, nameMeta } = named('occupancy', 'Occupancy');
      pushCap(
        ep,
        {
          key: `ep${ep.number}:occupancy`,
          kind: 'binary',
          name,
          readOnly: true,
          meta: { deviceClass: 'occupancy', matter: true, ...nameMeta },
        },
        { type: 'occupancy' },
      );
    }

    // 7. Temperature, Humidity, Illuminance, Pressure measurements.
    if (c.temperatureMeasurement) {
      const { name, nameMeta } = named('temperature', 'Temperature');
      pushCap(
        ep,
        {
          key: `ep${ep.number}:temperature`,
          kind: 'sensor',
          name,
          readOnly: true,
          meta: { deviceClass: 'temperature', unit: '°C', matter: true, ...nameMeta },
        },
        { type: 'temperature' },
      );
    }
    if (c.relativeHumidityMeasurement) {
      const { name, nameMeta } = named('humidity', 'Humidity');
      pushCap(
        ep,
        {
          key: `ep${ep.number}:humidity`,
          kind: 'sensor',
          name,
          readOnly: true,
          meta: { deviceClass: 'humidity', unit: '%', matter: true, ...nameMeta },
        },
        { type: 'humidity' },
      );
    }
    if (c.illuminanceMeasurement) {
      const { name, nameMeta } = named('illuminance', 'Illuminance');
      pushCap(
        ep,
        {
          key: `ep${ep.number}:illuminance`,
          kind: 'sensor',
          name,
          readOnly: true,
          meta: { deviceClass: 'illuminance', unit: 'lx', matter: true, ...nameMeta },
        },
        { type: 'illuminance' },
      );
    }
    if (c.pressureMeasurement) {
      const { name, nameMeta } = named('pressure', 'Pressure');
      pushCap(
        ep,
        {
          key: `ep${ep.number}:pressure`,
          kind: 'sensor',
          name,
          readOnly: true,
          meta: { deviceClass: 'pressure', unit: 'hPa', matter: true, ...nameMeta },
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
      const { name, nameMeta } = isLeak
        ? named('water_leak', 'Water leak')
        : isRain
          ? named('rain', 'Rain')
          : isFreeze
            ? named('freeze', 'Freeze')
            : named('contact', 'Contact');
      pushCap(
        ep,
        {
          key: `ep${ep.number}:boolean_state`,
          kind: 'binary',
          name,
          readOnly: true,
          meta: {
            deviceClass,
            ...(isContact ? { isContact: true } : {}),
            matter: true,
            ...nameMeta,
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
        const { name, nameMeta } = named('smoke', 'Smoke');
        pushCap(
          ep,
          {
            key: `ep${ep.number}:smoke`,
            kind: 'binary',
            name,
            readOnly: true,
            meta: { deviceClass: 'smoke', matter: true, ...nameMeta },
          },
          { type: 'smoke' },
        );
      }
      if (hasCo) {
        const { name, nameMeta } = named('co', 'Carbon monoxide');
        pushCap(
          ep,
          {
            key: `ep${ep.number}:co`,
            kind: 'binary',
            name,
            readOnly: true,
            meta: { deviceClass: 'carbon_monoxide', matter: true, ...nameMeta },
          },
          { type: 'co' },
        );
      }
      if (sc.attributes.batteryAlert !== undefined) {
        const { name, nameMeta } = named('battery_alert', 'Battery alert');
        pushCap(
          ep,
          {
            key: `ep${ep.number}:battery_alert`,
            kind: 'binary',
            name,
            readOnly: true,
            meta: { deviceClass: 'battery', matter: false, ...nameMeta },
          },
          { type: 'battery_alert' },
        );
      }
      if (sc.attributes.hardwareFaultAlert !== undefined) {
        const { name, nameMeta } = named('hardware_fault', 'Hardware fault');
        pushCap(
          ep,
          {
            key: `ep${ep.number}:hardware_fault`,
            kind: 'binary',
            name,
            readOnly: true,
            meta: { deviceClass: 'problem', matter: false, ...nameMeta },
          },
          { type: 'hardware_fault' },
        );
      }
    }

    // 10. Electrical Power & Energy Measurement.
    if (c.electricalPowerMeasurement) {
      const epw = c.electricalPowerMeasurement;
      if (epw.attributes.activePower !== undefined || epw.attributes.rmsPower !== undefined) {
        const { name, nameMeta } = named('power', 'Power');
        pushCap(
          ep,
          {
            key: `ep${ep.number}:power`,
            kind: 'energy',
            name,
            readOnly: true,
            meta: { deviceClass: 'power', unit: 'W', matter: true, ...nameMeta },
          },
          { type: 'power' },
        );
      }
      if (epw.attributes.rmsVoltage !== undefined || epw.attributes.voltage !== undefined) {
        const { name, nameMeta } = named('voltage', 'Voltage');
        pushCap(
          ep,
          {
            key: `ep${ep.number}:voltage`,
            kind: 'sensor',
            name,
            readOnly: true,
            meta: { deviceClass: 'voltage', unit: 'V', matter: false, ...nameMeta },
          },
          { type: 'voltage' },
        );
      }
      if (epw.attributes.rmsCurrent !== undefined || epw.attributes.activeCurrent !== undefined) {
        const { name, nameMeta } = named('current', 'Current');
        pushCap(
          ep,
          {
            key: `ep${ep.number}:current`,
            kind: 'sensor',
            name,
            readOnly: true,
            meta: { deviceClass: 'current', unit: 'A', matter: false, ...nameMeta },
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
        const { name, nameMeta } = named('energy', 'Energy');
        pushCap(
          ep,
          {
            key: `ep${ep.number}:energy`,
            kind: 'energy',
            name,
            readOnly: true,
            meta: { deviceClass: 'energy', unit: 'kWh', matter: true, ...nameMeta },
          },
          { type: 'energy_imported' },
        );
      }
      if (hasExported) {
        const { name, nameMeta } = named('energy_out', 'Energy exported');
        pushCap(
          ep,
          {
            key: `ep${ep.number}:energy_exported`,
            kind: 'energy',
            name,
            readOnly: true,
            meta: { deviceClass: 'energy', unit: 'kWh', matter: false, ...nameMeta },
          },
          { type: 'energy_exported' },
        );
      }
    }

    // 11. Generic Switch (button events).
    if (c.switch) {
      const sw = c.switch;
      const hasMultiPress = Boolean(sw.features.momentarySwitchMultiPress);
      const hasRelease = Boolean(
        sw.features.momentarySwitchRelease || sw.features.actionSwitch || hasMultiPress,
      );
      const { name, nameMeta } = named('button', 'Button');
      pushCap(
        ep,
        {
          key: `ep${ep.number}:button`,
          kind: 'button',
          name,
          readOnly: true,
          meta: { matter: true, ...nameMeta },
        },
        { type: 'button', hasRelease, hasMultiPress },
      );
    }

    // 12. Valve Configuration and Control.
    if (c.valveConfigurationAndControl) {
      const vl = c.valveConfigurationAndControl;
      const hasValveLevel = Boolean(vl.features.level) || vl.attributes.currentLevel !== undefined;
      const isWater =
        ep.deviceTypes.includes(DT_WATER_VALVE) || ep.deviceTypes.includes(DT_IRRIGATION_SYSTEM);
      const { name, nameMeta } = isWater ? named('water_valve', 'Water valve') : named('valve', 'Valve');
      pushCap(
        ep,
        {
          key: `ep${ep.number}:valve`,
          kind: 'valve',
          name,
          readOnly: false,
          meta: {
            deviceClass: isWater ? 'water' : null,
            min: hasValveLevel ? 0 : null,
            max: hasValveLevel ? 100 : null,
            step: hasValveLevel ? (num(vl.attributes.levelStep) ?? 1) : null,
            matter: true,
            ...nameMeta,
          },
        },
        { type: 'valve', hasLevel: hasValveLevel },
      );
    }

    // 13. Air Quality & Concentration Measurements.
    if (c.airQuality) {
      const { name, nameMeta } = named('air_quality', 'Air quality');
      pushCap(
        ep,
        {
          key: `ep${ep.number}:air_quality`,
          kind: 'sensor',
          name,
          readOnly: true,
          meta: { deviceClass: 'aqi', matter: true, ...nameMeta },
        },
        { type: 'air_quality' },
      );
    }

    for (const spec of CONCENTRATION_CLUSTERS) {
      const cm = c[spec.clusterId];
      if (!cm) continue;
      const unitCode = num(cm.attributes.measurementUnit);
      const unit = (unitCode !== null ? CONCENTRATION_UNITS[unitCode] : null) ?? spec.defaultUnit;
      const { name, nameMeta } = named(spec.nameKey, spec.fallbackName);
      pushCap(
        ep,
        {
          key: `ep${ep.number}:${spec.key}`,
          kind: 'sensor',
          name,
          readOnly: true,
          meta: { deviceClass: spec.deviceClass, unit, matter: spec.matter, ...nameMeta },
        },
        { type: 'concentration', clusterId: spec.clusterId, defaultUnit: unit },
      );
    }

    // 14. Power Source (battery on a non-root endpoint).
    if (c.powerSource && hasBatteryPowerSource(c.powerSource)) {
      const { name, nameMeta } = named('battery', 'Battery');
      pushCap(
        ep,
        {
          key: `ep${ep.number}:battery`,
          kind: 'sensor',
          name,
          readOnly: true,
          meta: { deviceClass: 'battery', unit: '%', matter: false, ...nameMeta },
        },
        { type: 'battery' },
      );
    }
  }

  disambiguateNameKeys(capabilities);
  capMatterReadings(capabilities);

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
