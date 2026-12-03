// Pure mapping from Coulisse Motion Blinds protocol records and status payloads to Whombat's house model
// (`NativeDevice`, `NativeCapability`, `HouseCapabilityState`) and from Whombat actions to `WriteDeviceData`.
import type {
  HouseActionCommand,
  HouseActionErrorCode,
  HouseCapabilityState,
  HouseCoverState,
} from '@whombat/core';
import type { NativeCapability, NativeDevice } from '../integration.js';
import {
  BLIND_TYPE,
  type BlindData,
  batteryLevelToPercent,
  DUAL_MOTOR_BLIND_TYPES,
  gatewayAngleToWhombatTilt,
  gatewayToWhombatPosition,
  isDualMotorDeviceType,
  MOTION_DEVICE_TYPE,
  MOTION_OPERATION,
  normalizeMac,
  TILT_BLIND_TYPES,
  VOLTAGE_MODE,
  WIRELESS_MODE,
  type WriteDeviceData,
  whombatTiltToGatewayAngle,
  whombatToGatewayPosition,
} from './protocol.js';

export const CAP_COVER = 'cover';
export const CAP_COVER_TOP = 'cover_top';
export const CAP_COVER_BOTTOM = 'cover_bottom';
export const CAP_SWITCH = 'switch';
export const CAP_BATTERY = 'battery';
export const CAP_BATTERY_TOP = 'battery_top';
export const CAP_BATTERY_BOTTOM = 'battery_bottom';
export const CAP_SIGNAL = 'signal';

export interface BlindRecord {
  /** Normalized lowercase hex MAC address (stable Whombat device key). */
  mac: string;
  /** Exact MAC string reported by the gateway (echoed in ReadDevice / WriteDevice). */
  rawMac: string;
  deviceType: string;
  blindType: number | null;
  wirelessMode: number | null;
  dualMotor: boolean;
  hasBattery: boolean;
  hasDualBattery: boolean;
  hasSignal: boolean;
  position: number | null;
  tilt: number | null;
  coverState: HouseCoverState;
  switchOn: boolean | null;
  positionTop: number | null;
  positionBottom: number | null;
  coverStateTop: HouseCoverState;
  coverStateBottom: HouseCoverState;
  batteryPercent: number | null;
  batteryTopPercent: number | null;
  batteryBottomPercent: number | null;
  rssi: number | null;
  reachable: boolean;
  lastChanged: string | null;
}

export function createBlindRecord(rawMac: string, deviceType: string): BlindRecord {
  return {
    mac: normalizeMac(rawMac),
    rawMac,
    deviceType,
    blindType: null,
    wirelessMode: null,
    dualMotor: isDualMotorDeviceType(deviceType),
    hasBattery: false,
    hasDualBattery: false,
    hasSignal: false,
    position: null,
    tilt: null,
    coverState: 'unknown',
    switchOn: null,
    positionTop: null,
    positionBottom: null,
    coverStateTop: 'unknown',
    coverStateBottom: 'unknown',
    batteryPercent: null,
    batteryTopPercent: null,
    batteryBottomPercent: null,
    rssi: null,
    reachable: false,
    lastChanged: null,
  };
}

/** Maps a Motion Blinds `BlindType` to Whombat's cover `deviceClass` (or null for Switch). */
export function blindDeviceClass(blindType: number | null, deviceType: string): string | null {
  switch (blindType) {
    case BLIND_TYPE.RollerBlind:
    case BLIND_TYPE.RomanBlind:
    case BLIND_TYPE.HoneycombBlind:
    case BLIND_TYPE.TopDownBottomUp:
    case BLIND_TYPE.DoubleRoller:
      return 'shade';
    case BLIND_TYPE.VenetianBlind:
    case BLIND_TYPE.ShangriLaBlind:
    case BLIND_TYPE.DayNightBlind:
    case BLIND_TYPE.DimmingBlind:
      return 'blind';
    case BLIND_TYPE.RollerShutter:
      return 'shutter';
    case BLIND_TYPE.RollerGate:
      return 'gate';
    case BLIND_TYPE.Awning:
      return 'awning';
    case BLIND_TYPE.Curtain:
    case BLIND_TYPE.CurtainLeft:
    case BLIND_TYPE.CurtainRight:
      return 'curtain';
    case BLIND_TYPE.Switch:
      return null;
    default:
      if (deviceType.trim() === MOTION_DEVICE_TYPE.WifiCurtain) return 'curtain';
      if (isDualMotorDeviceType(deviceType)) return 'shade';
      return 'blind';
  }
}

