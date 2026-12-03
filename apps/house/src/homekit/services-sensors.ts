// HAP service builders for doors, locks, alarms and sensors.
import type { HouseActionCommand, HouseCapability, HouseCapabilityState } from '@whombat/core';
import { type Accessory, Characteristic, HapStatusError, Service } from 'hap-nodejs';
import {
  alarmStateToCurrent,
  alarmStateToTarget,
  binaryStateBool,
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
  lockStateToCurrent,
  lockStateToTarget,
  lockTargetToDoorCommand,
  numericStateValue,
  securityTargetToDoorCommand,
  toHapCelsius,
} from './convert.js';
import { checkDoorActionAllowed } from './policy.js';
import { asNumber, type CapabilityUpdater, type MutableDeviceRef } from './services-controls.js';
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
    const initial = getState();

    curDoor.updateValue(coverStateToCurrentDoorState(initial.coverState));
    targetDoor.updateValue(coverStateToTargetDoorState(initial.coverState));
    obstruction.updateValue(false);

    curDoor.onGet(() => coverStateToCurrentDoorState(assertAvailable().coverState));
    obstruction.onGet(() => {
      assertAvailable();
      return false;
    });
    targetDoor
      .onGet(() => coverStateToTargetDoorState(assertAvailable().coverState))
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
      applyState(st) {
        curDoor.updateValue(coverStateToCurrentDoorState(st.coverState));
        targetDoor.updateValue(coverStateToTargetDoorState(st.coverState));
      },
    };
  }

  const service = accessory.addService(Service.Door, serviceName, cap.id);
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
      assertAvailable();
      const command = asNumber(val) > 0 ? 'open' : 'close';
      const check = checkDoorActionAllowed(ctx.device, getCap(), command, ctx.exposure);
      if (!check.allowed) throw new HapStatusError(check.hapStatus);
      await executeAct({ kind: 'door', command });
    });

  return {
    service,
    kind,
    applyState(st) {
      const pos = coverStateToPosition(st);
      curPos.updateValue(pos);
      targetPos.updateValue(pos);
      posState.updateValue(coverStateToPositionState(st.coverState));
    },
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
  const initial = getState();

  curChar.updateValue(lockStateToCurrent(initial.lockState));
  targetChar.updateValue(lockStateToTarget(initial.lockState));

  curChar.onGet(() => lockStateToCurrent(assertAvailable().lockState));
  targetChar
    .onGet(() => lockStateToTarget(assertAvailable().lockState))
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
    applyState(st) {
      curChar.updateValue(lockStateToCurrent(st.lockState));
      targetChar.updateValue(lockStateToTarget(st.lockState));
    },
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
): CapabilityUpdater {
  const service = accessory.addService(Service.SecuritySystem, serviceName, cap.id);
  const curChar = service.getCharacteristic(Characteristic.SecuritySystemCurrentState);
  const targetChar = service.getCharacteristic(Characteristic.SecuritySystemTargetState);
  targetChar.setProps({
    validValues: [
      Characteristic.SecuritySystemTargetState.STAY_ARM,
      Characteristic.SecuritySystemTargetState.AWAY_ARM,
      Characteristic.SecuritySystemTargetState.DISARM,
    ],
  });

  const initial = getState();
  curChar.updateValue(alarmStateToCurrent(initial.alarmState));
  targetChar.updateValue(alarmStateToTarget(initial.alarmState));

  curChar.onGet(() => alarmStateToCurrent(assertAvailable().alarmState));
  targetChar
    .onGet(() => alarmStateToTarget(assertAvailable().alarmState))
    .onSet(async (val) => {
      assertAvailable();
      const command = securityTargetToDoorCommand(asNumber(val));
      if (!command) throw new HapStatusError(HAP_STATUS.INVALID_VALUE_IN_REQUEST);
      const check = checkDoorActionAllowed(ctx.device, getCap(), command, ctx.exposure);
      if (!check.allowed) throw new HapStatusError(check.hapStatus);
      await executeAct({ kind: 'door', command });
    });

  return {
    service,
    kind: 'alarm',
    applyState(st) {
      curChar.updateValue(alarmStateToCurrent(st.alarmState));
      targetChar.updateValue(alarmStateToTarget(st.alarmState));
    },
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
  const isActive = (st: HouseCapabilityState): boolean => st.available && !st.stale;

  const wireStatusActive = (service: Service) => {
    const statusActive = service.getCharacteristic(Characteristic.StatusActive);
    statusActive.updateValue(isActive(initial));
    statusActive.onGet(() => isActive(getState()));
    return statusActive;
  };

  switch (kind) {
    case 'temperature': {
      const service = accessory.addService(Service.TemperatureSensor, serviceName, cap.id);
      const char = service.getCharacteristic(Characteristic.CurrentTemperature);
      const statusActive = wireStatusActive(service);
      const readC = (st: HouseCapabilityState): number => {
        const unit = capabilityTempUnit({ ...getCap(), state: st }, ctx.houseTempUnit);
        const val = numericStateValue(st);
        return clampTemperatureC(toHapCelsius(val ?? 0, unit));
      };
      char.updateValue(readC(initial));
      char.onGet(() => readC(assertAvailable()));
      return {
        service,
        kind,
        applyState(st) {
          statusActive.updateValue(isActive(st));
          if (numericStateValue(st) !== null) char.updateValue(readC(st));
        },
      };
    }

    case 'humidity': {
      const service = accessory.addService(Service.HumiditySensor, serviceName, cap.id);
      const char = service.getCharacteristic(Characteristic.CurrentRelativeHumidity);
      const statusActive = wireStatusActive(service);
      const read = (st: HouseCapabilityState): number => clampHumidity(numericStateValue(st) ?? 0);
      char.updateValue(read(initial));
      char.onGet(() => read(assertAvailable()));
      return {
        service,
        kind,
        applyState(st) {
          statusActive.updateValue(isActive(st));
          if (numericStateValue(st) !== null) char.updateValue(read(st));
        },
      };
    }

    case 'light_sensor': {
      const service = accessory.addService(Service.LightSensor, serviceName, cap.id);
      const char = service.getCharacteristic(Characteristic.CurrentAmbientLightLevel);
      const statusActive = wireStatusActive(service);
      const read = (st: HouseCapabilityState): number => clampLux(numericStateValue(st) ?? 0.0001);
      char.updateValue(read(initial));
      char.onGet(() => read(assertAvailable()));
      return {
        service,
        kind,
        applyState(st) {
          statusActive.updateValue(isActive(st));
          if (numericStateValue(st) !== null) char.updateValue(read(st));
        },
      };
    }

    case 'contact': {
      const service = accessory.addService(Service.ContactSensor, serviceName, cap.id);
      const char = service.getCharacteristic(Characteristic.ContactSensorState);
      const statusActive = wireStatusActive(service);
      const read = (st: HouseCapabilityState): number => binaryToContactState(binaryStateBool(st));
      char.updateValue(read(initial));
      char.onGet(() => read(assertAvailable()));
      return {
        service,
        kind,
        applyState(st) {
          statusActive.updateValue(isActive(st));
          char.updateValue(read(st));
        },
      };
    }

    case 'motion': {
      const service = accessory.addService(Service.MotionSensor, serviceName, cap.id);
      const char = service.getCharacteristic(Characteristic.MotionDetected);
      const statusActive = wireStatusActive(service);
      const read = (st: HouseCapabilityState): boolean => binaryStateBool(st);
      char.updateValue(read(initial));
      char.onGet(() => read(assertAvailable()));
      return {
        service,
        kind,
        applyState(st) {
          statusActive.updateValue(isActive(st));
          char.updateValue(read(st));
        },
      };
    }

    case 'occupancy': {
      const service = accessory.addService(Service.OccupancySensor, serviceName, cap.id);
      const char = service.getCharacteristic(Characteristic.OccupancyDetected);
      const statusActive = wireStatusActive(service);
      const read = (st: HouseCapabilityState): number =>
        binaryStateBool(st)
          ? Characteristic.OccupancyDetected.OCCUPANCY_DETECTED
          : Characteristic.OccupancyDetected.OCCUPANCY_NOT_DETECTED;
      char.updateValue(read(initial));
      char.onGet(() => read(assertAvailable()));
      return {
        service,
        kind,
        applyState(st) {
          statusActive.updateValue(isActive(st));
          char.updateValue(read(st));
        },
      };
    }

    case 'leak': {
      const service = accessory.addService(Service.LeakSensor, serviceName, cap.id);
      const char = service.getCharacteristic(Characteristic.LeakDetected);
      const statusActive = wireStatusActive(service);
      const read = (st: HouseCapabilityState): number =>
        binaryStateBool(st)
          ? Characteristic.LeakDetected.LEAK_DETECTED
          : Characteristic.LeakDetected.LEAK_NOT_DETECTED;
      char.updateValue(read(initial));
      char.onGet(() => read(assertAvailable()));
      return {
        service,
        kind,
        applyState(st) {
          statusActive.updateValue(isActive(st));
          char.updateValue(read(st));
        },
      };
    }

    case 'smoke': {
      const service = accessory.addService(Service.SmokeSensor, serviceName, cap.id);
      const char = service.getCharacteristic(Characteristic.SmokeDetected);
      const statusActive = wireStatusActive(service);
      const read = (st: HouseCapabilityState): number =>
        binaryStateBool(st)
          ? Characteristic.SmokeDetected.SMOKE_DETECTED
          : Characteristic.SmokeDetected.SMOKE_NOT_DETECTED;
      char.updateValue(read(initial));
      char.onGet(() => read(assertAvailable()));
      return {
        service,
        kind,
        applyState(st) {
          statusActive.updateValue(isActive(st));
          char.updateValue(read(st));
        },
      };
    }

    case 'co_binary': {
      const service = accessory.addService(Service.CarbonMonoxideSensor, serviceName, cap.id);
      const char = service.getCharacteristic(Characteristic.CarbonMonoxideDetected);
      const statusActive = wireStatusActive(service);
      const read = (st: HouseCapabilityState): number =>
        binaryStateBool(st)
          ? Characteristic.CarbonMonoxideDetected.CO_LEVELS_ABNORMAL
          : Characteristic.CarbonMonoxideDetected.CO_LEVELS_NORMAL;
      char.updateValue(read(initial));
      char.onGet(() => read(assertAvailable()));
      return {
        service,
        kind,
        applyState(st) {
          statusActive.updateValue(isActive(st));
          char.updateValue(read(st));
        },
      };
    }

    case 'co_level': {
      const service = accessory.addService(Service.CarbonMonoxideSensor, serviceName, cap.id);
      const detectedChar = service.getCharacteristic(Characteristic.CarbonMonoxideDetected);
      const levelChar = service.getCharacteristic(Characteristic.CarbonMonoxideLevel);
      levelChar.setProps({ minValue: 0, maxValue: 1000 });
      const statusActive = wireStatusActive(service);
      const readPpm = (st: HouseCapabilityState): number => clamp(numericStateValue(st) ?? 0, 0, 1000);
      const initPpm = readPpm(initial);
      levelChar.updateValue(initPpm);
      detectedChar.updateValue(coPpmToDetected(initPpm));
      levelChar.onGet(() => readPpm(assertAvailable()));
      detectedChar.onGet(() => coPpmToDetected(readPpm(assertAvailable())));
      return {
        service,
        kind,
        applyState(st) {
          statusActive.updateValue(isActive(st));
          if (numericStateValue(st) !== null) {
            const ppm = readPpm(st);
            levelChar.updateValue(ppm);
            detectedChar.updateValue(coPpmToDetected(ppm));
          }
        },
      };
    }
  }
}
