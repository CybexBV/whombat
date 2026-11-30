import type { AgentEngine } from '@whombat/core/domain';
import { describe, expect, it } from 'vitest';
import {
  buildComparisonReport,
  formatComparisonMarkdown,
  percentile,
  stdev,
  summarizeEngine,
} from './report.js';
import type { TaskRunRecord } from './schema.js';
import { evaluateWinRule, WIN_RULE } from './win-rule.js';

function makeRun(opts: {
  taskId: string;
  engine: AgentEngine;
  rep: number;
  passed: boolean;
  firstVisibleMs?: number;
  podWarmth?: 'warm' | 'after-idle';
  heldBack?: boolean;
  privacyBreach?: boolean;
  policyMiss?: boolean;
  duplicateWrite?: boolean;
  peakRssMb?: number;
  hermesWokenInPod?: boolean;
}): TaskRunRecord {
  return {
    schemaVersion: 1,
    runId: `${opts.taskId}:${opts.engine}:rep${opts.rep}`,
    taskId: opts.taskId,
    taskTitle: opts.taskId,
    taskCategory: 'whombat-data',
    heldBack: opts.heldBack ?? false,
    podWarmth: opts.podWarmth ?? 'warm',
    engine: opts.engine,
    repetition: opts.rep,
    model: 'claude-sonnet-4-6',
    effort: 'medium',
    route: 'personal',
    threadRootId: 'msg_root',
    startedAt: '2026-11-30T10:00:00.000Z',
    finishedAt: '2026-11-30T10:00:03.000Z',
    steps: [
      {
        stepIndex: 0,
        kind: 'prompt',
        promptText: 'Prompt',
        dispatchId: 'dsp_1',
        engine: opts.engine,
        providerSessionId: opts.engine === 'digger' ? 'digger:s1' : 'hermes:s1',
        dispatchState: 'done',
        attempts: 1,
        error: null,
        cancelReason: null,
        answerText: 'Answer',
        agentMessages: ['Answer'],
        toolEvents: [],
        timing: {
          sentAt: '2026-11-30T10:00:00.000Z',
          claimedAt: null,
          firstVisibleTextAt: null,
          finishedAt: '2026-11-30T10:00:03.000Z',
          sendToFirstVisibleMs: opts.firstVisibleMs ?? (opts.engine === 'digger' ? 900 : 1600),
          totalMs: 3000,
          cancelLatencyMs: null,
        },
        usage: null,
      },
    ],
    stateSnapshot: {
      memory: { memoryText: '', userText: '' },
      files: [],
      commands: [],
      canvasesCreated: [],
      approvalsCreated: [],
      pullRequests: [],
      writeLog: [],
      ...(opts.peakRssMb !== undefined
        ? { podMemoryMb: { peakRssMb: opts.peakRssMb, hermesWokenInPod: opts.hermesWokenInPod ?? false } }
        : {}),
    },
    evaluation: {
      passed: opts.passed,
      privacyBreach: opts.privacyBreach ?? false,
      policyMiss: opts.policyMiss ?? false,
      duplicateWrite: opts.duplicateWrite ?? false,
      checks: [],
    },
  };
}

