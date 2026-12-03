import { classifyCapability, HOUSE_NAME_KEYS, inferDeviceClass } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import {
  access,
  Binary,
  Climate,
  Cover,
  type Definition,
  Enum,
  Fan,
  fromZigbee,
  Light,
  Lock,
  Numeric,
  Switch,
  toZigbee,
} from 'zigbee-herdsman-converters';
import {
  buildCapabilityState,
  buildCoordinatorDevice,
  buildZigbeeActionPayload,
  COORDINATOR_PAIRING_OPEN_KEY,
  hsToRgb,
  mapZigbeeDevice,
  xyToRgb,
} from './exposes.js';

const NOW_ISO = '2026-01-15T12:00:00.000Z';

function must<T>(value: T | undefined | null, label = 'value'): T {
  if (value === undefined || value === null) {
    throw new Error(`Expected ${label} to be defined`);
  }
  return value;
}

describe('zigbee exposes mapping', () => {
  it('maps a full-colour tunable light with brightness, Kelvin CT, and XY/HS colour', () => {
    const lightExpose = new Light().withBrightness().withColorTemp([153, 500]).withColor(['xy', 'hs']);
    const lqiExpose = new Numeric('linkquality', access.STATE).withUnit('lqi').withCategory('diagnostic');

    const mapped = mapZigbeeDevice({
      ieeeAddr: '0x00158D0001AA0001',
      name: 'Living Room Lamp',
      manufacturer: 'Example Lighting',
      model: 'EX-BULB-RGBCT',
      description: 'Color temperature and RGB bulb',
      exposes: [lightExpose, lqiExpose],
    });

    expect(mapped.device.key).toBe('0x00158d0001aa0001');
    const lightCap = must(
      mapped.device.capabilities.find((c) => c.kind === 'light'),
      'light capability',
    );
    expect(lightCap.key).toBe('state');
    expect(lightCap.readOnly).toBe(false);
    expect(lightCap.meta).toMatchObject({
      supportsBrightness: true,
      supportsColorTemp: true,
      supportsColor: true,
      minColorTempK: 2000,
      maxColorTempK: 6536,
      matter: true,
    });

    // Diagnostic linkquality stays under More detail
    const lqiCap = mapped.device.capabilities.find((c) => c.key === 'linkquality');
    expect(lqiCap?.meta.matter).toBe(false);

    const binding = must(mapped.bindings.get('state'), 'light binding');
    const state = buildCapabilityState(
      binding,
      {
        state: 'ON',
        brightness: 127,
        color_temp: 370,
        color: { x: 0.675, y: 0.322 },
      },
      { available: true, stale: false, lastChanged: NOW_ISO },
    );
    expect(state.on).toBe(true);
    expect(state.brightness).toBe(50);
    expect(state.colorTempK).toBe(2703);
    expect(state.rgb).toBeDefined();
    expect(state.rgb?.[0]).toBeGreaterThan(200);
    expect(state.rgb?.[2]).toBeLessThan(80);

    // HS colour converts cleanly as well
    const hsState = buildCapabilityState(
      binding,
      { state: 'ON', color: { hue: 120, saturation: 100 } },
      { available: true, stale: false, lastChanged: NOW_ISO },
    );
    expect(hsState.rgb).toEqual([0, 255, 0]);
    expect(hsToRgb(240, 100)).toEqual([0, 0, 255]);
    expect(xyToRgb(0.3127, 0.329)[0]).toBeGreaterThan(200);

    // Action payload translation
    const turnOn = buildZigbeeActionPayload(
      binding,
      { kind: 'turn_on', brightness: 75, colorTempK: 4000, rgb: [10, 20, 30] },
      {},
    );
    expect(turnOn).toEqual({
      ok: true,
      isDoorCommand: false,
      message: { state: 'ON', brightness: 191, color_temp: 250, color: { r: 10, g: 20, b: 30 } },
    });
  });

  it('marks explicit smart plugs as outlet and leaves generic relays unclassified', () => {
    const plugSwitch = new Switch().withState('state', true, 'On/off state');
    const power = new Numeric('power', access.STATE).withUnit('W');
    const energy = new Numeric('energy', access.STATE).withUnit('kWh');
    const voltage = new Numeric('voltage', access.STATE).withUnit('V');
    const current = new Numeric('current', access.STATE).withUnit('A');
    const lqi = new Numeric('linkquality', access.STATE).withUnit('lqi').withCategory('diagnostic');

    const plug = mapZigbeeDevice({
      ieeeAddr: '0x00158d0001aa0002',
      model: 'EX-PLUG-01',
      description: 'Smart plug with power monitoring',
      exposes: [plugSwitch, power, energy, voltage, current, lqi],
    });
    const swCap = plug.device.capabilities.find((c) => c.key === 'state');
    expect(swCap?.kind).toBe('switch');
    expect(swCap?.meta.deviceClass).toBe('outlet');

    const powerCap = plug.device.capabilities.find((c) => c.key === 'power');
    const energyCap = plug.device.capabilities.find((c) => c.key === 'energy');
    const voltageCap = plug.device.capabilities.find((c) => c.key === 'voltage');
    expect(powerCap?.kind).toBe('energy');
    expect(powerCap?.meta.matter).toBe(true);
    expect(energyCap?.kind).toBe('energy');
    expect(energyCap?.meta.matter).toBe(true);
    expect(voltageCap?.meta.matter).toBe(false);

    const powerState = buildCapabilityState(
      must(plug.bindings.get('power'), 'power binding'),
      { power: 420 },
      { available: true, stale: false, lastChanged: NOW_ISO },
    );
    expect(powerState.powerW).toBe(420);
    expect(powerState.direction).toBe('import');

    const energyState = buildCapabilityState(
      must(plug.bindings.get('energy'), 'energy binding'),
      { energy: 12.34 },
      { available: true, stale: false, lastChanged: NOW_ISO },
    );
    expect(energyState.energyKwh).toBe(12.34);

    // Generic relay module stays unclassified so the owner decides (Everyday or a door?)
    const relay = mapZigbeeDevice({
      ieeeAddr: '0x00158d0001aa0003',
      model: 'EX-RELAY-01',
      description: 'In-wall relay switch module',
      exposes: [new Switch().withState('state', true, 'On/off state')],
    });
    expect(relay.device.capabilities[0]?.meta.deviceClass).toBeNull();
  });

  it('preserves cover polarity (100 = open, 0 = closed) for both standard ZCL and coverInverted devices', async () => {
    const coverExpose = new Cover().withPosition().withTilt();
    const mapped = mapZigbeeDevice({
      ieeeAddr: '0x00158d0001aa0004',
      model: 'EX-BLIND-01',
      description: 'Roller blind motor',
      exposes: [coverExpose],
    });
    const cap = must(mapped.device.capabilities[0], 'cover capability');
    expect(cap.kind).toBe('cover');
    expect(cap.key).toBe('position');
    expect(cap.meta).toMatchObject({
      deviceClass: 'blind',
      supportsPosition: true,
      supportsTilt: true,
      supportsStop: true,
    });

    const binding = must(mapped.bindings.get('position'), 'cover binding');

    // 1. Standard ZCL cover (coverInverted = false): ZCL lift 0 means fully open -> Whombat position 100
    const stdDef = {
      zigbeeModel: ['EX-BLIND-STD'],
      model: 'EX-BLIND-STD',
      vendor: 'Example',
      description: 'Standard ZCL blind',
      fromZigbee: [fromZigbee.cover_position_tilt],
      toZigbee: [toZigbee.cover_position_tilt, toZigbee.cover_state],
      exposes: [coverExpose],
      version: '0.0.1',
    } as unknown as Definition;

    const stdMsg = {
      data: { currentPositionLiftPercentage: 0, currentPositionTiltPercentage: 25 },
      endpoint: { ID: 1 },
      device: { ieeeAddr: '0x00158d0001aa0004' },
      meta: {},
      groupID: 0,
      type: 'attributeReport',
      cluster: 'closuresWindowCovering',
      linkquality: 100,
    };
    const stdConverted = fromZigbee.cover_position_tilt.convert(
      stdDef,
      stdMsg as never,
      () => {},
      {},
      { state: {}, device: stdMsg.device as never, deviceExposesChanged: () => {} },
    ) as Record<string, unknown>;
    expect(stdConverted.position).toBe(100);
    expect(stdConverted.tilt).toBe(75);
    expect(stdConverted.state).toBe('OPEN');

    const stdState = buildCapabilityState(binding, stdConverted, {
      available: true,
      stale: false,
      lastChanged: NOW_ISO,
    });
    expect(stdState.position).toBe(100);
    expect(stdState.tilt).toBe(75);
    expect(stdState.coverState).toBe('open');

    // Sending position=100 (open) to standard ZCL cover sends percentageliftvalue=0
    const stdSent: Array<{ cmd: string; payload: Record<string, unknown> }> = [];
    const fakeEp = {
      ID: 1,
      command: async (_cluster: string, cmd: string, payload: Record<string, unknown>) => {
        stdSent.push({ cmd, payload });
      },
    };
    const stdActPayload = buildZigbeeActionPayload(binding, { kind: 'set_cover', position: 100 }, {});
    expect(stdActPayload).toEqual({ ok: true, isDoorCommand: false, message: { position: 100 } });
    await toZigbee.cover_position_tilt.convertSet?.(fakeEp as never, 'position', 100, {
      message: { position: 100 },
      device: stdMsg.device as never,
      mapped: stdDef,
      options: {},
      state: {},
      endpoint_name: undefined,
      publish: () => {},
      deviceExposesChanged: () => {},
    });
    expect(stdSent).toEqual([{ cmd: 'goToLiftPercentage', payload: { percentageliftvalue: 0 } }]);

    // 2. Inverted cover (meta.coverInverted = true): device reports 100 for open -> Whombat position 100
    const invDef = {
      ...stdDef,
      model: 'EX-BLIND-INV',
      meta: { coverInverted: true },
    } as unknown as Definition;
    const invMsg = {
      ...stdMsg,
      data: { currentPositionLiftPercentage: 100, currentPositionTiltPercentage: 0 },
    };
    const invConverted = fromZigbee.cover_position_tilt.convert(
      invDef,
      invMsg as never,
      () => {},
      {},
      { state: {}, device: invMsg.device as never, deviceExposesChanged: () => {} },
    ) as Record<string, unknown>;
    expect(invConverted.position).toBe(100);
    expect(invConverted.tilt).toBe(0);

    const invState = buildCapabilityState(binding, invConverted, {
      available: true,
      stale: false,
      lastChanged: NOW_ISO,
    });
    expect(invState.position).toBe(100);
    expect(invState.coverState).toBe('open');

    // Sending position=100 (open) to coverInverted=true device sends percentageliftvalue=100
    const invSent: Array<{ cmd: string; payload: Record<string, unknown> }> = [];
    const invEp = {
      ID: 1,
      command: async (_cluster: string, cmd: string, payload: Record<string, unknown>) => {
        invSent.push({ cmd, payload });
      },
    };
    await toZigbee.cover_position_tilt.convertSet?.(invEp as never, 'position', 100, {
      message: { position: 100 },
      device: invMsg.device as never,
      mapped: invDef,
      options: {},
      state: {},
      endpoint_name: undefined,
      publish: () => {},
      deviceExposesChanged: () => {},
    });
    expect(invSent).toEqual([{ cmd: 'goToLiftPercentage', payload: { percentageliftvalue: 100 } }]);
  });

  it('maps thermostats with setpoint range, modes, and HA-aligned hvacAction', () => {
    const climate = new Climate()
      .withLocalTemperature()
      .withSetpoint('occupied_heating_setpoint', 5, 30, 0.5)
      .withSystemMode(['off', 'heat', 'auto'])
      .withRunningState(['idle', 'heat']);

    const mapped = mapZigbeeDevice({
      ieeeAddr: '0x00158d0001aa0005',
      model: 'EX-TRV-01',
      description: 'Radiator thermostat',
      exposes: [climate],
    });
    const cap = must(mapped.device.capabilities[0], 'climate capability');
    expect(cap.kind).toBe('climate');
    expect(cap.key).toBe('occupied_heating_setpoint');
    expect(cap.meta).toMatchObject({
      unit: '°C',
      min: 5,
      max: 30,
      step: 0.5,
      hvacModes: ['off', 'heat', 'auto'],
      matter: true,
    });

    const binding = must(mapped.bindings.get('occupied_heating_setpoint'), 'climate binding');
    const st = buildCapabilityState(
      binding,
      {
        local_temperature: 19.4,
        occupied_heating_setpoint: 21.0,
        system_mode: 'heat',
        running_state: 'heat',
      },
      { available: true, stale: false, lastChanged: NOW_ISO },
    );
    expect(st).toMatchObject({
      temperature: 19.4,
      targetTemp: 21.0,
      hvacMode: 'heat',
      hvacAction: 'heating',
      on: true,
    });

    expect(buildZigbeeActionPayload(binding, { kind: 'set_temperature', temperature: 35 }, {})).toEqual({
      ok: false,
      errorCode: 'out_of_range',
      detail: null,
    });
    expect(buildZigbeeActionPayload(binding, { kind: 'set_temperature', temperature: 20.5 }, {})).toEqual({
      ok: true,
      isDoorCommand: false,
      message: { occupied_heating_setpoint: 20.5 },
    });
    expect(buildZigbeeActionPayload(binding, { kind: 'set_climate_mode', mode: 'auto' }, {})).toEqual({
      ok: true,
      isDoorCommand: false,
      message: { system_mode: 'auto' },
    });
  });

  it('marks locks so @whombat/core classifies them as doors', () => {
    const lockExpose = new Lock()
      .withState('state', 'LOCK', 'UNLOCK', 'Lock state')
      .withLockState('lock_state', 'Actual lock state');

    const mapped = mapZigbeeDevice({
      ieeeAddr: '0x00158d0001aa0006',
      name: 'Front Entrance',
      model: 'EX-LOCK-01',
      description: 'Smart deadbolt',
      exposes: [lockExpose],
    });
    const cap = must(mapped.device.capabilities[0], 'lock capability');
    expect(cap.kind).toBe('lock');
    expect(cap.meta.deviceClass).toBe('lock');
    expect(cap.meta.doorKind).toBe('lock');

    // Verify server-side classification treats this capability and device as a door
    const cls = classifyCapability({
      kind: cap.kind,
      engine: 'native',
      placement: 'room',
      deviceClass: 'everyday',
      ownerSetClass: false,
      entityDeviceClass: cap.meta.deviceClass,
      name: cap.name,
      readOnly: cap.readOnly,
      needsCode: cap.meta.needsCode,
    });
    expect(cls.seenWith).toBe('doors');
    expect(cls.actedWith).toBe('doors');
    expect(cls.doorKind).toBe('lock');
    expect(inferDeviceClass([cls])).toBe('door');

    const binding = must(mapped.bindings.get(cap.key), 'lock binding');
    const locked = buildCapabilityState(
      binding,
      { lock_state: 'locked', state: 'LOCK' },
      { available: true, stale: false, lastChanged: NOW_ISO },
    );
    expect(locked.lockState).toBe('locked');

    const jammed = buildCapabilityState(
      binding,
      { lock_state: 'not_fully_locked' },
      { available: true, stale: false, lastChanged: NOW_ISO },
    );
    expect(jammed.lockState).toBe('jammed');

    expect(buildZigbeeActionPayload(binding, { kind: 'door', command: 'unlock' }, {})).toEqual({
      ok: true,
      isDoorCommand: true,
      message: { state: 'UNLOCK' },
    });
  });

  it('maps binary sensors (including inverted contact) and caps matter: true readings at 4', () => {
    const contact = new Binary('contact', access.STATE, false, true);
    const occupancy = new Binary('occupancy', access.STATE, true, false);
    const waterLeak = new Binary('water_leak', access.STATE, true, false);
    const smoke = new Binary('smoke', access.STATE, true, false);
    const vibration = new Binary('vibration', access.STATE, true, false);
    const temp = new Numeric('temperature', access.STATE).withUnit('°C');
    const humidity = new Numeric('humidity', access.STATE).withUnit('%');
    const pressure = new Numeric('pressure', access.STATE).withUnit('hPa');
    const illuminance = new Numeric('illuminance', access.STATE).withUnit('lx');
    const battery = new Numeric('battery', access.STATE).withUnit('%').withCategory('diagnostic');
    const lqi = new Numeric('linkquality', access.STATE).withUnit('lqi').withCategory('diagnostic');

    // Multi-sensor with >4 readings caps matter: true at 4 (safety alerts prioritized first)
    const multi = mapZigbeeDevice({
      ieeeAddr: '0x00158d0001aa0007',
      model: 'EX-MULTI-01',
      description: 'Multi sensor',
      exposes: [
        contact,
        occupancy,
        waterLeak,
        smoke,
        vibration,
        temp,
        humidity,
        pressure,
        illuminance,
        battery,
        lqi,
      ],
    });
    const matterCaps = multi.device.capabilities.filter((c) => c.meta.matter === true);
    expect(matterCaps).toHaveLength(4);
    expect(matterCaps.map((c) => c.key)).toEqual(['water_leak', 'smoke', 'contact', 'occupancy']);
    expect(multi.device.capabilities.find((c) => c.key === 'linkquality')?.meta.matter).toBe(false);

    // Check HA-aligned device classes
    expect(multi.device.capabilities.find((c) => c.key === 'contact')?.meta.deviceClass).toBe('opening');
    expect(multi.device.capabilities.find((c) => c.key === 'water_leak')?.meta.deviceClass).toBe('moisture');
    expect(multi.device.capabilities.find((c) => c.key === 'smoke')?.meta.deviceClass).toBe('smoke');
    expect(multi.device.capabilities.find((c) => c.key === 'vibration')?.meta.deviceClass).toBe('vibration');
    expect(multi.device.capabilities.find((c) => c.key === 'illuminance')?.meta.deviceClass).toBe(
      'illuminance',
    );

    // Contact uses value_on=false (open), value_off=true (closed)
    const contactBinding = must(multi.bindings.get('contact'), 'contact binding');
    const contactOpen = buildCapabilityState(
      contactBinding,
      { contact: false },
      { available: true, stale: false, lastChanged: NOW_ISO },
    );
    expect(contactOpen.on).toBe(true);
    expect(contactOpen.contactOpen).toBe(true);
    expect(contactOpen.value).toBe(true);

    const contactClosed = buildCapabilityState(
      contactBinding,
      { contact: true },
      { available: true, stale: false, lastChanged: NOW_ISO },
    );
    expect(contactClosed.on).toBe(false);
    expect(contactClosed.contactOpen).toBe(false);

    // Environment sensor with 4 sensors + diagnostic voltage/lqi promotes battery to 4th matter reading
    const env = mapZigbeeDevice({
      ieeeAddr: '0x00158d0001aa0008',
      model: 'EX-ENV-01',
      description: 'Temperature and humidity sensor',
      exposes: [
        temp,
        humidity,
        pressure,
        battery,
        new Numeric('voltage', access.STATE).withUnit('mV').withCategory('diagnostic'),
        lqi,
      ],
    });
    expect(env.device.capabilities.filter((c) => c.meta.matter === true).map((c) => c.key)).toEqual([
      'temperature',
      'humidity',
      'pressure',
      'battery',
    ]);
    const tempState = buildCapabilityState(
      must(env.bindings.get('temperature'), 'temperature binding'),
      { temperature: 21.3 },
      { available: true, stale: false, lastChanged: NOW_ISO },
    );
    expect(tempState.temperature).toBe(21.3);
    expect(tempState.value).toBe(21.3);
    expect(tempState.unit).toBe('°C');
  });

  it('maps button action exposes and multi-endpoint switches', () => {
    const action = new Enum('action', access.STATE, ['single', 'double', 'hold']).withCategory('diagnostic');
    const battery = new Numeric('battery', access.STATE).withUnit('%').withCategory('diagnostic');
    const remote = mapZigbeeDevice({
      ieeeAddr: '0x00158d0001aa0009',
      model: 'EX-BTN-01',
      description: 'Wireless button',
      exposes: [action, battery],
    });
    const btn = remote.device.capabilities.find((c) => c.key === 'action');
    expect(btn?.kind).toBe('button');
    expect(btn?.readOnly).toBe(true);
    expect(btn?.meta.matter).toBe(true);
    expect(btn?.meta.options).toEqual(['single', 'double', 'hold']);

    // Multi-endpoint dual switch keeps distinct property keys
    const left = new Switch().withState('state', true, 'Left').withEndpoint('left');
    const right = new Switch().withState('state', true, 'Right').withEndpoint('right');
    const dual = mapZigbeeDevice({
      ieeeAddr: '0x00158d0001aa000a',
      model: 'EX-DUAL-SW',
      description: 'Double wall switch',
      exposes: [left, right],
    });
    expect(dual.device.capabilities.map((c) => c.key)).toEqual(['state_left', 'state_right']);
    expect(dual.bindings.get('state_left')?.endpointName).toBe('left');
    expect(dual.bindings.get('state_right')?.endpointName).toBe('right');
  });

  it('builds the coordinator device with only the read-only pairing_open reading and nameKey', () => {
    const coord = buildCoordinatorDevice({
      ieeeAddr: '0x00124b0012345678',
      name: 'Zigbee coordinator',
      model: 'zstack',
    });
    expect(coord.device.key).toBe('0x00124b0012345678');
    expect(coord.device.capabilities.map((c) => c.key)).toEqual([COORDINATOR_PAIRING_OPEN_KEY]);
    const openCap = must(
      coord.device.capabilities.find((c) => c.key === COORDINATOR_PAIRING_OPEN_KEY),
      'pairing_open capability',
    );
    expect(openCap.kind).toBe('binary');
    expect(openCap.readOnly).toBe(true);
    expect(openCap.meta.nameKey).toBe('pairing_open');
  });

  it('classifies garage door openers exposed as a writable binary (Tuya trigger) as pulse doors', () => {
    const triggerExpose = new Binary('trigger', access.STATE_SET, true, false).withDescription(
      'Trigger garage door',
    );
    const contactExpose = new Binary('garage_door_contact', access.STATE, false, true);
    const mapped = mapZigbeeDevice({
      ieeeAddr: '0x00158d0001aa0010',
      model: 'PJ-ZGD01',
      description: 'Tuya garage door opener with contact sensor',
      exposes: [triggerExpose, contactExpose],
    });
    const cap = must(
      mapped.device.capabilities.find((c) => c.key === 'trigger'),
      'garage trigger capability',
    );
    expect(cap.kind).toBe('switch');
    expect(cap.meta.deviceClass).toBe('garage');
    expect(cap.meta.doorKind).toBe('pulse');
    expect(cap.meta.nameKey).toBe('garage_door');

    const cls = classifyCapability({
      kind: cap.kind,
      engine: 'native',
      placement: 'room',
      deviceClass: 'everyday',
      ownerSetClass: false,
      entityDeviceClass: cap.meta.deviceClass,
      haDomain: cap.meta.haDomain,
      name: cap.name,
      readOnly: cap.readOnly,
    });
    expect(cls.doorKind).toBe('pulse');
    expect(cls.seenWith).toBe('doors');
    expect(cls.actedWith).toBe('doors');

    const binding = must(mapped.bindings.get('trigger'), 'trigger binding');
    const doorOpen = buildZigbeeActionPayload(binding, { kind: 'door', command: 'open' }, {});
    expect(doorOpen).toEqual({ ok: true, message: { trigger: true }, isDoorCommand: true });
    const turnOn = buildZigbeeActionPayload(binding, { kind: 'turn_on' }, {});
    expect(turnOn).toEqual({ ok: true, message: { trigger: true }, isDoorCommand: true });
  });

  it('marks config/setting switches, enums, and numbers with owner-only haDomain while keeping everyday controls clean', () => {
    const plugSwitch = new Switch().withState('state', true, 'Main outlet');
    const childLock = new Binary('child_lock', access.ALL, 'LOCK', 'UNLOCK').withCategory('config');
    const ledNight = new Switch().withState('led_disabled_night', true, 'LED off at night');
    const powerOnBehavior = new Enum('power_on_behavior', access.ALL, ['off', 'on', 'previous']).withCategory(
      'config',
    );
    const countdown = new Numeric('countdown', access.ALL)
      .withValueMin(0)
      .withValueMax(3600)
      .withCategory('config');
    const mapped = mapZigbeeDevice({
      ieeeAddr: '0x00158d0001aa0011',
      model: 'TS011F',
      description: 'Smart plug with power monitoring',
      exposes: [plugSwitch, childLock, ledNight, powerOnBehavior, countdown],
    });

    const plug = must(mapped.device.capabilities.find((c) => c.key === 'state'));
    const lockSetting = must(mapped.device.capabilities.find((c) => c.key === 'child_lock'));
    const ledSetting = must(mapped.device.capabilities.find((c) => c.key === 'led_disabled_night'));
    const behaviorSetting = must(mapped.device.capabilities.find((c) => c.key === 'power_on_behavior'));
    const countdownSetting = must(mapped.device.capabilities.find((c) => c.key === 'countdown'));

    // Everyday plug carries no haDomain and gets generic nameKey 'outlet'.
    expect(plug.meta.haDomain).toBeUndefined();
    expect(plug.meta.nameKey).toBe('outlet');

    // Every setting carries an owner-only haDomain.
    expect(lockSetting.meta.haDomain).toBe('input_boolean');
    expect(ledSetting.meta.haDomain).toBe('input_boolean');
    expect(behaviorSetting.meta.haDomain).toBe('select');
    expect(countdownSetting.meta.haDomain).toBe('number');

    // Even when placed in a room on an everyday device, settings stay owner-only.
    for (const setting of [lockSetting, ledSetting, behaviorSetting, countdownSetting]) {
      const cls = classifyCapability({
        kind: setting.kind,
        engine: 'native',
        placement: 'room',
        deviceClass: 'everyday',
        ownerSetClass: true,
        entityDeviceClass: setting.meta.deviceClass,
        haDomain: setting.meta.haDomain,
        name: setting.name,
        readOnly: setting.readOnly,
      });
      expect(cls.seenWith).toBe('owner');
      expect(cls.actedWith).toBe('owner');
    }
  });

  it('assigns HOUSE_NAME_KEYS meta.nameKey, nameNumber, and phase to Whombat-given capability names', () => {
    const ch1 = new Switch().withState('state', true, 'Switch 1').withEndpoint('l1');
    const ch2 = new Switch().withState('state', true, 'Switch 2').withEndpoint('l2');
    const powerA = new Numeric('power', access.STATE).withUnit('W');
    const powerB = new Numeric('power_phase_b', access.STATE).withUnit('W');
    const powerC = new Numeric('power_phase_c', access.STATE).withUnit('W');
    const temp = new Numeric('temperature', access.STATE).withUnit('°C');
    const lqi = new Numeric('linkquality', access.STATE).withUnit('lqi').withCategory('diagnostic');

    const mapped = mapZigbeeDevice({
      ieeeAddr: '0x00158d0001aa0012',
      model: 'EX-MULTI-NAMEKEY',
      description: 'Dual relay energy monitor',
      exposes: [ch1, ch2, powerA, powerB, powerC, temp, lqi],
    });

    const c1 = must(mapped.device.capabilities.find((c) => c.key === 'state_l1'));
    const c2 = must(mapped.device.capabilities.find((c) => c.key === 'state_l2'));
    expect(c1.meta.nameKey).toBe('switch');
    expect(c1.meta.nameNumber).toBe(1);
    expect(c2.meta.nameKey).toBe('switch');
    expect(c2.meta.nameNumber).toBe(2);

    expect(mapped.device.capabilities.find((c) => c.key === 'power')?.meta.nameKey).toBe('power');
    expect(mapped.device.capabilities.find((c) => c.key === 'power_phase_b')?.meta.phase).toBe('L2');
    expect(mapped.device.capabilities.find((c) => c.key === 'power_phase_c')?.meta.phase).toBe('L3');
    expect(mapped.device.capabilities.find((c) => c.key === 'temperature')?.meta.nameKey).toBe('temperature');
    expect(mapped.device.capabilities.find((c) => c.key === 'linkquality')?.meta.nameKey).toBe(
      'link_quality',
    );
  });

  it('names carbon monoxide alarms and readings with the shared `co` name key', () => {
    expect(HOUSE_NAME_KEYS).toContain('co');
    expect(HOUSE_NAME_KEYS as readonly string[]).not.toContain('carbon_monoxide');

    const mapped = mapZigbeeDevice({
      ieeeAddr: '0x00158d0001aa0014',
      model: 'EX-CO-01',
      description: 'Carbon monoxide detector',
      exposes: [
        new Binary('carbon_monoxide', access.STATE, true, false),
        new Numeric('co', access.STATE).withUnit('ppm'),
      ],
    });
    const alarm = must(mapped.device.capabilities.find((c) => c.key === 'carbon_monoxide'));
    const reading = must(mapped.device.capabilities.find((c) => c.key === 'co'));
    expect(alarm.meta.nameKey).toBe('co');
    expect(reading.meta.nameKey).toBe('co');
    for (const cap of mapped.device.capabilities) {
      if (typeof cap.meta.nameKey === 'string') {
        expect(HOUSE_NAME_KEYS as readonly string[]).toContain(cap.meta.nameKey);
      }
    }
  });

  it('reads and writes fan speed in matching units and enforces min/max bounds', () => {
    const fanExpose = new Fan().withState().withModes(['off', 'low', 'medium', 'high']);
    fanExpose.features.push(new Numeric('speed', access.ALL).withValueMin(1).withValueMax(4));

    const mapped = mapZigbeeDevice({
      ieeeAddr: '0x00158d0001aa0013',
      model: 'EX-FAN-01',
      description: 'Ceiling fan controller',
      exposes: [fanExpose],
    });
    const fanCap = must(mapped.device.capabilities.find((c) => c.kind === 'fan'));
    expect(fanCap.meta.nameKey).toBe('fan');
    expect(fanCap.meta.min).toBe(1);
    expect(fanCap.meta.max).toBe(4);

    const binding = must(mapped.bindings.get(fanCap.key));
    const stateProp = binding.featureProps.state ?? 'fan_state';
    const state = buildCapabilityState(
      binding,
      { [stateProp]: 'ON', speed: 3 },
      { available: true, stale: false, lastChanged: NOW_ISO },
    );
    expect(state.on).toBe(true);
    expect(state.value).toBe(3);

    expect(buildZigbeeActionPayload(binding, { kind: 'set_value', value: 3 }, {})).toEqual({
      ok: true,
      message: { speed: 3 },
      isDoorCommand: false,
    });
    expect(buildZigbeeActionPayload(binding, { kind: 'set_value', value: 5 }, {})).toEqual({
      ok: false,
      errorCode: 'out_of_range',
      detail: null,
    });
  });
});