/** Human-readable model label for a blind's `type` and `deviceType`. */
export function blindModelName(blindType: number | null, deviceType: string): string {
  switch (blindType) {
    case BLIND_TYPE.RollerBlind:
      return 'Roller blind';
    case BLIND_TYPE.VenetianBlind:
      return 'Venetian blind';
    case BLIND_TYPE.RomanBlind:
      return 'Roman blind';
    case BLIND_TYPE.HoneycombBlind:
      return 'Honeycomb blind';
    case BLIND_TYPE.ShangriLaBlind:
      return 'Shangri-La blind';
    case BLIND_TYPE.RollerShutter:
      return 'Roller shutter';
    case BLIND_TYPE.RollerGate:
      return 'Roller gate';
    case BLIND_TYPE.Awning:
      return 'Awning';
    case BLIND_TYPE.TopDownBottomUp:
      return 'Top-down bottom-up blind';
    case BLIND_TYPE.DayNightBlind:
      return 'Day & night blind';
    case BLIND_TYPE.DimmingBlind:
      return 'Dimming blind';
    case BLIND_TYPE.Curtain:
      return 'Curtain';
    case BLIND_TYPE.CurtainLeft:
      return 'Curtain (left)';
    case BLIND_TYPE.CurtainRight:
      return 'Curtain (right)';
    case BLIND_TYPE.DoubleRoller:
      return 'Double roller';
    case BLIND_TYPE.Switch:
      return 'Switch';
    default:
      if (deviceType.trim() === MOTION_DEVICE_TYPE.WifiCurtain) return 'Curtain';
      if (deviceType.trim() === MOTION_DEVICE_TYPE.TdbuBlindRf) return 'Top-down bottom-up blind';
      if (deviceType.trim() === MOTION_DEVICE_TYPE.DoubleRollerRf) return 'Double roller';
      return 'Blind';
  }
}

/** True when this blind supports setting and reporting a numeric position (bi-directional motors). */
export function blindSupportsPosition(record: BlindRecord): boolean {
  if (record.blindType === BLIND_TYPE.Switch) return false;
  if (record.wirelessMode === WIRELESS_MODE.UniDirectional) return false;
  return true;
}

/** True when this blind physically tilts slats or vanes (Venetian, Shangri-La, Day & Night, Dimming). */
export function blindSupportsTilt(record: BlindRecord): boolean {
  if (record.dualMotor) return false;
  if (record.wirelessMode === WIRELESS_MODE.UniDirectional) return false;
  return record.blindType !== null && TILT_BLIND_TYPES.has(record.blindType);
}

/** True when this blind is a gate (`RollerGate`), whose commands must never be automatically retried. */
export function isGateBlind(record: BlindRecord): boolean {
  return record.blindType === BLIND_TYPE.RollerGate;
}

function defaultBlindName(record: BlindRecord): string {
  const model = blindModelName(record.blindType, record.deviceType);
  const tail = record.mac.slice(-4).toUpperCase();
  return tail ? `${model} ${tail}` : model;
}

function deriveCoverState(position: number | null, operation: number | undefined): HouseCoverState {
  if (position !== null) {
    return position === 0 ? 'closed' : 'open';
  }
  switch (operation) {
    case MOTION_OPERATION.CloseDown:
      return 'closed';
    case MOTION_OPERATION.OpenUp:
      return 'open';
    case MOTION_OPERATION.Stop:
      return 'stopped';
    default:
      return 'unknown';
  }
}

function hasDualFields(data: BlindData): boolean {
  return (
    data.currentPosition_T !== undefined ||
    data.currentPosition_B !== undefined ||
    data.operation_T !== undefined ||
    data.operation_B !== undefined ||
    data.batteryLevel_T !== undefined ||
    data.batteryLevel_B !== undefined
  );
}

