import { describe, expect, it } from 'vitest';
import { ZWaveError, ZWaveErrorCodes } from 'zwave-js';
import { actionRequest, fakeContext } from '../testing.js';
import {
  DEFAULT_DOOR_DEADLINE_MS,
  type DoorCommandOptions,
  executeZwaveAction,
  MIN_DOOR_TIME_AFTER_PING_MS,
  type SetValueOutcome,
  type ValueUpdateNotice,
  type ZwaveActionNode,
} from './actions.js';
import type { ZwaveValueKeyParts } from './keys.js';
import {
  mapZwaveNode,
  ZWAVE_BARRIER_STATE,
  ZWAVE_CC,
  ZWAVE_DOOR_LOCK_MODE,
  type ZwaveNodeStatusName,
} from './mapper.js';

function must<T>(value: T | undefined, label = 'value'): T {
  if (value === undefined) throw new Error(`Expected ${label} to be defined`);
  return value;
}

function createFakeActionNode(opts: {
  id: number;
  status?: ZwaveNodeStatusName;
  onSetValue: (vid: ZwaveValueKeyParts, value: unknown) => Promise<SetValueOutcome | undefined>;
  onSetDoorLock?: (
    ep: number,
    mode: number,
    options: DoorCommandOptions,
  ) => Promise<SetValueOutcome | undefined>;
  onSetBarrier?: (
    ep: number,
    targetState: number,
    options: DoorCommandOptions,
  ) => Promise<SetValueOutcome | undefined>;
  onStopMl?: (ep: number) => Promise<{ status: number } | undefined>;
  onStopWc?: (ep: number, param: number) => Promise<{ status: number } | undefined>;
  /** Answers the single-send Binary Switch, Multilevel Switch and Window Covering sets used for doors. */
  onSetOnce?: () => Promise<SetValueOutcome | undefined>;
  /** Answers a ping; an answered ping marks the device alive, as zwave-js does. */
  onPing?: () => Promise<boolean>;
}) {
  let status: ZwaveNodeStatusName = opts.status ?? 'alive';
  let pings = 0;
  const listeners = new Set<(notice: ValueUpdateNotice) => void>();
  const sent: { vid: ZwaveValueKeyParts; value: unknown }[] = [];
  const doorSent: {
    kind: 'lock' | 'barrier' | 'binary' | 'multilevel' | 'window_covering' | 'stop_ml' | 'stop_wc';
    endpoint: number;
    value: number | boolean | null;
    parameter?: number;
    options: DoorCommandOptions | undefined;
  }[] = [];

  const node: ZwaveActionNode = {
    id: opts.id,
    get status() {
      return status;
    },
    async ping() {
      pings++;
      const answered = opts.onPing ? await opts.onPing() : false;
      if (answered) status = 'alive';
      return answered;
    },
    getValue: () => undefined,
    async setValue(vid, value) {
      sent.push({ vid, value });
      return opts.onSetValue(vid, value);
    },
    async setDoorLock(ep, mode, options) {
      doorSent.push({ kind: 'lock', endpoint: ep, value: mode, options });
      return opts.onSetDoorLock ? opts.onSetDoorLock(ep, mode, options) : undefined;
    },
    async setBarrierOperator(ep, targetState, options) {
      doorSent.push({ kind: 'barrier', endpoint: ep, value: targetState, options });
      return opts.onSetBarrier ? opts.onSetBarrier(ep, targetState, options) : undefined;
    },
    async setBinarySwitchOnce(ep, value, options) {
      doorSent.push({ kind: 'binary', endpoint: ep, value, options });
      return opts.onSetOnce ? opts.onSetOnce() : undefined;
    },
    async setMultilevelSwitchOnce(ep, level, options) {
      doorSent.push({ kind: 'multilevel', endpoint: ep, value: level, options });
      return opts.onSetOnce ? opts.onSetOnce() : undefined;
    },
    async setWindowCoveringOnce(ep, parameter, value, options) {
      doorSent.push({ kind: 'window_covering', endpoint: ep, parameter, value, options });
      return opts.onSetOnce ? opts.onSetOnce() : undefined;
    },
    async stopMultilevelSwitch(ep, options) {
      if (options) doorSent.push({ kind: 'stop_ml', endpoint: ep, value: null, options });
      return opts.onStopMl ? opts.onStopMl(ep) : { status: 255 };
    },
    async stopWindowCovering(ep, param, options) {
      if (options) doorSent.push({ kind: 'stop_wc', endpoint: ep, parameter: param, value: null, options });
      return opts.onStopWc ? opts.onStopWc(ep, param) : { status: 255 };
    },
    onValueUpdated(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };

  return {
    node,
    sent,
    doorSent,
    get pings() {
      return pings;
    },
    emitReport(notice: ValueUpdateNotice) {
      for (const fn of listeners) fn(notice);
    },
  };
}

describe('zwave action safety and confirmation', () => {
  it('returns done immediately when Supervision confirms Success or Working', async () => {
    const ctx = fakeContext();
    const mapped = mapZwaveNode({
      id: 4,
      status: 'alive',
      values: [{ commandClass: ZWAVE_CC.BinarySwitch, endpoint: 0, property: 'currentValue', value: false }],
    });
    const capKey = 'node:4:cc37:ep0:currentValue';
    const binding = must(mapped.bindings.get(capKey), 'binding');

    const fake = createFakeActionNode({
      id: 4,
      onSetValue: async () => ({ status: 255 }),
    });

    const res = await executeZwaveAction({
      ctx,
      node: fake.node,
      binding,
      currentState: must(mapped.states.get(capKey), 'state'),
      req: actionRequest({
        deviceKey: 'node:4',
        capabilityKey: capKey,
        kind: 'switch',
        action: { kind: 'turn_on' },
      }),
    });
    expect(res).toEqual({ outcome: 'done', errorCode: null, detail: null });
    expect(fake.sent).toEqual([
      { vid: { commandClass: 37, endpoint: 0, property: 'targetValue' }, value: true },
    ]);
  });

  it('sends Door Lock at most once with 10s deadline and single-attempt zwave-js queue options, refusing asleep locks', async () => {
    const ctx = fakeContext();
    const mapped = mapZwaveNode({
      id: 5,
      status: 'alive',
      values: [
        {
          commandClass: ZWAVE_CC.DoorLock,
          endpoint: 0,
          property: 'currentMode',
          value: ZWAVE_DOOR_LOCK_MODE.Unsecured,
        },
      ],
    });
    const capKey = 'node:5:cc98:ep0:currentMode';
    const binding = must(mapped.bindings.get(capKey), 'binding');
    const state = must(mapped.states.get(capKey), 'state');

    // Asleep lock -> refused immediately without queueing anything into zwave-js.
    const asleep = createFakeActionNode({ id: 5, status: 'asleep', onSetValue: async () => undefined });
    const asleepRes = await executeZwaveAction({
      ctx,
      node: asleep.node,
      binding,
      currentState: state,
      req: actionRequest({
        deviceKey: 'node:5',
        capabilityKey: capKey,
        kind: 'lock',
        action: { kind: 'door', command: 'lock' },
      }),
    });
    expect(asleepRes).toMatchObject({ outcome: 'failed', errorCode: 'unavailable' });
    expect(asleep.doorSent).toHaveLength(0);

    // Unsupervised + silent past deadline -> not_confirmed, sent strictly once with no-retry/no-queue options.
    const silent = createFakeActionNode({
      id: 5,
      onSetValue: async () => undefined,
      onSetDoorLock: async () => undefined,
    });
    const silentPromise = executeZwaveAction({
      ctx,
      node: silent.node,
      binding,
      currentState: state,
      req: actionRequest({
        deviceKey: 'node:5',
        capabilityKey: capKey,
        kind: 'lock',
        action: { kind: 'door', command: 'lock' },
      }),
    });
    await new Promise((r) => setImmediate(r));
    ctx.advance(DEFAULT_DOOR_DEADLINE_MS + 100);
    const silentRes = await silentPromise;
    expect(silentRes).toMatchObject({ outcome: 'not_confirmed', errorCode: 'not_confirmed' });
    expect(silent.doorSent).toEqual([
      {
        kind: 'lock',
        endpoint: 0,
        value: ZWAVE_DOOR_LOCK_MODE.Secured,
        options: {
          maxSendAttempts: 1,
          expire: DEFAULT_DOOR_DEADLINE_MS,
          preventDeduplication: true,
          changeNodeStatusOnMissingACK: false,
        },
      },
    ]);
    expect(silent.sent).toHaveLength(0);

    // zwave-js Controller_MessageExpired -> not_confirmed.
    const expired = createFakeActionNode({
      id: 5,
      onSetValue: async () => undefined,
      onSetDoorLock: async () => {
        throw new ZWaveError('The message has expired', ZWaveErrorCodes.Controller_MessageExpired);
      },
    });
    const expiredRes = await executeZwaveAction({
      ctx,
      node: expired.node,
      binding,
      currentState: state,
      req: actionRequest({
        deviceKey: 'node:5',
        capabilityKey: capKey,
        kind: 'lock',
        action: { kind: 'door', command: 'lock' },
      }),
    });
    expect(expiredRes).toMatchObject({ outcome: 'not_confirmed', errorCode: 'not_confirmed' });

    // Unsupervised + confirming currentMode report before deadline -> done.
    const reporting = createFakeActionNode({
      id: 5,
      onSetValue: async () => undefined,
      onSetDoorLock: async () => undefined,
    });
    const reportPromise = executeZwaveAction({
      ctx,
      node: reporting.node,
      binding,
      currentState: state,
      req: actionRequest({
        deviceKey: 'node:5',
        capabilityKey: capKey,
        kind: 'lock',
        action: { kind: 'door', command: 'lock' },
      }),
      doorDeadlineMs: 1000,
    });
    await new Promise((r) => setImmediate(r));
    reporting.emitReport({
      commandClass: ZWAVE_CC.DoorLock,
      endpoint: 0,
      property: 'currentMode',
      newValue: ZWAVE_DOOR_LOCK_MODE.Secured,
    });
    expect(await reportPromise).toEqual({ outcome: 'done', errorCode: null, detail: null });
    expect(reporting.doorSent).toHaveLength(1);
  });

  it('sends Barrier Operator once with no-retry/expire options, confirms Opening/Open, and refuses stop', async () => {
    const ctx = fakeContext();
    const mapped = mapZwaveNode({
      id: 6,
      status: 'alive',
      values: [
        {
          commandClass: ZWAVE_CC.BarrierOperator,
          endpoint: 0,
          property: 'currentState',
          value: ZWAVE_BARRIER_STATE.Closed,
        },
      ],
    });
    const capKey = 'node:6:cc102:ep0:currentState';
    const binding = must(mapped.bindings.get(capKey), 'binding');
    const state = must(mapped.states.get(capKey), 'state');

    const fake = createFakeActionNode({
      id: 6,
      onSetValue: async () => undefined,
      onSetBarrier: async () => undefined,
    });

    // Stop is unsupported on Z-Wave Barrier Operator CC.
    const stopRes = await executeZwaveAction({
      ctx,
      node: fake.node,
      binding,
      currentState: state,
      req: actionRequest({
        deviceKey: 'node:6',
        capabilityKey: capKey,
        kind: 'cover',
        action: { kind: 'door', command: 'stop' },
      }),
    });
    expect(stopRes).toEqual({ outcome: 'failed', errorCode: 'unsupported', detail: null });
    expect(fake.doorSent).toHaveLength(0);

    // Open confirmed when device reports Opening (254).
    const openPromise = executeZwaveAction({
      ctx,
      node: fake.node,
      binding,
      currentState: state,
      req: actionRequest({
        deviceKey: 'node:6',
        capabilityKey: capKey,
        kind: 'cover',
        action: { kind: 'door', command: 'open' },
      }),
      doorDeadlineMs: 9000,
    });
    await Promise.resolve();
    fake.emitReport({
      commandClass: ZWAVE_CC.BarrierOperator,
      endpoint: 0,
      property: 'currentState',
      newValue: ZWAVE_BARRIER_STATE.Opening,
    });
    expect(await openPromise).toEqual({ outcome: 'done', errorCode: null, detail: null });
    expect(fake.doorSent).toEqual([
      {
        kind: 'barrier',
        endpoint: 0,
        value: ZWAVE_BARRIER_STATE.Open,
        options: {
          maxSendAttempts: 1,
          expire: 9000,
          preventDeduplication: true,
          changeNodeStatusOnMissingACK: false,
        },
      },
    ]);
  });

  it('maps SetValueStatus refusals, errors, dead nodes, unknown toggles, and read-only sensors', async () => {
    const ctx = fakeContext();
    const mapped = mapZwaveNode({
      id: 7,
      status: 'alive',
      values: [
        { commandClass: ZWAVE_CC.BinarySwitch, endpoint: 0, property: 'currentValue', value: undefined },
        { commandClass: ZWAVE_CC.Battery, endpoint: 0, property: 'level', value: 90 },
      ],
    });
    const swKey = 'node:7:cc37:ep0:currentValue';
    const batKey = 'node:7:cc128:ep0:level';
    const swBinding = must(mapped.bindings.get(swKey), 'swBinding');
    const swState = must(mapped.states.get(swKey), 'swState');
    const batBinding = must(mapped.bindings.get(batKey), 'batBinding');
    const batState = must(mapped.states.get(batKey), 'batState');

    // Unknown toggle state -> unknown_state without sending.
    const fake = createFakeActionNode({ id: 7, onSetValue: async () => ({ status: 255 }) });
    expect(
      await executeZwaveAction({
        ctx,
        node: fake.node,
        binding: swBinding,
        currentState: swState,
        req: actionRequest({
          deviceKey: 'node:7',
          capabilityKey: swKey,
          kind: 'switch',
          action: { kind: 'toggle' },
        }),
      }),
    ).toEqual({ outcome: 'failed', errorCode: 'unknown_state', detail: null });

    // Read-only sensor -> read_only.
    expect(
      await executeZwaveAction({
        ctx,
        node: fake.node,
        binding: batBinding,
        currentState: batState,
        req: actionRequest({
          deviceKey: 'node:7',
          capabilityKey: batKey,
          kind: 'sensor',
          action: { kind: 'turn_on' },
        }),
      }),
    ).toEqual({ outcome: 'failed', errorCode: 'read_only', detail: null });

    // Dead node -> unavailable.
    const deadNode = createFakeActionNode({
      id: 7,
      status: 'dead',
      onSetValue: async () => ({ status: 255 }),
    });
    expect(
      await executeZwaveAction({
        ctx,
        node: deadNode.node,
        binding: swBinding,
        currentState: swState,
        req: actionRequest({
          deviceKey: 'node:7',
          capabilityKey: swKey,
          kind: 'switch',
          action: { kind: 'turn_on' },
        }),
      }),
    ).toMatchObject({ outcome: 'failed', errorCode: 'unavailable' });

    // Fail / InvalidValue / NoDeviceSupport / EndpointNotFound.
    for (const [status, expectedError] of [
      [2, 'refused'],
      [5, 'out_of_range'],
      [0, 'unsupported'],
      [3, 'no_entity'],
    ] as const) {
      const f = createFakeActionNode({
        id: 7,
        onSetValue: async () => ({ status, message: 'device says no' }),
      });
      const r = await executeZwaveAction({
        ctx,
        node: f.node,
        binding: swBinding,
        currentState: swState,
        req: actionRequest({
          deviceKey: 'node:7',
          capabilityKey: swKey,
          kind: 'switch',
          action: { kind: 'turn_on' },
        }),
      });
      expect(r.outcome).toBe('failed');
      expect(r.errorCode).toBe(expectedError);
    }

    const throwing = createFakeActionNode({
      id: 7,
      onSetValue: async () => {
        const err = new Error('Node 7 did not respond (timeout)') as Error & { code?: number };
        err.code = 204;
        throw err;
      },
    });
    const timeoutRes = await executeZwaveAction({
      ctx,
      node: throwing.node,
      binding: swBinding,
      currentState: swState,
      req: actionRequest({
        deviceKey: 'node:7',
        capabilityKey: swKey,
        kind: 'switch',
        action: { kind: 'turn_on' },
      }),
    });
    expect(timeoutRes.outcome).toBe('not_confirmed');
    expect(timeoutRes.errorCode).toBe('not_confirmed');
  });

  it('controls covers (100 = open, stop) and thermostats (setpoint and mode)', async () => {
    const ctx = fakeContext();
    let stoppedParam: number | null = null;
    const wcMapped = mapZwaveNode({
      id: 8,
      status: 'alive',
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
          value: 0,
        },
      ],
    });
    const wcKey = 'node:8:cc106:ep0:currentValue:13';
    const wcBinding = must(wcMapped.bindings.get(wcKey), 'wcBinding');
    const wcState = must(wcMapped.states.get(wcKey), 'wcState');
    const wcNode = createFakeActionNode({
      id: 8,
      onSetValue: async () => ({ status: 1 }),
      onStopWc: async (_ep, param) => {
        stoppedParam = param;
        return { status: 255 };
      },
    });

    expect(
      await executeZwaveAction({
        ctx,
        node: wcNode.node,
        binding: wcBinding,
        currentState: wcState,
        req: actionRequest({
          deviceKey: 'node:8',
          capabilityKey: wcKey,
          kind: 'cover',
          action: { kind: 'set_cover', position: 100, tilt: 50 },
        }),
      }),
    ).toEqual({ outcome: 'done', errorCode: null, detail: null });
    expect(wcNode.sent).toEqual([
      { vid: { commandClass: 106, endpoint: 0, property: 'targetValue', propertyKey: 13 }, value: 99 },
      { vid: { commandClass: 106, endpoint: 0, property: 'targetValue', propertyKey: 23 }, value: 50 },
    ]);

    expect(
      await executeZwaveAction({
        ctx,
        node: wcNode.node,
        binding: wcBinding,
        currentState: wcState,
        req: actionRequest({
          deviceKey: 'node:8',
          capabilityKey: wcKey,
          kind: 'cover',
          action: { kind: 'set_cover', command: 'stop' },
        }),
      }),
    ).toEqual({ outcome: 'done', errorCode: null, detail: null });
    expect(stoppedParam).toBe(13);

    // Thermostat setpoint & mode.
    const thMapped = mapZwaveNode({
      id: 9,
      status: 'alive',
      values: [
        { commandClass: ZWAVE_CC.ThermostatMode, endpoint: 0, property: 'supportedModes', value: [0, 1, 2] },
        { commandClass: ZWAVE_CC.ThermostatMode, endpoint: 0, property: 'mode', value: 1 },
        {
          commandClass: ZWAVE_CC.ThermostatSetpoint,
          endpoint: 0,
          property: 'setpoint',
          propertyKey: 1,
          value: 20,
        },
      ],
    });
    const thKey = 'node:9:cc64:ep0:mode';
    const thBinding = must(thMapped.bindings.get(thKey), 'thBinding');
    const thState = must(thMapped.states.get(thKey), 'thState');
    const thNode = createFakeActionNode({ id: 9, onSetValue: async () => ({ status: 255 }) });

    await executeZwaveAction({
      ctx,
      node: thNode.node,
      binding: thBinding,
      currentState: thState,
      req: actionRequest({
        deviceKey: 'node:9',
        capabilityKey: thKey,
        kind: 'climate',
        action: { kind: 'set_temperature', temperature: 21.5 },
      }),
    });
    await executeZwaveAction({
      ctx,
      node: thNode.node,
      binding: thBinding,
      currentState: thState,
      req: actionRequest({
        deviceKey: 'node:9',
        capabilityKey: thKey,
        kind: 'climate',
        action: { kind: 'set_climate_mode', mode: 'off' },
      }),
    });
    expect(thNode.sent).toEqual([
      { vid: { commandClass: 67, endpoint: 0, property: 'setpoint', propertyKey: 1 }, value: 21.5 },
      { vid: { commandClass: 64, endpoint: 0, property: 'mode' }, value: 0 },
    ]);
  });

  it('sends door commands on relays and covers once through the CC API, never through setValue', async () => {
    const ctx = fakeContext();
    const onceOptions: DoorCommandOptions = {
      maxSendAttempts: 1,
      expire: DEFAULT_DOOR_DEADLINE_MS,
      preventDeduplication: true,
      changeNodeStatusOnMissingACK: false,
    };

    // A relay the server treats as a gate opener (by its words or the owner's class): one pulse, then silence.
    const relay = mapZwaveNode({
      id: 20,
      status: 'alive',
      deviceClass: { genericKey: 0x10, specificKey: 0x01 },
      values: [{ commandClass: ZWAVE_CC.BinarySwitch, endpoint: 0, property: 'currentValue', value: false }],
    });
    const relayKey = 'node:20:cc37:ep0:currentValue';
    const relayBinding = must(relay.bindings.get(relayKey), 'relay binding');
    const relayReq = {
      deviceKey: 'node:20',
      capabilityKey: relayKey,
      kind: 'switch' as const,
      action: { kind: 'door' as const, command: 'open' as const },
    };
    const lostAck = createFakeActionNode({ id: 20, onSetValue: async () => ({ status: 255 }) });
    const lostAckRes = executeZwaveAction({
      ctx,
      node: lostAck.node,
      binding: relayBinding,
      currentState: must(relay.states.get(relayKey), 'relay state'),
      req: actionRequest(relayReq),
    });
    await new Promise((r) => setImmediate(r));
    ctx.advance(DEFAULT_DOOR_DEADLINE_MS);
    expect(await lostAckRes).toMatchObject({ outcome: 'not_confirmed' });
    expect(lostAck.doorSent).toEqual([{ kind: 'binary', endpoint: 0, value: true, options: onceOptions }]);
    expect(lostAck.sent).toHaveLength(0);

    const asleepRelay = createFakeActionNode({ id: 20, status: 'asleep', onSetValue: async () => undefined });
    expect(
      await executeZwaveAction({
        ctx,
        node: asleepRelay.node,
        binding: relayBinding,
        currentState: null,
        req: actionRequest(relayReq),
      }),
    ).toMatchObject({ outcome: 'failed', errorCode: 'unavailable' });
    expect(asleepRelay.doorSent).toHaveLength(0);

    // A Multilevel Switch gate (Entry Control, gate): open, a position and stop all go once.
    const gate = mapZwaveNode({
      id: 21,
      status: 'alive',
      deviceClass: { genericKey: 0x40, specificKey: 0x06 },
      values: [{ commandClass: ZWAVE_CC.MultilevelSwitch, endpoint: 0, property: 'currentValue', value: 0 }],
    });
    const gateKey = 'node:21:cc38:ep0:currentValue';
    const gateBinding = must(gate.bindings.get(gateKey), 'gate binding');
    expect(gateBinding).toMatchObject({ type: 'multilevel_cover', isDoor: true });
    const gateNode = createFakeActionNode({
      id: 21,
      onSetValue: async () => ({ status: 255 }),
      onSetOnce: async () => ({ status: 255 }),
    });
    for (const action of [
      { kind: 'door' as const, command: 'open' as const },
      { kind: 'set_cover' as const, position: 40 },
      { kind: 'door' as const, command: 'stop' as const },
    ]) {
      expect(
        await executeZwaveAction({
          ctx,
          node: gateNode.node,
          binding: gateBinding,
          currentState: must(gate.states.get(gateKey), 'gate state'),
          req: actionRequest({ deviceKey: 'node:21', capabilityKey: gateKey, kind: 'cover', action }),
        }),
      ).toEqual({ outcome: 'done', errorCode: null, detail: null });
    }
    expect(gateNode.doorSent).toEqual([
      { kind: 'multilevel', endpoint: 0, value: 99, options: onceOptions },
      { kind: 'multilevel', endpoint: 0, value: 40, options: onceOptions },
      { kind: 'stop_ml', endpoint: 0, value: null, options: onceOptions },
    ]);
    expect(gateNode.sent).toHaveLength(0);

    // A Window Covering garage door (Entry Control, barrier class): close goes once on its position parameter.
    const garage = mapZwaveNode({
      id: 22,
      status: 'alive',
      deviceClass: { genericKey: 0x40, specificKey: 0x07 },
      values: [
        { commandClass: ZWAVE_CC.WindowCovering, endpoint: 0, property: 'supportedParameters', value: [13] },
        {
          commandClass: ZWAVE_CC.WindowCovering,
          endpoint: 0,
          property: 'currentValue',
          propertyKey: 13,
          value: 99,
        },
      ],
    });
    const garageKey = 'node:22:cc106:ep0:currentValue:13';
    const garageBinding = must(garage.bindings.get(garageKey), 'garage binding');
    expect(garageBinding).toMatchObject({ type: 'window_covering', isDoor: true });
    const garageNode = createFakeActionNode({
      id: 22,
      onSetValue: async () => ({ status: 255 }),
      onSetOnce: async () => ({ status: 255 }),
    });
    expect(
      await executeZwaveAction({
        ctx,
        node: garageNode.node,
        binding: garageBinding,
        currentState: must(garage.states.get(garageKey), 'garage state'),
        req: actionRequest({
          deviceKey: 'node:22',
          capabilityKey: garageKey,
          kind: 'cover',
          action: { kind: 'door', command: 'close' },
        }),
      }),
    ).toEqual({ outcome: 'done', errorCode: null, detail: null });
    expect(garageNode.doorSent).toEqual([
      { kind: 'window_covering', endpoint: 0, parameter: 13, value: 0, options: onceOptions },
    ]);
    expect(garageNode.sent).toHaveLength(0);

    const asleepGarage = createFakeActionNode({
      id: 22,
      status: 'asleep',
      onSetValue: async () => undefined,
    });
    expect(
      await executeZwaveAction({
        ctx,
        node: asleepGarage.node,
        binding: garageBinding,
        currentState: null,
        req: actionRequest({
          deviceKey: 'node:22',
          capabilityKey: garageKey,
          kind: 'cover',
          action: { kind: 'door', command: 'open' },
        }),
      }),
    ).toMatchObject({ outcome: 'failed', errorCode: 'unavailable' });
    expect(asleepGarage.doorSent).toHaveLength(0);
  });

  it('writes Configuration (select, number, input_boolean) and Indicator device settings with range checks', async () => {
    const ctx = fakeContext();
    const mapped = mapZwaveNode({
      id: 10,
      status: 'alive',
      values: [
        {
          commandClass: ZWAVE_CC.Configuration,
          endpoint: 0,
          property: 1,
          value: 0,
          metadata: {
            type: 'number',
            label: 'LED mode',
            writeable: true,
            states: { '0': 'Off', '1': 'On when off', '2': 'On when on' },
          },
        },
        {
          commandClass: ZWAVE_CC.Configuration,
          endpoint: 0,
          property: 2,
          value: 10,
          metadata: { type: 'number', label: 'Ramp rate', min: 1, max: 99, writeable: true },
        },
        {
          commandClass: ZWAVE_CC.Indicator,
          endpoint: 0,
          property: 80,
          propertyKey: 2,
          value: false,
          metadata: { type: 'boolean', label: 'Status LED', writeable: true },
        },
      ],
    });
    const fake = createFakeActionNode({ id: 10, onSetValue: async () => ({ status: 255 }) });

    const selKey = 'node:10:cc112:ep0:1';
    const numKey = 'node:10:cc112:ep0:2';
    const boolKey = 'node:10:cc135:ep0:80:2';

    expect(
      await executeZwaveAction({
        ctx,
        node: fake.node,
        binding: must(mapped.bindings.get(selKey)),
        currentState: must(mapped.states.get(selKey)),
        req: actionRequest({
          deviceKey: 'node:10',
          capabilityKey: selKey,
          kind: 'button',
          action: { kind: 'set_value', value: 'On when on' },
        }),
      }),
    ).toEqual({ outcome: 'done', errorCode: null, detail: null });

    expect(
      await executeZwaveAction({
        ctx,
        node: fake.node,
        binding: must(mapped.bindings.get(numKey)),
        currentState: must(mapped.states.get(numKey)),
        req: actionRequest({
          deviceKey: 'node:10',
          capabilityKey: numKey,
          kind: 'button',
          action: { kind: 'set_value', value: 250 },
        }),
      }),
    ).toEqual({ outcome: 'failed', errorCode: 'out_of_range', detail: null });

    expect(
      await executeZwaveAction({
        ctx,
        node: fake.node,
        binding: must(mapped.bindings.get(numKey)),
        currentState: must(mapped.states.get(numKey)),
        req: actionRequest({
          deviceKey: 'node:10',
          capabilityKey: numKey,
          kind: 'button',
          action: { kind: 'set_value', value: 25 },
        }),
      }),
    ).toEqual({ outcome: 'done', errorCode: null, detail: null });

    expect(
      await executeZwaveAction({
        ctx,
        node: fake.node,
        binding: must(mapped.bindings.get(boolKey)),
        currentState: must(mapped.states.get(boolKey)),
        req: actionRequest({
          deviceKey: 'node:10',
          capabilityKey: boolKey,
          kind: 'switch',
          action: { kind: 'turn_on' },
        }),
      }),
    ).toEqual({ outcome: 'done', errorCode: null, detail: null });

    expect(fake.sent).toEqual([
      { vid: { commandClass: 112, endpoint: 0, property: 1 }, value: 2 },
      { vid: { commandClass: 112, endpoint: 0, property: 2 }, value: 25 },
      { vid: { commandClass: 135, endpoint: 0, property: 80, propertyKey: 2 }, value: true },
    ]);
  });

  it('pings a door marked dead once before its command, within the same deadline', async () => {
    const ctx = fakeContext();
    const lock = mapZwaveNode({
      id: 5,
      status: 'dead',
      values: [
        {
          commandClass: ZWAVE_CC.DoorLock,
          endpoint: 0,
          property: 'currentMode',
          value: ZWAVE_DOOR_LOCK_MODE.Secured,
        },
      ],
    });
    const capKey = 'node:5:cc98:ep0:currentMode';
    const binding = must(lock.bindings.get(capKey), 'binding');
    const state = must(lock.states.get(capKey), 'state');
    const unlock = {
      deviceKey: 'node:5',
      capabilityKey: capKey,
      kind: 'lock' as const,
      action: { kind: 'door' as const, command: 'unlock' as const },
    };

    // zwave-js marked the lock dead after one missed reply; it answers the ping, so the unlock goes out once,
    // with what is left of the 10 s.
    let answerPing: (answered: boolean) => void = () => {};
    const answers = createFakeActionNode({
      id: 5,
      status: 'dead',
      onSetValue: async () => undefined,
      onSetDoorLock: async () => ({ status: 255 }),
      onPing: () => new Promise<boolean>((resolve) => (answerPing = resolve)),
    });
    const answeredRes = executeZwaveAction({
      ctx,
      node: answers.node,
      binding,
      currentState: state,
      req: actionRequest(unlock),
    });
    await new Promise((r) => setImmediate(r));
    expect(answers.doorSent).toHaveLength(0);
    ctx.advance(3000);
    answerPing(true);
    expect(await answeredRes).toMatchObject({ outcome: 'done' });
    expect(answers.pings).toBe(1);
    expect(answers.doorSent).toHaveLength(1);
    expect(answers.doorSent[0]?.options?.expire).toBe(DEFAULT_DOOR_DEADLINE_MS - 3000);

    // The ping is answered, but too late to leave the command enough time: nothing is sent.
    let answerLate: (answered: boolean) => void = () => {};
    const slow = createFakeActionNode({
      id: 5,
      status: 'dead',
      onSetValue: async () => undefined,
      onSetDoorLock: async () => ({ status: 255 }),
      onPing: () => new Promise<boolean>((resolve) => (answerLate = resolve)),
    });
    const slowRes = executeZwaveAction({
      ctx,
      node: slow.node,
      binding,
      currentState: state,
      req: actionRequest(unlock),
    });
    await new Promise((r) => setImmediate(r));
    ctx.advance(DEFAULT_DOOR_DEADLINE_MS - MIN_DOOR_TIME_AFTER_PING_MS + 1);
    answerLate(true);
    expect(await slowRes).toMatchObject({ outcome: 'failed', errorCode: 'unavailable' });
    expect(slow.doorSent).toHaveLength(0);

    // No answer to the ping within the deadline: nothing is sent.
    const silent = createFakeActionNode({
      id: 5,
      status: 'dead',
      onSetValue: async () => undefined,
      onPing: () => new Promise<boolean>(() => {}),
    });
    const silentRes = executeZwaveAction({
      ctx,
      node: silent.node,
      binding,
      currentState: state,
      req: actionRequest(unlock),
    });
    await new Promise((r) => setImmediate(r));
    ctx.advance(DEFAULT_DOOR_DEADLINE_MS);
    expect(await silentRes).toMatchObject({ outcome: 'failed', errorCode: 'unavailable' });
    expect(silent.doorSent).toHaveLength(0);

    // A ping that fails at once: nothing is sent either.
    const refused = createFakeActionNode({ id: 5, status: 'dead', onSetValue: async () => undefined });
    expect(
      await executeZwaveAction({
        ctx,
        node: refused.node,
        binding,
        currentState: state,
        req: actionRequest(unlock),
      }),
    ).toMatchObject({ outcome: 'failed', errorCode: 'unavailable' });
    expect(refused.pings).toBe(1);
    expect(refused.doorSent).toHaveLength(0);

    // Everyday controls on a dead device are still refused without a ping.
    const sw = mapZwaveNode({
      id: 7,
      status: 'dead',
      values: [{ commandClass: ZWAVE_CC.BinarySwitch, endpoint: 0, property: 'currentValue', value: false }],
    });
    const swKey = 'node:7:cc37:ep0:currentValue';
    const plug = createFakeActionNode({ id: 7, status: 'dead', onSetValue: async () => ({ status: 255 }) });
    expect(
      await executeZwaveAction({
        ctx,
        node: plug.node,
        binding: must(sw.bindings.get(swKey)),
        currentState: must(sw.states.get(swKey)),
        req: actionRequest({
          deviceKey: 'node:7',
          capabilityKey: swKey,
          kind: 'switch',
          action: { kind: 'turn_on' },
        }),
      }),
    ).toMatchObject({ outcome: 'failed', errorCode: 'unavailable' });
    expect(plug.pings).toBe(0);
    expect(plug.sent).toHaveLength(0);
  });

  it('answers not confirmed when the connection drops after a door command went to zwave-js', async () => {
    const ctx = fakeContext();
    const garage = mapZwaveNode({
      id: 6,
      status: 'alive',
      values: [
        {
          commandClass: ZWAVE_CC.BarrierOperator,
          endpoint: 0,
          property: 'currentState',
          value: ZWAVE_BARRIER_STATE.Closed,
        },
      ],
    });
    const capKey = 'node:6:cc102:ep0:currentState';
    const binding = must(garage.bindings.get(capKey), 'binding');
    const state = must(garage.states.get(capKey), 'state');
    const open = {
      deviceKey: 'node:6',
      capabilityKey: capKey,
      kind: 'cover' as const,
      action: { kind: 'door' as const, command: 'open' as const },
    };
    const run = (err: Error) => {
      const fake = createFakeActionNode({
        id: 6,
        onSetValue: async () => undefined,
        onSetBarrier: async () => {
          throw err;
        },
      });
      return executeZwaveAction({
        ctx,
        node: fake.node,
        binding,
        currentState: state,
        req: actionRequest(open),
      });
    };

    // The frame may have gone out before the stick's connection dropped: never "failed".
    for (const err of [
      new ZWaveError('The serial port closed', ZWaveErrorCodes.Driver_SerialPortClosed),
      new ZWaveError('The driver was destroyed', ZWaveErrorCodes.Driver_Destroyed),
      new Error('socket hang up'),
    ]) {
      expect(await run(err)).toMatchObject({ outcome: 'not_confirmed', errorCode: 'not_confirmed' });
    }
    // Errors that prove the device never got it stay failures.
    expect(await run(new ZWaveError('not supported', ZWaveErrorCodes.CC_NotSupported))).toMatchObject({
      outcome: 'failed',
      errorCode: 'unsupported',
    });
    expect(await run(new ZWaveError('Invalid value', ZWaveErrorCodes.Argument_Invalid))).toMatchObject({
      outcome: 'failed',
      errorCode: 'out_of_range',
    });
  });
});

