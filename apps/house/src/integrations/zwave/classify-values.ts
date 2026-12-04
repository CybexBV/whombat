// Pure Z-Wave device-class, sensor, meter, binary sensor, and notification classification tables.
import type { HouseNameKey } from '@whombat/core';
import {
  asNumber,
  type ZwaveDeviceClassInfo,
  type ZwaveNodeSnapshot,
  type ZwaveValueEntry,
} from './state.js';

export const GENERIC_WINDOW_COVERING = 0x09;
export const GENERIC_BINARY_SWITCH = 0x10;
export const GENERIC_MULTILEVEL_SWITCH = 0x11;
export const GENERIC_ENTRY_CONTROL = 0x40;

export const SPECIFIC_BIN_TUNABLE_COLOR = 0x02;
export const SPECIFIC_BIN_POWER_STRIP = 0x04;
export const SPECIFIC_BIN_VALVE = 0x06;
export const SPECIFIC_BIN_IRRIGATION = 0x07;

export const SPECIFIC_ML_MOTOR_CLASSES = new Set([0x03, 0x05, 0x06, 0x07]);
export const SPECIFIC_ML_FAN = 0x08;

export const SPECIFIC_ENTRY_DOOR = 0x05;
export const SPECIFIC_ENTRY_GATE = 0x06;
export const SPECIFIC_ENTRY_BARRIER_CLASSES = new Set([0x07, 0x08, 0x09]);

const PLUG_LABEL_RE =
  /\b(wall\s*plug|smart\s*plug|power\s*plug|plug-?in|outlet|power\s*strip|smart\s*socket|wall\s*socket)\b/i;

export function isPlugDevice(snapshot: ZwaveNodeSnapshot, dc: ZwaveDeviceClassInfo | null): boolean {
  if (dc?.genericKey === GENERIC_BINARY_SWITCH && dc.specificKey === SPECIFIC_BIN_POWER_STRIP) {
    return true;
  }
  const text = `${snapshot.model ?? ''} ${snapshot.description ?? ''}`;
  return PLUG_LABEL_RE.test(text);
}

export function inferCoverDeviceClass(dc: ZwaveDeviceClassInfo | null): string {
  if (dc?.genericKey === GENERIC_ENTRY_CONTROL) {
    if (dc.specificKey === SPECIFIC_ENTRY_DOOR) return 'door';
    if (dc.specificKey === SPECIFIC_ENTRY_GATE) return 'gate';
    if (SPECIFIC_ENTRY_BARRIER_CLASSES.has(dc.specificKey)) return 'garage';
  }
  return 'blind';
}

export function isMultilevelCover(dc: ZwaveDeviceClassInfo | null): boolean {
  if (!dc) return false;
  if (dc.genericKey === GENERIC_WINDOW_COVERING) return true;
  if (dc.genericKey === GENERIC_MULTILEVEL_SWITCH && SPECIFIC_ML_MOTOR_CLASSES.has(dc.specificKey)) {
    return true;
  }
  if (
    dc.genericKey === GENERIC_ENTRY_CONTROL &&
    (dc.specificKey === SPECIFIC_ENTRY_DOOR ||
      dc.specificKey === SPECIFIC_ENTRY_GATE ||
      SPECIFIC_ENTRY_BARRIER_CLASSES.has(dc.specificKey))
  ) {
    return true;
  }
  return false;
}

interface SensorClassInfo {
  kind: 'sensor' | 'energy';
  deviceClass: string | null;
  nameKey?: HouseNameKey;
  matter: boolean;
  priority: number;
}

export function classifyMultilevelSensor(entry: ZwaveValueEntry): SensorClassInfo {
  const sensorType = asNumber(entry.metadata?.ccSpecific?.sensorType);
  const prop = String(entry.property).toLowerCase();

  if (sensorType === 1 || prop === 'air temperature') {
    return { kind: 'sensor', deviceClass: 'temperature', nameKey: 'temperature', matter: true, priority: 2 };
  }
  if (
    sensorType === 23 ||
    sensorType === 24 ||
    sensorType === 11 ||
    prop.includes('temperature') ||
    prop === 'dew point'
  ) {
    return { kind: 'sensor', deviceClass: 'temperature', nameKey: 'temperature', matter: false, priority: 4 };
  }
  if (sensorType === 5 || prop === 'humidity') {
    return { kind: 'sensor', deviceClass: 'humidity', nameKey: 'humidity', matter: true, priority: 2 };
  }
  if (sensorType === 3 || prop === 'illuminance') {
    return { kind: 'sensor', deviceClass: 'illuminance', nameKey: 'illuminance', matter: true, priority: 2 };
  }
  if (sensorType === 4 || prop === 'power') {
    return { kind: 'energy', deviceClass: 'power', nameKey: 'power', matter: true, priority: 2 };
  }
  if (sensorType === 17 || prop.includes('carbon dioxide') || prop.includes('co2')) {
    return { kind: 'sensor', deviceClass: 'carbon_dioxide', nameKey: 'co2', matter: true, priority: 2 };
  }
  if (sensorType === 40 || prop.includes('carbon monoxide')) {
    return { kind: 'sensor', deviceClass: 'carbon_monoxide', nameKey: 'co', matter: true, priority: 1 };
  }
  if (sensorType === 35 || prop.includes('particulate matter 2.5')) {
    return { kind: 'sensor', deviceClass: 'pm25', nameKey: 'pm25', matter: true, priority: 2 };
  }
  if (sensorType === 31 || prop === 'moisture') {
    return { kind: 'sensor', deviceClass: 'moisture', nameKey: 'water_leak', matter: true, priority: 1 };
  }
  if (sensorType === 8 || sensorType === 9 || prop.includes('pressure')) {
    return { kind: 'sensor', deviceClass: 'pressure', nameKey: 'pressure', matter: false, priority: 4 };
  }
  if (sensorType === 15 || prop === 'voltage') {
    return { kind: 'sensor', deviceClass: 'voltage', nameKey: 'voltage', matter: false, priority: 4 };
  }
  if (sensorType === 16 || prop === 'current') {
    return { kind: 'sensor', deviceClass: 'current', nameKey: 'current', matter: false, priority: 4 };
  }
  return { kind: 'sensor', deviceClass: null, matter: false, priority: 5 };
}

