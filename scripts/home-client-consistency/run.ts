/**
 * Bundled runner for the Whombat Home cross-client consistency measurement.
 * Invoked via `scripts/measure-home-client-consistency.ts`.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import {
  type ClientViolation,
  type ConsistencySuiteResult,
  type FamilyReport,
  runHomeClientConsistencySuite,
} from './suite.ts';

interface MeasurementResult {
  readonly target: number | null;
  readonly scale: number;
  readonly repeat: number;
  readonly identicalAcrossRepeats: boolean;
  readonly totalChecks: number;
  readonly passedChecks: number;
  readonly violations: number;
  readonly unmarkedStale: number;
  readonly conflictingConfirmed: number;
  readonly privacyOrCompat: number;
  readonly passed: boolean;
  readonly summary: string;
  readonly durationMs: number;
  readonly repeatDurationsMs: readonly number[];
  readonly families: readonly FamilyReport[];
  readonly sampleViolations: readonly ClientViolation[];
  readonly measuredAt: string;
  readonly nodeVersion: string;
  readonly platform: string;
}

function formatMarkdown(res: MeasurementResult): string {
  const statusLine =
    res.target === null
      ? `- **Measured**: **${res.violations}** unmarked stale readings or conflicting confirmed states across **${res.totalChecks.toLocaleString('en-US')}** cross-client checks (${(res.durationMs / 1000).toFixed(2)} s)`
      : `- **Measured**: **${res.violations}** unmarked stale readings or conflicting confirmed states across **${res.totalChecks.toLocaleString('en-US')}** cross-client checks (target: <= ${res.target}) — **${res.passed ? 'PASS' : 'FAIL'}**`;
  const lines = [
    '## Unmarked stale readings or conflicting confirmed states across supported clients',
    '',
    statusLine,
    `- **Breakdown**: ${res.unmarkedStale} unmarked stale · ${res.conflictingConfirmed} conflicting confirmed · ${res.privacyOrCompat} privacy/compat`,
    `- **Workload**: scale ${res.scale}×, ${res.repeat} repeat${res.repeat === 1 ? '' : 's'} (deterministic identical results: ${res.identicalAcrossRepeats ? 'yes' : 'NO'}), median ${(res.durationMs / 1000).toFixed(2)} s`,
    `- **Clients checked**: Web (Home, Rooms, Routines, Energy, Activity, Settings, Diagnostics), Mobile (Household tabs, Rooms, Settings), Dark Web Wall Display, Android Snapshot Widget, iPhone Widget Fixtures & Entitlement Fallback, 2.12 ↔ 2.13 compatibility`,
    `- **Runtime**: Node ${res.nodeVersion} on ${res.platform}`,
    '',
    '| Scenario family | Checks | Passed | Violations | Time |',
    '| --- | ---: | ---: | ---: | ---: |',
  ];
  for (const f of res.families) {
    lines.push(
      `| ${f.name} | ${f.checks} | ${f.passed} | ${f.violations} | ${(f.durationMs / 1000).toFixed(2)} s |`,
    );
  }
  lines.push(
    `| **Total** | **${res.totalChecks}** | **${res.passedChecks}** | **${res.violations}** | **${(res.durationMs / 1000).toFixed(2)} s** |`,
  );
  if (res.sampleViolations.length > 0) {
    lines.push('', '### Sample violations (distinct causes)', '');
    for (const v of res.sampleViolations) {
      lines.push(`- \`${v.family}/${v.id}\` [${v.kind}] (${v.clients}): ${v.reason}`);
    }
  }
  lines.push('');
  return lines.join('\n');
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      target: { type: 'string' },
      scale: { type: 'string' },
      repeat: { type: 'string' },
      json: { type: 'string' },
      markdown: { type: 'string' },
    },
  });

  const target = values.target === undefined ? null : Number(values.target);
  if (target !== null && (!Number.isInteger(target) || target < 0)) {
    throw new Error(`Invalid --target value: ${values.target}`);
  }
  const scale = values.scale === undefined ? 1 : Number(values.scale);
  if (!Number.isInteger(scale) || scale < 1 || scale > 20) {
    throw new Error(`Invalid --scale value: ${String(values.scale)} (expected integer 1..20)`);
  }
  const repeat = values.repeat === undefined ? 1 : Number(values.repeat);
  if (!Number.isInteger(repeat) || repeat < 1 || repeat > 10) {
    throw new Error(`Invalid --repeat value: ${String(values.repeat)} (expected integer 1..10)`);
  }

  const runs: ConsistencySuiteResult[] = [];
  for (let i = 0; i < repeat; i++) {
    runs.push(await runHomeClientConsistencySuite({ scale }));
  }

  const first = runs[0] as ConsistencySuiteResult;
  const signature = (r: ConsistencySuiteResult) =>
    JSON.stringify({
      totalChecks: r.totalChecks,
      totalViolations: r.totalViolations,
      unmarkedStale: r.unmarkedStale,
      conflictingConfirmed: r.conflictingConfirmed,
      privacyOrCompat: r.privacyOrCompat,
      violations: r.violations,
    });
  const firstSig = signature(first);
  const identicalAcrossRepeats = runs.every((r) => signature(r) === firstSig);

  const durations = runs.map((r) => r.durationMs).sort((a, b) => a - b);
  const medianDuration = durations[Math.floor(durations.length / 2)] ?? first.durationMs;

  const seenReasons = new Set<string>();
  const sampleViolations: ClientViolation[] = [];
  for (const v of first.violations) {
    const key = `${v.family}:${v.kind}:${v.reason.replace(/\d+/g, '#')}`;
    if (!seenReasons.has(key)) {
      seenReasons.add(key);
      sampleViolations.push(v);
      if (sampleViolations.length >= 25) break;
    }
  }

  const passed = identicalAcrossRepeats && (target === null || first.totalViolations <= target);
  const result: MeasurementResult = {
    target,
    scale,
    repeat,
    identicalAcrossRepeats,
    totalChecks: first.totalChecks,
    passedChecks: first.passedChecks,
    violations: first.totalViolations,
    unmarkedStale: first.unmarkedStale,
    conflictingConfirmed: first.conflictingConfirmed,
    privacyOrCompat: first.privacyOrCompat,
    passed,
    summary: String(first.totalViolations),
    durationMs: medianDuration,
    repeatDurationsMs: runs.map((r) => Math.round(r.durationMs * 10) / 10),
    families: first.families,
    sampleViolations,
    measuredAt: new Date().toISOString(),
    nodeVersion: process.version,
    platform: `${process.platform}-${process.arch}`,
  };

  const md = formatMarkdown(result);
  if (values.json) {
    const out = resolve(values.json);
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, `${JSON.stringify(result, null, 2)}\n`, 'utf8');
  }
  if (values.markdown) {
    const out = resolve(values.markdown);
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, md, 'utf8');
  }

  process.stdout.write(`${md}\n`);
  process.stdout.write(`SUMMARY: ${result.summary}\n`);
  if (!identicalAcrossRepeats) {
    process.stderr.write('FAIL: repeated runs did not produce identical results.\n');
    process.exitCode = 1;
  } else if (!passed && target !== null) {
    process.stderr.write(
      `FAIL: ${result.violations} unmarked stale readings or conflicting confirmed states exceeds target <= ${target}.\n`,
    );
    process.exitCode = 1;
  }
}

main().catch((err) => {
  process.stderr.write(
    `measure-home-client-consistency error: ${err instanceof Error ? err.message : String(err)}\n`,
  );
  process.exit(1);
});
