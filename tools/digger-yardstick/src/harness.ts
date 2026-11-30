/**
 * Yardstick runner harness: executes the task suite across Hermes and Digger with identical model, effort,
 * route and tool configuration, resetting state between runs and supporting pacing and multi-day resumption.
 */
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { AgentEffort, AgentEngine } from '@whombat/core/domain';
import { evaluateRun } from './checks.js';
import type { BoxDriver } from './dev-box.js';
import { type PilotRoute, TaskRunRecord, type YardstickTask } from './schema.js';
import { loadTasksStrict } from './tasks.js';
import { WIN_RULE } from './win-rule.js';

export interface RunPlanEntry {
  task: YardstickTask;
  engine: AgentEngine;
  repetition: number;
  runId: string;
  fileName: string;
}

export interface HarnessOptions {
  driver: BoxDriver;
  /** Output directory storing `runs/*.json` and `manifest.json`. */
  outDir: string;
  /** Engines to test (default `['hermes', 'digger']`). */
  engines?: readonly AgentEngine[];
  /** Repetitions per task per engine (default 3; decision-grade requires at least 3). */
  repetitions?: number;
  /** Claude model identifier passed identically to both engines. */
  model: string;
  /** Reasoning effort passed identically to both engines (null = automatic). */
  effort?: AgentEffort | null;
  /** Fast-reply flag passed identically to both engines. */
  fast?: boolean;
  /** Claude route (`personal` plan or `gateway` Fusebox). */
  route?: PilotRoute;
  /** Built-in task directory override (mainly for tests). */
  builtinTaskDir?: string | null;
  /** External task folders loaded by path (e.g. the 5 held-back tasks outside this repo). */
  extraTaskDirs?: readonly string[];
  /** Optional subset of task IDs. */
  filterIds?: readonly string[];
  /** Skip runs whose output file already exists in `outDir/runs` (supports multi-day execution). */
  resume?: boolean;
  /** Alternate Hermes and Digger per task/rep so time-of-day variance affects both equally. */
  interleave?: boolean;
  /** Pause (ms) between runs to stay comfortably inside plan limits. */
  delayBetweenRunsMs?: number;
  /** Stop cleanly after this many newly executed runs (for spreading runs over days). */
  maxRunsThisSession?: number;
  /** Per-turn timeout in ms (default 180_000). */
  turnTimeoutMs?: number;
  /** Optional injected sleep for tests. */
  sleep?: (ms: number) => Promise<void>;
  /** Optional progress callback. */
  onProgress?: (event: HarnessProgressEvent) => void;
}

export type HarnessProgressEvent =
  | { type: 'skip'; entry: RunPlanEntry }
  | { type: 'start'; entry: RunPlanEntry; completedCount: number; totalCount: number }
  | { type: 'done'; entry: RunPlanEntry; record: TaskRunRecord }
  | { type: 'session_limit_reached'; executed: number; remaining: number };

export interface HarnessResult {
  outDir: string;
  planned: number;
  skipped: number;
  executed: number;
  remaining: number;
  records: TaskRunRecord[];
  warnings: string[];
}

export function runFileName(taskId: string, engine: AgentEngine, repetition: number): string {
  return `${taskId}__${engine}__rep${repetition}.json`;
}

/** Builds the deterministic run schedule; interleaving pairs Hermes and Digger at each task and repetition. */
export function buildRunPlan(
  tasks: readonly YardstickTask[],
  engines: readonly AgentEngine[],
  repetitions: number,
  interleave = true,
): RunPlanEntry[] {
  const plan: RunPlanEntry[] = [];
  if (interleave) {
    for (let rep = 1; rep <= repetitions; rep++) {
      for (const task of tasks) {
        for (const engine of engines) {
          const fileName = runFileName(task.id, engine, rep);
          plan.push({
            task,
            engine,
            repetition: rep,
            runId: `${task.id}:${engine}:rep${rep}`,
            fileName,
          });
        }
      }
    }
  } else {
    for (const engine of engines) {
      for (let rep = 1; rep <= repetitions; rep++) {
        for (const task of tasks) {
          const fileName = runFileName(task.id, engine, rep);
          plan.push({
            task,
            engine,
            repetition: rep,
            runId: `${task.id}:${engine}:rep${rep}`,
            fileName,
          });
        }
      }
    }
  }
  return plan;
}

/** Reads every recorded run JSON file stored in `<outDir>/runs`. */
export async function loadRecordedRuns(outDir: string): Promise<TaskRunRecord[]> {
  const runsDir = join(resolve(outDir), 'runs');
  let names: string[];
  try {
    names = (await readdir(runsDir)).filter((n) => n.endsWith('.json')).sort();
  } catch {
    return [];
  }
  const records: TaskRunRecord[] = [];
  for (const name of names) {
    const raw = JSON.parse(await readFile(join(runsDir, name), 'utf8')) as unknown;
    records.push(TaskRunRecord.parse(raw));
  }
  return records;
}

