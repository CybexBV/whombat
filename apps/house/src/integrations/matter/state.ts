// Pure Matter cluster-attribute to `HouseCapabilityState` projection and Switch event translation.
import type { HouseCapabilityState, HouseCoverState, HouseLockState } from '@whombat/core';
import { matterHueSatToRgb, matterXyToRgb, miredsToKelvin } from './color.js';
import {
  bool,
  type CapabilityDriver,
  CONCENTRATION_UNITS,
  type MappedCapabilityBinding,
  type MatterEndpointSnapshot,
  num,
} from './model.js';

const CONCENTRATION_LEVELS: Record<number, string> = {
  1: 'low',
  2: 'medium',
  3: 'high',
  4: 'critical',
};

const AIR_QUALITY_LABELS: Record<number, string> = {
  1: 'good',
  2: 'fair',
  3: 'moderate',
  4: 'poor',
  5: 'very_poor',
  6: 'extremely_poor',
};

const THERMOSTAT_MODE_TO_WHOMBAT: Record<number, string> = {
  0: 'off',
  1: 'auto',
  3: 'cool',
  4: 'heat',
  5: 'heat',
  7: 'fan_only',
  8: 'dry',
  9: 'off',
};

/** Computes `HouseCapabilityState` for one bound capability from its endpoint's current cluster attributes. */
export function buildCapabilityState(
  binding: MappedCapabilityBinding,
  ep: MatterEndpointSnapshot | undefined,
  opts: {
    connected: boolean;
    reachable: boolean;
    nowIso: string;
    previous?: HouseCapabilityState | null;
  },
): HouseCapabilityState {
  const stale = !opts.connected;
  const available = opts.connected && opts.reachable && Boolean(ep);
  const base: HouseCapabilityState = {
    available,
    stale,
    lastChanged: opts.previous?.lastChanged ?? opts.nowIso,
  };

  if (!ep) {
    return opts.previous ? { ...opts.previous, available: false, stale: true } : base;
  }

  const c = ep.clusters;
  const d = binding.driver;

  switch (d.type) {
    case 'light': {
      const onOffVal = bool(c.onOff?.attributes.onOff);
      const level = num(c.levelControl?.attributes.currentLevel);
      const state: HouseCapabilityState = { ...base };
      if (onOffVal !== null) state.on = onOffVal;
      else if (level !== null) state.on = level > 0;
      if (level !== null) {
        state.brightness = Math.max(0, Math.min(100, Math.round((level / 254) * 100)));
      }
      if (c.colorControl) {
        const cc = c.colorControl.attributes;
        const mode = num(cc.enhancedColorMode) ?? num(cc.colorMode);
        const mireds = num(cc.colorTemperatureMireds);
        if (mireds !== null && mireds > 0 && (mode === 2 || mode === null)) {
          const k = miredsToKelvin(mireds);
          if (k !== null) state.colorTempK = k;
        }
        const cx = num(cc.currentX);
        const cy = num(cc.currentY);
        const enhHue = num(cc.enhancedCurrentHue);
        const hue = num(cc.currentHue);
        const sat = num(cc.currentSaturation);
        if (mode === 1 && cx !== null && cy !== null) {
          state.rgb = matterXyToRgb(cx, cy);
        } else if (mode === 3 && enhHue !== null && sat !== null) {
          state.rgb = matterHueSatToRgb(enhHue, sat, true);
        } else if (mode === 0 && hue !== null && sat !== null) {
          state.rgb = matterHueSatToRgb(hue, sat, false);
        } else if (mode !== 2 && cx !== null && cy !== null) {
          state.rgb = matterXyToRgb(cx, cy);
        } else if (mode !== 2 && hue !== null && sat !== null) {
          state.rgb = matterHueSatToRgb(hue, sat, false);
        }
      }
      return state;
    }

    case 'switch': {
      const onVal = bool(c.onOff?.attributes.onOff);
      return { ...base, ...(onVal !== null ? { on: onVal } : {}) };
    }

    case 'cover': {
      const attrs = c.windowCovering?.attributes ?? {};
      const lift100ths = num(attrs.currentPositionLiftPercent100ths);
      const liftPct = num(attrs.currentPositionLiftPercentage);
      // Matter Window Covering: 0 = fully open, 10000 (100%) = fully closed. Whombat: 100 = open, 0 = closed.
      const position =
        lift100ths !== null
          ? Math.max(0, Math.min(100, Math.round(100 - lift100ths / 100)))
          : liftPct !== null
            ? Math.max(0, Math.min(100, Math.round(100 - liftPct)))
            : null;
      const tilt100ths = num(attrs.currentPositionTiltPercent100ths);
      const tiltPct = num(attrs.currentPositionTiltPercentage);
      const tilt =
        tilt100ths !== null
          ? Math.max(0, Math.min(100, Math.round(100 - tilt100ths / 100)))
          : tiltPct !== null
            ? Math.max(0, Math.min(100, Math.round(100 - tiltPct)))
            : null;

      const opStatus = attrs.operationalStatus;
      const globalMove =
        opStatus && typeof opStatus === 'object'
          ? num((opStatus as { global?: unknown }).global)
          : num(opStatus) !== null
            ? (num(opStatus) as number) & 0x03
            : null;
      let coverState: HouseCoverState = 'unknown';
      if (globalMove === 1) coverState = 'opening';
      else if (globalMove === 2) coverState = 'closing';
      else if (position === 0) coverState = 'closed';
      else if (position !== null && position > 0) coverState = 'open';
      else if (globalMove === 0) coverState = 'stopped';

      return {
        ...base,
        coverState,
        ...(position !== null ? { position } : {}),
        ...(tilt !== null ? { tilt } : {}),
      };
    }

    case 'climate': {
      const attrs = c.thermostat?.attributes ?? {};
      const localCenti = num(attrs.localTemperature);
      const heatCenti = num(attrs.occupiedHeatingSetpoint);
      const coolCenti = num(attrs.occupiedCoolingSetpoint);
      const sysMode = num(attrs.systemMode);
      const runMode = num(attrs.thermostatRunningMode);
      const hvacMode = sysMode !== null ? (THERMOSTAT_MODE_TO_WHOMBAT[sysMode] ?? 'off') : null;

      let targetCenti: number | null = null;
      if (sysMode === 3) targetCenti = coolCenti;
      else if (sysMode === 4 || sysMode === 5) targetCenti = heatCenti;
      else if (sysMode === 1)
        targetCenti = runMode === 3 ? (coolCenti ?? heatCenti) : (heatCenti ?? coolCenti);
      else targetCenti = heatCenti ?? coolCenti;

      const rs = attrs.thermostatRunningState;
      let hvacAction: string | null = null;
      if (rs && typeof rs === 'object') {
        const bits = rs as Record<string, unknown>;
        if (bits.heat || bits.heatStage2) hvacAction = 'heating';
        else if (bits.cool || bits.coolStage2) hvacAction = 'cooling';
        else if (bits.fan || bits.fanStage2 || bits.fanStage3) hvacAction = 'fan';
        else hvacAction = sysMode === 0 ? 'off' : 'idle';
      } else if (typeof rs === 'number') {
        if (rs & 0x09) hvacAction = 'heating';
        else if (rs & 0x12) hvacAction = 'cooling';
        else if (rs & 0x64) hvacAction = 'fan';
        else hvacAction = sysMode === 0 ? 'off' : 'idle';
      } else if (sysMode !== null) {
        hvacAction = sysMode === 0 ? 'off' : 'idle';
      }

      return {
        ...base,
        unit: '°C',
        ...(localCenti !== null ? { temperature: Math.round((localCenti / 100) * 10) / 10 } : {}),
        ...(targetCenti !== null ? { targetTemp: Math.round((targetCenti / 100) * 10) / 10 } : {}),
        ...(hvacMode !== null ? { hvacMode, on: hvacMode !== 'off' } : {}),
        ...(hvacAction !== null ? { hvacAction } : {}),
      };
    }

    case 'lock': {
      const raw = num(c.doorLock?.attributes.lockState);
      let lockState: HouseLockState = 'unknown';
      if (raw === 1) lockState = 'locked';
      else if (raw === 2 || raw === 3) lockState = 'unlocked';
      else if (raw === 0) lockState = 'jammed';
      return { ...base, lockState };
    }

    case 'door_contact': {
      const doorState = num(c.doorLock?.attributes.doorState);
      if (doorState === null) return { ...base, available: false };
      // DoorOpen (0), DoorForcedOpen (3), DoorAjar (5) -> open; DoorClosed (1) -> closed.
      const open = doorState === 0 || doorState === 3 || doorState === 5;
      return { ...base, on: open, contactOpen: open, value: open };
    }

    case 'fan': {
      const attrs = c.fanControl?.attributes ?? {};
      const pct = num(attrs.percentCurrent) ?? num(attrs.percentSetting);
      const mode = num(attrs.fanMode);
      const derivedPct = pct ?? fanModeToPercent(mode);
      const on = mode !== null ? mode !== 0 : (derivedPct ?? 0) > 0;
      return {
        ...base,
        on,
        ...(derivedPct !== null ? { value: Math.max(0, Math.min(100, Math.round(derivedPct))) } : {}),
      };
    }

    case 'occupancy': {
      const raw = c.occupancySensing?.attributes.occupancy;
      let occupied: boolean | null = null;
      if (raw && typeof raw === 'object') occupied = Boolean((raw as { occupied?: unknown }).occupied);
      else if (typeof raw === 'number') occupied = Boolean(raw & 1);
      else if (typeof raw === 'boolean') occupied = raw;
      return occupied === null ? { ...base, available: false } : { ...base, on: occupied, value: occupied };
    }

    case 'temperature': {
      const raw = num(c.temperatureMeasurement?.attributes.measuredValue);
      if (raw === null) return { ...base, available: false, unit: '°C' };
      const temp = Math.round((raw / 100) * 100) / 100;
      return { ...base, value: temp, temperature: temp, unit: '°C' };
    }

    case 'humidity': {
      const raw = num(c.relativeHumidityMeasurement?.attributes.measuredValue);
      if (raw === null) return { ...base, available: false, unit: '%' };
      const pct = Math.round((raw / 100) * 10) / 10;
      return { ...base, value: pct, unit: '%' };
    }

    case 'illuminance': {
      const raw = num(c.illuminanceMeasurement?.attributes.measuredValue);
      if (raw === null) return { ...base, available: false, unit: 'lx' };
      const lux = raw <= 0 ? 0 : Math.round(10 ** ((raw - 1) / 10000));
      return { ...base, value: lux, unit: 'lx' };
    }

    case 'pressure': {
      const attrs = c.pressureMeasurement?.attributes ?? {};
      const scaled = num(attrs.scaledValue);
      const scale = num(attrs.scale);
      const raw = num(attrs.measuredValue);
      let hpa: number | null = null;
      if (scaled !== null && scale !== null) {
        // Matter §2.4.5.5: ScaledValue = 10^Scale * Pressure[Pa] -> hPa = ScaledValue * 10^(-Scale) / 100.
        hpa = Math.round(scaled * 10 ** (-scale - 2) * 10) / 10;
      } else if (raw !== null) {
        // Matter §2.4.5.1: MeasuredValue = 10 * Pressure[kPa] = Pressure[hPa].
        hpa = raw;
      }
      if (hpa === null) return { ...base, available: false, unit: 'hPa' };
      return { ...base, value: hpa, unit: 'hPa' };
    }

    case 'boolean_state': {
      const raw = bool(c.booleanState?.attributes.stateValue);
      if (raw === null) return { ...base, available: false };
      const active = d.inverted ? !raw : raw;
      return {
        ...base,
        on: active,
        value: active,
        ...(d.isContact ? { contactOpen: active } : {}),
      };
    }

    case 'smoke': {
      const attrs = c.smokeCoAlarm?.attributes ?? {};
      const smokeState = num(attrs.smokeState);
      const interSmoke = num(attrs.interconnectSmokeAlarm);
      const expressed = num(attrs.expressedState);
      const active =
        (smokeState !== null && smokeState > 0) ||
        (interSmoke !== null && interSmoke > 0) ||
        expressed === 1 ||
        expressed === 7;
      return { ...base, on: active, value: active };
    }

    case 'co': {
      const attrs = c.smokeCoAlarm?.attributes ?? {};
      const coState = num(attrs.coState);
      const interCo = num(attrs.interconnectCoAlarm);
      const expressed = num(attrs.expressedState);
      const active =
        (coState !== null && coState > 0) ||
        (interCo !== null && interCo > 0) ||
        expressed === 2 ||
        expressed === 8;
      return { ...base, on: active, value: active };
    }

    case 'battery_alert': {
      const alert = num(c.smokeCoAlarm?.attributes.batteryAlert);
      const active = alert !== null && alert > 0;
      return { ...base, on: active, value: active };
    }

    case 'hardware_fault': {
      const fault = bool(c.smokeCoAlarm?.attributes.hardwareFaultAlert);
      const active = Boolean(fault);
      return { ...base, on: active, value: active };
    }

    case 'power': {
      const attrs = c.electricalPowerMeasurement?.attributes ?? {};
      const mw = num(attrs.activePower) ?? num(attrs.rmsPower);
      if (mw === null) return { ...base, available: false, unit: 'W' };
      const watts = Math.round((mw / 1000) * 10) / 10;
      const direction = watts > 15 ? 'import' : watts < -15 ? 'export' : 'idle';
      return { ...base, unit: 'W', value: watts, powerW: watts, direction };
    }

    case 'voltage': {
      const attrs = c.electricalPowerMeasurement?.attributes ?? {};
      const mv = num(attrs.rmsVoltage) ?? num(attrs.voltage);
      if (mv === null) return { ...base, available: false, unit: 'V' };
      const volts = Math.round((mv / 1000) * 10) / 10;
      return { ...base, unit: 'V', value: volts };
    }

    case 'current': {
      const attrs = c.electricalPowerMeasurement?.attributes ?? {};
      const ma = num(attrs.rmsCurrent) ?? num(attrs.activeCurrent);
      if (ma === null) return { ...base, available: false, unit: 'A' };
      const amps = Math.round((ma / 1000) * 100) / 100;
      return { ...base, unit: 'A', value: amps };
    }

    case 'energy_imported': {
      const attrs = c.electricalEnergyMeasurement?.attributes ?? {};
      const mwh =
        extractEnergyMwh(attrs.cumulativeEnergyImported) ?? extractEnergyMwh(attrs.periodicEnergyImported);
      if (mwh === null) return { ...base, available: false, unit: 'kWh' };
      const kwh = Math.round((mwh / 1_000_000) * 1000) / 1000;
      return { ...base, unit: 'kWh', value: kwh, energyKwh: kwh };
    }

    case 'energy_exported': {
      const attrs = c.electricalEnergyMeasurement?.attributes ?? {};
      const mwh =
        extractEnergyMwh(attrs.cumulativeEnergyExported) ?? extractEnergyMwh(attrs.periodicEnergyExported);
      if (mwh === null) return { ...base, available: false, unit: 'kWh' };
      const kwh = Math.round((mwh / 1_000_000) * 1000) / 1000;
      return { ...base, unit: 'kWh', value: kwh, energyKwh: kwh };
    }

    case 'button': {
      return {
        ...base,
        ...(opts.previous?.lastPressedAt ? { lastPressedAt: opts.previous.lastPressedAt } : {}),
        ...(opts.previous?.value !== undefined ? { value: opts.previous.value } : {}),
      };
    }

    case 'valve': {
      const attrs = c.valveConfigurationAndControl?.attributes ?? {};
      const curState = num(attrs.currentState);
      const tgtState = num(attrs.targetState);
      const level = num(attrs.currentLevel);
      if (curState === null && level === null) return { ...base, available: false };
      const on =
        curState === 1 || (curState === 2 && tgtState === 1) || (curState === null && (level ?? 0) > 0);
      return {
        ...base,
        on,
        ...(level !== null
          ? { value: level }
          : { value: curState === 1 ? 'open' : curState === 0 ? 'closed' : 'transitioning' }),
      };
    }

    case 'air_quality': {
      const raw = num(c.airQuality?.attributes.airQuality);
      if (raw === null || raw === 0) return { ...base, available: false };
      return { ...base, value: AIR_QUALITY_LABELS[raw] ?? 'unknown' };
    }

    case 'concentration': {
      const attrs = c[d.clusterId]?.attributes ?? {};
      const unitCode = num(attrs.measurementUnit);
      const unit = (unitCode !== null ? CONCENTRATION_UNITS[unitCode] : null) ?? d.defaultUnit;
      const measured = num(attrs.measuredValue);
      if (measured !== null) {
        return { ...base, value: Math.round(measured * 100) / 100, ...(unit ? { unit } : {}) };
      }
      const lvl = num(attrs.levelValue);
      if (lvl !== null && CONCENTRATION_LEVELS[lvl]) {
        return { ...base, value: CONCENTRATION_LEVELS[lvl] };
      }
      return { ...base, available: false, ...(unit ? { unit } : {}) };
    }

    case 'battery': {
      const halfPct = num(c.powerSource?.attributes.batPercentRemaining);
      if (halfPct === null) return { ...base, available: false, unit: '%' };
      const pct = Math.max(0, Math.min(100, Math.round(halfPct / 2)));
      return { ...base, value: pct, unit: '%' };
    }
  }
}

