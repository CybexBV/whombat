/**
 * Master reproducible benchmark runner for Whombat's 13 critical-path speedup experiments.
 *
 * Orchestrates:
 * - Paths 01-12: esbuild-bundled Node 24 ESM workers executed in fresh isolated processes
 *   (`NODE_ENV=production --expose-gc`) across randomized ABBA/BAAB rounds, reporting paired
 *   process-median bootstrap 95% CIs and A-vs-A noise floors.
 * - Path 13: Go `testing.B` benchmarks (`-benchmem -count=<rounds>`) in `hosts/internal/{rules,hub}`.
 *
 * Usage:
 *   pnpm exec tsx scripts/perf/run.ts [--path 01,03,09] [--rounds 5] [--quick] [--skip-pg] [--skip-go] [--out results.json]
 */
import { execFile } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { cpus, hostname, totalmem } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import type { AbbaSummary, CandidateObservation, WorkerPayload } from './lib/runner-process.ts';
import { bundleWorker, runMultiVariantAbbaFull, runWorkerProcess } from './lib/runner-process.ts';

const execFileAsync = promisify(execFile);
const REPO_ROOT = resolve(import.meta.dirname, '../..');
const PATHS_DIR = resolve(import.meta.dirname, 'paths');

export interface PathSpec {
  id: string;
  slug: string;
  title: string;
  kind: 'node' | 'go';
  entry?: string;
  requiresPg: boolean;
  baselineVariant: string;
  candidates: readonly string[];
  candidateArgs?: Readonly<Record<string, readonly string[]>>;
  baselineOnlyArgs?: readonly string[];
  goPackages?: readonly string[];
}

export const CRITICAL_PATHS: readonly PathSpec[] = [
  {
    id: '01',
    slug: 'e2e-commit-pipeline',
    title: 'E2E Commit Pipeline (Postgres 17 fsync=on)',
    kind: 'node',
    entry: '01-e2e-commit-pipeline.ts',
    requiresPg: true,
    baselineVariant: 'baseline',
    candidates: ['1a', '1b', '1c'],
  },
  {
    id: '02',
    slug: 'e2e-home-overview',
    title: 'E2E Home Overview & Phrase Localization',
    kind: 'node',
    entry: '02-e2e-home-overview.ts',
    requiresPg: true,
    baselineVariant: 'baseline',
    candidates: ['2a', '2b', '2c'],
    candidateArgs: {
      '2a': ['--only', 'localize'],
      '2b': ['--only', 'localize'],
      '2c': ['--only', 'wire'],
    },
    baselineOnlyArgs: ['--only', 'overview'],
  },
  {
    id: '03',
    slug: 'protocol-codec-wire',
    title: 'Protocol Codec & Bounded Wire Inflation',
    kind: 'node',
    entry: '03-protocol-codec-wire.ts',
    requiresPg: false,
    baselineVariant: 'baseline',
    candidates: ['3a', '3b'],
  },
  {
    id: '04',
    slug: 'noise-transport-dataplane',
    title: 'Noise Transport Data Plane (OpenSSL & Pure-JS)',
    kind: 'node',
    entry: '04-noise-transport-dataplane.ts',
    requiresPg: false,
    baselineVariant: 'baseline',
    candidates: ['4a', '4b'],
  },
  {
    id: '05',
    slug: 'realtime-event-log',
    title: 'Realtime Event Log & Read Memo Cache',
    kind: 'node',
    entry: '05-realtime-event-log.ts',
    requiresPg: false,
    baselineVariant: 'baseline',
    candidates: ['5a', '5b'],
  },
  {
    id: '06',
    slug: 'audit-crypto-chain',
    title: 'Audit JCS + Strict Ed25519 Sign & Batch Verify',
    kind: 'node',
    entry: '06-audit-crypto-chain.ts',
    requiresPg: false,
    baselineVariant: 'baseline',
    candidates: ['6a', '6b'],
  },
  {
    id: '07',
    slug: 'chat-markdown-pipeline',
    title: 'Chat Markdown, FoldLead & Emoji Pipeline',
    kind: 'node',
    entry: '07-chat-markdown-pipeline.ts',
    requiresPg: false,
    baselineVariant: 'baseline',
    candidates: ['7a', '7b'],
  },
  {
    id: '08',
    slug: 'postgres-chats-search',
    title: 'Postgres Unread Counts & Full-Text Search',
    kind: 'node',
    entry: '08-postgres-chats-search.ts',
    requiresPg: true,
    baselineVariant: 'baseline',
    candidates: ['8a', '8b', '8s-a', '8s-c'],
  },
  {
    id: '09',
    slug: 'agent-net-firewall',
    title: 'agent-net IPv4 Firewall Policy Engine',
    kind: 'node',
    entry: '09-agent-net-firewall.ts',
    requiresPg: false,
    baselineVariant: 'baseline',
    candidates: ['9a', '9b'],
  },
  {
    id: '10',
    slug: 'digger-redaction',
    title: 'Digger Browser & Summary Secret Redaction',
    kind: 'node',
    entry: '10-digger-redaction.ts',
    requiresPg: false,
    baselineVariant: 'baseline',
    candidates: ['10a', '10b'],
  },
  {
    id: '11',
    slug: 'digger-walk-guard',
    title: 'Digger File Walk, Path Guard & Grep Pool',
    kind: 'node',
    entry: '11-digger-walk-guard.ts',
    requiresPg: false,
    baselineVariant: 'baseline',
    candidates: ['11a', '11b'],
  },
  {
    id: '12',
    slug: 'client-inbox-cache',
    title: 'Client Inbox, Log Merge & Persisted Reads (V8/Web)',
    kind: 'node',
    entry: '12-client-inbox-cache.ts',
    requiresPg: false,
    baselineVariant: 'baseline',
    candidates: ['12a', '12b'],
  },
  {
    id: '13',
    slug: 'hosts-hub-ingest',
    title: 'Go Hosts Hub & Rules Engine',
    kind: 'go',
    requiresPg: false,
    baselineVariant: 'baseline',
    candidates: ['13a', '13b'],
    goPackages: ['./internal/rules', './internal/hub'],
  },
];

