import { classifyCapability, HouseNameKey } from '@whombat/core';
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
  capabilityStatesOf,
  createBlindRecord,
  isGateBlind,
  planBlindAction,
  settleBlindTravel,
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
    expect(cover.meta.nameKey).toBe('shade');
    expect(cover.meta.haDomain).toBeUndefined();
    expect(cover.meta.supportsPosition).toBe(true);
    expect(cover.meta.supportsTilt).toBe(false);
    expect(cover.meta.supportsStop).toBe(true);

    const bat = must(dev.capabilities[1]);
    expect(bat.kind).toBe('sensor');
    expect(bat.readOnly).toBe(true);
    expect(bat.meta.deviceClass).toBe('battery');
    expect(bat.meta.nameKey).toBe('battery');
    expect(bat.meta.unit).toBe('%');
    expect(bat.meta.matter).toBe(false);

    const sig = must(dev.capabilities[2]);
    expect(sig.kind).toBe('sensor');
    expect(sig.readOnly).toBe(true);
    expect(sig.meta.deviceClass).toBe('signal_strength');
    expect(sig.meta.nameKey).toBe('signal_strength');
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

  it('keeps unread and unknown blind types at deviceClass null, makes an unread one a door as a possible gate, and always classifies 22000005 as garage door', () => {
    const unread = createBlindRecord('02005e0000100007', MOTION_DEVICE_TYPE.BlindRf);
    const unreadCap = must(toNativeDevice(unread).capabilities[0]);
    expect(unreadCap.meta.deviceClass).toBeNull();
    expect(unreadCap.meta.nameKey).toBe('cover');
    expect(isGateBlind(unread)).toBe(true);
    const unreadClass = classifyCapability({
      kind: unreadCap.kind,
      engine: 'native',
      placement: 'room',
      deviceClass: 'everyday',
      ownerSetClass: false,
      entityDeviceClass: unreadCap.meta.deviceClass,
      doorKind: unreadCap.meta.doorKind,
      name: 'Back alley',
    });
    expect(unreadCap.meta.doorKind).toBe('cover');
    expect(unreadClass.seenWith).toBe('doors');
    expect(unreadClass.actedWith).toBe('doors');
    expect(unreadClass.doorKind).toBe('cover');

    // Unrecognized numeric type also keeps deviceClass null, and isn't taken for a gate.
    const unknown = createBlindRecord('02005e0000100008', MOTION_DEVICE_TYPE.BlindRf);
    applyBlindData(unknown, { type: 99, currentPosition: 50, wirelessMode: 1 }, NOW);
    expect(must(toNativeDevice(unknown).capabilities[0]).meta.deviceClass).toBeNull();
    expect(must(toNativeDevice(unknown).capabilities[0]).meta.doorKind).toBeUndefined();

    // Direct Wi-Fi garage gate (22000005) is always deviceClass 'garage' (door) regardless of blindType.
    for (const blindType of [null, BLIND_TYPE.RollerBlind, BLIND_TYPE.RollerGate]) {
      const garage = createBlindRecord('02005e0000100015', MOTION_DEVICE_TYPE.WifiGarageGate);
      if (blindType !== null) {
        applyBlindData(
          garage,
          { type: blindType, currentPosition: 100, wirelessMode: WIRELESS_MODE.WiFi },
          NOW,
        );
      }
      expect(isGateBlind(garage)).toBe(true);
      const garageCap = must(toNativeDevice(garage).capabilities[0]);
      expect(garageCap.meta.deviceClass).toBe('garage');
      expect(garageCap.meta.nameKey).toBe('garage_door');
      expect(garageCap.meta.haDomain).toBeUndefined();
      const classified = classifyCapability({
        kind: garageCap.kind,
        engine: 'native',
        placement: 'room',
        deviceClass: 'everyday',
        ownerSetClass: false,
        entityDeviceClass: garageCap.meta.deviceClass,
        name: 'Side entry',
      });
      expect(classified.seenWith).toBe('doors');
      expect(classified.actedWith).toBe('doors');
      expect(classified.doorKind).toBe('cover');
    }
  });

  it('maps venetian blinds with inverted HA-compatible tilt (100 - angle*100/180)', () => {
    const rec = createBlindRecord('02005e0000100002', MOTION_DEVICE_TYPE.BlindRf);
    applyBlindData(
      rec,
      {
        type: BLIND_TYPE.VenetianBlind,
        operation: MOTION_OPERATION.Stop,
        currentPosition: 100, // fully closed => Whombat 0
        currentAngle: 45, // 100 - 45*100/180 => Whombat 75% tilt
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
    expect(st.tilt).toBe(75);

    // Setting tilt 25% sends targetAngle = 180 - 25*180/100 = 135°.
    expect(planBlindAction(rec, CAP_COVER, { kind: 'set_cover', position: 60, tilt: 25 })).toEqual({
      ok: true,
      data: { targetPosition: 40, targetAngle: 135 },
      isStop: false,
      optimisticCoverState: 'opening',
      targetPosition: 60,
    });
  });

  it('maps double roller (10000002 / type 17) and Shangri-La (type 5) with 0–90° tilt scaling', () => {
    const dr = createBlindRecord('02005e0000100005', MOTION_DEVICE_TYPE.DoubleRollerRf);
    applyBlindData(
      dr,
      {
        type: BLIND_TYPE.DoubleRoller,
        operation: MOTION_OPERATION.Stop,
        currentPosition: 20, // Whombat 80 open
        currentAngle: 45, // 90° max => 100 - 45*100/90 = 50% tilt
        batteryLevel: 1205,
        wirelessMode: WIRELESS_MODE.BiDirectional,
        RSSI: -61,
      },
      NOW,
    );

    const dev = toNativeDevice(dr);
    expect(dev.model).toBe('Double roller');
    expect(dev.capabilities.map((c) => c.key)).toEqual([CAP_COVER, CAP_BATTERY, CAP_SIGNAL]);
    const cover = must(dev.capabilities[0]);
    expect(cover.meta.deviceClass).toBe('blind');
    expect(cover.meta.nameKey).toBe('blind');
    expect(cover.meta.supportsPosition).toBe(true);
    expect(cover.meta.supportsTilt).toBe(true);

    expect(capabilityStatesOf(dr, false).get(CAP_COVER)).toMatchObject({
      position: 80,
      tilt: 50,
      coverState: 'open',
    });

    // Write 0% tilt => 90° (not 180°); write 50% tilt => 45° (not 90°).
    expect(planBlindAction(dr, CAP_COVER, { kind: 'set_cover', position: 50, tilt: 0 })).toEqual({
      ok: true,
      data: { targetPosition: 50, targetAngle: 90 },
      isStop: false,
      optimisticCoverState: 'closing',
      targetPosition: 50,
    });
    expect(planBlindAction(dr, CAP_COVER, { kind: 'set_cover', tilt: 50 })).toEqual({
      ok: true,
      data: { targetAngle: 45 },
      isStop: false,
    });

    // Shangri-La (type 5) also scales tilt across 0–90°.
    const shangriLa = createBlindRecord('02005e0000100016', MOTION_DEVICE_TYPE.BlindRf);
    applyBlindData(
      shangriLa,
      { type: BLIND_TYPE.ShangriLaBlind, currentPosition: 0, currentAngle: 90, wirelessMode: 1 },
      NOW,
    );
    expect(capabilityStatesOf(shangriLa, false).get(CAP_COVER)?.tilt).toBe(0);
    expect(planBlindAction(shangriLa, CAP_COVER, { kind: 'set_cover', tilt: 50 })).toEqual({
      ok: true,
      data: { targetAngle: 45 },
      isStop: false,
    });
  });

  it('maps top-down bottom-up (10000001 / type 9) with dual covers and refuses crossing rail targets with out_of_range', () => {
    const tdbu = createBlindRecord('02005e0000100004', MOTION_DEVICE_TYPE.TdbuBlindRf);
    applyBlindData(
      tdbu,
      {
        type: BLIND_TYPE.TopDownBottomUp,
        operation_T: MOTION_OPERATION.Stop,
        operation_B: MOTION_OPERATION.Stop,
        currentPosition_T: 20, // Whombat 80 (near top)
        currentPosition_B: 80, // Whombat 20 (near bottom)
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
    expect(tdbuDev.capabilities.map((c) => c.meta.nameKey)).toEqual([
      'top',
      'bottom',
      'top_battery',
      'bottom_battery',
      'signal_strength',
    ]);
    for (const c of tdbuDev.capabilities) {
      expect(HouseNameKey.safeParse(c.meta.nameKey).success).toBe(true);
      expect(c.meta.haDomain).toBeUndefined();
    }
    const tdbuStates = capabilityStatesOf(tdbu, false);
    expect(tdbuStates.get(CAP_COVER_TOP)?.position).toBe(80);
    expect(tdbuStates.get(CAP_COVER_BOTTOM)?.position).toBe(20);
    expect(tdbuStates.get(CAP_BATTERY_TOP)?.value).toBe(100);
    expect(tdbuStates.get(CAP_BATTERY_BOTTOM)?.value).toBe(50);

    // Valid non-crossing targets (including touching the other rail) succeed.
    expect(planBlindAction(tdbu, CAP_COVER_TOP, { kind: 'set_cover', position: 65 })).toEqual({
      ok: true,
      data: { targetPosition_T: 35 },
      isStop: false,
      optimisticCoverState: 'closing',
      targetPosition: 65,
    });
    expect(planBlindAction(tdbu, CAP_COVER_TOP, { kind: 'set_cover', position: 20 }).ok).toBe(true);
    expect(planBlindAction(tdbu, CAP_COVER_BOTTOM, { kind: 'set_cover', position: 80 }).ok).toBe(true);

    // Bottom rail target above top rail (90 > 80) => out_of_range.
    expect(planBlindAction(tdbu, CAP_COVER_BOTTOM, { kind: 'set_cover', position: 90 })).toEqual({
      ok: false,
      errorCode: 'out_of_range',
    });
    // Top rail target below bottom rail (10 < 20) => out_of_range.
    expect(planBlindAction(tdbu, CAP_COVER_TOP, { kind: 'set_cover', position: 10 })).toEqual({
      ok: false,
      errorCode: 'out_of_range',
    });
  });

  it('maps curtains without bogus tilt and drops battery readings on mains (0 and >= 10000)', () => {
    for (const type of [BLIND_TYPE.Curtain, BLIND_TYPE.CurtainLeft, BLIND_TYPE.CurtainRight]) {
      const rec = createBlindRecord('02005e0000100003', MOTION_DEVICE_TYPE.BlindRf);
      applyBlindData(
        rec,
        {
          type,
          operation: MOTION_OPERATION.Stop,
          currentPosition: 0, // open => Whombat 100
          currentAngle: 180,
          voltageMode: VOLTAGE_MODE.DC,
          batteryLevel: 23000, // 230 V mains motor => no battery sensor
          wirelessMode: WIRELESS_MODE.BiDirectional,
          RSSI: -50,
        },
        NOW,
      );
      const dev = toNativeDevice(rec);
      expect(dev.capabilities.map((c) => c.key)).toEqual([CAP_COVER, CAP_SIGNAL]);
      const cover = must(dev.capabilities[0]);
      expect(cover.meta.deviceClass).toBe('curtain');
      expect(cover.meta.supportsTilt).toBe(false);
      const st = must(capabilityStatesOf(rec, false).get(CAP_COVER));
      expect(st.position).toBe(100);
      expect(st.coverState).toBe('open');
      expect(st.tilt).toBeUndefined();
    }
  });

  it('maps extended blind types (15 RollerTiltMotor, 21 VerticalBlindLeft, 22 WoodShutter, 27 DualShade with tilt, 28 VerticalBlind, 29 VerticalBlindRight, 43 shutter, 57 TriangleBlind)', () => {
    const singleCases: {
      type: number;
      expectedClass: string;
      expectedNameKey: string;
      expectedPos: boolean;
      expectedTilt: boolean;
    }[] = [
      {
        type: BLIND_TYPE.RomanBlind,
        expectedClass: 'shade',
        expectedNameKey: 'shade',
        expectedPos: true,
        expectedTilt: false,
      },
      {
        type: BLIND_TYPE.HoneycombBlind,
        expectedClass: 'shade',
        expectedNameKey: 'shade',
        expectedPos: true,
        expectedTilt: false,
      },
      {
        type: BLIND_TYPE.ShangriLaBlind,
        expectedClass: 'blind',
        expectedNameKey: 'blind',
        expectedPos: true,
        expectedTilt: true,
      },
      {
        type: BLIND_TYPE.RollerShutter,
        expectedClass: 'shutter',
        expectedNameKey: 'shutter',
        expectedPos: true,
        expectedTilt: false,
      },
      {
        type: BLIND_TYPE.RollerGate,
        expectedClass: 'gate',
        expectedNameKey: 'gate',
        expectedPos: true,
        expectedTilt: false,
      },
      {
        type: BLIND_TYPE.Awning,
        expectedClass: 'awning',
        expectedNameKey: 'awning',
        expectedPos: true,
        expectedTilt: false,
      },
      {
        type: BLIND_TYPE.DayNightBlind,
        expectedClass: 'blind',
        expectedNameKey: 'blind',
        expectedPos: true,
        expectedTilt: true,
      },
      {
        type: BLIND_TYPE.DimmingBlind,
        expectedClass: 'blind',
        expectedNameKey: 'blind',
        expectedPos: true,
        expectedTilt: true,
      },
      {
        type: BLIND_TYPE.RollerTiltMotor,
        expectedClass: 'blind',
        expectedNameKey: 'blind',
        expectedPos: true,
        expectedTilt: true,
      },
      {
        type: BLIND_TYPE.VerticalBlindLeft,
        expectedClass: 'blind',
        expectedNameKey: 'blind',
        expectedPos: true,
        expectedTilt: true,
      },
      {
        type: BLIND_TYPE.WoodShutter,
        expectedClass: 'blind',
        expectedNameKey: 'blind',
        expectedPos: false,
        expectedTilt: true,
      },
      {
        type: BLIND_TYPE.DualShade,
        expectedClass: 'blind',
        expectedNameKey: 'blind',
        expectedPos: true,
        expectedTilt: true,
      },
      {
        type: BLIND_TYPE.VerticalBlind,
        expectedClass: 'blind',
        expectedNameKey: 'blind',
        expectedPos: true,
        expectedTilt: true,
      },
      {
        type: BLIND_TYPE.VerticalBlindRight,
        expectedClass: 'blind',
        expectedNameKey: 'blind',
        expectedPos: true,
        expectedTilt: true,
      },
      {
        type: BLIND_TYPE.Switch,
        expectedClass: 'shutter',
        expectedNameKey: 'shutter',
        expectedPos: true,
        expectedTilt: false,
      },
    ];

    for (const c of singleCases) {
      const rec = createBlindRecord('02005e0000100099', MOTION_DEVICE_TYPE.BlindRf);
      applyBlindData(
        rec,
        {
          type: c.type,
          operation: MOTION_OPERATION.Stop,
          currentPosition: 50,
          currentAngle: 90,
          wirelessMode: 1,
        },
        NOW,
      );
      const dev = toNativeDevice(rec);
      const primary = must(dev.capabilities[0]);
      expect(primary.kind).toBe('cover');
      expect(primary.meta.deviceClass).toBe(c.expectedClass);
      expect(primary.meta.nameKey).toBe(c.expectedNameKey);
      expect(HouseNameKey.safeParse(primary.meta.nameKey).success).toBe(true);
      expect(primary.meta.haDomain).toBeUndefined();
      expect(primary.meta.supportsPosition).toBe(c.expectedPos);
      expect(primary.meta.supportsTilt).toBe(c.expectedTilt);
    }

    // WoodShutter (22) with currentAngle: refuses position, reads/writes tilt via currentAngle/targetAngle.
    const angleShutter = createBlindRecord('02005e0000100022', MOTION_DEVICE_TYPE.BlindRf);
    applyBlindData(angleShutter, { type: BLIND_TYPE.WoodShutter, currentAngle: 180, wirelessMode: 1 }, NOW);
    expect(capabilityStatesOf(angleShutter, false).get(CAP_COVER)).toMatchObject({
      tilt: 0,
      coverState: 'closed',
    });
    expect(capabilityStatesOf(angleShutter, false).get(CAP_COVER)?.position).toBeUndefined();
    expect(planBlindAction(angleShutter, CAP_COVER, { kind: 'set_cover', position: 50 })).toEqual({
      ok: false,
      errorCode: 'unsupported',
    });
    expect(planBlindAction(angleShutter, CAP_COVER, { kind: 'set_cover', tilt: 50 })).toEqual({
      ok: true,
      data: { targetAngle: 90 },
      isStop: false,
    });

    // WoodShutter (22) reporting currentPosition: drives tilt through currentPosition/targetPosition.
    const posShutter = createBlindRecord('02005e0000100023', MOTION_DEVICE_TYPE.BlindRf);
    applyBlindData(posShutter, { type: BLIND_TYPE.WoodShutter, currentPosition: 30, wirelessMode: 1 }, NOW);
    expect(capabilityStatesOf(posShutter, false).get(CAP_COVER)).toMatchObject({
      tilt: 70,
      coverState: 'open',
    });
    expect(capabilityStatesOf(posShutter, false).get(CAP_COVER)?.position).toBeUndefined();
    expect(planBlindAction(posShutter, CAP_COVER, { kind: 'set_cover', tilt: 25 })).toEqual({
      ok: true,
      data: { targetPosition: 75 },
      isStop: false,
    });
    expect(planBlindAction(posShutter, CAP_COVER, { kind: 'set_cover', position: 50 })).toEqual({
      ok: false,
      errorCode: 'unsupported',
    });

    // TriangleBlind (57):
    // - Bottom close & bottom position require top closed (0); bottom open is ALWAYS allowed.
    // - Top open & top position require bottom open (100); top close is ALWAYS allowed.
    // - Stop is ALWAYS allowed on both rails.
    // Specifically test top open (100) + bottom closed (0) so it never deadlocks!
    const triangle = createBlindRecord('02005e0000100057', MOTION_DEVICE_TYPE.BlindRf);
    applyBlindData(
      triangle,
      {
        type: BLIND_TYPE.TriangleBlind,
        currentPosition_T: 0, // Whombat 100 (top open)
        currentPosition_B: 100, // Whombat 0 (bottom closed)
        wirelessMode: 1,
      },
      NOW,
    );
    expect(toNativeDevice(triangle).capabilities.map((c) => c.key)).toEqual([
      CAP_COVER_TOP,
      CAP_COVER_BOTTOM,
    ]);
    // With top open (100) + bottom closed (0):
    // Bottom open and top close are ALLOWED (unblock the blind); bottom close/pos and top open/pos are REFUSED.
    expect(planBlindAction(triangle, CAP_COVER_BOTTOM, { kind: 'set_cover', command: 'open' }).ok).toBe(true);
    expect(planBlindAction(triangle, CAP_COVER_TOP, { kind: 'set_cover', command: 'close' }).ok).toBe(true);
    expect(planBlindAction(triangle, CAP_COVER_BOTTOM, { kind: 'set_cover', command: 'close' })).toEqual({
      ok: false,
      errorCode: 'out_of_range',
    });
    expect(planBlindAction(triangle, CAP_COVER_BOTTOM, { kind: 'set_cover', position: 90 })).toEqual({
      ok: false,
      errorCode: 'out_of_range',
    });
    expect(planBlindAction(triangle, CAP_COVER_TOP, { kind: 'set_cover', command: 'open' })).toEqual({
      ok: false,
      errorCode: 'out_of_range',
    });
    expect(planBlindAction(triangle, CAP_COVER_TOP, { kind: 'set_cover', position: 50 })).toEqual({
      ok: false,
      errorCode: 'out_of_range',
    });
    // Stop is always allowed regardless of rail positions.
    expect(planBlindAction(triangle, CAP_COVER_TOP, { kind: 'set_cover', command: 'stop' }).ok).toBe(true);
    expect(planBlindAction(triangle, CAP_COVER_BOTTOM, { kind: 'set_cover', command: 'stop' }).ok).toBe(true);

    // Top closed (gw 100 -> Whombat 0): bottom close & position allowed; top open/position still blocked while bottom != 100.
    applyBlindData(triangle, { currentPosition_T: 100, currentPosition_B: 50 }, NOW);
    expect(planBlindAction(triangle, CAP_COVER_BOTTOM, { kind: 'set_cover', command: 'close' }).ok).toBe(
      true,
    );
    expect(planBlindAction(triangle, CAP_COVER_BOTTOM, { kind: 'set_cover', position: 100 }).ok).toBe(true);
    expect(planBlindAction(triangle, CAP_COVER_TOP, { kind: 'set_cover', command: 'open' }).ok).toBe(false);
    expect(planBlindAction(triangle, CAP_COVER_TOP, { kind: 'set_cover', position: 50 }).ok).toBe(false);

    // Bottom open (gw 0 -> Whombat 100): top open & position allowed while bottom is parked and confirmed.
    applyBlindData(triangle, { currentPosition_T: 100, currentPosition_B: 0 }, NOW, { source: 'report' });
    expect(planBlindAction(triangle, CAP_COVER_TOP, { kind: 'set_cover', command: 'open' }).ok).toBe(true);
    expect(planBlindAction(triangle, CAP_COVER_TOP, { kind: 'set_cover', position: 60 }).ok).toBe(true);

    // While bottom is moving away from open (cached positionBottom still 100!), top open & position MUST be refused!
    triangle.travelBottom = {
      direction: 'closing',
      startPosition: 100,
      targetPosition: 30,
      untilMs: Date.parse(NOW) + 60_000,
    };
    expect(planBlindAction(triangle, CAP_COVER_TOP, { kind: 'set_cover', command: 'open' })).toEqual({
      ok: false,
      errorCode: 'out_of_range',
    });
    expect(planBlindAction(triangle, CAP_COVER_TOP, { kind: 'set_cover', position: 60 })).toEqual({
      ok: false,
      errorCode: 'out_of_range',
    });
    // Top close and bottom open remain allowed even while bottom moves.
    expect(planBlindAction(triangle, CAP_COVER_TOP, { kind: 'set_cover', command: 'close' }).ok).toBe(true);
    expect(planBlindAction(triangle, CAP_COVER_BOTTOM, { kind: 'set_cover', command: 'open' }).ok).toBe(true);

    // After Stop clears travelBottom, positionBottomUnconfirmed still blocks top open until a Report confirms bottom.
    triangle.travelBottom = null;
    triangle.positionBottomUnconfirmed = true;
    applyBlindData(triangle, { currentPosition_B: 0 }, NOW, { source: 'read' }); // cached read does NOT confirm!
    expect(planBlindAction(triangle, CAP_COVER_TOP, { kind: 'set_cover', command: 'open' })).toEqual({
      ok: false,
      errorCode: 'out_of_range',
    });
    applyBlindData(triangle, { currentPosition_B: 0 }, NOW, { source: 'report' }); // Report confirms!
    expect(planBlindAction(triangle, CAP_COVER_TOP, { kind: 'set_cover', command: 'open' }).ok).toBe(true);

    // Verify RollerGate's deviceClass causes Whombat's classifier to protect it as a door.
    const gate = createBlindRecord('02005e0000100007', MOTION_DEVICE_TYPE.BlindRf);
    applyBlindData(gate, { type: BLIND_TYPE.RollerGate, currentPosition: 100, wirelessMode: 1 }, NOW);
    expect(isGateBlind(gate)).toBe(true);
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

  it('handles wirelessMode 0 (uni-directional), 2 (mechanical limits), 3 (Wi-Fi), and 4 (positions valid only when currentState >= 3)', () => {
    // Mode 0: uni-directional => no position or tilt.
    const uni = createBlindRecord('02005e0000100008', MOTION_DEVICE_TYPE.BlindRf);
    applyBlindData(
      uni,
      {
        type: BLIND_TYPE.RollerBlind,
        operation: MOTION_OPERATION.OpenUp,
        currentPosition: 20,
        wirelessMode: WIRELESS_MODE.UniDirectional,
      },
      NOW,
    );
    const uniCover = must(toNativeDevice(uni).capabilities[0]);
    expect(uniCover.meta.supportsPosition).toBe(false);
    expect(uniCover.meta.supportsTilt).toBe(false);
    expect(capabilityStatesOf(uni, false).get(CAP_COVER)?.position).toBeUndefined();
    expect(capabilityStatesOf(uni, false).get(CAP_COVER)?.coverState).toBe('open');
    expect(planBlindAction(uni, CAP_COVER, { kind: 'set_cover', position: 50 })).toEqual({
      ok: false,
      errorCode: 'unsupported',
    });

    // Mode 2: mechanical limits => no position or tilt even on a venetian blind.
    const mech = createBlindRecord('02005e0000100020', MOTION_DEVICE_TYPE.BlindRf);
    applyBlindData(
      mech,
      {
        type: BLIND_TYPE.VenetianBlind,
        operation: MOTION_OPERATION.CloseDown,
        currentPosition: 40,
        currentAngle: 90,
        wirelessMode: WIRELESS_MODE.BiDirectionalMechanicalLimits,
      },
      NOW,
    );
    const mechCover = must(toNativeDevice(mech).capabilities[0]);
    expect(mechCover.meta.supportsPosition).toBe(false);
    expect(mechCover.meta.supportsTilt).toBe(false);
    expect(capabilityStatesOf(mech, false).get(CAP_COVER)?.position).toBeUndefined();
    expect(capabilityStatesOf(mech, false).get(CAP_COVER)?.tilt).toBeUndefined();
    expect(capabilityStatesOf(mech, false).get(CAP_COVER)?.coverState).toBe('closed');
    expect(planBlindAction(mech, CAP_COVER, { kind: 'set_cover', position: 50 })).toEqual({
      ok: false,
      errorCode: 'unsupported',
    });
    expect(planBlindAction(mech, CAP_COVER, { kind: 'set_cover', tilt: 50 })).toEqual({
      ok: false,
      errorCode: 'unsupported',
    });
    expect(planBlindAction(mech, CAP_COVER, { kind: 'set_cover', command: 'open' }).ok).toBe(true);

    // Mode 3: Wi-Fi motor => position supported.
    const wifi = createBlindRecord('02005e000010000a', MOTION_DEVICE_TYPE.WifiTubularBlind);
    applyBlindData(
      wifi,
      { type: BLIND_TYPE.RollerBlind, currentPosition: 25, wirelessMode: WIRELESS_MODE.WiFi },
      NOW,
    );
    expect(must(toNativeDevice(wifi).capabilities[0]).meta.supportsPosition).toBe(true);
    expect(capabilityStatesOf(wifi, false).get(CAP_COVER)?.position).toBe(75);

    // Mode 4: position ignored while currentState < 3, enabled once currentState >= 3.
    const mode4 = createBlindRecord('02005e000010000b', MOTION_DEVICE_TYPE.BlindRf);
    applyBlindData(
      mode4,
      {
        type: BLIND_TYPE.RollerBlind,
        currentPosition: 40,
        currentState: 2,
        wirelessMode: WIRELESS_MODE.BiDirectionalWithLimitState,
      },
      NOW,
    );
    expect(must(toNativeDevice(mode4).capabilities[0]).meta.supportsPosition).toBe(false);
    expect(capabilityStatesOf(mode4, false).get(CAP_COVER)?.position).toBeUndefined();
    expect(planBlindAction(mode4, CAP_COVER, { kind: 'set_cover', position: 50 })).toEqual({
      ok: false,
      errorCode: 'unsupported',
    });

    applyBlindData(
      mode4,
      {
        type: BLIND_TYPE.RollerBlind,
        currentPosition: 40,
        currentState: 3,
        wirelessMode: WIRELESS_MODE.BiDirectionalWithLimitState,
      },
      '2026-01-15T12:01:00.000Z',
    );
    expect(must(toNativeDevice(mode4).capabilities[0]).meta.supportsPosition).toBe(true);
    expect(capabilityStatesOf(mode4, false).get(CAP_COVER)?.position).toBe(60);
    expect(planBlindAction(mode4, CAP_COVER, { kind: 'set_cover', position: 50 }).ok).toBe(true);
  });

  it('validates action errors and keeps lastChanged stable on unchanged polls', () => {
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

  it('preserves opening/closing travel across cached reads and clears it on Report, target arrival, or timeout', () => {
    const rec = createBlindRecord('02005e0000100030', MOTION_DEVICE_TYPE.BlindRf);
    const t0 = Date.parse(NOW);
    applyBlindData(rec, { type: BLIND_TYPE.RollerBlind, currentPosition: 30, wirelessMode: 1 }, NOW, {
      source: 'read',
      nowMs: t0,
    });
    rec.coverState = 'closing';
    rec.travel = { direction: 'closing', startPosition: 70, targetPosition: 20, untilMs: t0 + 60_000 };

    // Cached ReadDevice returning the old position (30 => 70) must NOT overwrite `closing`.
    applyBlindData(
      rec,
      { currentPosition: 30, operation: MOTION_OPERATION.Stop },
      '2026-01-15T12:00:02.000Z',
      {
        source: 'read',
        nowMs: t0 + 2_000,
      },
    );
    expect(rec.coverState).toBe('closing');
    expect(rec.travel).not.toBeNull();

    // Multicast Report settles the state immediately and clears travel.
    applyBlindData(
      rec,
      { currentPosition: 80, operation: MOTION_OPERATION.Stop },
      '2026-01-15T12:00:08.000Z',
      {
        source: 'report',
        nowMs: t0 + 8_000,
      },
    );
    expect(rec.coverState).toBe('open');
    expect(rec.position).toBe(20);
    expect(rec.travel).toBeNull();

    // Uni-directional blind (no position) settles travel cleanly to 'open' on timeout rather than 'unknown'.
    const uni = createBlindRecord('02005e0000100031', MOTION_DEVICE_TYPE.BlindRf);
    applyBlindData(uni, { type: BLIND_TYPE.RollerBlind, wirelessMode: WIRELESS_MODE.UniDirectional }, NOW);
    uni.coverState = 'opening';
    uni.travel = { direction: 'opening', startPosition: null, targetPosition: 100, untilMs: t0 + 60_000 };
    expect(settleBlindTravel(uni, CAP_COVER, '2026-01-15T12:01:00.000Z')).toBe(true);
    expect(uni.coverState).toBe('open');
    expect(uni.travel).toBeNull();
  });
});