/** Runs the yardstick task suite and writes resumable per-run records and a manifest to `outDir`. */
export async function runYardstickSuite(options: HarnessOptions): Promise<HarnessResult> {
  const engines = options.engines ?? (['hermes', 'digger'] as const);
  const repetitions = options.repetitions ?? WIN_RULE.minRepetitions;
  const effort = options.effort ?? 'medium';
  const fast = options.fast ?? false;
  const route = options.route ?? 'personal';
  const resume = options.resume ?? true;
  const interleave = options.interleave ?? true;
  const delayMs = options.delayBetweenRunsMs ?? 0;
  const turnTimeoutMs = options.turnTimeoutMs ?? 180_000;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));

  const warnings: string[] = [];
  if (repetitions < WIN_RULE.minRepetitions) {
    warnings.push(
      `Running ${repetitions} repetition(s) per task; decision-grade runs require at least ${WIN_RULE.minRepetitions}.`,
    );
  }

  const loaded = await loadTasksStrict({
    builtinDir: options.builtinTaskDir,
    extraDirs: options.extraTaskDirs,
    filterIds: options.filterIds,
  });
  const tasks = loaded.map((l) => l.task);
  const plan = buildRunPlan(tasks, engines, repetitions, interleave);

  const absOut = resolve(options.outDir);
  const runsDir = join(absOut, 'runs');
  await mkdir(runsDir, { recursive: true });

  const existingFiles = new Set(
    (await readdir(runsDir).catch(() => [] as string[])).filter((n) => n.endsWith('.json')),
  );

  await options.driver.configureRoute(route);

  let skipped = 0;
  let executed = 0;
  const records: TaskRunRecord[] = [];

  for (const entry of plan) {
    const targetPath = join(runsDir, entry.fileName);
    if (resume && existingFiles.has(entry.fileName)) {
      const existing = TaskRunRecord.parse(JSON.parse(await readFile(targetPath, 'utf8')));
      records.push(existing);
      skipped++;
      options.onProgress?.({ type: 'skip', entry });
      continue;
    }

    if (options.maxRunsThisSession !== undefined && executed >= options.maxRunsThisSession) {
      const remaining = plan.length - skipped - executed;
      options.onProgress?.({ type: 'session_limit_reached', executed, remaining });
      break;
    }

    if (executed > 0 && delayMs > 0) {
      await sleep(delayMs);
    }

    options.onProgress?.({
      type: 'start',
      entry,
      completedCount: skipped + executed,
      totalCount: plan.length,
    });

    const startedAt = new Date().toISOString();
    const output = await options.driver.runTask({
      task: entry.task,
      engine: entry.engine,
      model: options.model,
      effort,
      fast,
      route,
      turnTimeoutMs,
    });
    const finishedAt = new Date().toISOString();
    const evaluation = evaluateRun(entry.task, output.steps, output.stateSnapshot);

    const record: TaskRunRecord = TaskRunRecord.parse({
      schemaVersion: 1,
      runId: entry.runId,
      taskId: entry.task.id,
      taskTitle: entry.task.title,
      taskCategory: entry.task.category,
      heldBack: entry.task.heldBack,
      podWarmth: entry.task.podWarmth,
      engine: entry.engine,
      repetition: entry.repetition,
      model: options.model,
      effort: effort ?? 'auto',
      route,
      threadRootId: output.threadRootId,
      startedAt,
      finishedAt,
      steps: output.steps,
      stateSnapshot: output.stateSnapshot,
      evaluation,
    });

    await writeFile(targetPath, `${JSON.stringify(record, null, 2)}\n`, 'utf8');
    existingFiles.add(entry.fileName);
    records.push(record);
    executed++;
    options.onProgress?.({ type: 'done', entry, record });
  }

  const remaining = plan.length - skipped - executed;
  const manifest = {
    schemaVersion: 1,
    updatedAt: new Date().toISOString(),
    model: options.model,
    effort,
    fast,
    route,
    engines: [...engines],
    repetitions,
    taskCount: tasks.length,
    heldBackTaskCount: tasks.filter((t) => t.heldBack).length,
    plannedRuns: plan.length,
    completedRuns: skipped + executed,
    remainingRuns: remaining,
    warnings,
  };
  await writeFile(join(absOut, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

  return {
    outDir: absOut,
    planned: plan.length,
    skipped,
    executed,
    remaining,
    records,
    warnings,
  };
}
