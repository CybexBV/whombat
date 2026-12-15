/**
 * Compiles a sanitized, self-contained canonical JSON dataset (`docs/perf/integrated-beta-speedups-data.json`)
 * from raw Step 10 benchmark, coverage, Postgres calibration, and TUF Beta verification outputs.
 *
 * Strips hostnames, local filesystem paths, and bulky raw per-sample arrays while keeping full medians,
 * p95s, cold latencies, GC metrics, max RSS, throughput, 95% CIs, noise floors, and per-file SHA-256 digests.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = resolve(import.meta.dirname, '../..');
const MiB = 1024 * 1024;
const LOCAL_PATH_RE = /(?<![A-Za-z0-9_.-])\/(scratch|home|Users)\//;
// Matches the proximity pattern TruffleHog's PhraseAccessToken detector flags on bare "phrases.ts": "<64-hex>" entries.
export const PHRASE_HEX_PROXIMITY_RE = /phrase[\s\S]{0,40}[0-9a-f]{64}/i;

/**
 * Structured SHA-256 fingerprint for a source file. Keeping `algorithm` and `bytes`
 * between the path key and the 64-hex digest prevents secret scanners from mistaking
 * digests next to paths like `phrases.ts` for access tokens, without allowlisting the dataset.
 */
export interface FileFingerprint {
  algorithm: 'sha256';
  bytes: number;
  digest: string;
}

export function fingerprintBytes(buf: Buffer): FileFingerprint {
  return {
    algorithm: 'sha256',
    bytes: buf.byteLength,
    digest: createHash('sha256').update(buf).digest('hex'),
  };
}

export function fingerprintFile(absPath: string): FileFingerprint {
  return fingerprintBytes(readFileSync(absPath));
}

const FINGERPRINTED_FILES = [
  'scripts/perf/run.ts',
  'scripts/perf/check-coverage.ts',
  'scripts/perf/bench-combined-e2e.ts',
  'scripts/perf/bench-07-web-mobile.ts',
  'scripts/perf/bench-02-12-integrated.ts',
  'scripts/perf/verify-beta-release.ts',
  'scripts/perf/lib/harness.ts',
  'scripts/perf/lib/runner-process.ts',
  'scripts/perf/lib/pg-lease.ts',
  'scripts/perf/paths/01-e2e-commit-pipeline.ts',
  'scripts/perf/paths/02-e2e-home-overview.ts',
  'scripts/perf/paths/03-protocol-codec-wire.ts',
  'scripts/perf/paths/04-noise-transport-dataplane.ts',
  'scripts/perf/paths/05-realtime-event-log.ts',
  'scripts/perf/paths/06-audit-crypto-chain.ts',
  'scripts/perf/paths/07-chat-markdown-pipeline.ts',
  'scripts/perf/paths/08-postgres-chats-search.ts',
  'scripts/perf/paths/09-agent-net-firewall.ts',
  'scripts/perf/paths/10-digger-redaction.ts',
  'scripts/perf/paths/11-digger-walk-guard.ts',
  'scripts/perf/paths/12-client-inbox-cache.ts',
  'hosts/internal/rules/perf_bench_test.go',
  'hosts/internal/hub/perf_bench_test.go',
  'apps/server/src/commit/pipeline.ts',
  'apps/server/src/audit/sign.ts',
  'apps/server/src/i18n/phrases.ts',
  'apps/server/src/managed/events.ts',
  'apps/server/src/managed/read-cache.ts',
  'apps/server/src/managed/wire-compression.ts',
  'apps/server/src/chats/unread.ts',
  'apps/server/src/read/conversations.ts',
  'apps/server/src/read/search.ts',
  'apps/server/src/db/migrations/0136_unread_search_indexes.sql',
  'apps/agent-net/src/rules.ts',
  'apps/agent-net/src/held.ts',
  'packages/core/src/audit/canonical.ts',
  'packages/core/src/audit/chain.ts',
  'packages/core/src/text/markdown.ts',
  'packages/core/src/text/emoji.ts',
  'packages/core/src/text/fold.ts',
  'packages/protocol/src/session/codec.ts',
  'packages/protocol/src/deflate.ts',
  'packages/secure-channel/src/secure-byte-stream.ts',
  'packages/client/src/chat/inbox.ts',
  'packages/client/src/home/time.ts',
  'packages/client/src/i18n/tree.ts',
  'packages/client/src/query/reducers.ts',
  'packages/digger/src/browser/redaction.ts',
  'packages/digger/src/compress/prompt.ts',
  'packages/digger/src/tools/files.ts',
  'packages/digger/src/tools/grep-worker.ts',
  'packages/digger/src/tools/paths.ts',
  'hosts/internal/hub/hub.go',
  'hosts/internal/rules/alerts.go',
  'hosts/internal/rules/engine.go',
] as const;

