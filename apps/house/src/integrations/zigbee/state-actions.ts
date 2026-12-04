// Pure state translation (zigbee-herdsman-converters property maps -> HouseCapabilityState), colour/mireds
// conversion helpers, and action payload translation (HouseActionCommand -> ZHC `toZigbee` payloads).
import {
  type HouseActionCommand,
  type HouseActionErrorCode,
  type HouseCapabilityState,
  type HouseCoverState,
  type HouseLockState,
  type HouseRgb,
  mixRgbWhite,
} from '@whombat/core';
import type { CapabilityBinding } from './exposes.js';

// ---------------------------------------------------------------------------------------------------------------
// Colour and unit conversion helpers
// ---------------------------------------------------------------------------------------------------------------

export function miredsToKelvin(mireds: number): number {
  return Math.max(1000, Math.round(1_000_000 / mireds));
}

export function kelvinToMireds(kelvin: number): number {
  return Math.max(1, Math.round(1_000_000 / kelvin));
}

function clampByte(n: number): number {
  return Math.min(255, Math.max(0, Math.round(n)));
}

/** Converts CIE 1931 (x, y) chromaticity to sRGB `[r, g, b]` (0..255), matching Wide RGB D65. */
export function xyToRgb(x: number, y: number): HouseRgb {
  if (!Number.isFinite(x) || !Number.isFinite(y) || y <= 0) return [255, 255, 255];
  const z = 1.0 - x - y;
  const Y = 1.0;
  const X = (Y / y) * x;
  const Z = (Y / y) * z;

  let r = X * 1.656492 - Y * 0.354851 - Z * 0.255038;
  let g = -X * 0.707196 + Y * 1.655397 + Z * 0.036152;
  let b = X * 0.051713 - Y * 0.121364 + Z * 1.01153;

  const max = Math.max(r, g, b);
  if (max > 1.0) {
    r /= max;
    g /= max;
    b /= max;
  }

  const gamma = (v: number) => {
    const c = Number.isNaN(v) || v < 0 ? 0 : Math.min(1, v);
    return c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055;
  };
  return [clampByte(gamma(r) * 255), clampByte(gamma(g) * 255), clampByte(gamma(b) * 255)];
}

/** Converts Hue (0..360) and Saturation (0..100) to sRGB `[r, g, b]` (0..255). */
export function hsToRgb(hue: number, saturation: number): HouseRgb {
  const h = (((hue % 360) + 360) % 360) / 60;
  const s = Math.min(100, Math.max(0, saturation)) / 100;
  const c = s;
  const x = c * (1 - Math.abs((h % 2) - 1));
  const m = 1 - c;
  let r = 0;
  let g = 0;
  let b = 0;
  if (h < 1) {
    r = c;
    g = x;
  } else if (h < 2) {
    r = x;
    g = c;
  } else if (h < 3) {
    g = c;
    b = x;
  } else if (h < 4) {
    g = x;
    b = c;
  } else if (h < 5) {
    r = x;
    b = c;
  } else {
    r = c;
    b = x;
  }
  return [clampByte((r + m) * 255), clampByte((g + m) * 255), clampByte((b + m) * 255)];
}

function extractLightRgb(color: unknown): HouseRgb | null {
  if (!color || typeof color !== 'object') return null;
  const c = color as Record<string, unknown>;
  if (typeof c.r === 'number' && typeof c.g === 'number' && typeof c.b === 'number') {
    return [clampByte(c.r), clampByte(c.g), clampByte(c.b)];
  }
  if (typeof c.red === 'number' && typeof c.green === 'number' && typeof c.blue === 'number') {
    const scale = c.red <= 1 && c.green <= 1 && c.blue <= 1 ? 255 : 1;
    return [clampByte(c.red * scale), clampByte(c.green * scale), clampByte(c.blue * scale)];
  }
  if (typeof c.x === 'number' && typeof c.y === 'number') {
    return xyToRgb(c.x, c.y);
  }
  const hue = typeof c.hue === 'number' ? c.hue : typeof c.h === 'number' ? c.h : null;
  const sat = typeof c.saturation === 'number' ? c.saturation : typeof c.s === 'number' ? c.s : null;
  if (hue !== null && sat !== null) {
    return hsToRgb(hue, sat);
  }
  return null;
}

// ---------------------------------------------------------------------------------------------------------------
// State translation (ZHC property map -> HouseCapabilityState)
// ---------------------------------------------------------------------------------------------------------------

