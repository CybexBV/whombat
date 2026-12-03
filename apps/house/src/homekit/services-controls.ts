// HAP service builders for everyday controls: lights, fans, everyday covers and thermostats.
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
  tiltToHapAngle,
  toHapCelsius,
} from './convert.js';
import { checkClimateModeAllowed, type MappedServiceKind } from './policy.js';
import { HAP_STATUS, type HomeKitButtonPressKind, type HomeKitExposureConfig } from './types.js';

export interface CapabilityUpdater {
  service: Service;
  kind: MappedServiceKind;
  applyState(state: HouseCapabilityState): void;
  emitButton?(press: HomeKitButtonPressKind, at?: number): void;
}

export interface MutableDeviceRef {
  device: HouseDevice;
  roomName: string | null;
  houseTempUnit: HouseTempUnit;
  houseClimateLimits: HouseClimateLimits | null;
  exposure: HomeKitExposureConfig;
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
  onChar.updateValue(Boolean(initial.on));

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

  onChar.onGet(() => Boolean(assertAvailable().on)).onSet((val) => enqueue({ on: asBool(val) }));

  const brightnessChar = supportsBrightness ? service.getCharacteristic(Characteristic.Brightness) : null;
  if (brightnessChar) {
    brightnessChar.updateValue(clamp(Math.round(initial.brightness ?? (initial.on ? 100 : 0)), 0, 100));
    brightnessChar
      .onGet(() => {
        const st = assertAvailable();
        return clamp(Math.round(st.brightness ?? (st.on ? 100 : 0)), 0, 100);
      })
      .onSet((val) => enqueue({ brightness: asNumber(val) }));
  }

  const colorTempChar = supportsColorTemp ? service.getCharacteristic(Characteristic.ColorTemperature) : null;
  if (colorTempChar) {
    const initMired = initial.colorTempK
      ? kelvinToMired(initial.colorTempK, minMired, maxMired)
      : clamp(333, minMired, maxMired);
    // Widen first, set value, then tighten bounds so hap-nodejs never warns about its own 140 default.
    colorTempChar.setProps({
      minValue: Math.min(colorTempChar.props.minValue ?? 140, minMired),
      maxValue: Math.max(colorTempChar.props.maxValue ?? 500, maxMired),
    });
    colorTempChar.updateValue(initMired);
    colorTempChar.setProps({ minValue: minMired, maxValue: maxMired, minStep: 1 });
    colorTempChar
      .onGet(() => {
        const st = assertAvailable();
        return st.colorTempK
          ? kelvinToMired(st.colorTempK, minMired, maxMired)
          : clamp(333, minMired, maxMired);
      })
      .onSet((val) => enqueue({ colorTempMired: asNumber(val) }));
  }

  const hueChar = supportsColor ? service.getCharacteristic(Characteristic.Hue) : null;
  const satChar = supportsColor ? service.getCharacteristic(Characteristic.Saturation) : null;
  if (hueChar && satChar) {
    hueChar.updateValue(initialHs.hue);
    satChar.updateValue(initialHs.saturation);
    hueChar
      .onGet(() => {
        const st = assertAvailable();
        return st.rgb ? rgbToHs(st.rgb).hue : lastHue;
      })
      .onSet((val) => enqueue({ hue: asNumber(val) }));
    satChar
      .onGet(() => {
        const st = assertAvailable();
        return st.rgb ? rgbToHs(st.rgb).saturation : lastSaturation;
      })
      .onSet((val) => enqueue({ saturation: asNumber(val) }));
  }

  return {
    service,
    kind: 'light',
    applyState(st) {
      if (typeof st.on === 'boolean') onChar.updateValue(st.on);
      if (brightnessChar && typeof st.brightness === 'number') {
        brightnessChar.updateValue(clamp(Math.round(st.brightness), 0, 100));
      }
      if (colorTempChar && typeof st.colorTempK === 'number') {
        colorTempChar.updateValue(kelvinToMired(st.colorTempK, minMired, maxMired));
      }
      if (hueChar && satChar && st.rgb) {
        const hs = rgbToHs(st.rgb);
        lastHue = hs.hue;
        lastSaturation = hs.saturation;
        hueChar.updateValue(hs.hue);
        satChar.updateValue(hs.saturation);
      }
    },
  };
}

