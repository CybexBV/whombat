// HAP service builders for everyday controls: lights, fans (on/off), everyday covers and thermostats.
import {
  convertTemp,
  effectiveClimateLimits,
  type HouseActionCommand,
  type HouseCapability,
  type HouseCapabilityState,
  type HouseClimateLimits,
  type HouseDevice,
  type HouseTempUnit,
  resolveClimateTarget,
} from '@whombat/core';
import {
  type Accessory,
  Characteristic,
  type CharacteristicValue,
  HapStatusError,
  Service,
} from 'hap-nodejs';
import {
  allowedHapHvacModes,
  capabilityTempUnit,
  clamp,
  clampTemperatureC,
  colorTempBoundsMired,
  coverStateToPosition,
  coverStateToPositionState,
  hapAngleToTilt,
  hapTargetModeToWhombatHvacMode,
  hsToRgb,
  hvacToCurrentHeatingCoolingState,
  hvacToTargetHeatingCoolingState,
  kelvinToMired,
  miredToKelvin,
  rgbToHs,
  sameNumberList,
  tiltToHapAngle,
  toHapCelsius,
} from './convert.js';
import { checkClimateModeAllowed, type MappedServiceKind } from './policy.js';
import { HAP_STATUS, type HomeKitExposureConfig } from './types.js';

export interface CapabilityUpdater {
  service: Service;
  kind: MappedServiceKind;
  applyState(state: HouseCapabilityState): void;
}

export interface MutableDeviceRef {
  device: HouseDevice;
  roomName: string | null;
  houseTempUnit: HouseTempUnit;
  houseClimateLimits: HouseClimateLimits | null;
  exposure: HomeKitExposureConfig;
}

export function commFailure(): HapStatusError {
  return new HapStatusError(HAP_STATUS.SERVICE_COMMUNICATION_FAILURE);
}

export function isFreshState(state: HouseCapabilityState): boolean {
  return state.available && !state.stale;
}

/**
 * Updates a characteristic with a valid value when fresh, or marks it with
 * `HapStatusError(SERVICE_COMMUNICATION_FAILURE)` when unavailable, stale or unknown so Apple Home
 * never sees a fabricated off/closed/clear/disarmed value.
 */
export function pushOrError(
  characteristic: Characteristic,
  value: CharacteristicValue | null | undefined,
  fresh: boolean,
): void {
  if (!fresh || value === null || value === undefined) {
    characteristic.updateValue(commFailure());
  } else {
    characteristic.updateValue(value);
  }
}

export function asNumber(value: CharacteristicValue): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'boolean') return value ? 1 : 0;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function asBool(value: CharacteristicValue): boolean {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value !== 0;
  return Boolean(value);
}

interface PendingLightWrite {
  on?: boolean;
  brightness?: number;
  colorTempMired?: number;
  hue?: number;
  saturation?: number;
  waiters: { resolve: () => void; reject: (err: unknown) => void }[];
}

