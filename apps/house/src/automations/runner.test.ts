import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type {
  HouseActionCommand,
  HouseAutomationCapabilityInfo,
  HouseAutomationEntry,
  HouseCapabilityState,
  HouseEngineTimerHandle,
  HouseEngineTimers,
  HouseHelperDefinition,
  HouseServiceActResult,
  HouseServiceCapabilityMapping,
} from '@whombat/core';
import { afterEach, describe, expect, it } from 'vitest';
import type { HousePushPayload } from '../host/host.js';
import { HouseStore } from '../store/store.js';
import { HouseServiceAutomations } from './runner.js';

const tempDirs: string[] = [];
function makeStateDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'whombat-house-auto-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const d of tempDirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

class FakeTimers implements HouseEngineTimers {
  #now: number;
  #nextId = 1;
  readonly #tasks = new Map<number, { due: number; fn: () => void }>();

  constructor(startMs: number) {
    this.#now = startMs;
  }

  now(): number {
    return this.#now;
  }

  setTimeout(fn: () => void, ms: number): HouseEngineTimerHandle {
    const id = this.#nextId++;
    this.#tasks.set(id, { due: this.#now + Math.max(0, ms), fn });
    return {
      cancel: () => {
        this.#tasks.delete(id);
      },
    };
  }

  advance(ms: number): void {
    const target = this.#now + ms;
    while (true) {
      let nextId: number | null = null;
      let nextDue = Infinity;
      for (const [id, task] of this.#tasks) {
        if (task.due <= target && task.due < nextDue) {
          nextDue = task.due;
          nextId = id;
        }
      }
      if (nextId === null) break;
      const task = this.#tasks.get(nextId);
      this.#tasks.delete(nextId);
      this.#now = nextDue;
      task?.fn();
    }
    this.#now = target;
  }
}

function capInfo(overrides: Partial<HouseAutomationCapabilityInfo> = {}): HouseAutomationCapabilityInfo {
  return {
    deviceId: 'hdv_hall',
    capabilityId: 'hcp_light',
    deviceName: 'Hall Light',
    capabilityName: 'Light',
    roomName: 'Hall',
    entityId: null,
    engine: 'native',
    placement: 'room',
    deviceClass: 'everyday',
    ownerSetClass: false,
    available: true,
    readOnly: false,
    kind: 'light',
    seenWith: 'use',
    actedWith: 'use',
    meta: { deviceClass: null, unit: null, min: null, max: null, step: null },
    ...overrides,
  };
}

function capMapping(
  deviceKey: string,
  capabilityKey: string,
  info: HouseAutomationCapabilityInfo,
): HouseServiceCapabilityMapping {
  return { instanceId: 'hin_hue1', deviceKey, capabilityKey, info };
}

