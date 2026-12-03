// Shared pure Matter snapshot and capability-binding types used by cluster mapping, state projection, and
// action planning.
import type { HouseActionErrorCode, HouseCapabilityKind, HouseCapabilityState } from '@whombat/core';
import type { NativeCapability, NativeDevice } from '../integration.js';

export interface MatterClusterSnapshot {
  /** Matter cluster behavior id in camelCase (e.g. `onOff`, `levelControl`, `doorLock`). */
  id: string;
  /** Activated cluster features (camelCase keys as reported by matter.js `featuresOf`). */
  features: Record<string, boolean>;
  /** Current cluster attribute values. */
  attributes: Record<string, unknown>;
}

export interface MatterEndpointSnapshot {
  number: number;
  /** Matter device type ids from Descriptor.deviceTypeList. */
  deviceTypes: number[];
  /** Child endpoint numbers from Descriptor.partsList. */
  partsList?: number[];
  /** Cluster snapshots keyed by camelCase cluster behavior id. */
  clusters: Record<string, MatterClusterSnapshot>;
}

export interface MatterNodeSnapshot {
  /** Operational Matter node id as a decimal string. */
  nodeId: string;
  /** True while the controller has an active session/subscription with this node. */
  connected: boolean;
  /** All endpoints of the node, including root endpoint 0. */
  endpoints: MatterEndpointSnapshot[];
}

export interface MappedCapabilityBinding {
  deviceKey: string;
  capability: NativeCapability;
  endpointNumber: number;
  kind: HouseCapabilityKind;
  /** Discriminator for which Matter cluster family drives this capability. */
  driver: CapabilityDriver;
}

export type CapabilityDriver =
  | {
      type: 'light';
      hasOnOff: boolean;
      hasLevel: boolean;
      hasColor: boolean;
      hasColorTemp: boolean;
      hasXy: boolean;
      hasHueSat: boolean;
      minMireds: number | null;
      maxMireds: number | null;
    }
  | { type: 'switch' }
  | { type: 'cover'; supportsPosition: boolean; supportsTilt: boolean }
  | { type: 'climate'; hasHeating: boolean; hasCooling: boolean; hasAuto: boolean }
  | { type: 'lock'; needsCode: boolean; hasUnbolting: boolean }
  | { type: 'door_contact' }
  | { type: 'fan' }
  | { type: 'occupancy' }
  | { type: 'temperature' }
  | { type: 'humidity' }
  | { type: 'illuminance' }
  | { type: 'pressure' }
  | { type: 'boolean_state'; inverted: boolean; isContact: boolean }
  | { type: 'smoke' }
  | { type: 'co' }
  | { type: 'battery_alert' }
  | { type: 'hardware_fault' }
  | { type: 'power' }
  | { type: 'voltage' }
  | { type: 'current' }
  | { type: 'energy_imported' }
  | { type: 'energy_exported' }
  | { type: 'button'; hasRelease: boolean; hasMultiPress: boolean }
  | { type: 'valve'; hasLevel: boolean }
  | { type: 'air_quality' }
  | { type: 'concentration'; clusterId: string; defaultUnit: string | null }
  | { type: 'battery' };

export interface MappedNodeResult {
  devices: NativeDevice[];
  /** Bindings keyed by `${deviceKey}::${capabilityKey}`. */
  bindings: Map<string, MappedCapabilityBinding>;
  /** Initial states keyed by `${deviceKey}::${capabilityKey}`. */
  states: Map<string, HouseCapabilityState>;
}

/** One cluster command or attribute write to execute against a Matter endpoint. */
export type MatterOperation =
  | {
      kind: 'command';
      endpointNumber: number;
      cluster: string;
      command: string;
      args?: Record<string, unknown>;
    }
  | {
      kind: 'write';
      endpointNumber: number;
      cluster: string;
      values: Record<string, unknown>;
    };

export type PlanActionResult =
  | { ok: true; operations: MatterOperation[]; isDoor: boolean }
  | { ok: false; errorCode: HouseActionErrorCode; detail?: string };

export const CONCENTRATION_UNITS: Record<number, string> = {
  0: 'ppm',
  1: 'ppb',
  2: 'ppt',
  3: 'mg/m³',
  4: 'µg/m³',
  5: 'ng/m³',
  6: 'particles/m³',
  7: 'Bq/m³',
};

export function bindingId(deviceKey: string, capabilityKey: string): string {
  return `${deviceKey}::${capabilityKey}`;
}

export function str(v: unknown): string | null {
  return typeof v === 'string' && v.trim() ? v.trim() : null;
}

export function num(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'bigint') {
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

export function bool(v: unknown): boolean | null {
  return typeof v === 'boolean' ? v : null;
}