interface GoBenchRow {
  pkg: string;
  name: string;
  iterations: number;
  nsPerOp: number;
  bytesPerOp: number;
  allocsPerOp: number;
}

interface GoBenchSummary {
  name: string;
  pkg: string;
  runs: number;
  medianNsPerOp: number;
  medianBytesPerOp: number;
  medianAllocsPerOp: number;
  rawNsPerOp: number[];
}

interface PathRunReport {
  id: string;
  slug: string;
  title: string;
  kind: 'node' | 'go';
  skipped?: string;
  baselineObservations?: WorkerPayload[];
  candidateObservations?: CandidateObservation[];
  comparisons?: AbbaSummary[];
  goBenchmarks?: GoBenchSummary[];
}

interface CliArgs {
  pathIds: Set<string> | null;
  rounds: number;
  quick: boolean;
  skipPg: boolean;
  skipGo: boolean;
  outPath: string | null;
}

function parseCli(argv: readonly string[]): CliArgs {
  let pathIds: Set<string> | null = null;
  let rounds: number | null = null;
  let quick = false;
  let skipPg = false;
  let skipGo = false;
  let outPath: string | null = null;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--quick') {
      quick = true;
    } else if (arg === '--skip-pg') {
      skipPg = true;
    } else if (arg === '--skip-go') {
      skipGo = true;
    } else if (arg === '--path' && argv[i + 1]) {
      pathIds = new Set(
        (argv[++i] as string)
          .split(',')
          .map((s) => s.trim().padStart(2, '0'))
          .filter(Boolean),
      );
    } else if (arg === '--rounds' && argv[i + 1]) {
      rounds = Math.max(1, Number.parseInt(argv[++i] as string, 10));
    } else if (arg === '--out' && argv[i + 1]) {
      outPath = resolve(argv[++i] as string);
    }
  }
  return {
    pathIds,
    rounds: rounds ?? (quick ? 2 : 5),
    quick,
    skipPg,
    skipGo,
    outPath,
  };
}

async function execQuiet(cmd: string, args: readonly string[], cwd = REPO_ROOT): Promise<string> {
  try {
    const { stdout } = await execFileAsync(cmd, [...args], { cwd, timeout: 10_000 });
    return stdout.trim();
  } catch {
    return 'unknown';
  }
}

function median(nums: readonly number[]): number {
  if (nums.length === 0) return 0;
  const s = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? (s[mid] as number) : ((s[mid - 1] as number) + (s[mid] as number)) / 2;
}

