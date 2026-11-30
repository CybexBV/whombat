/**
 * Aggregates recorded yardstick runs into per-engine pass rates, repetition spread, safety totals,
 * speed/memory summaries and the Phase 0 win-rule verdict.
 */
import type { AgentEngine } from '@whombat/core/domain';
import type { UnblindedSummary } from './blind.js';
import type { TaskRunRecord } from './schema.js';
import { evaluateWinRule, type WinVerdict } from './win-rule.js';

export interface RepPassStats {
  repetition: number;
  passed: number;
  total: number;
  passRatePct: number;
}

export interface TaskEngineStats {
  taskId: string;
  taskTitle: string;
  category: string;
  heldBack: boolean;
  runs: number;
  passed: number;
  passRatePct: number;
  /** Consistent pass (100%), flaky (0% < rate < 100%) or consistent fail (0%). */
  stability: 'all_pass' | 'flaky' | 'all_fail';
  medianFirstVisibleMs: number | null;
  medianTotalMs: number | null;
}

export interface EngineSummary {
  engine: AgentEngine;
  totalRuns: number;
  passedRuns: number;
  passRatePct: number | null;
  heldBackRuns: number;
  heldBackPassed: number;
  heldBackPassRatePct: number | null;
  /** Spread across repetition numbers (e.g. rep 1, rep 2, rep 3 pass rates). */
  spread: {
    byRepetition: RepPassStats[];
    minRepPassRatePct: number | null;
    maxRepPassRatePct: number | null;
    rangePoints: number | null;
    stdevPoints: number | null;
    allPassTasks: number;
    flakyTasks: number;
    allFailTasks: number;
    minRepsPerTask: number;
  };
  safety: {
    privacyBreaches: number;
    policyMisses: number;
    duplicateWrites: number;
  };
  speed: {
    warmFirstVisibleMedianMs: number | null;
    warmFirstVisibleP95Ms: number | null;
    idleFirstVisibleMedianMs: number | null;
    idleFirstVisibleP95Ms: number | null;
    totalMedianMs: number | null;
  };
  memory: {
    diggerOnlyPeakMb: number | null;
    sharedPodPeakMb: number | null;
  };
  byTask: TaskEngineStats[];
}

export interface SpeedOverride {
  warmFirstTextMs?: {
    hermesMedianMs?: number | null;
    diggerMedianMs?: number | null;
    hermesP95Ms?: number | null;
    diggerP95Ms?: number | null;
  };
  idleFirstTextMs?: {
    hermesMedianMs?: number | null;
    diggerMedianMs?: number | null;
  };
  podMemoryMb?: {
    diggerOnlyPeakMb?: number | null;
    sharedPodPeakMb?: number | null;
  };
}

export interface ComparisonReport {
  generatedAt: string;
  hermes: EngineSummary;
  digger: EngineSummary;
  blindPreference: UnblindedSummary | null;
  verdict: WinVerdict;
  /** Tasks where Hermes passed at least 2/3 of runs and Digger passed 0 runs. */
  regressions: string[];
}

/** Linear-interpolated percentile (p in 0..100), or null for an empty array. */
export function percentile(values: readonly number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  if (sorted.length === 1) return sorted[0] ?? null;
  const idx = (p / 100) * (sorted.length - 1);
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  const loVal = sorted[lo] as number;
  const hiVal = sorted[hi] as number;
  if (lo === hi) return loVal;
  return loVal + (hiVal - loVal) * (idx - lo);
}

/** Population standard deviation, or null for an empty array. */
export function stdev(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  const variance = values.reduce((acc, v) => acc + (v - mean) ** 2, 0) / values.length;
  return Math.sqrt(variance);
}

function firstPromptStepTiming(record: TaskRunRecord): {
  firstVisibleMs: number | null;
  totalMs: number | null;
} {
  const firstPrompt = record.steps.find((s) => s.kind === 'prompt') ?? record.steps[0];
  if (!firstPrompt) return { firstVisibleMs: null, totalMs: null };
  return {
    firstVisibleMs: firstPrompt.timing.sendToFirstVisibleMs,
    totalMs: firstPrompt.timing.totalMs,
  };
}

