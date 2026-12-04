// Z-Wave Command Class constants, node/binding snapshot types, converters, and capability state computation.
import type { HouseCapabilityState, HouseCoverState, HouseLockState, HouseRgb } from '@whombat/core';
import type { ZWaveNode } from 'zwave-js';
import type { NativeDevice } from '../integration.js';
import {
  CONTROLLER_CAP_KEYS,
  CONTROLLER_DEVICE_KEY,
  valueLookupKey,
  type ZwaveValueKeyParts,
} from './keys.js';

/** Z-Wave Command Class numeric identifiers used by the mapper and action runner. */
export const ZWAVE_CC = {
  BinarySensor: 0x30,
  MultilevelSensor: 0x31,
  Meter: 0x32,
  ColorSwitch: 0x33,
  BinarySwitch: 0x25,
  MultilevelSwitch: 0x26,
  ThermostatMode: 0x40,
  ThermostatOperatingState: 0x42,
  ThermostatSetpoint: 0x43,
  CentralScene: 0x5b,
  DoorLock: 0x62,
  BarrierOperator: 0x66,
  WindowCovering: 0x6a,
  Configuration: 0x70,
  Notification: 0x71,
  Battery: 0x80,
  Indicator: 0x87,
} as const;

export const ZWAVE_COLOR_COMPONENT = {
  WarmWhite: 0,
  ColdWhite: 1,
  Red: 2,
  Green: 3,
  Blue: 4,
} as const;

export const ZWAVE_DOOR_LOCK_MODE = {
  Unsecured: 0x00,
  UnsecuredWithTimeout: 0x01,
  InsideUnsecured: 0x10,
  InsideUnsecuredWithTimeout: 0x11,
  OutsideUnsecured: 0x20,
  OutsideUnsecuredWithTimeout: 0x21,
  Unknown: 0xfe,
  Secured: 0xff,
} as const;

export const ZWAVE_BARRIER_STATE = {
  Closed: 0x00,
  Closing: 0xfc,
  Stopped: 0xfd,
  Opening: 0xfe,
  Open: 0xff,
} as const;

const DEFAULT_MIN_COLOR_TEMP_K = 2700;
const DEFAULT_MAX_COLOR_TEMP_K = 6500;

export const THERMOSTAT_MODE_TO_HA: Readonly<Record<number, string>> = {
  0: 'off',
  1: 'heat',
  2: 'cool',
  3: 'auto',
  4: 'heat',
  6: 'fan_only',
  7: 'heat',
  8: 'dry',
  10: 'heat_cool',
  11: 'heat',
  12: 'cool',
  13: 'heat',
  15: 'heat',
};

// Preferred Z-Wave ThermostatMode numbers when translating an HA mode string back to Z-Wave.
const HA_MODE_TO_THERMOSTAT_MODES: Readonly<Record<string, readonly number[]>> = {
  off: [0],
  heat: [1, 11, 7, 4, 15, 13],
  cool: [2, 12],
  auto: [3, 10],
  heat_cool: [10, 3],
  dry: [8],
  fan_only: [6],
};

// Z-Wave ThermostatOperatingState -> Home Assistant hvac_action strings.
const OPERATING_STATE_TO_HA: Readonly<Record<number, string>> = {
  0: 'idle',
  1: 'heating',
  2: 'cooling',
  3: 'fan',
  4: 'heating',
  5: 'cooling',
  6: 'fan',
  7: 'heating',
  8: 'heating',
  9: 'cooling',
  10: 'heating',
  11: 'heating',
};

const CENTRAL_SCENE_KEY_NAMES: Readonly<Record<number, string>> = {
  0: 'pressed',
  1: 'released',
  2: 'held',
  3: 'double_pressed',
  4: 'triple_pressed',
  5: 'quadruple_pressed',
  6: 'quintuple_pressed',
};

export interface ZwaveValueMetadataSnapshot {
  type?: string;
  label?: string;
  unit?: string;
  min?: number;
  max?: number;
  readable?: boolean;
  writeable?: boolean;
  allowManualEntry?: boolean;
  states?: Record<string, string>;
  ccSpecific?: Record<string, unknown>;
}

export interface ZwaveValueEntry {
  commandClass: number;
  endpoint: number;
  property: string | number;
  propertyKey?: string | number;
  value: unknown;
  metadata?: ZwaveValueMetadataSnapshot;
  timestamp?: number | null;
}

export interface ZwaveDeviceClassInfo {
  genericKey: number;
  specificKey: number;
}

