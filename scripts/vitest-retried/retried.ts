/**
 * Under `fast-test` a failing test runs once more by itself (`scripts/vitest-project.ts`), so a flaky test passes and
 * nobody sees it. This reporter names every test that passed only on a retry: in a list at the end of the run, which
 * stays in the step's output and so in fast-test's log, and as a line per run in `fast-test/retried-tests.jsonl` of
 * the repository's git folder when that folder is there (local runs; worktrees share it), the last 500 runs.
 */

import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import type { Reporter, TestCase } from 'vitest/node';

/** One test that failed first and then passed. */
export interface RetriedTest {
  project: string;
  file: string;
  name: string;
  /** How many runs it took after the first one. */
  retries: number;
}

/** What the reporter needs of a finished test: Vitest's `TestCase`, kept small so the logic is testable. */
export interface FinishedTest {
  project: string;
  file: string;
  name: string;
  state: string;
  retryCount: number;
  flaky: boolean;
}

/** The finished tests that passed only after failing. */
export function retriedTests(tests: readonly FinishedTest[]): RetriedTest[] {
  return tests
    .filter((test) => test.state === 'passed' && (test.flaky || test.retryCount > 0))
    .map(({ project, file, name, retryCount }) => ({ project, file, name, retries: Math.max(1, retryCount) }))
    .sort((a, b) => a.file.localeCompare(b.file) || a.name.localeCompare(b.name));
}

/** The list printed at the end of a run, or nothing when no test needed a retry. */
export function retriedReport(retried: readonly RetriedTest[]): string {
  if (retried.length === 0) return '';
  const lines = retried.map((test) => {
    const project = test.project ? `[${test.project}] ` : '';
    const times = test.retries === 1 ? 'a retry' : `${test.retries} retries`;
    return `  ${project}${test.file} › ${test.name} (passed after ${times})`;
  });
  const count = retried.length === 1 ? '1 test' : `${retried.length} tests`;
  return [`\nPassed only on a retry: ${count}, likely flaky.`, ...lines, ''].join('\n');
}

/** The history file's lines after adding `line`, the oldest dropped beyond `keep`. */
export function keptLines(existing: string, line: string, keep = 500): string {
  const lines = existing.split('\n').filter((l) => l.trim() !== '');
  return `${[...lines, line].slice(-keep).join('\n')}\n`;
}

function gitFolder(root: string): string | undefined {
  try {
    return execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return undefined;
  }
}

export class RetriedTests implements Reporter {
  private readonly finished: FinishedTest[] = [];
  private root = process.cwd();

  onInit(vitest: { config: { root: string } }): void {
    this.root = vitest.config.root;
  }

  onTestCaseResult(test: TestCase): void {
    const diagnostic = test.diagnostic();
    this.finished.push({
      project: test.project.name,
      file: relative(this.root, test.module.moduleId),
      name: test.fullName,
      state: test.result().state,
      retryCount: diagnostic?.retryCount ?? 0,
      flaky: diagnostic?.flaky ?? false,
    });
  }

  onTestRunEnd(): void {
    const retried = retriedTests(this.finished);
    this.finished.length = 0;
    if (retried.length === 0) return;
    process.stdout.write(`${retriedReport(retried)}\n`);
    const git = gitFolder(this.root);
    const folder = git && join(git, 'fast-test');
    if (!folder || !existsSync(folder)) return;
    const file = join(folder, 'retried-tests.jsonl');
    const line = JSON.stringify({ at: new Date().toISOString(), cwd: this.root, retried });
    try {
      if (existsSync(file)) writeFileSync(file, keptLines(readFileSync(file, 'utf8'), line));
      else appendFileSync(file, `${line}\n`);
    } catch {
      // The list printed above is what counts; a history file that can't be written loses nothing else.
    }
  }
}