interface RawSampleStats {
  medianMs: number;
  p95Ms: number;
  coldFirstMs?: number;
  opsPerSec: number;
  unitsPerSec?: number;
  totalOps: number;
  peakRssBytes?: number;
  processMaxRssBytes?: number;
  gc?: { count?: number; durationMs?: number };
}

interface RawComparison {
  workload: string;
  candidateVariant: string;
  rounds: number;
  processesPerVariant: number;
  noiseFloorRatio: number;
  speedupMedian: number;
  speedupP95: number;
  speedupCi95Low: number;
  speedupCi95High: number;
  exceedsNoiseFloor: boolean;
  baseline: RawSampleStats;
  candidate: RawSampleStats;
  baselineExtra?: Record<string, unknown>;
  extra?: Record<string, unknown>;
}

interface RawRunReport {
  meta: {
    timestamp: string;
    gitSha: string;
    nodeVersion: string;
    goVersion: string;
    cpuModel: string;
    cpuThreads: number;
    totalMemoryGiB: number;
    rounds: number;
    quick: boolean;
  };
  reports: Array<{
    id: string;
    slug: string;
    title: string;
    kind: 'node' | 'go';
    skipped?: string;
    baselineObservations?: Array<{
      workload: string;
      stats: RawSampleStats;
      extra?: Record<string, unknown>;
    }>;
    candidateObservations?: Array<{
      variant: string;
      workload: string;
      processes: number;
      stats: RawSampleStats;
      extra?: Record<string, unknown>;
    }>;
    comparisons?: RawComparison[];
    goBenchmarks?: Array<{
      name: string;
      pkg: string;
      runs: number;
      medianNsPerOp: number;
      medianBytesPerOp: number;
      medianAllocsPerOp: number;
      rawNsPerOp: number[];
    }>;
  }>;
}

function round(n: number, digits = 4): number {
  if (!Number.isFinite(n)) return 0;
  const f = 10 ** digits;
  return Math.round(n * f) / f;
}

function sanitizeValue(val: unknown): unknown {
  if (typeof val === 'string') {
    if (LOCAL_PATH_RE.test(val)) {
      return val.replaceAll(/(?<![A-Za-z0-9_.-])\/(scratch|home|Users)\/[^\s'",)]+/g, '<local-path>');
    }
    return val;
  }
  if (Array.isArray(val)) return val.map(sanitizeValue);
  if (val && typeof val === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      if (k === 'host' || k === 'hostname' || k === 'samplesMs' || k === 'rawSamplesMs') continue;
      out[k] = sanitizeValue(v);
    }
    return out;
  }
  return val;
}

function gcUsPerOp(stats: RawSampleStats): number {
  const dur = stats.gc?.durationMs ?? 0;
  return stats.totalOps > 0 ? round((dur * 1000) / stats.totalOps, 4) : 0;
}

function maxRssMiB(stats: RawSampleStats): number {
  const bytes = stats.processMaxRssBytes ?? stats.peakRssBytes ?? 0;
  return round(bytes / MiB, 2);
}

function parseCli(argv: readonly string[]) {
  const runFiles: string[] = [];
  let bench07 = '';
  let bench0212 = '';
  let combined = '';
  let coverage = '';
  let beta = '';
  let pgCal = '';
  let out = resolve(REPO_ROOT, 'docs/perf/integrated-beta-speedups-data.json');
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => {
      const v = argv[++i];
      if (!v) throw new Error(`Missing value for ${a}`);
      return resolve(v);
    };
    if (a === '--run') runFiles.push(next());
    else if (a === '--bench07') bench07 = next();
    else if (a === '--bench0212') bench0212 = next();
    else if (a === '--combined') combined = next();
    else if (a === '--coverage') coverage = next();
    else if (a === '--beta') beta = next();
    else if (a === '--pg-cal') pgCal = next();
    else if (a === '--out') out = next();
    else throw new Error(`Unknown arg: ${a}`);
  }
  if (runFiles.length === 0) throw new Error('At least one --run <file> is required');
  return { runFiles, bench07, bench0212, combined, coverage, beta, pgCal, out };
}

