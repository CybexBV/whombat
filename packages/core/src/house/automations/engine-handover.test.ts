/**
 * The engine where it meets the other engine and a restart: triggers held until the newest revisions, switch-off times
 * handed over by the other engine, and a running valve that keeps its switch-off time whatever a new turn-on does.
 */
import { describe, expect, it } from 'vitest';
import { cap, createHarness, makeEntry, stateOf, VALVE } from './__fixtures__/engine-harness.js';
import type { HouseAutomationDeadline } from './engine.js';

const waterFiveMinutes = (revision = 1) =>
  makeEntry('aut_water', {
    revision,
    triggers: [{ kind: 'schedule', schedule: { kind: 'interval', everyMinutes: 600 }, timeZone: 'UTC' }],
    steps: [
      {
        kind: 'capability',
        deviceId: 'hdv_v',
        capabilityId: 'hcp_v',
        command: { kind: 'turn_on' },
        durationSeconds: 300,
      },
    ],
  });

/** A valve watering for five minutes, one minute in. */
async function wateringValve(opts: Parameters<typeof createHarness>[1] = {}) {
  const h = createHarness('2026-06-21T10:00:00Z', opts);
  h.engine.syncCapabilities([{ info: VALVE, state: stateOf({ on: false }) }]);
  h.engine.syncAutomations([waterFiveMinutes()]);
  await h.engine.start();
  h.engine.triggerAutomation('aut_water', { skipConditions: true });
  await h.engine.flush();
  const [first] = h.engine.snapshotDeadlines();
  if (!first) throw new Error('expected a switch-off time');
  await h.clock.advance(60_000, () => h.engine.flush());
  return { h, first };
}

const turnOffs = (h: ReturnType<typeof createHarness>) =>
  h.calls.filter((c) => c.command.kind === 'turn_off').length;

describe('house automation engine: held triggers and deadlines from the other engine', () => {
  it('holds schedule and state starts, then starts only what the newest revision still has', async () => {
    const h = createHarness('2026-06-21T10:00:00Z');
    const light = cap({ deviceId: 'hdv_l', capabilityId: 'hcp_l' });
    const motion = cap({ deviceId: 'hdv_m', capabilityId: 'hcp_m', kind: 'binary', readOnly: true });
    h.engine.syncCapabilities([
      { info: light, state: stateOf({ on: false }) },
      { info: motion, state: stateOf({ on: false }) },
    ]);
    const turnOn = [
      {
        kind: 'capability' as const,
        deviceId: 'hdv_l',
        capabilityId: 'hcp_l',
        command: { kind: 'turn_on' as const },
      },
    ];
    h.engine.syncAutomations([
      makeEntry('aut_every', {
        triggers: [{ kind: 'schedule', schedule: { kind: 'interval', everyMinutes: 1 }, timeZone: 'UTC' }],
        steps: turnOn,
      }),
      makeEntry('aut_motion', {
        triggers: [{ kind: 'state', deviceId: 'hdv_m', capabilityId: 'hcp_m', to: 'on' }],
        steps: turnOn,
      }),
    ]);
    h.engine.holdTriggers(true);
    await h.engine.start();
    await h.clock.advance(61_000, () => h.engine.flush());
    h.engine.onStateChange({
      deviceId: 'hdv_m',
      capabilityId: 'hcp_m',
      state: stateOf({ on: true, lastChanged: new Date(h.clock.now()).toISOString() }),
    });
    await h.engine.flush();
    expect(h.calls).toHaveLength(0);
    expect(h.engine.triggerAutomation('aut_motion', { skipConditions: true })).toBe(true);
    await h.engine.flush();
    expect(h.calls).toHaveLength(1);

    // The newest revision of the motion automation no longer starts on motion: only the schedule one runs.
    h.engine.upsertAutomation(
      makeEntry('aut_motion', {
        revision: 2,
        triggers: [{ kind: 'event', deviceId: 'hdv_m', capabilityId: 'hcp_m' }],
        steps: turnOn,
      }),
    );
    h.engine.holdTriggers(false);
    await h.engine.flush();
    expect(h.events.filter((e) => e.kind === 'run_started').map((e) => e.automationId)).toEqual([
      'aut_motion',
      'aut_every',
    ]);
  });

  it('keeps and enforces a deadline the other engine handed over, and drops it when that engine clears it', async () => {
    const h = createHarness('2026-06-21T10:00:00Z');
    h.engine.syncCapabilities([{ info: VALVE, state: stateOf({ on: true }) }]);
    await h.engine.start();
    const handed: HouseAutomationDeadline = {
      id: 'hdl_server1',
      kind: 'watering',
      deviceId: 'hdv_v',
      capabilityId: 'hcp_v',
      automationId: 'aut_server',
      runId: 'hrun_server',
      startedAt: h.clock.now(),
      deadlineAt: h.clock.now() + 60_000,
      shutoffCommand: { kind: 'turn_off' },
    };
    await h.engine.adoptDeadline(handed, true);
    expect(h.deadlinesSet.map((d) => d.id)).toEqual(['hdl_server1']);
    await h.clock.advance(61_000, () => h.engine.flush());
    expect(h.calls.map((c) => [c.deviceId, c.command.kind, c.context.isDeadlineShutoff])).toEqual([
      ['hdv_v', 'turn_off', true],
    ]);
    expect(h.deadlinesCleared).toEqual([{ id: 'hdl_server1', reason: 'expired' }]);

    await h.engine.adoptDeadline({ ...handed, id: 'hdl_server2', deadlineAt: h.clock.now() + 60_000 }, true);
    await h.engine.dropDeadline('hdl_server2' as HouseAutomationDeadline['id']);
    await h.clock.advance(61_000, () => h.engine.flush());
    expect(h.calls).toHaveLength(1);
    expect(h.deadlinesCleared.at(-1)).toEqual({ id: 'hdl_server2', reason: 'cleared_elsewhere' });
  });
});

