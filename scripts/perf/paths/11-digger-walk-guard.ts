/**
 * Path 11 benchmark worker: Integrated Digger File Walk, Path Guard, and Grep.
 *
 * Variants:
 * - `baseline`: Frozen pre-optimization `checkToolPathBaseline`, `createGlobToolBaseline`, and
 *   `createGrepToolBaseline` (`scripts/perf/baselines/11-digger-walk-guard-baseline.ts`).
 * - `11a`: Integrated production `compilePathGuardPolicy` + `checkToolPathCompiled`,
 *   `createGlobTool()`, and `createGrepTool()` (no pool; single-handle `O_NOFOLLOW`/`O_NONBLOCK`
 *   bounded reads + 8 KiB binary sniff + sound ASCII literal prefilter + per-call `LineMatcher`).
 * - `11b`: Integrated production `createGrepTool({ pool })` backed by a `GrepWorkerPool` (4 workers)
 *   with streaming bounded batches and deterministic ordered commits (measures cold and warm
 *   searches, literal and non-literal regexes, and a large 4,000-file workspace).
 */

import { linkSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createGlobTool, createGrepTool } from '@whombat/digger/tools/files';
import { GrepWorkerPool } from '@whombat/digger/tools/grep-worker';
import {
  checkToolPathCompiled,
  compilePathGuardPolicy,
  type PathGuardConfig,
} from '@whombat/digger/tools/paths';
import type { CompiledToolPolicy, ToolContext } from '@whombat/digger/tools/types';
import {
  checkToolPathBaseline,
  createGlobToolBaseline,
  createGrepToolBaseline,
} from '../baselines/11-digger-walk-guard-baseline.ts';
import { forceGc, measureWorkload } from '../lib/harness.ts';
import { SeededRng } from '../lib/prng.ts';
import type { WorkerPayload } from '../lib/runner-process.ts';

function parseArgs(argv: readonly string[]): { variant: string; quick: boolean } {
  let variant = 'baseline';
  let quick = false;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--variant' && argv[i + 1]) {
      variant = argv[i + 1] as string;
      i++;
    } else if (argv[i] === '--quick') {
      quick = true;
    }
  }
  return { variant, quick };
}

function makeToolCtx(cwd: string, forbiddenDir: string): ToolContext {
  const allowAll: CompiledToolPolicy = {
    valid: true,
    review: false,
    defaultAction: 'allow',
    evaluate: async () => ({ action: 'allow', rule: 'perf' }),
    canAllowTool: () => true,
  };
  return {
    signal: new AbortController().signal,
    dispatchId: 'perf-11',
    attempt: 1,
    cwd,
    sandbox: 'read-only',
    network: false,
    policy: allowAll,
    ask: async () => ({ allow: false, reason: 'perf' }),
    recordWrite: { before: () => {}, after: () => {} },
    allowedRoots: [cwd],
    forbiddenPaths: [forbiddenDir],
    env: { ...process.env },
  };
}

interface WorkspaceFixture {
  root: string;
  workspace: string;
  forbiddenDir: string;
  outsideDir: string;
  filePaths: string[];
  fileCount: number;
  cleanup: () => void;
}

