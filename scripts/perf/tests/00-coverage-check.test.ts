import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  type BenchPathReport,
  evaluateCoverageReport,
  formatBestSpeedup,
  type GoNamedTestResult,
  GUARD_TEST_FILE,
  mergeParts,
  type PartResult,
  parseGoTestJson,
  type VitestJsonReport,
} from '../check-coverage.ts';
import { CRITICAL_PATHS } from '../critical-paths.ts';

const REPO_ROOT = resolve(import.meta.dirname, '../../..');

interface CanonicalDataset {
  runs: readonly {
    runId: string;
    measuredGitSha: string;
    baseCommitSha: string;
    snapshotKind: string;
    reachableFromBranch: boolean;
    measuredFileSha256?: Record<string, string>;
    supportingSnapshotSha?: string;
    supportingSnapshotFileSha256?: Record<string, string>;
  }[];
  nodeBaselineObservations: readonly {
    pathId: string;
    workload: string;
    medianMs: number;
    p95Ms: number;
    opsPerSec: number;
    gcUsPerOp: number;
    extra?: { dutchStrings?: number; overviewJsonBytes?: number };
  }[];
  nodeComparisons: readonly {
    pathId: string;
    workload: string;
    candidateVariant: string;
    baselineMedianMs: number;
    candidateMedianMs: number;
    baselineOpsPerSec: number;
    candidateOpsPerSec: number;
    baselineUnitsPerSec?: number;
    candidateUnitsPerSec?: number;
    baselineGcUsPerOp: number;
    candidateGcUsPerOp: number;
    baselineGcDurationMs: number;
    candidateGcDurationMs: number;
    baselineTotalOps: number;
    candidateTotalOps: number;
    speedupMedian: number;
    speedupCi95Low: number;
    speedupCi95High: number;
    noiseFloorRatio: number;
  }[];
  nodeCandidateObservations: readonly {
    pathId: string;
    variant: string;
    workload: string;
    medianMs: number;
    p95Ms: number;
    opsPerSec: number;
    unitsPerSec?: number;
    gcUsPerOp: number;
  }[];
  goBenchmarks: readonly {
    runId: string;
    pathId: string;
    name: string;
    medianNsPerOp: number;
    superseded?: boolean;
  }[];
}

