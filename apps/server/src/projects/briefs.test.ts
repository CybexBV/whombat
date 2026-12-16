import { describe, expect, it } from 'vitest';
import type { ProjectMilestone } from '../db/schema/index';
import { SUBAGENT_MARK } from '../t3code/subagents';
import { leadBrief, pathsLines } from './drive';
import { newMilestone, reviewNotesOf } from './record';
import {
  LANDING_OWN_WAIT_MS,
  OWN_WAIT_MS,
  ownWaitLimit,
  reviewBrief,
  reviewChecklist,
  tellMessage,
} from './stages';

const SHA = 'abcdef1234567890abcdef1234567890abcdef12';
const step = (more: Partial<ProjectMilestone> = {}) =>
  newMilestone({
    stepId: 's1',
    stages: ['backend'],
    doneCheck: 'works',
    state: 'running',
    stage: 'backend',
    ...more,
  });
const project = (m: ProjectMilestone) => ({
  title: 'Export',
  brief: { goal: 'Export invoices' },
  milestones: [m],
  sensitive: ['src/keys/'],
  repo: 'o/r',
});

describe('fewer, real review rounds', () => {
  it('fails a review only for real defects from the first round on, and runs only the tests it needs', () => {
    const m = step();
    for (const round of [1, 2]) {
      const brief = reviewBrief(project(m), m, 'backend', SHA, 'Build the export', round);
      expect(brief).toContain('only for real defects');
      expect(brief).toContain('notes the builder may take');
      expect(brief).toContain('never the whole suite');
    }
  });

  it('gives the builder the reviewer’s own checklist, and helpers for independent parts', () => {
    const m = step();
    const brief = leadBrief(project(m), m, 'Build the export', 1);
    expect(brief).toContain('second reviewer’s checklist');
    for (const line of reviewChecklist(project(m), m)) expect(brief).toContain(line);
    expect(brief).toContain('src/keys/');
    expect(brief).toContain(SUBAGENT_MARK);
  });

  it('tells a builder whose step names its folders to keep to them, as other projects may work beside it', () => {
    const m = step({ paths: ['apps/web'] });
    expect(pathsLines(m).join('\n')).toContain('apps/web');
    expect(leadBrief(project(m), m, 'Build the export', 1)).toContain(
      'Other work may go on in this repository',
    );
    expect(pathsLines(step())).toEqual([]);
  });
});

describe('a passing review’s notes', () => {
  it('keeps what it noted under its Notes heading, else its report, cut short', () => {
    expect(reviewNotesOf('No blocking problems.\n\n**Notes:**\n- rename `x` in src/a.ts:12')).toBe(
      '- rename `x` in src/a.ts:12',
    );
    expect(reviewNotesOf('One borderline point: src/a.ts:12 retries forever.')).toContain('src/a.ts:12');
    expect(reviewNotesOf('  ')).toBeNull();
    expect(reviewNotesOf('x'.repeat(5000))?.length).toBeLessThan(1300);
  });

  it('reaches the next stage’s builder, by its line or a new builder’s brief', () => {
    const m = step({
      stages: ['backend', 'frontend'],
      stage: 'frontend',
      handoffs: { backendNotes: '- src/a.ts:12 retries forever' },
    });
    expect(tellMessage(m, 'go:frontend')).toContain('src/a.ts:12');
    expect(leadBrief(project(m), m, 'Build the export', 1)).toContain('src/a.ts:12');
    expect(tellMessage({ ...m, handoffs: {} }, 'go:frontend')).not.toContain('noted');
  });
});

describe('a landing builder waiting on its own command', () => {
  it('counts as work for 90 minutes while the step lands, and 30 otherwise', () => {
    expect(ownWaitLimit({ state: 'landing' })).toBe(LANDING_OWN_WAIT_MS);
    expect(LANDING_OWN_WAIT_MS).toBe(90 * 60_000);
    expect(ownWaitLimit({ state: 'running' })).toBe(OWN_WAIT_MS);
  });
});
