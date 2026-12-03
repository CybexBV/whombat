import { classifyCapability } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import {
  mapCentralSceneKey,
  mapZwaveNode,
  percentToZwaveLevel,
  ZWAVE_BARRIER_STATE,
  ZWAVE_CC,
  ZWAVE_COLOR_COMPONENT,
  ZWAVE_DOOR_LOCK_MODE,
  type ZwaveNodeSnapshot,
  zwaveLevelToPercent,
} from './mapper.js';

const TS = Date.UTC(2026, 0, 15, 12, 0, 0);

function must<T>(value: T | undefined, label = 'value'): T {
  if (value === undefined) throw new Error(`Expected ${label} to be defined`);
  return value;
}

describe('zwave Command Class mapper', () => {
  it('maps Binary Switch smart plugs as outlets and plain relays as unclassified switches', () => {
    const plug: ZwaveNodeSnapshot = {
      id: 4,
      name: 'Coffee Plug',
      location: 'Kitchen',
      manufacturer: 'Fibaro',
      model: 'FGWP102 Wall Plug',
      status: 'alive',
      deviceClass: { genericKey: 0x10, specificKey: 0x01 },
      values: [
        {
          commandClass: ZWAVE_CC.BinarySwitch,
          endpoint: 0,
          property: 'currentValue',
          value: true,
          timestamp: TS,
        },
        {
          commandClass: ZWAVE_CC.BinarySwitch,
          endpoint: 0,
          property: 'targetValue',
          value: true,
          timestamp: TS,
        },
        {
          commandClass: ZWAVE_CC.Meter,
          endpoint: 0,
          property: 'value',
          propertyKey: 66049,
          value: 420,
          metadata: { unit: 'W', label: 'Electric Consumed [W]', ccSpecific: { meterType: 1, scale: 2 } },
          timestamp: TS,
        },
        {
          commandClass: ZWAVE_CC.Meter,
          endpoint: 0,
          property: 'value',
          propertyKey: 65537,
          value: 12.4,
          metadata: { unit: 'kWh', label: 'Electric Consumed [kWh]', ccSpecific: { meterType: 1, scale: 0 } },
          timestamp: TS,
        },
        {
          commandClass: ZWAVE_CC.Meter,
          endpoint: 0,
          property: 'value',
          propertyKey: 66561,
          value: 230.2,
          metadata: { unit: 'V', label: 'Electric Consumed [V]', ccSpecific: { meterType: 1, scale: 4 } },
          timestamp: TS,
        },
      ],
    };

    const res = mapZwaveNode(plug);
    expect(res.device.key).toBe('node:4');
    expect(res.device.suggestedRoom).toBe('Kitchen');

    const sw = must(
      res.device.capabilities.find((c) => c.kind === 'switch'),
      'switch',
    );
    expect(sw.key).toBe('node:4:cc37:ep0:currentValue');
    expect(sw.meta.deviceClass).toBe('outlet');
    expect(res.states.get(sw.key)?.on).toBe(true);

    // Server classification: outlet is everyday (`see`/`use`).
    const swCls = classifyCapability({
      kind: sw.kind,
      engine: 'native',
      placement: 'room',
      deviceClass: 'everyday',
      ownerSetClass: false,
      entityDeviceClass: sw.meta.deviceClass,
      name: sw.name,
      readOnly: sw.readOnly,
    });
    expect(swCls.seenWith).toBe('see');
    expect(swCls.actedWith).toBe('use');

    // Meter power & energy have matter: true; voltage is under More detail (matter: false).
    const power = must(
      res.device.capabilities.find((c) => c.kind === 'energy' && c.meta.deviceClass === 'power'),
      'power',
    );
    const energy = must(
      res.device.capabilities.find((c) => c.kind === 'energy' && c.meta.deviceClass === 'energy'),
      'energy',
    );
    const voltage = must(
      res.device.capabilities.find((c) => c.kind === 'sensor' && c.meta.deviceClass === 'voltage'),
      'voltage',
    );
    expect(power.meta.matter).toBe(true);
    expect(res.states.get(power.key)).toMatchObject({ powerW: 420, direction: 'import', unit: 'W' });
    expect(energy.meta.matter).toBe(true);
    expect(res.states.get(energy.key)).toMatchObject({ energyKwh: 12.4, unit: 'kWh' });
    expect(voltage.meta.matter).toBe(false);

    // Plain relay without plug label stays unclassified (owner-only until marked, or door if named Poort).
    const relay = mapZwaveNode({
      id: 5,
      name: 'Relay',
      model: 'ZEN51 Dry Contact Relay',
      status: 'alive',
      deviceClass: { genericKey: 0x10, specificKey: 0x01 },
      values: [{ commandClass: ZWAVE_CC.BinarySwitch, endpoint: 0, property: 'currentValue', value: false }],
    });
    const relayCap = must(relay.device.capabilities[0], 'relayCap');
    expect(relayCap.kind).toBe('switch');
    expect(relayCap.meta.deviceClass).toBeNull();
    const relayCls = classifyCapability({
      kind: relayCap.kind,
      engine: 'native',
      placement: 'room',
      deviceClass: 'everyday',
      ownerSetClass: false,
      entityDeviceClass: relayCap.meta.deviceClass,
      name: 'Poort',
      readOnly: false,
    });
    expect(relayCls.seenWith).toBe('doors');
    expect(relayCls.actedWith).toBe('doors');
  });

  it('maps Multilevel Switch dimmer + Color Switch RGBW light into one light capability', () => {
    const bulb: ZwaveNodeSnapshot = {
      id: 6,
      name: 'Living Lamp',
      status: 'alive',
      deviceClass: { genericKey: 0x11, specificKey: 0x02 },
      values: [
        // Also includes Binary Switch on ep 0 — must not create a duplicate switch capability.
        { commandClass: ZWAVE_CC.BinarySwitch, endpoint: 0, property: 'currentValue', value: true },
        {
          commandClass: ZWAVE_CC.MultilevelSwitch,
          endpoint: 0,
          property: 'currentValue',
          value: 50,
          timestamp: TS,
        },
        { commandClass: ZWAVE_CC.MultilevelSwitch, endpoint: 0, property: 'targetValue', value: 50 },
        {
          commandClass: ZWAVE_CC.ColorSwitch,
          endpoint: 0,
          property: 'supportedColorComponents',
          value: [
            ZWAVE_COLOR_COMPONENT.WarmWhite,
            ZWAVE_COLOR_COMPONENT.ColdWhite,
            ZWAVE_COLOR_COMPONENT.Red,
            ZWAVE_COLOR_COMPONENT.Green,
            ZWAVE_COLOR_COMPONENT.Blue,
          ],
        },
        {
          commandClass: ZWAVE_CC.ColorSwitch,
          endpoint: 0,
          property: 'currentColor',
          value: {
            [ZWAVE_COLOR_COMPONENT.WarmWhite]: 128,
            [ZWAVE_COLOR_COMPONENT.ColdWhite]: 128,
            [ZWAVE_COLOR_COMPONENT.Red]: 255,
            [ZWAVE_COLOR_COMPONENT.Green]: 120,
            [ZWAVE_COLOR_COMPONENT.Blue]: 10,
          },
        },
      ],
    };

    const res = mapZwaveNode(bulb);
    expect(res.device.capabilities).toHaveLength(1);
    const light = must(res.device.capabilities[0], 'light');
    expect(light.key).toBe('node:6:cc38:ep0:currentValue');
    expect(light.kind).toBe('light');
    expect(light.meta).toMatchObject({
      supportsBrightness: true,
      supportsColor: true,
      supportsColorTemp: true,
      minColorTempK: 2700,
      maxColorTempK: 6500,
    });
    expect(res.states.get(light.key)).toMatchObject({
      available: true,
      on: true,
      brightness: zwaveLevelToPercent(50),
      rgb: [255, 120, 10],
      colorTempK: 4600,
    });
  });

  it('maps Window Covering and Multilevel Switch covers with 100 = open and 0 = closed', () => {
    expect(zwaveLevelToPercent(0)).toBe(0);
    expect(zwaveLevelToPercent(99)).toBe(100);
    expect(percentToZwaveLevel(0)).toBe(0);
    expect(percentToZwaveLevel(100)).toBe(99);

    const wc = mapZwaveNode({
      id: 7,
      name: 'Bedroom Blind',
      status: 'alive',
      deviceClass: { genericKey: 0x09, specificKey: 0x01 },
      values: [
        {
          commandClass: ZWAVE_CC.WindowCovering,
          endpoint: 0,
          property: 'supportedParameters',
          value: [13, 23],
        },
        {
          commandClass: ZWAVE_CC.WindowCovering,
          endpoint: 0,
          property: 'currentValue',
          propertyKey: 13,
          value: 99,
        },
        {
          commandClass: ZWAVE_CC.WindowCovering,
          endpoint: 0,
          property: 'currentValue',
          propertyKey: 23,
          value: 50,
        },
      ],
    });
    const blind = must(wc.device.capabilities[0], 'blind');
    expect(blind.key).toBe('node:7:cc106:ep0:currentValue:13');
    expect(blind.kind).toBe('cover');
    expect(blind.meta).toMatchObject({
      deviceClass: 'blind',
      supportsPosition: true,
      supportsTilt: true,
      supportsStop: true,
    });
    expect(wc.states.get(blind.key)).toMatchObject({
      coverState: 'open',
      position: 100,
      tilt: 51,
    });

    const mlCover = mapZwaveNode({
      id: 8,
      name: 'Roller Shutter',
      status: 'alive',
      deviceClass: { genericKey: 0x11, specificKey: 0x05 },
      values: [
        { commandClass: ZWAVE_CC.MultilevelSwitch, endpoint: 0, property: 'currentValue', value: 0 },
        { commandClass: ZWAVE_CC.MultilevelSwitch, endpoint: 0, property: 'targetValue', value: 0 },
      ],
    });
    const shutter = must(mlCover.device.capabilities[0], 'shutter');
    expect(shutter.kind).toBe('cover');
    expect(shutter.meta.deviceClass).toBe('blind');
    expect(mlCover.states.get(shutter.key)).toMatchObject({ coverState: 'closed', position: 0 });
  });

  it('maps Thermostat Mode, Operating State, Setpoint, and Air temperature into HA-aligned climate', () => {
    const trv = mapZwaveNode({
      id: 9,
      name: 'Living Radiator',
      status: 'asleep',
      values: [
        {
          commandClass: ZWAVE_CC.ThermostatMode,
          endpoint: 0,
          property: 'supportedModes',
          value: [0, 1, 2, 10],
        },
        { commandClass: ZWAVE_CC.ThermostatMode, endpoint: 0, property: 'mode', value: 1 },
        { commandClass: ZWAVE_CC.ThermostatOperatingState, endpoint: 0, property: 'state', value: 1 },
        {
          commandClass: ZWAVE_CC.ThermostatSetpoint,
          endpoint: 0,
          property: 'setpoint',
          propertyKey: 1,
          value: 21.5,
          metadata: { unit: '°C', min: 8, max: 28 },
        },
        {
          commandClass: ZWAVE_CC.ThermostatSetpoint,
          endpoint: 0,
          property: 'setpoint',
          propertyKey: 2,
          value: 24,
          metadata: { unit: '°C', min: 15, max: 30 },
        },
        {
          commandClass: ZWAVE_CC.MultilevelSensor,
          endpoint: 0,
          property: 'Air temperature',
          value: 20.1,
          metadata: { unit: '°C', ccSpecific: { sensorType: 1 } },
        },
      ],
    });

    const climate = must(
      trv.device.capabilities.find((c) => c.kind === 'climate'),
      'climate',
    );
    expect(climate.key).toBe('node:9:cc64:ep0:mode');
    expect(climate.meta).toMatchObject({
      unit: '°C',
      min: 8,
      max: 28,
      step: 0.5,
      hvacModes: ['off', 'heat', 'cool', 'heat_cool'],
    });
    // Sleeping battery TRV stays available.
    expect(trv.states.get(climate.key)).toMatchObject({
      available: true,
      on: true,
      hvacMode: 'heat',
      hvacAction: 'heating',
      temperature: 20.1,
      targetTemp: 21.5,
    });
  });

  it('marks Door Lock and Barrier Operator so the server classifies both as doors', () => {
    const lockRes = mapZwaveNode({
      id: 10,
      name: 'Front Entrance',
      status: 'asleep',
      values: [
        {
          commandClass: ZWAVE_CC.DoorLock,
          endpoint: 0,
          property: 'currentMode',
          value: ZWAVE_DOOR_LOCK_MODE.Secured,
        },
        { commandClass: ZWAVE_CC.DoorLock, endpoint: 0, property: 'doorStatus', value: 'closed' },
        { commandClass: ZWAVE_CC.Battery, endpoint: 0, property: 'level', value: 85 },
      ],
    });
    const lockCap = must(
      lockRes.device.capabilities.find((c) => c.kind === 'lock'),
      'lock',
    );
    expect(lockCap.key).toBe('node:10:cc98:ep0:currentMode');
    expect(lockCap.meta.doorKind).toBe('lock');
    expect(lockRes.states.get(lockCap.key)).toMatchObject({ available: true, lockState: 'locked' });

    const lockCls = classifyCapability({
      kind: lockCap.kind,
      engine: 'native',
      placement: 'room',
      deviceClass: 'everyday',
      ownerSetClass: false,
      entityDeviceClass: lockCap.meta.deviceClass,
      name: lockCap.name,
      readOnly: lockCap.readOnly,
      needsCode: lockCap.meta.needsCode,
    });
    expect(lockCls.seenWith).toBe('doors');
    expect(lockCls.actedWith).toBe('doors');
    expect(lockCls.doorKind).toBe('lock');

    const contactCap = must(
      lockRes.device.capabilities.find((c) => c.kind === 'binary'),
      'contact',
    );
    expect(contactCap.meta).toMatchObject({ deviceClass: 'door', isContact: true });
    expect(lockRes.states.get(contactCap.key)).toMatchObject({ on: false, contactOpen: false });

    const barrierRes = mapZwaveNode({
      id: 11,
      name: 'Driveway Opener',
      status: 'alive',
      values: [
        {
          commandClass: ZWAVE_CC.BarrierOperator,
          endpoint: 0,
          property: 'currentState',
          value: ZWAVE_BARRIER_STATE.Closed,
        },
        {
          commandClass: ZWAVE_CC.BarrierOperator,
          endpoint: 0,
          property: 'targetState',
          value: ZWAVE_BARRIER_STATE.Closed,
        },
      ],
    });
    const barrierCap = must(barrierRes.device.capabilities[0], 'barrier');
    expect(barrierCap.key).toBe('node:11:cc102:ep0:currentState');
    expect(barrierCap.kind).toBe('cover');
    expect(barrierCap.meta).toMatchObject({ deviceClass: 'garage', doorKind: 'cover', supportsStop: false });
    expect(barrierRes.states.get(barrierCap.key)).toMatchObject({ coverState: 'closed', position: 0 });

    const barrierCls = classifyCapability({
      kind: barrierCap.kind,
      engine: 'native',
      placement: 'room',
      deviceClass: 'everyday',
      ownerSetClass: false,
      entityDeviceClass: barrierCap.meta.deviceClass,
      name: barrierCap.name,
      readOnly: barrierCap.readOnly,
    });
    expect(barrierCls.seenWith).toBe('doors');
    expect(barrierCls.actedWith).toBe('doors');
    expect(barrierCls.doorKind).toBe('cover');
  });

  it('names Entry Control covers garage door, gate or door (not cover) and marks them as doors', () => {
    const cases = [
      { specificKey: 0x07, nameKey: 'garage_door', name: 'Garage door', deviceClass: 'garage' },
      { specificKey: 0x06, nameKey: 'gate', name: 'Gate', deviceClass: 'gate' },
      { specificKey: 0x05, nameKey: 'door', name: 'Door', deviceClass: 'door' },
    ];
    for (const c of cases) {
      for (const cc of [ZWAVE_CC.MultilevelSwitch, ZWAVE_CC.WindowCovering]) {
        const values: ZwaveNodeSnapshot['values'] =
          cc === ZWAVE_CC.WindowCovering
            ? [
                { commandClass: cc, endpoint: 0, property: 'supportedParameters', value: [13] },
                { commandClass: cc, endpoint: 0, property: 'currentValue', propertyKey: 13, value: 0 },
              ]
            : [{ commandClass: cc, endpoint: 0, property: 'currentValue', value: 0 }];
        const res = mapZwaveNode({
          id: 30,
          status: 'alive',
          deviceClass: { genericKey: 0x40, specificKey: c.specificKey },
          values,
        });
        const cap = must(
          res.device.capabilities.find((x) => x.kind === 'cover'),
          'cover',
        );
        expect(cap.name).toBe(c.name);
        expect(cap.meta).toMatchObject({ nameKey: c.nameKey, deviceClass: c.deviceClass, doorKind: 'cover' });
        expect(res.bindings.get(cap.key)).toMatchObject({ isDoor: true });
      }
    }

    // A roller blind stays a plain cover.
    const blind = mapZwaveNode({
      id: 31,
      status: 'alive',
      deviceClass: { genericKey: 0x11, specificKey: 0x05 },
      values: [{ commandClass: ZWAVE_CC.MultilevelSwitch, endpoint: 0, property: 'currentValue', value: 0 }],
    });
    const blindCap = must(
      blind.device.capabilities.find((x) => x.kind === 'cover'),
      'blind',
    );
    expect(blindCap.meta.nameKey).toBe('cover');
    expect(blindCap.meta.doorKind).toBeUndefined();
    expect(blind.bindings.get(blindCap.key)).toMatchObject({ isDoor: false });
  });

  it('maps Binary Sensor, Notification, Multilevel Sensor, Central Scene, Battery, and caps matter readings at 4', () => {
    const multi = mapZwaveNode({
      id: 12,
      name: 'Hall MultiSensor',
      status: 'asleep',
      values: [
        {
          commandClass: ZWAVE_CC.Notification,
          endpoint: 0,
          property: 'Access Control',
          propertyKey: 'Door state',
          value: 22,
        },
        {
          commandClass: ZWAVE_CC.Notification,
          endpoint: 0,
          property: 'Home Security',
          propertyKey: 'Motion sensor status',
          value: 8,
        },
        {
          commandClass: ZWAVE_CC.Notification,
          endpoint: 0,
          property: 'Water Alarm',
          propertyKey: 'Sensor status',
          value: 2,
        },
        {
          commandClass: ZWAVE_CC.Notification,
          endpoint: 0,
          property: 'Smoke Alarm',
          propertyKey: 'Sensor status',
          value: 0,
        },
        {
          commandClass: ZWAVE_CC.Notification,
          endpoint: 0,
          property: 'Home Security',
          propertyKey: 'Cover status',
          value: 3,
        },
        {
          commandClass: ZWAVE_CC.MultilevelSensor,
          endpoint: 0,
          property: 'Air temperature',
          value: 21.4,
          metadata: { unit: '°C', ccSpecific: { sensorType: 1 } },
        },
        {
          commandClass: ZWAVE_CC.MultilevelSensor,
          endpoint: 0,
          property: 'Humidity',
          value: 48,
          metadata: { unit: '%', ccSpecific: { sensorType: 5 } },
        },
        { commandClass: ZWAVE_CC.Battery, endpoint: 0, property: 'level', value: 76 },
        { commandClass: ZWAVE_CC.Battery, endpoint: 0, property: 'rechargeOrReplace', value: 0 },
        {
          commandClass: ZWAVE_CC.CentralScene,
          endpoint: 0,
          property: 'scene',
          propertyKey: '001',
          value: undefined,
        },
      ],
    });

    const door = must(
      multi.device.capabilities.find((c) => c.meta.deviceClass === 'door'),
      'door',
    );
    expect(multi.states.get(door.key)).toMatchObject({ on: true, contactOpen: true });

    const motion = must(
      multi.device.capabilities.find((c) => c.meta.deviceClass === 'motion'),
      'motion',
    );
    expect(multi.states.get(motion.key)?.on).toBe(true);

    const water = must(
      multi.device.capabilities.find((c) => c.meta.deviceClass === 'moisture'),
      'water',
    );
    expect(multi.states.get(water.key)?.on).toBe(true);

    const smoke = must(
      multi.device.capabilities.find((c) => c.meta.deviceClass === 'smoke'),
      'smoke',
    );
    expect(multi.states.get(smoke.key)?.on).toBe(false);

    const tamper = must(
      multi.device.capabilities.find((c) => c.meta.deviceClass === 'tamper'),
      'tamper',
    );
    expect(tamper.meta.matter).toBe(false);

    const scene = must(
      multi.device.capabilities.find((c) => c.kind === 'button'),
      'scene',
    );
    expect(scene.key).toBe('node:12:cc91:ep0:scene:001');
    expect(scene.readOnly).toBe(true);

    // At most 4 readings marked matter: true per device (safety sensors prioritized).
    const matterCount = multi.device.capabilities.filter((c) => c.meta.matter === true).length;
    expect(matterCount).toBe(4);
    expect(smoke.meta.matter).toBe(true);
    expect(water.meta.matter).toBe(true);
    expect(door.meta.matter).toBe(true);

    expect(mapCentralSceneKey(0)).toBe('pressed');
    expect(mapCentralSceneKey(2)).toBe('held');
    expect(mapCentralSceneKey(3)).toBe('double_pressed');
  });

  it('deduplicates root endpoint 0 on multi-endpoint switches and marks dead nodes unavailable', () => {
    const dual = mapZwaveNode({
      id: 15,
      name: 'Double Relay',
      status: 'dead',
      values: [
        { commandClass: ZWAVE_CC.BinarySwitch, endpoint: 0, property: 'currentValue', value: true },
        { commandClass: ZWAVE_CC.BinarySwitch, endpoint: 1, property: 'currentValue', value: true },
        { commandClass: ZWAVE_CC.BinarySwitch, endpoint: 2, property: 'currentValue', value: false },
      ],
    });
    expect(dual.device.capabilities.map((c) => c.key)).toEqual([
      'node:15:cc37:ep1:currentValue',
      'node:15:cc37:ep2:currentValue',
    ]);
    expect(dual.device.capabilities.map((c) => c.name)).toEqual(['Switch 1', 'Switch 2']);
    expect(dual.device.capabilities.map((c) => c.meta.nameKey)).toEqual(['relay', 'relay']);
    expect(dual.device.capabilities.map((c) => c.meta.nameNumber)).toEqual([1, 2]);
    expect(dual.device.capabilities.every((c) => c.meta.haDomain === undefined)).toBe(true);
    expect(dual.states.get('node:15:cc37:ep1:currentValue')?.available).toBe(false);
  });

  it('tags Whombat-given names with meta.nameKey and maps Configuration & Indicator device settings as owner-only haDomain', () => {
    const res = mapZwaveNode({
      id: 16,
      name: 'Hall Dimmer',
      status: 'alive',
      values: [
        { commandClass: ZWAVE_CC.MultilevelSwitch, endpoint: 0, property: 'currentValue', value: 50 },
        {
          commandClass: ZWAVE_CC.Meter,
          endpoint: 0,
          property: 'value',
          propertyKey: 66049,
          value: 42,
          metadata: { unit: 'W', ccSpecific: { meterType: 1, scale: 2 } },
        },
        { commandClass: ZWAVE_CC.Battery, endpoint: 0, property: 'level', value: 88 },
        {
          commandClass: ZWAVE_CC.CentralScene,
          endpoint: 0,
          property: 'scene',
          propertyKey: '002',
          value: undefined,
        },
        // Configuration CC: choice (select), numeric (number), boolean (input_boolean)
        {
          commandClass: ZWAVE_CC.Configuration,
          endpoint: 0,
          property: 1,
          value: 1,
          metadata: {
            type: 'number',
            label: 'LED indicator mode',
            writeable: true,
            states: { '0': 'Always off', '1': 'On when load is off', '2': 'On when load is on' },
          },
        },
        {
          commandClass: ZWAVE_CC.Configuration,
          endpoint: 0,
          property: 2,
          value: 30,
          metadata: {
            type: 'number',
            label: 'Auto-off timer',
            min: 0,
            max: 3600,
            unit: 's',
            writeable: true,
          },
        },
        {
          commandClass: ZWAVE_CC.Configuration,
          endpoint: 0,
          property: 3,
          value: true,
          metadata: {
            type: 'boolean',
            label: 'Local button lock',
            writeable: true,
          },
        },
        // Indicator CC: LED brightness (number) + LED toggle (input_boolean)
        {
          commandClass: ZWAVE_CC.Indicator,
          endpoint: 0,
          property: 80,
          propertyKey: 1,
          value: 60,
          metadata: { type: 'number', label: 'Status LED brightness', min: 0, max: 99, writeable: true },
        },
        {
          commandClass: ZWAVE_CC.Indicator,
          endpoint: 0,
          property: 80,
          propertyKey: 2,
          value: false,
          metadata: { type: 'boolean', label: 'Status LED enabled', writeable: true },
        },
      ],
    });

    // Whombat-given names carry meta.nameKey (and nameNumber where numbered) and NO haDomain.
    const light = must(
      res.device.capabilities.find((c) => c.kind === 'light'),
      'light',
    );
    expect(light.meta.nameKey).toBe('light');
    expect(light.meta.haDomain).toBeUndefined();

    const power = must(
      res.device.capabilities.find((c) => c.kind === 'energy'),
      'power',
    );
    expect(power.meta.nameKey).toBe('power');

    const battery = must(
      res.device.capabilities.find((c) => c.meta.deviceClass === 'battery'),
      'battery',
    );
    expect(battery.meta.nameKey).toBe('battery');

    const btn = must(
      res.device.capabilities.find((c) => c.key === 'node:16:cc91:ep0:scene:002'),
      'central scene',
    );
    expect(btn.meta.nameKey).toBe('button');
    expect(btn.meta.nameNumber).toBe(2);

    // Device settings keep device labels (no nameKey) and carry owner-only haDomain.
    const ledMode = must(
      res.device.capabilities.find((c) => c.key === 'node:16:cc112:ep0:1'),
      'ledMode',
    );
    expect(ledMode.name).toBe('LED indicator mode');
    expect(ledMode.meta.nameKey).toBeUndefined();
    expect(ledMode.meta.haDomain).toBe('select');
    expect(ledMode.meta.options).toEqual(['Always off', 'On when load is off', 'On when load is on']);
    expect(res.states.get(ledMode.key)?.value).toBe('On when load is off');

    const autoOff = must(
      res.device.capabilities.find((c) => c.key === 'node:16:cc112:ep0:2'),
      'autoOff',
    );
    expect(autoOff.meta.haDomain).toBe('number');
    expect(autoOff.meta.min).toBe(0);
    expect(autoOff.meta.max).toBe(3600);
    expect(res.states.get(autoOff.key)?.value).toBe(30);

    const btnLock = must(
      res.device.capabilities.find((c) => c.key === 'node:16:cc112:ep0:3'),
      'btnLock',
    );
    expect(btnLock.kind).toBe('switch');
    expect(btnLock.meta.haDomain).toBe('input_boolean');
    expect(res.states.get(btnLock.key)?.on).toBe(true);

    const indBright = must(
      res.device.capabilities.find((c) => c.key === 'node:16:cc135:ep0:80:1'),
      'indBright',
    );
    expect(indBright.meta.haDomain).toBe('number');
    expect(res.states.get(indBright.key)?.value).toBe(60);

    const indToggle = must(
      res.device.capabilities.find((c) => c.key === 'node:16:cc135:ep0:80:2'),
      'indToggle',
    );
    expect(indToggle.kind).toBe('switch');
    expect(indToggle.meta.haDomain).toBe('input_boolean');
    expect(res.states.get(indToggle.key)?.on).toBe(false);

    // Confirm server classifier classifies every device setting strictly as owner-only (never needsClass).
    for (const setting of [ledMode, autoOff, btnLock, indBright, indToggle]) {
      const cls = classifyCapability({
        kind: setting.kind,
        engine: 'native',
        placement: 'room',
        deviceClass: 'everyday',
        ownerSetClass: false,
        haDomain: setting.meta.haDomain,
        entityDeviceClass: setting.meta.deviceClass,
        name: setting.name,
        readOnly: setting.readOnly,
      });
      expect(cls.seenWith).toBe('owner');
      expect(cls.actedWith).toBe('owner');
      expect(cls.needsClass).toBe(false);
    }
  });
});