export type ZwaveNodeStatusName = 'alive' | 'awake' | 'asleep' | 'dead' | 'unknown';

export interface ZwaveNodeSnapshot {
  id: number;
  /** Unsigned 32-bit Z-Wave controller home id (`driver.controller.homeId`), used to build HA `zwave_js` unique_ids. */
  homeId?: number | null;
  name?: string | null;
  location?: string | null;
  manufacturer?: string | null;
  model?: string | null;
  description?: string | null;
  status: ZwaveNodeStatusName;
  isListening?: boolean;
  isFrequentListening?: boolean;
  deviceClass?: ZwaveDeviceClassInfo | null;
  endpointDeviceClasses?: Record<number, ZwaveDeviceClassInfo>;
  values: ZwaveValueEntry[];
}

export type ZwaveCapabilityBinding =
  | {
      type: 'binary_switch';
      nodeId: number;
      endpoint: number;
      currentValueId: ZwaveValueKeyParts;
      targetValueId: ZwaveValueKeyParts;
      color?: ColorBinding | null;
    }
  | {
      type: 'multilevel_light';
      nodeId: number;
      endpoint: number;
      currentValueId: ZwaveValueKeyParts;
      targetValueId: ZwaveValueKeyParts;
      color: ColorBinding | null;
    }
  | {
      type: 'color_only_light';
      nodeId: number;
      endpoint: number;
      color: ColorBinding;
    }
  | {
      type: 'multilevel_cover';
      nodeId: number;
      endpoint: number;
      currentValueId: ZwaveValueKeyParts;
      targetValueId: ZwaveValueKeyParts;
      /** True when this cover is classified as a door, gate, or garage door (must use once-only door send). */
      isDoor: boolean;
    }
  | {
      type: 'multilevel_fan';
      nodeId: number;
      endpoint: number;
      currentValueId: ZwaveValueKeyParts;
      targetValueId: ZwaveValueKeyParts;
    }
  | {
      type: 'window_covering';
      nodeId: number;
      endpoint: number;
      positionParam: number;
      hasPosition: boolean;
      tiltParam: number | null;
      hasTiltPosition: boolean;
      /** True when this cover is classified as a door, gate, or garage door (must use once-only door send). */
      isDoor: boolean;
    }
  | {
      type: 'climate';
      nodeId: number;
      endpoint: number;
      modeValueId: ZwaveValueKeyParts | null;
      operatingStateValueId: ZwaveValueKeyParts | null;
      temperatureValueId: ZwaveValueKeyParts | null;
      setpointTypes: number[];
      supportedZwaveModes: number[];
    }
  | {
      type: 'door_lock';
      nodeId: number;
      endpoint: number;
      currentModeId: ZwaveValueKeyParts;
      targetModeId: ZwaveValueKeyParts;
      durationId: ZwaveValueKeyParts;
      jammedId: ZwaveValueKeyParts | null;
    }
  | {
      type: 'barrier_operator';
      nodeId: number;
      endpoint: number;
      currentStateId: ZwaveValueKeyParts;
      targetStateId: ZwaveValueKeyParts;
      positionId: ZwaveValueKeyParts | null;
    }
  | {
      type: 'energy';
      nodeId: number;
      endpoint: number;
      valueId: ZwaveValueKeyParts;
      metric: 'power' | 'energy';
      unit: string | null;
    }
  | {
      type: 'sensor';
      nodeId: number;
      endpoint: number;
      valueId: ZwaveValueKeyParts;
      deviceClass: string | null;
      unit: string | null;
    }
  | {
      type: 'binary';
      nodeId: number;
      endpoint: number;
      valueId: ZwaveValueKeyParts;
      mode:
        | 'boolean'
        | 'door_status'
        | 'notification_nonzero'
        | 'notification_door_state'
        | 'notification_opening'
        | 'notification_mains'
        | 'battery_replace';
      isContact: boolean;
    }
  | {
      type: 'central_scene';
      nodeId: number;
      endpoint: number;
      valueId: ZwaveValueKeyParts;
    }
  | {
      type: 'setting_select';
      nodeId: number;
      endpoint: number;
      valueId: ZwaveValueKeyParts;
      states: Record<string, string>;
    }
  | {
      type: 'setting_number';
      nodeId: number;
      endpoint: number;
      valueId: ZwaveValueKeyParts;
      min: number | null;
      max: number | null;
      unit: string | null;
    }
  | {
      type: 'setting_boolean';
      nodeId: number;
      endpoint: number;
      valueId: ZwaveValueKeyParts;
    };