describe('HouseServiceAutomations', () => {
  it('runs through a server outage, buffers latest notice with occurredAt, persists runs, and catches up on reconnect', async () => {
    const dir = makeStateDir();
    const key = randomBytes(32);
    const timers = new FakeTimers(1_700_000_000_000);
    const store = new HouseStore({ stateDir: dir, sealingKey: key, now: () => timers.now() });
    const acted: Array<{ deviceKey: string; action: HouseActionCommand }> = [];
    const pushes: HousePushPayload[] = [];
    const states = new Map<string, HouseCapabilityState>();

    const sensor = capMapping(
      'motion-1',
      'motion',
      capInfo({
        deviceId: 'hdv_motion',
        capabilityId: 'hcp_motion',
        deviceName: 'Hall Motion',
        capabilityName: 'Motion',
        kind: 'binary',
        readOnly: true,
      }),
    );
    const lamp = capMapping('lamp-1', 'on', capInfo());
    const modeHelper: HouseHelperDefinition = {
      kind: 'mode',
      id: 'hhp_guest',
      name: 'Guest mode',
      initial: false,
    };

    const runner = new HouseServiceAutomations({
      store,
      act: async (req) => {
        acted.push({ deviceKey: req.deviceKey, action: req.action });
        return { outcome: 'done', errorCode: null, detail: null };
      },
      getNativeState: (i, d, c) => states.get(`${i}:${d}:${c}`) ?? null,
      emitPush: (p) => pushes.push(p),
      now: () => timers.now(),
      timers,
    });

    await runner.start();
    const entry: HouseAutomationEntry = {
      id: 'aut_hall_motion',
      enabled: true,
      program: {
        revision: 1,
        triggers: [{ kind: 'state', deviceId: 'hdv_motion', capabilityId: 'hcp_motion', to: 'on' }],
        conditions: [],
        steps: [
          {
            kind: 'capability',
            deviceId: 'hdv_hall',
            capabilityId: 'hcp_light',
            command: { kind: 'turn_on' },
            onError: 'continue',
          },
          { kind: 'helper', helperId: 'hhp_guest', operation: { op: 'mode_on' }, onError: 'continue' },
          { kind: 'notify', message: 'Motion spotted in the hall.', severity: 'info' },
        ],
        mode: 'restart',
        maxRunsPerHour: 60,
      },
    };

    // Initial sync with server connected.
    await runner.sync({
      automations: [entry],
      removedIds: [],
      sequences: [],
      scenes: [],
      capabilities: [sensor, lamp],
      helpers: [{ definition: modeHelper, state: { kind: 'mode', on: false, changedAt: timers.now() } }],
      spot: null,
      presence: {},
      climateLimits: null,
    });

    // Server disconnects (outage).
    runner.onServerDisconnected();
    pushes.length = 0;

    // First motion trigger during outage at t1.
    timers.advance(5_000);
    const t1 = timers.now();
    runner.onNativeStateChanged('hin_hue1', 'motion-1', 'motion', {
      available: true,
      stale: false,
      lastChanged: new Date(t1).toISOString(),
      on: true,
    });
    await runner.flush();
    expect(acted).toHaveLength(1);
    expect(acted[0]).toEqual({ deviceKey: 'lamp-1', action: { kind: 'turn_on' } });
    // Nothing pushed while server is disconnected.
    expect(pushes).toHaveLength(0);

    // Motion resets, then triggers again at t2: latest notice per automation wins.
    timers.advance(2_000);
    runner.onNativeStateChanged('hin_hue1', 'motion-1', 'motion', {
      available: true,
      stale: false,
      lastChanged: new Date(timers.now()).toISOString(),
      on: false,
    });
    timers.advance(3_000);
    const t2 = timers.now();
    runner.onNativeStateChanged('hin_hue1', 'motion-1', 'motion', {
      available: true,
      stale: false,
      lastChanged: new Date(t2).toISOString(),
      on: true,
    });
    await runner.flush();
    expect(acted).toHaveLength(2);

    // Server reconnects and calls sync with stale helper timestamp (t0 < t1).
    runner.onServerHello(true);
    const synced = await runner.sync({
      automations: [entry],
      removedIds: [],
      sequences: [],
      scenes: [],
      capabilities: [sensor, lamp],
      helpers: [{ definition: modeHelper, state: { kind: 'mode', on: false, changedAt: 1_700_000_000_000 } }],
      spot: null,
      presence: {},
      climateLimits: null,
    });

    // Local helper change (on: true) wins over server's older state via LWW changedAt.
    expect(synced.helpers.hhp_guest).toMatchObject({ kind: 'mode', on: true });
    // Both offline runs are returned for catch-up.
    expect(synced.unsyncedRuns).toHaveLength(2);
    // Only the latest notice for aut_hall_motion is returned, marked delayed with original t2 timestamp.
    expect(synced.pendingNotices).toHaveLength(1);
    expect(synced.pendingNotices[0]).toMatchObject({
      automationId: 'aut_hall_motion',
      occurredAt: t2,
      delayed: true,
    });

    // Acking runs and notices clears them from SQLite.
    expect(runner.ackRuns({ runIds: synced.unsyncedRuns.map((r) => r.runId) })).toEqual({ acked: 2 });
    expect(runner.ackNotices({ ownerKeys: synced.pendingNotices.map((n) => n.ownerKey) })).toEqual({
      acked: 1,
    });
    expect(store.listUnsyncedAutomationRuns()).toHaveLength(0);
    expect(store.listPendingNotices()).toHaveLength(0);

    await runner.stop();
    store.close();
  });

  it('stops an older-revision run at its next step and takes newest revisions before running queued triggers on reconnect', async () => {
    const dir = makeStateDir();
    const key = randomBytes(32);
    const timers = new FakeTimers(1_700_000_000_000);
    const store = new HouseStore({ stateDir: dir, sealingKey: key, now: () => timers.now() });
    const acted: string[] = [];

    const sensor = capMapping(
      'btn-1',
      'state',
      capInfo({
        deviceId: 'hdv_btn',
        capabilityId: 'hcp_btn',
        kind: 'binary',
        readOnly: true,
      }),
    );
    const lamp1 = capMapping('lamp-1', 'on', capInfo({ deviceId: 'hdv_l1', capabilityId: 'hcp_l1' }));
    const lamp2 = capMapping('lamp-2', 'on', capInfo({ deviceId: 'hdv_l2', capabilityId: 'hcp_l2' }));

    let releaseFirstStep!: () => void;
    const firstStepHeld = new Promise<void>((r) => {
      releaseFirstStep = r;
    });

    const runner = new HouseServiceAutomations({
      store,
      act: async (req) => {
        acted.push(`${req.deviceKey}:${req.action.kind}`);
        if (req.deviceKey === 'lamp-1') await firstStepHeld;
        return { outcome: 'done', errorCode: null, detail: null };
      },
      getNativeState: () => null,
      emitPush: () => undefined,
      now: () => timers.now(),
      timers,
    });
    await runner.start();

    const rev1: HouseAutomationEntry = {
      id: 'aut_seq',
      enabled: true,
      program: {
        revision: 1,
        triggers: [{ kind: 'state', deviceId: 'hdv_btn', capabilityId: 'hcp_btn', to: 'on' }],
        conditions: [],
        steps: [
          {
            kind: 'capability',
            deviceId: 'hdv_l1',
            capabilityId: 'hcp_l1',
            command: { kind: 'turn_on' },
            onError: 'continue',
          },
          {
            kind: 'capability',
            deviceId: 'hdv_l2',
            capabilityId: 'hcp_l2',
            command: { kind: 'turn_on' },
            onError: 'continue',
          },
        ],
        mode: 'ignore',
        maxRunsPerHour: 60,
      },
    };
    await runner.sync({
      automations: [rev1],
      removedIds: [],
      sequences: [],
      scenes: [],
      capabilities: [sensor, lamp1, lamp2],
      helpers: [],
      spot: null,
      presence: {},
      climateLimits: null,
    });

    // Start rev1 run; pause mid-step 1, then deliver rev2 disabling the automation.
    runner.onNativeStateChanged('hin_hue1', 'btn-1', 'state', {
      available: true,
      stale: false,
      lastChanged: new Date(timers.now()).toISOString(),
      on: true,
    });
    await Promise.resolve();
    expect(acted).toEqual(['lamp-1:turn_on']);

    const upsertPromise = runner.upsert({
      entry: { ...rev1, enabled: false, program: { ...rev1.program, revision: 2 } },
    });
    releaseFirstStep();
    const res = await upsertPromise;
    expect(res).toEqual({ automationId: 'aut_seq', revision: 2, stopped: true });
    // Step 2 (lamp-2) must never have run because rev2 stopped the rev1 run at its next step.
    expect(acted).toEqual(['lamp-1:turn_on']);

    // Now test reconnect sync gate: hello(syncAutomations: true) holds triggers until sync delivers rev3 (enabled: false).
    runner.onServerHello(true);
    runner.onNativeStateChanged('hin_hue1', 'btn-1', 'state', {
      available: true,
      stale: false,
      lastChanged: new Date(timers.now()).toISOString(),
      on: false,
    });
    runner.onNativeStateChanged('hin_hue1', 'btn-1', 'state', {
      available: true,
      stale: false,
      lastChanged: new Date(timers.now()).toISOString(),
      on: true,
    });
    await runner.sync({
      automations: [],
      removedIds: ['aut_seq'],
      sequences: [],
      scenes: [],
      capabilities: [sensor, lamp1, lamp2],
      helpers: [],
      spot: null,
      presence: {},
      climateLimits: null,
    });
    await runner.flush();
    expect(acted).toEqual(['lamp-1:turn_on']);

    await runner.stop();
    store.close();
  });

  it('switches overdue watering valves and sirens off FIRST after a restart and reports failed deadline shutoffs', async () => {
    const dir = makeStateDir();
    const key = randomBytes(32);
    const startMs = 1_700_000_000_000;
    const timers1 = new FakeTimers(startMs);
    const store1 = new HouseStore({ stateDir: dir, sealingKey: key, now: () => timers1.now() });

    const valve = capMapping(
      'valve-1',
      'valve',
      capInfo({
        deviceId: 'hdv_valve',
        capabilityId: 'hcp_valve',
        kind: 'valve',
        isWateringValve: true,
        wateringMaxRunSeconds: 600,
      }),
    );
    const siren = capMapping(
      'siren-1',
      'siren',
      capInfo({
        deviceId: 'hdv_siren',
        capabilityId: 'hcp_siren',
        kind: 'switch',
        isSiren: true,
      }),
    );

    // Persist mappings and two deadlines (one watering valve, one siren) directly before crash/restart.
    store1.replaceCapabilityMappings([valve, siren]);
    store1.saveDeadline({
      id: 'hdl_valve_1',
      kind: 'watering',
      deviceId: 'hdv_valve',
      capabilityId: 'hcp_valve',
      automationId: 'aut_water',
      runId: 'hrun_w1',
      startedAt: startMs,
      deadlineAt: startMs + 60_000,
      shutoffCommand: { kind: 'turn_off' },
    });
    store1.saveDeadline({
      id: 'hdl_siren_1',
      kind: 'siren',
      deviceId: 'hdv_siren',
      capabilityId: 'hcp_siren',
      automationId: 'aut_siren',
      runId: 'hrun_s1',
      startedAt: startMs,
      deadlineAt: startMs + 30_000,
      shutoffCommand: { kind: 'turn_off' },
    });
    store1.close();

    // Restart 5 minutes later (both deadlines overdue). Valve shutoff succeeds, siren shutoff fails.
    const timers2 = new FakeTimers(startMs + 300_000);
    const store2 = new HouseStore({ stateDir: dir, sealingKey: key, now: () => timers2.now() });
    const actions: Array<{ deviceKey: string; kind: string }> = [];
    const pushes: HousePushPayload[] = [];
    const runner2 = new HouseServiceAutomations({
      store: store2,
      act: async (req): Promise<HouseServiceActResult> => {
        actions.push({ deviceKey: req.deviceKey, kind: req.action.kind });
        if (req.deviceKey === 'siren-1') {
          return { outcome: 'failed', errorCode: 'not_answering', detail: null };
        }
        return { outcome: 'done', errorCode: null, detail: null };
      },
      getNativeState: () => null,
      emitPush: (p) => pushes.push(p),
      now: () => timers2.now(),
      timers: timers2,
    });

    const report = await runner2.start();
    expect(report?.enforcedDeadlines).toHaveLength(2);
    // Earliest deadline (siren at +30s) is switched off first, followed by valve (+60s).
    expect(actions.slice(0, 2)).toEqual([
      { deviceKey: 'siren-1', kind: 'turn_off' },
      { deviceKey: 'valve-1', kind: 'turn_off' },
    ]);
    // The engine tries a siren that wouldn't switch off again; nothing else is sent.
    expect(actions.every((a) => a.kind === 'turn_off')).toBe(true);
    // Valve deadline is cleared from SQLite, siren deadline stays persisted for retry!
    expect(store2.listDeadlines().map((d) => d.id)).toEqual(['hdl_siren_1']);

    // When server connects and syncs, the still-failing siren deadline alert is pushed immediately!
    runner2.onServerHello(true);
    await runner2.sync({
      automations: [],
      removedIds: [],
      sequences: [],
      scenes: [],
      capabilities: [valve, siren],
      helpers: [],
      spot: null,
      presence: {},
      climateLimits: null,
    });
    expect(
      pushes.some(
        (p) =>
          p.event === 'automation_deadline_failed' &&
          p.deadlineId === 'hdl_siren_1' &&
          p.kindOfDeadline === 'siren',
      ),
    ).toBe(true);

    await runner2.stop();
    store2.close();
  });

  it('runs a synced Whombat scene on the house service, picks up scene edits, and enforces run-time safety rules', async () => {
    const dir = makeStateDir();
    const store = new HouseStore({ stateDir: dir, sealingKey: randomBytes(32) });
    const timers = new FakeTimers(Date.parse('2026-04-12T18:00:00.000Z'));
    const acted: { deviceKey: string; action: HouseActionCommand }[] = [];
    const pushes: HousePushPayload[] = [];
    const states = new Map<string, HouseCapabilityState>();

    const sensor: HouseServiceCapabilityMapping = {
      instanceId: 'hin_hue1',
      deviceKey: 'motion-1',
      capabilityKey: 'motion',
      info: capInfo({
        deviceId: 'hdv_motion',
        capabilityId: 'hcp_motion',
        kind: 'binary',
        readOnly: true,
        seenWith: 'see',
        actedWith: 'none',
      }),
    };
    const lamp: HouseServiceCapabilityMapping = {
      instanceId: 'hin_hue1',
      deviceKey: 'lamp-1',
      capabilityKey: 'light',
      info: capInfo({ deviceId: 'hdv_hall', capabilityId: 'hcp_light', kind: 'light' }),
    };

    const runner = new HouseServiceAutomations({
      store,
      timers,
      now: () => timers.now(),
      act: async (req) => {
        acted.push({ deviceKey: req.deviceKey, action: req.action });
        return { outcome: 'done', errorCode: null, detail: null };
      },
      getNativeState: (i, d, c) => states.get(`${i}:${d}:${c}`) ?? null,
      emitPush: (p) => pushes.push(p),
    });
    await runner.start();

    const entry: HouseAutomationEntry = {
      id: 'aut_scene_house',
      enabled: true,
      program: {
        revision: 1,
        triggers: [{ kind: 'state', deviceId: 'hdv_motion', capabilityId: 'hcp_motion', to: 'on' }],
        conditions: [],
        steps: [{ kind: 'scene', sceneId: 'hsc_evening', onError: 'stop', skipUnavailable: false }],
        mode: 'ignore',
        maxRunsPerHour: 60,
      },
    };

    await runner.sync({
      automations: [entry],
      removedIds: [],
      sequences: [],
      scenes: [
        {
          id: 'hsc_evening',
          name: 'Evening',
          actions: [
            {
              deviceId: 'hdv_hall',
              capabilityId: 'hcp_light',
              command: { kind: 'turn_on', brightness: 40 },
            },
          ],
        },
      ],
      capabilities: [sensor, lamp],
      helpers: [],
      spot: null,
      presence: {},
      climateLimits: null,
    });

    await runner.runNow({ automationId: 'aut_scene_house' });
    await runner.flush();
    expect(acted).toEqual([{ deviceKey: 'lamp-1', action: { kind: 'turn_on', brightness: 40 } }]);

    // Editing the scene and resyncing updates what the house service runs.
    acted.length = 0;
    await runner.sync({
      automations: [entry],
      removedIds: [],
      sequences: [],
      scenes: [
        {
          id: 'hsc_evening',
          name: 'Evening',
          actions: [
            {
              deviceId: 'hdv_hall',
              capabilityId: 'hcp_light',
              command: { kind: 'turn_on', brightness: 85 },
            },
          ],
        },
      ],
      capabilities: [sensor, lamp],
      helpers: [],
      spot: null,
      presence: {},
      climateLimits: null,
    });

    await runner.runNow({ automationId: 'aut_scene_house' });
    await runner.flush();
    expect(acted).toEqual([{ deviceKey: 'lamp-1', action: { kind: 'turn_on', brightness: 85 } }]);

    // If the lamp becomes read-only at runtime, the scene step is refused instead of acting.
    acted.length = 0;
    pushes.length = 0;
    await runner.sync({
      automations: [entry],
      removedIds: [],
      sequences: [],
      scenes: [
        {
          id: 'hsc_evening',
          name: 'Evening',
          actions: [
            {
              deviceId: 'hdv_hall',
              capabilityId: 'hcp_light',
              command: { kind: 'turn_on', brightness: 85 },
            },
          ],
        },
      ],
      capabilities: [sensor, { ...lamp, info: { ...lamp.info, readOnly: true } }],
      helpers: [],
      spot: null,
      presence: {},
      climateLimits: null,
    });
    await runner.runNow({ automationId: 'aut_scene_house' });
    await runner.flush();
    expect(acted).toEqual([]);
    const runPush = pushes.find((p) => p.event === 'automation_run');
    expect(runPush && 'run' in runPush ? runPush.run.refusalCode : null).toBe('scene_action_not_allowed');

    await runner.stop();
    store.close();
  });
});
