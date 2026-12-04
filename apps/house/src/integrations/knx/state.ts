// Translating incoming KNX bus telegrams to Whombat capability state and planning KNX writes for actions.
import {
  type HouseActionCommand,
  type HouseActionErrorCode,
  type HouseCapabilityState,
  type HouseCoverState,
  type HouseRgb,
  mixRgbWhite,
} from '@whombat/core';
import { decodeDpt, dptMainType, encodeDpt, type KnxRgbwValue } from './dpt.js';
import type { KnxAddressRef, KnxCapabilityConfig } from './mapping.js';
import { ApciType, type KnxCemiTelegram } from './protocol.js';

// ---------------------------------------------------------------------------------------------------------------
// Incoming telegram -> HouseCapabilityState
// ---------------------------------------------------------------------------------------------------------------

/** Runtime tracking for a setpoint-shift KNX thermostat: base temperature = effective target − shift. */
export interface KnxClimateShiftState {
  /** Most recently heard setpoint shift in Kelvin (after applying DPT 6.010 step or DPT 9.002 value). */
  shiftK: number | null;
  /** Derived actuator base temperature in °C once both effective target temperature and shift have been heard. */
  baseTemp: number | null;
}

export interface AppliedTelegram {
  state: HouseCapabilityState;
  pressed?: boolean;
  /** Updated shift runtime state when a climate target or setpoint shift telegram was applied. */
  climateShift?: KnxClimateShiftState;
}

const DEFAULT_SETPOINT_SHIFT_STEP = 0.1;
const DEFAULT_SETPOINT_SHIFT_MIN = -6;
const DEFAULT_SETPOINT_SHIFT_MAX = 6;

const round2 = (n: number): number => Math.round(n * 100) / 100;

/**
 * Applies an incoming KNX group telegram (GroupValue_Write or GroupValue_Response) to one capability's
 * current state. Returns null when the telegram does not apply to this capability or fails to decode.
 */