function assertCanonicalDatasetEvidence(data: CanonicalDataset): void {
  expect(data.runs.length).toBeGreaterThanOrEqual(5);
  const sha256Re = /^[0-9a-f]{64}$/;
  const ephemeralRuns = data.runs.filter((r) => r.snapshotKind === 'ephemeral-fast-test-snapshot');
  expect(ephemeralRuns).toHaveLength(3);
  for (const run of data.runs) {
    expect(run).not.toHaveProperty('host');
    expect(typeof run.measuredGitSha).toBe('string');
    expect(typeof run.baseCommitSha).toBe('string');
    expect(typeof run.reachableFromBranch).toBe('boolean');
    if (run.snapshotKind === 'ephemeral-fast-test-snapshot') {
      expect(run.reachableFromBranch).toBe(false);
      expect(run.measuredFileSha256 && Object.keys(run.measuredFileSha256).length).toBeGreaterThan(0);
      for (const digest of Object.values(run.measuredFileSha256 ?? {})) {
        expect(digest).toMatch(sha256Re);
      }
    } else if (run.snapshotKind === 'uncommitted-working-tree') {
      expect(run.reachableFromBranch).toBe(false);
      expect(run.supportingSnapshotSha).toBeTruthy();
      expect(
        run.supportingSnapshotFileSha256 && Object.keys(run.supportingSnapshotFileSha256).length,
      ).toBeGreaterThan(0);
      for (const digest of Object.values(run.supportingSnapshotFileSha256 ?? {})) {
        expect(digest).toMatch(sha256Re);
      }
    } else {
      expect(run.snapshotKind).toBe('committed-branch-sha');
      expect(run.reachableFromBranch).toBe(true);
      expect(run.measuredFileSha256 && Object.keys(run.measuredFileSha256).length).toBeGreaterThan(0);
      for (const digest of Object.values(run.measuredFileSha256 ?? {})) {
        expect(digest).toMatch(sha256Re);
      }
    }
  }

  // Reject missing/empty Path 02 E2E baseline observations (EN vs NL overview timings & sizes).
  expect(data.nodeBaselineObservations.length).toBeGreaterThanOrEqual(2);
  for (const wl of ['overview.en.miss', 'overview.nl.miss']) {
    const obs = data.nodeBaselineObservations.find((o) => o.pathId === '02' && o.workload === wl);
    expect(obs, `missing Path 02 baseline observation ${wl}`).toBeDefined();
    expect(Number.isFinite(obs?.medianMs) && (obs?.medianMs ?? 0) > 0).toBe(true);
    expect(Number.isFinite(obs?.p95Ms) && (obs?.p95Ms ?? 0) > 0).toBe(true);
    expect(Number.isFinite(obs?.opsPerSec) && (obs?.opsPerSec ?? 0) > 0).toBe(true);
    expect(Number.isFinite(obs?.gcUsPerOp) && (obs?.gcUsPerOp ?? -1) >= 0).toBe(true);
    expect(obs?.extra?.dutchStrings).toBe(446);
    expect(obs?.extra?.overviewJsonBytes).toBe(50178);
  }

  // Reject missing/empty Path 01 1c 2x2 candidate observations & commits/s throughput.
  const expectedPath01Cells = [
    'concurrent8RunLog[sync=on,event=per-call]',
    'concurrent8RunLog[sync=on,event=coalesced]',
    'concurrent8RunLog[sync=off,event=per-call]',
    'concurrent8RunLog[sync=off,event=coalesced]',
  ];
  expect(data.nodeCandidateObservations.length).toBeGreaterThanOrEqual(expectedPath01Cells.length);
  for (const wl of expectedPath01Cells) {
    const obs = data.nodeCandidateObservations.find(
      (o) => o.pathId === '01' && o.variant === '1c' && o.workload === wl,
    );
    expect(obs, `missing Path 01 1c observation ${wl}`).toBeDefined();
    expect(Number.isFinite(obs?.medianMs) && (obs?.medianMs ?? 0) > 0).toBe(true);
    expect(Number.isFinite(obs?.opsPerSec) && (obs?.opsPerSec ?? 0) > 0).toBe(true);
    expect(Number.isFinite(obs?.unitsPerSec) && (obs?.unitsPerSec ?? 0) > 0).toBe(true);
    expect(Number.isFinite(obs?.gcUsPerOp) && (obs?.gcUsPerOp ?? -1) >= 0).toBe(true);
  }

  // Reject null/missing GC or throughput on every Node comparison row.
  expect(data.nodeComparisons.length).toBe(283);
  const coveredIds = new Set<string>();
  for (const c of data.nodeComparisons) {
    coveredIds.add(c.pathId);
    expect(Number.isFinite(c.baselineMedianMs) && c.baselineMedianMs > 0).toBe(true);
    expect(Number.isFinite(c.candidateMedianMs) && c.candidateMedianMs > 0).toBe(true);
    expect(Number.isFinite(c.baselineOpsPerSec) && c.baselineOpsPerSec > 0).toBe(true);
    expect(Number.isFinite(c.candidateOpsPerSec) && c.candidateOpsPerSec > 0).toBe(true);
    expect(Number.isFinite(c.baselineGcUsPerOp) && c.baselineGcUsPerOp >= 0).toBe(true);
    expect(Number.isFinite(c.candidateGcUsPerOp) && c.candidateGcUsPerOp >= 0).toBe(true);
    expect(Number.isFinite(c.baselineGcDurationMs) && c.baselineGcDurationMs >= 0).toBe(true);
    expect(Number.isFinite(c.candidateGcDurationMs) && c.candidateGcDurationMs >= 0).toBe(true);
    expect(Number.isFinite(c.baselineTotalOps) && c.baselineTotalOps > 0).toBe(true);
    expect(Number.isFinite(c.candidateTotalOps) && c.candidateTotalOps > 0).toBe(true);
    expect(Number.isFinite(c.speedupMedian) && c.speedupMedian > 0).toBe(true);
    expect(Number.isFinite(c.speedupCi95Low) && c.speedupCi95Low > 0).toBe(true);
    expect(Number.isFinite(c.speedupCi95High) && c.speedupCi95High >= c.speedupCi95Low).toBe(true);
    expect(Number.isFinite(c.noiseFloorRatio) && c.noiseFloorRatio >= 1).toBe(true);
    if (c.pathId === '01' && c.workload === 'concurrent8RunLog') {
      expect(Number.isFinite(c.baselineUnitsPerSec) && (c.baselineUnitsPerSec ?? 0) > 0).toBe(true);
      expect(Number.isFinite(c.candidateUnitsPerSec) && (c.candidateUnitsPerSec ?? 0) > 0).toBe(true);
    }
  }

  const activeGo = data.goBenchmarks.filter((g) => !g.superseded);
  expect(activeGo.length).toBeGreaterThanOrEqual(18);
  for (const g of activeGo) {
    expect(Number.isFinite(g.medianNsPerOp) && g.medianNsPerOp > 0).toBe(true);
    coveredIds.add(g.pathId);
  }
  for (let i = 1; i <= 13; i++) {
    expect(coveredIds.has(String(i).padStart(2, '0'))).toBe(true);
  }
}