function matchBinary(
  raw: unknown,
  onVal: string | boolean | undefined,
  offVal: string | boolean | undefined,
): boolean | null {
  if (raw === undefined || raw === null) return null;
  if (onVal !== undefined) {
    if (raw === onVal) return true;
    if (typeof raw === 'string' && typeof onVal === 'string' && raw.toUpperCase() === onVal.toUpperCase())
      return true;
  }
  if (offVal !== undefined) {
    if (raw === offVal) return false;
    if (typeof raw === 'string' && typeof offVal === 'string' && raw.toUpperCase() === offVal.toUpperCase())
      return false;
  }
  if (typeof raw === 'boolean') return raw;
  if (typeof raw === 'string') {
    const u = raw.toUpperCase();
    if (u === 'ON' || u === 'OPEN' || u === 'TRUE') return true;
    if (u === 'OFF' || u === 'CLOSE' || u === 'CLOSED' || u === 'FALSE') return false;
  }
  return null;
}

function mapRunningStateToHaAction(raw: unknown): string | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  const v = raw.trim().toLowerCase();
  switch (v) {
    case 'heat':
      return 'heating';
    case 'cool':
      return 'cooling';
    case 'fan_only':
      return 'fan';
    default:
      return v.slice(0, 40);
  }
}

function mapCoverState(rawState: unknown, position: number | null): HouseCoverState {
  if (typeof rawState === 'string') {
    switch (rawState.trim().toUpperCase()) {
      case 'OPEN':
        return 'open';
      case 'CLOSE':
      case 'CLOSED':
        return 'closed';
      case 'OPENING':
        return 'opening';
      case 'CLOSING':
        return 'closing';
      case 'STOP':
      case 'STOPPED':
        return 'stopped';
    }
  }
  if (position !== null) {
    return position === 0 ? 'closed' : 'open';
  }
  return 'unknown';
}

function mapLockState(rawLockState: unknown, rawState: unknown): HouseLockState {
  if (typeof rawLockState === 'string') {
    switch (rawLockState.trim().toLowerCase()) {
      case 'locked':
        return 'locked';
      case 'unlocked':
        return 'unlocked';
      case 'locking':
        return 'locking';
      case 'unlocking':
        return 'unlocking';
      case 'not_fully_locked':
      case 'jammed':
        return 'jammed';
    }
  }
  if (typeof rawState === 'string') {
    switch (rawState.trim().toUpperCase()) {
      case 'LOCK':
      case 'LOCKED':
        return 'locked';
      case 'UNLOCK':
      case 'UNLOCKED':
        return 'unlocked';
    }
  }
  return 'unknown';
}

/**
 * Translates a device's accumulated ZHC state dictionary into a `HouseCapabilityState` for one capability.
 * Pure; matches `haStateToCapabilityState` in `apps/server/src/house/ha-mapper.ts`.
 */