export function applyTelegramToCapability(
  cap: KnxCapabilityConfig,
  prev: HouseCapabilityState | null,
  telegram: KnxCemiTelegram,
  timestampIso: string,
  prevClimateShift?: KnxClimateShiftState | null,
): AppliedTelegram | null {
  if (telegram.apci !== ApciType.GROUP_VALUE_WRITE && telegram.apci !== ApciType.GROUP_VALUE_RESPONSE) {
    return null;
  }
  const ga = telegram.destinationAddress;
  const a = cap.addresses;
  const base: HouseCapabilityState = prev
    ? { ...prev, available: true, stale: false, lastChanged: timestampIso }
    : { available: true, stale: false, lastChanged: timestampIso };

  if (cap.kind === 'light') {
    const swRef = a.switchStatusGa ?? a.switchGa;
    if (swRef && swRef.ga === ga) {
      const val = decodeDpt(swRef.dpt, telegram.shortData, telegram.payload);
      if (typeof val !== 'boolean') return null;
      return { state: { ...base, on: val } };
    }
    const brRef = a.brightnessStatusGa ?? a.brightnessGa;
    if (brRef && brRef.ga === ga) {
      const val = decodeDpt(brRef.dpt, telegram.shortData, telegram.payload);
      if (typeof val !== 'number') return null;
      const pct = Math.min(100, Math.max(0, Math.round(val)));
      const on = a.switchStatusGa ? base.on : pct > 0;
      return { state: { ...base, brightness: pct, ...(on !== undefined ? { on } : {}) } };
    }
    const ctRef = a.colorTempStatusGa ?? a.colorTempGa;
    if (ctRef && ctRef.ga === ga) {
      const val = decodeDpt(ctRef.dpt, telegram.shortData, telegram.payload);
      if (typeof val !== 'number' || val <= 0) return null;
      return { state: { ...base, colorTempK: Math.round(val) } };
    }
    const rgbRef = a.rgbStatusGa ?? a.rgbGa;
    if (rgbRef && rgbRef.ga === ga) {
      const val = decodeDpt(rgbRef.dpt, telegram.shortData, telegram.payload);
      if (!Array.isArray(val)) return null;
      return { state: { ...base, rgb: val as HouseRgb } };
    }
    const rgbwRef = a.rgbwStatusGa ?? a.rgbwGa;
    if (rgbwRef && rgbwRef.ga === ga) {
      const val = decodeDpt(rgbwRef.dpt, telegram.shortData, telegram.payload);
      if (!val || typeof val !== 'object' || Array.isArray(val)) return null;
      const rgbw = val as KnxRgbwValue;
      const next: HouseCapabilityState = { ...base };
      if (rgbw.r !== undefined && rgbw.g !== undefined && rgbw.b !== undefined) {
        next.rgb = [rgbw.r, rgbw.g, rgbw.b];
      }
      if (rgbw.w !== undefined) next.white = rgbw.w;
      return { state: next };
    }
    return null;
  }

  if (cap.kind === 'switch') {
    const swRef = a.switchStatusGa ?? a.switchGa;
    if (swRef && swRef.ga === ga) {
      const val = decodeDpt(swRef.dpt, telegram.shortData, telegram.payload);
      if (typeof val !== 'boolean') return null;
      return { state: { ...base, on: val } };
    }
    return null;
  }

  if (cap.kind === 'cover') {
    const posRef = a.positionStatusGa ?? a.positionGa;
    if (posRef && posRef.ga === ga) {
      const val = decodeDpt(posRef.dpt, telegram.shortData, telegram.payload);
      if (typeof val !== 'number') return null;
      // KNX DPT 5.001: 0% = fully up/open, 100% = fully down/closed. Whombat: 100 = open, 0 = closed.
      const whombatPos = Math.min(100, Math.max(0, Math.round(100 - val)));
      // For a door-class cover without position feedback, any command written to the position address
      // (by Whombat or another bus device) only starts movement: report closing/opening and never claim
      // an unreported final position or closed/open state. Read responses still report actual position.
      if (
        telegram.apci === ApciType.GROUP_VALUE_WRITE &&
        !a.positionStatusGa &&
        cap.deviceClass !== null &&
        DOOR_COVER_CLASSES.has(cap.deviceClass)
      ) {
        const coverState: HouseCoverState =
          whombatPos === 0
            ? 'closing'
            : whombatPos === 100
              ? 'opening'
              : typeof prev?.position === 'number'
                ? whombatPos < prev.position
                  ? 'closing'
                  : 'opening'
                : whombatPos <= 50
                  ? 'closing'
                  : 'opening';
        const { position: _unconfirmedPos, ...withoutPosition } = base;
        return { state: { ...withoutPosition, coverState } };
      }
      const coverState: HouseCoverState = whombatPos === 0 ? 'closed' : 'open';
      return { state: { ...base, position: whombatPos, coverState } };
    }
    const tiltRef = a.tiltStatusGa ?? a.tiltGa;
    if (tiltRef && tiltRef.ga === ga) {
      const val = decodeDpt(tiltRef.dpt, telegram.shortData, telegram.payload);
      if (typeof val !== 'number') return null;
      const whombatTilt =
        tiltRef.dpt === '5.003'
          ? Math.min(100, Math.max(0, Math.round(100 - (val / 360) * 100)))
          : Math.min(100, Math.max(0, Math.round(100 - val)));
      return { state: { ...base, tilt: whombatTilt } };
    }
    if (!posRef && a.moveGa && a.moveGa.ga === ga) {
      const val = decodeDpt(a.moveGa.dpt, telegram.shortData, telegram.payload);
      if (typeof val !== 'boolean') return null;
      return { state: { ...base, coverState: val ? 'closing' : 'opening' } };
    }
    if (!posRef && a.stopGa && a.stopGa.ga === ga) {
      return { state: { ...base, coverState: 'stopped' } };
    }
    return null;
  }

  if (cap.kind === 'climate') {
    if (a.temperatureGa && a.temperatureGa.ga === ga) {
      const val = decodeDpt(a.temperatureGa.dpt, telegram.shortData, telegram.payload);
      if (typeof val !== 'number') return null;
      return { state: { ...base, temperature: val, unit: '°C' } };
    }
    const spRef = a.setpointStatusGa ?? a.setpointGa;
    if (spRef && spRef.ga === ga) {
      const val = decodeDpt(spRef.dpt, telegram.shortData, telegram.payload);
      if (typeof val !== 'number') return null;
      const shiftK = prevClimateShift?.shiftK ?? null;
      const climateShift: KnxClimateShiftState | undefined =
        a.setpointShiftGa || a.setpointShiftStatusGa
          ? { shiftK, baseTemp: shiftK !== null ? round2(val - shiftK) : null }
          : undefined;
      return {
        state: { ...base, targetTemp: val, unit: '°C' },
        ...(climateShift ? { climateShift } : {}),
      };
    }
    const shiftRef = a.setpointShiftStatusGa ?? a.setpointShiftGa;
    if (shiftRef && shiftRef.ga === ga) {
      const raw = decodeDpt(shiftRef.dpt, telegram.shortData, telegram.payload);
      if (typeof raw !== 'number') return null;
      const shiftK =
        dptMainType(shiftRef.dpt) === 6
          ? round2(raw * (cap.setpointShiftStep ?? DEFAULT_SETPOINT_SHIFT_STEP))
          : round2(raw);
      const baseTemp =
        prevClimateShift?.baseTemp ??
        (typeof prev?.targetTemp === 'number' ? round2(prev.targetTemp - shiftK) : null);
      const nextTarget = baseTemp !== null ? round2(baseTemp + shiftK) : prev?.targetTemp;
      return {
        state: {
          ...base,
          ...(typeof nextTarget === 'number' ? { targetTemp: nextTarget, unit: '°C' } : {}),
        },
        climateShift: { shiftK, baseTemp },
      };
    }
    const modeRef = a.modeStatusGa ?? a.modeGa;
    if (modeRef && modeRef.ga === ga) {
      const val = decodeDpt(modeRef.dpt, telegram.shortData, telegram.payload);
      if (typeof val !== 'string') return null;
      if (modeRef.dpt === '20.102') {
        const isOff = val === 'frost_protection';
        return { state: { ...base, hvacMode: isOff ? 'off' : 'heat', on: !isOff } };
      }
      const on = val !== 'off';
      return { state: { ...base, hvacMode: val, on } };
    }
    return null;
  }

  if (cap.kind === 'sensor' && a.valueGa && a.valueGa.ga === ga) {
    const val = decodeDpt(a.valueGa.dpt, telegram.shortData, telegram.payload);
    if (typeof val !== 'number') return null;
    return {
      state: {
        ...base,
        value: val,
        ...(cap.unit ? { unit: cap.unit } : {}),
        ...(cap.deviceClass === 'temperature' ? { temperature: val } : {}),
      },
    };
  }

  if (cap.kind === 'binary' && a.valueGa && a.valueGa.ga === ga) {
    const val = decodeDpt(a.valueGa.dpt, telegram.shortData, telegram.payload);
    if (typeof val !== 'boolean') return null;
    return {
      state: {
        ...base,
        on: val,
        value: val,
        ...(cap.isContact ? { contactOpen: val } : {}),
      },
    };
  }

  if (cap.kind === 'energy' && a.valueGa && a.valueGa.ga === ga) {
    const val = decodeDpt(a.valueGa.dpt, telegram.shortData, telegram.payload);
    if (typeof val !== 'number') return null;
    if (cap.deviceClass === 'power') {
      const watts = cap.unit === 'kW' ? Math.round(val * 1000) : Math.round(val);
      const direction = watts > 15 ? 'import' : watts < -15 ? 'export' : 'idle';
      return {
        state: {
          ...base,
          value: val,
          unit: cap.unit ?? 'W',
          powerW: watts,
          direction,
        },
      };
    }
    const kwh = cap.unit === 'Wh' ? Math.round((val / 1000) * 1000) / 1000 : val;
    return {
      state: {
        ...base,
        value: val,
        unit: cap.unit ?? 'kWh',
        energyKwh: kwh,
      },
    };
  }

  if (cap.kind === 'button' && a.valueGa && a.valueGa.ga === ga) {
    const val = decodeDpt(a.valueGa.dpt, telegram.shortData, telegram.payload);
    if (val !== true) return null;
    return { state: { ...base, lastPressedAt: timestampIso }, pressed: true };
  }

  return null;
}