export function classifyMeter(entry: ZwaveValueEntry): {
  kind: 'energy' | 'sensor';
  metric?: 'power' | 'energy';
  deviceClass: string | null;
  nameKey?: HouseNameKey;
  matter: boolean;
  priority: number;
} | null {
  if (entry.property !== 'value') return null;
  const meterType = asNumber(entry.metadata?.ccSpecific?.meterType);
  const scale = asNumber(entry.metadata?.ccSpecific?.scale);
  const unit = (entry.metadata?.unit ?? '').trim();

  // Electric power (W / kW).
  if (unit === 'W' || unit === 'kW' || (meterType === 1 && scale === 2)) {
    return {
      kind: 'energy',
      metric: 'power',
      deviceClass: 'power',
      nameKey: 'power',
      matter: true,
      priority: 2,
    };
  }
  // Electric, Heating, or Cooling energy (kWh / Wh).
  if (unit === 'kWh' || unit === 'Wh' || (meterType === 1 && scale === 0)) {
    return {
      kind: 'energy',
      metric: 'energy',
      deviceClass: 'energy',
      nameKey: 'energy',
      matter: true,
      priority: 2,
    };
  }
  if (unit === 'V' || (meterType === 1 && scale === 4)) {
    return { kind: 'sensor', deviceClass: 'voltage', nameKey: 'voltage', matter: false, priority: 4 };
  }
  if (unit === 'A' || (meterType === 1 && scale === 5)) {
    return { kind: 'sensor', deviceClass: 'current', nameKey: 'current', matter: false, priority: 4 };
  }
  if (meterType === 2) {
    return { kind: 'sensor', deviceClass: 'gas', nameKey: 'gas', matter: true, priority: 2 };
  }
  if (meterType === 3) {
    return { kind: 'sensor', deviceClass: 'water', nameKey: 'water', matter: true, priority: 2 };
  }
  return { kind: 'sensor', deviceClass: null, matter: false, priority: 5 };
}

interface BinaryClassInfo {
  deviceClass: string | null;
  nameKey?: HouseNameKey;
  isContact: boolean;
  matter: boolean;
  priority: number;
}

export function classifyBinarySensor(property: string): BinaryClassInfo {
  switch (property.toLowerCase()) {
    case 'door/window':
      return { deviceClass: 'door', nameKey: 'contact', isContact: true, matter: true, priority: 1 };
    case 'motion':
      return { deviceClass: 'motion', nameKey: 'motion', isContact: false, matter: true, priority: 2 };
    case 'water':
      return { deviceClass: 'moisture', nameKey: 'water_leak', isContact: false, matter: true, priority: 1 };
    case 'smoke':
      return { deviceClass: 'smoke', nameKey: 'smoke', isContact: false, matter: true, priority: 1 };
    case 'co':
      return { deviceClass: 'carbon_monoxide', nameKey: 'co', isContact: false, matter: true, priority: 1 };
    case 'co2':
      return { deviceClass: 'gas', nameKey: 'co2', isContact: false, matter: true, priority: 1 };
    case 'heat':
      return { deviceClass: 'heat', nameKey: 'heat', isContact: false, matter: true, priority: 1 };
    case 'freeze':
      return { deviceClass: 'cold', nameKey: 'cold', isContact: false, matter: true, priority: 1 };
    case 'tilt':
      return { deviceClass: 'opening', nameKey: 'contact', isContact: true, matter: true, priority: 2 };
    case 'glass break':
      return { deviceClass: 'vibration', nameKey: 'vibration', isContact: false, matter: true, priority: 1 };
    case 'tamper':
      return { deviceClass: 'tamper', nameKey: 'tamper', isContact: false, matter: false, priority: 4 };
    default:
      return { deviceClass: null, isContact: false, matter: false, priority: 5 };
  }
}