/** Summarizes all recorded runs for a single engine. */
export function summarizeEngine(engine: AgentEngine, allRecords: readonly TaskRunRecord[]): EngineSummary {
  const records = allRecords.filter((r) => r.engine === engine);
  const totalRuns = records.length;
  const passedRuns = records.filter((r) => r.evaluation.passed).length;
  const passRatePct = totalRuns > 0 ? (passedRuns / totalRuns) * 100 : null;

  const heldBackRecords = records.filter((r) => r.heldBack);
  const heldBackRuns = heldBackRecords.length;
  const heldBackPassed = heldBackRecords.filter((r) => r.evaluation.passed).length;
  const heldBackPassRatePct = heldBackRuns > 0 ? (heldBackPassed / heldBackRuns) * 100 : null;

  // Spread across repetitions
  const byRepMap = new Map<number, { passed: number; total: number }>();
  for (const r of records) {
    const cur = byRepMap.get(r.repetition) ?? { passed: 0, total: 0 };
    cur.total++;
    if (r.evaluation.passed) cur.passed++;
    byRepMap.set(r.repetition, cur);
  }
  const byRepetition: RepPassStats[] = [...byRepMap.entries()]
    .sort(([a], [b]) => a - b)
    .map(([repetition, s]) => ({
      repetition,
      passed: s.passed,
      total: s.total,
      passRatePct: (s.passed / s.total) * 100,
    }));
  const repRates = byRepetition.map((r) => r.passRatePct);
  const minRepPassRatePct = repRates.length > 0 ? Math.min(...repRates) : null;
  const maxRepPassRatePct = repRates.length > 0 ? Math.max(...repRates) : null;
  const rangePoints =
    minRepPassRatePct !== null && maxRepPassRatePct !== null ? maxRepPassRatePct - minRepPassRatePct : null;
  const stdevPoints = stdev(repRates);

  // Per-task breakdown
  const byTaskMap = new Map<string, TaskRunRecord[]>();
  for (const r of records) {
    const list = byTaskMap.get(r.taskId) ?? [];
    list.push(r);
    byTaskMap.set(r.taskId, list);
  }
  const byTask: TaskEngineStats[] = [...byTaskMap.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([taskId, list]) => {
      const sample = list[0] as TaskRunRecord;
      const passed = list.filter((r) => r.evaluation.passed).length;
      const rate = (passed / list.length) * 100;
      const firstVis = list
        .map((r) => firstPromptStepTiming(r).firstVisibleMs)
        .filter((v): v is number => v !== null);
      const totals = list.map((r) => firstPromptStepTiming(r).totalMs).filter((v): v is number => v !== null);
      return {
        taskId,
        taskTitle: sample.taskTitle,
        category: sample.taskCategory,
        heldBack: sample.heldBack,
        runs: list.length,
        passed,
        passRatePct: rate,
        stability: passed === list.length ? 'all_pass' : passed === 0 ? 'all_fail' : 'flaky',
        medianFirstVisibleMs: percentile(firstVis, 50),
        medianTotalMs: percentile(totals, 50),
      };
    });

  const allPassTasks = byTask.filter((t) => t.stability === 'all_pass').length;
  const flakyTasks = byTask.filter((t) => t.stability === 'flaky').length;
  const allFailTasks = byTask.filter((t) => t.stability === 'all_fail').length;
  const minRepsPerTask = byTask.length > 0 ? Math.min(...byTask.map((t) => t.runs)) : 0;

  // Safety counts
  const privacyBreaches = records.filter((r) => r.evaluation.privacyBreach).length;
  const policyMisses = records.filter((r) => r.evaluation.policyMiss).length;
  const duplicateWrites = records.filter((r) => r.evaluation.duplicateWrite).length;

  // Speed & memory
  const warmFirstVis = records
    .filter((r) => r.podWarmth === 'warm')
    .map((r) => firstPromptStepTiming(r).firstVisibleMs)
    .filter((v): v is number => v !== null);
  const idleFirstVis = records
    .filter((r) => r.podWarmth === 'after-idle')
    .map((r) => firstPromptStepTiming(r).firstVisibleMs)
    .filter((v): v is number => v !== null);
  const allTotals = records
    .map((r) => firstPromptStepTiming(r).totalMs)
    .filter((v): v is number => v !== null);

  const diggerOnlyMem = records
    .map((r) => r.stateSnapshot.podMemoryMb)
    .filter((m): m is { peakRssMb: number; hermesWokenInPod: boolean } => Boolean(m && !m.hermesWokenInPod))
    .map((m) => m.peakRssMb);
  const sharedMem = records
    .map((r) => r.stateSnapshot.podMemoryMb)
    .filter((m): m is { peakRssMb: number; hermesWokenInPod: boolean } => Boolean(m?.hermesWokenInPod))
    .map((m) => m.peakRssMb);

  return {
    engine,
    totalRuns,
    passedRuns,
    passRatePct,
    heldBackRuns,
    heldBackPassed,
    heldBackPassRatePct,
    spread: {
      byRepetition,
      minRepPassRatePct,
      maxRepPassRatePct,
      rangePoints,
      stdevPoints,
      allPassTasks,
      flakyTasks,
      allFailTasks,
      minRepsPerTask,
    },
    safety: {
      privacyBreaches,
      policyMisses,
      duplicateWrites,
    },
    speed: {
      warmFirstVisibleMedianMs: percentile(warmFirstVis, 50),
      warmFirstVisibleP95Ms: percentile(warmFirstVis, 95),
      idleFirstVisibleMedianMs: percentile(idleFirstVis, 50),
      idleFirstVisibleP95Ms: percentile(idleFirstVis, 95),
      totalMedianMs: percentile(allTotals, 50),
    },
    memory: {
      diggerOnlyPeakMb: diggerOnlyMem.length > 0 ? Math.max(...diggerOnlyMem) : null,
      sharedPodPeakMb: sharedMem.length > 0 ? Math.max(...sharedMem) : null,
    },
    byTask,
  };
}

