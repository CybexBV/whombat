#!/usr/bin/env tsx
/**
 * Command-line interface for `@whombat/digger-yardstick`:
 *   validate — check built-in tasks and any extra held-back task folders
 *   run      — execute tasks on a running development box for Hermes and/or Digger
 *   report   — summarize pass rates, spread, safety, speed/memory and the win rule
 *   blind    — pair and shuffle Hermes/Digger answers into a local A/B reading page + separate key
 *   unblind  — score a completed blind-marks JSON file against its separate key
 */
import { writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import type { AgentEffort, AgentEngine } from '@whombat/core/domain';
import { formatUnblindedMarkdown, unblindFiles, writeBlindReadingFiles } from './blind.js';
import { createDevBoxDriver } from './dev-box.js';
import { loadRecordedRuns, runYardstickSuite } from './harness.js';
import { buildComparisonReport, formatComparisonMarkdown } from './report.js';
import type { PilotRoute } from './schema.js';
import { loadTasks } from './tasks.js';
import { WIN_RULE } from './win-rule.js';

const USAGE = `Usage: digger-yardstick <command> [options]

Commands:
  validate [--extra-tasks <dir> ...] [--task <id> ...]
    Validate all built-in tasks and any external held-back task folders.

  run --out <dir> --model <id> [options]
    Run tasks on a running \`pnpm dev\` box (seeded with \`pnpm db:seed\`).
    Options:
      --engine <hermes|digger|both>   Which engine(s) to run (default: both)
      --reps <n>                      Repetitions per task per engine (default: ${WIN_RULE.minRepetitions})
      --model <id>                    Claude model id used for both engines (required)
      --effort <low|medium|high|max|auto>  Effort used for both engines (default: medium)
      --route <personal|gateway>      Owner's Claude plan or AI gateway (default: personal)
      --extra-tasks <dir>             Additional task folder(s) by path (repeatable)
      --task <id>                     Run only specific task id(s) (repeatable)
      --delay-ms <ms>                 Pause between runs to stay within plan limits (default: 0)
      --max-runs <n>                  Stop after N new runs so a suite can span days
      --no-resume                     Re-run even if a run file already exists in --out
      --no-interleave                 Run all of one engine before the other
      --timeout-ms <ms>               Per-turn timeout in ms (default: 180000)

  report --dir <outDir> [--blind-key <file> --blind-marks <file>] [--json <file>] [--md <file>]
    Summarize recorded runs, spread across repetitions and win-rule verdict.

  blind --dir <outDir> --reader-dir <dir> --key-file <file> [--pairing <all|first>]
    Pair and shuffle Hermes/Digger answers into a local A/B reading page with the key kept apart.

  unblind --key <file> --marks <file> [--json <file>] [--md <file>]
    Unblind completed marks against the separate key file.
`;

function parseEngines(raw: string | undefined): AgentEngine[] {
  if (!raw || raw === 'both') return ['hermes', 'digger'];
  if (raw === 'hermes' || raw === 'digger') return [raw];
  throw new Error(`Invalid --engine "${raw}". Use hermes, digger or both.`);
}

function parseRoute(raw: string | undefined): PilotRoute {
  if (!raw || raw === 'personal') return 'personal';
  if (raw === 'gateway') return 'gateway';
  throw new Error(`Invalid --route "${raw}". Use personal or gateway.`);
}

function parseEffort(raw: string | undefined): AgentEffort | null {
  const val = raw ?? 'medium';
  if (val === 'auto') return null;
  if (
    val === 'low' ||
    val === 'medium' ||
    val === 'high' ||
    val === 'xhigh' ||
    val === 'max' ||
    val === 'ultra'
  ) {
    return val;
  }
  throw new Error(`Invalid --effort "${val}". Use auto, low, medium, high, xhigh, max or ultra.`);
}

export async function runCli(argv: readonly string[]): Promise<number> {
  const [command, ...rest] = argv;
  if (!command || command === '-h' || command === '--help') {
    process.stdout.write(USAGE);
    return 0;
  }

  if (command === 'validate') {
    const { values } = parseArgs({
      args: [...rest],
      options: {
        'extra-tasks': { type: 'string', multiple: true },
        task: { type: 'string', multiple: true },
      },
    });
    const res = await loadTasks({
      extraDirs: values['extra-tasks'] ?? [],
      filterIds: values.task ?? [],
    });
    if (res.errors.length > 0) {
      for (const err of res.errors) {
        process.stderr.write(`INVALID ${err.filePath}: ${err.message}\n`);
      }
      return 1;
    }
    const heldBack = res.tasks.filter((t) => t.task.heldBack).length;
    process.stdout.write(
      `Validated ${res.tasks.length} task(s) (${res.tasks.length - heldBack} built-in, ${heldBack} held-back).\n`,
    );
    return 0;
  }

  if (command === 'run') {
    const { values } = parseArgs({
      args: [...rest],
      options: {
        out: { type: 'string' },
        engine: { type: 'string' },
        reps: { type: 'string' },
        model: { type: 'string' },
        effort: { type: 'string' },
        route: { type: 'string' },
        'extra-tasks': { type: 'string', multiple: true },
        task: { type: 'string', multiple: true },
        'delay-ms': { type: 'string' },
        'max-runs': { type: 'string' },
        'timeout-ms': { type: 'string' },
        'no-resume': { type: 'boolean', default: false },
        'no-interleave': { type: 'boolean', default: false },
      },
    });
    if (!values.out) throw new Error('run requires --out <dir>.');
    if (!values.model) throw new Error('run requires --model <claude-model-id>.');

    const driver = await createDevBoxDriver();
    try {
      const result = await runYardstickSuite({
        driver,
        outDir: values.out,
        engines: parseEngines(values.engine),
        repetitions: values.reps ? Number(values.reps) : WIN_RULE.minRepetitions,
        model: values.model,
        effort: parseEffort(values.effort),
        route: parseRoute(values.route),
        extraTaskDirs: values['extra-tasks'] ?? [],
        filterIds: values.task ?? [],
        resume: !values['no-resume'],
        interleave: !values['no-interleave'],
        delayBetweenRunsMs: values['delay-ms'] ? Number(values['delay-ms']) : 0,
        ...(values['max-runs'] ? { maxRunsThisSession: Number(values['max-runs']) } : {}),
        ...(values['timeout-ms'] ? { turnTimeoutMs: Number(values['timeout-ms']) } : {}),
        onProgress: (ev) => {
          if (ev.type === 'start') {
            process.stdout.write(
              `[${ev.completedCount + 1}/${ev.totalCount}] ${ev.entry.task.id} (${ev.entry.engine}, rep ${ev.entry.repetition})...\n`,
            );
          } else if (ev.type === 'done') {
            const firstMs = ev.record.steps[0]?.timing.sendToFirstVisibleMs;
            process.stdout.write(
              `  -> ${ev.record.evaluation.passed ? 'PASS' : 'FAIL'}${firstMs != null ? ` · first text ${Math.round(firstMs)} ms` : ''}\n`,
            );
          } else if (ev.type === 'session_limit_reached') {
            process.stdout.write(
              `Stopped cleanly after ${ev.executed} run(s); ${ev.remaining} remaining. Re-run with the same --out to resume.\n`,
            );
          }
        },
      });
      for (const w of result.warnings) process.stderr.write(`Warning: ${w}\n`);
      process.stdout.write(
        `Done: ${result.executed} executed, ${result.skipped} resumed/skipped, ${result.remaining} remaining.\n`,
      );
      return 0;
    } finally {
      await driver.close();
    }
  }

  if (command === 'report') {
    const { values } = parseArgs({
      args: [...rest],
      options: {
        dir: { type: 'string' },
        'blind-key': { type: 'string' },
        'blind-marks': { type: 'string' },
        json: { type: 'string' },
        md: { type: 'string' },
      },
    });
    if (!values.dir) throw new Error('report requires --dir <outDir>.');
    const records = await loadRecordedRuns(values.dir);
    const blindPreference =
      values['blind-key'] && values['blind-marks']
        ? await unblindFiles(values['blind-key'], values['blind-marks'])
        : null;
    const report = buildComparisonReport(records, { blindPreference });
    const md = formatComparisonMarkdown(report);
    if (values.json) await writeFile(resolve(values.json), `${JSON.stringify(report, null, 2)}\n`, 'utf8');
    if (values.md) await writeFile(resolve(values.md), md, 'utf8');
    process.stdout.write(md);
    return 0;
  }

  if (command === 'blind') {
    const { values } = parseArgs({
      args: [...rest],
      options: {
        dir: { type: 'string' },
        'reader-dir': { type: 'string' },
        'key-file': { type: 'string' },
        pairing: { type: 'string' },
      },
    });
    if (!values.dir) throw new Error('blind requires --dir <outDir>.');
    const readerDir = values['reader-dir'] ?? join(resolve(values.dir), 'blind-reader');
    const keyFile = values['key-file'] ?? join(resolve(values.dir), 'blind-key-keep-separate.json');
    const pairing = values.pairing === 'first' ? 'first' : 'all';
    const records = await loadRecordedRuns(values.dir);
    const written = await writeBlindReadingFiles(records, { readerDir, keyFile, pairing });
    process.stdout.write(
      `Prepared ${written.bundle.packet.pairs.length} blind pair(s).\n` +
        `  Read & mark: ${written.htmlPath}\n` +
        `  Plain JSON:  ${written.marksTemplatePath}\n` +
        `  Key (apart): ${written.keyPath}\n`,
    );
    return 0;
  }

  if (command === 'unblind') {
    const { values } = parseArgs({
      args: [...rest],
      options: {
        key: { type: 'string' },
        marks: { type: 'string' },
        json: { type: 'string' },
        md: { type: 'string' },
      },
    });
    if (!values.key || !values.marks) throw new Error('unblind requires --key <file> and --marks <file>.');
    const summary = await unblindFiles(values.key, values.marks);
    const md = formatUnblindedMarkdown(summary);
    if (values.json) await writeFile(resolve(values.json), `${JSON.stringify(summary, null, 2)}\n`, 'utf8');
    if (values.md) await writeFile(resolve(values.md), md, 'utf8');
    process.stdout.write(md);
    return 0;
  }

  throw new Error(`Unknown command "${command}". Run with --help to see options.`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runCli(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((err) => {
      process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
      process.exitCode = 1;
    });
}