// ---------------------------------------------------------------------------------------------------------------
// HouseActionCommand -> planned KNX writes
// ---------------------------------------------------------------------------------------------------------------

/**
 * Returns the dedicated status group address that confirms a write to `writeGa` on `cap`, or null when
 * no separate status address exists (used by multicast routing to know if an action can be confirmed).
 */
export function statusAddressForWrite(cap: KnxCapabilityConfig, writeGa: string): string | null {
  const a = cap.addresses;
  if (a.switchGa?.ga === writeGa && a.switchStatusGa && a.switchStatusGa.ga !== writeGa) {
    return a.switchStatusGa.ga;
  }
  if (a.brightnessGa?.ga === writeGa && a.brightnessStatusGa && a.brightnessStatusGa.ga !== writeGa) {
    return a.brightnessStatusGa.ga;
  }
  if (a.dimmingGa?.ga === writeGa && a.brightnessStatusGa && a.brightnessStatusGa.ga !== writeGa) {
    return a.brightnessStatusGa.ga;
  }
  if (a.colorTempGa?.ga === writeGa && a.colorTempStatusGa && a.colorTempStatusGa.ga !== writeGa) {
    return a.colorTempStatusGa.ga;
  }
  if (a.rgbGa?.ga === writeGa && a.rgbStatusGa && a.rgbStatusGa.ga !== writeGa) {
    return a.rgbStatusGa.ga;
  }
  if (a.rgbwGa?.ga === writeGa && a.rgbwStatusGa && a.rgbwStatusGa.ga !== writeGa) {
    return a.rgbwStatusGa.ga;
  }
  if ((a.moveGa?.ga === writeGa || a.positionGa?.ga === writeGa) && a.positionStatusGa) {
    return a.positionStatusGa.ga !== writeGa ? a.positionStatusGa.ga : null;
  }
  if (a.tiltGa?.ga === writeGa && a.tiltStatusGa && a.tiltStatusGa.ga !== writeGa) {
    return a.tiltStatusGa.ga;
  }
  if (a.setpointGa?.ga === writeGa && a.setpointStatusGa && a.setpointStatusGa.ga !== writeGa) {
    return a.setpointStatusGa.ga;
  }
  if (a.setpointShiftGa?.ga === writeGa) {
    if (a.setpointShiftStatusGa && a.setpointShiftStatusGa.ga !== writeGa) return a.setpointShiftStatusGa.ga;
    if (a.setpointStatusGa && a.setpointStatusGa.ga !== writeGa) return a.setpointStatusGa.ga;
  }
  if (a.modeGa?.ga === writeGa && a.modeStatusGa && a.modeStatusGa.ga !== writeGa) {
    return a.modeStatusGa.ga;
  }
  return null;
}