export function attachLightService(
  accessory: Accessory,
  cap: HouseCapability,
  serviceName: string,
  getState: () => HouseCapabilityState,
  assertAvailable: () => HouseCapabilityState,
  assertWritable: () => HouseCapability,
  executeAct: (cmd: HouseActionCommand) => Promise<void>,
): CapabilityUpdater {
  const service = accessory.addService(Service.Lightbulb, serviceName, cap.id);
  const onChar = service.getCharacteristic(Characteristic.On);
  const initial = getState();

  const supportsBrightness = Boolean(cap.meta.supportsBrightness) || initial.brightness != null;
  const supportsColorTemp = Boolean(cap.meta.supportsColorTemp) || initial.colorTempK != null;
  const supportsColor = Boolean(cap.meta.supportsColor) || initial.rgb != null;

  const { minMired, maxMired } = colorTempBoundsMired(cap.meta);
  const initialHs = initial.rgb ? rgbToHs(initial.rgb) : { hue: 0, saturation: 100 };
  let lastHue = initialHs.hue;
  let lastSaturation = initialHs.saturation;

  // Coalesce parallel characteristic writes from a single HAP PUT (e.g. Hue + Saturation or On + Brightness)
  // into one Whombat action in the next microtask with zero timer delay.
  let pending: PendingLightWrite | null = null;

  const flush = (): void => {
    const batch = pending;
    pending = null;
    if (!batch) return;

    let command: HouseActionCommand;
    if (batch.on === false) {
      command = { kind: 'turn_off' };
    } else if (batch.on === true) {
      const turnOn: Extract<HouseActionCommand, { kind: 'turn_on' }> = { kind: 'turn_on' };
      if (batch.brightness !== undefined) {
        turnOn.brightness = clamp(Math.round(batch.brightness), 0, 100);
      }
      if (batch.hue !== undefined || batch.saturation !== undefined) {
        lastHue = batch.hue ?? lastHue;
        lastSaturation = batch.saturation ?? lastSaturation;
        turnOn.rgb = hsToRgb(lastHue, lastSaturation);
      } else if (batch.colorTempMired !== undefined) {
        turnOn.colorTempK = miredToKelvin(
          batch.colorTempMired,
          cap.meta.minColorTempK,
          cap.meta.maxColorTempK,
        );
      }
      command = turnOn;
    } else if (batch.hue !== undefined || batch.saturation !== undefined) {
      lastHue = batch.hue ?? lastHue;
      lastSaturation = batch.saturation ?? lastSaturation;
      const rgb = hsToRgb(lastHue, lastSaturation);
      command =
        batch.brightness !== undefined
          ? { kind: 'turn_on', brightness: clamp(Math.round(batch.brightness), 0, 100), rgb }
          : { kind: 'set_color', rgb };
    } else if (batch.colorTempMired !== undefined) {
      const colorTempK = miredToKelvin(batch.colorTempMired, cap.meta.minColorTempK, cap.meta.maxColorTempK);
      command =
        batch.brightness !== undefined
          ? { kind: 'turn_on', brightness: clamp(Math.round(batch.brightness), 0, 100), colorTempK }
          : { kind: 'set_color_temp', colorTempK };
    } else {
      command = { kind: 'set_brightness', brightness: clamp(Math.round(batch.brightness ?? 0), 0, 100) };
    }

    void executeAct(command).then(
      () => {
        for (const w of batch.waiters) w.resolve();
      },
      (err) => {
        for (const w of batch.waiters) w.reject(err);
      },
    );
  };

  const enqueue = (patch: Omit<PendingLightWrite, 'waiters'>): Promise<void> => {
    assertWritable();
    return new Promise<void>((resolve, reject) => {
      if (!pending) {
        pending = { waiters: [] };
        queueMicrotask(flush);
      }
      Object.assign(pending, patch);
      pending.waiters.push({ resolve, reject });
    });
  };

  const brightnessChar = supportsBrightness ? service.getCharacteristic(Characteristic.Brightness) : null;
  const colorTempChar = supportsColorTemp ? service.getCharacteristic(Characteristic.ColorTemperature) : null;
  const hueChar = supportsColor ? service.getCharacteristic(Characteristic.Hue) : null;
  const satChar = supportsColor ? service.getCharacteristic(Characteristic.Saturation) : null;

  if (colorTempChar) {
    // Set an initial error status before narrowing bounds so hap-nodejs never warns about its 140 default.
    colorTempChar.updateValue(commFailure());
    colorTempChar.setProps({ minValue: minMired, maxValue: maxMired, minStep: 1 });
  }

  const apply = (st: HouseCapabilityState): void => {
    const fresh = isFreshState(st);
    pushOrError(onChar, typeof st.on === 'boolean' ? st.on : null, fresh);

    if (brightnessChar) {
      const br =
        typeof st.brightness === 'number'
          ? clamp(Math.round(st.brightness), 0, 100)
          : st.on === false
            ? 0
            : null;
      pushOrError(brightnessChar, br, fresh);
    }

    if (colorTempChar) {
      const mired =
        typeof st.colorTempK === 'number' ? kelvinToMired(st.colorTempK, minMired, maxMired) : null;
      if (!fresh) {
        colorTempChar.updateValue(commFailure());
      } else if (mired !== null) {
        colorTempChar.updateValue(mired);
      } else if (!supportsColor || st.rgb == null) {
        colorTempChar.updateValue(commFailure());
      }
    }

    if (hueChar && satChar) {
      if (!fresh) {
        hueChar.updateValue(commFailure());
        satChar.updateValue(commFailure());
      } else if (st.rgb != null) {
        const hs = rgbToHs(st.rgb);
        lastHue = hs.hue;
        lastSaturation = hs.saturation;
        hueChar.updateValue(hs.hue);
        satChar.updateValue(hs.saturation);
      } else if (!supportsColorTemp || st.colorTempK == null) {
        hueChar.updateValue(commFailure());
        satChar.updateValue(commFailure());
      }
    }
  };

  apply(initial);

  onChar
    .onGet(() => {
      const st = assertAvailable();
      if (typeof st.on !== 'boolean') throw commFailure();
      return st.on;
    })
    .onSet((val) => enqueue({ on: asBool(val) }));

  if (brightnessChar) {
    brightnessChar
      .onGet(() => {
        const st = assertAvailable();
        if (typeof st.brightness === 'number') return clamp(Math.round(st.brightness), 0, 100);
        if (st.on === false) return 0;
        throw commFailure();
      })
      .onSet((val) => enqueue({ brightness: asNumber(val) }));
  }

  if (colorTempChar) {
    colorTempChar
      .onGet(() => {
        const st = assertAvailable();
        if (typeof st.colorTempK !== 'number') throw commFailure();
        return kelvinToMired(st.colorTempK, minMired, maxMired);
      })
      .onSet((val) => enqueue({ colorTempMired: asNumber(val) }));
  }

  if (hueChar && satChar) {
    hueChar
      .onGet(() => {
        const st = assertAvailable();
        if (!st.rgb) throw commFailure();
        return rgbToHs(st.rgb).hue;
      })
      .onSet((val) => enqueue({ hue: asNumber(val) }));
    satChar
      .onGet(() => {
        const st = assertAvailable();
        if (!st.rgb) throw commFailure();
        return rgbToHs(st.rgb).saturation;
      })
      .onSet((val) => enqueue({ saturation: asNumber(val) }));
  }

  return {
    service,
    kind: 'light',
    applyState: apply,
  };
}

