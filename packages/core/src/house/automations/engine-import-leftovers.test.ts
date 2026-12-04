import { describe, expect, it } from 'vitest';
import type { HouseActionCommand, HouseCapabilityState } from '../../domain/house.js';
import { checkHouseAutomationAction } from './allowlist.js';
import {
  HouseAutomationEngine,
  type HouseAutomationHost,
  type HouseAutomationNotice,
  type HouseEngineTimerHandle,
} from './engine.js';
import {
  isImportLeftoversHelperKind,
  usesExtendedHouseAutomationModel,
  usesImportLeftoversHouseAutomationModel,
} from './extended.js';
import {
  type HouseAutomationCapabilityInfo,
  HouseAutomationProgram,
  type HouseHelperDefinition,
  type HouseHelperState,
} from './model.js';
import { renderNotifyMessage } from './notify-format.js';

function makeCap(
  overrides: Partial<HouseAutomationCapabilityInfo> & {
    deviceId: string;
    capabilityId: string;
    kind: HouseAutomationCapabilityInfo['kind'];
  },
): HouseAutomationCapabilityInfo {
  return {
    deviceName: 'Example device',
    capabilityName: 'Example capability',
    roomName: 'Hall',
    engine: 'native',
    deviceClass: 'everyday',
    ownerSetClass: false,
    available: true,
    seenWith: 'see',
    actedWith: 'use',
    readOnly: false,
    placement: 'room',
    meta: { deviceClass: null, unit: null, min: null, max: null, step: null },
    ...overrides,
  };
}

function makeState(overrides: Partial<HouseCapabilityState> = {}): HouseCapabilityState {
  return { available: true, stale: false, lastChanged: '2026-12-01T12:00:00.000Z', ...overrides };
}

function createHarness(initialNow = Date.parse('2026-12-14T06:50:00.000Z')) {
  // 2026-12-14 is a Monday.
  let now = initialNow;
  let nextTimerId = 1;
  const scheduled = new Map<number, { dueAt: number; fn: () => void }>();
  const actions: Array<{ deviceId: string; capabilityId: string; command: HouseActionCommand }> = [];
  const notices: HouseAutomationNotice[] = [];
  const helperChanges: Array<{ helperId: string; state: HouseHelperState }> = [];
  const host: HouseAutomationHost = {
    async executeCapabilityAction(req) {
      actions.push({ deviceId: req.deviceId, capabilityId: req.capabilityId, command: req.command });
      return { outcome: 'done' };
    },
    emitNotice(notice) {
      notices.push(notice);
    },
    onHelperChanged(helperId, state) {
      helperChanges.push({ helperId, state });
    },
  };
  const engine = new HouseAutomationEngine({
    host,
    clock: { now: () => now },
    timers: {
      setTimeout(fn: () => void, ms: number): HouseEngineTimerHandle {
        const id = nextTimerId++;
        scheduled.set(id, { dueAt: now + Math.max(0, ms), fn });
        return {
          cancel: () => {
            scheduled.delete(id);
          },
        };
      },
    },
  });
  return {
    engine,
    actions,
    notices,
    helperChanges,
    setNow: (ms: number) => {
      now = ms;
    },
    async advanceTimers(ms: number) {
      const target = now + ms;
      while (true) {
        let nextId: number | null = null;
        let nextDue = Number.POSITIVE_INFINITY;
        for (const [id, entry] of scheduled) {
          if (entry.dueAt <= target && entry.dueAt < nextDue) {
            nextDue = entry.dueAt;
            nextId = id;
          }
        }
        if (nextId === null) break;
        const entry = scheduled.get(nextId);
        scheduled.delete(nextId);
        now = nextDue;
        entry?.fn();
        await engine.flush();
      }
      now = target;
      await engine.flush();
    },
  };
}

