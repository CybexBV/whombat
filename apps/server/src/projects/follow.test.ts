/**
 * The box looks for its own update while a landed step waits for Beta (docs/decisions/projects.md): every few minutes,
 * for the first while after the landing, and only for a step of Whombat's own repository.
 */
import { describe, expect, it } from 'vitest';
import { UPDATE_ASK_EVERY_MS, UPDATE_ASK_FOR_MS, updateAskDue, waitsForBeta } from './follow';
import { newMilestone } from './record';

const NOW = Date.parse('2026-12-14T12:00:00.000Z');
const ago = (ms: number) => new Date(NOW - ms).toISOString();

describe('asking for the update with a landed step', () => {
  it('asks every few minutes for the first while after the landing, then leaves it to the hourly look', () => {
    const landed = [ago(10 * 60_000)];
    expect(updateAskDue(landed, null, NOW)).toBe(true);
    expect(updateAskDue(landed, NOW - UPDATE_ASK_EVERY_MS + 1000, NOW)).toBe(false);
    expect(updateAskDue(landed, NOW - UPDATE_ASK_EVERY_MS, NOW)).toBe(true);
    expect(updateAskDue([ago(UPDATE_ASK_FOR_MS)], null, NOW)).toBe(false);
    expect(updateAskDue([ago(UPDATE_ASK_FOR_MS), ago(60_000)], null, NOW)).toBe(true);
    expect(updateAskDue([], null, NOW)).toBe(false);
    expect(updateAskDue(['not a time'], null, NOW)).toBe(false);
  });

  it('waits only for a step of Whombat’s own repository that landed and isn’t on the box yet', () => {
    const project = { repo: 'CybexBV/whombat', state: 'running' as const };
    const landed = newMilestone({
      stepId: 's1',
      stages: ['backend'],
      doneCheck: 'x',
      state: 'landed',
      landedCommit: 'a'.repeat(40),
      landedAt: ago(60_000),
    });
    expect(waitsForBeta(project, landed)).toBe(true);
    expect(waitsForBeta(project, { ...landed, repo: 'example/other' })).toBe(false);
    expect(waitsForBeta(project, { ...landed, runtime: false })).toBe(false);
    expect(waitsForBeta(project, { ...landed, state: 'in_beta' })).toBe(false);
    expect(waitsForBeta({ ...project, state: 'paused' }, landed)).toBe(false);
  });
});