function readJson<T>(filePath: string): T {
  return JSON.parse(readFileSync(filePath, 'utf8')) as T;
}

function main(): void {
  const cli = parseCli(process.argv.slice(2));
  const mergedRuns = cli.runFiles.map((f) => readJson<RawRunReport>(f));
  const firstMeta = mergedRuns[0]?.meta;
  if (!firstMeta) throw new Error('Empty run report');

  const nodeBaselineObservations: unknown[] = [];
  const nodeCandidateObservations: unknown[] = [];
  const nodeComparisons: unknown[] = [];
  const goBenchmarks: unknown[] = [];

  for (const run of mergedRuns) {
    for (const rep of run.reports) {
      if (rep.skipped) throw new Error(`Path ${rep.id} was skipped: ${rep.skipped}`);
      for (const obs of rep.baselineObservations ?? []) {
        nodeBaselineObservations.push({
          pathId: rep.id,
          workload: obs.workload,
          medianMs: round(obs.stats.medianMs, 5),
          p95Ms: round(obs.stats.p95Ms, 5),
          opsPerSec: round(obs.stats.opsPerSec, 3),
          gcUsPerOp: gcUsPerOp(obs.stats),
          maxRssMiB: maxRssMiB(obs.stats),
          extra: sanitizeValue(obs.extra),
        });
      }
      for (const obs of rep.candidateObservations ?? []) {
        nodeCandidateObservations.push({
          pathId: rep.id,
          variant: obs.variant,
          workload: obs.workload,
          processes: obs.processes,
          medianMs: round(obs.stats.medianMs, 5),
          p95Ms: round(obs.stats.p95Ms, 5),
          opsPerSec: round(obs.stats.opsPerSec, 3),
          ...(obs.stats.unitsPerSec !== undefined ? { unitsPerSec: round(obs.stats.unitsPerSec, 3) } : {}),
          gcUsPerOp: gcUsPerOp(obs.stats),
          maxRssMiB: maxRssMiB(obs.stats),
          extra: sanitizeValue(obs.extra),
        });
      }
      for (const c of rep.comparisons ?? []) {
        nodeComparisons.push({
          pathId: rep.id,
          workload: c.workload,
          candidateVariant: c.candidateVariant,
          rounds: c.rounds,
          processesPerVariant: c.processesPerVariant,
          baselineMedianMs: round(c.baseline.medianMs, 6),
          baselineP95Ms: round(c.baseline.p95Ms, 6),
          baselineColdMs: round(c.baseline.coldFirstMs ?? 0, 6),
          baselineOpsPerSec: round(c.baseline.opsPerSec, 3),
          ...(c.baseline.unitsPerSec !== undefined
            ? { baselineUnitsPerSec: round(c.baseline.unitsPerSec, 3) }
            : {}),
          baselineGcUsPerOp: gcUsPerOp(c.baseline),
          baselineGcDurationMs: round(c.baseline.gc?.durationMs ?? 0, 4),
          baselineTotalOps: c.baseline.totalOps,
          baselineMaxRssMiB: maxRssMiB(c.baseline),
          candidateMedianMs: round(c.candidate.medianMs, 6),
          candidateP95Ms: round(c.candidate.p95Ms, 6),
          candidateColdMs: round(c.candidate.coldFirstMs ?? 0, 6),
          candidateOpsPerSec: round(c.candidate.opsPerSec, 3),
          ...(c.candidate.unitsPerSec !== undefined
            ? { candidateUnitsPerSec: round(c.candidate.unitsPerSec, 3) }
            : {}),
          candidateGcUsPerOp: gcUsPerOp(c.candidate),
          candidateGcDurationMs: round(c.candidate.gc?.durationMs ?? 0, 4),
          candidateTotalOps: c.candidate.totalOps,
          candidateMaxRssMiB: maxRssMiB(c.candidate),
          speedupMedian: round(c.speedupMedian, 4),
          speedupP95: round(c.speedupP95, 4),
          speedupCi95Low: round(c.speedupCi95Low, 4),
          speedupCi95High: round(c.speedupCi95High, 4),
          noiseFloorRatio: round(c.noiseFloorRatio, 4),
          exceedsNoiseFloor: c.exceedsNoiseFloor,
          ...(c.baselineExtra ? { baselineExtra: sanitizeValue(c.baselineExtra) } : {}),
          ...(c.extra ? { extra: sanitizeValue(c.extra) } : {}),
        });
      }
      for (const g of rep.goBenchmarks ?? []) {
        goBenchmarks.push({
          pathId: rep.id,
          pkg: g.pkg,
          name: g.name,
          runs: g.runs,
          medianNsPerOp: round(g.medianNsPerOp, 3),
          medianBytesPerOp: g.medianBytesPerOp,
          medianAllocsPerOp: g.medianAllocsPerOp,
          rawNsPerOp: g.rawNsPerOp.map((x) => round(x, 3)),
        });
      }
    }
  }

  const fileSha256: Record<string, FileFingerprint> = {};
  for (const rel of FINGERPRINTED_FILES) {
    const abs = resolve(REPO_ROOT, rel);
    if (!existsSync(abs)) throw new Error(`Missing fingerprinted file: ${rel}`);
    fileSha256[rel] = fingerprintFile(abs);
  }

  const dataset = {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    provenance: {
      preProjectBaselineCommit: '711b14c57c29dadedd3883ebf942cdc7953d81eb',
      preProjectBetaRelease: 'whombat-20261214.24',
      preProjectOpsVersion: '0.417.29',
      explorationHarnessCommit: '01390ac16466d0230f3d79e33d3a688479893d7e',
      integratedCommit: firstMeta.gitSha,
      integratedBetaRelease: 'whombat-20261215.18',
      integratedOpsVersion: '0.419.9',
      stableProductionRelease: 'whombat-20261212.4',
      measurementHost: {
        role: 'equivalent-dev-workstation',
        architecture: 'x86_64 (Zen 5)',
        cpuModel: firstMeta.cpuModel,
        cpuThreads: firstMeta.cpuThreads,
        totalMemoryGiB: firstMeta.totalMemoryGiB,
        nodeVersion: firstMeta.nodeVersion,
        goVersion: firstMeta.goVersion,
        rounds: firstMeta.rounds,
        quick: firstMeta.quick,
        timestamps: mergedRuns.map((r) => r.meta.timestamp),
      },
      targetApplianceClass: {
        model: 'ASUS ROG Flow Z13 (bare metal, host-encrypted)',
        architecture: 'x86_64 (Zen 5)',
        cpuModel: 'AMD RYZEN AI MAX 390 w/ Radeon 8050S',
        cores: 12,
        threads: 24,
        usableMemoryGiB: 27.0,
        storage: '1 TB NVMe (ext4 root, btrfs persist)',
        kernel: '7.3.7',
        note: 'Not stress-benchmarked directly because it holds live owner data; compared against equivalent Zen 5 workstation.',
      },
    },
    pgCalibration: cli.pgCal ? sanitizeValue(readJson(cli.pgCal)) : null,
    coverage: cli.coverage ? sanitizeValue(readJson(cli.coverage)) : null,
    betaRelease: cli.beta ? sanitizeValue(readJson(cli.beta)) : null,
    nodeBaselineObservations,
    nodeCandidateObservations,
    nodeComparisons,
    goBenchmarks,
    combinedE2e: cli.combined ? sanitizeValue(readJson(cli.combined)) : null,
    bench07WebMobile: cli.bench07 ? sanitizeValue(readJson(cli.bench07)) : null,
    bench0212Integrated: cli.bench0212 ? sanitizeValue(readJson(cli.bench0212)) : null,
    fileSha256,
  };

  const json = `${JSON.stringify(dataset, null, 2)}\n`;
  if (LOCAL_PATH_RE.test(json)) {
    throw new Error('Sanitization check failed: output still contains a local filesystem path');
  }
  if (PHRASE_HEX_PROXIMITY_RE.test(json)) {
    throw new Error('Sanitization check failed: output places a 64-hex digest too close to "phrase"');
  }
  mkdirSync(dirname(cli.out), { recursive: true });
  writeFileSync(cli.out, json, 'utf8');
  console.log(
    `[build-integrated-dataset] Wrote ${cli.out} (${(Buffer.byteLength(json) / 1024).toFixed(1)} KiB; ` +
      `${nodeComparisons.length} nodeComparisons, ${goBenchmarks.length} goBenchmarks, ${Object.keys(fileSha256).length} file hashes)`,
  );
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
