/**
 * The house service's automations against the server's requests and its own restarts: one request at a time, each
 * action's time, triggers held until the newest revisions arrive, switch-off times the server hands over, valve and
 * siren alerts that survive a restart, runs from an outage, and presence that never goes back.
 */
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type {
  HouseAutomationCapabilityInfo,
  HouseAutomationDeadline,
  HouseAutomationEntry,
  HouseEngineTimerHandle,
  HouseEngineTimers,
  HouseServiceActResult,
  HouseServiceAutomationRunRecord,
  HouseServiceAutomationsSyncParams,
  HouseServiceCapabilityMapping,
} from '@whombat/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HousePushPayload } from '../host/host.js';
import { HouseStore } from '../store/store.js';
import { HouseServiceAutomations, type HouseServiceAutomationsOptions } from './runner.js';

const START = 1_700_000_000_000;
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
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
    return { cancel: () => void this.#tasks.delete(id) };
  }
  async advance(ms: number, settle: () => Promise<void>): Promise<void> {
    const target = this.#now + ms;
    for (;;) {
      const next = [...this.#tasks].filter(([, t]) => t.due <= target).sort((a, b) => a[1].due - b[1].due)[0];
      if (!next) break;
      this.#tasks.delete(next[0]);
      this.#now = next[1].due;
      next[1].fn();
      await settle();
    }
    this.#now = target;
    await settle();
  }
}