describe('perf coverage check guards', () => {
  it('parseGoTestJson passes when the named test actually executes and passes', () => {
    const ndjson = [
      JSON.stringify({ Action: 'start', Package: 'rackoon/internal/rules' }),
      JSON.stringify({ Action: 'run', Package: 'rackoon/internal/rules', Test: 'TestPerfRulesEquivalence' }),
      JSON.stringify({
        Action: 'output',
        Package: 'rackoon/internal/rules',
        Test: 'TestPerfRulesEquivalence',
        Output: '--- PASS: TestPerfRulesEquivalence (0.00s)\n',
      }),
      JSON.stringify({ Action: 'pass', Package: 'rackoon/internal/rules', Test: 'TestPerfRulesEquivalence' }),
      JSON.stringify({ Action: 'pass', Package: 'rackoon/internal/rules' }),
    ].join('\n');

    const res = parseGoTestJson(ndjson, 0, 'TestPerfRulesEquivalence');
    expect(res.passed).toBe(true);
    expect(res.passedCount).toBe(1);
  });

  it('parseGoTestJson fails closed on [no tests to run] even when exit code is 0', () => {
    const ndjson = [
      JSON.stringify({ Action: 'start', Package: 'rackoon/internal/hub' }),
      JSON.stringify({
        Action: 'output',
        Package: 'rackoon/internal/hub',
        Output: 'testing: warning: no tests to run\n',
      }),
      JSON.stringify({
        Action: 'output',
        Package: 'rackoon/internal/hub',
        Output: 'PASS\nok  \trackoon/internal/hub\t0.002s [no tests to run]\n',
      }),
      JSON.stringify({ Action: 'pass', Package: 'rackoon/internal/hub' }),
    ].join('\n');

    const res = parseGoTestJson(ndjson, 0, 'TestPerfHubEquivalence');
    expect(res.passed).toBe(false);
    expect(res.passedCount).toBe(0);
  });

  it('parseGoTestJson fails closed when a different test runs, skips, or fails', () => {
    const wrongTest = [
      JSON.stringify({ Action: 'pass', Package: 'rackoon/internal/hub', Test: 'TestSomethingElse' }),
      JSON.stringify({ Action: 'pass', Package: 'rackoon/internal/hub' }),
    ].join('\n');
    expect(parseGoTestJson(wrongTest, 0, 'TestPerfHubEquivalence').passed).toBe(false);

    const skipped = [
      JSON.stringify({ Action: 'skip', Package: 'rackoon/internal/hub', Test: 'TestPerfHubEquivalence' }),
      JSON.stringify({ Action: 'pass', Package: 'rackoon/internal/hub' }),
    ].join('\n');
    expect(parseGoTestJson(skipped, 0, 'TestPerfHubEquivalence').passed).toBe(false);

    const failed = [
      JSON.stringify({ Action: 'fail', Package: 'rackoon/internal/hub', Test: 'TestPerfHubEquivalence' }),
      JSON.stringify({ Action: 'fail', Package: 'rackoon/internal/hub' }),
    ].join('\n');
    expect(parseGoTestJson(failed, 1, 'TestPerfHubEquivalence').passed).toBe(false);
  });

  it('formatBestSpeedup excludes experimental Node and Go ceilings from drop-in quick speedups', () => {
    expect(
      formatBestSpeedup({
        id: '01',
        comparisons: [
          {
            workload: 'concurrent8RunLog',
            candidateVariant: '1b',
            speedupMedian: 1.91,
            baseline: { medianMs: 23.14 },
            candidate: { medianMs: 12.34 },
          },
          {
            workload: 'concurrent8RunLog',
            candidateVariant: '1c',
            speedupMedian: 8.49,
            baseline: { medianMs: 23.14 },
            candidate: { medianMs: 2.72 },
          },
        ],
      }),
    ).toBe('1.91x');

    expect(
      formatBestSpeedup({
        id: '08',
        comparisons: [
          {
            workload: 'unread.personCounts10',
            candidateVariant: '8a',
            speedupMedian: 4.46,
            baseline: { medianMs: 29.1 },
            candidate: { medianMs: 6.69 },
          },
          {
            workload: 'search.en-broad',
            candidateVariant: '8s-c',
            speedupMedian: 32.7,
            baseline: { medianMs: 24.68 },
            candidate: { medianMs: 0.76 },
          },
        ],
      }),
    ).toBe('4.46x');

    expect(
      formatBestSpeedup({
        id: '03',
        comparisons: [
          {
            workload: 'encodeSessionMessage',
            candidateVariant: '3a',
            speedupMedian: 8.28,
            baseline: { medianMs: 0.67 },
            candidate: { medianMs: 0.08 },
          },
          {
            workload: 'inflate 111000',
            candidateVariant: '3b',
            speedupMedian: 304.7,
            baseline: { medianMs: 25.29 },
            candidate: { medianMs: 0.083 },
          },
        ],
      }),
    ).toBe('8.28x');

    expect(
      formatBestSpeedup({
        id: '06',
        comparisons: [
          {
            workload: 'canonicalJson',
            candidateVariant: '6a',
            speedupMedian: 1.67,
            baseline: { medianMs: 0.0024 },
            candidate: { medianMs: 0.00145 },
          },
          {
            workload: 'signEnvelope',
            candidateVariant: '6b',
            speedupMedian: 23.1,
            baseline: { medianMs: 0.443 },
            candidate: { medianMs: 0.019 },
          },
          {
            workload: 'verifyChain 1000',
            candidateVariant: '6b',
            speedupMedian: 45.72,
            baseline: { medianMs: 760.6 },
            candidate: { medianMs: 16.71 },
          },
        ],
      }),
    ).toBe('23.10x');

    expect(
      formatBestSpeedup({
        id: '06',
        comparisons: [
          {
            workload: 'verifyChain 1000',
            candidateVariant: '6b',
            speedupMedian: 45.72,
            baseline: { medianMs: 760.6 },
            candidate: { medianMs: 16.71 },
          },
        ],
      }),
    ).toBe('n/a (exp only)');

    expect(
      formatBestSpeedup({
        id: '01',
        comparisons: [
          {
            workload: 'concurrent8RunLog',
            candidateVariant: '1c',
            speedupMedian: 8.49,
            baseline: { medianMs: 23.14 },
            candidate: { medianMs: 2.72 },
          },
        ],
      }),
    ).toBe('n/a (exp only)');

    expect(
      formatBestSpeedup({
        id: '13',
        goBenchmarks: [
          { name: 'BenchmarkPerfSQLiteIngestFullBaseline16', medianNsPerOp: 16_900_000 },
          { name: 'BenchmarkPerfSQLiteIngestFullGroupCommit16', medianNsPerOp: 4_050_000 },
        ],
      }),
    ).toBe('n/a (exp only)');

    expect(
      formatBestSpeedup({
        id: '13',
        goBenchmarks: [
          { name: 'BenchmarkPerfEqualParamBaseline', medianNsPerOp: 647.9 },
          { name: 'BenchmarkPerfEqualParamFast', medianNsPerOp: 105.6 },
          { name: 'BenchmarkPerfSQLiteIngestFullBaseline16', medianNsPerOp: 16_900_000 },
          { name: 'BenchmarkPerfSQLiteIngestFullGroupCommit16', medianNsPerOp: 4_050_000 },
        ],
      }),
    ).toBe('6.14x');
  });

  it('evaluateCoverageReport fails closed when 00-coverage-check.test.ts or any suite exit code fails', () => {
    const unitFiles = [
      GUARD_TEST_FILE,
      'scripts/perf/tests/02-localize.test.ts',
      'scripts/perf/tests/03-protocol-codec.test.ts',
      'scripts/perf/tests/04-noise-transport.test.ts',
      'scripts/perf/tests/05-realtime-event-log.test.ts',
      'scripts/perf/tests/06-audit-crypto.test.ts',
      'scripts/perf/tests/07-chat-markdown.test.ts',
      'scripts/perf/tests/09-agent-net.test.ts',
      'scripts/perf/tests/10-digger-redaction.test.ts',
      'scripts/perf/tests/11-digger-walk-guard.test.ts',
      'scripts/perf/tests/12-client-inbox-cache.test.ts',
    ];
    const intFiles = [
      'scripts/perf/tests/01-commit-pipeline.int.test.ts',
      'scripts/perf/tests/02-home-overview.int.test.ts',
      'scripts/perf/tests/08-postgres-chats-search.int.test.ts',
    ];
    const mkVitestReport = (files: readonly string[], failedFile?: string): VitestJsonReport => ({
      success: failedFile === undefined,
      testResults: files.map((f) => ({
        name: `/repo/${f}`,
        status: f === failedFile ? 'failed' : 'passed',
        assertionResults: [{ status: f === failedFile ? 'failed' : 'passed' }],
      })),
    });
    const goResults = new Map<string, GoNamedTestResult>([
      ['./internal/rules', { passed: true, passedCount: 1 }],
      ['./internal/hub', { passed: true, passedCount: 1 }],
    ]);
    const benchReports: BenchPathReport[] = CRITICAL_PATHS.map((p) =>
      p.kind === 'go'
        ? {
            id: p.id,
            goBenchmarks: [
              { name: 'BenchmarkPerfEqualParamBaseline', medianNsPerOp: 600 },
              { name: 'BenchmarkPerfEqualParamFast', medianNsPerOp: 100 },
            ],
          }
        : {
            id: p.id,
            comparisons: [
              {
                workload: 'ordinary',
                candidateVariant: `${Number(p.id)}a`,
                speedupMedian: 2.5,
                baseline: { medianMs: 10 },
                candidate: { medianMs: 4 },
              },
            ],
          },
    );

    const passing = evaluateCoverageReport({
      unitExit: 0,
      intExit: 0,
      benchExit: 0,
      unitReport: mkVitestReport(unitFiles),
      intReport: mkVitestReport(intFiles),
      goResults,
      benchReport: { reports: benchReports },
      durationSec: 12.3,
    });
    expect(passing.overallPassed).toBe(true);
    expect(passing.harnessGuardsPassed).toBe(true);
    expect(passing.coveredPaths).toBe(13);
    expect(passing.percentage).toBe(100);

    // Failing 00-coverage-check.test.ts must NOT report 100% coverage even with all exit codes 0 and success=true.
    const failedGuard = evaluateCoverageReport({
      unitExit: 0,
      intExit: 0,
      benchExit: 0,
      unitReport: { ...mkVitestReport(unitFiles, GUARD_TEST_FILE), success: true },
      intReport: mkVitestReport(intFiles),
      goResults,
      benchReport: { reports: benchReports },
      durationSec: 12.3,
    });
    expect(failedGuard.harnessGuardsPassed).toBe(false);
    expect(failedGuard.overallPassed).toBe(false);
    expect(failedGuard.coveredPaths).toBe(0);
    expect(failedGuard.percentage).toBe(0);

    // unitReport.success === false with exit code 0 must also fail closed.
    const badUnitSuccess = evaluateCoverageReport({
      unitExit: 0,
      intExit: 0,
      benchExit: 0,
      unitReport: { ...mkVitestReport(unitFiles), success: false },
      intReport: mkVitestReport(intFiles),
      goResults,
      benchReport: { reports: benchReports },
      durationSec: 12.3,
    });
    expect(badUnitSuccess.harnessGuardsPassed).toBe(false);
    expect(badUnitSuccess.overallPassed).toBe(false);
    expect(badUnitSuccess.percentage).toBe(0);

    // Non-zero unitExit alone (e.g. crash/unhandled error after path tests passed) must fail closed.
    const badUnitExit = evaluateCoverageReport({
      unitExit: 1,
      intExit: 0,
      benchExit: 0,
      unitReport: mkVitestReport(unitFiles),
      intReport: mkVitestReport(intFiles),
      goResults,
      benchReport: { reports: benchReports },
      durationSec: 12.3,
    });
    expect(badUnitExit.harnessGuardsPassed).toBe(false);
    expect(badUnitExit.overallPassed).toBe(false);
    expect(badUnitExit.percentage).toBe(0);

    // Isolated non-zero intExit must also fail closed.
    const badIntExit = evaluateCoverageReport({
      unitExit: 0,
      intExit: 1,
      benchExit: 0,
      unitReport: mkVitestReport(unitFiles),
      intReport: mkVitestReport(intFiles),
      goResults,
      benchReport: { reports: benchReports },
      durationSec: 12.3,
    });
    expect(badIntExit.harnessGuardsPassed).toBe(false);
    expect(badIntExit.overallPassed).toBe(false);
    expect(badIntExit.percentage).toBe(0);

    // Isolated non-zero benchExit must also fail closed.
    const badBenchExit = evaluateCoverageReport({
      unitExit: 0,
      intExit: 0,
      benchExit: 1,
      unitReport: mkVitestReport(unitFiles),
      intReport: mkVitestReport(intFiles),
      goResults,
      benchReport: { reports: benchReports },
      durationSec: 12.3,
    });
    expect(badBenchExit.harnessGuardsPassed).toBe(false);
    expect(badBenchExit.overallPassed).toBe(false);
    expect(badBenchExit.percentage).toBe(0);
  });

  describe('parts that ran side by side', () => {
    const tests: PartResult = {
      durationSec: 90,
      tests: {
        unitExit: 0,
        intExit: 0,
        unitReport: { success: true, testResults: [] },
        intReport: { success: true, testResults: [] },
        goResults: { './internal/hub': { passed: true, passedCount: 2 } },
      },
    };
    const bench = (...paths: string[]): PartResult => ({
      durationSec: 120,
      bench: { paths, exit: 0, report: { reports: paths.map((id) => ({ id })) } },
    });
    const ids = CRITICAL_PATHS.map((path) => path.id);

    it('become one result with every path and the longest part as its time', () => {
      const merged = mergeParts([bench(...ids.slice(4)), tests, bench(...ids.slice(0, 4))]);
      expect(merged).toMatchObject({ unitExit: 0, intExit: 0, benchExit: 0, durationSec: 120, problems: [] });
      expect(merged.benchReport?.reports?.map((report) => report.id).sort()).toEqual(ids);
      expect(merged.goResults.get('./internal/hub')?.passed).toBe(true);
    });

    it('fail when a part is missing, runs twice or ended with an error', () => {
      expect(mergeParts([bench(...ids)])).toMatchObject({ unitExit: 1, intExit: 1, benchExit: 0 });
      expect(mergeParts([tests, tests, bench(...ids)])).toMatchObject({ unitExit: 1, intExit: 1 });
      expect(mergeParts([tests, bench(...ids.slice(1))]).problems).toEqual([
        `path ${ids[0]} was measured by 0 parts, not 1`,
      ]);
      expect(mergeParts([tests, bench(...ids), bench(ids[2] as string)]).benchExit).toBe(1);
      const failed = bench(...ids);
      if (failed.bench) failed.bench.exit = 1;
      expect(mergeParts([tests, failed]).benchExit).toBe(1);
      expect(mergeParts([])).toMatchObject({ unitExit: 1, intExit: 1, benchExit: 1 });
    });

    it('cover every critical path exactly once in the workflow', () => {
      const workflow = readFileSync(
        resolve(REPO_ROOT, '.github/workflows/critical-path-speedups.yml'),
        'utf8',
      );
      const parts = [...workflow.matchAll(/^ +only: '([^']+)'$/gm)].map((match) => match[1] as string);
      expect(parts.filter((part) => part === 'tests')).toHaveLength(1);
      const paths = parts.filter((part) => part !== 'tests').flatMap((part) => part.split(','));
      expect(paths.sort()).toEqual(ids);
    });
  });

  it('with-isolated-pg.sh reads full startup logs without a pipefail grep -q pipe', () => {
    const script = readFileSync(resolve(REPO_ROOT, 'scripts/perf/with-isolated-pg.sh'), 'utf8');
    expect(script).not.toMatch(/\|\s*grep\s+-[^\n]*q/);
    expect(script).toContain('PostgreSQL init process complete');
    expect(script).toContain('SELECT 1');
  });

  it('committed canonical dataset covers all 13 paths, all runs, non-null GC/throughput/observations, and fingerprints', () => {
    const raw = readFileSync(resolve(REPO_ROOT, 'docs/perf/critical-path-speedups-data.json'), 'utf8');
    expect(raw).not.toMatch(/\/(scratch|home|Users)\//);
    expect(raw).not.toContain('adversarial_redos');

    const data = JSON.parse(raw) as CanonicalDataset;
    assertCanonicalDatasetEvidence(data);
  });

  it('rejects missing or empty evidence in canonical dataset records', () => {
    const base = JSON.parse(
      readFileSync(resolve(REPO_ROOT, 'docs/perf/critical-path-speedups-data.json'), 'utf8'),
    ) as CanonicalDataset;

    // 1. Null GC field on a comparison row must fail.
    const nullGc = structuredClone(base);
    (nullGc.nodeComparisons[0] as unknown as Record<string, unknown>).baselineGcUsPerOp = null;
    expect(() => assertCanonicalDatasetEvidence(nullGc)).toThrow();

    // 2. Empty Path 02 baseline observations must fail.
    const emptyBaselineObs = structuredClone(base);
    (emptyBaselineObs as unknown as Record<string, unknown>).nodeBaselineObservations = [];
    expect(() => assertCanonicalDatasetEvidence(emptyBaselineObs)).toThrow();

    // 3. Missing Path 01 concurrent8RunLog commits/s (unitsPerSec) must fail.
    const missingUnits = structuredClone(base);
    const p01Row = missingUnits.nodeComparisons.find(
      (c) => c.pathId === '01' && c.workload === 'concurrent8RunLog',
    );
    expect(p01Row).toBeDefined();
    delete (p01Row as unknown as Record<string, unknown>).candidateUnitsPerSec;
    expect(() => assertCanonicalDatasetEvidence(missingUnits)).toThrow();

    // 4. Empty or missing named Path 01 1c 2x2 candidate observations must fail (even when length === 4).
    const emptyCandObs = structuredClone(base);
    (emptyCandObs as unknown as Record<string, unknown>).nodeCandidateObservations = [];
    expect(() => assertCanonicalDatasetEvidence(emptyCandObs)).toThrow();
    const missingNamedCell = structuredClone(base);
    const dupCells = [...base.nodeCandidateObservations];
    const firstCell = dupCells[0];
    expect(firstCell).toBeDefined();
    if (firstCell) dupCells[dupCells.length - 1] = structuredClone(firstCell);
    (missingNamedCell as unknown as Record<string, unknown>).nodeCandidateObservations = dupCells;
    expect(() => assertCanonicalDatasetEvidence(missingNamedCell)).toThrow();

    // 5. Missing SHA-256 fingerprints on an ephemeral snapshot run must fail.
    const missingHashes = structuredClone(base);
    const eph = missingHashes.runs.find((r) => r.snapshotKind === 'ephemeral-fast-test-snapshot');
    expect(eph).toBeDefined();
    (eph as unknown as Record<string, unknown>).measuredFileSha256 = {};
    expect(() => assertCanonicalDatasetEvidence(missingHashes)).toThrow();
  });
});
