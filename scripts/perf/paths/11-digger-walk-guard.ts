/**
 * Path 11 benchmark worker: Digger File Walk, Path Guard, and Grep.
 *
 * Variants:
 * - `baseline`: Unmodified `createGlobTool`, `createGrepTool`, and `checkToolPath`.
 * - `11a`: Per-call compiled `PathGuardPolicy` + single-handle `open(checked.resolved, O_NOFOLLOW)` + `fstat` + in-memory binary sniff.
 * - `11b`: `11a` + warm `GrepWorkerPool` (4 workers) + strictly sound literal prefilter + deterministic order collection (measures BOTH cold spawn & warm steady-state!).
 */

import { linkSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createGlobTool, createGrepTool } from '@whombat/digger/tools/files';
import { checkToolPath, type PathGuardConfig } from '@whombat/digger/tools/paths';
import type { CompiledToolPolicy, ToolContext } from '@whombat/digger/tools/types';
import { measureWorkload } from '../lib/harness.ts';
import { SeededRng } from '../lib/prng.ts';
import type { WorkerPayload } from '../lib/runner-process.ts';
import {
  checkToolPathCompiled,
  compilePathGuardPolicy,
  createGlobToolFast,
  createGrepToolFast,
  GrepWorkerPool,
} from '../prototypes/11-digger-walk-guard.ts';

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

function createWorkspaceFixture(totalFiles = 1000): WorkspaceFixture {
  const rng = new SeededRng(0x11f11e01);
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

async function main(): Promise<void> {
  const { variant, quick } = parseArgs(process.argv.slice(2));
  const fixture = createWorkspaceFixture(1000);
  const ctx = makeToolCtx(fixture.workspace, fixture.forbiddenDir);
  const guardConfig: PathGuardConfig = {
    cwd: ctx.cwd,
    allowedRoots: ctx.allowedRoots,
    forbiddenPaths: ctx.forbiddenPaths,
    env: ctx.env,
  };

  const opts = quick
    ? { warmupRuns: 2, minSamples: 6, maxSamples: 15, minWallMs: 80, maxWallMs: 1500 }
    : { warmupRuns: 5, minSamples: 20, maxSamples: 80, minWallMs: 500, maxWallMs: 6000 };

  const payloads: WorkerPayload[] = [];
  const pool = variant === '11b' ? new GrepWorkerPool(4) : null;

  try {
    const globTool = variant === 'baseline' ? createGlobTool() : createGlobToolFast();
    const grepTool =
      variant === 'baseline'
        ? createGrepTool()
        : variant === '11a'
          ? createGrepToolFast()
          : createGrepToolFast({ pool: pool as GrepWorkerPool });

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
              const r = await checkToolPath(samplePaths[i] as string, 'read', guardConfig);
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
    payloads.push({
      variant,
      workload: 'glob_1000_files',
      stats: await measureWorkload(
        async () => {
          const res = await globTool.run({ pattern: '**/*.ts', limit: 200 }, ctx);
          return res.output.length;
        },
        { ...opts, unitsPerCall: fixture.fileCount, unitName: 'files' },
      ),
      extra: { workspaceFiles: fixture.fileCount },
    });

    // 3. Grep cold-spawn + warm steady-state across 1,000-file workspace
    if (pool) {
      // Measure cold worker-pool first search BEFORE warmup so cold-start cost is reported honestly.
      const coldPool = new GrepWorkerPool(4);
      const coldGrep = createGrepToolFast({ pool: coldPool });
      const coldT0 = process.hrtime.bigint();
      const coldRes = await coldGrep.run({ pattern: 'NEEDLE_TOKEN_\\d+', limit: 100 }, ctx);
      const coldMs = Number(process.hrtime.bigint() - coldT0) / 1e6;
      await coldPool.close();

      await pool.warmup();
      const warmStats = await measureWorkload(
        async () => {
          const res = await grepTool.run({ pattern: 'NEEDLE_TOKEN_\\d+', limit: 100 }, ctx);
          return res.output.length;
        },
        { ...opts, unitsPerCall: fixture.fileCount, unitName: 'files' },
      );
      payloads.push({
        variant,
        workload: 'grep_1000_files',
        stats: warmStats,
        extra: {
          workspaceFiles: fixture.fileCount,
          coldPoolFirstSearchMs: coldMs,
          coldResultLength: coldRes.output.length,
        },
      });
    } else {
      payloads.push({
        variant,
        workload: 'grep_1000_files',
        stats: await measureWorkload(
          async () => {
            const res = await grepTool.run({ pattern: 'NEEDLE_TOKEN_\\d+', limit: 100 }, ctx);
            return res.output.length;
          },
          { ...opts, unitsPerCall: fixture.fileCount, unitName: 'files' },
        ),
        extra: { workspaceFiles: fixture.fileCount },
      });
    }
  } finally {
    await pool?.close();
    fixture.cleanup();
  }

  process.stdout.write(`__PERF_JSON__${JSON.stringify(payloads)}\n`);
}

await main();
