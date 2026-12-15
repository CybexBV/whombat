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
import { fileURLToPath } from 'node:url';
import { CRITICAL_PATHS } from './run.ts';

export const CHECK_NAME =
  'Percentage of selected critical paths with reproducible before/after benchmarks and correctness checks';

const REPO_ROOT = resolve(import.meta.dirname, '../..');

const PATH_TESTS: Readonly<
  Record<string, readonly { kind: 'unit' | 'int' | 'go'; target: string; testName?: string }[]>
> = {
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
    { kind: 'go', target: './internal/rules', testName: 'TestPerfRulesEquivalence' },
    { kind: 'go', target: './internal/hub', testName: 'TestPerfHubEquivalence' },
  ],
};

/** Experimental, non-durable, approximate, or platform-only ceiling probes excluded from drop-in speedups. */
export const EXPERIMENTAL_NODE_CEILINGS: ReadonlySet<string> = new Set(['1c', '3b', '8s-c']);

export function isExperimentalNodeComparison(
  pathId: string,
  comparison: Pick<BenchComparison, 'candidateVariant' | 'workload'>,
): boolean {
  if (EXPERIMENTAL_NODE_CEILINGS.has(comparison.candidateVariant)) return true;
  // Native OpenSSL Ed25519 verification changes accepted edge-case signatures (CPS-05) and is
  // experimental pending a compatibility decision; RFC 8032 signing (`signEnvelope`) is drop-in.
  if (pathId === '06' && comparison.workload.startsWith('verifyChain')) return true;
  return false;
}

export function isExperimentalGoBench(name: string): boolean {
  return name.startsWith('BenchmarkPerfSQLiteIngestFull');
}

export interface GoNamedTestResult {
  passed: boolean;
  passedCount: number;
  reason?: string;
}

export function parseGoTestJson(stdout: string, exitCode: number, expectedTest: string): GoNamedTestResult {
  let expectedPassed = false;
  let expectedSkipped = false;
  let sawFail = false;
  let noTestsToRun = false;
  let passedCount = 0;

  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line.startsWith('{')) continue;
    let ev: { Action?: string; Test?: string; Output?: string };
    try {
      ev = JSON.parse(line) as { Action?: string; Test?: string; Output?: string };
    } catch {
      continue;
    }
    if (ev.Action === 'pass' && typeof ev.Test === 'string' && ev.Test.length > 0) {
      passedCount += 1;
      if (ev.Test === expectedTest) expectedPassed = true;
    } else if (ev.Action === 'fail') {
      sawFail = true;
    } else if (ev.Action === 'skip' && ev.Test === expectedTest) {
      expectedSkipped = true;
    } else if (
      ev.Action === 'output' &&
      typeof ev.Output === 'string' &&
      ev.Output.includes('[no tests to run]')
    ) {
      noTestsToRun = true;
    }
  }

  if (exitCode !== 0) {
    return { passed: false, passedCount, reason: `go test exited with code ${exitCode}` };
  }
  if (noTestsToRun) {
    return { passed: false, passedCount: 0, reason: `go test matched no tests for ${expectedTest}` };
  }
  if (sawFail) {
    return { passed: false, passedCount, reason: `go test recorded a failure while running ${expectedTest}` };
  }
  if (expectedSkipped) {
    return { passed: false, passedCount: 0, reason: `expected Go test ${expectedTest} was skipped` };
  }
  if (!expectedPassed || passedCount === 0) {
    return { passed: false, passedCount, reason: `expected Go test ${expectedTest} did not run and pass` };
  }
  return { passed: true, passedCount };
}

export const GUARD_TEST_FILE = 'scripts/perf/tests/00-coverage-check.test.ts';

export interface VitestFileResult {
  name: string;
  status: string;
  assertionResults?: readonly { status: string }[];
}

export interface VitestJsonReport {
  success?: boolean;
  testResults?: readonly VitestFileResult[];
}

export interface BenchComparison {
  workload: string;
  candidateVariant: string;
  speedupMedian: number;
  baseline: { medianMs: number };
  candidate: { medianMs: number };
}

export interface GoBenchRow {
  name: string;
  medianNsPerOp: number;
}

export interface BenchPathReport {
  id: string;
  skipped?: string;
  comparisons?: readonly BenchComparison[];
  goBenchmarks?: readonly GoBenchRow[];
}

export interface BenchRunReport {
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
  harnessGuardsPassed: boolean;
  harnessGuardsCount: number;
  unitExit: number;
  intExit: number;
  benchExit: number;
  overallPassed: boolean;
  durationSec: number;
  summary: string;
  paths: PathCoverageRow[];
}