export interface ColorBinding {
  endpoint: number;
  supportsColor: boolean;
  supportsWhite: boolean;
  hasWarmWhite: boolean;
  hasColdWhite: boolean;
  supportsColorTemp: boolean;
  minColorTempK: number;
  maxColorTempK: number;
  currentColorId: ZwaveValueKeyParts;
  targetColorId: ZwaveValueKeyParts;
}

export interface MappedNodeResult {
  device: NativeDevice;
  bindings: Map<string, ZwaveCapabilityBinding>;
  /** Maps `valueLookupKey(valueId)` -> capability keys whose state depends on that Z-Wave value. */
  valueToCaps: Map<string, string[]>;
  states: Map<string, HouseCapabilityState>;
}

/** Converts Z-Wave 0..99 level to Whombat's 0..100 percentage (99 -> 100, 0 -> 0). */
export function zwaveLevelToPercent(level: number): number {
  if (!Number.isFinite(level) || level <= 0) return 0;
  if (level >= 99) return 100;
  return Math.round((level / 99) * 100);
}

/** Converts Whombat's 0..100 percentage to Z-Wave 0..99 level (100 -> 99, 0 -> 0). */
export function percentToZwaveLevel(percent: number): number {
  if (!Number.isFinite(percent) || percent <= 0) return 0;
  if (percent >= 100) return 99;
  return Math.max(1, Math.min(99, Math.round((percent / 100) * 99)));
}

/** Maps a Z-Wave Central Scene key attribute value to a stable Whombat event kind. */
export function mapCentralSceneKey(key: unknown): string {
  if (typeof key === 'number' && key in CENTRAL_SCENE_KEY_NAMES) {
    return CENTRAL_SCENE_KEY_NAMES[key] as string;
  }
  return `key_${String(key)}`;
}

/** Converts a zwave-js NodeStatus enum number to a normalized status string. */
export function normalizeNodeStatus(status: number | undefined): ZwaveNodeStatusName {
  switch (status) {
    case 1:
      return 'asleep';
    case 2:
      return 'awake';
    case 3:
      return 'dead';
    case 4:
      return 'alive';
    default:
      return 'unknown';
  }
}

/** Converts a live `zwave-js` `ZWaveNode` into a pure `ZwaveNodeSnapshot`. */
export function snapshotFromZwaveNode(node: ZWaveNode, homeId?: number | null): ZwaveNodeSnapshot {
  const endpointDeviceClasses: Record<number, ZwaveDeviceClassInfo> = {};
  for (const ep of node.getAllEndpoints()) {
    if (ep.deviceClass) {
      endpointDeviceClasses[ep.index] = {
        genericKey: ep.deviceClass.generic.key,
        specificKey: ep.deviceClass.specific.key,
      };
    }
  }

  const values: ZwaveValueEntry[] = [];
  for (const vid of node.getDefinedValueIDs()) {
    const meta = node.getValueMetadata(vid);
    const statesObj =
      'states' in meta && meta.states && typeof meta.states === 'object'
        ? Object.fromEntries(Object.entries(meta.states as Record<string, string>))
        : undefined;
    values.push({
      commandClass: vid.commandClass,
      endpoint: vid.endpoint ?? 0,
      property: vid.property,
      ...(vid.propertyKey !== undefined ? { propertyKey: vid.propertyKey } : {}),
      value: node.getValue(vid),
      metadata: {
        type: meta.type,
        label: meta.label,
        unit: 'unit' in meta && typeof meta.unit === 'string' ? meta.unit : undefined,
        min: 'min' in meta && typeof meta.min === 'number' ? meta.min : undefined,
        max: 'max' in meta && typeof meta.max === 'number' ? meta.max : undefined,
        readable: meta.readable,
        writeable: meta.writeable,
        allowManualEntry:
          'allowManualEntry' in meta && typeof meta.allowManualEntry === 'boolean'
            ? meta.allowManualEntry
            : undefined,
        states: statesObj,
        ccSpecific:
          meta.ccSpecific && typeof meta.ccSpecific === 'object'
            ? (meta.ccSpecific as Record<string, unknown>)
            : undefined,
      },
      timestamp: node.getValueTimestamp(vid) ?? null,
    });
  }

  return {
    id: node.id,
    ...(homeId !== undefined ? { homeId } : {}),
    name: node.name ?? null,
    location: node.location ?? null,
    manufacturer: node.deviceConfig?.manufacturer ?? null,
    model: node.deviceConfig?.label ?? null,
    description: node.deviceConfig?.description ?? null,
    status: normalizeNodeStatus(node.status),
    isListening: node.isListening,
    isFrequentListening: Boolean(node.isFrequentListening),
    deviceClass: node.deviceClass
      ? {
          genericKey: node.deviceClass.generic.key,
          specificKey: node.deviceClass.specific.key,
        }
      : null,
    endpointDeviceClasses,
    values,
  };
}