function statesEqual(a: HouseCapabilityState | undefined, b: HouseCapabilityState | undefined): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.available === b.available &&
    a.stale === b.stale &&
    a.on === b.on &&
    a.position === b.position &&
    a.tilt === b.tilt &&
    a.coverState === b.coverState &&
    a.value === b.value &&
    a.unit === b.unit
  );
}

export interface BlindUpdateDiff {
  structureChanged: boolean;
  changedCapabilities: string[];
}

/**
 * Merges a gateway `ReadDeviceAck`, `WriteDeviceAck` or `Report` `data` object into `record`.
 * Updates `lastChanged` only when an observable value changed so safety-net polls do not reset timestamps.
 */
export function applyBlindData(record: BlindRecord, data: BlindData, nowIso: string): BlindUpdateDiff {
  const beforeDevice = JSON.stringify(toNativeDevice(record));
  const beforeStates = capabilityStatesOf(record, false);

  record.reachable = true;
  if (typeof data.type === 'number') record.blindType = Math.round(data.type);
  if (typeof data.wirelessMode === 'number') record.wirelessMode = Math.round(data.wirelessMode);

  if (
    (record.blindType !== null && DUAL_MOTOR_BLIND_TYPES.has(record.blindType)) ||
    isDualMotorDeviceType(record.deviceType) ||
    hasDualFields(data)
  ) {
    record.dualMotor = true;
  }

  const uniDirectional = record.wirelessMode === WIRELESS_MODE.UniDirectional;

  if (record.blindType === BLIND_TYPE.Switch) {
    if (typeof data.operation === 'number') {
      if (data.operation === MOTION_OPERATION.OpenUp) record.switchOn = true;
      else if (data.operation === MOTION_OPERATION.CloseDown) record.switchOn = false;
    } else if (typeof data.currentPosition === 'number') {
      record.switchOn = gatewayToWhombatPosition(data.currentPosition) > 0;
    }
  } else if (record.dualMotor) {
    if (!uniDirectional && typeof data.currentPosition_T === 'number') {
      record.positionTop = gatewayToWhombatPosition(data.currentPosition_T);
    }
    if (!uniDirectional && typeof data.currentPosition_B === 'number') {
      record.positionBottom = gatewayToWhombatPosition(data.currentPosition_B);
    }
    if (data.currentPosition_T !== undefined || data.operation_T !== undefined) {
      record.coverStateTop = deriveCoverState(record.positionTop, data.operation_T);
    }
    if (data.currentPosition_B !== undefined || data.operation_B !== undefined) {
      record.coverStateBottom = deriveCoverState(record.positionBottom, data.operation_B);
    }
  } else {
    if (!uniDirectional && typeof data.currentPosition === 'number') {
      record.position = gatewayToWhombatPosition(data.currentPosition);
    }
    if (!uniDirectional && blindSupportsTilt(record) && typeof data.currentAngle === 'number') {
      record.tilt = gatewayAngleToWhombatTilt(data.currentAngle);
    }
    if (data.currentPosition !== undefined || data.operation !== undefined) {
      record.coverState = deriveCoverState(record.position, data.operation);
    }
  }

  // Battery readings: some AC motors report batteryLevel 0 with voltageMode 0, whereas DC motors report centivolts.
  const hasDualBatPayload = data.batteryLevel_T !== undefined || data.batteryLevel_B !== undefined;
  if (hasDualBatPayload) {
    const pctTop =
      typeof data.batteryLevel_T === 'number' ? batteryLevelToPercent(data.batteryLevel_T) : null;
    const pctBottom =
      typeof data.batteryLevel_B === 'number' ? batteryLevelToPercent(data.batteryLevel_B) : null;
    if (pctTop !== null) record.batteryTopPercent = pctTop;
    if (pctBottom !== null) record.batteryBottomPercent = pctBottom;
    if (
      pctTop !== null ||
      pctBottom !== null ||
      data.voltageMode_T === VOLTAGE_MODE.DC ||
      data.voltageMode_B === VOLTAGE_MODE.DC
    ) {
      record.hasDualBattery = true;
    }
  } else if (data.batteryLevel !== undefined || data.voltageMode === VOLTAGE_MODE.DC) {
    const pct = typeof data.batteryLevel === 'number' ? batteryLevelToPercent(data.batteryLevel) : null;
    if (pct !== null) {
      record.batteryPercent = pct;
      record.hasBattery = true;
    } else if (data.voltageMode === VOLTAGE_MODE.DC) {
      record.hasBattery = true;
    }
  }

  if (typeof data.RSSI === 'number' && Number.isFinite(data.RSSI)) {
    record.rssi = Math.round(data.RSSI);
    record.hasSignal = true;
  }

  const afterStates = capabilityStatesOf(record, false);
  const changedCapabilities: string[] = [];
  for (const [capKey, nextState] of afterStates) {
    if (!statesEqual(beforeStates.get(capKey), nextState)) {
      changedCapabilities.push(capKey);
    }
  }
  if (changedCapabilities.length > 0 || record.lastChanged === null) {
    record.lastChanged = nowIso;
  }

  const afterDevice = JSON.stringify(toNativeDevice(record));
  return {
    structureChanged: beforeDevice !== afterDevice,
    changedCapabilities,
  };
}

