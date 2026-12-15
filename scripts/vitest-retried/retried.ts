/**
 * Under `fast-test` a failing test runs once more by itself (`scripts/vitest-project.ts`), so a flaky test passes and
 * nobody sees it. This reporter names every test that passed only on a retry: in a list at the end of the run, which
 * stays in the step's output and so in fast-test's log, and as one JSON file per run in `fast-test/retried-tests/` of
 * the repository's git folder when its `fast-test` folder is there (local runs; worktrees share it), the last 500
 * runs. `cat .git/fast-test/retried-tests/*.json` reads them oldest first.
 */

import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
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

/** GitHub Actions' warning lines for the run's page: one per retried test, on its file. */
export function githubWarnings(retried: readonly RetriedTest[]): string {
  return retried
    .map((test) => {
      const name = test.name.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
      return `::warning file=${test.file},title=Flaky test::${name} passed only on a retry\n`;
    })
    .join('');
}

/** The history's file names to delete so that the newest `keep` stay: names sort by when their run ended. */
export function overCap(names: readonly string[], keep = 500): string[] {
  const runs = names.filter((name) => name.endsWith('.json')).sort();
  return runs.slice(0, Math.max(0, runs.length - keep));
}

/** A run that crashed between writing its file and naming it leaves a `.tmp` behind; one this old is taken as that. */
const TMP_STALE_MS = 10 * 60_000;

/**
 * Adds the run `line` to the history `folder`, the oldest runs dropped beyond `keep`. Runs end at the same time
 * (worktrees share the folder), so each writes a file of its own, under a name nobody else uses, and never rewrites
 * another's: no run can lose another's line, whatever order they finish in. A run's file is written under a temporary
 * name and then renamed, so a reader never sees half of one. Trimming only deletes files, and deleting one twice is
 * harmless.
 */
export function recordRun(folder: string, line: string, keep = 500, now = new Date()): string {
  mkdirSync(folder, { recursive: true });
  const name = `${now.toISOString().replace(/[:.]/g, '-')}-${process.pid}-${randomBytes(4).toString('hex')}.json`;
  const tmp = join(folder, `${name}.tmp`);
  writeFileSync(tmp, `${line}\n`, { flag: 'wx' });
  renameSync(tmp, join(folder, name));
  const names = readdirSync(folder);
  for (const old of overCap(names, keep)) rmSync(join(folder, old), { force: true });
  for (const left of names.filter((n) => n.endsWith('.tmp'))) {
    try {
      if (now.getTime() - statSync(join(folder, left)).mtimeMs > TMP_STALE_MS)
        rmSync(join(folder, left), { force: true });
    } catch {
      // renamed or removed by its own run in between
    }
  }
  return join(folder, name);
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
    if (process.env.GITHUB_ACTIONS === 'true') process.stdout.write(githubWarnings(retried));
    const git = gitFolder(this.root);
    const folder = git && join(git, 'fast-test');
    if (!folder || !existsSync(folder)) return;
    const line = JSON.stringify({ at: new Date().toISOString(), cwd: this.root, retried });
    try {
      recordRun(join(folder, 'retried-tests'), line);
    } catch {
      // The list printed above is what counts; a history file that can't be written loses nothing else.
    }
  }
}