/** Fans expose on/off (`Fanv2` `Active`) only until Whombat has a typed fan-speed action. */
export function attachFanService(
  accessory: Accessory,
  cap: HouseCapability,
  serviceName: string,
  getState: () => HouseCapabilityState,
  assertAvailable: () => HouseCapabilityState,
  assertWritable: () => HouseCapability,
  executeAct: (cmd: HouseActionCommand) => Promise<void>,
): CapabilityUpdater {
  const service = accessory.addService(Service.Fanv2, serviceName, cap.id);
  const activeChar = service.getCharacteristic(Characteristic.Active);

  const apply = (st: HouseCapabilityState): void => {
    const val =
      typeof st.on === 'boolean'
        ? st.on
          ? Characteristic.Active.ACTIVE
          : Characteristic.Active.INACTIVE
        : null;
    pushOrError(activeChar, val, isFreshState(st));
  };

  apply(getState());

  activeChar
    .onGet(() => {
      const st = assertAvailable();
      if (typeof st.on !== 'boolean') throw commFailure();
      return st.on ? Characteristic.Active.ACTIVE : Characteristic.Active.INACTIVE;
    })
    .onSet(async (val) => {
      assertWritable();
      const on = asNumber(val) === Characteristic.Active.ACTIVE;
      await executeAct({ kind: on ? 'turn_on' : 'turn_off' });
    });

  return {
    service,
    kind: 'fan',
    applyState: apply,
  };
}