describe('house automation engine: a running valve keeps its switch-off time', () => {
  it('keeps it when a second turn-on doesn’t reach the valve', async () => {
    const { h, first } = await wateringValve();
    h.setExecuteHandler(async () => ({ outcome: 'failed', errorCode: 'not_answering' }));
    h.engine.triggerAutomation('aut_water', { skipConditions: true });
    await h.engine.flush();
    expect(h.engine.snapshotDeadlines().map((d) => d.id)).toEqual([first.id]);
    expect(h.deadlinesCleared.map((c) => c.id)).not.toContain(first.id);

    h.setExecuteHandler(async () => ({ outcome: 'done' }));
    await h.clock.advance(20 * 60_000, () => h.engine.flush());
    expect(turnOffs(h)).toBe(1);
    expect(h.deadlinesCleared.at(-1)).toEqual({ id: first.id, reason: 'expired' });
  });

  it('keeps it when a second turn-on is cut short by a newer revision', async () => {
    // The newer revision arrives while the second turn-on's switch-off time is being saved.
    let editOnSave: (() => void) | null = null;
    const { h, first } = await wateringValve({
      onDeadlineSetHook: () => {
        editOnSave?.();
        editOnSave = null;
      },
    });
    editOnSave = () => h.engine.upsertAutomation(waterFiveMinutes(2));
    h.engine.triggerAutomation('aut_water', { skipConditions: true });
    await h.engine.flush();
    expect(h.calls.filter((c) => c.command.kind === 'turn_on')).toHaveLength(1);
    expect(h.engine.snapshotDeadlines().map((d) => d.id)).toEqual([first.id]);
    expect(h.deadlinesCleared.map((c) => c.reason)).toEqual(['failed_start']);

    await h.clock.advance(20 * 60_000, () => h.engine.flush());
    expect(turnOffs(h)).toBe(1);
  });

  it('lets the new one replace it only once the turn-on went through', async () => {
    const { h, first } = await wateringValve();
    const order: string[] = [];
    h.setExecuteHandler(async (req) => {
      order.push(`act:${req.command.kind}:${h.deadlinesCleared.some((c) => c.id === first.id)}`);
      return { outcome: 'done' };
    });
    h.engine.triggerAutomation('aut_water', { skipConditions: true });
    await h.engine.flush();
    expect(order).toEqual(['act:turn_on:false']);
    expect(h.deadlinesCleared).toEqual([{ id: first.id, reason: 'replaced' }]);
    const [second] = h.engine.snapshotDeadlines();
    expect(second?.id).not.toBe(first.id);
    // Extended from when the valve first went on, as before.
    expect(second?.startedAt).toBe(first.startedAt);
  });

  it('keeps the later of two switch-off times a stop during a turn-on left, and drops the other', async () => {
    const h = createHarness('2026-06-21T10:00:00Z');
    h.engine.syncCapabilities([{ info: VALVE, state: stateOf({ on: true }) }]);
    const at = h.clock.now();
    const dl = (id: string, deadlineAt: number): HouseAutomationDeadline => ({
      id: id as HouseAutomationDeadline['id'],
      kind: 'watering',
      deviceId: 'hdv_v',
      capabilityId: 'hcp_v',
      automationId: 'aut_water',
      runId: 'hrun_1',
      startedAt: at,
      deadlineAt,
      shutoffCommand: { kind: 'turn_off' },
    });
    await h.engine.start({ deadlines: [dl('hdl_later', at + 240_000), dl('hdl_earlier', at + 120_000)] });
    expect(h.engine.snapshotDeadlines().map((d) => d.id)).toEqual(['hdl_later']);
    expect(h.deadlinesCleared).toEqual([{ id: 'hdl_earlier', reason: 'replaced' }]);
  });

  it('keeps a handed-over switch-off time in memory when saving it fails', async () => {
    const h = createHarness('2026-06-21T10:00:00Z', {
      onDeadlineSetHook: () => {
        throw new Error('disk full');
      },
    });
    h.engine.syncCapabilities([{ info: VALVE, state: stateOf({ on: true }) }]);
    await h.engine.start();
    const handed: HouseAutomationDeadline = {
      id: 'hdl_server' as HouseAutomationDeadline['id'],
      kind: 'watering',
      deviceId: 'hdv_v',
      capabilityId: 'hcp_v',
      automationId: 'aut_server',
      runId: 'hrun_server',
      startedAt: h.clock.now(),
      deadlineAt: h.clock.now() + 60_000,
      shutoffCommand: { kind: 'turn_off' },
    };
    await expect(h.engine.adoptDeadline(handed, true)).rejects.toThrow('disk full');
    expect(h.engine.snapshotDeadlines().map((d) => d.id)).toEqual(['hdl_server']);
    await h.clock.advance(61_000, () => h.engine.flush());
    expect(turnOffs(h)).toBe(1);
  });
});