export function buildCapabilityState(
  binding: CapabilityBinding,
  rawState: Readonly<Record<string, unknown>>,
  opts: { available: boolean; stale: boolean; lastChanged: string | null },
): HouseCapabilityState {
  const state: HouseCapabilityState = {
    available: opts.available,
    stale: opts.stale,
    lastChanged: opts.lastChanged,
  };
  const { capability, featureProps } = binding;
  const kind = capability.kind;

  if (kind === 'light') {
    const on = featureProps.state
      ? matchBinary(rawState[featureProps.state], binding.binaryOn, binding.binaryOff)
      : null;
    if (on !== null) state.on = on;
    const rawBr = featureProps.brightness ? rawState[featureProps.brightness] : undefined;
    if (typeof rawBr === 'number' && Number.isFinite(rawBr)) {
      state.brightness = Math.min(100, Math.max(0, Math.round((rawBr / 254) * 100)));
    }
    const rawCt = featureProps.colorTemp ? rawState[featureProps.colorTemp] : undefined;
    if (typeof rawCt === 'number' && Number.isFinite(rawCt) && rawCt > 0) {
      state.colorTempK = miredsToKelvin(rawCt);
    }
    const rawColor = featureProps.color ? rawState[featureProps.color] : undefined;
    const rgb = extractLightRgb(rawColor);
    if (rgb) state.rgb = rgb;
    return state;
  }

  if (kind === 'switch' || kind === 'valve') {
    const on = featureProps.state
      ? matchBinary(rawState[featureProps.state], binding.binaryOn, binding.binaryOff)
      : null;
    if (on !== null) state.on = on;
    return state;
  }

  if (kind === 'fan') {
    const on = featureProps.state
      ? matchBinary(rawState[featureProps.state], binding.binaryOn, binding.binaryOff)
      : null;
    if (on !== null) state.on = on;
    const rawSpeed = featureProps.speed ? rawState[featureProps.speed] : undefined;
    const rawMode = featureProps.fanMode ? rawState[featureProps.fanMode] : undefined;
    if (typeof rawSpeed === 'number' && Number.isFinite(rawSpeed)) {
      // Keep fan speed in the expose's own units (matching `meta.min`/`meta.max` and `set_value`).
      state.value = rawSpeed;
    } else if (typeof rawMode === 'string') {
      state.value = rawMode.slice(0, 200);
      if (state.on === undefined) state.on = rawMode.toLowerCase() !== 'off';
    }
    return state;
  }

  if (kind === 'cover') {
    const rawPos = featureProps.position ? rawState[featureProps.position] : undefined;
    const position =
      typeof rawPos === 'number' && Number.isFinite(rawPos)
        ? Math.min(100, Math.max(0, Math.round(rawPos)))
        : null;
    if (position !== null) state.position = position;
    const rawTilt = featureProps.tilt ? rawState[featureProps.tilt] : undefined;
    if (typeof rawTilt === 'number' && Number.isFinite(rawTilt)) {
      state.tilt = Math.min(100, Math.max(0, Math.round(rawTilt)));
    }
    const rawCoverState = featureProps.state ? rawState[featureProps.state] : undefined;
    if (rawCoverState !== undefined || position !== null) {
      state.coverState = mapCoverState(rawCoverState, position);
    }
    return state;
  }

  if (kind === 'climate') {
    const rawTemp = featureProps.localTemp ? rawState[featureProps.localTemp] : undefined;
    if (typeof rawTemp === 'number' && Number.isFinite(rawTemp)) state.temperature = rawTemp;
    const rawTarget = featureProps.setpoint ? rawState[featureProps.setpoint] : undefined;
    if (typeof rawTarget === 'number' && Number.isFinite(rawTarget)) state.targetTemp = rawTarget;
    const rawMode = featureProps.systemMode ? rawState[featureProps.systemMode] : undefined;
    if (typeof rawMode === 'string' && rawMode.trim()) {
      state.hvacMode = rawMode.trim().slice(0, 40);
      state.on = state.hvacMode.toLowerCase() !== 'off';
    }
    const rawRunning = featureProps.runningState ? rawState[featureProps.runningState] : undefined;
    const hvacAction = mapRunningStateToHaAction(rawRunning);
    if (hvacAction) state.hvacAction = hvacAction;
    return state;
  }

  if (kind === 'lock') {
    const rawLock = featureProps.lockState ? rawState[featureProps.lockState] : undefined;
    const rawSt = featureProps.state ? rawState[featureProps.state] : undefined;
    if (rawLock !== undefined || rawSt !== undefined) {
      state.lockState = mapLockState(rawLock, rawSt);
    }
    return state;
  }

  if (kind === 'binary') {
    const active = featureProps.state
      ? matchBinary(rawState[featureProps.state], binding.binaryOn, binding.binaryOff)
      : null;
    if (active !== null) {
      state.on = active;
      state.value = active;
      const dc = capability.meta.deviceClass;
      if (dc === 'door' || dc === 'garage_door' || dc === 'window' || dc === 'opening') {
        state.contactOpen = active;
      }
    }
    return state;
  }

  if (kind === 'energy') {
    const rawVal = featureProps.value ? rawState[featureProps.value] : undefined;
    const unit = capability.meta.unit ?? null;
    if (unit) state.unit = unit;
    if (typeof rawVal === 'number' && Number.isFinite(rawVal)) {
      state.value = rawVal;
      const dc = (capability.meta.deviceClass ?? '').toLowerCase();
      if (dc === 'power' || unit === 'W' || unit === 'kW') {
        const watts = unit === 'kW' ? Math.round(rawVal * 1000) : Math.round(rawVal);
        state.powerW = watts;
        state.direction = watts > 15 ? 'import' : watts < -15 ? 'export' : 'idle';
      } else if (dc === 'energy' || unit === 'kWh' || unit === 'Wh') {
        state.energyKwh = unit === 'Wh' ? rawVal / 1000 : rawVal;
      }
    }
    return state;
  }

  if (kind === 'sensor') {
    const rawVal = featureProps.value ? rawState[featureProps.value] : undefined;
    const unit = capability.meta.unit ?? null;
    if (unit) state.unit = unit;
    if (typeof rawVal === 'number' && Number.isFinite(rawVal)) {
      state.value = rawVal;
      if (capability.meta.deviceClass === 'temperature') state.temperature = rawVal;
    } else if (typeof rawVal === 'string' && rawVal.trim()) {
      state.value = rawVal.slice(0, 200);
    }
    return state;
  }

  if (kind === 'button') {
    const rawVal = featureProps.value ? rawState[featureProps.value] : undefined;
    if (typeof rawVal === 'number' && Number.isFinite(rawVal)) {
      state.value = rawVal;
    } else if (typeof rawVal === 'string' && rawVal.trim()) {
      state.value = rawVal.slice(0, 200);
    }
    if (opts.lastChanged && binding.isAction) {
      state.lastPressedAt = opts.lastChanged;
    }
    return state;
  }

  return state;
}

