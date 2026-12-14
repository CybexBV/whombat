/**
 * Verifies reproducible before/after benchmarks and correctness checks across all 13 selected
 * critical paths and emits a machine-readable coverage report for GitHub Check Runs.
 *
 * Usage:
 *   PERF_DATABASE_URL=... pnpm exec tsx scripts/perf/check-coverage.ts [--json <path>] [--rounds <n>] [--allow-fail]
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { CRITICAL_PATHS } from './run.ts';

export const CHECK_NAME =
  'Percentage of selected critical paths with reproducible before/after benchmarks and correctness checks';

const REPO_ROOT = resolve(import.meta.dirname, '../..');

const PATH_TESTS: Readonly<Record<string, readonly { kind: 'unit' | 'int' | 'go'; target: string }[]>> = {
  '01': [{ kind: 'int', target: 'scripts/perf/tests/01-commit-pipeline.int.test.ts' }],
  '02': [
    { kind: 'unit', target: 'scripts/perf/tests/02-localize.test.ts' },
    { kind: 'int', target: 'scripts/perf/tests/02-home-overview.int.test.ts' },
  ],
  '03': [{ kind: 'unit', target: 'scripts/perf/tests/03-protocol-codec.test.ts' }],
  '04': [{ kind: 'unit', target: 'scripts/perf/tests/04-noise-transport.test.ts' }],
  '05': [{ kind: 'unit', target: 'scripts/perf/tests/05-realtime-event-log.test.ts' }],
  '06': [{ kind: 'unit', target: 'scripts/perf/tests/06-audit-crypto.test.ts' }],
  '07': [{ kind: 'unit', target: 'scripts/perf/tests/07-chat-markdown.test.ts' }],
  '08': [{ kind: 'int', target: 'scripts/perf/tests/08-postgres-chats-search.int.test.ts' }],
  '09': [{ kind: 'unit', target: 'scripts/perf/tests/09-agent-net.test.ts' }],
  '10': [{ kind: 'unit', target: 'scripts/perf/tests/10-digger-redaction.test.ts' }],
  '11': [{ kind: 'unit', target: 'scripts/perf/tests/11-digger-walk-guard.test.ts' }],
  '12': [{ kind: 'unit', target: 'scripts/perf/tests/12-client-inbox-cache.test.ts' }],
  '13': [
    { kind: 'go', target: './internal/rules' },
    { kind: 'go', target: './internal/hub' },
  ],
};

interface VitestFileResult {
  name: string;
  status: string;
  assertionResults?: readonly { status: string }[];
}

interface VitestJsonReport {
  success?: boolean;
  testResults?: readonly VitestFileResult[];
}

interface BenchComparison {
  workload: string;
  candidateVariant: string;
  speedupMedian: number;
  baseline: { medianMs: number };
  candidate: { medianMs: number };
}

interface GoBenchRow {
  name: string;
  medianNsPerOp: number;
}

interface BenchPathReport {
  id: string;
  skipped?: string;
  comparisons?: readonly BenchComparison[];
  goBenchmarks?: readonly GoBenchRow[];
}

interface BenchRunReport {
  reports?: readonly BenchPathReport[];
}

export interface PathCoverageRow {
  id: string;
  slug: string;
  title: string;
  testsPassed: boolean;
  testsPassedCount: number;
  benchmarkPassed: boolean;
  benchmarkSamples: number;
  bestSpeedup: string;
  covered: boolean;
}

export interface CoverageReport {
  checkName: string;
  percentage: number;
  coveredPaths: number;
  totalPaths: number;
  durationSec: number;
  summary: string;
  paths: PathCoverageRow[];
}

function parseCli(argv: readonly string[]): {
  jsonPath: string | null;
  rounds: number;
  allowFail: boolean;
} {
  let jsonPath: string | null = null;
  let rounds = 1;
  let allowFail = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--json' && argv[i + 1]) {
      jsonPath = resolve(argv[++i] as string);
    } else if (arg === '--rounds' && argv[i + 1]) {
      rounds = Math.max(1, Number.parseInt(argv[++i] as string, 10));
    } else if (arg === '--allow-fail') {
      allowFail = true;
    }
  }
  return { jsonPath, rounds, allowFail };
}

function runCmd(cmd: string, args: readonly string[], cwd = REPO_ROOT): number {
  const res = spawnSync(cmd, [...args], { cwd, stdio: 'inherit', env: process.env });
  return res.status ?? 1;
}

function readJson<T>(filePath: string): T | null {
  try {
    return JSON.parse(readFileSync(filePath, 'utf8')) as T;
  } catch {
    return null;
  }
}

function vitestFileStatus(
  report: VitestJsonReport | null,
  repoRelativePath: string,
): { passed: boolean; count: number } {
  if (!report?.testResults) return { passed: false, count: 0 };
  const suffix = `/${repoRelativePath.replace(/^\/+/, '')}`;
  const found = report.testResults.find(
    (entry) => entry.name.replace(/\\/g, '/').endsWith(suffix) || entry.name === repoRelativePath,
  );
  if (!found) return { passed: false, count: 0 };
  const assertions = found.assertionResults ?? [];
  const passedCount = assertions.filter((a) => a.status === 'passed').length;
  return {
    passed: found.status === 'passed' && assertions.length > 0 && passedCount === assertions.length,
    count: passedCount,
  };
}

function formatBestSpeedup(entry: BenchPathReport | undefined): string {
  if (!entry || entry.skipped) return 'n/a';
  if (entry.comparisons && entry.comparisons.length > 0) {
    let best = 0;
    for (const c of entry.comparisons) {
      if (Number.isFinite(c.speedupMedian) && c.speedupMedian > best) best = c.speedupMedian;
    }
    return best > 0 ? `${best.toFixed(2)}x` : 'n/a';
  }
  if (entry.goBenchmarks && entry.goBenchmarks.length > 0) {
    const byName = new Map(entry.goBenchmarks.map((g) => [g.name, g.medianNsPerOp]));
    let best = 0;
    for (const [name, fastNs] of byName) {
      if (!name.endsWith('Fast') && !name.endsWith('GroupCommit16')) continue;
      const baseName = name.endsWith('Fast')
        ? `${name.slice(0, -4)}Baseline`
        : `${name.slice(0, -'GroupCommit16'.length)}Baseline16`;
      const baseNs = byName.get(baseName);
      if (baseNs && fastNs > 0) {
        const ratio = baseNs / fastNs;
        if (ratio > best) best = ratio;
      }
    }
    return best > 0 ? `${best.toFixed(2)}x` : 'pass';
  }
  return 'n/a';
}

function main(): void {
  const started = Date.now();
  const cli = parseCli(process.argv.slice(2));
  const workDir = mkdtempSync(join(tmpdir(), 'wb-perf-coverage-'));

  const unitJsonPath = join(workDir, 'unit.json');
  const intJsonPath = join(workDir, 'int.json');
  const benchJsonPath = join(workDir, 'bench.json');

  try {
    console.log('[perf-coverage] 1/4 Running unit equivalence suites (10 files)...');
    runCmd('pnpm', [
      'exec',
      'vitest',
      'run',
      '--config',
      'scripts/perf/vitest.config.ts',
      '--reporter=default',
      '--reporter=json',
      `--outputFile=${unitJsonPath}`,
    ]);

    console.log('[perf-coverage] 2/4 Running Postgres 17 integration equivalence suites (3 files)...');
    runCmd('pnpm', [
      'exec',
      'vitest',
      'run',
      '--config',
      'scripts/perf/vitest.int.config.ts',
      '--reporter=default',
      '--reporter=json',
      `--outputFile=${intJsonPath}`,
    ]);

    console.log('[perf-coverage] 3/4 Running Go hosts equivalence suites with -race...');
    const goRulesExit = runCmd(
      'go',
      ['test', '-race', '-count=1', '-v', '-run', '^TestPerfRulesEquivalence$', './internal/rules'],
      join(REPO_ROOT, 'hosts'),
    );
    const goHubExit = runCmd(
      'go',
      ['test', '-race', '-count=1', '-v', '-run', '^TestPerfHubEquivalence$', './internal/hub'],
      join(REPO_ROOT, 'hosts'),
    );

    console.log(
      `[perf-coverage] 4/4 Running reproducible before/after benchmarks across all ${CRITICAL_PATHS.length} paths (rounds=${cli.rounds}, --quick)...`,
    );
    runCmd('pnpm', [
      'exec',
      'tsx',
      'scripts/perf/run.ts',
      '--rounds',
      String(cli.rounds),
      '--quick',
      '--out',
      benchJsonPath,
    ]);

    const unitReport = readJson<VitestJsonReport>(unitJsonPath);
    const intReport = readJson<VitestJsonReport>(intJsonPath);
    const benchReport = readJson<BenchRunReport>(benchJsonPath);
    const benchById = new Map((benchReport?.reports ?? []).map((r) => [r.id, r]));

    const rows: PathCoverageRow[] = CRITICAL_PATHS.map((spec) => {
      const testSpecs = PATH_TESTS[spec.id] ?? [];
      let testsPassed = testSpecs.length > 0;
      let testsPassedCount = 0;
      for (const ts of testSpecs) {
        if (ts.kind === 'unit') {
          const st = vitestFileStatus(unitReport, ts.target);
          testsPassed = testsPassed && st.passed;
          testsPassedCount += st.count;
        } else if (ts.kind === 'int') {
          const st = vitestFileStatus(intReport, ts.target);
          testsPassed = testsPassed && st.passed;
          testsPassedCount += st.count;
        } else {
          const ok = ts.target === './internal/rules' ? goRulesExit === 0 : goHubExit === 0;
          testsPassed = testsPassed && ok;
          if (ok) testsPassedCount += 1;
        }
      }

      const bench = benchById.get(spec.id);
      let benchmarkPassed = false;
      let benchmarkSamples = 0;
      if (bench && !bench.skipped) {
        if (spec.kind === 'node' && bench.comparisons && bench.comparisons.length > 0) {
          benchmarkSamples = bench.comparisons.length;
          benchmarkPassed = bench.comparisons.every(
            (c) =>
              Number.isFinite(c.baseline.medianMs) &&
              c.baseline.medianMs > 0 &&
              Number.isFinite(c.candidate.medianMs) &&
              c.candidate.medianMs > 0,
          );
        } else if (spec.kind === 'go' && bench.goBenchmarks && bench.goBenchmarks.length > 0) {
          benchmarkSamples = bench.goBenchmarks.length;
          benchmarkPassed = bench.goBenchmarks.every(
            (g) => Number.isFinite(g.medianNsPerOp) && g.medianNsPerOp > 0,
          );
        }
      }

      return {
        id: spec.id,
        slug: spec.slug,
        title: spec.title,
        testsPassed,
        testsPassedCount,
        benchmarkPassed,
        benchmarkSamples,
        bestSpeedup: formatBestSpeedup(bench),
        covered: testsPassed && benchmarkPassed,
      };
    });

    const coveredPaths = rows.filter((r) => r.covered).length;
    const totalPaths = rows.length;
    const percentage = totalPaths > 0 ? Math.round((coveredPaths / totalPaths) * 1000) / 10 : 0;
    const durationSec = Math.round(((Date.now() - started) / 1000) * 10) / 10;

    const tableLines = [
      '| Path | Title | Correctness Tests | Reproducible Before/After Bench | Best Quick Speedup | Covered |',
      '|---|---|---|---:|---:|---|',
      ...rows.map(
        (r) =>
          `| ${r.id} | ${r.title} | ${r.testsPassed ? `PASS (${r.testsPassedCount})` : 'FAIL'} | ${r.benchmarkPassed ? `PASS (${r.benchmarkSamples})` : 'FAIL'} | ${r.bestSpeedup} | ${r.covered ? 'yes' : 'no'} |`,
      ),
    ];

    const summary = [
      `${percentage}% (${coveredPaths}/${totalPaths} selected critical paths passed reproducible before/after benchmarks and correctness checks in ${durationSec}s)`,
      '',
      ...tableLines,
    ].join('\n');

    const report: CoverageReport = {
      checkName: CHECK_NAME,
      percentage,
      coveredPaths,
      totalPaths,
      durationSec,
      summary,
      paths: rows,
    };

    if (cli.jsonPath) {
      mkdirSync(dirname(cli.jsonPath), { recursive: true });
      writeFileSync(cli.jsonPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
    }

    console.log(`\n${summary}\n`);
    if (percentage < 100 && !cli.allowFail) {
      process.exitCode = 1;
    }
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

main();