async function runGoBenchmarks(
  packages: readonly string[],
  rounds: number,
  quick: boolean,
): Promise<GoBenchSummary[]> {
  const hostsDir = join(REPO_ROOT, 'hosts');
  const benchTime = quick ? '200ms' : '500ms';
  const count = Math.max(2, rounds);
  const { stdout } = await execFileAsync(
    'go',
    [
      'test',
      '-run=^$',
      '-bench=BenchmarkPerf',
      '-benchmem',
      `-benchtime=${benchTime}`,
      `-count=${count}`,
      ...packages,
    ],
    { cwd: hostsDir, maxBuffer: 16 * 1024 * 1024, timeout: 300_000 },
  );

  let currentPkg = '';
  const rows: GoBenchRow[] = [];
  for (const line of stdout.split('\n')) {
    const pkgMatch = /^pkg:\s+(\S+)/.exec(line);
    if (pkgMatch) {
      currentPkg = pkgMatch[1] as string;
      continue;
    }
    const m =
      /^(BenchmarkPerf\S+)\s+(\d+)\s+([\d.]+)\s+ns\/op(?:\s+(\d+)\s+B\/op)?(?:\s+(\d+)\s+allocs\/op)?/.exec(
        line.trim(),
      );
    if (!m) continue;
    rows.push({
      pkg: currentPkg,
      name: (m[1] as string).replace(/-\d+$/, ''),
      iterations: Number.parseInt(m[2] as string, 10),
      nsPerOp: Number.parseFloat(m[3] as string),
      bytesPerOp: m[4] ? Number.parseInt(m[4], 10) : 0,
      allocsPerOp: m[5] ? Number.parseInt(m[5], 10) : 0,
    });
  }

  const grouped = new Map<string, GoBenchRow[]>();
  for (const row of rows) {
    const key = `${row.pkg}::${row.name}`;
    const list = grouped.get(key) ?? [];
    list.push(row);
    grouped.set(key, list);
  }

  const out: GoBenchSummary[] = [];
  for (const list of grouped.values()) {
    const first = list[0] as GoBenchRow;
    out.push({
      name: first.name,
      pkg: first.pkg,
      runs: list.length,
      medianNsPerOp: median(list.map((r) => r.nsPerOp)),
      medianBytesPerOp: median(list.map((r) => r.bytesPerOp)),
      medianAllocsPerOp: median(list.map((r) => r.allocsPerOp)),
      rawNsPerOp: list.map((r) => r.nsPerOp),
    });
  }
  return out;
}

function formatMs(ms: number): string {
  if (ms >= 100) return `${ms.toFixed(1)} ms`;
  if (ms >= 1) return `${ms.toFixed(2)} ms`;
  return `${(ms * 1000).toFixed(1)} µs`;
}