// ---------------------------------------------------------------------------------------------------------------
// Action command translation (HouseActionCommand -> ZHC `toZigbee` key/value message)
// ---------------------------------------------------------------------------------------------------------------

export type ActionPayloadResult =
  | { ok: true; message: Record<string, unknown>; isDoorCommand: boolean }
  | { ok: false; errorCode: HouseActionErrorCode; detail: string | null };

/**
 * Translates a Whombat `HouseActionCommand` into the property payload expected by `zigbee-herdsman-converters`
 * `toZigbee` converters (using un-suffixed base keys because we target the capability's endpoint directly).
 */
export function buildZigbeeActionPayload(
  binding: CapabilityBinding,
  action: HouseActionCommand,
  currentRawState: Readonly<Record<string, unknown>>,
): ActionPayloadResult {
  const { capability } = binding;
  if (capability.readOnly) {
    return { ok: false, errorCode: 'read_only', detail: null };
  }

  const kind = capability.kind;
  const onVal = binding.binaryOn ?? 'ON';
  const offVal = binding.binaryOff ?? 'OFF';

  if (kind === 'light') {
    switch (action.kind) {
      case 'turn_on': {
        const msg: Record<string, unknown> = { state: onVal };
        if (action.brightness !== undefined) {
          if (!capability.meta.supportsBrightness)
            return { ok: false, errorCode: 'unsupported', detail: null };
          msg.brightness = Math.round((action.brightness / 100) * 254);
        }
        if (action.colorTempK !== undefined) {
          if (!capability.meta.supportsColorTemp)
            return { ok: false, errorCode: 'unsupported', detail: null };
          msg.color_temp = clampColorTempMireds(
            kelvinToMireds(action.colorTempK),
            binding.minMireds,
            binding.maxMireds,
          );
        }
        if (action.rgb !== undefined) {
          if (!capability.meta.supportsColor) return { ok: false, errorCode: 'unsupported', detail: null };
          const rgb = action.white !== undefined ? mixRgbWhite(action.rgb, action.white) : action.rgb;
          msg.color = { r: rgb[0], g: rgb[1], b: rgb[2] };
        }
        return { ok: true, message: msg, isDoorCommand: false };
      }
      case 'turn_off':
        return { ok: true, message: { state: offVal }, isDoorCommand: false };
      case 'toggle': {
        const cur = binding.featureProps.state
          ? matchBinary(currentRawState[binding.featureProps.state], binding.binaryOn, binding.binaryOff)
          : null;
        return {
          ok: true,
          message: { state: cur === null ? 'TOGGLE' : cur ? offVal : onVal },
          isDoorCommand: false,
        };
      }
      case 'set_brightness':
        if (!capability.meta.supportsBrightness) return { ok: false, errorCode: 'unsupported', detail: null };
        if (action.brightness < 0 || action.brightness > 100)
          return { ok: false, errorCode: 'out_of_range', detail: null };
        return {
          ok: true,
          message: { brightness: Math.round((action.brightness / 100) * 254) },
          isDoorCommand: false,
        };
      case 'set_color_temp':
        if (!capability.meta.supportsColorTemp) return { ok: false, errorCode: 'unsupported', detail: null };
        return {
          ok: true,
          message: {
            color_temp: clampColorTempMireds(
              kelvinToMireds(action.colorTempK),
              binding.minMireds,
              binding.maxMireds,
            ),
          },
          isDoorCommand: false,
        };
      case 'set_color': {
        if (!capability.meta.supportsColor) return { ok: false, errorCode: 'unsupported', detail: null };
        const rgb = action.white !== undefined ? mixRgbWhite(action.rgb, action.white) : action.rgb;
        return {
          ok: true,
          message: { color: { r: rgb[0], g: rgb[1], b: rgb[2] } },
          isDoorCommand: false,
        };
      }
      default:
        return { ok: false, errorCode: 'unsupported', detail: null };
    }
  }

  if (kind === 'switch' || kind === 'valve') {
    if (binding.exposeType === 'composite' && binding.featureProps.state === 'warning') {
      if (action.kind === 'turn_on') {
        return {
          ok: true,
          message: { warning: { mode: 'burglar', level: 'high', strobe: false, duration: 300 } },
          isDoorCommand: false,
        };
      }
      if (action.kind === 'turn_off') {
        return {
          ok: true,
          message: { warning: { mode: 'stop', level: 'low', strobe: false, duration: 0 } },
          isDoorCommand: false,
        };
      }
      return { ok: false, errorCode: 'unsupported', detail: null };
    }
    const baseKey = stripEndpointSuffix(binding.featureProps.state ?? 'state', binding.endpointName);
    const isDoorSwitch =
      capability.meta.doorKind === 'pulse' ||
      capability.meta.deviceClass === 'garage' ||
      capability.meta.deviceClass === 'gate' ||
      capability.meta.deviceClass === 'door';
    switch (action.kind) {
      case 'turn_on':
        return { ok: true, message: { [baseKey]: onVal }, isDoorCommand: isDoorSwitch };
      case 'turn_off':
        return { ok: true, message: { [baseKey]: offVal }, isDoorCommand: isDoorSwitch };
      case 'toggle': {
        const cur = binding.featureProps.state
          ? matchBinary(currentRawState[binding.featureProps.state], binding.binaryOn, binding.binaryOff)
          : null;
        return { ok: true, message: { [baseKey]: cur ? offVal : onVal }, isDoorCommand: isDoorSwitch };
      }
      case 'door':
        if (action.command === 'open') {
          return { ok: true, message: { [baseKey]: onVal }, isDoorCommand: true };
        }
        if (action.command === 'close') {
          const val = baseKey === 'trigger' ? onVal : offVal;
          return { ok: true, message: { [baseKey]: val }, isDoorCommand: true };
        }
        return { ok: false, errorCode: 'unsupported', detail: null };
      default:
        return { ok: false, errorCode: 'unsupported', detail: null };
    }
  }

  if (kind === 'fan') {
    const stateKey = stripEndpointSuffix(binding.featureProps.state ?? 'fan_state', binding.endpointName);
    switch (action.kind) {
      case 'turn_on':
        return { ok: true, message: { [stateKey]: onVal }, isDoorCommand: false };
      case 'turn_off':
        return { ok: true, message: { [stateKey]: offVal }, isDoorCommand: false };
      case 'toggle': {
        const cur = binding.featureProps.state
          ? matchBinary(currentRawState[binding.featureProps.state], binding.binaryOn, binding.binaryOff)
          : null;
        return { ok: true, message: { [stateKey]: cur ? offVal : onVal }, isDoorCommand: false };
      }
      case 'set_value':
        if (typeof action.value === 'number' && binding.featureProps.speed) {
          if (
            (binding.valueMin !== undefined && action.value < binding.valueMin) ||
            (binding.valueMax !== undefined && action.value > binding.valueMax)
          ) {
            return { ok: false, errorCode: 'out_of_range', detail: null };
          }
          const speedKey = stripEndpointSuffix(binding.featureProps.speed, binding.endpointName);
          return { ok: true, message: { [speedKey]: action.value }, isDoorCommand: false };
        }
        if (typeof action.value === 'string' && binding.featureProps.fanMode) {
          if (capability.meta.options && !capability.meta.options.includes(action.value)) {
            return { ok: false, errorCode: 'unsupported', detail: null };
          }
          const modeKey = stripEndpointSuffix(binding.featureProps.fanMode, binding.endpointName);
          return { ok: true, message: { [modeKey]: action.value }, isDoorCommand: false };
        }
        return { ok: false, errorCode: 'unsupported', detail: null };
      default:
        return { ok: false, errorCode: 'unsupported', detail: null };
    }
  }

  if (kind === 'cover') {
    if (action.kind === 'door') {
      if (action.command === 'open') return { ok: true, message: { state: 'OPEN' }, isDoorCommand: true };
      if (action.command === 'close') return { ok: true, message: { state: 'CLOSE' }, isDoorCommand: true };
      if (action.command === 'stop') {
        if (capability.meta.supportsStop === false)
          return { ok: false, errorCode: 'unsupported', detail: null };
        return { ok: true, message: { state: 'STOP' }, isDoorCommand: true };
      }
      return { ok: false, errorCode: 'unsupported', detail: null };
    }
    if (action.kind === 'set_cover') {
      const msg: Record<string, unknown> = {};
      if (action.command) {
        if (action.command === 'stop' && capability.meta.supportsStop === false) {
          return { ok: false, errorCode: 'unsupported', detail: null };
        }
        msg.state = action.command.toUpperCase();
      }
      if (action.position !== undefined) {
        if (!capability.meta.supportsPosition) return { ok: false, errorCode: 'unsupported', detail: null };
        if (action.position < 0 || action.position > 100)
          return { ok: false, errorCode: 'out_of_range', detail: null };
        msg.position = Math.round(action.position);
      }
      if (action.tilt !== undefined) {
        if (!capability.meta.supportsTilt) return { ok: false, errorCode: 'unsupported', detail: null };
        if (action.tilt < 0 || action.tilt > 100)
          return { ok: false, errorCode: 'out_of_range', detail: null };
        msg.tilt = Math.round(action.tilt);
      }
      if (Object.keys(msg).length === 0) return { ok: false, errorCode: 'unsupported', detail: null };
      const isDoor =
        capability.meta.deviceClass === 'door' ||
        capability.meta.deviceClass === 'gate' ||
        capability.meta.deviceClass === 'garage';
      return { ok: true, message: msg, isDoorCommand: isDoor };
    }
    return { ok: false, errorCode: 'unsupported', detail: null };
  }

  if (kind === 'climate') {
    if (action.kind === 'set_temperature') {
      const setpointProp = binding.featureProps.setpoint;
      if (!setpointProp) return { ok: false, errorCode: 'unsupported', detail: null };
      if (
        (binding.valueMin !== undefined && action.temperature < binding.valueMin) ||
        (binding.valueMax !== undefined && action.temperature > binding.valueMax)
      ) {
        return { ok: false, errorCode: 'out_of_range', detail: null };
      }
      const key = stripEndpointSuffix(setpointProp, binding.endpointName);
      return { ok: true, message: { [key]: action.temperature }, isDoorCommand: false };
    }
    if (action.kind === 'set_climate_mode') {
      const modeProp = binding.featureProps.systemMode;
      if (!modeProp) return { ok: false, errorCode: 'unsupported', detail: null };
      if (capability.meta.hvacModes && !capability.meta.hvacModes.includes(action.mode)) {
        return { ok: false, errorCode: 'unsupported', detail: null };
      }
      const key = stripEndpointSuffix(modeProp, binding.endpointName);
      return { ok: true, message: { [key]: action.mode }, isDoorCommand: false };
    }
    return { ok: false, errorCode: 'unsupported', detail: null };
  }

  if (kind === 'lock') {
    if (action.kind === 'door') {
      if (action.command === 'lock') return { ok: true, message: { state: 'LOCK' }, isDoorCommand: true };
      if (action.command === 'unlock') return { ok: true, message: { state: 'UNLOCK' }, isDoorCommand: true };
    }
    return { ok: false, errorCode: 'unsupported', detail: null };
  }

  if (kind === 'button') {
    if (action.kind === 'set_value' && binding.featureProps.value) {
      if (typeof action.value === 'number') {
        if (
          (binding.valueMin !== undefined && action.value < binding.valueMin) ||
          (binding.valueMax !== undefined && action.value > binding.valueMax)
        ) {
          return { ok: false, errorCode: 'out_of_range', detail: null };
        }
      }
      if (
        typeof action.value === 'string' &&
        capability.meta.options &&
        !capability.meta.options.includes(action.value)
      ) {
        return { ok: false, errorCode: 'unsupported', detail: null };
      }
      const key = stripEndpointSuffix(binding.featureProps.value, binding.endpointName);
      return { ok: true, message: { [key]: action.value }, isDoorCommand: false };
    }
    return { ok: false, errorCode: 'unsupported', detail: null };
  }

  return { ok: false, errorCode: 'unsupported', detail: null };
}

function clampColorTempMireds(mireds: number, min?: number, max?: number): number {
  let out = mireds;
  if (min !== undefined && out < min) out = min;
  if (max !== undefined && out > max) out = max;
  return out;
}

function stripEndpointSuffix(property: string, endpointName: string | undefined): string {
  if (!endpointName) return property;
  const suffix = `_${endpointName}`;
  return property.endsWith(suffix) ? property.slice(0, -suffix.length) : property;
}