export interface EvaluateCoverageInput {
  unitExit: number;
  intExit: number;
  benchExit: number;
  unitReport: VitestJsonReport | null;
  intReport: VitestJsonReport | null;
  goResults: ReadonlyMap<string, GoNamedTestResult>;
  benchReport: BenchRunReport | null;
  durationSec: number;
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

function runGoNamedTest(pkg: string, expectedTest: string, cwd: string): GoNamedTestResult {
  const res = spawnSync('go', ['test', '-race', '-count=1', '-json', '-run', `^${expectedTest}$`, pkg], {
    cwd,
    encoding: 'utf8',
    env: process.env,
    maxBuffer: 32 * 1024 * 1024,
  });
  const stdout = res.stdout ?? '';
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line.startsWith('{')) continue;
    try {
      const ev = JSON.parse(line) as { Action?: string; Output?: string };
      if (ev.Action === 'output' && typeof ev.Output === 'string') {
        process.stdout.write(ev.Output);
      }
    } catch {
      // ignore non-JSON lines
    }
  }
  if (res.stderr) process.stderr.write(res.stderr);
  const parsed = parseGoTestJson(stdout, res.status ?? 1, expectedTest);
  if (!parsed.passed) {
    console.error(`[perf-coverage] Go test ${pkg} (${expectedTest}) failed: ${parsed.reason}`);
  }
  return parsed;
}

export function formatBestSpeedup(entry: BenchPathReport | undefined): string {
  if (!entry || entry.skipped) return 'n/a';
  if (entry.comparisons && entry.comparisons.length > 0) {
    let bestDropIn = 0;
    let bestExperimental = 0;
    for (const c of entry.comparisons) {
      if (!Number.isFinite(c.speedupMedian) || c.speedupMedian <= 0) continue;
      if (isExperimentalNodeComparison(entry.id, c)) {
        if (c.speedupMedian > bestExperimental) bestExperimental = c.speedupMedian;
      } else if (c.speedupMedian > bestDropIn) {
        bestDropIn = c.speedupMedian;
      }
    }
    if (bestDropIn > 0) return `${bestDropIn.toFixed(2)}x`;
    if (bestExperimental > 0) return 'n/a (exp only)';
    return 'n/a';
  }
  if (entry.goBenchmarks && entry.goBenchmarks.length > 0) {
    const byName = new Map(entry.goBenchmarks.map((g) => [g.name, g.medianNsPerOp]));
    let bestDropIn = 0;
    let bestExperimental = 0;
    for (const [name, fastNs] of byName) {
      if (!name.endsWith('Fast') && !name.endsWith('GroupCommit16')) continue;
      const baseName = name.endsWith('Fast')
        ? `${name.slice(0, -4)}Baseline`
        : `${name.slice(0, -'GroupCommit16'.length)}Baseline16`;
      const baseNs = byName.get(baseName);
      if (baseNs && fastNs > 0) {
        const ratio = baseNs / fastNs;
        if (isExperimentalGoBench(name)) {
          if (ratio > bestExperimental) bestExperimental = ratio;
        } else if (ratio > bestDropIn) {
          bestDropIn = ratio;
        }
      }
    }
    if (bestDropIn > 0) return `${bestDropIn.toFixed(2)}x`;
    if (bestExperimental > 0) return 'n/a (exp only)';
    return 'pass';
  }
  return 'n/a';
}

