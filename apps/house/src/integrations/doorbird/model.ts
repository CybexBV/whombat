// Mapping from a DoorBird door station to Whombat's native house device and capabilities model.
import type { HouseCapabilityState } from '@whombat/core';
import type { NativeCapability, NativeDevice } from '../integration.js';
import type { DoorBirdConfig, DoorBirdInfo } from './types.js';

export const CAMERA_CAPABILITY_KEY = 'camera';
export const MOTION_CAPABILITY_KEY = 'motion';
export const IR_LIGHT_CAPABILITY_KEY = 'ir_light';
export const RELAY_CAPABILITY_PREFIX = 'relay:';

export function deviceKeyFor(config: Pick<DoorBirdConfig, 'mac' | 'host' | 'port'>): string {
  return config.mac ?? `${config.host}:${config.port}`;
}

export function doorbellCapabilityKey(param: string): string {
  const clean = param.trim() || '1';
  return clean === '1' ? 'doorbell' : `doorbell:${clean}`;
}

export function relayCapabilityKey(relayId: string): string {
  return `${RELAY_CAPABILITY_PREFIX}${relayId}`;
}

export function relayIdFromCapabilityKey(capabilityKey: string): string | null {
  if (!capabilityKey.startsWith(RELAY_CAPABILITY_PREFIX)) return null;
  const id = capabilityKey.slice(RELAY_CAPABILITY_PREFIX.length);
  return id || null;
}

/** Builds the single `NativeDevice` representing a DoorBird station and all its capabilities. */
export function buildDoorBirdDevice(
  config: DoorBirdConfig,
  info: Pick<DoorBirdInfo, 'deviceType' | 'relays'> | null,
  doorbellParams: readonly string[],
): NativeDevice {
  const buttons = doorbellParams.length > 0 ? [...doorbellParams] : ['1'];
  const relays = info ? info.relays : config.relays;
  const model = info?.deviceType ?? config.deviceType ?? null;
  const name = model ?? `DoorBird (${config.host})`;

  const capabilities: NativeCapability[] = [];

  for (const param of buttons) {
    capabilities.push({
      key: doorbellCapabilityKey(param),
      kind: 'button',
      name: buttons.length === 1 && param === '1' ? 'Doorbell' : `Doorbell ${param}`,
      readOnly: true,
      meta: { deviceClass: 'doorbell', matter: true },
    });
  }

  capabilities.push({
    key: MOTION_CAPABILITY_KEY,
    kind: 'binary',
    name: 'Motion',
    readOnly: true,
    meta: { deviceClass: 'motion', matter: true },
  });

  capabilities.push({
    key: CAMERA_CAPABILITY_KEY,
    kind: 'camera',
    name: 'Camera',
    readOnly: true,
    meta: { matter: true },
  });

  for (const relayId of relays) {
    // Each relay is marked as a pulse door so the server gates it behind the `doors` permission.
    capabilities.push({
      key: relayCapabilityKey(relayId),
      kind: 'switch',
      name: `Door relay ${relayId}`,
      readOnly: false,
      meta: { deviceClass: 'door', doorKind: 'pulse', matter: true },
    });
  }

  capabilities.push({
    key: IR_LIGHT_CAPABILITY_KEY,
    kind: 'switch',
    name: 'IR light',
    readOnly: false,
    meta: { matter: true },
  });

  return {
    key: deviceKeyFor(config),
    name: name.slice(0, 120),
    manufacturer: 'DoorBird',
    model,
    suggestedRoom: null,
    capabilities,
  };
}

/** Builds the initial capability states for a DoorBird device. */
export function initialStatesForDevice(
  device: NativeDevice,
  available: boolean,
  nowIso: string,
): Map<string, HouseCapabilityState> {
  const states = new Map<string, HouseCapabilityState>();
  for (const cap of device.capabilities) {
    states.set(cap.key, initialStateForCapability(cap, available, nowIso));
  }
  return states;
}

export function initialStateForCapability(
  cap: NativeCapability,
  available: boolean,
  nowIso: string,
): HouseCapabilityState {
  if (cap.kind === 'button') {
    return { available, stale: !available, lastChanged: null, lastPressedAt: null };
  }
  if (cap.kind === 'binary') {
    return {
      available,
      stale: !available,
      lastChanged: available ? nowIso : null,
      value: false,
    };
  }
  if (cap.kind === 'camera') {
    return {
      available,
      stale: !available,
      lastChanged: available ? nowIso : null,
    };
  }
  if (cap.key === IR_LIGHT_CAPABILITY_KEY) {
    return {
      available,
      stale: !available,
      lastChanged: available ? nowIso : null,
      on: false,
    };
  }
  // Pulse door relays have no on/off state of their own (only a paired contact sensor gives state).
  return { available, stale: !available, lastChanged: null, on: null };
}

/** Compares two device snapshots so periodic polls emit `events.devices` only on actual changes. */
export function devicesEqual(a: NativeDevice, b: NativeDevice): boolean {
  if (
    a.key !== b.key ||
    a.name !== b.name ||
    a.manufacturer !== b.manufacturer ||
    a.model !== b.model ||
    a.suggestedRoom !== b.suggestedRoom ||
    a.capabilities.length !== b.capabilities.length
  ) {
    return false;
  }
  for (let i = 0; i < a.capabilities.length; i++) {
    const ca = a.capabilities[i];
    const cb = b.capabilities[i];
    if (
      !ca ||
      !cb ||
      ca.key !== cb.key ||
      ca.kind !== cb.kind ||
      ca.name !== cb.name ||
      ca.readOnly !== cb.readOnly ||
      ca.meta.deviceClass !== cb.meta.deviceClass ||
      ca.meta.doorKind !== cb.meta.doorKind ||
      ca.meta.matter !== cb.meta.matter
    ) {
      return false;
    }
  }
  return true;
}
