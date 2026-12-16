import type { PlanStep } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { planFocus, planFrame, runFrame } from './cardFrame';
import { THREAD_STAGE_WORDS, threadRowLabel, threadStage, threadStageWord } from './chat/stage';

const step = (n: number, state: PlanStep['state'], over: Partial<PlanStep> = {}): PlanStep =>
  ({
    id: `stp_${n}`,
    title: `Step ${n}`,
    state,
    stateLabel: state,
    runId: null,
    approvalId: null,
    automationRunId: null,
    dispatchId: null,
    note: null,
    updatedAt: null,
    refs: { runNumber: null, approvalNumber: null, automationRunNumber: null },
    ...over,
  }) as PlanStep;

const plan = (steps: PlanStep[]) => ({
  title: 'Invoice PDF export',
  steps,
  updatedAt: '2026-09-23T09:22:00Z',
});

describe('a thread’s stage', () => {
  it('reads only the flags, what waits first', () => {
    expect(threadStage({ waiting: true, working: true, handedOver: true })).toBe('waiting');
    expect(threadStage({ working: true, handedOver: true })).toBe('working');
    expect(threadStage({ handedOver: true })).toBe('handedOver');
    expect(threadStage({ settled: { at: '2026-09-23T09:00:00Z', how: 'person' } })).toBe('settled');
    // No flag is not Settled.
    expect(threadStage({})).toBeNull();
    expect(threadStage(null)).toBeNull();
  });

  it('names the assistant while it works and says every fact once to screen readers', () => {
    expect(threadStageWord('working', 'Neo')).toBe('Neo is working');
    const label = threadRowLabel({
      replies: '3 replies',
      stage: 'waiting',
      assistant: 'Neo',
      unread: 'New replies',
    });
    expect(label).toContain('3 replies');
    expect(label).toContain('New replies');
    expect(label).toContain(THREAD_STAGE_WORDS.waiting);
    expect(label.split('Waiting for you')).toHaveLength(2);
  });
});

describe('a plan card’s head', () => {
  it('names the step at work', () => {
    const f = planFrame(
      plan([step(1, 'done'), step(2, 'active', { title: 'Build the export endpoint' })]),
      'Neo',
    );
    expect(f).toMatchObject({ mark: 'working', word: 'Neo is working', title: 'Invoice PDF export' });
    expect(f.sentence).toContain('build the export endpoint');
    expect(planFocus(plan([step(1, 'active')]))?.kind).toBe('active');
    // A name's capitals stay in the sentence.
    expect(planFrame(plan([step(1, 'active', { title: 'PDF library' })]), 'Neo').sentence).toContain('PDF');
  });

  it('names the step that waits for the person, with its own note', () => {
    const steps = [step(1, 'done'), step(2, 'gate', { note: 'Waiting for your go' }), step(3, 'active')];
    const f = planFrame(plan(steps), 'Neo');
    expect(f.mark).toBe('waiting');
    expect(f.sentence).toBe('Waiting for your go');
    expect(planFocus(plan(steps))?.step.id).toBe('stp_2');
  });

  it('says a blocked step and a finished plan', () => {
    expect(planFrame(plan([step(1, 'blocked')]), 'Neo')).toMatchObject({ mark: 'failed', word: 'Blocked' });
    expect(planFrame(plan([step(1, 'done'), step(2, 'cancelled')]), 'Neo')).toMatchObject({
      mark: 'done',
      sentence: null,
    });
    expect(planFrame(plan([step(1, 'queued')]), 'Neo').mark).toBe('queued');
  });
});

describe('a run card’s head', () => {
  it('says what it does now as a sentence', () => {
    const f = runFrame({
      status: 'live',
      title: 'Address review',
      activity: 'running the tests',
      summary: null,
      startedAt: '2026-09-23T09:00:00Z',
      finishedAt: null,
    });
    expect(f).toMatchObject({ mark: 'working', sentence: 'Now: running the tests.' });
    expect(f.label).toContain('Address review');
  });
});
