/**
 * The engine where it meets the other engine and a restart: triggers held until the newest revisions, and switch-off
 * times handed over by the other engine.
 */
import { describe, expect, it } from 'vitest';
import { cap, createHarness, makeEntry, stateOf, VALVE } from './__fixtures__/engine-harness.js';
import type { HouseAutomationDeadline } from './engine.js';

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