describe('house automation engine: held starts and changed copies', () => {
  it('doesn’t start a changed copy now because the old copy’s schedule fired while held', async () => {
    const h = createHarness('2026-06-21T10:00:00Z');
    const light = cap({ deviceId: 'hdv_l', capabilityId: 'hcp_l' });
    h.engine.syncCapabilities([{ info: light, state: stateOf({ on: false }) }]);
    const turnOn = [
      {
        kind: 'capability' as const,
        deviceId: 'hdv_l',
        capabilityId: 'hcp_l',
        command: { kind: 'turn_on' as const },
      },
    ];
    h.engine.syncAutomations([
      makeEntry('aut_every', {
        triggers: [{ kind: 'schedule', schedule: { kind: 'interval', everyMinutes: 1 }, timeZone: 'UTC' }],
        steps: turnOn,
      }),
    ]);
    h.engine.holdTriggers(true);
    await h.engine.start();
    await h.clock.advance(61_000, () => h.engine.flush());
    expect(h.calls).toHaveLength(0);
    // The newest revision runs once a day only.
    h.engine.upsertAutomation(
      makeEntry('aut_every', {
        revision: 2,
        triggers: [{ kind: 'schedule', schedule: { kind: 'interval', everyMinutes: 1440 }, timeZone: 'UTC' }],
        steps: turnOn,
      }),
    );
    h.engine.holdTriggers(false);
    await h.engine.flush();
    expect(h.calls).toHaveLength(0);
  });
});
