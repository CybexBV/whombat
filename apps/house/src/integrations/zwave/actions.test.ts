import { describe, expect, it } from 'vitest';
import { fakeContext } from '../testing.js';
import {
  executeZwaveAction,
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
  onStopMl?: (ep: number) => Promise<{ status: number } | undefined>;
  onStopWc?: (ep: number, param: number) => Promise<{ status: number } | undefined>;
}) {
  const listeners = new Set<(notice: ValueUpdateNotice) => void>();
  const sent: { vid: ZwaveValueKeyParts; value: unknown }[] = [];

  const node: ZwaveActionNode = {
    id: opts.id,
    status: opts.status ?? 'alive',
    getValue: () => undefined,
    async setValue(vid, value) {
      sent.push({ vid, value });
      return opts.onSetValue(vid, value);
    },
    async stopMultilevelSwitch(ep) {
      return opts.onStopMl ? opts.onStopMl(ep) : { status: 255 };
    },
    async stopWindowCovering(ep, param) {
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
      req: { deviceKey: 'node:4', capabilityKey: capKey, kind: 'switch', action: { kind: 'turn_on' } },
    });
    expect(res).toEqual({ outcome: 'done', errorCode: null, detail: null });
    expect(fake.sent).toEqual([
      { vid: { commandClass: 37, endpoint: 0, property: 'targetValue' }, value: true },
    ]);
  });

  it('waits for a value report on unsupervised writes and answers not_confirmed when silent', async () => {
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

    // Unsupervised + silent -> not_confirmed, sent strictly once (never retried).
    const silent = createFakeActionNode({
      id: 5,
      onSetValue: async () => ({ status: 254 }),
    });
    const silentPromise = executeZwaveAction({
      ctx,
      node: silent.node,
      binding,
      currentState: state,
      req: {
        deviceKey: 'node:5',
        capabilityKey: capKey,
        kind: 'lock',
        action: { kind: 'door', command: 'lock' },
      },
      confirmTimeoutMs: 500,
    });
    await new Promise((r) => setImmediate(r));
    ctx.advance(600);
    const silentRes = await silentPromise;
    expect(silentRes).toEqual({ outcome: 'not_confirmed', errorCode: 'not_confirmed', detail: null });
    expect(silent.sent).toHaveLength(1);

    // Unsupervised + confirming currentMode report -> done.
    const reporting = createFakeActionNode({
      id: 5,
      onSetValue: async () => ({ status: 254 }),
    });
    const reportPromise = executeZwaveAction({
      ctx,
      node: reporting.node,
      binding,
      currentState: state,
      req: {
        deviceKey: 'node:5',
        capabilityKey: capKey,
        kind: 'lock',
        action: { kind: 'door', command: 'lock' },
      },
      confirmTimeoutMs: 500,
    });
    await new Promise((r) => setImmediate(r));
    reporting.emitReport({
      commandClass: ZWAVE_CC.DoorLock,
      endpoint: 0,
      property: 'currentMode',
      newValue: ZWAVE_DOOR_LOCK_MODE.Secured,
    });
    expect(await reportPromise).toEqual({ outcome: 'done', errorCode: null, detail: null });
    expect(reporting.sent).toHaveLength(1);
  });

  it('confirms Barrier Operator open on Opening/Open report and never retries or supports stop', async () => {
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
      onSetValue: async () => ({ status: 254 }),
    });

    // Stop is unsupported on Z-Wave Barrier Operator CC.
    const stopRes = await executeZwaveAction({
      ctx,
      node: fake.node,
      binding,
      currentState: state,
      req: {
        deviceKey: 'node:6',
        capabilityKey: capKey,
        kind: 'cover',
        action: { kind: 'door', command: 'stop' },
      },
    });
    expect(stopRes).toEqual({ outcome: 'failed', errorCode: 'unsupported', detail: null });
    expect(fake.sent).toHaveLength(0);

    // Open confirmed when device reports Opening (254).
    const openPromise = executeZwaveAction({
      ctx,
      node: fake.node,
      binding,
      currentState: state,
      req: {
        deviceKey: 'node:6',
        capabilityKey: capKey,
        kind: 'cover',
        action: { kind: 'door', command: 'open' },
      },
      confirmTimeoutMs: 500,
    });
    await Promise.resolve();
    fake.emitReport({
      commandClass: ZWAVE_CC.BarrierOperator,
      endpoint: 0,
      property: 'currentState',
      newValue: ZWAVE_BARRIER_STATE.Opening,
    });
    expect(await openPromise).toEqual({ outcome: 'done', errorCode: null, detail: null });
    expect(fake.sent).toEqual([
      { vid: { commandClass: 102, endpoint: 0, property: 'targetState' }, value: 255 },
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
        req: { deviceKey: 'node:7', capabilityKey: swKey, kind: 'switch', action: { kind: 'toggle' } },
      }),
    ).toEqual({ outcome: 'failed', errorCode: 'unknown_state', detail: null });

    // Read-only sensor -> read_only.
    expect(
      await executeZwaveAction({
        ctx,
        node: fake.node,
        binding: batBinding,
        currentState: batState,
        req: { deviceKey: 'node:7', capabilityKey: batKey, kind: 'sensor', action: { kind: 'turn_on' } },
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
        req: { deviceKey: 'node:7', capabilityKey: swKey, kind: 'switch', action: { kind: 'turn_on' } },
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
        req: { deviceKey: 'node:7', capabilityKey: swKey, kind: 'switch', action: { kind: 'turn_on' } },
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
      req: { deviceKey: 'node:7', capabilityKey: swKey, kind: 'switch', action: { kind: 'turn_on' } },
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
        req: {
          deviceKey: 'node:8',
          capabilityKey: wcKey,
          kind: 'cover',
          action: { kind: 'set_cover', position: 100, tilt: 50 },
        },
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
        req: {
          deviceKey: 'node:8',
          capabilityKey: wcKey,
          kind: 'cover',
          action: { kind: 'set_cover', command: 'stop' },
        },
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
      req: {
        deviceKey: 'node:9',
        capabilityKey: thKey,
        kind: 'climate',
        action: { kind: 'set_temperature', temperature: 21.5 },
      },
    });
    await executeZwaveAction({
      ctx,
      node: thNode.node,
      binding: thBinding,
      currentState: thState,
      req: {
        deviceKey: 'node:9',
        capabilityKey: thKey,
        kind: 'climate',
        action: { kind: 'set_climate_mode', mode: 'off' },
      },
    });
    expect(thNode.sent).toEqual([
      { vid: { commandClass: 67, endpoint: 0, property: 'setpoint', propertyKey: 1 }, value: 21.5 },
      { vid: { commandClass: 64, endpoint: 0, property: 'mode' }, value: 0 },
    ]);
  });
});
