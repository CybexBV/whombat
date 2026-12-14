import { describe, expect, it } from 'vitest';
import type { ProjectMilestone } from '../db/schema/index';
import { newMilestone } from './record';
import { spanMs, timePhases, timeSteps } from './timing';

const SHA = 'abcdef1234567890abcdef1234567890abcdef12';
const T0 = '2026-12-14T10:00:00.000Z';
const at = (min: number) => new Date(Date.parse(T0) + min * 60_000).toISOString();

const step = (more: Partial<ProjectMilestone> = {}) =>
  newMilestone({ stepId: 's1', stages: ['backend'], doneCheck: 'works', ...more });
const building = (handoffs: ProjectMilestone['handoffs'] = {}) =>
  step({ state: 'running', stage: 'backend', handoffs: { buildAt: T0, ...handoffs } });
const handedOn = (handoffs: ProjectMilestone['handoffs'] = {}) =>
  building({ backendCommit: SHA, backendRound: 2, backendAt: at(10), ...handoffs });

describe('per-phase timing of a project’s steps', () => {
  it('keeps when a step’s build began and logs its end with the round', () => {
    const started = timePhases(step(), step({ state: 'running', stage: 'backend' }), at(0));
    expect(started.milestone.handoffs.buildAt).toBe(at(0));
    expect(started.ended).toEqual([]);
    const { ended, milestone } = timePhases(building(), handedOn(), at(10));
    expect(ended).toEqual([
      { stepId: 's1', phase: 'build', stage: 'backend', round: 2, outcome: 'passed', ms: 10 * 60_000 },
    ]);
    expect(milestone.handoffs.buildAt).toBe(T0);
  });

  it('times the review and the checks from the hand-on, each as it ends', () => {
    const reviewed = timePhases(handedOn(), handedOn({ backendReviewed: SHA }), at(13));
    expect(reviewed.ended).toEqual([
      expect.objectContaining({ phase: 'review', outcome: 'passed', round: 2, ms: 3 * 60_000 }),
    ]);
    const checked = timePhases(
      handedOn({ backendReviewed: SHA }),
      handedOn({ backendReviewed: SHA, backendChecked: SHA }),
      at(16),
    );
    expect(checked.ended).toEqual([
      expect.objectContaining({ phase: 'checks', outcome: 'passed', ms: 6 * 60_000 }),
    ]);
  });

  it('logs a failed review and starts the fix’s build; a red check fails only the checks', () => {
    const back = building({ backendCommit: null, fixWhy: 'review', buildAt: T0 });
    const failed = timePhases(handedOn(), back, at(14));
    expect(failed.ended).toEqual([expect.objectContaining({ phase: 'review', outcome: 'failed' })]);
    expect(failed.milestone.handoffs.buildAt).toBe(at(14));
    const red = timePhases(handedOn(), building({ backendCommit: null, fixWhy: 'ci' }), at(12));
    expect(red.ended).toEqual([
      expect.objectContaining({ phase: 'checks', outcome: 'failed', ms: 2 * 60_000 }),
    ]);
  });

  it('times the gate, the landing and the way to Beta', () => {
    const passed = handedOn({ backendReviewed: SHA, backendChecked: SHA });
    const gate = timePhases(
      passed,
      { ...passed, state: 'gate', handoffs: { ...passed.handoffs, ready: SHA } },
      at(20),
    );
    expect(gate.milestone.handoffs.gateAt).toBe(at(20));
    const atGate = gate.milestone;
    const landing = timePhases(atGate, { ...atGate, state: 'landing', approvedCommit: SHA }, at(21));
    expect(landing.ended).toEqual([
      expect.objectContaining({ phase: 'gate', outcome: 'passed', ms: 60_000 }),
    ]);
    expect(landing.milestone.handoffs.landingAt).toBe(at(21));
    const landed = timePhases(
      landing.milestone,
      { ...landing.milestone, state: 'landed', landedAt: at(51) },
      at(51),
    );
    expect(landed.ended).toEqual([
      expect.objectContaining({ phase: 'landing', outcome: 'passed', ms: 30 * 60_000 }),
    ]);
    const beta = timePhases(
      landed.milestone,
      { ...landed.milestone, state: 'in_beta', inBetaAt: at(57) },
      at(57),
    );
    expect(beta.ended).toEqual([expect.objectContaining({ phase: 'beta', ms: 6 * 60_000 })]);
    // A landing that didn't go through goes back to the builder.
    const again = timePhases(
      landing.milestone,
      {
        ...landing.milestone,
        state: 'running',
        handoffs: { ...landing.milestone.handoffs, backendCommit: null },
      },
      at(40),
    );
    expect(again.ended).toEqual([expect.objectContaining({ phase: 'landing', outcome: 'failed' })]);
  });

  it('carries only ids, states and numbers, and has no time for a start it never kept', () => {
    const { ended } = timeSteps([building({ buildAt: null })], [handedOn({ buildAt: null })], at(10));
    expect(ended).toEqual([expect.objectContaining({ phase: 'build', ms: null })]);
    expect(Object.keys(ended[0] ?? {}).sort()).toEqual([
      'ms',
      'outcome',
      'phase',
      'round',
      'stage',
      'stepId',
    ]);
    expect(spanMs(at(5), at(0))).toBeNull();
    expect(spanMs(undefined, at(0))).toBeNull();
  });
});