/** Converts one `BlindRecord` into its `NativeDevice` description for the house service host. */
export function toNativeDevice(record: BlindRecord): NativeDevice {
  const model = blindModelName(record.blindType, record.deviceType);
  const capabilities: NativeCapability[] = [];

  if (record.blindType === BLIND_TYPE.Switch) {
    capabilities.push({
      key: CAP_SWITCH,
      kind: 'switch',
      name: model,
      readOnly: false,
      meta: { deviceClass: null },
    });
  } else if (record.dualMotor) {
    const dc = blindDeviceClass(record.blindType, record.deviceType);
    const supportsPos = blindSupportsPosition(record);
    capabilities.push(
      {
        key: CAP_COVER_TOP,
        kind: 'cover',
        name: 'Top',
        readOnly: false,
        meta: {
          deviceClass: dc,
          supportsPosition: supportsPos,
          supportsTilt: false,
          supportsStop: true,
          min: 0,
          max: 100,
          step: 1,
        },
      },
      {
        key: CAP_COVER_BOTTOM,
        kind: 'cover',
        name: 'Bottom',
        readOnly: false,
        meta: {
          deviceClass: dc,
          supportsPosition: supportsPos,
          supportsTilt: false,
          supportsStop: true,
          min: 0,
          max: 100,
          step: 1,
        },
      },
    );
  } else {
    const dc = blindDeviceClass(record.blindType, record.deviceType);
    const supportsPos = blindSupportsPosition(record);
    const supportsTilt = blindSupportsTilt(record);
    capabilities.push({
      key: CAP_COVER,
      kind: 'cover',
      name: model,
      readOnly: false,
      meta: {
        deviceClass: dc,
        supportsPosition: supportsPos,
        supportsTilt,
        supportsStop: true,
        min: 0,
        max: 100,
        step: 1,
      },
    });
  }

  if (record.hasDualBattery) {
    capabilities.push(
      {
        key: CAP_BATTERY_TOP,
        kind: 'sensor',
        name: 'Top battery',
        readOnly: true,
        meta: { deviceClass: 'battery', unit: '%', min: 0, max: 100, matter: false },
      },
      {
        key: CAP_BATTERY_BOTTOM,
        kind: 'sensor',
        name: 'Bottom battery',
        readOnly: true,
        meta: { deviceClass: 'battery', unit: '%', min: 0, max: 100, matter: false },
      },
    );
  } else if (record.hasBattery) {
    capabilities.push({
      key: CAP_BATTERY,
      kind: 'sensor',
      name: 'Battery',
      readOnly: true,
      meta: { deviceClass: 'battery', unit: '%', min: 0, max: 100, matter: false, nameKey: 'battery' },
    });
  }

  if (record.hasSignal) {
    capabilities.push({
      key: CAP_SIGNAL,
      kind: 'sensor',
      name: 'Signal',
      readOnly: true,
      meta: { deviceClass: 'signal_strength', unit: 'dBm', matter: false },
    });
  }

  return {
    key: record.mac,
    name: defaultBlindName(record),
    manufacturer: 'Motion Blinds',
    model,
    suggestedRoom: null,
    capabilities,
  };
}