export function evaluateCoverageReport(input: EvaluateCoverageInput): CoverageReport {
  const { unitExit, intExit, benchExit, unitReport, intReport, goResults, benchReport, durationSec } = input;
  const benchById = new Map((benchReport?.reports ?? []).map((r) => [r.id, r]));
  const guardStatus = vitestFileStatus(unitReport, GUARD_TEST_FILE);
  const harnessGuardsPassed =
    unitExit === 0 &&
    unitReport?.success === true &&
    intExit === 0 &&
    intReport?.success === true &&
    benchExit === 0 &&
    guardStatus.passed &&
    guardStatus.count > 0;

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
        const goRes = goResults.get(ts.target);
        const ok = Boolean(goRes?.passed && goRes.passedCount > 0);
        testsPassed = testsPassed && ok;
        if (ok && goRes) testsPassedCount += goRes.passedCount;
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
      covered: harnessGuardsPassed && testsPassed && benchmarkPassed,
    };
  });

  const coveredPaths = rows.filter((r) => r.covered).length;
  const totalPaths = rows.length;
  const percentage = totalPaths > 0 ? Math.round((coveredPaths / totalPaths) * 1000) / 10 : 0;
  const overallPassed = harnessGuardsPassed && coveredPaths === totalPaths;

  const guardLine = harnessGuardsPassed
    ? `Harness & dataset guards (\`00-coverage-check.test.ts\`): PASS (${guardStatus.count} tests; unitExit=0, intExit=0, benchExit=0)`
    : `Harness & dataset guards (\`00-coverage-check.test.ts\`): FAIL (guard=${guardStatus.passed ? `PASS(${guardStatus.count})` : 'FAIL'}, unitExit=${unitExit}, unitSuccess=${String(unitReport?.success === true)}, intExit=${intExit}, intSuccess=${String(intReport?.success === true)}, benchExit=${benchExit})`;

  const tableLines = [
    '| Path | Title | Correctness Tests | Reproducible Before/After Bench | Best Drop-in Quick Speedup | Covered |',
    '|---|---|---|---:|---:|---|',
    ...rows.map(
      (r) =>
        `| ${r.id} | ${r.title} | ${r.testsPassed ? `PASS (${r.testsPassedCount})` : 'FAIL'} | ${r.benchmarkPassed ? `PASS (${r.benchmarkSamples})` : 'FAIL'} | ${r.bestSpeedup} | ${r.covered ? 'yes' : 'no'} |`,
    ),
    '',
    guardLine,
    '',
    '*Note:* `Best Drop-in Quick Speedup` excludes experimental/contract-gated probes (`1c`, `3b`, `6a`/`6b` `verifyChain`, `8s-c`, `13b FULL`), which are still executed and verified for finite before/after timings.',
  ];

  const summary = [
    `${percentage}% (${coveredPaths}/${totalPaths} selected critical paths passed reproducible before/after benchmarks and correctness checks in ${durationSec}s)`,
    '',
    ...tableLines,
  ].join('\n');

  return {
    checkName: CHECK_NAME,
    percentage,
    coveredPaths,
    totalPaths,
    harnessGuardsPassed,
    harnessGuardsCount: guardStatus.count,
    unitExit,
    intExit,
    benchExit,
    overallPassed,
    durationSec,
    summary,
    paths: rows,
  };
}

function main(): void {
  const started = Date.now();
  const cli = parseCli(process.argv.slice(2));
  const workDir = mkdtempSync(join(tmpdir(), 'wb-perf-coverage-'));

  const unitJsonPath = join(workDir, 'unit.json');
  const intJsonPath = join(workDir, 'int.json');
  const benchJsonPath = join(workDir, 'bench.json');

  try {
    console.log('[perf-coverage] 1/4 Running unit equivalence suites...');
    const unitExit = runCmd('pnpm', [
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
    const intExit = runCmd('pnpm', [
      'exec',
      'vitest',
      'run',
      '--config',
      'scripts/perf/vitest.int.config.ts',
      '--reporter=default',
      '--reporter=json',
      `--outputFile=${intJsonPath}`,
    ]);

    console.log('[perf-coverage] 3/4 Running Go hosts equivalence suites with -race (-json fail-closed)...');
    const goResults = new Map<string, GoNamedTestResult>([
      [
        './internal/rules',
        runGoNamedTest('./internal/rules', 'TestPerfRulesEquivalence', join(REPO_ROOT, 'hosts')),
      ],
      [
        './internal/hub',
        runGoNamedTest('./internal/hub', 'TestPerfHubEquivalence', join(REPO_ROOT, 'hosts')),
      ],
    ]);

    console.log(
      `[perf-coverage] 4/4 Running reproducible before/after benchmarks across all ${CRITICAL_PATHS.length} paths (rounds=${cli.rounds}, --quick)...`,
    );
    const benchExit = runCmd('pnpm', [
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
    const durationSec = Math.round(((Date.now() - started) / 1000) * 10) / 10;

    const report = evaluateCoverageReport({
      unitExit,
      intExit,
      benchExit,
      unitReport,
      intReport,
      goResults,
      benchReport,
      durationSec,
    });

    if (cli.jsonPath) {
      mkdirSync(dirname(cli.jsonPath), { recursive: true });
      writeFileSync(cli.jsonPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
    }

    console.log(`\n${report.summary}\n`);
    if ((!report.overallPassed || report.percentage < 100) && !cli.allowFail) {
      process.exitCode = 1;
    }
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
