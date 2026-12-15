import { execFileSync } from 'node:child_process';
import {
  closeSync,
  constants as fsConstants,
  linkSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { createGlobTool, createGrepTool, extractSoundAsciiLiteral } from '@whombat/digger/tools/files';
import { GrepDeadline, GrepWorkerPool, LineMatchStopped } from '@whombat/digger/tools/grep-worker';
import {
  checkToolPath,
  checkToolPathCompiled,
  compilePathGuardPolicy,
  type PathGuardConfig,
} from '@whombat/digger/tools/paths';
import type { CompiledToolPolicy, ToolContext } from '@whombat/digger/tools/types';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  checkToolPathBaseline,
  createGlobToolBaseline,
  createGrepToolBaseline,
} from '../baselines/11-digger-walk-guard-baseline.ts';

function makeCtx(
  cwd: string,
  forbiddenDir: string,
  hermesHome: string,
  overrides: Partial<ToolContext> = {},
): ToolContext {
  const allowAll: CompiledToolPolicy = {
    valid: true,
    review: false,
    defaultAction: 'allow',
    evaluate: async () => ({ action: 'allow', rule: 'test' }),
    canAllowTool: () => true,
  };
  return {
    signal: new AbortController().signal,
    dispatchId: 'test-11',
    attempt: 1,
    cwd,
    sandbox: 'read-only',
    network: false,
    policy: allowAll,
    ask: async () => ({ allow: false, reason: 'test' }),
    recordWrite: { before: () => {}, after: () => {} },
    allowedRoots: [cwd],
    forbiddenPaths: [forbiddenDir],
    hermesHome,
    env: { ...process.env },
    ...overrides,
  };
}

async function waitUntil(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
  const deadline = performance.now() + timeoutMs;
  while (!predicate()) {
    if (performance.now() >= deadline) throw new Error(`condition not met within ${timeoutMs}ms`);
    await new Promise<void>((resolve) => setTimeout(resolve, 10));
  }
}

