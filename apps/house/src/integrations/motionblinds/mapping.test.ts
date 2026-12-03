import { classifyCapability } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import {
  applyBlindData,
  CAP_BATTERY,
  CAP_BATTERY_BOTTOM,
  CAP_BATTERY_TOP,
  CAP_COVER,
  CAP_COVER_BOTTOM,
  CAP_COVER_TOP,
  CAP_SIGNAL,
  CAP_SWITCH,
  capabilityStatesOf,
  createBlindRecord,
  planBlindAction,
  toNativeDevice,
} from './mapping.js';
import { BLIND_TYPE, MOTION_DEVICE_TYPE, MOTION_OPERATION, VOLTAGE_MODE, WIRELESS_MODE } from './protocol.js';

const NOW = '2026-01-15T12:00:00.000Z';

function must<T>(value: T | null | undefined, label = 'value'): T {
  if (value === null || value === undefined) throw new Error(`Expected ${label} to be defined`);
  return value;
}

describe('motionblinds mapping', () => {
  it('maps a roller blind with converted position and battery/signal under More detail', () => {
    const rec = createBlindRecord('02005e0000100001', MOTION_DEVICE_TYPE.BlindRf);
    applyBlindData(
      rec,
      {
        type: BLIND_TYPE.RollerBlind,
        operation: MOTION_OPERATION.Stop,
        currentPosition: 30, // gateway 30 => Whombat 70 open
        currentAngle: 0,
        voltageMode: VOLTAGE_MODE.DC,
        batteryLevel: 1205, // 3-cell 12.05V => 75%
        wirelessMode: WIRELESS_MODE.BiDirectional,
        RSSI: -62,
      },
      NOW,
    );

    const dev = toNativeDevice(rec);
    expect(dev.key).toBe('02005e0000100001');
    expect(dev.manufacturer).toBe('Motion Blinds');
    expect(dev.model).toBe('Roller blind');
    expect(dev.capabilities.map((c) => c.key)).toEqual([CAP_COVER, CAP_BATTERY, CAP_SIGNAL]);

    const cover = must(dev.capabilities[0]);
    expect(cover.kind).toBe('cover');
    expect(cover.meta.deviceClass).toBe('shade');
    expect(cover.meta.supportsPosition).toBe(true);
    expect(cover.meta.supportsTilt).toBe(false);
    expect(cover.meta.supportsStop).toBe(true);

    const bat = must(dev.capabilities[1]);
    expect(bat.kind).toBe('sensor');
    expect(bat.readOnly).toBe(true);
    expect(bat.meta.deviceClass).toBe('battery');
    expect(bat.meta.unit).toBe('%');
    expect(bat.meta.matter).toBe(false);

    const sig = must(dev.capabilities[2]);
    expect(sig.kind).toBe('sensor');
    expect(sig.readOnly).toBe(true);
    expect(sig.meta.deviceClass).toBe('signal_strength');
    expect(sig.meta.unit).toBe('dBm');
    expect(sig.meta.matter).toBe(false);

    const states = capabilityStatesOf(rec, false);
    expect(states.get(CAP_COVER)).toEqual({
      available: true,
      stale: false,
      lastChanged: NOW,
      coverState: 'open',
      position: 70,
    });
    expect(states.get(CAP_BATTERY)?.value).toBe(75);
    expect(states.get(CAP_SIGNAL)?.value).toBe(-62);

    // Server classifies shade as an everyday cover.
    const classified = classifyCapability({
      kind: cover.kind,
      engine: 'native',
      placement: 'room',
      deviceClass: 'everyday',
      ownerSetClass: false,
      entityDeviceClass: cover.meta.deviceClass,
      name: dev.name,
    });
    expect(classified.seenWith).toBe('see');
    expect(classified.actedWith).toBe('use');
    expect(classified.doorKind).toBeNull();
  });

  it('maps a venetian blind with tilt support and converts 0–180° angle to 0–100% tilt', () => {
    const rec = createBlindRecord('02005e0000100002', MOTION_DEVICE_TYPE.BlindRf);
    applyBlindData(
      rec,
      {
        type: BLIND_TYPE.VenetianBlind,
        operation: MOTION_OPERATION.Stop,
        currentPosition: 100, // fully closed => Whombat 0
        currentAngle: 90, // horizontal => Whombat 50% tilt
        voltageMode: VOLTAGE_MODE.DC,
        batteryLevel: 840, // 2-cell full => 100%
        wirelessMode: WIRELESS_MODE.BiDirectional,
        RSSI: -58,
      },
      NOW,
    );

    const dev = toNativeDevice(rec);
    const cover = must(dev.capabilities.find((c) => c.key === CAP_COVER));
    expect(cover.meta.deviceClass).toBe('blind');
    expect(cover.meta.supportsTilt).toBe(true);
    expect(cover.meta.supportsPosition).toBe(true);

    const st = must(capabilityStatesOf(rec, false).get(CAP_COVER));
    expect(st.coverState).toBe('closed');
    expect(st.position).toBe(0);
    expect(st.tilt).toBe(50);

    expect(planBlindAction(rec, CAP_COVER, { kind: 'set_cover', position: 60, tilt: 75 })).toEqual({
      ok: true,
      data: { targetPosition: 40, targetAngle: 135 },
      optimisticCoverState: 'opening',
      targetPosition: 60,
    });
  });

  it('maps curtains without bogus tilt even when gateway includes currentAngle: 180', () => {
    for (const type of [BLIND_TYPE.Curtain, BLIND_TYPE.CurtainLeft, BLIND_TYPE.CurtainRight]) {
      const rec = createBlindRecord('02005e0000100003', MOTION_DEVICE_TYPE.BlindRf);
      applyBlindData(
        rec,
        {
          type,
          operation: MOTION_OPERATION.Stop,
          currentPosition: 0, // open => Whombat 100
          currentAngle: 180,
          voltageMode: VOLTAGE_MODE.AC,
          batteryLevel: 0,
          wirelessMode: WIRELESS_MODE.BiDirectional,
          RSSI: -50,
        },
        NOW,
      );
      const dev = toNativeDevice(rec);
      expect(dev.capabilities.map((c) => c.key)).toEqual([CAP_COVER, CAP_SIGNAL]); // no battery for AC motor
      const cover = must(dev.capabilities[0]);
      expect(cover.meta.deviceClass).toBe('curtain');
      expect(cover.meta.supportsTilt).toBe(false);
      const st = must(capabilityStatesOf(rec, false).get(CAP_COVER));
      expect(st.position).toBe(100);
      expect(st.coverState).toBe('open');
      expect(st.tilt).toBeUndefined();
    }
  });

  it('maps top-down bottom-up (TDBU) and double roller blinds with independent top and bottom covers', () => {
    const tdbu = createBlindRecord('02005e0000100004', MOTION_DEVICE_TYPE.TdbuBlindRf);
    applyBlindData(
      tdbu,
      {
        type: BLIND_TYPE.TopDownBottomUp,
        operation_T: MOTION_OPERATION.Stop,
        operation_B: MOTION_OPERATION.Stop,
        currentPosition_T: 20, // Whombat 80
        currentPosition_B: 90, // Whombat 10
        voltageMode_T: VOLTAGE_MODE.DC,
        voltageMode_B: VOLTAGE_MODE.DC,
        batteryLevel_T: 1260,
        batteryLevel_B: 1150,
        wirelessMode: WIRELESS_MODE.BiDirectional,
        RSSI: -64,
      },
      NOW,
    );

    const tdbuDev = toNativeDevice(tdbu);
    expect(tdbuDev.model).toBe('Top-down bottom-up blind');
    expect(tdbuDev.capabilities.map((c) => c.key)).toEqual([
      CAP_COVER_TOP,
      CAP_COVER_BOTTOM,
      CAP_BATTERY_TOP,
      CAP_BATTERY_BOTTOM,
      CAP_SIGNAL,
    ]);
    const tdbuStates = capabilityStatesOf(tdbu, false);
    expect(tdbuStates.get(CAP_COVER_TOP)?.position).toBe(80);
    expect(tdbuStates.get(CAP_COVER_BOTTOM)?.position).toBe(10);
    expect(tdbuStates.get(CAP_BATTERY_TOP)?.value).toBe(100);
    expect(tdbuStates.get(CAP_BATTERY_BOTTOM)?.value).toBe(50);

    expect(planBlindAction(tdbu, CAP_COVER_TOP, { kind: 'set_cover', position: 65 })).toEqual({
      ok: true,
      data: { targetPosition_T: 35 },
      optimisticCoverState: 'closing',
      targetPosition: 65,
    });
    expect(planBlindAction(tdbu, CAP_COVER_BOTTOM, { kind: 'set_cover', command: 'open' })).toEqual({
      ok: true,
      data: { operation_B: MOTION_OPERATION.OpenUp },
      optimisticCoverState: 'opening',
      targetPosition: 100,
    });

    const doubleRoller = createBlindRecord('02005e0000100005', MOTION_DEVICE_TYPE.DoubleRollerRf);
    applyBlindData(
      doubleRoller,
      {
        type: BLIND_TYPE.DoubleRoller,
        operation_T: MOTION_OPERATION.Stop,
        operation_B: MOTION_OPERATION.Stop,
        currentPosition_T: 0,
        currentPosition_B: 100,
        batteryLevel: 1205,
        wirelessMode: WIRELESS_MODE.BiDirectional,
        RSSI: -61,
      },
      NOW,
    );

    const drDev = toNativeDevice(doubleRoller);
    expect(drDev.model).toBe('Double roller');
    expect(drDev.capabilities.map((c) => c.key)).toEqual([
      CAP_COVER_TOP,
      CAP_COVER_BOTTOM,
      CAP_BATTERY,
      CAP_SIGNAL,
    ]);
    const drStates = capabilityStatesOf(doubleRoller, false);
    expect(drStates.get(CAP_COVER_TOP)).toMatchObject({ position: 100, coverState: 'open' });
    expect(drStates.get(CAP_COVER_BOTTOM)).toMatchObject({ position: 0, coverState: 'closed' });
  });

  it('maps roman, honeycomb, shangri-la, shutter, awning, day-night, dimming, roller gate, and switch types', () => {
    const cases: { type: number; expectedClass: string | null; expectedTilt: boolean }[] = [
      { type: BLIND_TYPE.RomanBlind, expectedClass: 'shade', expectedTilt: false },
      { type: BLIND_TYPE.HoneycombBlind, expectedClass: 'shade', expectedTilt: false },
      { type: BLIND_TYPE.ShangriLaBlind, expectedClass: 'blind', expectedTilt: true },
      { type: BLIND_TYPE.RollerShutter, expectedClass: 'shutter', expectedTilt: false },
      { type: BLIND_TYPE.RollerGate, expectedClass: 'gate', expectedTilt: false },
      { type: BLIND_TYPE.Awning, expectedClass: 'awning', expectedTilt: false },
      { type: BLIND_TYPE.DayNightBlind, expectedClass: 'blind', expectedTilt: true },
      { type: BLIND_TYPE.DimmingBlind, expectedClass: 'blind', expectedTilt: true },
      { type: BLIND_TYPE.Switch, expectedClass: null, expectedTilt: false },
    ];

    for (const c of cases) {
      const rec = createBlindRecord('02005e0000100099', MOTION_DEVICE_TYPE.BlindRf);
      applyBlindData(
        rec,
        { type: c.type, operation: MOTION_OPERATION.Stop, currentPosition: 50, wirelessMode: 1 },
        NOW,
      );
      const dev = toNativeDevice(rec);
      const primary = must(dev.capabilities[0]);
      expect(primary.meta.deviceClass).toBe(c.expectedClass);
      if (c.type === BLIND_TYPE.Switch) {
        expect(primary.kind).toBe('switch');
        expect(primary.key).toBe(CAP_SWITCH);
      } else {
        expect(primary.kind).toBe('cover');
        expect(primary.meta.supportsTilt).toBe(c.expectedTilt);
      }
    }

    // Verify RollerGate's deviceClass causes Whombat's classifier to protect it as a door.
    const gate = createBlindRecord('02005e0000100007', MOTION_DEVICE_TYPE.BlindRf);
    applyBlindData(gate, { type: BLIND_TYPE.RollerGate, currentPosition: 100, wirelessMode: 1 }, NOW);
    const gateCap = must(toNativeDevice(gate).capabilities[0]);
    const gateClass = classifyCapability({
      kind: gateCap.kind,
      engine: 'native',
      placement: 'room',
      deviceClass: 'everyday',
      ownerSetClass: false,
      entityDeviceClass: gateCap.meta.deviceClass,
      name: 'Back alley',
    });
    expect(gateClass.seenWith).toBe('doors');
    expect(gateClass.actedWith).toBe('doors');
    expect(gateClass.doorKind).toBe('cover');
  });

  it('handles uni-directional motors without position support and validates action errors', () => {
    const uni = createBlindRecord('02005e0000100008', MOTION_DEVICE_TYPE.BlindRf);
    applyBlindData(
      uni,
      {
        type: BLIND_TYPE.RollerBlind,
        operation: MOTION_OPERATION.OpenUp,
        wirelessMode: WIRELESS_MODE.UniDirectional,
      },
      NOW,
    );
    const dev = toNativeDevice(uni);
    const cover = must(dev.capabilities[0]);
    expect(cover.meta.supportsPosition).toBe(false);
    expect(cover.meta.supportsTilt).toBe(false);
    expect(cover.meta.supportsStop).toBe(true);
    expect(capabilityStatesOf(uni, false).get(CAP_COVER)?.coverState).toBe('open');

    expect(planBlindAction(uni, CAP_COVER, { kind: 'set_cover', position: 50 })).toEqual({
      ok: false,
      errorCode: 'unsupported',
    });
    expect(planBlindAction(uni, CAP_COVER, { kind: 'set_cover', command: 'close' })).toMatchObject({
      ok: true,
      data: { operation: MOTION_OPERATION.CloseDown },
    });

    // Bi-directional roller blind action validation errors.
    const roller = createBlindRecord('02005e0000100009', MOTION_DEVICE_TYPE.BlindRf);
    applyBlindData(
      roller,
      {
        type: BLIND_TYPE.RollerBlind,
        currentPosition: 50,
        batteryLevel: 800,
        wirelessMode: WIRELESS_MODE.BiDirectional,
        RSSI: -60,
      },
      NOW,
    );

    expect(planBlindAction(roller, 'missing', { kind: 'set_cover', command: 'open' })).toEqual({
      ok: false,
      errorCode: 'no_entity',
    });
    expect(planBlindAction(roller, CAP_BATTERY, { kind: 'set_cover', command: 'open' })).toEqual({
      ok: false,
      errorCode: 'read_only',
    });
    expect(planBlindAction(roller, CAP_COVER, { kind: 'set_cover', tilt: 50 })).toEqual({
      ok: false,
      errorCode: 'unsupported',
    });
    expect(planBlindAction(roller, CAP_COVER, { kind: 'set_cover', position: 120 })).toEqual({
      ok: false,
      errorCode: 'out_of_range',
    });
    expect(planBlindAction(roller, CAP_COVER, { kind: 'door', command: 'lock' })).toEqual({
      ok: false,
      errorCode: 'unsupported',
    });
    expect(planBlindAction(roller, CAP_COVER, { kind: 'turn_on' })).toEqual({
      ok: false,
      errorCode: 'unsupported',
    });

    // Unchanged poll keeps lastChanged stable.
    const secondDiff = applyBlindData(
      roller,
      {
        type: BLIND_TYPE.RollerBlind,
        currentPosition: 50,
        batteryLevel: 800,
        wirelessMode: WIRELESS_MODE.BiDirectional,
        RSSI: -60,
      },
      '2026-01-15T12:10:00.000Z',
    );
    expect(secondDiff.changedCapabilities).toEqual([]);
    expect(roller.lastChanged).toBe(NOW);
  });
});
