// Mapping from a DoorBird door station to Whombat's native house device and capabilities model.
// Matches the Home Assistant bridge's capability kinds (`button` for relays and IR light) and sets
// shared `meta.nameKey` values from `HOUSE_NAME_KEYS` (with `meta.nameNumber` for numbered items) so
// the apps translate Whombat-given names in English and Dutch.
import type { HouseCapabilityState } from '@whombat/core';
import type { NativeCapability, NativeDevice } from '../integration.js';
import type { DoorBirdConfig, DoorBirdInfo } from './types.js';

export const CAMERA_CAPABILITY_KEY = 'camera';
export const MOTION_CAPABILITY_KEY = 'motion';
export const IR_LIGHT_CAPABILITY_KEY = 'ir_light';
export const RELAY_CAPABILITY_PREFIX = 'relay:';

/** Stable station key: normalized 12-char MAC (`PRIMARY_MAC_ADDR` then `WIFI_MAC_ADDR`), else `host:port`. */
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

function parsePositiveInt(raw: string): number | null {
  if (!/^[1-9]\d*$/.test(raw)) return null;
  const n = Number.parseInt(raw, 10);
  return Number.isSafeInteger(n) && n >= 1 ? n : null;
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
    const num = buttons.length > 1 ? parsePositiveInt(param) : null;
    capabilities.push({
      key: doorbellCapabilityKey(param),
      kind: 'button',
      name: buttons.length === 1 && param === '1' ? 'Doorbell' : `Doorbell ${param}`,
      readOnly: true,
      meta: {
        deviceClass: 'doorbell',
        matter: true,
        nameKey: 'doorbell',
        ...(num !== null ? { nameNumber: num } : {}),
      },
    });
  }

  capabilities.push({
    key: MOTION_CAPABILITY_KEY,
    kind: 'binary',
    name: 'Motion',
    readOnly: true,
    meta: { deviceClass: 'motion', matter: true, nameKey: 'motion' },
  });

  capabilities.push({
    key: CAMERA_CAPABILITY_KEY,
    kind: 'camera',
    name: 'Camera',
    readOnly: true,
    meta: { matter: true, nameKey: 'camera' },
  });

  for (const relayId of relays) {
    // Each relay is a pulse door button (`doorKind: 'pulse'`, `deviceClass: 'door'`) gated behind `doors`.
    const relayNum = parsePositiveInt(relayId);
    capabilities.push({
      key: relayCapabilityKey(relayId),
      kind: 'button',
      name: `Door relay ${relayId}`,
      readOnly: false,
      meta: {
        deviceClass: 'door',
        doorKind: 'pulse',
        matter: false,
        ...(relayNum !== null ? { nameKey: 'relay', nameNumber: relayNum } : {}),
      },
    });
  }

  // IR illuminator is a momentary trigger button matching the Home Assistant bridge (no synthetic on/off state).
  capabilities.push({
    key: IR_LIGHT_CAPABILITY_KEY,
    kind: 'button',
    name: 'IR light',
    readOnly: false,
    meta: { matter: false, nameKey: 'ir_light' },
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
  return {
    available,
    stale: !available,
    lastChanged: available ? nowIso : null,
  };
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
      ca.meta.matter !== cb.meta.matter ||
      ca.meta.nameKey !== cb.meta.nameKey ||
      ca.meta.nameNumber !== cb.meta.nameNumber
    ) {
      return false;
    }
  }
  return true;
}