/** Builds current `HouseCapabilityState` entries for every capability of `record`. */
export function capabilityStatesOf(record: BlindRecord, stale: boolean): Map<string, HouseCapabilityState> {
  const states = new Map<string, HouseCapabilityState>();
  const lastChanged = record.lastChanged;

  if (record.blindType === BLIND_TYPE.Switch) {
    states.set(CAP_SWITCH, {
      available: record.reachable,
      stale,
      lastChanged,
      ...(record.switchOn !== null ? { on: record.switchOn } : {}),
    });
  } else if (record.dualMotor) {
    states.set(CAP_COVER_TOP, {
      available: record.reachable,
      stale,
      lastChanged,
      coverState: record.coverStateTop,
      ...(record.positionTop !== null ? { position: record.positionTop } : {}),
    });
    states.set(CAP_COVER_BOTTOM, {
      available: record.reachable,
      stale,
      lastChanged,
      coverState: record.coverStateBottom,
      ...(record.positionBottom !== null ? { position: record.positionBottom } : {}),
    });
  } else {
    const tilt = blindSupportsTilt(record) ? record.tilt : null;
    states.set(CAP_COVER, {
      available: record.reachable,
      stale,
      lastChanged,
      coverState: record.coverState,
      ...(record.position !== null ? { position: record.position } : {}),
      ...(tilt !== null ? { tilt } : {}),
    });
  }

  if (record.hasDualBattery) {
    states.set(CAP_BATTERY_TOP, {
      available: record.reachable && record.batteryTopPercent !== null,
      stale,
      lastChanged,
      ...(record.batteryTopPercent !== null ? { value: record.batteryTopPercent } : {}),
      unit: '%',
    });
    states.set(CAP_BATTERY_BOTTOM, {
      available: record.reachable && record.batteryBottomPercent !== null,
      stale,
      lastChanged,
      ...(record.batteryBottomPercent !== null ? { value: record.batteryBottomPercent } : {}),
      unit: '%',
    });
  } else if (record.hasBattery) {
    states.set(CAP_BATTERY, {
      available: record.reachable && record.batteryPercent !== null,
      stale,
      lastChanged,
      ...(record.batteryPercent !== null ? { value: record.batteryPercent } : {}),
      unit: '%',
    });
  }

  if (record.hasSignal) {
    states.set(CAP_SIGNAL, {
      available: record.reachable && record.rssi !== null,
      stale,
      lastChanged,
      ...(record.rssi !== null ? { value: record.rssi } : {}),
      unit: 'dBm',
    });
  }

  return states;
}

export type PlannedBlindAction =
  | {
      ok: true;
      data: WriteDeviceData;
      /** Optimistic moving state applied right after WriteDeviceAck if the blind has not arrived yet. */
      optimisticCoverState?: HouseCoverState;
      /** Target Whombat position (0–100) this command aims for, used to skip optimistic moving if already reached. */
      targetPosition?: number;
      optimisticSwitchOn?: boolean;
    }
  | {
      ok: false;
      errorCode: HouseActionErrorCode;
    };