describe('trigger_device notify parts and button event kinds', () => {
  it('renders trigger device name, room, and name_and_room for state, held, and button event triggers', async () => {
    const h = createHarness();
    const frontDoor = makeCap({
      deviceId: 'hdv_front',
      capabilityId: 'hcp_front',
      kind: 'binary',
      readOnly: true,
      deviceName: 'Front door',
      roomName: 'Hallway',
    });
    const backDoor = makeCap({
      deviceId: 'hdv_back',
      capabilityId: 'hcp_back',
      kind: 'binary',
      readOnly: true,
      deviceName: 'Back door',
      roomName: 'Kitchen',
    });
    const dimmer = makeCap({
      deviceId: 'hdv_dimmer',
      capabilityId: 'hcp_dimmer',
      kind: 'button',
      readOnly: true,
      deviceName: 'Kitchen dimmer',
      roomName: 'Kitchen',
      meta: {
        deviceClass: 'button',
        unit: null,
        min: null,
        max: null,
        step: null,
        eventTypes: ['short_press', 'double_press', 'long_press'],
      },
    });
    h.engine.syncCapabilities([
      { info: frontDoor, state: makeState({ on: false }) },
      { info: backDoor, state: makeState({ on: false }) },
      { info: dimmer, state: makeState() },
    ]);

    const doorAlert = HouseAutomationProgram.parse({
      revision: 1,
      mode: 'restart',
      triggers: [
        { kind: 'state', deviceId: 'hdv_front', capabilityId: 'hcp_front', to: 'on' },
        { kind: 'state', deviceId: 'hdv_back', capabilityId: 'hcp_back', to: 'on', forSeconds: 30 },
      ],
      conditions: [],
      steps: [
        {
          kind: 'notify',
          severity: 'info',
          message: 'Door open',
          parts: [
            { kind: 'trigger_device', field: 'name' },
            { kind: 'text', text: ' in ' },
            { kind: 'trigger_device', field: 'room' },
            { kind: 'text', text: ' (' },
            { kind: 'trigger_device', field: 'name_and_room' },
            { kind: 'text', text: ') left open' },
          ],
        },
      ],
    });
    const doublePressAlert = HouseAutomationProgram.parse({
      revision: 1,
      mode: 'restart',
      triggers: [
        { kind: 'event', deviceId: 'hdv_dimmer', capabilityId: 'hcp_dimmer', eventKind: 'double_press' },
      ],
      conditions: [],
      steps: [
        {
          kind: 'notify',
          severity: 'info',
          message: 'Double press',
          parts: [
            { kind: 'trigger_device', field: 'name' },
            { kind: 'text', text: ' double pressed' },
          ],
        },
      ],
    });
    expect(usesImportLeftoversHouseAutomationModel(doorAlert)).toBe(true);
    expect(usesExtendedHouseAutomationModel(doorAlert)).toBe(true);

    h.engine.syncAutomations([
      { id: 'aut_doors', enabled: true, program: doorAlert },
      { id: 'aut_btn', enabled: true, program: doublePressAlert },
    ]);
    await h.engine.start();

    // Immediate state trigger -> Front door / Hallway
    h.engine.onStateChange({
      deviceId: 'hdv_front',
      capabilityId: 'hcp_front',
      state: makeState({ on: true, lastChanged: '2026-12-14T06:50:00.000Z' }),
    });
    await h.engine.flush();
    expect(h.notices.at(-1)?.message).toBe('Front door in Hallway (Front door (Hallway)) left open');

    // Held state trigger -> Back door / Kitchen after 30s
    h.engine.onStateChange({
      deviceId: 'hdv_back',
      capabilityId: 'hcp_back',
      state: makeState({ on: true, lastChanged: '2026-12-14T06:50:00.000Z' }),
    });
    await h.advanceTimers(30_000);
    expect(h.notices.at(-1)?.message).toBe('Back door in Kitchen (Back door (Kitchen)) left open');

    // Event trigger: short_press must not fire double_press; double_press must fire and name Kitchen dimmer
    const countBefore = h.notices.length;
    h.engine.onEvent({
      deviceId: 'hdv_dimmer',
      capabilityId: 'hcp_dimmer',
      eventKind: 'short_press',
      at: Date.parse('2026-12-14T06:50:30.000Z'),
    });
    await h.engine.flush();
    expect(h.notices.length).toBe(countBefore);

    h.engine.onEvent({
      deviceId: 'hdv_dimmer',
      capabilityId: 'hcp_dimmer',
      eventKind: 'double_press',
      at: Date.parse('2026-12-14T06:50:30.000Z'),
    });
    await h.engine.flush();
    expect(h.notices.at(-1)?.message).toBe('Kitchen dimmer double pressed');

    // Manual run falls back cleanly without crashing
    h.engine.triggerAutomation('aut_doors');
    await h.engine.flush();
    expect(h.notices.at(-1)?.message).toBe('in () left open');
    expect(h.notices.at(-1)?.message).not.toContain('unknown');
  });
});