export interface KnxPlannedWrite {
  ga: string;
  shortData: number;
  payload: Uint8Array;
}

export type KnxActionPlan =
  | { ok: true; writes: KnxPlannedWrite[]; isDoor: boolean }
  | { ok: false; errorCode: HouseActionErrorCode };

function encodeWrite(ref: KnxAddressRef, value: unknown): KnxPlannedWrite {
  const enc = encodeDpt(ref.dpt, value);
  return { ga: ref.ga, shortData: enc.shortData, payload: enc.payload };
}

const DOOR_COVER_CLASSES = new Set(['door', 'gate', 'garage']);

export function planKnxAction(
  cap: KnxCapabilityConfig,
  currentState: HouseCapabilityState | null,
  action: HouseActionCommand,
  climateShift?: KnxClimateShiftState | null,
): KnxActionPlan {
  if (cap.readOnly) return { ok: false, errorCode: 'read_only' };
  const a = cap.addresses;
  const isDoor =
    action.kind === 'door' ||
    (cap.kind === 'cover' && cap.deviceClass !== null && DOOR_COVER_CLASSES.has(cap.deviceClass));

  if (cap.kind === 'light') {
    if (action.kind === 'turn_on') {
      const writes: KnxPlannedWrite[] = [];
      if (action.brightness !== undefined) {
        if (action.brightness === 0) {
          if (a.switchGa) writes.push(encodeWrite(a.switchGa, false));
          else if (a.brightnessGa) writes.push(encodeWrite(a.brightnessGa, 0));
          else return { ok: false, errorCode: 'unsupported' };
          return { ok: true, writes, isDoor: false };
        }
        if (a.brightnessGa) writes.push(encodeWrite(a.brightnessGa, action.brightness));
        else if (a.switchGa) writes.push(encodeWrite(a.switchGa, true));
        else return { ok: false, errorCode: 'unsupported' };
      }
      if (action.colorTempK !== undefined) {
        if (!a.colorTempGa) return { ok: false, errorCode: 'unsupported' };
        writes.push(encodeWrite(a.colorTempGa, action.colorTempK));
      }
      if (action.rgb !== undefined) {
        if (a.rgbwGa) {
          writes.push(
            encodeWrite(
              a.rgbwGa,
              action.white !== undefined
                ? { r: action.rgb[0], g: action.rgb[1], b: action.rgb[2], w: action.white }
                : { r: action.rgb[0], g: action.rgb[1], b: action.rgb[2] },
            ),
          );
        } else if (a.rgbGa) {
          const rgb = action.white !== undefined ? mixRgbWhite(action.rgb, action.white) : action.rgb;
          writes.push(encodeWrite(a.rgbGa, rgb));
        } else {
          return { ok: false, errorCode: 'unsupported' };
        }
      }
      if (writes.length === 0) {
        if (a.switchGa) writes.push(encodeWrite(a.switchGa, true));
        else if (a.brightnessGa) writes.push(encodeWrite(a.brightnessGa, 100));
        else if (a.dimmingGa) writes.push(encodeWrite(a.dimmingGa, { control: 1, stepCode: 1 }));
        else return { ok: false, errorCode: 'unsupported' };
      }
      return { ok: true, writes, isDoor: false };
    }
    if (action.kind === 'turn_off') {
      if (a.switchGa) return { ok: true, writes: [encodeWrite(a.switchGa, false)], isDoor: false };
      if (a.brightnessGa) return { ok: true, writes: [encodeWrite(a.brightnessGa, 0)], isDoor: false };
      if (a.dimmingGa) {
        return { ok: true, writes: [encodeWrite(a.dimmingGa, { control: 0, stepCode: 1 })], isDoor: false };
      }
      return { ok: false, errorCode: 'unsupported' };
    }
    if (action.kind === 'toggle') {
      if (typeof currentState?.on !== 'boolean') return { ok: false, errorCode: 'unknown_state' };
      const target = !currentState.on;
      if (a.switchGa) return { ok: true, writes: [encodeWrite(a.switchGa, target)], isDoor: false };
      if (a.brightnessGa) {
        return { ok: true, writes: [encodeWrite(a.brightnessGa, target ? 100 : 0)], isDoor: false };
      }
      return { ok: false, errorCode: 'unsupported' };
    }
    if (action.kind === 'set_brightness') {
      if (action.brightness < 0 || action.brightness > 100) return { ok: false, errorCode: 'out_of_range' };
      if (a.brightnessGa) {
        return { ok: true, writes: [encodeWrite(a.brightnessGa, action.brightness)], isDoor: false };
      }
      return { ok: false, errorCode: 'unsupported' };
    }
    if (action.kind === 'set_color_temp') {
      if (!a.colorTempGa) return { ok: false, errorCode: 'unsupported' };
      if (action.colorTempK < 2000 || action.colorTempK > 6500) {
        return { ok: false, errorCode: 'out_of_range' };
      }
      return { ok: true, writes: [encodeWrite(a.colorTempGa, action.colorTempK)], isDoor: false };
    }
    if (action.kind === 'set_color') {
      if (a.rgbwGa) {
        return {
          ok: true,
          writes: [
            encodeWrite(
              a.rgbwGa,
              action.white !== undefined
                ? { r: action.rgb[0], g: action.rgb[1], b: action.rgb[2], w: action.white }
                : { r: action.rgb[0], g: action.rgb[1], b: action.rgb[2] },
            ),
          ],
          isDoor: false,
        };
      }
      if (!a.rgbGa) return { ok: false, errorCode: 'unsupported' };
      const rgb = action.white !== undefined ? mixRgbWhite(action.rgb, action.white) : action.rgb;
      return { ok: true, writes: [encodeWrite(a.rgbGa, rgb)], isDoor: false };
    }
    return { ok: false, errorCode: 'unsupported' };
  }

  if (cap.kind === 'switch') {
    if (!a.switchGa) return { ok: false, errorCode: 'read_only' };
    if (action.kind === 'turn_on') {
      return { ok: true, writes: [encodeWrite(a.switchGa, true)], isDoor: false };
    }
    if (action.kind === 'turn_off') {
      return { ok: true, writes: [encodeWrite(a.switchGa, false)], isDoor: false };
    }
    if (action.kind === 'toggle') {
      if (typeof currentState?.on !== 'boolean') return { ok: false, errorCode: 'unknown_state' };
      return { ok: true, writes: [encodeWrite(a.switchGa, !currentState.on)], isDoor: false };
    }
    if (action.kind === 'door' && action.command === 'open') {
      return { ok: true, writes: [encodeWrite(a.switchGa, true)], isDoor: true };
    }
    return { ok: false, errorCode: 'unsupported' };
  }

  if (cap.kind === 'cover') {
    const cmd =
      action.kind === 'door'
        ? action.command === 'open' || action.command === 'close' || action.command === 'stop'
          ? action.command
          : null
        : action.kind === 'set_cover'
          ? (action.command ?? null)
          : null;

    if (action.kind === 'door' && !cmd) return { ok: false, errorCode: 'unsupported' };

    if (cmd === 'open') {
      if (a.moveGa) return { ok: true, writes: [encodeWrite(a.moveGa, false)], isDoor };
      if (a.positionGa) return { ok: true, writes: [encodeWrite(a.positionGa, 0)], isDoor };
      return { ok: false, errorCode: 'unsupported' };
    }
    if (cmd === 'close') {
      if (a.moveGa) return { ok: true, writes: [encodeWrite(a.moveGa, true)], isDoor };
      if (a.positionGa) return { ok: true, writes: [encodeWrite(a.positionGa, 100)], isDoor };
      return { ok: false, errorCode: 'unsupported' };
    }
    if (cmd === 'stop') {
      if (!a.stopGa) return { ok: false, errorCode: 'unsupported' };
      if (a.stopGa.dpt === '3.008') {
        return { ok: true, writes: [encodeWrite(a.stopGa, { control: 0, stepCode: 0 })], isDoor };
      }
      // DPT 1.010: 0 = stop; DPT 1.007/1.001: 1 = step/stop pulse.
      const stopVal = a.stopGa.dpt !== '1.010';
      return { ok: true, writes: [encodeWrite(a.stopGa, stopVal)], isDoor };
    }
    if (action.kind === 'set_cover') {
      const writes: KnxPlannedWrite[] = [];
      if (action.position !== undefined) {
        if (!a.positionGa) return { ok: false, errorCode: 'unsupported' };
        if (action.position < 0 || action.position > 100) return { ok: false, errorCode: 'out_of_range' };
        writes.push(encodeWrite(a.positionGa, 100 - action.position));
      }
      if (action.tilt !== undefined) {
        if (!a.tiltGa) return { ok: false, errorCode: 'unsupported' };
        if (action.tilt < 0 || action.tilt > 100) return { ok: false, errorCode: 'out_of_range' };
        const tiltVal =
          a.tiltGa.dpt === '5.003' ? Math.round(((100 - action.tilt) / 100) * 360) : 100 - action.tilt;
        writes.push(encodeWrite(a.tiltGa, tiltVal));
      }
      if (writes.length > 0) return { ok: true, writes, isDoor };
    }
    return { ok: false, errorCode: 'unsupported' };
  }

  if (cap.kind === 'climate') {
    if (action.kind === 'set_temperature') {
      if (!a.setpointGa && !a.setpointShiftGa) return { ok: false, errorCode: 'unsupported' };
      if (
        (typeof cap.min === 'number' && action.temperature < cap.min) ||
        (typeof cap.max === 'number' && action.temperature > cap.max)
      ) {
        return { ok: false, errorCode: 'out_of_range' };
      }
      if (a.setpointShiftGa) {
        const baseTemp =
          climateShift?.baseTemp ??
          (typeof currentState?.targetTemp === 'number' && typeof climateShift?.shiftK === 'number'
            ? round2(currentState.targetTemp - climateShift.shiftK)
            : null);
        if (baseTemp !== null) {
          const deltaK = round2(action.temperature - baseTemp);
          const minShift = cap.setpointShiftMin ?? DEFAULT_SETPOINT_SHIFT_MIN;
          const maxShift = cap.setpointShiftMax ?? DEFAULT_SETPOINT_SHIFT_MAX;
          if (deltaK < minShift - 1e-6 || deltaK > maxShift + 1e-6) {
            return { ok: false, errorCode: 'out_of_range' };
          }
          if (dptMainType(a.setpointShiftGa.dpt) === 6) {
            const step = cap.setpointShiftStep ?? DEFAULT_SETPOINT_SHIFT_STEP;
            const counts = Math.round(deltaK / step);
            if (counts < -128 || counts > 127) return { ok: false, errorCode: 'out_of_range' };
            return { ok: true, writes: [encodeWrite(a.setpointShiftGa, counts)], isDoor: false };
          }
          return { ok: true, writes: [encodeWrite(a.setpointShiftGa, deltaK)], isDoor: false };
        }
        if (!a.setpointGa) return { ok: false, errorCode: 'unknown_state' };
      }
      if (!a.setpointGa) return { ok: false, errorCode: 'unsupported' };
      return { ok: true, writes: [encodeWrite(a.setpointGa, action.temperature)], isDoor: false };
    }
    if (action.kind === 'set_climate_mode') {
      if (!a.modeGa) return { ok: false, errorCode: 'unsupported' };
      try {
        return { ok: true, writes: [encodeWrite(a.modeGa, action.mode)], isDoor: false };
      } catch {
        return { ok: false, errorCode: 'unsupported' };
      }
    }
    return { ok: false, errorCode: 'unsupported' };
  }

  if (cap.kind === 'button') {
    if (!a.valueGa) return { ok: false, errorCode: 'unsupported' };
    if (action.kind === 'press' || (action.kind === 'door' && action.command === 'open')) {
      return { ok: true, writes: [encodeWrite(a.valueGa, true)], isDoor };
    }
    return { ok: false, errorCode: 'unsupported' };
  }

  if (cap.kind === 'scene') {
    if (!a.valueGa) return { ok: false, errorCode: 'unsupported' };
    if (action.kind === 'activate_scene') {
      const sceneNum = a.sceneNumber ?? 0;
      const val = a.valueGa.dpt === '18.001' ? { scene: sceneNum, learn: false } : sceneNum;
      return { ok: true, writes: [encodeWrite(a.valueGa, val)], isDoor: false };
    }
    return { ok: false, errorCode: 'unsupported' };
  }

  return { ok: false, errorCode: 'unsupported' };
}