async function main(): Promise<void> {
  const cli = parseCli(process.argv.slice(2));
  const selected = CRITICAL_PATHS.filter((p) => !cli.pathIds || cli.pathIds.has(p.id));
  const cpuInfo = cpus();

  const meta = {
    timestamp: new Date().toISOString(),
    gitSha: await execQuiet('git', ['rev-parse', 'HEAD']),
    nodeVersion: process.version,
    goVersion: await execQuiet('go', ['version']),
    host: hostname(),
    cpuModel: cpuInfo[0]?.model ?? 'unknown',
    cpuThreads: cpuInfo.length,
    totalMemoryGiB: Number((totalmem() / 1024 ** 3).toFixed(1)),
    rounds: cli.rounds,
    quick: cli.quick,
    hasPerfDatabaseUrl: Boolean(process.env.PERF_DATABASE_URL),
  };

  console.log(
    `[perf-run] ${selected.length} paths | rounds=${cli.rounds} (${cli.rounds * 2} proc/variant) | quick=${cli.quick} | node=${meta.nodeVersion}`,
  );

  const reports: PathRunReport[] = [];

  for (const spec of selected) {
    if (spec.kind === 'go') {
      if (cli.skipGo) {
        reports.push({ id: spec.id, slug: spec.slug, title: spec.title, kind: 'go', skipped: '--skip-go' });
        continue;
      }
      console.log(`\n=== Path ${spec.id}: ${spec.title} (Go) ===`);
      const goBenchmarks = await runGoBenchmarks(spec.goPackages ?? [], cli.rounds, cli.quick);
      for (const b of goBenchmarks) {
        console.log(
          `  ${b.name}: ${b.medianNsPerOp.toFixed(1)} ns/op | ${b.medianBytesPerOp} B/op | ${b.medianAllocsPerOp} allocs/op (n=${b.runs})`,
        );
      }
      reports.push({ id: spec.id, slug: spec.slug, title: spec.title, kind: 'go', goBenchmarks });
      continue;
    }

    if (spec.requiresPg && (cli.skipPg || !process.env.PERF_DATABASE_URL)) {
      const reason = cli.skipPg ? '--skip-pg' : 'PERF_DATABASE_URL unset';
      console.log(`\n=== Path ${spec.id}: ${spec.title} [SKIPPED: ${reason}] ===`);
      reports.push({ id: spec.id, slug: spec.slug, title: spec.title, kind: 'node', skipped: reason });
      continue;
    }

    console.log(`\n=== Path ${spec.id}: ${spec.title} ===`);
    const entryPath = join(PATHS_DIR, spec.entry as string);
    const bundled = await bundleWorker(entryPath);
    const comparisons: AbbaSummary[] = [];
    const baselineObservations: WorkerPayload[] = [];
    const candidateObservations: CandidateObservation[] = [];
    const baseArgs = cli.quick ? ['--quick'] : [];

    try {
      if (spec.baselineOnlyArgs) {
        const obs = await runWorkerProcess(
          bundled.bundlePath,
          ['--variant', spec.baselineVariant, ...spec.baselineOnlyArgs, ...baseArgs],
          {},
          spec.requiresPg ? 300_000 : 180_000,
        );
        for (const o of obs) {
          baselineObservations.push(o);
          console.log(
            `  [baseline] ${o.workload}: ${formatMs(o.stats.medianMs)} med | ${formatMs(o.stats.p95Ms)} p95 | ${o.stats.opsPerSec.toFixed(1)} ops/s`,
          );
        }
      }
      // Group candidates sharing the same extraArgs into palindromic multi-variant ABBA blocks
      // so baseline runs twice per round (canceling drift & measuring noise) without redundant repeats.
      const argGroups = new Map<string, { args: readonly string[]; candidates: string[] }>();
      for (const candidate of spec.candidates) {
        const candArgs = spec.candidateArgs?.[candidate] ?? [];
        const key = JSON.stringify(candArgs);
        const grp = argGroups.get(key) ?? { args: candArgs, candidates: [] };
        grp.candidates.push(candidate);
        argGroups.set(key, grp);
      }
      for (const grp of argGroups.values()) {
        const res = await runMultiVariantAbbaFull(bundled.bundlePath, spec.baselineVariant, grp.candidates, {
          rounds: cli.rounds,
          extraArgs: [...grp.args, ...baseArgs],
          timeoutMs: spec.requiresPg ? 300_000 : 180_000,
        });
        for (const row of res.comparisons) {
          comparisons.push(row);
          const ci = `[${row.speedupCi95Low.toFixed(2)}x, ${row.speedupCi95High.toFixed(2)}x]`;
          const flag = row.exceedsNoiseFloor ? 'PASS' : 'NOISE';
          console.log(
            `  [${row.candidateVariant}] ${row.workload}: ${formatMs(row.baseline.medianMs)} -> ${formatMs(row.candidate.medianMs)} | ${row.speedupMedian.toFixed(2)}x ${ci} (noise ${row.noiseFloorRatio.toFixed(2)}x) [${flag}]`,
          );
        }
        for (const obs of res.candidateObservations) {
          candidateObservations.push(obs);
          console.log(
            `  [${obs.variant}:cell] ${obs.workload}: ${formatMs(obs.stats.medianMs)} med | ${formatMs(obs.stats.p95Ms)} p95 | ${obs.stats.opsPerSec.toFixed(1)} ops/s (n=${obs.processes})`,
          );
        }
      }
    } finally {
      bundled.cleanup();
    }

    reports.push({
      id: spec.id,
      slug: spec.slug,
      title: spec.title,
      kind: 'node',
      ...(baselineObservations.length > 0 ? { baselineObservations } : {}),
      ...(candidateObservations.length > 0 ? { candidateObservations } : {}),
      comparisons,
    });
  }

  const completed = reports.filter((r) => !r.skipped).length;
  console.log(
    `\n[perf-run] Completed ${completed}/${selected.length} paths (${((completed / selected.length) * 100).toFixed(0)}%)`,
  );

  if (cli.outPath) {
    mkdirSync(dirname(cli.outPath), { recursive: true });
    writeFileSync(cli.outPath, `${JSON.stringify({ meta, reports }, null, 2)}\n`, 'utf8');
    console.log(`[perf-run] Wrote full JSON report to ${cli.outPath}`);
  }
}

const isEntry = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isEntry) {
  await main();
}