describe('Path 11: integrated Digger File Walk, Path Guard & Grep equivalence & security', () => {
  let root: string;
  let workspace: string;
  let forbiddenDir: string;
  let outsideDir: string;
  let hermesHome: string;
  let outsiderHome: string;
  let ctx: ToolContext;
  let pipePath: string;

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'wb-test-11-'));
    workspace = join(root, 'workspace');
    forbiddenDir = join(root, 'forbidden');
    outsideDir = join(root, 'outside');
    hermesHome = join(root, 'hermes');
    outsiderHome = join(hermesHome, 'profiles', '_feedback');

    mkdirSync(join(workspace, 'a/sub'), { recursive: true });
    mkdirSync(join(workspace, 'b'), { recursive: true });
    mkdirSync(join(workspace, '.git'), { recursive: true });
    mkdirSync(join(workspace, 'node_modules/pkg'), { recursive: true });
    mkdirSync(forbiddenDir, { recursive: true });
    mkdirSync(outsideDir, { recursive: true });
    mkdirSync(join(hermesHome, 'skills/ops'), { recursive: true });
    mkdirSync(join(hermesHome, 'skills/.whombat'), { recursive: true });
    mkdirSync(join(hermesHome, 'skills/.hub'), { recursive: true });
    mkdirSync(join(outsiderHome, 'skills'), { recursive: true });

    writeFileSync(join(hermesHome, 'skills/ops/SKILL.md'), 'MATCH_ITEM_SKILL\n');
    writeFileSync(join(hermesHome, 'auth.json'), 'MATCH_ITEM_AUTH\n');
    writeFileSync(join(workspace, '.git/config'), 'MATCH_ITEM_GIT\n');
    writeFileSync(join(workspace, 'node_modules/pkg/index.ts'), 'MATCH_ITEM_NM\n');

    // Ordinary files + matches (including CRLF, no trailing newline, empty file, multi-byte UTF-8)
    for (let i = 0; i < 30; i++) {
      const dir = i % 2 === 0 ? 'a/sub' : 'b';
      const content =
        i % 3 === 0
          ? `line1\nMATCH_ITEM_${i} target\nline3\nMATCH_ITEM_${i}_b\n`
          : `plain file ${i}\nno hit here\n`;
      writeFileSync(join(workspace, dir, `f_${String(i).padStart(2, '0')}.ts`), content);
    }
    writeFileSync(join(workspace, 'a/crlf.ts'), 'head\r\nMATCH_ITEM_CRLF\r\ntail');
    writeFileSync(join(workspace, 'a/empty.ts'), '');
    writeFileSync(join(workspace, 'a/utf8.ts'), 'café MATCH_ITEM_UTF8 🚀\n');
    // Invalid UTF-8 lead byte immediately preceding an ASCII literal must still match the ASCII literal.
    writeFileSync(
      join(workspace, 'a/bad_utf8.ts'),
      Buffer.concat([Buffer.from([0xc2]), Buffer.from('MATCH_ITEM_BADUTF8\n')]),
    );

    // Blocked .env (plus uppercase/NFC) and allowed .env.example
    writeFileSync(join(workspace, '.env'), 'MATCH_ITEM_ENV=secret\n');
    writeFileSync(join(workspace, '.ENV.LOCAL'), 'MATCH_ITEM_ENV_LOCAL=secret\n');
    writeFileSync(join(workspace, '.env.example'), 'MATCH_ITEM_EXAMPLE=placeholder\n');

    // Binary file with NUL byte inside 8 KiB (skipped) vs NUL byte after 8 KiB (treated as text)
    writeFileSync(join(workspace, 'a/binary.dat'), Buffer.from('MATCH_ITEM_BIN\0rest_of_binary'));
    const lateNul = Buffer.concat([Buffer.alloc(9000, 0x78), Buffer.from('\0\nMATCH_ITEM_LATE_NUL\n')]);
    writeFileSync(join(workspace, 'a/late_nul.dat'), lateNul);

    // Oversized file (> 5 MiB sparse, skipped)
    const huge = join(workspace, 'a/huge.ts');
    writeFileSync(huge, 'MATCH_ITEM_HUGE\n');
    truncateSync(huge, 5 * 1024 * 1024 + 1);

    // Named pipe (FIFO, skipped without hanging)
    pipePath = join(workspace, 'a/events.pipe');
    execFileSync('mkfifo', [pipePath]);

    // Valid in-workspace symlink (accepted and searched)
    symlinkSync(join(workspace, 'a/sub/f_00.ts'), join(workspace, 'b/valid_link.ts'));

    // Directory symlink cycle (must terminate cleanly)
    symlinkSync(join(workspace, 'a'), join(workspace, 'a/sub/loop_back'));

    // Out-of-workspace symlink escape & directory escape (must be rejected)
    writeFileSync(join(outsideDir, 'escaped.ts'), 'MATCH_ITEM_OUTSIDE\n');
    symlinkSync(join(outsideDir, 'escaped.ts'), join(workspace, 'b/escape_link.ts'));
    symlinkSync(outsideDir, join(workspace, 'b/escape_dir'));

    // Intermediate symlink hop through forbiddenDir back into workspace (must be rejected)
    symlinkSync(join(workspace, 'a/sub/f_00.ts'), join(forbiddenDir, 'hop_back.ts'));
    symlinkSync(join(forbiddenDir, 'hop_back.ts'), join(workspace, 'b/hop_via_forbidden.ts'));

    // Dangling symlinks (inside workspace and outside workspace)
    symlinkSync(join(workspace, 'a/does_not_exist.ts'), join(workspace, 'b/dangling_in.ts'));
    symlinkSync(join(outsideDir, 'does_not_exist.ts'), join(workspace, 'b/dangling_out.ts'));

    // Hard-linked file (nlink > 1, must be rejected)
    const hardOrigin = join(outsideDir, 'hard_origin.ts');
    writeFileSync(hardOrigin, 'MATCH_ITEM_HARDLINK\n');
    linkSync(hardOrigin, join(workspace, 'b/hardlinked.ts'));

    ctx = makeCtx(workspace, forbiddenDir, hermesHome);
  });

  afterAll(() => {
    try {
      closeSync(openSync(pipePath, fsConstants.O_WRONLY | fsConstants.O_NONBLOCK));
    } catch {
      // No reader waiting on the pipe.
    }
    rmSync(root, { recursive: true, force: true });
  });

  it('matches frozen checkToolPathBaseline identically in result, error code, and error message', async () => {
    const config: PathGuardConfig = {
      cwd: ctx.cwd,
      allowedRoots: ctx.allowedRoots,
      forbiddenPaths: ctx.forbiddenPaths,
      hermesHome: ctx.hermesHome,
      env: ctx.env,
    };
    const policy = compilePathGuardPolicy(config);

    const allowedPaths = [
      join(workspace, 'a/sub/f_00.ts'),
      'a/sub/f_00.ts',
      join(workspace, '.env.example'),
      join(workspace, 'b/valid_link.ts'),
      join(workspace, 'b/dangling_in.ts'),
      join(hermesHome, 'skills/ops/SKILL.md'),
    ];
    for (const p of allowedPaths) {
      const expected = await checkToolPathBaseline(p, 'read', config);
      const actual = await checkToolPath(p, 'read', config);
      const compiled = await checkToolPathCompiled(p, 'read', policy);
      expect(actual).toEqual(expected);
      expect(compiled.resolved).toBe(expected.resolved);
      expect(compiled.followedSymlink).toBe(expected.followedSymlink);
    }

    const blockedPaths = [
      join(workspace, '.env'),
      join(workspace, '.ENV.LOCAL'),
      join(workspace, 'b/escape_link.ts'),
      join(workspace, 'b/hop_via_forbidden.ts'),
      join(workspace, 'b/dangling_out.ts'),
      join(workspace, 'b/hardlinked.ts'),
      join(workspace, 'nonexistent/../b/escape_link.ts'),
      join(hermesHome, 'auth.json'),
      join(hermesHome, 'skills/.whombat/state.json'),
      join(hermesHome, 'skills/.hub/cache.json'),
      '/dev/zero',
      '/proc/self/environ',
      '~root/.ssh/id_ed25519',
      '\\??\\UNC\\host\\share',
      'bad\0path',
      '',
    ];
    for (const p of blockedPaths) {
      const capture = async (fn: () => Promise<unknown>) => {
        try {
          await fn();
          return null;
        } catch (err) {
          return err as { code?: string; message?: string };
        }
      };
      const baseErr = await capture(() => checkToolPathBaseline(p, 'read', config));
      const prodErr = await capture(() => checkToolPath(p, 'read', config));
      const compiledErr = await capture(() => checkToolPathCompiled(p, 'read', policy));
      expect(baseErr, `expected baseline to reject ${JSON.stringify(p)}`).not.toBeNull();
      expect(prodErr?.code).toBe(baseErr?.code);
      expect(prodErr?.message).toBe(baseErr?.message);
      expect(compiledErr?.code).toBe(baseErr?.code);
      expect(compiledErr?.message).toBe(baseErr?.message);
    }

    // Outsider profile cannot read its own skills or the enclosing owner profile.
    const outsiderConfig: PathGuardConfig = { ...config, hermesHome: outsiderHome };
    const outsiderPolicy = compilePathGuardPolicy(outsiderConfig);
    await expect(
      checkToolPathCompiled(join(outsiderHome, 'skills/x.md'), 'read', outsiderPolicy),
    ).rejects.toMatchObject({ code: 'forbidden' });
    await expect(
      checkToolPathCompiled(join(hermesHome, 'skills/ops/SKILL.md'), 'read', outsiderPolicy),
    ).rejects.toMatchObject({ code: 'forbidden' });
  });

  it('integrated Glob matches frozen baseline identically across normal, capped, hidden, and error inputs', async () => {
    const baseGlob = createGlobToolBaseline();
    const prodGlob = createGlobTool();

    const inputs = [
      { pattern: '**/*', limit: 200 },
      { pattern: '**/*.ts', limit: 1 },
      { pattern: '**/*.ts', limit: 10 },
      { pattern: 'b/*', limit: 50 },
      { pattern: '.git/*', limit: 20 },
      { pattern: 'node_modules/**/*.ts', limit: 20 },
      { pattern: 'no-such-match-*.zzz', limit: 20 },
      { pattern: '../outside/*' },
      { pattern: 'bad\0glob' },
      { pattern: '*', path: 'missing-dir' },
      { pattern: '*', path: 'a/empty.ts' },
      { pattern: '*', path: 'a/empty.ts/child' },
      { pattern: '*', path: join(outsideDir) },
    ];
    for (const input of inputs) {
      const expected = await baseGlob.run(input, ctx);
      const actual = await prodGlob.run(input, ctx);
      expect(actual.ok, JSON.stringify(input)).toBe(expected.ok);
      expect(actual.outcome.error, JSON.stringify(input)).toBe(expected.outcome.error);
      expect(actual.output, JSON.stringify(input)).toBe(expected.output);
    }
  });

  it('integrated standalone and pooled Grep match frozen baseline identically across normal, edge, and error inputs', async () => {
    const baseGrep = createGrepToolBaseline();
    const standaloneGrep = createGrepTool();
    const pool = new GrepWorkerPool({ size: 4 });
    const pooledGrep = createGrepTool({ pool });

    try {
      const queries = [
        // First query exercises cold worker pool (activeWorkerCount === 0).
        { pattern: 'MATCH_ITEM_\\d+', limit: 100 },
        { pattern: 'MATCH_ITEM_\\d+', limit: 1 },
        { pattern: 'MATCH_ITEM_\\d+', limit: 5, context: 1 },
        // Exact match-count boundary (no cap message when total === limit).
        { pattern: 'MATCH_ITEM_0(?:\\s|$)', limit: 2 },
        { pattern: 'match_item_0', case_insensitive: true, limit: 20 },
        { pattern: 'MATCH_ITEM_0|MATCH_ITEM_6', limit: 50 },
        { pattern: 'MATCH_ITEM_CRLF|MATCH_ITEM_UTF8|MATCH_ITEM_BADUTF8|MATCH_ITEM_LATE_NUL', limit: 50 },
        { pattern: 'MATCH_ITEM_HUGE|MATCH_ITEM_BIN|MATCH_ITEM_ENV|MATCH_ITEM_OUTSIDE|MATCH_ITEM_HARDLINK' },
        { pattern: 'MATCH_ITEM_GIT', glob: '.git/*' },
        { pattern: 'NON_EXISTENT_PATTERN_XYZ', limit: 50 },
        { pattern: 'MATCH_ITEM_0', path: 'a/sub/f_00.ts' },
        { pattern: 'MATCH_ITEM_BIN', path: 'a/binary.dat' },
        { pattern: 'MATCH_ITEM', path: 'a/events.pipe' },
        { pattern: 'MATCH_ITEM', path: 'a/empty.ts' },
        { pattern: 'MATCH_ITEM', path: 'b/dangling_in.ts' },
        { pattern: 'MATCH_ITEM', path: 'missing.ts' },
        { pattern: 'MATCH_ITEM', path: 'a/empty.ts/child' },
        { pattern: 'MATCH_ITEM', path: '.env' },
        { pattern: 'MATCH_ITEM', path: 'b/hardlinked.ts' },
        { pattern: '[unclosed' },
        { pattern: '' },
      ];
      expect(pool.activeWorkerCount).toBe(0);
      for (const q of queries) {
        const expected = await baseGrep.run(q, ctx);
        const resStandalone = await standaloneGrep.run(q, ctx);
        const resPooled = await pooledGrep.run(q, ctx);
        expect(resStandalone.ok, JSON.stringify(q)).toBe(expected.ok);
        expect(resStandalone.outcome.error, JSON.stringify(q)).toBe(expected.outcome.error);
        expect(resStandalone.output, JSON.stringify(q)).toBe(expected.output);
        expect(resPooled.ok, JSON.stringify(q)).toBe(expected.ok);
        expect(resPooled.outcome.error, JSON.stringify(q)).toBe(expected.outcome.error);
        expect(resPooled.output, JSON.stringify(q)).toBe(expected.output);
      }
      expect(pool.activeWorkerCount).toBeGreaterThan(0);
      expect(pool.activeWorkerCount).toBeLessThanOrEqual(4);
    } finally {
      await pool.close();
    }
    expect(pool.activeWorkerCount).toBe(0);
  });

  it('extractSoundAsciiLiteral is strictly sound on alternations, quantifiers, groups, and escapes', () => {
    expect(extractSoundAsciiLiteral('foo|bar', false)).toBeNull();
    expect(extractSoundAsciiLiteral('MATCH_ITEM', true)).toBeNull();
    expect(extractSoundAsciiLiteral('ab?c', false)).toBeNull();
    expect(extractSoundAsciiLiteral('abc?', false)?.toString('ascii')).toBe('ab');
    expect(extractSoundAsciiLiteral('abc*', false)?.toString('ascii')).toBe('ab');
    expect(extractSoundAsciiLiteral('a{0,2}b', false)).toBeNull();
    expect(extractSoundAsciiLiteral('abc{00,2}', false)?.toString('ascii')).toBe('ab');
    expect(extractSoundAsciiLiteral('abc{1,3}def', false)?.toString('ascii')).toBe('abc');
    expect(extractSoundAsciiLiteral('MATCH_ITEM_\\d+', false)?.toString('ascii')).toBe('MATCH_ITEM_');
    expect(extractSoundAsciiLiteral('(foo|bar)baz_qux', false)?.toString('ascii')).toBe('baz_qux');
    expect(extractSoundAsciiLiteral('([)])hello', false)?.toString('ascii')).toBe('hello');
    expect(extractSoundAsciiLiteral('foo\\.bar', false)?.toString('ascii')).toBe('foo.bar');
    expect(extractSoundAsciiLiteral('a\\\\x41', false)?.toString('ascii')).toBe('a\\x41');
    expect(extractSoundAsciiLiteral('(a+)+$', false)).toBeNull();
    expect(extractSoundAsciiLiteral('(?:unclosed', false)).toBeNull();
    expect(extractSoundAsciiLiteral('[unclosed', false)).toBeNull();
    // Multi-char regex escapes must never emit escape argument bytes as false required literals.
    expect(extractSoundAsciiLiteral('\\x41', false)).toBeNull();
    expect(extractSoundAsciiLiteral('\\u0041', false)).toBeNull();
    expect(extractSoundAsciiLiteral('\\u{41}', false)).toBeNull();
    expect(extractSoundAsciiLiteral('\\p{L}', false)).toBeNull();
    expect(extractSoundAsciiLiteral('\\P{L}', false)).toBeNull();
    expect(extractSoundAsciiLiteral('(?<w>foo)\\k<w>', false)).toBeNull();
    expect(extractSoundAsciiLiteral('\\cA', false)).toBeNull();
    expect(extractSoundAsciiLiteral('(foo)\\1', false)).toBeNull();
    expect(extractSoundAsciiLiteral('a\\\\\\x41', false)).toBeNull();
  });

  it('matches escaped hex/unicode/backref patterns identically to baseline (zero false negatives)', async () => {
    const baseGrep = createGrepToolBaseline();
    const standalone = createGrepTool();
    const pool = new GrepWorkerPool({ size: 2 });
    await pool.warmup();
    const pooled = createGrepTool({ pool });
    try {
      for (const q of [
        { pattern: '\\x4dATCH_ITEM_0', limit: 20 },
        { pattern: '\\u004dATCH_ITEM_0', limit: 20 },
        { pattern: 'MATCH_(ITEM)_0.*\\1|MATCH_ITEM_0', limit: 20 },
      ]) {
        const expected = await baseGrep.run(q, ctx);
        const r1 = await standalone.run(q, ctx);
        const r2 = await pooled.run(q, ctx);
        expect(r1.output).toBe(expected.output);
        expect(r2.output).toBe(expected.output);
        expect(r2.output).toContain('MATCH_ITEM_0');
      }
    } finally {
      await pool.close();
    }
  });

  it('isolates ReDoS deadlines and cancellation per worker and recovers cleanly', async () => {
    const redosFile = join(workspace, 'a/redos.txt');
    writeFileSync(redosFile, `${'a'.repeat(40)}!\n`);

    const pool = new GrepWorkerPool({ size: 2, idleMs: 60 });
    await pool.warmup();
    const pooledFast = createGrepTool({ deadlineMs: 120, pool });
    const pooledSlow = createGrepTool({ deadlineMs: 30_000, pool });

    try {
      // Run ReDoS and a normal search concurrently; only the ReDoS job times out.
      const t0 = performance.now();
      const [redosRes, normalRes] = await Promise.all([
        pooledFast.run({ pattern: '(a+)+$', path: redosFile }, ctx),
        pooledSlow.run({ pattern: 'MATCH_ITEM_0', path: 'a/sub/f_00.ts' }, ctx),
      ]);
      const elapsed = performance.now() - t0;

      expect(redosRes.ok).toBe(false);
      expect(redosRes.output).toContain('took longer than');
      expect(elapsed).toBeLessThan(2000);
      expect(normalRes.ok).toBe(true);
      expect(normalRes.output).toContain('MATCH_ITEM_0');

      // Cancelling an in-flight search stops it immediately without harming a sibling search.
      const cancelA = new AbortController();
      const slowA = pooledSlow.run(
        { pattern: '(a+)+$', path: redosFile },
        makeCtx(workspace, forbiddenDir, hermesHome, { signal: cancelA.signal }),
      );
      const benignB = pooledSlow.run({ pattern: 'MATCH_ITEM_3', path: 'b/f_03.ts' }, ctx);
      await new Promise<void>((resolve) => setTimeout(resolve, 15));
      cancelA.abort();
      const [resA, resB] = await Promise.all([slowA, benignB]);
      expect(resA.ok).toBe(false);
      expect(resA.outcome.error).toBe('cancelled');
      expect(resB.ok).toBe(true);
      expect(resB.output).toContain('MATCH_ITEM_3');

      // Idle eviction releases workers after idleMs.
      await waitUntil(() => pool.activeWorkerCount === 0, 2000);
      expect(pool.activeWorkerCount).toBe(0);
    } finally {
      rmSync(redosFile, { force: true });
      await pool.close();
    }
  });

  it('handles queued cancellation, shared queued sibling deadlines, and bounded queue capacity', async () => {
    const pool = new GrepWorkerPool({ size: 1, maxQueueSize: 2, idleMs: 0 });
    const slowAbort = new AbortController();
    const queuedAbort = new AbortController();
    const sharedDeadline = new GrepDeadline(80);
    try {
      await pool.warmup();
      const captureErr = <T>(p: Promise<T>): Promise<unknown> =>
        p.then(
          () => null,
          (err: unknown) => err,
        );
      const blocker = captureErr(
        pool.matchLines({
          source: '(a+)+$',
          flags: '',
          text: `${'a'.repeat(50)}!`,
          max: 1,
          deadline: sharedDeadline,
          signal: slowAbort.signal,
        }),
      );
      const queuedCancel = captureErr(
        pool.matchLines({
          source: 'abc',
          flags: '',
          text: 'abc',
          max: 1,
          deadline: new GrepDeadline(30_000),
          signal: queuedAbort.signal,
        }),
      );
      const queuedSiblingTimeout = captureErr(
        pool.matchLines({
          source: 'abc',
          flags: '',
          text: 'abc',
          max: 1,
          deadline: sharedDeadline,
          signal: new AbortController().signal,
        }),
      );
      // Queue is now full (2 queued); a 3rd queued job must fail closed immediately.
      expect(
        await captureErr(
          pool.matchLines({
            source: 'abc',
            flags: '',
            text: 'abc',
            max: 1,
            deadline: new GrepDeadline(30_000),
            signal: new AbortController().signal,
          }),
        ),
      ).toMatchObject({ reason: 'failed' });

      queuedAbort.abort();
      expect(await queuedCancel).toMatchObject({ reason: 'cancelled' });
      const siblingErr = await queuedSiblingTimeout;
      expect(siblingErr).toBeInstanceOf(LineMatchStopped);
      expect(siblingErr).toMatchObject({ reason: 'deadline' });

      expect(await blocker).toMatchObject({ reason: 'deadline' });
      expect(pool.activeWorkerCount).toBe(0);
    } finally {
      slowAbort.abort();
      await pool.close();
    }
  });

  it('preserves a queued search’s budget behind a slow search on pools of size 1 and 4', async () => {
    const isoRoot = mkdtempSync(join(tmpdir(), 'wb-test-11-iso-'));
    const slowDir = join(isoRoot, 'slow');
    const fastDir = join(isoRoot, 'fast');
    const pool1 = new GrepWorkerPool({ size: 1, idleMs: 0 });
    const pool4 = new GrepWorkerPool({ size: 4, idleMs: 0 });
    try {
      mkdirSync(slowDir, { recursive: true });
      mkdirSync(fastDir, { recursive: true });
      for (let i = 0; i < 4; i++) {
        writeFileSync(join(slowDir, `s${i}.txt`), `${'a'.repeat(35)}b\n`);
      }
      const smallLog = join(fastDir, 'small.log');
      writeFileSync(smallLog, 'intro\nneedle_q\noutro\n');
      const fourMb = 4 * 1024 * 1024;
      const line = 'abcdefg\n';
      const body = `${line.repeat(Math.floor(fourMb / line.length) - 1)}needle_q\n`;
      const bigLog = join(fastDir, 'large.log');
      writeFileSync(bigLog, body);

      const isoCtx = makeCtx(isoRoot, forbiddenDir, hermesHome);
      const baseSmall = await createGrepToolBaseline({ deadlineMs: 5_000 }).run(
        { pattern: 'needle_q', path: smallLog },
        isoCtx,
      );
      const baseRegex = await createGrepToolBaseline({ deadlineMs: 5_000 }).run(
        { pattern: '(\\w|\\s)*q', path: bigLog },
        isoCtx,
      );
      expect(baseSmall.ok).toBe(true);
      expect(baseRegex.ok).toBe(true);

      // Pool of 1: cheap search waiting behind a 350 ms backtracking job keeps its 150 ms budget.
      await pool1.warmup();
      const a1 = createGrepTool({ pool: pool1, deadlineMs: 350 }).run(
        { pattern: '(a+)+$', path: join(slowDir, 's0.txt') },
        isoCtx,
      );
      await waitUntil(() => pool1.busyWorkerCount === 1, 2000);
      const t1 = performance.now();
      const b1 = createGrepTool({ pool: pool1, deadlineMs: 150 }).run(
        { pattern: 'needle_q', path: smallLog },
        isoCtx,
      );
      const [resA1, resB1] = await Promise.all([a1, b1]);
      expect(performance.now() - t1).toBeGreaterThan(150);
      expect(resA1.ok).toBe(false);
      expect(resA1.output).toContain('took longer than');
      expect(resB1.ok, resB1.output).toBe(true);
      expect(resB1.output).toBe(baseSmall.output);

      // Pool of 4: four backtracking files fill every slot while a 4 MiB regex search starts right after.
      await pool4.warmup();
      const a4 = createGrepTool({ pool: pool4, deadlineMs: 500 }).run(
        { pattern: '(a+)+$', path: slowDir },
        isoCtx,
      );
      await waitUntil(() => pool4.busyWorkerCount === 4, 2000);
      const t4 = performance.now();
      const b4 = createGrepTool({ pool: pool4, deadlineMs: 250 }).run(
        { pattern: '(\\w|\\s)*q', path: bigLog },
        isoCtx,
      );
      const [resA4, resB4] = await Promise.all([a4, b4]);
      expect(performance.now() - t4).toBeGreaterThan(250);
      expect(resA4.ok).toBe(false);
      expect(resA4.output).toContain('took longer than');
      expect(resB4.ok, resB4.output).toBe(true);
      expect(resB4.output).toBe(baseRegex.output);
    } finally {
      await pool1.close();
      await pool4.close();
      rmSync(isoRoot, { recursive: true, force: true });
    }
  });

  it('matches baseline on a 1,500-file workspace with identical output and exact capping', async () => {
    const bigRoot = mkdtempSync(join(tmpdir(), 'wb-test-11-big-'));
    const pool = new GrepWorkerPool({ size: 4 });
    try {
      for (let i = 0; i < 1500; i++) {
        const sub = join(bigRoot, `d_${String(i % 10).padStart(2, '0')}`);
        mkdirSync(sub, { recursive: true });
        const body = i % 10 === 0 ? `BIG_NEEDLE_${i}\n` : `filler_${i}\n`;
        writeFileSync(join(sub, `file_${String(i).padStart(4, '0')}.ts`), body);
      }
      const bigCtx = makeCtx(bigRoot, forbiddenDir, hermesHome);
      const baseGlob = await createGlobToolBaseline().run({ pattern: '**/*.ts', limit: 300 }, bigCtx);
      const prodGlob = await createGlobTool().run({ pattern: '**/*.ts', limit: 300 }, bigCtx);
      expect(prodGlob.output).toBe(baseGlob.output);

      const baseGrep = await createGrepToolBaseline().run({ pattern: 'BIG_NEEDLE_\\d+', limit: 75 }, bigCtx);
      const prodGrep = await createGrepTool({ pool }).run({ pattern: 'BIG_NEEDLE_\\d+', limit: 75 }, bigCtx);
      expect(prodGrep.output).toBe(baseGrep.output);
      expect(prodGrep.output).toContain('[Matches capped at 75.]');
      expect(pool.activeWorkerCount).toBeLessThanOrEqual(4);
    } finally {
      await pool.close();
      rmSync(bigRoot, { recursive: true, force: true });
    }
  });

  it('completes a 6,000-file filtered walk matching baseline when walk time exceeds deadlineMs', async () => {
    const walkRoot = mkdtempSync(join(tmpdir(), 'wb-test-11-walk-'));
    const pool = new GrepWorkerPool({ size: 4 });
    try {
      for (let i = 1; i <= 4; i++) {
        writeFileSync(join(walkRoot, `a${i}.txt`), 'z1\n');
      }
      for (let d = 0; d < 12; d++) {
        for (let k = 0; k < 10; k++) {
          const sub = join(walkRoot, 'm', `d${d}`, `k${k}`);
          mkdirSync(sub, { recursive: true });
          for (let f = 0; f < 50; f++) {
            writeFileSync(join(sub, `f${f}.md`), 'irrelevant\n');
          }
        }
      }
      writeFileSync(join(walkRoot, 'z.txt'), 'z2\n');

      const walkCtx = makeCtx(walkRoot, forbiddenDir, hermesHome);
      await pool.warmup();
      const base = await createGrepToolBaseline({ deadlineMs: 150 }).run(
        { pattern: 'z\\d', glob: '*.txt' },
        walkCtx,
      );
      const t0 = performance.now();
      const pooled = await createGrepTool({ pool, deadlineMs: 150 }).run(
        { pattern: 'z\\d', glob: '*.txt' },
        walkCtx,
      );
      const elapsed = performance.now() - t0;

      expect(elapsed).toBeGreaterThan(150);
      expect(base.ok, base.output).toBe(true);
      expect(pooled.ok, pooled.output).toBe(true);
      expect(pooled.output).toBe(base.output);
      expect(pooled.output.split('\n')).toHaveLength(5);
    } finally {
      await pool.close();
      rmSync(walkRoot, { recursive: true, force: true });
    }
  });

  it('keeps RSS and ArrayBuffer usage bounded across repeated multi-megabyte pooled searches', async () => {
    const mbRoot = mkdtempSync(join(tmpdir(), 'wb-test-11-mb-'));
    const pool = new GrepWorkerPool({ size: 4 });
    try {
      const fourMb = 4 * 1024 * 1024;
      const fiveMb = 5 * 1024 * 1024;
      const line = `${'x'.repeat(127)}\n`;
      {
        const template = Buffer.from(line.repeat(Math.ceil(fourMb / line.length)).slice(0, fourMb), 'ascii');
        for (let i = 0; i < 10; i++) {
          const buf = Buffer.from(template);
          buf.write(`MULTI_MB_HIT_${i}\n`, 0, 'ascii');
          writeFileSync(join(mbRoot, `text_${String(i).padStart(2, '0')}.log`), buf);
        }
      }
      for (let i = 0; i < 4; i++) {
        const p = join(mbRoot, `blob_${i}.bin`);
        writeFileSync(p, 'MULTI_MB_HIT_0\n\0bin');
        truncateSync(p, fiveMb);
      }

      const mbCtx = makeCtx(mbRoot, forbiddenDir, hermesHome);
      const query = { pattern: 'MULTI_MB_HIT_0|MULTI_MB_HIT_9', limit: 20 };
      const expected = await createGrepToolBaseline().run(query, mbCtx);
      expect(expected.ok).toBe(true);

      setFlagsFromString('--expose-gc');
      const runGc = runInNewContext('gc') as (options?: {
        type?: 'major' | 'minor';
        execution?: 'sync' | 'async';
      }) => Promise<void> | void;
      // Async major GC runs with an empty stack; two passes drain V8's deferred ArrayBuffer sweeper.
      const drainGc = async (): Promise<void> => {
        for (let i = 0; i < 2; i++) {
          await new Promise<void>((resolve) => setImmediate(resolve));
          await runGc({ type: 'major', execution: 'async' });
        }
      };

      await pool.warmup();
      const pooled = createGrepTool({ pool });
      const first = await pooled.run(query, mbCtx);
      expect(first.output).toBe(expected.output);
      await drainGc();
      const afterFirst = process.memoryUsage();

      // Scan 480 MiB more (8 × 60 MiB: 320 MiB text + 160 MiB binary) so any linear retention stands out
      // above glibc's one-time dynamic M_MMAP_THRESHOLD arena cache (~32–44 MiB for 4 MiB buffers).
      for (let r = 0; r < 8; r++) {
        const res = await pooled.run(query, mbCtx);
        expect(res.output).toBe(expected.output);
      }
      await drainGc();
      const afterMore = process.memoryUsage();
      const rssGrowthMiB = (afterMore.rss - afterFirst.rss) / 1048576;
      const heapGrowthMiB = (afterMore.heapUsed - afterFirst.heapUsed) / 1048576;
      const arrayBufferGrowthMiB = (afterMore.arrayBuffers - afterFirst.arrayBuffers) / 1048576;
      expect(rssGrowthMiB).toBeLessThan(120);
      expect(heapGrowthMiB).toBeLessThan(8);
      expect(arrayBufferGrowthMiB).toBeLessThan(4);
      expect(afterMore.arrayBuffers / 1048576).toBeLessThan(32);
    } finally {
      await pool.close();
      rmSync(mbRoot, { recursive: true, force: true });
    }
  });
});