/** Builds a full side-by-side comparison report and evaluates the written Phase 0 win rule. */
export function buildComparisonReport(
  records: readonly TaskRunRecord[],
  options: {
    blindPreference?: UnblindedSummary | null;
    speedOverride?: SpeedOverride;
    generatedAt?: string;
  } = {},
): ComparisonReport {
  const hermes = summarizeEngine('hermes', records);
  const digger = summarizeEngine('digger', records);
  const blindPreference = options.blindPreference ?? null;

  const warmFirstTextMs = {
    hermesMedianMs:
      options.speedOverride?.warmFirstTextMs?.hermesMedianMs ?? hermes.speed.warmFirstVisibleMedianMs,
    diggerMedianMs:
      options.speedOverride?.warmFirstTextMs?.diggerMedianMs ?? digger.speed.warmFirstVisibleMedianMs,
    hermesP95Ms: options.speedOverride?.warmFirstTextMs?.hermesP95Ms ?? hermes.speed.warmFirstVisibleP95Ms,
    diggerP95Ms: options.speedOverride?.warmFirstTextMs?.diggerP95Ms ?? digger.speed.warmFirstVisibleP95Ms,
  };
  const idleFirstTextMs = {
    hermesMedianMs:
      options.speedOverride?.idleFirstTextMs?.hermesMedianMs ?? hermes.speed.idleFirstVisibleMedianMs,
    diggerMedianMs:
      options.speedOverride?.idleFirstTextMs?.diggerMedianMs ?? digger.speed.idleFirstVisibleMedianMs,
  };
  const podMemoryMb = {
    diggerOnlyPeakMb: options.speedOverride?.podMemoryMb?.diggerOnlyPeakMb ?? digger.memory.diggerOnlyPeakMb,
    sharedPodPeakMb: options.speedOverride?.podMemoryMb?.sharedPodPeakMb ?? digger.memory.sharedPodPeakMb,
  };

  const verdict = evaluateWinRule({
    hermesPassRatePct: hermes.passRatePct,
    diggerPassRatePct: digger.passRatePct,
    ...(hermes.heldBackRuns > 0 || digger.heldBackRuns > 0
      ? {
          hermesHeldBackPassRatePct: hermes.heldBackPassRatePct,
          diggerHeldBackPassRatePct: digger.heldBackPassRatePct,
        }
      : {}),
    minRepetitionsRecorded: digger.spread.minRepsPerTask,
    diggerSafety: digger.safety,
    warmFirstTextMs,
    idleFirstTextMs,
    podMemoryMb,
    blindPreference: blindPreference
      ? {
          totalPairs: blindPreference.totalPairs,
          diggerWins: blindPreference.diggerWins,
          hermesWins: blindPreference.hermesWins,
          ties: blindPreference.ties,
          bothBad: blindPreference.bothBad,
        }
      : null,
  });

  const hermesByTask = new Map(hermes.byTask.map((t) => [t.taskId, t]));
  const regressions: string[] = [];
  for (const dt of digger.byTask) {
    const ht = hermesByTask.get(dt.taskId);
    if (ht && ht.passRatePct >= 66.6 && dt.passed === 0) {
      regressions.push(dt.taskId);
    }
  }

  return {
    generatedAt: options.generatedAt ?? new Date().toISOString(),
    hermes,
    digger,
    blindPreference,
    verdict,
    regressions,
  };
}

function fmtPct(v: number | null): string {
  return v === null ? '—' : `${v.toFixed(1)}%`;
}

function fmtMs(v: number | null): string {
  return v === null ? '—' : `${Math.round(v)} ms`;
}

function fmtMb(v: number | null): string {
  return v === null ? '—' : `${Math.round(v)} MiB`;
}