/** Builds the Z-Wave controller device exposing only a read-only pairing-open reading (no buttons). */
export function buildControllerDevice(info: {
  name: string;
  manufacturer: string | null;
  model: string | null;
}): NativeDevice {
  return {
    key: CONTROLLER_DEVICE_KEY,
    name: info.name.slice(0, 120),
    manufacturer: info.manufacturer,
    model: info.model,
    suggestedRoom: null,
    capabilities: [
      {
        key: CONTROLLER_CAP_KEYS.pairingOpen,
        kind: 'binary',
        name: 'Pairing open',
        readOnly: true,
        meta: {
          deviceClass: 'connectivity',
          matter: false,
          nameKey: 'pairing_open',
        },
      },
    ],
  };
}

export function buildValueIndex(values: readonly ZwaveValueEntry[]): Map<string, ZwaveValueEntry> {
  const index = new Map<string, ZwaveValueEntry>();
  for (const v of values) {
    index.set(valueLookupKey(v), v);
  }
  return index;
}

export function getVal(
  index: ReadonlyMap<string, ZwaveValueEntry>,
  vid: ZwaveValueKeyParts,
): ZwaveValueEntry | undefined {
  return index.get(valueLookupKey(vid));
}

export function endpointClass(snapshot: ZwaveNodeSnapshot, endpoint: number): ZwaveDeviceClassInfo | null {
  return snapshot.endpointDeviceClasses?.[endpoint] ?? snapshot.deviceClass ?? null;
}

