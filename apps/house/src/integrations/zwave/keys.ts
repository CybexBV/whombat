// Stable device and capability keys derived from Z-Wave node ids and value ids (CC, endpoint, property, propertyKey),
// so every capability keeps its identity across restarts and renames.

export interface ZwaveValueKeyParts {
  commandClass: number;
  endpoint?: number;
  property: string | number;
  propertyKey?: string | number;
}

/** Device key for the Z-Wave controller itself (used for inclusion/exclusion controls). */
export const CONTROLLER_DEVICE_KEY = 'controller';

/** Owner-only capability keys exposed on the Z-Wave controller device. */
export const CONTROLLER_CAP_KEYS = {
  include: 'controller:include',
  exclude: 'controller:exclude',
  stopPairing: 'controller:stop_pairing',
  s2Grant: 'controller:s2_grant',
  s2Pin: 'controller:s2_pin',
  pairingStatus: 'controller:pairing_status',
} as const;

export function nodeDeviceKey(nodeId: number): string {
  return `node:${nodeId}`;
}

export function parseNodeIdFromDeviceKey(deviceKey: string): number | null {
  const m = /^node:(\d+)$/.exec(deviceKey);
  if (!m) return null;
  const id = Number(m[1]);
  return Number.isInteger(id) && id >= 1 ? id : null;
}

function encodePart(part: string | number): string {
  return encodeURIComponent(String(part));
}

/**
 * Builds a deterministic capability key from a node id and Z-Wave ValueID tuple:
 * `node:<nodeId>:cc<cc>:ep<endpoint>:<property>[:<propertyKey>]`.
 */
export function valueCapabilityKey(nodeId: number, valueId: ZwaveValueKeyParts): string {
  const ep = valueId.endpoint ?? 0;
  const base = `node:${nodeId}:cc${valueId.commandClass}:ep${ep}:${encodePart(valueId.property)}`;
  return valueId.propertyKey !== undefined ? `${base}:${encodePart(valueId.propertyKey)}` : base;
}

/** Normalizes a ValueID lookup key within a single node (CC + endpoint + property + optional propertyKey). */
export function valueLookupKey(valueId: ZwaveValueKeyParts): string {
  const ep = valueId.endpoint ?? 0;
  const base = `${valueId.commandClass}:${ep}:${String(valueId.property)}`;
  return valueId.propertyKey !== undefined ? `${base}:${String(valueId.propertyKey)}` : base;
}
