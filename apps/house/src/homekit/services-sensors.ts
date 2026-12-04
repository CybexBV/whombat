// HAP service builders for doors, locks, alarms and sensors.
import type { HouseActionCommand, HouseCapability, HouseCapabilityState } from '@whombat/core';
import { type Accessory, Characteristic, HapStatusError, Service } from 'hap-nodejs';
import {
  allowedHapAlarmTargets,
  binaryStateBoolOrNull,
  binaryToContactState,
  capabilityTempUnit,
  clamp,
  clampHumidity,
  clampLux,
  clampTemperatureC,
  coPpmToDetected,
  coverStateToCurrentDoorState,
  coverStateToPosition,
  coverStateToPositionState,
  coverStateToTargetDoorState,
  createAlarmStateTracker,
  lockStateToCurrent,
  lockStateToTarget,
  lockTargetToDoorCommand,
  numericStateValue,
  resolveAlarmStates,
  sameNumberList,
  securityTargetToDoorCommand,
  toHapCelsius,
} from './convert.js';
import { checkDoorActionAllowed } from './policy.js';
import {
  asNumber,
  type CapabilityUpdater,
  commFailure,
  isFreshState,
  type MutableDeviceRef,
  pushOrError,
} from './services-controls.js';
import { HAP_STATUS } from './types.js';

export function attachDoorCoverService(
  accessory: Accessory,
  cap: HouseCapability,
  kind: 'garage_door' | 'door_cover',
  serviceName: string,
  ctx: MutableDeviceRef,
  getCap: () => HouseCapability,
  getState: () => HouseCapabilityState,
  assertAvailable: () => HouseCapabilityState,
  executeAct: (cmd: HouseActionCommand) => Promise<void>,
): CapabilityUpdater {
  if (kind === 'garage_door') {
    const service = accessory.addService(Service.GarageDoorOpener, serviceName, cap.id);
    const curDoor = service.getCharacteristic(Characteristic.CurrentDoorState);
    const targetDoor = service.getCharacteristic(Characteristic.TargetDoorState);
    const obstruction = service.getCharacteristic(Characteristic.ObstructionDetected);

    const apply = (st: HouseCapabilityState): void => {
      const fresh = isFreshState(st);
      const cur = coverStateToCurrentDoorState(st.coverState);
      const tgt = coverStateToTargetDoorState(st.coverState);
      pushOrError(curDoor, cur, fresh);
      pushOrError(targetDoor, tgt, fresh);
      pushOrError(obstruction, cur !== null ? false : null, fresh);
    };

    apply(getState());

    curDoor.onGet(() => {
      const cur = coverStateToCurrentDoorState(assertAvailable().coverState);
      if (cur === null) throw commFailure();
      return cur;
    });
    obstruction.onGet(() => {
      const cur = coverStateToCurrentDoorState(assertAvailable().coverState);
      if (cur === null) throw commFailure();
      return false;
    });
    targetDoor
      .onGet(() => {
        const tgt = coverStateToTargetDoorState(assertAvailable().coverState);
        if (tgt === null) throw commFailure();
        return tgt;
      })
      .onSet(async (val) => {
        assertAvailable();
        const command = asNumber(val) === Characteristic.TargetDoorState.OPEN ? 'open' : 'close';
        const check = checkDoorActionAllowed(ctx.device, getCap(), command, ctx.exposure);
        if (!check.allowed) throw new HapStatusError(check.hapStatus);
        await executeAct({ kind: 'door', command });
      });

    return {
      service,
      kind,
      applyState: apply,
    };
  }

  const service = accessory.addService(Service.Door, serviceName, cap.id);
  const curPos = service.getCharacteristic(Characteristic.CurrentPosition);
  const targetPos = service.getCharacteristic(Characteristic.TargetPosition);
  const posState = service.getCharacteristic(Characteristic.PositionState);

  const apply = (st: HouseCapabilityState): void => {
    const fresh = isFreshState(st);
    const pos = coverStateToPosition(st);
    const pState = coverStateToPositionState(st);
    pushOrError(curPos, pos, fresh);
    pushOrError(targetPos, pos, fresh);
    pushOrError(posState, pState, fresh);
  };

  apply(getState());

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
      assertAvailable();
      const command = asNumber(val) > 0 ? 'open' : 'close';
      const check = checkDoorActionAllowed(ctx.device, getCap(), command, ctx.exposure);
      if (!check.allowed) throw new HapStatusError(check.hapStatus);
      await executeAct({ kind: 'door', command });
    });

  return {
    service,
    kind,
    applyState: apply,
  };
}