export function attachEverydayCoverService(
  accessory: Accessory,
  cap: HouseCapability,
  kind: 'window_covering' | 'window',
  serviceName: string,
  getState: () => HouseCapabilityState,
  assertAvailable: () => HouseCapabilityState,
  assertWritable: () => HouseCapability,
  executeAct: (cmd: HouseActionCommand) => Promise<void>,
): CapabilityUpdater {
  const service =
    kind === 'window'
      ? accessory.addService(Service.Window, serviceName, cap.id)
      : accessory.addService(Service.WindowCovering, serviceName, cap.id);

  const curPos = service.getCharacteristic(Characteristic.CurrentPosition);
  const targetPos = service.getCharacteristic(Characteristic.TargetPosition);
  const posState = service.getCharacteristic(Characteristic.PositionState);
  const initial = getState();

  const supportsTilt =
    kind === 'window_covering' && (Boolean(cap.meta.supportsTilt) || typeof initial.tilt === 'number');
  const curTilt = supportsTilt ? service.getCharacteristic(Characteristic.CurrentHorizontalTiltAngle) : null;
  const targetTilt = supportsTilt
    ? service.getCharacteristic(Characteristic.TargetHorizontalTiltAngle)
    : null;

  const apply = (st: HouseCapabilityState): void => {
    const fresh = isFreshState(st);
    const pos = coverStateToPosition(st);
    const pState = coverStateToPositionState(st);
    pushOrError(curPos, pos, fresh);
    if (!fresh || pos === null) {
      targetPos.updateValue(commFailure());
    } else if (st.coverState !== 'opening' && st.coverState !== 'closing') {
      targetPos.updateValue(pos);
    }
    pushOrError(posState, pState, fresh);

    if (curTilt && targetTilt) {
      const angle = typeof st.tilt === 'number' ? tiltToHapAngle(st.tilt) : null;
      pushOrError(curTilt, angle, fresh);
      pushOrError(targetTilt, angle, fresh);
    }
  };

  apply(initial);

  curPos.onGet(() => {
    const pos = coverStateToPosition(assertAvailable());
    if (pos === null) throw commFailure();
    return pos;
  });
  posState.onGet(() => {
    const pState = coverStateToPositionState(assertAvailable());
    if (pState === null) throw commFailure();
    return pState;
  });
  targetPos
    .onGet(() => {
      const pos = coverStateToPosition(assertAvailable());
      if (pos === null) throw commFailure();
      return pos;
    })
    .onSet(async (val) => {
      assertWritable();
      const pos = clamp(Math.round(asNumber(val)), 0, 100);
      if (cap.meta.supportsPosition === false) {
        await executeAct({ kind: 'set_cover', command: pos === 0 ? 'close' : 'open' });
      } else {
        await executeAct({ kind: 'set_cover', position: pos });
      }
    });

  if (cap.meta.supportsStop) {
    const holdChar = service.getCharacteristic(Characteristic.HoldPosition);
    holdChar.onSet(async (val) => {
      assertWritable();
      if (asBool(val)) {
        await executeAct({ kind: 'set_cover', command: 'stop' });
      }
    });
  }

  if (curTilt && targetTilt) {
    curTilt.onGet(() => {
      const st = assertAvailable();
      if (typeof st.tilt !== 'number') throw commFailure();
      return tiltToHapAngle(st.tilt);
    });
    targetTilt
      .onGet(() => {
        const st = assertAvailable();
        if (typeof st.tilt !== 'number') throw commFailure();
        return tiltToHapAngle(st.tilt);
      })
      .onSet(async (val) => {
        assertWritable();
        await executeAct({ kind: 'set_cover', tilt: hapAngleToTilt(asNumber(val)) });
      });
  }

  return {
    service,
    kind,
    applyState: apply,
  };
}

