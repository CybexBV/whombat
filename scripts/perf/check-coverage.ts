/**
 * Verifies reproducible before/after benchmarks and correctness checks across all 13 selected
 * critical paths and emits a machine-readable coverage report for GitHub Check Runs.
 *
 * Usage:
 *   PERF_DATABASE_URL=... pnpm exec tsx scripts/perf/check-coverage.ts [--json <path>] [--rounds <n>] [--allow-fail]
 *
 * CI runs the parts side by side on machines of their own and merges what they wrote:
 *   … check-coverage.ts --only tests --part-out <dir>/tests.json      the correctness tests
 *   … check-coverage.ts --only 01,13 --part-out <dir>/bench-a.json    the benchmarks of these paths
 *   node scripts/perf/check-coverage.ts --merge <dir> [--json <path>] [--allow-fail]
 * A part that is missing, or a path no part or more than one part measured, fails the merged check.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CRITICAL_PATHS } from './critical-paths.ts';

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
  only: string | null;
  partOut: string | null;
  merge: string | null;
} {
  let jsonPath: string | null = null;
  let rounds = 1;
  let allowFail = false;
  let only: string | null = null;
  let partOut: string | null = null;
  let merge: string | null = null;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--json' && argv[i + 1]) {
      jsonPath = resolve(argv[++i] as string);
    } else if (arg === '--rounds' && argv[i + 1]) {
      rounds = Math.max(1, Number.parseInt(argv[++i] as string, 10));
    } else if (arg === '--allow-fail') {
      allowFail = true;
    } else if (arg === '--only' && argv[i + 1]) {
      only = argv[++i] as string;
    } else if (arg === '--part-out' && argv[i + 1]) {
      partOut = resolve(argv[++i] as string);
    } else if (arg === '--merge' && argv[i + 1]) {
      merge = resolve(argv[++i] as string);
    }
  }
  if ((only === null) !== (partOut === null)) throw new Error('--only and --part-out go together');
  return { jsonPath, rounds, allowFail, only, partOut, merge };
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

/** What one part of the check found: the correctness tests, or the benchmarks of some paths. */
export interface PartResult {
  durationSec: number;
  tests?: {
    unitExit: number;
    intExit: number;
    unitReport: VitestJsonReport | null;
    intReport: VitestJsonReport | null;
    goResults: Record<string, GoNamedTestResult>;
  };
  bench?: { paths: string[]; exit: number; report: BenchRunReport | null };
}

/**
 * The parts as one input for the report. A missing or double part never passes: without the tests every suite counts as
 * failed, and the benchmarks count only when every critical path was measured by exactly one part.
 */
export function mergeParts(parts: readonly PartResult[]): EvaluateCoverageInput & { problems: string[] } {
  const withTests = parts.flatMap((part) => (part.tests ? [part.tests] : []));
  const tests = withTests.length === 1 ? withTests[0] : undefined;
  const testProblems = tests ? [] : [`${withTests.length} parts ran the correctness tests, not 1`];

  const benches = parts.flatMap((part) => (part.bench ? [part.bench] : []));
  const measured = benches.flatMap((bench) => bench.paths);
  const benchProblems = benches
    .filter((bench) => bench.exit !== 0)
    .map((bench) => `the benchmarks of ${bench.paths.join(', ')} ended with ${bench.exit}`);
  for (const { id } of CRITICAL_PATHS) {
    const times = measured.filter((path) => path === id).length;
    if (times !== 1) benchProblems.push(`path ${id} was measured by ${times} parts, not 1`);
  }

  return {
    unitExit: tests?.unitExit ?? 1,
    intExit: tests?.intExit ?? 1,
    unitReport: tests?.unitReport ?? null,
    intReport: tests?.intReport ?? null,
    goResults: new Map(Object.entries(tests?.goResults ?? {})),
    benchExit: benchProblems.length > 0 ? 1 : 0,
    benchReport: { reports: benches.flatMap((bench) => [...(bench.report?.reports ?? [])]) },
    // The parts ran side by side: the longest one is how long the check took.
    durationSec: Math.max(0, ...parts.map((part) => part.durationSec)),
    problems: [...testProblems, ...benchProblems],
  };
}