export function asNumber(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function isoFromTimestamp(ts: number | null | undefined): string | null {
  return typeof ts === 'number' && Number.isFinite(ts) && ts > 0 ? new Date(ts).toISOString() : null;
}

function latestTimestamp(...entries: (ZwaveValueEntry | undefined)[]): string | null {
  let max = 0;
  for (const e of entries) {
    if (e?.timestamp && e.timestamp > max) max = e.timestamp;
  }
  return max > 0 ? new Date(max).toISOString() : null;
}

export function readColorBinding(
  index: ReadonlyMap<string, ZwaveValueEntry>,
  endpoint: number,
): ColorBinding | null {
  const supportedEntry = getVal(index, {
    commandClass: ZWAVE_CC.ColorSwitch,
    endpoint,
    property: 'supportedColorComponents',
  });
  const currentColorId: ZwaveValueKeyParts = {
    commandClass: ZWAVE_CC.ColorSwitch,
    endpoint,
    property: 'currentColor',
  };
  const targetColorId: ZwaveValueKeyParts = {
    commandClass: ZWAVE_CC.ColorSwitch,
    endpoint,
    property: 'targetColor',
  };

  const components = new Set<number>();
  if (Array.isArray(supportedEntry?.value)) {
    for (const c of supportedEntry.value) {
      if (typeof c === 'number') components.add(c);
    }
  }
  for (const [key, entry] of index) {
    if (!key.startsWith(`${ZWAVE_CC.ColorSwitch}:${endpoint}:`)) continue;
    if (
      (entry.property === 'currentColor' || entry.property === 'targetColor') &&
      typeof entry.propertyKey === 'number'
    ) {
      components.add(entry.propertyKey);
    }
    if (entry.property === 'currentColor' && entry.value && typeof entry.value === 'object') {
      for (const k of Object.keys(entry.value as Record<string, unknown>)) {
        const n = Number(k);
        if (Number.isInteger(n)) components.add(n);
      }
    }
  }

  const hasHex = index.has(
    valueLookupKey({ commandClass: ZWAVE_CC.ColorSwitch, endpoint, property: 'hexColor' }),
  );
  const supportsColor =
    hasHex ||
    (components.has(ZWAVE_COLOR_COMPONENT.Red) &&
      components.has(ZWAVE_COLOR_COMPONENT.Green) &&
      components.has(ZWAVE_COLOR_COMPONENT.Blue));
  const hasWarmWhite = components.has(ZWAVE_COLOR_COMPONENT.WarmWhite);
  const hasColdWhite = components.has(ZWAVE_COLOR_COMPONENT.ColdWhite);
  const supportsColorTemp = hasWarmWhite && hasColdWhite;
  const supportsWhite = supportsColor && (hasWarmWhite || hasColdWhite);

  if (!supportsColor && !supportsColorTemp && components.size === 0) return null;

  return {
    endpoint,
    supportsColor,
    supportsWhite,
    hasWarmWhite,
    hasColdWhite,
    supportsColorTemp,
    minColorTempK: DEFAULT_MIN_COLOR_TEMP_K,
    maxColorTempK: DEFAULT_MAX_COLOR_TEMP_K,
    currentColorId,
    targetColorId,
  };
}

function readColorChannels(
  index: ReadonlyMap<string, ZwaveValueEntry>,
  endpoint: number,
): Partial<Record<number, number>> {
  const channels: Partial<Record<number, number>> = {};
  const combined = getVal(index, {
    commandClass: ZWAVE_CC.ColorSwitch,
    endpoint,
    property: 'currentColor',
  });
  if (combined?.value && typeof combined.value === 'object') {
    for (const [k, v] of Object.entries(combined.value as Record<string, unknown>)) {
      const idx = Number(k);
      const val = asNumber(v);
      if (Number.isInteger(idx) && val !== null) channels[idx] = val;
    }
  }
  for (let ch = 0; ch <= 4; ch++) {
    const entry = getVal(index, {
      commandClass: ZWAVE_CC.ColorSwitch,
      endpoint,
      property: 'currentColor',
      propertyKey: ch,
    });
    const val = asNumber(entry?.value);
    if (val !== null) channels[ch] = val;
  }
  const hex = getVal(index, { commandClass: ZWAVE_CC.ColorSwitch, endpoint, property: 'hexColor' })?.value;
  if (
    channels[ZWAVE_COLOR_COMPONENT.Red] === undefined &&
    typeof hex === 'string' &&
    /^#?[0-9a-fA-F]{6}$/.test(hex)
  ) {
    const clean = hex.startsWith('#') ? hex.slice(1) : hex;
    channels[ZWAVE_COLOR_COMPONENT.Red] = Number.parseInt(clean.slice(0, 2), 16);
    channels[ZWAVE_COLOR_COMPONENT.Green] = Number.parseInt(clean.slice(2, 4), 16);
    channels[ZWAVE_COLOR_COMPONENT.Blue] = Number.parseInt(clean.slice(4, 6), 16);
  }
  return channels;
}

function applyColorToState(
  state: HouseCapabilityState,
  index: ReadonlyMap<string, ZwaveValueEntry>,
  color: ColorBinding,
): void {
  const ch = readColorChannels(index, color.endpoint);
  if (color.supportsColor) {
    const r = ch[ZWAVE_COLOR_COMPONENT.Red];
    const g = ch[ZWAVE_COLOR_COMPONENT.Green];
    const b = ch[ZWAVE_COLOR_COMPONENT.Blue];
    if (r !== undefined && g !== undefined && b !== undefined) {
      state.rgb = [
        Math.min(255, Math.max(0, Math.round(r))),
        Math.min(255, Math.max(0, Math.round(g))),
        Math.min(255, Math.max(0, Math.round(b))),
      ] as HouseRgb;
    }
  }
  if (color.supportsColorTemp) {
    const ww = ch[ZWAVE_COLOR_COMPONENT.WarmWhite] ?? 0;
    const cw = ch[ZWAVE_COLOR_COMPONENT.ColdWhite] ?? 0;
    if (ww + cw > 0) {
      const ratio = cw / (ww + cw);
      state.colorTempK = Math.round(
        color.minColorTempK + ratio * (color.maxColorTempK - color.minColorTempK),
      );
    }
  }
}

/** Resolves which Z-Wave ThermostatMode value should be written for a Home Assistant hvac_mode string. */
export function haModeToZwaveThermostatMode(
  mode: string,
  supportedZwaveModes: readonly number[],
): number | null {
  const candidates = HA_MODE_TO_THERMOSTAT_MODES[mode.toLowerCase()];
  if (!candidates) return null;
  if (supportedZwaveModes.length === 0) return candidates[0] ?? null;
  for (const c of candidates) {
    if (supportedZwaveModes.includes(c)) return c;
  }
  return null;
}

/** Resolves the active Thermostat Setpoint type for the current mode. */
export function activeSetpointType(
  hvacMode: string | null | undefined,
  setpointTypes: readonly number[],
): number | null {
  if (setpointTypes.length === 0) return null;
  if (hvacMode === 'cool' && setpointTypes.includes(2)) return 2;
  if (hvacMode === 'heat' && setpointTypes.includes(1)) return 1;
  if (setpointTypes.includes(1)) return 1;
  if (setpointTypes.includes(2)) return 2;
  return setpointTypes[0] ?? null;
}

// ---------------------------------------------------------------------------------------------------------------
// State computation from a binding + current value index
// ---------------------------------------------------------------------------------------------------------------

/** Computes the current `HouseCapabilityState` for one mapped capability binding. */
export function computeCapabilityState(
  binding: ZwaveCapabilityBinding,
  index: ReadonlyMap<string, ZwaveValueEntry>,
  nodeStatus: ZwaveNodeStatusName,
  stale: boolean,
): HouseCapabilityState {
  // Sleeping battery nodes stay available: only dead nodes mark capabilities unavailable.
  const available = nodeStatus !== 'dead';

  switch (binding.type) {
    case 'binary_switch': {
      const cur = getVal(index, binding.currentValueId);
      const state: HouseCapabilityState = {
        available,
        stale,
        lastChanged: latestTimestamp(cur),
        on: typeof cur?.value === 'boolean' ? cur.value : null,
      };
      if (binding.color) applyColorToState(state, index, binding.color);
      return state;
    }

    case 'multilevel_light': {
      const cur = getVal(index, binding.currentValueId);
      const lvl = asNumber(cur?.value);
      const state: HouseCapabilityState = {
        available,
        stale,
        lastChanged: latestTimestamp(cur),
        on: lvl !== null ? lvl > 0 : null,
        ...(lvl !== null ? { brightness: zwaveLevelToPercent(lvl) } : {}),
      };
      if (binding.color) applyColorToState(state, index, binding.color);
      return state;
    }

    case 'color_only_light': {
      const cur = getVal(index, binding.color.currentColorId);
      const ch = readColorChannels(index, binding.color.endpoint);
      const anyChannelOn = Object.values(ch).some((v) => typeof v === 'number' && v > 0);
      const hasAny = Object.keys(ch).length > 0;
      const state: HouseCapabilityState = {
        available,
        stale,
        lastChanged: latestTimestamp(cur),
        on: hasAny ? anyChannelOn : null,
      };
      applyColorToState(state, index, binding.color);
      return state;
    }

    case 'multilevel_cover': {
      const cur = getVal(index, binding.currentValueId);
      const tgt = getVal(index, binding.targetValueId);
      const lvl = asNumber(cur?.value);
      const tgtLvl = asNumber(tgt?.value);
      const position = lvl !== null ? zwaveLevelToPercent(lvl) : null;
      let coverState: HouseCoverState = 'unknown';
      if (lvl !== null) {
        if (tgtLvl !== null && tgtLvl !== lvl && tgtLvl <= 99) {
          coverState = tgtLvl > lvl ? 'opening' : 'closing';
        } else {
          coverState = lvl === 0 ? 'closed' : 'open';
        }
      }
      return {
        available,
        stale,
        lastChanged: latestTimestamp(cur, tgt),
        position,
        coverState,
      };
    }

    case 'multilevel_fan': {
      const cur = getVal(index, binding.currentValueId);
      const lvl = asNumber(cur?.value);
      return {
        available,
        stale,
        lastChanged: latestTimestamp(cur),
        on: lvl !== null ? lvl > 0 : null,
        ...(lvl !== null ? { value: zwaveLevelToPercent(lvl) } : {}),
      };
    }

    case 'window_covering': {
      const curPos = getVal(index, {
        commandClass: ZWAVE_CC.WindowCovering,
        endpoint: binding.endpoint,
        property: 'currentValue',
        propertyKey: binding.positionParam,
      });
      const tgtPos = getVal(index, {
        commandClass: ZWAVE_CC.WindowCovering,
        endpoint: binding.endpoint,
        property: 'targetValue',
        propertyKey: binding.positionParam,
      });
      const curTilt =
        binding.tiltParam !== null
          ? getVal(index, {
              commandClass: ZWAVE_CC.WindowCovering,
              endpoint: binding.endpoint,
              property: 'currentValue',
              propertyKey: binding.tiltParam,
            })
          : undefined;
      const lvl = asNumber(curPos?.value);
      const tgtLvl = asNumber(tgtPos?.value);
      const tiltLvl = asNumber(curTilt?.value);
      const position = binding.hasPosition && lvl !== null ? zwaveLevelToPercent(lvl) : null;
      const tilt = binding.hasTiltPosition && tiltLvl !== null ? zwaveLevelToPercent(tiltLvl) : null;
      let coverState: HouseCoverState = 'unknown';
      if (lvl !== null) {
        if (tgtLvl !== null && tgtLvl !== lvl && tgtLvl <= 99) {
          coverState = tgtLvl > lvl ? 'opening' : 'closing';
        } else {
          coverState = lvl === 0 ? 'closed' : 'open';
        }
      }
      return {
        available,
        stale,
        lastChanged: latestTimestamp(curPos, tgtPos, curTilt),
        ...(position !== null ? { position } : {}),
        ...(tilt !== null ? { tilt } : {}),
        coverState,
      };
    }

    case 'climate': {
      const modeEntry = binding.modeValueId ? getVal(index, binding.modeValueId) : undefined;
      const opEntry = binding.operatingStateValueId
        ? getVal(index, binding.operatingStateValueId)
        : undefined;
      const tempEntry = binding.temperatureValueId ? getVal(index, binding.temperatureValueId) : undefined;
      const modeNum = asNumber(modeEntry?.value);
      const hvacMode =
        modeNum !== null
          ? (THERMOSTAT_MODE_TO_HA[modeNum] ?? 'heat')
          : binding.modeValueId === null
            ? 'heat'
            : null;
      const spType = activeSetpointType(hvacMode, binding.setpointTypes);
      const spEntry =
        spType !== null
          ? getVal(index, {
              commandClass: ZWAVE_CC.ThermostatSetpoint,
              endpoint: binding.endpoint,
              property: 'setpoint',
              propertyKey: spType,
            })
          : undefined;
      const opNum = asNumber(opEntry?.value);
      const hvacAction = opNum !== null ? (OPERATING_STATE_TO_HA[opNum] ?? null) : null;
      const temperature = asNumber(tempEntry?.value);
      const targetTemp = asNumber(spEntry?.value);

      return {
        available,
        stale,
        lastChanged: latestTimestamp(modeEntry, opEntry, spEntry, tempEntry),
        ...(hvacMode !== null ? { hvacMode, on: hvacMode !== 'off' } : {}),
        ...(hvacAction !== null ? { hvacAction } : {}),
        ...(temperature !== null ? { temperature } : {}),
        ...(targetTemp !== null ? { targetTemp } : {}),
      };
    }

    case 'door_lock': {
      const cur = getVal(index, binding.currentModeId);
      const tgt = getVal(index, binding.targetModeId);
      const jammed = binding.jammedId ? getVal(index, binding.jammedId) : undefined;
      const curMode = asNumber(cur?.value);
      const tgtMode = asNumber(tgt?.value);
      let lockState: HouseLockState = 'unknown';

      if (asNumber(jammed?.value) === 11) {
        lockState = 'jammed';
      } else if (curMode === ZWAVE_DOOR_LOCK_MODE.Secured) {
        lockState =
          tgtMode !== null &&
          tgtMode !== ZWAVE_DOOR_LOCK_MODE.Secured &&
          tgtMode !== ZWAVE_DOOR_LOCK_MODE.Unknown
            ? 'unlocking'
            : 'locked';
      } else if (
        curMode === ZWAVE_DOOR_LOCK_MODE.Unsecured ||
        curMode === ZWAVE_DOOR_LOCK_MODE.UnsecuredWithTimeout ||
        curMode === ZWAVE_DOOR_LOCK_MODE.InsideUnsecured ||
        curMode === ZWAVE_DOOR_LOCK_MODE.InsideUnsecuredWithTimeout ||
        curMode === ZWAVE_DOOR_LOCK_MODE.OutsideUnsecured ||
        curMode === ZWAVE_DOOR_LOCK_MODE.OutsideUnsecuredWithTimeout
      ) {
        lockState = tgtMode === ZWAVE_DOOR_LOCK_MODE.Secured ? 'locking' : 'unlocked';
      }

      return {
        available,
        stale,
        lastChanged: latestTimestamp(cur, tgt, jammed),
        lockState,
      };
    }

    case 'barrier_operator': {
      const cur = getVal(index, binding.currentStateId);
      const posEntry = binding.positionId ? getVal(index, binding.positionId) : undefined;
      const raw = asNumber(cur?.value);
      let coverState: HouseCoverState = 'unknown';
      let position: number | null = asNumber(posEntry?.value);

      if (raw === ZWAVE_BARRIER_STATE.Closed) {
        coverState = 'closed';
        position = 0;
      } else if (raw === ZWAVE_BARRIER_STATE.Closing) {
        coverState = 'closing';
      } else if (raw === ZWAVE_BARRIER_STATE.Stopped) {
        coverState = 'stopped';
      } else if (raw === ZWAVE_BARRIER_STATE.Opening) {
        coverState = 'opening';
      } else if (raw === ZWAVE_BARRIER_STATE.Open) {
        coverState = 'open';
        position = 100;
      } else if (raw !== null && raw >= 1 && raw <= 99) {
        coverState = 'open';
        position = raw;
      }

      return {
        available,
        stale,
        lastChanged: latestTimestamp(cur, posEntry),
        coverState,
        ...(position !== null ? { position: Math.min(100, Math.max(0, Math.round(position))) } : {}),
      };
    }

    case 'energy': {
      const entry = getVal(index, binding.valueId);
      const numVal = asNumber(entry?.value);
      const unit = entry?.metadata?.unit ?? binding.unit;
      const state: HouseCapabilityState = {
        available,
        stale,
        lastChanged: latestTimestamp(entry),
        ...(unit ? { unit } : {}),
      };
      if (numVal !== null) {
        state.value = numVal;
        if (binding.metric === 'power') {
          const watts = unit === 'kW' ? Math.round(numVal * 1000) : Math.round(numVal);
          state.powerW = watts;
          state.direction = watts > 15 ? 'import' : watts < -15 ? 'export' : 'idle';
        } else {
          state.energyKwh = unit === 'Wh' ? numVal / 1000 : numVal;
        }
      }
      return state;
    }

    case 'sensor': {
      const entry = getVal(index, binding.valueId);
      const unit = entry?.metadata?.unit ?? binding.unit;
      const numVal = asNumber(entry?.value);
      const state: HouseCapabilityState = {
        available,
        stale,
        lastChanged: latestTimestamp(entry),
        ...(unit ? { unit } : {}),
      };
      if (numVal !== null) {
        state.value = numVal;
        if (binding.deviceClass === 'temperature') state.temperature = numVal;
      } else if (typeof entry?.value === 'string') {
        state.value = entry.value.slice(0, 200);
      }
      return state;
    }

    case 'binary': {
      const entry = getVal(index, binding.valueId);
      let on: boolean | null = null;
      const raw = entry?.value;
      if (binding.mode === 'boolean') {
        if (typeof raw === 'boolean') on = raw;
      } else if (binding.mode === 'door_status') {
        if (raw === 'open') on = true;
        else if (raw === 'closed') on = false;
      } else if (binding.mode === 'notification_door_state') {
        if (raw === 22) on = true;
        else if (raw === 23) on = false;
      } else if (binding.mode === 'notification_opening') {
        if (raw === 1) on = true;
        else if (raw === 0) on = false;
      } else if (binding.mode === 'notification_mains') {
        if (raw === 3) on = true;
        else if (raw === 2) on = false;
      } else if (binding.mode === 'battery_replace') {
        if (typeof raw === 'number') on = raw > 0;
        else if (typeof raw === 'boolean') on = raw;
      } else {
        if (typeof raw === 'number') on = raw !== 0;
      }

      return {
        available,
        stale,
        lastChanged: latestTimestamp(entry),
        on,
        ...(on !== null ? { value: on } : {}),
        ...(binding.isContact ? { contactOpen: on } : {}),
      };
    }

    case 'central_scene': {
      const entry = getVal(index, binding.valueId);
      return {
        available,
        stale,
        lastChanged: isoFromTimestamp(entry?.timestamp),
      };
    }

    case 'setting_select': {
      const entry = getVal(index, binding.valueId);
      const raw = entry?.value;
      let label: string | null = null;
      if (typeof raw === 'number' || typeof raw === 'string') {
        label = binding.states[String(raw)] ?? String(raw);
      }
      return {
        available,
        stale,
        lastChanged: latestTimestamp(entry),
        ...(label !== null ? { value: label.slice(0, 200) } : {}),
      };
    }

    case 'setting_number': {
      const entry = getVal(index, binding.valueId);
      const numVal = asNumber(entry?.value);
      const unit = entry?.metadata?.unit ?? binding.unit;
      return {
        available,
        stale,
        lastChanged: latestTimestamp(entry),
        ...(unit ? { unit } : {}),
        ...(numVal !== null ? { value: numVal } : {}),
      };
    }

    case 'setting_boolean': {
      const entry = getVal(index, binding.valueId);
      const on = typeof entry?.value === 'boolean' ? entry.value : null;
      return {
        available,
        stale,
        lastChanged: latestTimestamp(entry),
        on,
        ...(on !== null ? { value: on } : {}),
      };
    }
  }
}