export function attachThermostatService(
  accessory: Accessory,
  cap: HouseCapability,
  serviceName: string,
  ctx: MutableDeviceRef,
  getCap: () => HouseCapability,
  getState: () => HouseCapabilityState,
  assertAvailable: () => HouseCapabilityState,
  executeAct: (cmd: HouseActionCommand) => Promise<void>,
  onConfigurationChange: () => void,
): CapabilityUpdater {
  const service = accessory.addService(Service.Thermostat, serviceName, cap.id);
  const curStateChar = service.getCharacteristic(Characteristic.CurrentHeatingCoolingState);
  const targetStateChar = service.getCharacteristic(Characteristic.TargetHeatingCoolingState);
  const curTempChar = service.getCharacteristic(Characteristic.CurrentTemperature);
  const targetTempChar = service.getCharacteristic(Characteristic.TargetTemperature);
  const displayUnitsChar = service.getCharacteristic(Characteristic.TemperatureDisplayUnits);

  const capUnit = capabilityTempUnit(cap, ctx.houseTempUnit);
  const effectiveLimits = effectiveClimateLimits(
    ctx.device.climateLimits,
    ctx.houseClimateLimits,
    cap.meta.min,
    cap.meta.max,
    { houseUnit: 'C', capabilityUnit: capUnit },
  );

  let minTargetC = 10;
  let maxTargetC = 38;
  if (effectiveLimits && effectiveLimits !== 'none') {
    minTargetC = clamp(effectiveLimits.minTemp ?? 10, 0, 38);
    maxTargetC = clamp(effectiveLimits.maxTemp ?? 38, minTargetC, 50);
  }
  const minStepC = capUnit === 'F' ? 0.1 : cap.meta.step ? clamp(cap.meta.step, 0.1, 1) : 0.5;

  // Set error status before narrowing bounds/modes so hap-nodejs never warns about defaults.
  targetTempChar.updateValue(commFailure());
  targetTempChar.setProps({ minValue: minTargetC, maxValue: maxTargetC, minStep: minStepC });
  targetStateChar.updateValue(commFailure());

  const canChangeMode = !cap.readOnly && cap.modeActedWith === 'use';
  let initialized = false;

  const currentTempInC = (st: HouseCapabilityState): number | null => {
    if (st.temperature == null || !Number.isFinite(st.temperature)) return null;
    const unit = capabilityTempUnit({ ...getCap(), state: st }, ctx.houseTempUnit);
    return clampTemperatureC(toHapCelsius(st.temperature, unit));
  };

  const targetTempInC = (st: HouseCapabilityState): number | null => {
    if (st.targetTemp == null || !Number.isFinite(st.targetTemp)) return null;
    const unit = capabilityTempUnit({ ...getCap(), state: st }, ctx.houseTempUnit);
    return clampTemperatureC(toHapCelsius(st.targetTemp, unit), minTargetC, maxTargetC);
  };

  const applyTargetMode = (st: HouseCapabilityState, fresh: boolean): void => {
    const mode = hvacToTargetHeatingCoolingState(st.hvacMode);
    if (!fresh || mode === null) {
      targetStateChar.updateValue(commFailure());
      if (!initialized && targetStateChar.props.validValues === undefined) {
        targetStateChar.setProps({
          validValues: allowedHapHvacModes(getCap().meta.hvacModes, null, canChangeMode),
        });
      }
      return;
    }
    const nextValid = allowedHapHvacModes(getCap().meta.hvacModes, mode, canChangeMode);
    // Widen validValues before updating value, then tighten and notify HAP when validValues change.
    const prevValid = targetStateChar.props.validValues ? [...targetStateChar.props.validValues] : null;
    if (prevValid && !prevValid.includes(mode)) {
      targetStateChar.setProps({
        validValues: [...new Set([...prevValid, mode])].sort((a, b) => a - b),
      });
    }
    targetStateChar.updateValue(mode);
    if (!sameNumberList(prevValid, nextValid)) {
      targetStateChar.setProps({ validValues: nextValid });
      if (initialized) onConfigurationChange();
    }
  };

  const apply = (st: HouseCapabilityState): void => {
    const fresh = isFreshState(st);
    pushOrError(curStateChar, hvacToCurrentHeatingCoolingState(st.hvacAction, st.hvacMode), fresh);
    applyTargetMode(st, fresh);
    pushOrError(curTempChar, currentTempInC(st), fresh);
    pushOrError(targetTempChar, targetTempInC(st), fresh);
  };

  apply(getState());
  initialized = true;
  displayUnitsChar.updateValue(
    ctx.houseTempUnit === 'F'
      ? Characteristic.TemperatureDisplayUnits.FAHRENHEIT
      : Characteristic.TemperatureDisplayUnits.CELSIUS,
  );

  curStateChar.onGet(() => {
    const st = assertAvailable();
    const cur = hvacToCurrentHeatingCoolingState(st.hvacAction, st.hvacMode);
    if (cur === null) throw commFailure();
    return cur;
  });

  curTempChar.onGet(() => {
    const temp = currentTempInC(assertAvailable());
    if (temp === null) throw commFailure();
    return temp;
  });

  targetTempChar
    .onGet(() => {
      const temp = targetTempInC(assertAvailable());
      if (temp === null) throw commFailure();
      return temp;
    })
    .onSet(async (val) => {
      const st = assertAvailable();
      const currentCap = getCap();
      if (currentCap.readOnly) throw new HapStatusError(HAP_STATUS.READ_ONLY_CHARACTERISTIC);

      const requestedC = asNumber(val);
      const sourceUnit = capabilityTempUnit({ ...currentCap, state: st }, ctx.houseTempUnit);
      const resolved = resolveClimateTarget({
        target: requestedC,
        targetUnit: 'C',
        sourceUnit,
        deviceMin: currentCap.meta.min ?? (sourceUnit === 'F' ? 45 : 7),
        deviceMax: currentCap.meta.max ?? (sourceUnit === 'F' ? 95 : 35),
        step: currentCap.meta.step ?? (sourceUnit === 'F' ? 1 : 0.5),
        deviceLimits: ctx.device.climateLimits,
        houseLimits: ctx.houseClimateLimits,
        isOwner: false,
      });
      if (!resolved.ok) {
        throw new HapStatusError(
          resolved.reason === 'member_limits'
            ? HAP_STATUS.INSUFFICIENT_PRIVILEGES
            : HAP_STATUS.INVALID_VALUE_IN_REQUEST,
        );
      }

      const houseTarget = convertTemp(resolved.temperature, sourceUnit, ctx.houseTempUnit);
      await executeAct({ kind: 'set_temperature', temperature: houseTarget });
    });

  targetStateChar
    .onGet(() => {
      const mode = hvacToTargetHeatingCoolingState(assertAvailable().hvacMode);
      if (mode === null) throw commFailure();
      return mode;
    })
    .onSet(async (val) => {
      const st = assertAvailable();
      const currentCap = getCap();
      const requestedHap = asNumber(val);
      const targetWhombatMode = hapTargetModeToWhombatHvacMode(
        requestedHap,
        currentCap.meta.hvacModes,
        st.hvacMode,
      );
      const check = checkClimateModeAllowed(currentCap, st.hvacMode, targetWhombatMode);
      if (check.kind === 'noop') return;
      if (check.kind === 'refuse') throw new HapStatusError(check.hapStatus);
      await executeAct({ kind: 'set_climate_mode', mode: check.mode });
    });

  displayUnitsChar
    .onGet(() =>
      ctx.houseTempUnit === 'F'
        ? Characteristic.TemperatureDisplayUnits.FAHRENHEIT
        : Characteristic.TemperatureDisplayUnits.CELSIUS,
    )
    .onSet(() => {
      // Display unit preference is owned by House settings; accept quietly so HomeKit clients don't error.
    });

  return {
    service,
    kind: 'thermostat',
    applyState: apply,
  };
}