interface NotificationClassInfo extends BinaryClassInfo {
  mode: 'notification_nonzero' | 'notification_door_state' | 'notification_opening' | 'notification_mains';
}

export function classifyNotification(entry: ZwaveValueEntry): NotificationClassInfo | null {
  const prop = String(entry.property);
  const propKey = entry.propertyKey !== undefined ? String(entry.propertyKey) : '';
  if (!propKey) return null;

  const p = prop.toLowerCase();
  const k = propKey.toLowerCase();

  if (p === 'access control') {
    if (k === 'door state' || k === 'door state (simple)') {
      return {
        deviceClass: 'door',
        nameKey: 'contact',
        isContact: true,
        matter: true,
        priority: 1,
        mode: 'notification_door_state',
      };
    }
    if (k === 'opening state') {
      return {
        deviceClass: 'door',
        nameKey: 'contact',
        isContact: true,
        matter: true,
        priority: 1,
        mode: 'notification_opening',
      };
    }
    if (k === 'door tilt state') {
      return {
        deviceClass: 'window',
        nameKey: 'contact',
        isContact: true,
        matter: false,
        priority: 4,
        mode: 'notification_opening',
      };
    }
    if (k === 'lock state') {
      return {
        deviceClass: 'problem',
        nameKey: 'problem',
        isContact: false,
        matter: false,
        priority: 4,
        mode: 'notification_nonzero',
      };
    }
    if (k === 'barrier safety beam obstacle status') {
      return {
        deviceClass: 'safety',
        nameKey: 'safety',
        isContact: false,
        matter: false,
        priority: 4,
        mode: 'notification_nonzero',
      };
    }
    return null;
  }

  if (p === 'home security') {
    if (k === 'motion sensor status') {
      return {
        deviceClass: 'motion',
        nameKey: 'motion',
        isContact: false,
        matter: true,
        priority: 2,
        mode: 'notification_nonzero',
      };
    }
    if (k === 'sensor status') {
      return {
        deviceClass: 'safety',
        nameKey: 'safety',
        isContact: false,
        matter: true,
        priority: 1,
        mode: 'notification_nonzero',
      };
    }
    if (k === 'cover status') {
      return {
        deviceClass: 'tamper',
        nameKey: 'tamper',
        isContact: false,
        matter: false,
        priority: 4,
        mode: 'notification_nonzero',
      };
    }
    return null;
  }

  if (p === 'water alarm' && k === 'sensor status') {
    return {
      deviceClass: 'moisture',
      nameKey: 'water_leak',
      isContact: false,
      matter: true,
      priority: 1,
      mode: 'notification_nonzero',
    };
  }
  if (p === 'smoke alarm' && k === 'sensor status') {
    return {
      deviceClass: 'smoke',
      nameKey: 'smoke',
      isContact: false,
      matter: true,
      priority: 1,
      mode: 'notification_nonzero',
    };
  }
  if (p === 'co alarm' && k === 'sensor status') {
    return {
      deviceClass: 'carbon_monoxide',
      nameKey: 'co',
      isContact: false,
      matter: true,
      priority: 1,
      mode: 'notification_nonzero',
    };
  }
  if (p === 'co2 alarm' && k === 'sensor status') {
    return {
      deviceClass: 'gas',
      nameKey: 'co2',
      isContact: false,
      matter: true,
      priority: 1,
      mode: 'notification_nonzero',
    };
  }
  if (p === 'heat alarm' && k === 'heat sensor status') {
    return {
      deviceClass: 'heat',
      nameKey: 'heat',
      isContact: false,
      matter: true,
      priority: 1,
      mode: 'notification_nonzero',
    };
  }
  if (p === 'gas alarm' && (k === 'combustible gas status' || k === 'toxic gas status')) {
    return {
      deviceClass: 'gas',
      nameKey: 'gas',
      isContact: false,
      matter: true,
      priority: 1,
      mode: 'notification_nonzero',
    };
  }
  if (p === 'power management') {
    if (k === 'mains status') {
      return {
        deviceClass: 'power',
        nameKey: 'power',
        isContact: false,
        matter: false,
        priority: 4,
        mode: 'notification_mains',
      };
    }
    if (k === 'over-current status' || k === 'over-voltage status' || k === 'over-load status') {
      return {
        deviceClass: 'problem',
        nameKey: 'problem',
        isContact: false,
        matter: false,
        priority: 4,
        mode: 'notification_nonzero',
      };
    }
    return null;
  }
  if (p === 'system' && (k === 'hardware status' || k === 'software status')) {
    return {
      deviceClass: 'problem',
      nameKey: 'problem',
      isContact: false,
      matter: false,
      priority: 4,
      mode: 'notification_nonzero',
    };
  }
  return null;
}
