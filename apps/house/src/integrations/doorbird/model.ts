// Mapping from a DoorBird door station to Whombat's native house device and capabilities model.
// Matches the Home Assistant bridge's capability kinds (`button` for relays and IR light), sets
// shared `meta.nameKey` values from `HOUSE_NAME_KEYS` (with `meta.nameNumber` for numbered items),
// and keeps an unnumbered `doorbell` capability on multi-button stations so buttonless `monitor.cgi`
// rings are never misattributed to "Doorbell 1".
import type { HouseCapabilityState } from '@whombat/core';
import type { NativeCapability, NativeDevice } from '../integration.js';
import type { DoorBirdConfig, DoorBirdInfo } from './types.js';

export const DOORBELL_CAPABILITY_KEY = 'doorbell';
export const CAMERA_CAPABILITY_KEY = 'camera';
export const MOTION_CAPABILITY_KEY = 'motion';
export const IR_LIGHT_CAPABILITY_KEY = 'ir_light';
export const RELAY_CAPABILITY_PREFIX = 'relay:';

/** Stable station key: normalized 12-char MAC (`PRIMARY_MAC_ADDR` then `WIFI_MAC_ADDR`), else host. */
export function deviceKeyFor(config: Pick<DoorBirdConfig, 'mac' | 'host'>): string {
  return config.mac ?? config.host;
}

/**
 * Capability key for a doorbell ring:
 * - `null` (unnumbered `monitor.cgi` ring) always maps to the buttonless `doorbell` capability.
 * - Single-button stations map button `1` to `doorbell`.
 * - Multi-button stations map explicit button `param` to `doorbell:<param>`.
 */
export function doorbellCapabilityKey(param: string | null, multiButton: boolean): string {
  if (param === null) return DOORBELL_CAPABILITY_KEY;
  const clean = param.trim();
  if (!clean) return DOORBELL_CAPABILITY_KEY;
  if (!multiButton && clean === '1') return DOORBELL_CAPABILITY_KEY;
  return `doorbell:${clean}`;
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
  const multiButton = buttons.length > 1 || (buttons.length === 1 && buttons[0] !== '1');
  const relays = info ? info.relays : config.relays;
  const model = info?.deviceType ?? config.deviceType ?? null;
  const name = model ?? `DoorBird (${config.host})`;
  // Home Assistant 2026.12.0 (`homeassistant/components/doorbird/camera.py`, `button.py`, `event.py`):
  // camera and button entities use `{MAC_UPPER}_live`, `{MAC_UPPER}_{relayId}`, and `{MAC_UPPER}___ir_light__`.
  // Event entities (`doorbell`, `motion`) build `{MAC_UPPER}_{station_slug}_{event_name}` from the user-chosen
  // Home Assistant station name and options-flow event list, so they cannot be built here.
  const rawHaMac = config.mac ? config.mac.replace(/[^0-9a-f]/gi, '').toUpperCase() : '';
  const haMac = rawHaMac.length === 12 ? rawHaMac : null;

  const capabilities: NativeCapability[] = [];

  // Always include the buttonless `doorbell` capability: it is the sole bell on 1-button stations
  // and receives unnumbered `monitor.cgi` rings on multi-button stations (never "Doorbell 1").
  capabilities.push({
    key: DOORBELL_CAPABILITY_KEY,
    kind: 'button',
    name: 'Doorbell',
    readOnly: true,
    meta: {
      deviceClass: 'doorbell',
      matter: true,
      nameKey: 'doorbell',
    },
  });

  if (multiButton) {
    for (const param of buttons) {
      const num = parsePositiveInt(param);
      capabilities.push({
        key: doorbellCapabilityKey(param, true),
        kind: 'button',
        name: `Doorbell ${param}`,
        readOnly: true,
        meta: {
          deviceClass: 'doorbell',
          matter: true,
          nameKey: 'doorbell',
          ...(num !== null ? { nameNumber: num } : {}),
        },
      });
    }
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
    ...(haMac ? { haUniqueIds: [`${haMac}_live`] } : {}),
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
      ...(haMac ? { haUniqueIds: [`${haMac}_${relayId}`] } : {}),
    });
  }

  // IR illuminator is a momentary trigger button matching the Home Assistant bridge (no synthetic on/off state).
  capabilities.push({
    key: IR_LIGHT_CAPABILITY_KEY,
    kind: 'button',
    name: 'IR light',
    readOnly: false,
    meta: { matter: false, nameKey: 'ir_light' },
    ...(haMac ? { haUniqueIds: [`${haMac}___ir_light__`] } : {}),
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
      ca.meta.nameNumber !== cb.meta.nameNumber ||
      ca.channel !== cb.channel ||
      (ca.haUniqueIds?.length ?? 0) !== (cb.haUniqueIds?.length ?? 0) ||
      (ca.haUniqueIds !== undefined &&
        cb.haUniqueIds !== undefined &&
        ca.haUniqueIds.some((u, idx) => u !== cb.haUniqueIds?.[idx]))
    ) {
      return false;
    }
  }
  return true;
}