export function attachLockService(
  accessory: Accessory,
  cap: HouseCapability,
  serviceName: string,
  ctx: MutableDeviceRef,
  getCap: () => HouseCapability,
  getState: () => HouseCapabilityState,
  assertAvailable: () => HouseCapabilityState,
  executeAct: (cmd: HouseActionCommand) => Promise<void>,
): CapabilityUpdater {
  const service = accessory.addService(Service.LockMechanism, serviceName, cap.id);
  const curChar = service.getCharacteristic(Characteristic.LockCurrentState);
  const targetChar = service.getCharacteristic(Characteristic.LockTargetState);

  const apply = (st: HouseCapabilityState): void => {
    const fresh = isFreshState(st);
    pushOrError(curChar, lockStateToCurrent(st.lockState), fresh);
    pushOrError(targetChar, lockStateToTarget(st.lockState), fresh);
  };

  apply(getState());

  curChar.onGet(() => {
    const cur = lockStateToCurrent(assertAvailable().lockState);
    if (cur === null) throw commFailure();
    return cur;
  });
  targetChar
    .onGet(() => {
      const tgt = lockStateToTarget(assertAvailable().lockState);
      if (tgt === null) throw commFailure();
      return tgt;
    })
    .onSet(async (val) => {
      assertAvailable();
      const command = lockTargetToDoorCommand(asNumber(val));
      if (!command) throw new HapStatusError(HAP_STATUS.INVALID_VALUE_IN_REQUEST);
      const check = checkDoorActionAllowed(ctx.device, getCap(), command, ctx.exposure);
      if (!check.allowed) throw new HapStatusError(check.hapStatus);
      await executeAct({ kind: 'door', command });
    });

  return {
    service,
    kind: 'lock',
    applyState: apply,
  };
}

export function attachAlarmService(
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
  const service = accessory.addService(Service.SecuritySystem, serviceName, cap.id);
  const curChar = service.getCharacteristic(Characteristic.SecuritySystemCurrentState);
  const targetChar = service.getCharacteristic(Characteristic.SecuritySystemTargetState);
  // Offer NIGHT_ARM only while the alarm is currently in night mode (Whombat has no arm_night command).
  targetChar.updateValue(commFailure());
  targetChar.setProps({ validValues: allowedHapAlarmTargets(null) });

  const tracker = createAlarmStateTracker();
  let lastResolved: { current: number; target: number } | null = null;
  let initialized = false;

  const apply = (st: HouseCapabilityState): void => {
    if (!isFreshState(st)) {
      lastResolved = null;
      curChar.updateValue(commFailure());
      targetChar.updateValue(commFailure());
      return;
    }
    lastResolved = resolveAlarmStates(st.alarmState, tracker);
    if (!lastResolved) {
      curChar.updateValue(commFailure());
      targetChar.updateValue(commFailure());
      return;
    }
    curChar.updateValue(lastResolved.current);
    const nextValid = allowedHapAlarmTargets(lastResolved.target);
    const prevValid = targetChar.props.validValues ? [...targetChar.props.validValues] : null;
    if (prevValid && !prevValid.includes(lastResolved.target)) {
      targetChar.setProps({
        validValues: [...new Set([...prevValid, lastResolved.target])].sort((a, b) => a - b),
      });
    }
    targetChar.updateValue(lastResolved.target);
    if (!sameNumberList(prevValid, nextValid)) {
      targetChar.setProps({ validValues: nextValid });
      if (initialized) onConfigurationChange();
    }
  };

  apply(getState());
  initialized = true;

  curChar.onGet(() => {
    assertAvailable();
    if (!lastResolved) throw commFailure();
    return lastResolved.current;
  });
  targetChar
    .onGet(() => {
      assertAvailable();
      if (!lastResolved) throw commFailure();
      return lastResolved.target;
    })
    .onSet(async (val) => {
      assertAvailable();
      const requested = asNumber(val);
      const command = securityTargetToDoorCommand(requested);
      if (!command) throw new HapStatusError(HAP_STATUS.INVALID_VALUE_IN_REQUEST);
      const check = checkDoorActionAllowed(ctx.device, getCap(), command, ctx.exposure);
      if (!check.allowed) throw new HapStatusError(check.hapStatus);
      const prevPending = tracker.pendingArmTarget;
      tracker.pendingArmTarget = command === 'disarm' ? null : requested;
      try {
        await executeAct({ kind: 'door', command });
      } catch (err) {
        tracker.pendingArmTarget = prevPending;
        throw err;
      }
    });

  return {
    service,
    kind: 'alarm',
    applyState: apply,
  };
}

export type SensorServiceKind =
  | 'temperature'
  | 'humidity'
  | 'light_sensor'
  | 'contact'
  | 'motion'
  | 'occupancy'
  | 'leak'
  | 'smoke'
  | 'co_binary'
  | 'co_level';