function info(overrides: Partial<HouseAutomationCapabilityInfo>): HouseAutomationCapabilityInfo {
  return {
    deviceId: 'hdv_hall',
    capabilityId: 'hcp_light',
    deviceName: 'Hall light',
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

const map = (deviceKey: string, i: HouseAutomationCapabilityInfo): HouseServiceCapabilityMapping => ({
  instanceId: 'hin_hub1',
  deviceKey,
  capabilityKey: 'main',
  info: i,
});

const LAMP = map('lamp', info({}));
const LOCK = map(
  'lock',
  info({
    deviceId: 'hdv_lock',
    capabilityId: 'hcp_lock',
    kind: 'lock',
    meta: { deviceClass: null, unit: null, min: null, max: null, step: null, doorKind: 'lock' },
  }),
);
const SIREN = map(
  'siren',
  info({ deviceId: 'hdv_siren', capabilityId: 'hcp_siren', kind: 'switch', isSiren: true }),
);
const VALVE = map(
  'valve',
  info({
    deviceId: 'hdv_valve',
    capabilityId: 'hcp_valve',
    kind: 'valve',
    isWateringValve: true,
    wateringMaxRunSeconds: 600,
  }),
);

function entry(id: string, program: Partial<HouseAutomationEntry['program']>): HouseAutomationEntry {
  return {
    id: id as HouseAutomationEntry['id'],
    enabled: true,
    program: {
      revision: 1,
      triggers: [],
      conditions: [],
      steps: [],
      mode: 'restart',
      maxRunsPerHour: 60,
      ...program,
    },
  };
}

const lampOn = {
  kind: 'capability' as const,
  deviceId: 'hdv_hall',
  capabilityId: 'hcp_light',
  command: { kind: 'turn_on' as const },
  onError: 'continue' as const,
};
const everyMinute = {
  kind: 'schedule' as const,
  schedule: { kind: 'interval' as const, everyMinutes: 1 },
  timeZone: 'UTC',
  dst: { skipped: 'shift' as const, repeated: 'once' as const },
};

function syncOf(over: Partial<HouseServiceAutomationsSyncParams> = {}): HouseServiceAutomationsSyncParams {
  return {
    automations: [],
    removedIds: [],
    sequences: [],
    scenes: [],
    capabilities: [LAMP, LOCK, SIREN, VALVE],
    helpers: [],
    spot: null,
    climateLimits: null,
    ...over,
  };
}

type Act = HouseServiceAutomationsOptions['act'];

function harness(opts: { dir?: string; timers?: FakeTimers; act?: Act; syncGateTimeoutMs?: number } = {}) {
  const dir = opts.dir ?? mkdtempSync(join(tmpdir(), 'whombat-house-sync-'));
  if (!opts.dir) dirs.push(dir);
  const timers = opts.timers ?? new FakeTimers(START);
  const store = new HouseStore({ stateDir: dir, sealingKey: KEY, now: () => timers.now() });
  const acts: Array<Parameters<Act>[0]> = [];
  const pushes: HousePushPayload[] = [];
  const runner = new HouseServiceAutomations({
    store,
    act: async (req) => {
      acts.push(req);
      return opts.act ? opts.act(req) : { outcome: 'done', errorCode: null, detail: null };
    },
    getNativeState: () => null,
    emitPush: (p) => pushes.push(p),
    now: () => timers.now(),
    timers,
    ...(opts.syncGateTimeoutMs !== undefined ? { syncGateTimeoutMs: opts.syncGateTimeoutMs } : {}),
  });
  const settle = () => runner.flush();
  return { dir, timers, store, runner, acts, pushes, settle };
}
const KEY = randomBytes(32);

const deadlinePushes = (pushes: HousePushPayload[], id: string) =>
  pushes.filter(
    (p): p is Extract<HousePushPayload, { event: 'automation_deadline_failed' }> =>
      p.event === 'automation_deadline_failed' && p.deadlineId === id,
  );

describe('house automations against the server', () => {
  it('answers the server one request at a time, so a helper saved during a sync stays', async () => {
    let release!: () => void;
    const held = new Promise<void>((r) => {
      release = r;
    });
    const h = harness({
      act: async () => {
        await held;
        return { outcome: 'done', errorCode: null, detail: null };
      },
    });
    await h.runner.start();
    const auto = entry('aut_hall', { steps: [lampOn] });
    await h.runner.sync(syncOf({ automations: [auto] }));
    await h.runner.runNow({ automationId: auto.id });

    // The sync waits for the running action; the helper arrives meanwhile and is answered after it.
    const syncing = h.runner.sync(syncOf({ automations: [auto] }));
    const helper = h.runner.applyRemoteHelper({
      helperId: 'hhp_guests',
      definition: { kind: 'mode', id: 'hhp_guests', name: 'Guests', initial: false },
    });
    release();
    await Promise.all([syncing, helper]);
    expect(h.store.listHelpers().map((x) => x.definition.id)).toEqual(['hhp_guests']);
    await h.runner.stop();
    h.store.close();
  });

  it('gives a door action 10 seconds to start and any other 20', async () => {
    const h = harness();
    await h.runner.start();
    const auto = entry('aut_night', {
      steps: [
        lampOn,
        {
          kind: 'capability',
          deviceId: 'hdv_lock',
          capabilityId: 'hcp_lock',
          command: { kind: 'door', command: 'lock' },
          onError: 'continue',
        },
      ],
    });
    await h.runner.sync(syncOf({ automations: [auto] }));
    await h.runner.runNow({ automationId: auto.id });
    await h.settle();
    expect(h.acts.map((a) => [a.deviceKey, a.notAfter - START])).toEqual([
      ['lamp', 20_000],
      ['lock', 10_000],
    ]);
    await h.runner.stop();
    h.store.close();
  });

  it('holds every trigger after a restart until the newest revisions arrive', async () => {
    const first = harness();
    await first.runner.start();
    await first.runner.sync(
      syncOf({
        automations: [
          entry('aut_old', { triggers: [everyMinute], steps: [lampOn] }),
          entry('aut_kept', { triggers: [everyMinute], steps: [lampOn] }),
        ],
      }),
    );
    await first.runner.stop();
    first.store.close();

    const h = harness({ dir: first.dir, timers: first.timers });
    await h.runner.start();
    await h.timers.advance(61_000, h.settle);
    expect(h.acts).toHaveLength(0);
    h.runner.onServerHello(true);
    await h.timers.advance(61_000, h.settle);
    expect(h.acts).toHaveLength(0);

    // The server moved aut_old away meanwhile: only aut_kept runs, once for what it held.
    await h.runner.sync(
      syncOf({
        automations: [entry('aut_kept', { triggers: [everyMinute], steps: [lampOn] })],
        removedIds: ['aut_old' as HouseAutomationEntry['id']],
      }),
    );
    await h.settle();
    expect(h.acts.map((a) => a.deviceKey)).toEqual(['lamp']);
    const started = h.store.listUnsyncedAutomationRuns().map((r) => r.automationId);
    expect(started).toEqual(['aut_kept']);
    await h.runner.stop();
    h.store.close();
  });

  it('lets held triggers go when no server says hello in time', async () => {
    const first = harness();
    await first.runner.start();
    await first.runner.sync(
      syncOf({ automations: [entry('aut_kept', { triggers: [everyMinute], steps: [lampOn] })] }),
    );
    await first.runner.stop();
    first.store.close();

    const h = harness({ dir: first.dir, timers: first.timers, syncGateTimeoutMs: 5 });
    await h.runner.start();
    await h.timers.advance(61_000, h.settle);
    await vi.waitFor(() => expect(h.acts.map((a) => a.deviceKey)).toEqual(['lamp']));
    await h.runner.stop();
    h.store.close();
  });

  it('switches off a valve the server turned on when the server is gone by then, and drops it when told', async () => {
    const h = harness();
    await h.runner.start();
    await h.runner.sync(syncOf());
    const handed = (id: string, inMs: number): HouseAutomationDeadline => ({
      id: id as HouseAutomationDeadline['id'],
      kind: 'watering',
      deviceId: 'hdv_valve',
      capabilityId: 'hcp_valve',
      automationId: 'aut_server',
      runId: 'hrun_server',
      startedAt: h.timers.now(),
      deadlineAt: h.timers.now() + inMs,
      shutoffCommand: { kind: 'turn_off' },
    });
    await h.runner.adoptDeadline(handed('hdl_srv1', 60_000), true);
    h.runner.onServerDisconnected();
    await h.timers.advance(61_000, h.settle);
    expect(h.acts.map((a) => [a.deviceKey, a.action.kind])).toEqual([['valve', 'turn_off']]);

    await h.runner.adoptDeadline(handed('hdl_srv2', 60_000), true);
    expect(await h.runner.dropDeadline({ deadlineId: 'hdl_srv2' as HouseAutomationDeadline['id'] })).toEqual({
      dropped: true,
    });
    // One cleared while this service didn't hear it: the server's next sync no longer lists it.
    await h.runner.adoptDeadline(handed('hdl_srv3', 60_000), true);
    await h.runner.sync(syncOf({ serverDeadlineIds: [] }));
    await h.timers.advance(61_000, h.settle);
    expect(h.acts).toHaveLength(1);
    expect(h.store.listDeadlines()).toEqual([]);
    await h.runner.stop();
    h.store.close();
  });

  it('keeps a switch-off time taken over after a sync arrived that doesn’t list it yet', async () => {
    let open = () => {};
    const lampWaits = new Promise<void>((resolve) => {
      open = resolve;
    });
    const h = harness({
      act: async (req) => {
        if (req.deviceKey === 'lamp') await lampWaits;
        return { outcome: 'done', errorCode: null, detail: null };
      },
    });
    await h.runner.start();
    const lamp = entry('aut_lamp', { steps: [lampOn] });
    await h.runner.sync(syncOf({ automations: [lamp] }));
    // A slow lamp keeps the server's next requests waiting, so the sync waits in line.
    await h.runner.runNow({ automationId: 'aut_lamp' as HouseAutomationEntry['id'] });
    await vi.waitFor(() => expect(h.acts).toHaveLength(1));
    const upserting = h.runner.upsert({ entry: lamp });
    const syncing = h.runner.sync(syncOf({ automations: [lamp], serverDeadlineIds: [] }));
    await h.runner.adoptDeadline(
      {
        id: 'hdl_fresh' as HouseAutomationDeadline['id'],
        kind: 'watering',
        deviceId: 'hdv_valve',
        capabilityId: 'hcp_valve',
        automationId: 'aut_server',
        runId: 'hrun_server',
        startedAt: h.timers.now(),
        deadlineAt: h.timers.now() + 60_000,
        shutoffCommand: { kind: 'turn_off' },
      },
      true,
    );
    open();
    await upserting;
    await syncing;
    expect(h.store.listDeadlines().map((d) => d.id)).toEqual(['hdl_fresh']);
    h.runner.onServerDisconnected();
    await h.timers.advance(61_000, h.settle);
    expect(h.acts.map((a) => [a.deviceKey, a.action.kind])).toEqual([
      ['lamp', 'turn_on'],
      ['valve', 'turn_off'],
    ]);
    await h.runner.stop();
    h.store.close();
  });

  it('keeps and sends a notice from a run that a sync’s newer helper value started', async () => {
    const h = harness();
    await h.runner.start();
    const guests = { kind: 'mode' as const, id: 'hhp_guests', name: 'Guests', initial: false };
    const auto = entry('aut_guests', {
      triggers: [{ kind: 'helper', helperId: 'hhp_guests', change: 'mode', to: true } as never],
      steps: [lampOn, { kind: 'notify', message: 'Guests are here.', severity: 'info' } as never],
    });
    const helper = (on: boolean, changedAt: number) => [
      { definition: guests as never, state: { kind: 'mode' as const, on, changedAt } },
    ];
    await h.runner.sync(syncOf({ automations: [auto], helpers: helper(false, START) }));
    // The server's newer value starts the automation inside the next sync.
    await h.runner.sync(syncOf({ automations: [auto], helpers: helper(true, START + 1) }));
    await h.settle();
    expect(h.acts).toHaveLength(1);
    const sent = h.pushes.filter((p) => p.event === 'automation_notice');
    expect(sent).toHaveLength(1);
    expect(h.store.listPendingNotices().map((n) => n.automationId)).toEqual(['aut_guests']);
    await h.runner.stop();
    h.store.close();
  });

  it('tells the server once that a siren won’t go off, and that it is off after a restart', async () => {
    const siren: HouseAutomationDeadline = {
      id: 'hdl_siren' as HouseAutomationDeadline['id'],
      kind: 'siren',
      deviceId: 'hdv_siren',
      capabilityId: 'hcp_siren',
      automationId: 'aut_alarm',
      runId: 'hrun_alarm',
      startedAt: START,
      deadlineAt: START + 30_000,
      shutoffCommand: { kind: 'turn_off' },
    };
    const failing = harness({
      act: async (): Promise<HouseServiceActResult> => ({
        outcome: 'failed',
        errorCode: 'not_answering',
        detail: null,
      }),
    });
    failing.store.replaceCapabilityMappings([SIREN]);
    failing.store.saveDeadline(siren);
    await failing.runner.start();
    failing.runner.onServerHello(false);
    await failing.timers.advance(5 * 60_000, failing.settle);
    expect(failing.acts.length).toBeGreaterThan(2);
    expect(deadlinePushes(failing.pushes, 'hdl_siren').map((p) => p.resolved ?? false)).toEqual([false]);
    await failing.runner.stop();
    failing.store.close();

    // Restarted with the siren answering again: it goes off at once, and the server hears it after its sync.
    const h = harness({ dir: failing.dir, timers: failing.timers });
    await h.runner.start();
    expect(h.acts.map((a) => [a.deviceKey, a.action.kind])).toEqual([['siren', 'turn_off']]);
    expect(h.pushes).toEqual([]);
    h.runner.onServerHello(true);
    await h.runner.sync(syncOf());
    expect(deadlinePushes(h.pushes, 'hdl_siren').map((p) => p.resolved)).toEqual([true]);
    expect(h.runner.ackDeadlines({ deadlineIds: [siren.id] })).toEqual({ acked: 1 });
    expect(h.store.listFailedDeadlines()).toEqual([]);
    await h.runner.stop();
    h.store.close();
  });

  it('closes runs a restart cut short and hands over finished runs a page at a time', async () => {
    const h = harness();
    const run = (n: number, finished: boolean): HouseServiceAutomationRunRecord => ({
      runId: `hrun_${String(n).padStart(4, '0')}`,
      automationId: 'aut_hall' as HouseServiceAutomationRunRecord['automationId'],
      sequenceId: null,
      revision: 1,
      triggerKind: 'state',
      status: finished ? 'succeeded' : 'running',
      startedAt: START - 1_000_000 + n,
      finishedAt: finished ? START - 1_000_000 + n + 1 : null,
      steps: [],
    });
    for (let n = 0; n < 250; n++) h.store.saveAutomationRun(run(n, true), false);
    h.store.saveAutomationRun(run(250, false), false);
    await h.runner.start();

    const res = await h.runner.sync(syncOf());
    expect(res.unsyncedRuns).toHaveLength(200);
    const next = h.runner.ackRuns({ runIds: res.unsyncedRuns.map((r) => r.runId), page: true }).next ?? [];
    expect(next).toHaveLength(51);
    expect(next.at(-1)).toMatchObject({
      runId: 'hrun_0250',
      status: 'stopped',
      stopReason: 'house_restarted',
    });
    expect(h.runner.ackRuns({ runIds: next.map((r) => r.runId), page: true }).next).toEqual([]);
    await h.runner.stop();
    h.store.close();
  });

  it('never lets an older presence replace a newer one', async () => {
    const h = harness();
    await h.runner.start();
    expect(await h.runner.updatePresence({ all: { prn_noor: 'away' }, version: 20 })).toEqual({
      applied: true,
    });
    await h.runner.sync(syncOf({ presence: { prn_noor: 'home' }, presenceVersion: 10 }));
    expect(h.store.getAutomationPresence()).toEqual({ prn_noor: 'away' });
    expect(await h.runner.updatePresence({ all: { prn_noor: 'home' }, version: 5 })).toEqual({
      applied: false,
    });
    await h.runner.sync(syncOf({ presence: { prn_noor: 'home' }, presenceVersion: 30 }));
    expect(h.store.getAutomationPresence()).toEqual({ prn_noor: 'home' });
    await h.runner.stop();
    h.store.close();
  });
});