/** Translates a Whombat `HouseActionCommand` on one capability into the gateway's `WriteDeviceData` payload. */
export function planBlindAction(
  record: BlindRecord,
  capabilityKey: string,
  action: HouseActionCommand,
): PlannedBlindAction {
  const device = toNativeDevice(record);
  const cap = device.capabilities.find((c) => c.key === capabilityKey);
  if (!cap) return { ok: false, errorCode: 'no_entity' };
  if (cap.readOnly) return { ok: false, errorCode: 'read_only' };

  if (cap.kind === 'switch') {
    if (action.kind === 'turn_on') {
      return { ok: true, data: { operation: MOTION_OPERATION.OpenUp }, optimisticSwitchOn: true };
    }
    if (action.kind === 'turn_off') {
      return { ok: true, data: { operation: MOTION_OPERATION.CloseDown }, optimisticSwitchOn: false };
    }
    if (action.kind === 'toggle') {
      if (record.switchOn === null) return { ok: false, errorCode: 'unknown_state' };
      const next = !record.switchOn;
      return {
        ok: true,
        data: { operation: next ? MOTION_OPERATION.OpenUp : MOTION_OPERATION.CloseDown },
        optimisticSwitchOn: next,
      };
    }
    if (action.kind === 'door') {
      if (action.command === 'open') {
        return { ok: true, data: { operation: MOTION_OPERATION.OpenUp }, optimisticSwitchOn: true };
      }
      if (action.command === 'close') {
        return { ok: true, data: { operation: MOTION_OPERATION.CloseDown }, optimisticSwitchOn: false };
      }
      return { ok: false, errorCode: 'unsupported' };
    }
    return { ok: false, errorCode: 'unsupported' };
  }

  // Cover capability: single (`cover`) or dual-motor (`cover_top` / `cover_bottom`).
  const isTop = capabilityKey === CAP_COVER_TOP;
  const isBottom = capabilityKey === CAP_COVER_BOTTOM;
  const currentPos = isTop ? record.positionTop : isBottom ? record.positionBottom : record.position;

  const buildOp = (
    op: typeof MOTION_OPERATION.OpenUp | typeof MOTION_OPERATION.CloseDown | typeof MOTION_OPERATION.Stop,
  ) => {
    const data: WriteDeviceData = isTop
      ? { operation_T: op }
      : isBottom
        ? { operation_B: op }
        : { operation: op };
    const optimisticCoverState: HouseCoverState =
      op === MOTION_OPERATION.OpenUp
        ? currentPos === 100
          ? 'open'
          : 'opening'
        : op === MOTION_OPERATION.CloseDown
          ? currentPos === 0
            ? 'closed'
            : 'closing'
          : currentPos === null
            ? 'stopped'
            : currentPos === 0
              ? 'closed'
              : 'open';
    const targetPosition =
      op === MOTION_OPERATION.OpenUp ? 100 : op === MOTION_OPERATION.CloseDown ? 0 : undefined;
    return {
      ok: true as const,
      data,
      optimisticCoverState,
      ...(targetPosition !== undefined ? { targetPosition } : {}),
    };
  };

  if (action.kind === 'door') {
    if (action.command === 'open') return buildOp(MOTION_OPERATION.OpenUp);
    if (action.command === 'close') return buildOp(MOTION_OPERATION.CloseDown);
    if (action.command === 'stop') return buildOp(MOTION_OPERATION.Stop);
    return { ok: false, errorCode: 'unsupported' };
  }

  if (action.kind !== 'set_cover') {
    return { ok: false, errorCode: 'unsupported' };
  }

  const hasCmd = action.command !== undefined;
  const hasPos = action.position !== undefined;
  const hasTilt = action.tilt !== undefined;
  if (!hasCmd && !hasPos && !hasTilt) {
    return { ok: false, errorCode: 'unsupported' };
  }

  if (hasCmd && !hasPos && !hasTilt) {
    if (action.command === 'open') return buildOp(MOTION_OPERATION.OpenUp);
    if (action.command === 'close') return buildOp(MOTION_OPERATION.CloseDown);
    return buildOp(MOTION_OPERATION.Stop);
  }

  const data: WriteDeviceData = {};
  let optimisticCoverState: HouseCoverState | undefined;
  let targetPosition: number | undefined;

  if (action.position !== undefined) {
    const pos = action.position;
    if (!cap.meta.supportsPosition) return { ok: false, errorCode: 'unsupported' };
    if (!Number.isFinite(pos) || pos < 0 || pos > 100) {
      return { ok: false, errorCode: 'out_of_range' };
    }
    targetPosition = Math.round(pos);
    const gwPos = whombatToGatewayPosition(pos);
    if (isTop) data.targetPosition_T = gwPos;
    else if (isBottom) data.targetPosition_B = gwPos;
    else data.targetPosition = gwPos;

    if (currentPos !== null) {
      if (pos > currentPos) optimisticCoverState = 'opening';
      else if (pos < currentPos) optimisticCoverState = 'closing';
    } else {
      optimisticCoverState = pos === 0 ? 'closing' : 'opening';
    }
  }

  if (action.tilt !== undefined) {
    const tilt = action.tilt;
    if (!cap.meta.supportsTilt) return { ok: false, errorCode: 'unsupported' };
    if (!Number.isFinite(tilt) || tilt < 0 || tilt > 100) {
      return { ok: false, errorCode: 'out_of_range' };
    }
    data.targetAngle = whombatTiltToGatewayAngle(tilt);
  }

  return {
    ok: true,
    data,
    ...(optimisticCoverState ? { optimisticCoverState } : {}),
    ...(targetPosition !== undefined ? { targetPosition } : {}),
  };
}