function runTests(workDir: string): NonNullable<PartResult['tests']> {
  const unitJsonPath = join(workDir, 'unit.json');
  const intJsonPath = join(workDir, 'int.json');

  console.log('[perf-coverage] Running unit equivalence suites...');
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

  console.log('[perf-coverage] Running Postgres 17 integration equivalence suites...');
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

  console.log('[perf-coverage] Running Go hosts equivalence suites with -race (-json fail-closed)...');
  const hosts = join(REPO_ROOT, 'hosts');
  const goResults = {
    './internal/rules': runGoNamedTest('./internal/rules', 'TestPerfRulesEquivalence', hosts),
    './internal/hub': runGoNamedTest('./internal/hub', 'TestPerfHubEquivalence', hosts),
  };
  return {
    unitExit,
    intExit,
    unitReport: readJson(unitJsonPath),
    intReport: readJson(intJsonPath),
    goResults,
  };
}

function runBenchmarks(
  workDir: string,
  rounds: number,
  paths: readonly string[],
): NonNullable<PartResult['bench']> {
  const known = CRITICAL_PATHS.map((path) => path.id);
  const unknown = paths.filter((path) => !known.includes(path));
  if (paths.length === 0 || unknown.length > 0)
    throw new Error(`Unknown critical paths: ${unknown.join(', ')}`);
  const benchJsonPath = join(workDir, 'bench.json');
  console.log(
    `[perf-coverage] Running reproducible before/after benchmarks of ${paths.length} of ${known.length} paths (rounds=${rounds}, --quick)...`,
  );
  const exit = runCmd('pnpm', [
    'exec',
    'tsx',
    'scripts/perf/run.ts',
    '--path',
    paths.join(','),
    '--rounds',
    String(rounds),
    '--quick',
    '--out',
    benchJsonPath,
  ]);
  return { paths: [...paths], exit, report: readJson(benchJsonPath) };
}

function readParts(dir: string): PartResult[] {
  const files = readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter((file) =>
    file.endsWith('.json'),
  );
  return files.sort().map((file) => JSON.parse(readFileSync(join(dir, file), 'utf8')) as PartResult);
}

function runParts(cli: ReturnType<typeof parseCli>): PartResult[] {
  const started = Date.now();
  const seconds = () => Math.round((Date.now() - started) / 100) / 10;
  const workDir = mkdtempSync(join(tmpdir(), 'wb-perf-coverage-'));
  try {
    const all = CRITICAL_PATHS.map((path) => path.id);
    const part: PartResult = { durationSec: 0 };
    if (cli.only === null || cli.only === 'tests') part.tests = runTests(workDir);
    if (cli.only !== 'tests') part.bench = runBenchmarks(workDir, cli.rounds, cli.only?.split(',') ?? all);
    part.durationSec = seconds();
    return [part];
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

function main(): void {
  const cli = parseCli(process.argv.slice(2));
  const parts = cli.merge ? readParts(cli.merge) : runParts(cli);
  if (cli.partOut) {
    mkdirSync(dirname(cli.partOut), { recursive: true });
    writeFileSync(cli.partOut, `${JSON.stringify(parts[0])}\n`, 'utf8');
    return;
  }

  const { problems, ...input } = mergeParts(parts);
  for (const problem of problems) console.error(`[perf-coverage] ${problem}`);
  const report = evaluateCoverageReport(input);
  if (cli.jsonPath) {
    mkdirSync(dirname(cli.jsonPath), { recursive: true });
    writeFileSync(cli.jsonPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  }

  console.log(`\n${report.summary}\n`);
  if ((!report.overallPassed || report.percentage < 100) && !cli.allowFail) {
    process.exitCode = 1;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