interface PendingFanWrite {
  active?: boolean;
  speed?: number;
  waiters: { resolve: () => void; reject: (err: unknown) => void }[];
}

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
  const initial = getState();
  activeChar.updateValue(initial.on ? Characteristic.Active.ACTIVE : Characteristic.Active.INACTIVE);

  const supportsSpeed =
    typeof initial.value === 'number' ||
    cap.meta.unit === '%' ||
    (typeof cap.meta.max === 'number' && cap.meta.max > 0);

  let pending: PendingFanWrite | null = null;
  const flush = (): void => {
    const batch = pending;
    pending = null;
    if (!batch) return;

    let command: HouseActionCommand;
    if (batch.active === false || batch.speed === 0) {
      command = { kind: 'turn_off' };
    } else if (batch.speed !== undefined) {
      command = { kind: 'set_value', value: clamp(Math.round(batch.speed), 0, 100) };
    } else {
      command = { kind: 'turn_on' };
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

  const enqueue = (patch: Omit<PendingFanWrite, 'waiters'>): Promise<void> => {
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

  activeChar
    .onGet(() => (assertAvailable().on ? Characteristic.Active.ACTIVE : Characteristic.Active.INACTIVE))
    .onSet((val) => enqueue({ active: asNumber(val) === Characteristic.Active.ACTIVE }));

  const speedChar = supportsSpeed ? service.getCharacteristic(Characteristic.RotationSpeed) : null;
  if (speedChar) {
    const initSpeed =
      typeof initial.value === 'number' ? clamp(Math.round(initial.value), 0, 100) : initial.on ? 100 : 0;
    speedChar.updateValue(initSpeed);
    speedChar
      .onGet(() => {
        const st = assertAvailable();
        return typeof st.value === 'number' ? clamp(Math.round(st.value), 0, 100) : st.on ? 100 : 0;
      })
      .onSet((val) => enqueue({ speed: asNumber(val) }));
  }

  return {
    service,
    kind: 'fan',
    applyState(st) {
      if (typeof st.on === 'boolean') {
        activeChar.updateValue(st.on ? Characteristic.Active.ACTIVE : Characteristic.Active.INACTIVE);
      }
      if (speedChar && typeof st.value === 'number') {
        speedChar.updateValue(clamp(Math.round(st.value), 0, 100));
      }
    },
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

  const initialPos = coverStateToPosition(initial);
  curPos.updateValue(initialPos);
  targetPos.updateValue(initialPos);
  posState.updateValue(coverStateToPositionState(initial.coverState));

  curPos.onGet(() => coverStateToPosition(assertAvailable()));
  posState.onGet(() => coverStateToPositionState(assertAvailable().coverState));
  targetPos
    .onGet(() => coverStateToPosition(assertAvailable()))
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

  const supportsTilt =
    kind === 'window_covering' && (Boolean(cap.meta.supportsTilt) || typeof initial.tilt === 'number');
  const curTilt = supportsTilt ? service.getCharacteristic(Characteristic.CurrentHorizontalTiltAngle) : null;
  const targetTilt = supportsTilt
    ? service.getCharacteristic(Characteristic.TargetHorizontalTiltAngle)
    : null;
  if (curTilt && targetTilt) {
    const initAngle = tiltToHapAngle(initial.tilt ?? 50);
    curTilt.updateValue(initAngle);
    targetTilt.updateValue(initAngle);
    curTilt.onGet(() => tiltToHapAngle(assertAvailable().tilt ?? 50));
    targetTilt
      .onGet(() => tiltToHapAngle(assertAvailable().tilt ?? 50))
      .onSet(async (val) => {
        assertWritable();
        await executeAct({ kind: 'set_cover', tilt: hapAngleToTilt(asNumber(val)) });
      });
  }

  return {
    service,
    kind,
    applyState(st) {
      const pos = coverStateToPosition(st);
      curPos.updateValue(pos);
      if (st.coverState !== 'opening' && st.coverState !== 'closing') {
        targetPos.updateValue(pos);
      }
      posState.updateValue(coverStateToPositionState(st.coverState));
      if (curTilt && targetTilt && typeof st.tilt === 'number') {
        const angle = tiltToHapAngle(st.tilt);
        curTilt.updateValue(angle);
        targetTilt.updateValue(angle);
      }
    },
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

  const canChangeMode =
    !cap.readOnly &&
    cap.modeActedWith !== 'none' &&
    (cap.modeActedWith === 'use' || Boolean(ctx.exposure.allowClimateModeChanges));

  const initial = getState();
  const initCurrentMode = hvacToCurrentHeatingCoolingState(initial.hvacAction, initial.hvacMode);
  const initTargetMode = hvacToTargetHeatingCoolingState(initial.hvacMode);
  targetStateChar.setProps({
    validValues: allowedHapHvacModes(cap.meta.hvacModes, initTargetMode, canChangeMode),
  });

  const currentTempInC = (st: HouseCapabilityState): number => {
    const unit = capabilityTempUnit({ ...getCap(), state: st }, ctx.houseTempUnit);
    const val = st.temperature ?? st.targetTemp ?? 20;
    return clampTemperatureC(toHapCelsius(val, unit));
  };

  const targetTempInC = (st: HouseCapabilityState): number => {
    const unit = capabilityTempUnit({ ...getCap(), state: st }, ctx.houseTempUnit);
    const val = st.targetTemp ?? st.temperature ?? 20;
    return clampTemperatureC(toHapCelsius(val, unit), minTargetC, maxTargetC);
  };

  // Widen first, set initial target, then tighten to owner limits so hap-nodejs never warns about its 10°C default.
  targetTempChar.setProps({
    minValue: Math.min(targetTempChar.props.minValue ?? 10, minTargetC),
    maxValue: Math.max(targetTempChar.props.maxValue ?? 38, maxTargetC),
    minStep: minStepC,
  });
  curStateChar.updateValue(initCurrentMode);
  targetStateChar.updateValue(initTargetMode);
  curTempChar.updateValue(currentTempInC(initial));
  targetTempChar.updateValue(targetTempInC(initial));
  targetTempChar.setProps({ minValue: minTargetC, maxValue: maxTargetC, minStep: minStepC });
  displayUnitsChar.updateValue(
    ctx.houseTempUnit === 'F'
      ? Characteristic.TemperatureDisplayUnits.FAHRENHEIT
      : Characteristic.TemperatureDisplayUnits.CELSIUS,
  );

  curStateChar.onGet(() => {
    const st = assertAvailable();
    return hvacToCurrentHeatingCoolingState(st.hvacAction, st.hvacMode);
  });

  curTempChar.onGet(() => currentTempInC(assertAvailable()));

  targetTempChar
    .onGet(() => targetTempInC(assertAvailable()))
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
    .onGet(() => hvacToTargetHeatingCoolingState(assertAvailable().hvacMode))
    .onSet(async (val) => {
      const st = assertAvailable();
      const currentCap = getCap();
      const requestedHap = asNumber(val);
      const currentHap = hvacToTargetHeatingCoolingState(st.hvacMode);
      const targetHvacMode = hapTargetModeToWhombatHvacMode(requestedHap, currentCap.meta.hvacModes);
      const check = checkClimateModeAllowed(
        currentCap,
        requestedHap,
        currentHap,
        targetHvacMode,
        ctx.exposure,
      );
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
    applyState(st) {
      curStateChar.updateValue(hvacToCurrentHeatingCoolingState(st.hvacAction, st.hvacMode));
      targetStateChar.updateValue(hvacToTargetHeatingCoolingState(st.hvacMode));
      if (st.temperature != null) curTempChar.updateValue(currentTempInC(st));
      if (st.targetTemp != null) targetTempChar.updateValue(targetTempInC(st));
    },
  };
}
