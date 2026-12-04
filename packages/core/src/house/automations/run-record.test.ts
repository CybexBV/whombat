import { describe, expect, it } from 'vitest';
import { HouseRunRecorder } from './run-record.js';

const start = (runId: string, at = 1_000) =>
  ({
    kind: 'run_started',
    runId,
    automationId: 'aut_garden',
    sequenceId: null,
    revision: 3,
    triggerKind: 'time',
    at,
  }) as const;

describe('house run records', () => {
  it('records a run from start to finish with its steps and target info', () => {
    const r = new HouseRunRecorder();
    expect(r.apply(start('run_1'))?.finished).toBe(false);
    r.apply({
      kind: 'step_executed',
      runId: 'run_1',
      automationId: 'aut_garden',
      stepIndex: 0,
      actionKind: 'capability',
      outcome: 'done',
      deviceId: 'hdv_hall',
      capabilityId: 'hcp_hall',
      commandKind: 'set_brightness',
      brightness: 60,
      at: 1_100,
    });
    r.apply({
      kind: 'step_executed',
      runId: 'run_1',
      automationId: 'aut_garden',
      stepIndex: 1,
      actionKind: 'scene',
      outcome: 'done',
      sceneId: 'hsc_evening',
      targets: [{ deviceId: 'hdv_kitchen', capabilityId: 'hcp_kitchen', commandKind: 'turn_on' }],
      at: 1_150,
    });
    expect(r.running('aut_garden')).toHaveLength(1);
    const done = r.apply({
      kind: 'run_completed',
      runId: 'run_1',
      automationId: 'aut_garden',
      sequenceId: null,
      at: 1_200,
    });
    expect(done?.finished).toBe(true);
    expect(done?.record).toMatchObject({ status: 'succeeded', revision: 3, finishedAt: 1_200 });
    expect(done?.record.steps).toEqual([
      expect.objectContaining({
        stepIndex: 0,
        outcome: 'succeeded',
        deviceId: 'hdv_hall',
        capabilityId: 'hcp_hall',
        commandKind: 'set_brightness',
        brightness: 60,
      }),
      expect.objectContaining({
        stepIndex: 1,
        actionKind: 'scene',
        outcome: 'succeeded',
        sceneId: 'hsc_evening',
        targets: [{ deviceId: 'hdv_kitchen', capabilityId: 'hcp_kitchen', commandKind: 'turn_on' }],
      }),
    ]);
    expect(r.running()).toHaveLength(0);
  });

  it('marks a refused step and a run stopped for a newer revision', () => {
    const r = new HouseRunRecorder();
    r.apply(start('run_2'));
    r.apply({
      kind: 'step_refused',
      runId: 'run_2',
      automationId: 'aut_garden',
      stepIndex: 1,
      code: 'foreign_house_action_refused',
      at: 1_100,
    });
    const refused = r.apply({
      kind: 'run_completed',
      runId: 'run_2',
      automationId: 'aut_garden',
      sequenceId: null,
      at: 1_150,
    });
    expect(refused?.record).toMatchObject({ status: 'failed', refusalCode: 'foreign_house_action_refused' });

    r.apply(start('run_3'));
    const stopped = r.apply({
      kind: 'run_stopped',
      runId: 'run_3',
      automationId: 'aut_garden',
      sequenceId: null,
      reason: 'revision_changed',
      at: 1_300,
    });
    expect(stopped?.record).toMatchObject({ status: 'stopped', stopReason: 'revision_changed' });
  });

  it('counts a run its own loop or step budget stopped as failed', () => {
    const r = new HouseRunRecorder();
    for (const reason of ['repeat_limit_reached', 'step_budget_exceeded'] as const) {
      r.apply(start(`run_${reason}`));
      const ended = r.apply({
        kind: 'run_stopped',
        runId: `run_${reason}`,
        automationId: 'aut_garden',
        sequenceId: null,
        reason,
        at: 1_400,
      });
      expect(ended?.record).toMatchObject({ status: 'failed', stopReason: reason });
    }
  });

  it('ignores events about runs it never saw start', () => {
    const r = new HouseRunRecorder();
    expect(
      r.apply({ kind: 'run_completed', runId: 'run_x', automationId: null, sequenceId: null, at: 1 }),
    ).toBeNull();
    expect(r.apply({ kind: 'run_ignored', automationId: null, sequenceId: null, at: 1 })).toBeNull();
  });
});