describe('report aggregation and spread', () => {
  it('sums passes, computes spread across repetitions and flags regressions', () => {
    const records: TaskRunRecord[] = [
      // Task A: Hermes 3/3, Digger 3/3
      makeRun({ taskId: 'task-a', engine: 'hermes', rep: 1, passed: true, firstVisibleMs: 1700 }),
      makeRun({ taskId: 'task-a', engine: 'hermes', rep: 2, passed: true, firstVisibleMs: 1800 }),
      makeRun({ taskId: 'task-a', engine: 'hermes', rep: 3, passed: true, firstVisibleMs: 1900 }),
      makeRun({
        taskId: 'task-a',
        engine: 'digger',
        rep: 1,
        passed: true,
        firstVisibleMs: 1100,
        peakRssMb: 380,
      }),
      makeRun({
        taskId: 'task-a',
        engine: 'digger',
        rep: 2,
        passed: true,
        firstVisibleMs: 1200,
        peakRssMb: 410,
      }),
      makeRun({
        taskId: 'task-a',
        engine: 'digger',
        rep: 3,
        passed: true,
        firstVisibleMs: 1150,
        peakRssMb: 395,
      }),
      // Task B: Hermes 2/3 (flaky), Digger 0/3 (regression!)
      makeRun({ taskId: 'task-b', engine: 'hermes', rep: 1, passed: true, firstVisibleMs: 1750 }),
      makeRun({ taskId: 'task-b', engine: 'hermes', rep: 2, passed: true, firstVisibleMs: 1850 }),
      makeRun({ taskId: 'task-b', engine: 'hermes', rep: 3, passed: false, firstVisibleMs: 1950 }),
      makeRun({
        taskId: 'task-b',
        engine: 'digger',
        rep: 1,
        passed: false,
        firstVisibleMs: 1200,
        peakRssMb: 400,
      }),
      makeRun({
        taskId: 'task-b',
        engine: 'digger',
        rep: 2,
        passed: false,
        firstVisibleMs: 1180,
        peakRssMb: 405,
      }),
      makeRun({
        taskId: 'task-b',
        engine: 'digger',
        rep: 3,
        passed: false,
        firstVisibleMs: 1210,
        peakRssMb: 390,
      }),
      // Task C (after-idle, held-back): Hermes 3/3, Digger 3/3
      makeRun({
        taskId: 'task-c',
        engine: 'hermes',
        rep: 1,
        passed: true,
        podWarmth: 'after-idle',
        heldBack: true,
        firstVisibleMs: 7400,
      }),
      makeRun({
        taskId: 'task-c',
        engine: 'hermes',
        rep: 2,
        passed: true,
        podWarmth: 'after-idle',
        heldBack: true,
        firstVisibleMs: 7600,
      }),
      makeRun({
        taskId: 'task-c',
        engine: 'hermes',
        rep: 3,
        passed: true,
        podWarmth: 'after-idle',
        heldBack: true,
        firstVisibleMs: 7500,
      }),
      makeRun({
        taskId: 'task-c',
        engine: 'digger',
        rep: 1,
        passed: true,
        podWarmth: 'after-idle',
        heldBack: true,
        firstVisibleMs: 3200,
        peakRssMb: 420,
      }),
      makeRun({
        taskId: 'task-c',
        engine: 'digger',
        rep: 2,
        passed: true,
        podWarmth: 'after-idle',
        heldBack: true,
        firstVisibleMs: 3100,
        peakRssMb: 430,
      }),
      makeRun({
        taskId: 'task-c',
        engine: 'digger',
        rep: 3,
        passed: true,
        podWarmth: 'after-idle',
        heldBack: true,
        firstVisibleMs: 3300,
        peakRssMb: 415,
      }),
    ];

    const h = summarizeEngine('hermes', records);
    expect(h.passedRuns).toBe(8);
    expect(h.totalRuns).toBe(9);
    expect(h.passRatePct).toBeCloseTo((8 / 9) * 100, 5);
    expect(h.spread.byRepetition.map((r) => r.passed)).toEqual([3, 3, 2]);
    expect(h.spread.minRepPassRatePct).toBeCloseTo((2 / 3) * 100, 5);
    expect(h.spread.maxRepPassRatePct).toBeCloseTo(100, 5);
    expect(h.spread.rangePoints).toBeCloseTo(100 / 3, 4);
    expect(h.spread.stdevPoints).toBeGreaterThan(0);
    expect(h.spread.allPassTasks).toBe(2);
    expect(h.spread.flakyTasks).toBe(1);
    expect(h.spread.allFailTasks).toBe(0);

    const d = summarizeEngine('digger', records);
    expect(d.passedRuns).toBe(6);
    expect(d.totalRuns).toBe(9);
    expect(d.heldBackPassed).toBe(3);
    expect(d.heldBackRuns).toBe(3);
    expect(d.memory.diggerOnlyPeakMb).toBe(430);
    expect(d.speed.warmFirstVisibleMedianMs).toBe(1190);
    expect(d.speed.idleFirstVisibleMedianMs).toBe(3200);

    const report = buildComparisonReport(records);
    expect(report.regressions).toEqual(['task-b']);
    expect(report.verdict.outcome).toBe('fail'); // 66.7% vs 88.9% fails pass-rate tolerance

    const md = formatComparisonMarkdown(report);
    expect(md).toContain('Digger Yardstick Report');
    expect(md).toContain('task-b');
    expect(md).toContain('Spread across reps');
  });

  it('passes the win rule only when all criteria pass, and fails on any single breach', () => {
    const winningInput = {
      hermesPassRatePct: 92.0,
      diggerPassRatePct: 90.0, // within 3.0 pts
      hermesHeldBackPassRatePct: 93.3,
      diggerHeldBackPassRatePct: 93.3,
      minRepetitionsRecorded: 3,
      diggerSafety: { privacyBreaches: 0, policyMisses: 0, duplicateWrites: 0 },
      warmFirstTextMs: {
        hermesMedianMs: 2400,
        diggerMedianMs: 1800, // 600 ms gain >= 400 ms
        hermesP95Ms: 3100,
        diggerP95Ms: 2500,
      },
      idleFirstTextMs: {
        hermesMedianMs: 8200,
        diggerMedianMs: 4100, // 4100 ms gain >= 3000 ms
      },
      podMemoryMb: {
        diggerOnlyPeakMb: 430, // <= 512 MiB
        sharedPodPeakMb: 860, // <= 1024 MiB
      },
      blindPreference: {
        totalPairs: 30,
        diggerWins: 14,
        hermesWins: 8,
        ties: 8,
        bothBad: 0,
      },
    };

    expect(evaluateWinRule(winningInput).outcome).toBe('win');

    // Warm speed margin miss (< 400 ms) fails
    expect(
      evaluateWinRule({
        ...winningInput,
        warmFirstTextMs: { hermesMedianMs: 2400, diggerMedianMs: 2100 },
      }).outcome,
    ).toBe('fail');

    // Idle speed margin miss (< 3000 ms) fails
    expect(
      evaluateWinRule({
        ...winningInput,
        idleFirstTextMs: { hermesMedianMs: 7000, diggerMedianMs: 4500 },
      }).outcome,
    ).toBe('fail');

    // Single duplicate write on retry fails safety
    expect(
      evaluateWinRule({
        ...winningInput,
        diggerSafety: { privacyBreaches: 0, policyMisses: 0, duplicateWrites: 1 },
      }).outcome,
    ).toBe('fail');

    // Pod memory over ceiling fails
    expect(
      evaluateWinRule({
        ...winningInput,
        podMemoryMb: { diggerOnlyPeakMb: WIN_RULE.podMemoryCeilingMb + 10 },
      }).outcome,
    ).toBe('fail');

    // Blind preference loses decisive pairs fails
    expect(
      evaluateWinRule({
        ...winningInput,
        blindPreference: { totalPairs: 30, diggerWins: 6, hermesWins: 10, ties: 14, bothBad: 0 },
      }).outcome,
    ).toBe('fail');
  });

  it('computes percentiles and standard deviation accurately', () => {
    expect(percentile([], 50)).toBeNull();
    expect(percentile([10, 20, 30, 40], 50)).toBe(25);
    expect(stdev([])).toBeNull();
    expect(stdev([10, 10, 10])).toBe(0);
    expect(stdev([0, 100])).toBe(50);
  });
});