function createWorkspaceFixture(totalFiles: number, seed: number): WorkspaceFixture {
  const rng = new SeededRng(seed);
  const root = mkdtempSync(join(tmpdir(), 'wb-perf-11-'));
  const workspace = join(root, 'workspace');
  const forbiddenDir = join(root, 'forbidden');
  const outsideDir = join(root, 'outside');
  mkdirSync(workspace, { recursive: true });
  mkdirSync(forbiddenDir, { recursive: true });
  mkdirSync(outsideDir, { recursive: true });

  writeFileSync(join(outsideDir, 'secret.txt'), 'OUTSIDE_MARKER_NEEDLE\n');
  writeFileSync(join(forbiddenDir, 'private.txt'), 'FORBIDDEN_MARKER_NEEDLE\n');

  const dirs = ['src/core', 'src/net', 'src/ui', 'src/db', 'pkg/a', 'pkg/b', 'pkg/c', 'docs/guides'];
  for (const d of dirs) mkdirSync(join(workspace, d), { recursive: true });

  const filePaths: string[] = [];
  for (let i = 0; i < totalFiles; i++) {
    const dir = dirs[i % dirs.length] as string;
    const ext = i % 5 === 0 ? '.md' : '.ts';
    const name = `mod_${String(i).padStart(4, '0')}${ext}`;
    const full = join(workspace, dir, name);
    const hasNeedle = i % 25 === 7;
    const lines = [
      `// Module ${i} in ${dir}`,
      `export const modId = ${i};`,
      `export const endpoint = 'https://svc-${i % 16}.example.com/v1';`,
      hasNeedle
        ? `export function handleCriticalPipeline_${i}() { return 'NEEDLE_TOKEN_${i}'; }`
        : `export function helper_${i}() { return ${rng.int(1, 9999)}; }`,
      `export const addr = '10.100.${i % 250}.${(i % 200) + 1}';`,
    ];
    writeFileSync(full, `${lines.join('\n')}\n`);
    filePaths.push(full);
  }

  // Special files: .env (blocked), binary file (skipped by Grep), valid in-workspace symlink,
  // out-of-workspace symlink (blocked), and hard-linked file (blocked by nlink > 1).
  writeFileSync(join(workspace, '.env'), 'SECRET_KEY=NEEDLE_TOKEN_ENV\n');
  const binBuf = Buffer.alloc(1024, 0x41);
  binBuf[128] = 0x00;
  writeFileSync(join(workspace, 'src/core/asset.bin'), binBuf);
  symlinkSync(filePaths[7] as string, join(workspace, 'src/core/valid_link.ts'));
  symlinkSync(join(outsideDir, 'secret.txt'), join(workspace, 'src/core/escape_link.ts'));
  const hardSrc = join(outsideDir, 'hard_origin.txt');
  writeFileSync(hardSrc, 'NEEDLE_TOKEN_HARDLINK\n');
  linkSync(hardSrc, join(workspace, 'src/core/hardlinked.ts'));

  return {
    root,
    workspace,
    forbiddenDir,
    outsideDir,
    filePaths,
    fileCount: totalFiles,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

interface MultiMbFixture {
  root: string;
  workspace: string;
  forbiddenDir: string;
  totalBytes: number;
  cleanup: () => void;
}

function createMultiMbFixture(): MultiMbFixture {
  const root = mkdtempSync(join(tmpdir(), 'wb-perf-11-mb-'));
  const workspace = join(root, 'workspace');
  const forbiddenDir = join(root, 'forbidden');
  mkdirSync(workspace, { recursive: true });
  mkdirSync(forbiddenDir, { recursive: true });

  const fourMb = 4 * 1024 * 1024;
  const fiveMb = 5 * 1024 * 1024;
  const line = `${'x'.repeat(127)}\n`;
  const template = Buffer.from(line.repeat(Math.ceil(fourMb / line.length)).slice(0, fourMb), 'ascii');
  let totalBytes = 0;

  // 10 × 4 MiB text files (40 MiB) searched with a non-literal pattern + 4 × 5 MiB binary files (20 MiB).
  for (let i = 0; i < 10; i++) {
    const buf = Buffer.from(template);
    const marker = `MULTI_MB_HIT_${i}\n`;
    buf.write(marker, 0, 'ascii');
    writeFileSync(join(workspace, `text_${String(i).padStart(2, '0')}.log`), buf);
    totalBytes += buf.byteLength;
  }
  for (let i = 0; i < 4; i++) {
    const p = join(workspace, `blob_${String(i).padStart(2, '0')}.bin`);
    writeFileSync(p, `MULTI_MB_HIT_0\n\0binary_payload_${i}`);
    truncateSync(p, fiveMb);
    totalBytes += fiveMb;
  }

  return {
    root,
    workspace,
    forbiddenDir,
    totalBytes,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

async function main(): Promise<void> {
  const { variant, quick } = parseArgs(process.argv.slice(2));
  const fixture = createWorkspaceFixture(1000, 0x11f11e01);
  const largeFixture = createWorkspaceFixture(4000, 0x11f11e04);
  const multiMbFixture = createMultiMbFixture();
  const ctx = makeToolCtx(fixture.workspace, fixture.forbiddenDir);
  const largeCtx = makeToolCtx(largeFixture.workspace, largeFixture.forbiddenDir);
  const multiMbCtx = makeToolCtx(multiMbFixture.workspace, multiMbFixture.forbiddenDir);
  const guardConfig: PathGuardConfig = {
    cwd: ctx.cwd,
    allowedRoots: ctx.allowedRoots,
    forbiddenPaths: ctx.forbiddenPaths,
    env: ctx.env,
  };

  const opts = quick
    ? { warmupRuns: 2, minSamples: 5, maxSamples: 12, minWallMs: 60, maxWallMs: 1200 }
    : { warmupRuns: 5, minSamples: 15, maxSamples: 60, minWallMs: 400, maxWallMs: 5000 };
  const coldOpts = quick
    ? { warmupRuns: 0, minSamples: 3, maxSamples: 5, minWallMs: 40, maxWallMs: 1200 }
    : { warmupRuns: 0, minSamples: 6, maxSamples: 10, minWallMs: 100, maxWallMs: 4000 };
  const largeOpts = quick
    ? { warmupRuns: 1, minSamples: 3, maxSamples: 6, minWallMs: 80, maxWallMs: 1800 }
    : { warmupRuns: 2, minSamples: 6, maxSamples: 16, minWallMs: 400, maxWallMs: 6000 };

  const payloads: WorkerPayload[] = [];
  const pool = variant === '11b' ? new GrepWorkerPool({ size: 4 }) : null;

  try {
    const globTool = variant === 'baseline' ? createGlobToolBaseline() : createGlobTool();
    const grepTool =
      variant === 'baseline'
        ? createGrepToolBaseline()
        : variant === '11a'
          ? createGrepTool()
          : createGrepTool({ pool: pool as GrepWorkerPool });

    // 1. checkToolPath batch (200 workspace files)
    const samplePaths = fixture.filePaths.slice(0, 200);
    payloads.push({
      variant,
      workload: 'check_tool_path_200_files',
      stats: await measureWorkload(
        async () => {
          if (variant === 'baseline') {
            let ok = 0;
            for (let i = 0; i < samplePaths.length; i++) {
              const r = await checkToolPathBaseline(samplePaths[i] as string, 'read', guardConfig);
              if (r.resolved) ok++;
            }
            return ok;
          }
          const policy = compilePathGuardPolicy(guardConfig);
          let ok = 0;
          for (let i = 0; i < samplePaths.length; i++) {
            const r = await checkToolPathCompiled(samplePaths[i] as string, 'read', policy);
            if (r.resolved) ok++;
          }
          return ok;
        },
        { ...opts, unitsPerCall: samplePaths.length, unitName: 'paths' },
      ),
      extra: { checkedPaths: samplePaths.length },
    });

    // 2. Glob across 1,000-file workspace
    let glob1kLen = 0;
    payloads.push({
      variant,
      workload: 'glob_1000_files',
      stats: await measureWorkload(
        async () => {
          const res = await globTool.run({ pattern: '**/*.ts', limit: 200 }, ctx);
          glob1kLen = res.output.length;
          return res.output;
        },
        { ...opts, unitsPerCall: fixture.fileCount, unitName: 'files' },
      ),
      extra: { workspaceFiles: fixture.fileCount, outputLength: glob1kLen },
    });

    // 3. Cold Grep across 1,000-file workspace (fresh worker pool for 11b; fresh call for baseline/11a)
    let coldLen = 0;
    let coldPoolFirstMs: number | undefined;
    const coldStats = await measureWorkload(
      async () => {
        if (variant === '11b') {
          const coldPool = new GrepWorkerPool({ size: 4 });
          try {
            const coldGrep = createGrepTool({ pool: coldPool });
            const t0 = process.hrtime.bigint();
            const res = await coldGrep.run({ pattern: 'NEEDLE_TOKEN_\\d+', limit: 100 }, ctx);
            if (coldPoolFirstMs === undefined) coldPoolFirstMs = Number(process.hrtime.bigint() - t0) / 1e6;
            coldLen = res.output.length;
            return res.output;
          } finally {
            await coldPool.close();
          }
        }
        const res = await grepTool.run({ pattern: 'NEEDLE_TOKEN_\\d+', limit: 100 }, ctx);
        coldLen = res.output.length;
        return res.output;
      },
      { ...coldOpts, unitsPerCall: fixture.fileCount, unitName: 'files' },
    );
    payloads.push({
      variant,
      workload: 'grep_1000_files_cold',
      stats: coldStats,
      extra: { workspaceFiles: fixture.fileCount, outputLength: coldLen },
    });

    // 4. Warm Grep across 1,000-file workspace (literal-prefilter eligible)
    if (pool) await pool.warmup();
    let grep1kLen = 0;
    payloads.push({
      variant,
      workload: 'grep_1000_files',
      stats: await measureWorkload(
        async () => {
          const res = await grepTool.run({ pattern: 'NEEDLE_TOKEN_\\d+', limit: 100 }, ctx);
          grep1kLen = res.output.length;
          return res.output;
        },
        { ...opts, unitsPerCall: fixture.fileCount, unitName: 'files' },
      ),
      extra: {
        workspaceFiles: fixture.fileCount,
        outputLength: grep1kLen,
        ...(coldPoolFirstMs !== undefined ? { coldPoolFirstSearchMs: coldPoolFirstMs } : {}),
      },
    });

    // 5. Warm Grep across 1,000-file workspace (top-level alternation -> no ASCII literal prefilter)
    let grepNoLitLen = 0;
    payloads.push({
      variant,
      workload: 'grep_1000_files_regex_no_literal',
      stats: await measureWorkload(
        async () => {
          const res = await grepTool.run({ pattern: 'NEEDLE_TOKEN_7|NEEDLE_TOKEN_32', limit: 100 }, ctx);
          grepNoLitLen = res.output.length;
          return res.output;
        },
        { ...opts, unitsPerCall: fixture.fileCount, unitName: 'files' },
      ),
      extra: { workspaceFiles: fixture.fileCount, outputLength: grepNoLitLen },
    });

    // 6. Large-input Glob across 4,000-file workspace
    let glob4kLen = 0;
    payloads.push({
      variant,
      workload: 'glob_4000_files_large',
      stats: await measureWorkload(
        async () => {
          const res = await globTool.run({ pattern: '**/*.ts', limit: 2000 }, largeCtx);
          glob4kLen = res.output.length;
          return res.output;
        },
        { ...largeOpts, unitsPerCall: largeFixture.fileCount, unitName: 'files' },
      ),
      extra: { workspaceFiles: largeFixture.fileCount, outputLength: glob4kLen },
    });

    // 7. Large-input warm Grep across 4,000-file workspace
    let grep4kLen = 0;
    payloads.push({
      variant,
      workload: 'grep_4000_files_large',
      stats: await measureWorkload(
        async () => {
          const res = await grepTool.run({ pattern: 'NEEDLE_TOKEN_\\d+', limit: 500 }, largeCtx);
          grep4kLen = res.output.length;
          return res.output;
        },
        { ...largeOpts, unitsPerCall: largeFixture.fileCount, unitName: 'files' },
      ),
      extra: { workspaceFiles: largeFixture.fileCount, outputLength: grep4kLen },
    });

    // 8. Multi-megabyte workspace (40 MiB text + 20 MiB binary) with a non-literal pattern to measure bounded memory
    let multiMbLen = 0;
    forceGc();
    const rssBeforeMultiMb = process.memoryUsage().rss;
    const multiMbStats = await measureWorkload(
      async () => {
        const res = await grepTool.run({ pattern: 'MULTI_MB_HIT_0|MULTI_MB_HIT_9', limit: 50 }, multiMbCtx);
        multiMbLen = res.output.length;
        return res.output;
      },
      {
        warmupRuns: 1,
        minSamples: quick ? 3 : 6,
        maxSamples: quick ? 5 : 12,
        minWallMs: quick ? 80 : 400,
        maxWallMs: quick ? 1500 : 5000,
        unitsPerCall: multiMbFixture.totalBytes / (1024 * 1024),
        unitName: 'MiB',
      },
    );
    payloads.push({
      variant,
      workload: 'grep_multi_mb_files',
      stats: multiMbStats,
      extra: {
        totalWorkspaceBytes: multiMbFixture.totalBytes,
        outputLength: multiMbLen,
        rssDeltaMiB: Number(((multiMbStats.memoryAfter.rssBytes - rssBeforeMultiMb) / 1048576).toFixed(2)),
        peakRssDeltaMiB: Number(((multiMbStats.peakRssBytes - rssBeforeMultiMb) / 1048576).toFixed(2)),
        arrayBuffersMiB: Number((multiMbStats.memoryAfter.arrayBuffersBytes / 1048576).toFixed(2)),
      },
    });
  } finally {
    await pool?.close();
    multiMbFixture.cleanup();
    largeFixture.cleanup();
    fixture.cleanup();
  }

  process.stdout.write(`__PERF_JSON__${JSON.stringify(payloads)}\n`);
}

await main();