describe('zwave action deadlines', () => {
  const lockMapped = (status: 'alive' | 'dead') =>
    mapZwaveNode({
      id: 5,
      status,
      values: [
        {
          commandClass: ZWAVE_CC.DoorLock,
          endpoint: 0,
          property: 'currentMode',
          value: ZWAVE_DOOR_LOCK_MODE.Secured,
        },
      ],
    });
  const capKey = 'node:5:cc98:ep0:currentMode';
  const unlock = {
    deviceKey: 'node:5',
    capabilityKey: capKey,
    kind: 'lock' as const,
    action: { kind: 'door' as const, command: 'unlock' as const },
  };

  it('lets zwave-js drop a door command at the action’s deadline, and sends nothing once it passed', async () => {
    const ctx = fakeContext();
    const mapped = lockMapped('alive');
    const binding = must(mapped.bindings.get(capKey), 'binding');
    const lock = createFakeActionNode({
      id: 5,
      onSetValue: async () => undefined,
      onSetDoorLock: async () => ({ status: 255 }),
    });

    const res = await executeZwaveAction({
      ctx,
      node: lock.node,
      binding,
      currentState: null,
      req: actionRequest({ ...unlock, notAfter: ctx.now() + 4_000 }),
    });
    expect(res.outcome).toBe('done');
    expect(lock.doorSent[0]?.options?.expire).toBe(4_000);

    const late = await executeZwaveAction({
      ctx,
      node: lock.node,
      binding,
      currentState: null,
      req: actionRequest({ ...unlock, notAfter: ctx.now() }),
    });
    expect(late).toEqual({ outcome: 'failed', errorCode: 'not_reached', detail: null });
    expect(lock.doorSent).toHaveLength(1);
  });

  it('sends nothing to a lock marked dead when the deadline passes or the action is given up during its ping', async () => {
    const ctx = fakeContext();
    const mapped = lockMapped('dead');
    const binding = must(mapped.bindings.get(capKey), 'binding');

    let answerSlow: (answered: boolean) => void = () => {};
    const slow = createFakeActionNode({
      id: 5,
      status: 'dead',
      onSetValue: async () => undefined,
      onSetDoorLock: async () => ({ status: 255 }),
      onPing: () => new Promise<boolean>((resolve) => (answerSlow = resolve)),
    });
    const slowRes = executeZwaveAction({
      ctx,
      node: slow.node,
      binding,
      currentState: null,
      req: actionRequest({ ...unlock, notAfter: ctx.now() + 5_000 }),
    });
    await new Promise((r) => setImmediate(r));
    ctx.advance(6_000);
    answerSlow(true);
    expect(await slowRes).toEqual({ outcome: 'failed', errorCode: 'not_reached', detail: null });
    expect(slow.doorSent).toHaveLength(0);

    let answerAborted: (answered: boolean) => void = () => {};
    const given = new AbortController();
    const aborted = createFakeActionNode({
      id: 5,
      status: 'dead',
      onSetValue: async () => undefined,
      onSetDoorLock: async () => ({ status: 255 }),
      onPing: () => new Promise<boolean>((resolve) => (answerAborted = resolve)),
    });
    const abortedRes = executeZwaveAction({
      ctx,
      node: aborted.node,
      binding,
      currentState: null,
      req: actionRequest({ ...unlock, notAfter: ctx.now() + 9_000, signal: given.signal }),
    });
    await new Promise((r) => setImmediate(r));
    given.abort();
    answerAborted(true);
    expect(await abortedRes).toEqual({ outcome: 'failed', errorCode: 'not_reached', detail: null });
    expect(aborted.doorSent).toHaveLength(0);
  });

  it('does not send the next step of an action given up while the first waited for its report', async () => {
    const ctx = fakeContext();
    const mapped = mapZwaveNode({
      id: 8,
      status: 'alive',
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
          value: 0,
        },
      ],
    });
    const wcKey = 'node:8:cc106:ep0:currentValue:13';
    const binding = must(mapped.bindings.get(wcKey), 'binding');
    const cover = createFakeActionNode({ id: 8, onSetValue: async () => undefined });
    const given = new AbortController();

    const res = executeZwaveAction({
      ctx,
      node: cover.node,
      binding,
      currentState: null,
      confirmTimeoutMs: 1_000,
      req: actionRequest({
        deviceKey: 'node:8',
        capabilityKey: wcKey,
        kind: 'cover',
        action: { kind: 'set_cover', position: 100, tilt: 50 },
        signal: given.signal,
      }),
    });
    await new Promise((r) => setImmediate(r));
    given.abort();
    ctx.advance(1_000);

    expect(await res).toMatchObject({ outcome: 'not_confirmed' });
    expect(cover.sent).toHaveLength(1);
  });
});
