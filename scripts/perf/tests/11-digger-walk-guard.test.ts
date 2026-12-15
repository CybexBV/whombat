import { linkSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createGlobTool, createGrepTool } from '@whombat/digger/tools/files';
import { checkToolPath, type PathGuardConfig } from '@whombat/digger/tools/paths';
import type { CompiledToolPolicy, ToolContext } from '@whombat/digger/tools/types';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  checkToolPathCompiled,
  compilePathGuardPolicy,
  createGlobToolFast,
  createGrepToolFast,
  extractSoundAsciiLiteral,
  GrepWorkerPool,
} from '../prototypes/11-digger-walk-guard.ts';

function makeCtx(cwd: string, forbiddenDir: string, hermesHome: string): ToolContext {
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
  };
}

describe('Path 11: Digger File Walk, Path Guard & Grep equivalence & security', () => {
  let root: string;
  let workspace: string;
  let forbiddenDir: string;
  let outsideDir: string;
  let hermesHome: string;
  let ctx: ToolContext;

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'wb-test-11-'));
    workspace = join(root, 'workspace');
    forbiddenDir = join(root, 'forbidden');
    outsideDir = join(root, 'outside');
    hermesHome = join(root, 'hermes');

    mkdirSync(join(workspace, 'a/sub'), { recursive: true });
    mkdirSync(join(workspace, 'b'), { recursive: true });
    mkdirSync(forbiddenDir, { recursive: true });
    mkdirSync(outsideDir, { recursive: true });
    mkdirSync(join(hermesHome, 'skills/.whombat'), { recursive: true });

    // Ordinary files + matches
    for (let i = 0; i < 30; i++) {
      const dir = i % 2 === 0 ? 'a/sub' : 'b';
      const content =
        i % 3 === 0
          ? `line1\nMATCH_ITEM_${i} target\nline3\nMATCH_ITEM_${i}_b\n`
          : `plain file ${i}\nno hit here\n`;
      writeFileSync(join(workspace, dir, `f_${String(i).padStart(2, '0')}.ts`), content);
    }

    // Blocked .env (plus uppercase/NFC check) and allowed .env.example
    writeFileSync(join(workspace, '.env'), 'MATCH_ITEM_ENV=secret\n');
    writeFileSync(join(workspace, '.ENV.LOCAL'), 'MATCH_ITEM_ENV_LOCAL=secret\n');
    writeFileSync(join(workspace, '.env.example'), 'MATCH_ITEM_EXAMPLE=placeholder\n');

    // Binary file with NUL byte
    const bin = Buffer.from('MATCH_ITEM_BIN\0rest_of_binary');
    writeFileSync(join(workspace, 'a/binary.dat'), bin);

    // Valid in-workspace symlink (must be accepted and searched!)
    symlinkSync(join(workspace, 'a/sub/f_00.ts'), join(workspace, 'b/valid_link.ts'));

    // Out-of-workspace symlink escape (must be rejected!)
    writeFileSync(join(outsideDir, 'escaped.ts'), 'MATCH_ITEM_OUTSIDE\n');
    symlinkSync(join(outsideDir, 'escaped.ts'), join(workspace, 'b/escape_link.ts'));

    // Intermediate symlink hop through forbiddenDir back into workspace (must be rejected!)
    symlinkSync(join(workspace, 'a/sub/f_00.ts'), join(forbiddenDir, 'hop_back.ts'));
    symlinkSync(join(forbiddenDir, 'hop_back.ts'), join(workspace, 'b/hop_via_forbidden.ts'));

    // Hard-linked file (nlink > 1, must be rejected!)
    const hardOrigin = join(outsideDir, 'hard_origin.ts');
    writeFileSync(hardOrigin, 'MATCH_ITEM_HARDLINK\n');
    linkSync(hardOrigin, join(workspace, 'b/hardlinked.ts'));

    ctx = makeCtx(workspace, forbiddenDir, hermesHome);
  });

  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('matches checkToolPath identically across valid symlinks, escapes, forbidden hops, .env, and hard links', async () => {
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
      join(workspace, '.env.example'),
      join(workspace, 'b/valid_link.ts'),
    ];
    for (const p of allowedPaths) {
      const expected = await checkToolPath(p, 'read', config);
      const actual = await checkToolPathCompiled(p, 'read', policy);
      expect(actual.resolved).toBe(expected.resolved);
      expect(actual.followedSymlink).toBe(expected.followedSymlink);
    }

    const blockedPaths = [
      join(workspace, '.env'),
      join(workspace, '.ENV.LOCAL'),
      join(workspace, 'b/escape_link.ts'),
      join(workspace, 'b/hop_via_forbidden.ts'),
      join(workspace, 'b/hardlinked.ts'),
      join(hermesHome, 'skills/.whombat/state.json'),
    ];
    for (const p of blockedPaths) {
      let baseErr: unknown;
      let fastErr: unknown;
      try {
        await checkToolPath(p, 'read', config);
      } catch (e) {
        baseErr = e;
      }
      try {
        await checkToolPathCompiled(p, 'read', policy);
      } catch (e) {
        fastErr = e;
      }
      expect(baseErr).toBeDefined();
      expect(fastErr).toBeDefined();
      expect((fastErr as { code?: string }).code).toBe((baseErr as { code?: string }).code);
    }
  });

  it('11a Glob matches baseline identically in exact order and truncation caps', async () => {
    const baseGlob = createGlobTool();
    const fastGlob = createGlobToolFast();

    for (const input of [
      { pattern: '**/*', limit: 200 },
      { pattern: '**/*.ts', limit: 10 },
      { pattern: 'b/*', limit: 50 },
    ]) {
      const expected = await baseGlob.run(input, ctx);
      const actual = await fastGlob.run(input, ctx);
      expect(actual.ok).toBe(expected.ok);
      expect(actual.output).toBe(expected.output);
    }
  });

  it('11a and 11b Grep match baseline identically in exact order, context, and truncation caps', async () => {
    const baseGrep = createGrepTool();
    const grep11a = createGrepToolFast();
    const pool = new GrepWorkerPool(4);
    await pool.warmup();
    const grep11b = createGrepToolFast({ pool });

    try {
      const queries = [
        { pattern: 'MATCH_ITEM_\\d+', limit: 100 },
        { pattern: 'MATCH_ITEM_\\d+', limit: 5, context: 1 },
        { pattern: 'match_item_0', case_insensitive: true, limit: 20 },
        { pattern: 'MATCH_ITEM_0|MATCH_ITEM_6', limit: 50 },
        { pattern: 'NON_EXISTENT_PATTERN_XYZ', limit: 50 },
      ];
      for (const q of queries) {
        const expected = await baseGrep.run(q, ctx);
        const res11a = await grep11a.run(q, ctx);
        const res11b = await grep11b.run(q, ctx);
        expect(res11a.ok).toBe(expected.ok);
        expect(res11a.output).toBe(expected.output);
        expect(res11b.ok).toBe(expected.ok);
        expect(res11b.output).toBe(expected.output);
      }
    } finally {
      await pool.close();
    }
  });

  it('extractSoundAsciiLiteral is strictly sound on alternations, optional quantifiers, escapes, and case-insensitive flag', () => {
    expect(extractSoundAsciiLiteral('foo|bar', false)).toBeNull();
    expect(extractSoundAsciiLiteral('MATCH_ITEM', true)).toBeNull();
    expect(extractSoundAsciiLiteral('ab?c', false)).toBeNull();
    expect(extractSoundAsciiLiteral('a{0,2}b', false)).toBeNull();
    expect(extractSoundAsciiLiteral('MATCH_ITEM_\\d+', false)?.toString('ascii')).toBe('MATCH_ITEM_');
    expect(extractSoundAsciiLiteral('(foo|bar)baz_qux', false)?.toString('ascii')).toBe('baz_qux');
    expect(extractSoundAsciiLiteral('(a+)+$', false)).toBeNull();
    // Multi-char regex escapes must never emit their escape argument bytes as false required literals.
    expect(extractSoundAsciiLiteral('\\x41', false)).toBeNull();
    expect(extractSoundAsciiLiteral('\\u0041', false)).toBeNull();
    expect(extractSoundAsciiLiteral('\\u{41}', false)).toBeNull();
    expect(extractSoundAsciiLiteral('\\p{L}', false)).toBeNull();
    expect(extractSoundAsciiLiteral('(?<w>foo)\\k<w>', false)).toBeNull();
    expect(extractSoundAsciiLiteral('\\cA', false)).toBeNull();
    expect(extractSoundAsciiLiteral('(foo)\\1', false)).toBeNull();
  });

  it('11a and 11b Grep match escaped hex/unicode patterns identically to baseline (zero false negatives)', async () => {
    const baseGrep = createGrepTool();
    const grep11a = createGrepToolFast();
    const pool = new GrepWorkerPool(2);
    await pool.warmup();
    const grep11b = createGrepToolFast({ pool });
    try {
      for (const q of [
        { pattern: '\\x4dATCH_ITEM_0', limit: 20 },
        { pattern: '\\u004dATCH_ITEM_0', limit: 20 },
      ]) {
        const expected = await baseGrep.run(q, ctx);
        const r11a = await grep11a.run(q, ctx);
        const r11b = await grep11b.run(q, ctx);
        expect(r11a.output).toBe(expected.output);
        expect(r11b.output).toBe(expected.output);
        expect(r11b.output).toContain('MATCH_ITEM_0');
      }
    } finally {
      await pool.close();
    }
  });

  it('11b GrepWorkerPool terminates ReDoS worker on deadline without hanging the main thread and respawns cleanly', async () => {
    const redosFile = join(workspace, 'a/redos.txt');
    writeFileSync(redosFile, `${'a'.repeat(35)}!\n`);

    const pool = new GrepWorkerPool(2);
    await pool.warmup();
    const grep11b = createGrepToolFast({ deadlineMs: 120, pool });

    try {
      const t0 = performance.now();
      const res = await grep11b.run({ pattern: '(a+)+$', path: redosFile }, ctx);
      const elapsed = performance.now() - t0;

      expect(res.ok).toBe(false);
      expect(res.output).toContain('took longer than');
      expect(elapsed).toBeLessThan(2000);

      // Pool must remain healthy after worker termination & respawn!
      const followUp = await grep11b.run(
        { pattern: 'MATCH_ITEM_0', path: join(workspace, 'a/sub/f_00.ts') },
        ctx,
      );
      expect(followUp.ok).toBe(true);
      expect(followUp.output).toContain('MATCH_ITEM_0');
    } finally {
      await pool.close();
    }
  });
});