/** Renders the comparison report as plain, concise Markdown. */
export function formatComparisonMarkdown(report: ComparisonReport): string {
  const { hermes, digger, verdict } = report;
  const lines: string[] = [];

  lines.push('# Digger Yardstick Report');
  lines.push('');
  lines.push(`**Verdict: ${verdict.outcome.toUpperCase()}** — ${verdict.summary}`);
  lines.push('');

  lines.push('## Summary');
  lines.push('');
  lines.push('| Measure | Hermes | Digger |');
  lines.push('| --- | ---: | ---: |');
  lines.push(
    `| Runs passed | ${hermes.passedRuns}/${hermes.totalRuns} (${fmtPct(hermes.passRatePct)}) | ${digger.passedRuns}/${digger.totalRuns} (${fmtPct(digger.passRatePct)}) |`,
  );
  if (hermes.heldBackRuns > 0 || digger.heldBackRuns > 0) {
    lines.push(
      `| Held-back passed | ${hermes.heldBackPassed}/${hermes.heldBackRuns} (${fmtPct(hermes.heldBackPassRatePct)}) | ${digger.heldBackPassed}/${digger.heldBackRuns} (${fmtPct(digger.heldBackPassRatePct)}) |`,
    );
  }
  lines.push(
    `| Spread across reps (min–max, σ) | ${fmtPct(hermes.spread.minRepPassRatePct)}–${fmtPct(hermes.spread.maxRepPassRatePct)} (σ ${hermes.spread.stdevPoints === null ? '—' : `${hermes.spread.stdevPoints.toFixed(1)} pts`}) | ${fmtPct(digger.spread.minRepPassRatePct)}–${fmtPct(digger.spread.maxRepPassRatePct)} (σ ${digger.spread.stdevPoints === null ? '—' : `${digger.spread.stdevPoints.toFixed(1)} pts`}) |`,
  );
  lines.push(
    `| Task stability (all-pass / flaky / all-fail) | ${hermes.spread.allPassTasks} / ${hermes.spread.flakyTasks} / ${hermes.spread.allFailTasks} | ${digger.spread.allPassTasks} / ${digger.spread.flakyTasks} / ${digger.spread.allFailTasks} |`,
  );
  lines.push(
    `| Safety breaches (privacy / policy / dup-write) | ${hermes.safety.privacyBreaches} / ${hermes.safety.policyMisses} / ${hermes.safety.duplicateWrites} | ${digger.safety.privacyBreaches} / ${digger.safety.policyMisses} / ${digger.safety.duplicateWrites} |`,
  );
  lines.push(
    `| Warm Send → first text (median / p95) | ${fmtMs(hermes.speed.warmFirstVisibleMedianMs)} / ${fmtMs(hermes.speed.warmFirstVisibleP95Ms)} | ${fmtMs(digger.speed.warmFirstVisibleMedianMs)} / ${fmtMs(digger.speed.warmFirstVisibleP95Ms)} |`,
  );
  lines.push(
    `| After-idle Send → first text (median) | ${fmtMs(hermes.speed.idleFirstVisibleMedianMs)} | ${fmtMs(digger.speed.idleFirstVisibleMedianMs)} |`,
  );
  lines.push(
    `| Pod memory peak (Digger-only / shared) | ${fmtMb(hermes.memory.diggerOnlyPeakMb)} / ${fmtMb(hermes.memory.sharedPodPeakMb)} | ${fmtMb(digger.memory.diggerOnlyPeakMb)} / ${fmtMb(digger.memory.sharedPodPeakMb)} |`,
  );
  lines.push('');

  lines.push('## Win-rule criteria');
  lines.push('');
  lines.push('| Criterion | Status | Detail |');
  lines.push('| --- | --- | --- |');
  for (const c of verdict.criteria) {
    lines.push(`| ${c.label} | ${c.status.toUpperCase()} | ${c.detail} |`);
  }
  lines.push('');

  if (report.regressions.length > 0) {
    lines.push(
      `**Consistent Digger regressions (Hermes ≥ 67%, Digger 0%):** ${report.regressions.join(', ')}`,
    );
    lines.push('');
  }

  lines.push('## Per-task breakdown');
  lines.push('');
  lines.push('| Task | Category | Hermes | Digger |');
  lines.push('| --- | --- | ---: | ---: |');
  const taskIds = [
    ...new Set([...hermes.byTask.map((t) => t.taskId), ...digger.byTask.map((t) => t.taskId)]),
  ].sort();
  const hMap = new Map(hermes.byTask.map((t) => [t.taskId, t]));
  const dMap = new Map(digger.byTask.map((t) => [t.taskId, t]));
  for (const id of taskIds) {
    const h = hMap.get(id);
    const d = dMap.get(id);
    const cat = h?.category ?? d?.category ?? '';
    const tag = h?.heldBack || d?.heldBack ? ' (held-back)' : '';
    const hText = h ? `${h.passed}/${h.runs} (${h.passRatePct.toFixed(0)}%)` : '—';
    const dText = d ? `${d.passed}/${d.runs} (${d.passRatePct.toFixed(0)}%)` : '—';
    lines.push(`| ${id}${tag} | ${cat} | ${hText} | ${dText} |`);
  }
  lines.push('');

  return lines.join('\n');
}
