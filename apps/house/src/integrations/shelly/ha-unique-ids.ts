// Home Assistant 2026.12.0 `unique_id` helpers for Shelly Gen2/3/4 RPC and Shelly BLU (BTHome) entities.
import { normalizeMac } from './models.js';

/** Formats a Shelly MAC as 12 uppercase hex chars (matching HA `shelly` `coordinator.mac`). */
export function haShellyMac(raw: string): string | null {
  const norm = normalizeMac(raw);
  return norm ? norm.toUpperCase() : null;
}

/** Formats a 12-hex BLE MAC as uppercase colon-separated hex (matching HA `bthome` `address`). */
export function haColonMac(norm12: string): string {
  const u = norm12.toUpperCase();
  return `${u.slice(0, 2)}:${u.slice(2, 4)}:${u.slice(4, 6)}:${u.slice(6, 8)}:${u.slice(8, 10)}:${u.slice(10, 12)}`;
}

/**
 * Home Assistant 2026.12.0 (`homeassistant/components/shelly/sensor.py`, `RPC_SENSORS`):
 * metering sensors on switch/cover keep short legacy suffixes (`-power`, `-energy`, `-voltage`, `-current`, `-freq`,
 * `-temperature`, `-ret_energy`), while light/cct/rgb/rgbw/rgbcct/pm1 append `_{component}` (e.g. `-power_pm1`).
 */
export function rpcMeterHaUniqueId(
  haMac: string | null,
  prefix: string,
  compType: string,
  metric: 'power' | 'energy' | 'ret_energy' | 'voltage' | 'current' | 'frequency' | 'temperature',
): string | null {
  if (!haMac) return null;
  const legacyShort = compType === 'switch' || compType === 'cover';
  switch (metric) {
    case 'power':
      return `${haMac}-${prefix}-${legacyShort ? 'power' : `power_${compType}`}`;
    case 'energy':
      return `${haMac}-${prefix}-${legacyShort ? 'energy' : `energy_${compType}`}`;
    case 'ret_energy':
      if (compType === 'switch') return `${haMac}-${prefix}-ret_energy`;
      if (compType === 'pm1') return `${haMac}-${prefix}-ret_energy_pm1`;
      return null;
    case 'voltage':
      if (legacyShort) return `${haMac}-${prefix}-voltage`;
      if (compType === 'rgbcct') return null;
      return `${haMac}-${prefix}-voltage_${compType}`;
    case 'current':
      if (legacyShort) return `${haMac}-${prefix}-current`;
      if (compType === 'rgbcct') return null;
      return `${haMac}-${prefix}-current_${compType}`;
    case 'frequency':
      if (legacyShort) return `${haMac}-${prefix}-freq`;
      if (compType === 'pm1') return `${haMac}-${prefix}-freq_pm1`;
      return null;
    case 'temperature':
      if (legacyShort) return `${haMac}-${prefix}-temperature`;
      if (compType === 'pm1' || compType === 'rgbcct') return null;
      return `${haMac}-${prefix}-temperature_${compType}`;
  }
}