export function attachSensorService(
  accessory: Accessory,
  cap: HouseCapability,
  kind: SensorServiceKind,
  serviceName: string,
  ctx: MutableDeviceRef,
  getCap: () => HouseCapability,
  getState: () => HouseCapabilityState,
  assertAvailable: () => HouseCapabilityState,
): CapabilityUpdater {
  const initial = getState();

  const wireStatusActive = (service: Service) => {
    const statusActive = service.getCharacteristic(Characteristic.StatusActive);
    statusActive.updateValue(isFreshState(initial));
    statusActive.onGet(() => isFreshState(getState()));
    return statusActive;
  };

  switch (kind) {
    case 'temperature': {
      const service = accessory.addService(Service.TemperatureSensor, serviceName, cap.id);
      const char = service.getCharacteristic(Characteristic.CurrentTemperature);
      const statusActive = wireStatusActive(service);
      const readC = (st: HouseCapabilityState): number | null => {
        const val = numericStateValue(st);
        if (val === null) return null;
        const unit = capabilityTempUnit({ ...getCap(), state: st }, ctx.houseTempUnit);
        return clampTemperatureC(toHapCelsius(val, unit));
      };
      const apply = (st: HouseCapabilityState): void => {
        const fresh = isFreshState(st);
        statusActive.updateValue(fresh);
        pushOrError(char, readC(st), fresh);
      };
      apply(initial);
      char.onGet(() => {
        const val = readC(assertAvailable());
        if (val === null) throw commFailure();
        return val;
      });
      return { service, kind, applyState: apply };
    }

    case 'humidity': {
      const service = accessory.addService(Service.HumiditySensor, serviceName, cap.id);
      const char = service.getCharacteristic(Characteristic.CurrentRelativeHumidity);
      const statusActive = wireStatusActive(service);
      const read = (st: HouseCapabilityState): number | null => {
        const val = numericStateValue(st);
        return val === null ? null : clampHumidity(val);
      };
      const apply = (st: HouseCapabilityState): void => {
        const fresh = isFreshState(st);
        statusActive.updateValue(fresh);
        pushOrError(char, read(st), fresh);
      };
      apply(initial);
      char.onGet(() => {
        const val = read(assertAvailable());
        if (val === null) throw commFailure();
        return val;
      });
      return { service, kind, applyState: apply };
    }

    case 'light_sensor': {
      const service = accessory.addService(Service.LightSensor, serviceName, cap.id);
      const char = service.getCharacteristic(Characteristic.CurrentAmbientLightLevel);
      const statusActive = wireStatusActive(service);
      const read = (st: HouseCapabilityState): number | null => {
        const val = numericStateValue(st);
        return val === null ? null : clampLux(val);
      };
      const apply = (st: HouseCapabilityState): void => {
        const fresh = isFreshState(st);
        statusActive.updateValue(fresh);
        pushOrError(char, read(st), fresh);
      };
      apply(initial);
      char.onGet(() => {
        const val = read(assertAvailable());
        if (val === null) throw commFailure();
        return val;
      });
      return { service, kind, applyState: apply };
    }

    case 'contact': {
      const service = accessory.addService(Service.ContactSensor, serviceName, cap.id);
      const char = service.getCharacteristic(Characteristic.ContactSensorState);
      const statusActive = wireStatusActive(service);
      const read = (st: HouseCapabilityState): number | null => {
        const open = binaryStateBoolOrNull(st);
        return open === null ? null : binaryToContactState(open);
      };
      const apply = (st: HouseCapabilityState): void => {
        const fresh = isFreshState(st);
        statusActive.updateValue(fresh);
        pushOrError(char, read(st), fresh);
      };
      apply(initial);
      char.onGet(() => {
        const val = read(assertAvailable());
        if (val === null) throw commFailure();
        return val;
      });
      return { service, kind, applyState: apply };
    }

    case 'motion': {
      const service = accessory.addService(Service.MotionSensor, serviceName, cap.id);
      const char = service.getCharacteristic(Characteristic.MotionDetected);
      const statusActive = wireStatusActive(service);
      const apply = (st: HouseCapabilityState): void => {
        const fresh = isFreshState(st);
        statusActive.updateValue(fresh);
        pushOrError(char, binaryStateBoolOrNull(st), fresh);
      };
      apply(initial);
      char.onGet(() => {
        const val = binaryStateBoolOrNull(assertAvailable());
        if (val === null) throw commFailure();
        return val;
      });
      return { service, kind, applyState: apply };
    }

    case 'occupancy': {
      const service = accessory.addService(Service.OccupancySensor, serviceName, cap.id);
      const char = service.getCharacteristic(Characteristic.OccupancyDetected);
      const statusActive = wireStatusActive(service);
      const read = (st: HouseCapabilityState): number | null => {
        const detected = binaryStateBoolOrNull(st);
        if (detected === null) return null;
        return detected
          ? Characteristic.OccupancyDetected.OCCUPANCY_DETECTED
          : Characteristic.OccupancyDetected.OCCUPANCY_NOT_DETECTED;
      };
      const apply = (st: HouseCapabilityState): void => {
        const fresh = isFreshState(st);
        statusActive.updateValue(fresh);
        pushOrError(char, read(st), fresh);
      };
      apply(initial);
      char.onGet(() => {
        const val = read(assertAvailable());
        if (val === null) throw commFailure();
        return val;
      });
      return { service, kind, applyState: apply };
    }

    case 'leak': {
      const service = accessory.addService(Service.LeakSensor, serviceName, cap.id);
      const char = service.getCharacteristic(Characteristic.LeakDetected);
      const statusActive = wireStatusActive(service);
      const read = (st: HouseCapabilityState): number | null => {
        const detected = binaryStateBoolOrNull(st);
        if (detected === null) return null;
        return detected
          ? Characteristic.LeakDetected.LEAK_DETECTED
          : Characteristic.LeakDetected.LEAK_NOT_DETECTED;
      };
      const apply = (st: HouseCapabilityState): void => {
        const fresh = isFreshState(st);
        statusActive.updateValue(fresh);
        pushOrError(char, read(st), fresh);
      };
      apply(initial);
      char.onGet(() => {
        const val = read(assertAvailable());
        if (val === null) throw commFailure();
        return val;
      });
      return { service, kind, applyState: apply };
    }

    case 'smoke': {
      const service = accessory.addService(Service.SmokeSensor, serviceName, cap.id);
      const char = service.getCharacteristic(Characteristic.SmokeDetected);
      const statusActive = wireStatusActive(service);
      const read = (st: HouseCapabilityState): number | null => {
        const detected = binaryStateBoolOrNull(st);
        if (detected === null) return null;
        return detected
          ? Characteristic.SmokeDetected.SMOKE_DETECTED
          : Characteristic.SmokeDetected.SMOKE_NOT_DETECTED;
      };
      const apply = (st: HouseCapabilityState): void => {
        const fresh = isFreshState(st);
        statusActive.updateValue(fresh);
        pushOrError(char, read(st), fresh);
      };
      apply(initial);
      char.onGet(() => {
        const val = read(assertAvailable());
        if (val === null) throw commFailure();
        return val;
      });
      return { service, kind, applyState: apply };
    }

    case 'co_binary': {
      const service = accessory.addService(Service.CarbonMonoxideSensor, serviceName, cap.id);
      const char = service.getCharacteristic(Characteristic.CarbonMonoxideDetected);
      const statusActive = wireStatusActive(service);
      const read = (st: HouseCapabilityState): number | null => {
        const detected = binaryStateBoolOrNull(st);
        if (detected === null) return null;
        return detected
          ? Characteristic.CarbonMonoxideDetected.CO_LEVELS_ABNORMAL
          : Characteristic.CarbonMonoxideDetected.CO_LEVELS_NORMAL;
      };
      const apply = (st: HouseCapabilityState): void => {
        const fresh = isFreshState(st);
        statusActive.updateValue(fresh);
        pushOrError(char, read(st), fresh);
      };
      apply(initial);
      char.onGet(() => {
        const val = read(assertAvailable());
        if (val === null) throw commFailure();
        return val;
      });
      return { service, kind, applyState: apply };
    }

    case 'co_level': {
      const service = accessory.addService(Service.CarbonMonoxideSensor, serviceName, cap.id);
      const detectedChar = service.getCharacteristic(Characteristic.CarbonMonoxideDetected);
      const levelChar = service.getCharacteristic(Characteristic.CarbonMonoxideLevel);
      levelChar.setProps({ minValue: 0, maxValue: 1000 });
      const statusActive = wireStatusActive(service);
      const readPpm = (st: HouseCapabilityState): number | null => {
        const val = numericStateValue(st);
        return val === null ? null : clamp(val, 0, 1000);
      };
      const apply = (st: HouseCapabilityState): void => {
        const fresh = isFreshState(st);
        statusActive.updateValue(fresh);
        const ppm = readPpm(st);
        pushOrError(levelChar, ppm, fresh);
        pushOrError(detectedChar, ppm === null ? null : coPpmToDetected(ppm), fresh);
      };
      apply(initial);
      levelChar.onGet(() => {
        const ppm = readPpm(assertAvailable());
        if (ppm === null) throw commFailure();
        return ppm;
      });
      detectedChar.onGet(() => {
        const ppm = readPpm(assertAvailable());
        if (ppm === null) throw commFailure();
        return coPpmToDetected(ppm);
      });
      return { service, kind, applyState: apply };
    }
  }
}