describe('select, counter, text, datetime, and schedule helpers in the engine', () => {
  it('runs select, counter reset + equals, and text helper triggers, conditions, and actions', async () => {
    const h = createHarness();
    const lamp = makeCap({ deviceId: 'hdv_lamp', capabilityId: 'hcp_lamp', kind: 'light' });
    h.engine.syncCapabilities([{ info: lamp, state: makeState({ on: false }) }]);

    const helpers: HouseHelperDefinition[] = [
      {
        id: 'hhp_scene',
        kind: 'select',
        name: 'House mode',
        options: ['Home', 'Away', 'Night', 'Guest'],
        initial: 'Home',
      },
      {
        id: 'hhp_count',
        kind: 'number',
        name: 'Doorbell presses',
        min: 0,
        max: 10,
        step: 1,
        initial: 0,
      },
      {
        id: 'hhp_note',
        kind: 'text',
        name: 'House note',
        minLength: 0,
        maxLength: 50,
        initial: '',
      },
    ];
    expect(isImportLeftoversHelperKind('select')).toBe(true);
    expect(isImportLeftoversHelperKind('text')).toBe(true);
    expect(isImportLeftoversHelperKind('datetime')).toBe(true);
    expect(isImportLeftoversHelperKind('schedule')).toBe(true);
    expect(isImportLeftoversHelperKind('mode')).toBe(false);

    h.engine.syncHelpers(helpers);
    const selectProgram = HouseAutomationProgram.parse({
      revision: 1,
      mode: 'restart',
      triggers: [{ kind: 'helper', helperId: 'hhp_scene', change: 'select', to: 'Night' }],
      conditions: [{ kind: 'helper', helperId: 'hhp_note', check: 'text', is: 'quiet' }],
      steps: [
        { kind: 'capability', deviceId: 'hdv_lamp', capabilityId: 'hcp_lamp', command: { kind: 'turn_off' } },
        { kind: 'helper', helperId: 'hhp_count', operation: { op: 'number_reset' } },
      ],
    });
    const counterProgram = HouseAutomationProgram.parse({
      revision: 1,
      mode: 'restart',
      triggers: [{ kind: 'helper', helperId: 'hhp_count', change: 'numeric', equals: 3 }],
      conditions: [{ kind: 'helper', helperId: 'hhp_scene', check: 'select', isNot: ['Night'] }],
      steps: [
        {
          kind: 'notify',
          severity: 'info',
          message: 'Bell',
          parts: [
            { kind: 'text', text: 'Mode=' },
            { kind: 'reading_helper', helperId: 'hhp_scene' },
            { kind: 'text', text: ' Note=' },
            { kind: 'reading_helper', helperId: 'hhp_note' },
          ],
        },
      ],
    });
    expect(usesImportLeftoversHouseAutomationModel(selectProgram)).toBe(true);
    expect(usesImportLeftoversHouseAutomationModel(counterProgram)).toBe(true);

    h.engine.syncAutomations([
      { id: 'aut_select', enabled: true, program: selectProgram },
      { id: 'aut_counter', enabled: true, program: counterProgram },
    ]);
    await h.engine.start();

    // Increment counter to 3 -> fires counterProgram
    await h.engine.applyHelperOperation('hhp_note', { op: 'text_set', value: 'quiet' });
    await h.engine.applyHelperOperation('hhp_count', { op: 'number_increment' });
    await h.engine.applyHelperOperation('hhp_count', { op: 'number_increment' });
    await h.engine.applyHelperOperation('hhp_count', { op: 'number_increment' });
    await h.engine.flush();
    expect(h.notices.at(-1)?.message).toBe('Mode=Home Note=quiet');

    // Cycle select: Home -> Away -> Night -> fires selectProgram and resets counter to 0
    await h.engine.applyHelperOperation('hhp_scene', { op: 'select_next' });
    expect(h.engine.snapshotHelperStates().hhp_scene).toMatchObject({ kind: 'select', option: 'Away' });
    await h.engine.applyHelperOperation('hhp_scene', { op: 'select_next' });
    await h.engine.flush();
    expect(h.actions.at(-1)?.command).toEqual({ kind: 'turn_off' });
    expect(h.engine.snapshotHelperStates().hhp_count).toMatchObject({ kind: 'number', value: 0 });

    // Allowlist rejects invalid option and overlong text
    const badOpt = await h.engine.applyHelperOperation('hhp_scene', {
      op: 'select_option',
      option: 'Nonexistent',
    });
    expect(badOpt.allowed).toBe(false);
    const badText = await h.engine.applyHelperOperation('hhp_note', {
      op: 'text_set',
      value: 'x'.repeat(60),
    });
    expect(badText.allowed).toBe(false);
  });

  it('fires datetime_at triggers, reschedules on edit, and checks afterHelperId/beforeHelperId', async () => {
    // Start Monday 2026-12-14 06:50 UTC
    const h = createHarness(Date.parse('2026-12-14T06:50:00.000Z'));
    const lamp = makeCap({ deviceId: 'hdv_lamp', capabilityId: 'hcp_lamp', kind: 'light' });
    h.engine.syncCapabilities([{ info: lamp, state: makeState({ on: false }) }]);
    h.engine.setSpot({ lat: 52.0, lon: 4.3, timeZone: 'UTC' });

    const helpers: HouseHelperDefinition[] = [
      { id: 'hhp_wake', kind: 'datetime', name: 'Wake time', mode: 'time', initial: '07:00' },
      { id: 'hhp_quiet_end', kind: 'datetime', name: 'Quiet end', mode: 'time', initial: '08:00' },
    ];
    h.engine.syncHelpers(helpers);
    const prog = HouseAutomationProgram.parse({
      revision: 1,
      mode: 'restart',
      triggers: [{ kind: 'helper', helperId: 'hhp_wake', change: 'datetime_at', days: [1] }],
      conditions: [
        { kind: 'time', afterHelperId: 'hhp_wake', beforeHelperId: 'hhp_quiet_end', timeZone: 'UTC' },
      ],
      steps: [
        { kind: 'capability', deviceId: 'hdv_lamp', capabilityId: 'hcp_lamp', command: { kind: 'turn_on' } },
      ],
    });
    expect(usesImportLeftoversHouseAutomationModel(prog)).toBe(true);

    h.engine.syncAutomations([{ id: 'aut_wake', enabled: true, program: prog }]);
    await h.engine.start();

    // Move wake time to 07:05 before 07:00 arrives -> must NOT fire at 07:00, MUST fire at 07:05
    await h.engine.applyHelperOperation('hhp_wake', { op: 'datetime_set', value: '07:05:00' });
    expect(h.engine.snapshotHelperStates().hhp_wake).toMatchObject({ kind: 'datetime', value: '07:05' });

    await h.advanceTimers(10 * 60_000); // 07:00
    expect(h.actions).toHaveLength(0);

    await h.advanceTimers(5 * 60_000); // 07:05
    expect(h.actions).toHaveLength(1);
    expect(h.actions[0]?.command).toEqual({ kind: 'turn_on' });
  });

  it('evaluates weekly schedule helpers live and fires schedule triggers at block boundaries', async () => {
    // Start Monday 2026-12-14 06:55 UTC
    const h = createHarness(Date.parse('2026-12-14T06:55:00.000Z'));
    const heater = makeCap({ deviceId: 'hdv_heat', capabilityId: 'hcp_heat', kind: 'switch' });
    h.engine.syncCapabilities([{ info: heater, state: makeState({ on: false }) }]);
    h.engine.setSpot({ lat: 52.0, lon: 4.3, timeZone: 'UTC' });

    const helpers: HouseHelperDefinition[] = [
      {
        id: 'hhp_sched',
        kind: 'schedule',
        name: 'Morning warmth',
        blocks: [{ day: 1, from: '07:00', to: '07:30' }],
      },
    ];
    h.engine.syncHelpers(helpers);
    const turnOnProg = HouseAutomationProgram.parse({
      revision: 1,
      mode: 'restart',
      triggers: [{ kind: 'helper', helperId: 'hhp_sched', change: 'schedule', to: true }],
      conditions: [{ kind: 'helper', helperId: 'hhp_sched', check: 'schedule', is: true }],
      steps: [
        { kind: 'capability', deviceId: 'hdv_heat', capabilityId: 'hcp_heat', command: { kind: 'turn_on' } },
      ],
    });
    const turnOffProg = HouseAutomationProgram.parse({
      revision: 1,
      mode: 'restart',
      triggers: [{ kind: 'helper', helperId: 'hhp_sched', change: 'schedule', to: false }],
      conditions: [],
      steps: [
        { kind: 'capability', deviceId: 'hdv_heat', capabilityId: 'hcp_heat', command: { kind: 'turn_off' } },
      ],
    });
    h.engine.syncAutomations([
      { id: 'aut_sched_on', enabled: true, program: turnOnProg },
      { id: 'aut_sched_off', enabled: true, program: turnOffProg },
    ]);
    await h.engine.start();

    expect(h.engine.snapshotHelperStates().hhp_sched).toMatchObject({ kind: 'schedule', on: false });

    // Advance 5 min to 07:00 -> schedule turns ON and runs turnOnProg
    await h.advanceTimers(5 * 60_000);
    expect(h.engine.snapshotHelperStates().hhp_sched).toMatchObject({ kind: 'schedule', on: true });
    expect(h.actions.map((a) => a.command.kind)).toEqual(['turn_on']);

    // Advance 30 min to 07:30 -> schedule turns OFF and runs turnOffProg
    await h.advanceTimers(30 * 60_000);
    expect(h.engine.snapshotHelperStates().hhp_sched).toMatchObject({ kind: 'schedule', on: false });
    expect(h.actions.map((a) => a.command.kind)).toEqual(['turn_on', 'turn_off']);

    // Allowlist refuses direct helper operations on schedule helpers
    const schedAction = checkHouseAutomationAction(
      { kind: 'helper', helperId: 'hhp_sched', operation: { op: 'mode_on' }, onError: 'stop' },
      {
        phase: 'save',
        triggeredByAlarm: false,
        alarmStatus: null,
        nowMs: Date.now(),
        houseClimateLimits: null,
        houseTempUnit: 'C',
        getCapability: () => undefined,
        getScene: () => undefined,
        getSequence: () => undefined,
        getHelper: (id) => helpers.find((x) => x.id === id),
      },
    );
    expect(schedAction.allowed).toBe(false);
  });

  it('omits trigger_device parts at runtime when no trigger device or room is known', () => {
    const noDevice = renderNotifyMessage(
      {
        kind: 'notify',
        severity: 'info',
        message: 'Fallback',
        parts: [
          { kind: 'trigger_device', field: 'name' },
          { kind: 'text', text: ' opened' },
        ],
      },
      {
        getCapabilityState: () => undefined,
        getHelperState: () => undefined,
        triggerDevice: null,
      },
    );
    expect(noDevice).toBe('opened');
    expect(noDevice).not.toContain('unknown');

    const noRoom = renderNotifyMessage(
      {
        kind: 'notify',
        severity: 'info',
        message: 'Fallback',
        parts: [
          { kind: 'text', text: 'Alert in ' },
          { kind: 'trigger_device', field: 'room' },
          { kind: 'text', text: ' now' },
        ],
      },
      {
        getCapabilityState: () => undefined,
        getHelperState: () => undefined,
        triggerDevice: { deviceName: 'Front door', roomName: null },
      },
    );
    expect(noRoom).toBe('Alert in now');
    expect(noRoom).not.toContain('unknown');
  });

  it('runs schedule helpers and datetime_at triggers using setTimeZone when no place (spot) is set', async () => {
    // Start Monday 2026-12-14 06:55 UTC, with NO spot set, only burrow time zone
    const h = createHarness(Date.parse('2026-12-14T06:55:00.000Z'));
    const lamp = makeCap({ deviceId: 'hdv_lamp', capabilityId: 'hcp_lamp', kind: 'light' });
    h.engine.syncCapabilities([{ info: lamp, state: makeState({ on: false }) }]);
    h.engine.setTimeZone('UTC');

    const helpers: HouseHelperDefinition[] = [
      { id: 'hhp_wake', kind: 'datetime', name: 'Wake time', mode: 'time', initial: '07:00' },
      {
        id: 'hhp_sched',
        kind: 'schedule',
        name: 'Morning warmth',
        blocks: [{ day: 1, from: '07:00', to: '07:30' }],
      },
    ];
    h.engine.syncHelpers(helpers);
    const wakeProg = HouseAutomationProgram.parse({
      revision: 1,
      mode: 'restart',
      triggers: [{ kind: 'helper', helperId: 'hhp_wake', change: 'datetime_at', days: [1] }],
      conditions: [{ kind: 'helper', helperId: 'hhp_sched', check: 'schedule', is: true }],
      steps: [
        { kind: 'capability', deviceId: 'hdv_lamp', capabilityId: 'hcp_lamp', command: { kind: 'turn_on' } },
      ],
    });
    h.engine.syncAutomations([{ id: 'aut_wake_no_spot', enabled: true, program: wakeProg }]);
    await h.engine.start();

    expect(h.engine.snapshotHelperStates().hhp_sched).toMatchObject({ kind: 'schedule', on: false });
    await h.advanceTimers(5 * 60_000); // 07:00 UTC
    expect(h.engine.snapshotHelperStates().hhp_sched).toMatchObject({ kind: 'schedule', on: true });
    expect(h.actions.map((a) => a.command.kind)).toEqual(['turn_on']);
  });
});
