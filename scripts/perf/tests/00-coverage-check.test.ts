import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { formatBestSpeedup, parseGoTestJson } from '../check-coverage.ts';

const REPO_ROOT = resolve(import.meta.dirname, '../../..');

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
    ).toBe('8.49x (exp)');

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

  it('with-isolated-pg.sh reads full startup logs without a pipefail grep -q pipe', () => {
    const script = readFileSync(resolve(REPO_ROOT, 'scripts/perf/with-isolated-pg.sh'), 'utf8');
    expect(script).not.toMatch(/\|\s*grep\s+-[^\n]*q/);
    expect(script).toContain('PostgreSQL init process complete');
    expect(script).toContain('SELECT 1');
  });

  it('committed canonical dataset covers all 13 paths, all runs, and stays sanitized', () => {
    const raw = readFileSync(resolve(REPO_ROOT, 'docs/perf/critical-path-speedups-data.json'), 'utf8');
    expect(raw).not.toMatch(/\/(scratch|home|Users)\//);
    expect(raw).not.toContain('adversarial_redos');

    const data = JSON.parse(raw) as {
      runs: readonly Record<string, unknown>[];
      nodeComparisons: readonly {
        pathId: string;
        workload: string;
        candidateVariant: string;
        baselineMedianMs: number;
        candidateMedianMs: number;
        speedupMedian: number;
        speedupCi95Low: number;
        speedupCi95High: number;
        noiseFloorRatio: number;
      }[];
      goBenchmarks: readonly {
        runId: string;
        name: string;
        medianNsPerOp: number;
        superseded?: boolean;
      }[];
    };

    expect(data.runs.length).toBeGreaterThanOrEqual(5);
    for (const run of data.runs) {
      expect(run).not.toHaveProperty('host');
      expect(typeof run.measuredGitSha).toBe('string');
    }
    const coveredIds = new Set<string>();
    for (const c of data.nodeComparisons) {
      coveredIds.add(c.pathId);
      expect(Number.isFinite(c.baselineMedianMs) && c.baselineMedianMs > 0).toBe(true);
      expect(Number.isFinite(c.candidateMedianMs) && c.candidateMedianMs > 0).toBe(true);
      expect(Number.isFinite(c.speedupMedian) && c.speedupMedian > 0).toBe(true);
      expect(Number.isFinite(c.speedupCi95Low) && c.speedupCi95Low > 0).toBe(true);
      expect(Number.isFinite(c.speedupCi95High) && c.speedupCi95High >= c.speedupCi95Low).toBe(true);
      expect(Number.isFinite(c.noiseFloorRatio) && c.noiseFloorRatio >= 1).toBe(true);
    }
    const activeGo = data.goBenchmarks.filter((g) => !g.superseded);
    expect(activeGo.length).toBeGreaterThanOrEqual(18);
    coveredIds.add('13');
    for (let i = 1; i <= 13; i++) {
      expect(coveredIds.has(String(i).padStart(2, '0'))).toBe(true);
    }
  });
});
