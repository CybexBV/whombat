/**
 * `@whombat/core/devices` — unified pure, dependency-free device integration framework shared
 * between Whombat and Whombat Home (docs/platform/plan.md, docs/decisions/shared-platform.md).
 *
 * Every module in `packages/core/src/devices/` is strictly pure TypeScript with zero external
 * dependencies and no Node-only APIs so `sync-platform` can copy the directory byte-for-byte
 * into Whombat Home.
 */
import type { DeviceCapabilityDescriptor, DeviceModelDescriptor } from './framework.js';
import { HOMEWIZARD_DEFAULT_HTTP_PORT, HOMEWIZARD_READ_ONLY_PATHS } from './homewizard.js';
import { MODBUS_DEFAULT_PORT, MODBUS_READ_ONLY_FCS } from './modbus.js';
import { SHELLY_DEFAULT_HTTP_PORT, SHELLY_READ_ONLY_PATHS } from './shelly.js';
import { VICTRON_MODBUS_PORT, type VictronEvcsBlockReading, type VictronEvcsProbeResult } from './victron.js';

export * from './framework.js';
export * from './homewizard.js';
export * from './modbus.js';
export * from './shelly.js';
export * from './victron.js';

export const SHARED_DEVICE_FAMILIES = ['victron', 'modbus', 'shelly', 'homewizard'] as const;
export type SharedDeviceFamily = (typeof SHARED_DEVICE_FAMILIES)[number];

export interface SharedDeviceFamilyMetadata {
  readonly family: SharedDeviceFamily;
  readonly transport: 'modbus_tcp' | 'http_json';
  readonly defaultPort: number;
  readonly readOnlyPaths?: readonly string[];
  readonly readOnlyModbusFcs?: readonly number[];
}

/** Static transport & read-only boundary metadata for every shared device family. */
export const DEVICE_FAMILY_METADATA: Readonly<Record<SharedDeviceFamily, SharedDeviceFamilyMetadata>> = {
  victron: {
    family: 'victron',
    transport: 'modbus_tcp',
    defaultPort: VICTRON_MODBUS_PORT,
    readOnlyModbusFcs: [0x03],
  },
  modbus: {
    family: 'modbus',
    transport: 'modbus_tcp',
    defaultPort: MODBUS_DEFAULT_PORT,
    readOnlyModbusFcs: [...MODBUS_READ_ONLY_FCS],
  },
  shelly: {
    family: 'shelly',
    transport: 'http_json',
    defaultPort: SHELLY_DEFAULT_HTTP_PORT,
    readOnlyPaths: SHELLY_READ_ONLY_PATHS,
  },
  homewizard: {
    family: 'homewizard',
    transport: 'http_json',
    defaultPort: HOMEWIZARD_DEFAULT_HTTP_PORT,
    readOnlyPaths: HOMEWIZARD_READ_ONLY_PATHS,
  },
};

/** Builds a unified `DeviceModelDescriptor` from a decoded standalone Victron EVCS block or probe. */
export function describeVictronEvcsModel(
  source: Pick<
    VictronEvcsBlockReading | VictronEvcsProbeResult,
    'productId' | 'modelInfo' | 'serial' | 'firmware' | 'hasDisplayRegister' | 'hasMinCurrentRegister'
  >,
): DeviceModelDescriptor {
  const features: string[] = [];
  if (source.hasDisplayRegister) features.push('display');
  if (source.hasMinCurrentRegister) features.push('min_current_register');
  const capabilities: DeviceCapabilityDescriptor[] = [
    {
      kind: 'ev_charger',
      ...(features.length > 0 ? { features } : {}),
      controllableHardware: true,
    },
    { kind: 'energy_meter', phases: 3, controllableHardware: false },
  ];
  return {
    family: 'victron',
    model: source.modelInfo?.model ?? 'EV Charging Station',
    modelId: `0x${source.productId.toString(16).toUpperCase().padStart(4, '0')}`,
    firmware: source.firmware,
    serial: source.serial || null,
    capabilities,
  };
}

/** Builds a unified `DeviceModelDescriptor` for a Victron GX gateway from its validated serial. */
export function describeVictronGxModel(serial: string | null): DeviceModelDescriptor {
  return {
    family: 'victron',
    model: 'Victron GX',
    serial,
    capabilities: [
      { kind: 'inverter', controllableHardware: true },
      { kind: 'battery', controllableHardware: false },
      { kind: 'energy_meter', phases: 3, controllableHardware: false },
    ],
  };
}