function extractEnergyMwh(struct: unknown): number | null {
  if (!struct || typeof struct !== 'object') return null;
  return num((struct as { energy?: unknown }).energy);
}

function fanModeToPercent(mode: number | null): number | null {
  switch (mode) {
    case 0:
      return 0;
    case 1:
      return 33;
    case 2:
      return 66;
    case 3:
    case 4:
      return 100;
    case 5:
    case 6:
      return 50;
    default:
      return null;
  }
}

/**
 * Translates a Matter Switch cluster event into a normalized Whombat button event kind, or null when the event
 * should not fire a separate trigger (for example `shortRelease` on a multi-press switch that emits
 * `multiPressComplete`, or `initialPress` on a switch that reports release/multi-press events).
 */
export function mapSwitchEvent(
  eventName: string,
  payload: Record<string, unknown> | undefined,
  driver: Extract<CapabilityDriver, { type: 'button' }>,
): string | null {
  switch (eventName) {
    case 'shortRelease':
      return driver.hasMultiPress ? null : 'single';
    case 'longPress':
      return 'long';
    case 'multiPressComplete': {
      const count = num(payload?.totalNumberOfPressesCounted);
      if (count === 1) return 'single';
      if (count === 2) return 'double';
      if (count !== null && count >= 3) return `multi_${count}`;
      return 'multi';
    }
    case 'initialPress':
      return driver.hasRelease || driver.hasMultiPress ? null : 'single';
    case 'switchLatched':
      return 'latched';
    default:
      return null;
  }
}
