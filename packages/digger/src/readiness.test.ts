import { createHash } from 'node:crypto';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { checkDiggerReadiness, DIGGER_MIN_NODE_MAJOR, defaultDiggerEngineFiles } from './readiness.ts';

const dirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (dirs.length > 0) {
    const dir = dirs.pop();
    if (dir) {
      await chmod(dir, 0o700).catch(() => {});
      await rm(dir, { recursive: true, force: true });
    }
  }
});

async function makeFakeClaude(
  dir: string,
  versionOutput: string,
  exitCode = 0,
): Promise<{ path: string; sha256: string }> {
  const binPath = join(dir, 'fake-claude');
  const script = `#!/bin/sh\nprintf '%s\\n' '${versionOutput.replaceAll("'", "'\\''")}'\nexit ${exitCode}\n`;
  await writeFile(binPath, script, { mode: 0o755 });
  const sha256 = createHash('sha256').update(script).digest('hex');
  return { path: binPath, sha256 };
}

describe('checkDiggerReadiness', () => {
  it('succeeds when default engine files, Node 24+, writable profile, and pinned Claude binary are valid', async () => {
    const profileDir = await makeTempDir('digger-ready-profile-');
    const binDir = await makeTempDir('digger-ready-bin-');
    const fake = await makeFakeClaude(binDir, '2.1.12 (Claude Code)');

    expect(defaultDiggerEngineFiles().length).toBeGreaterThanOrEqual(6);

    const res = await checkDiggerReadiness({
      profileDir,
      claudeBin: fake.path,
      expectedClaudeVersion: '2.1.12',
      expectedClaudeSha256: fake.sha256,
    });

    expect(res.ready).toBe(true);
    expect(res.problem).toBeNull();
    expect(res.reason).toBeNull();
    expect(res.nodeVersion).toBe(process.versions.node);
    expect(res.claudeVersion).toBe('2.1.12');
  });

  it('supports a registry-supplied claudeCheck callback and requireClaude: false', async () => {
    const profileDir = await makeTempDir('digger-ready-cb-');

    const okViaHook = await checkDiggerReadiness({
      profileDir,
      claudeCheck: async () => ({ ok: true, version: '2.1.12' }),
    });
    expect(okViaHook.ready).toBe(true);
    expect(okViaHook.claudeVersion).toBe('2.1.12');

    const failViaHook = await checkDiggerReadiness({
      profileDir,
      claudeCheck: async () => ({
        ok: false,
        problem: 'claude_missing',
        reason: 'Claude Code is not installed in the client bundle.',
      }),
    });
    expect(failViaHook.ready).toBe(false);
    expect(failViaHook.problem).toBe('claude_missing');
    expect(failViaHook.reason).toContain('not installed');

    const skippedClaude = await checkDiggerReadiness({
      profileDir,
      requireClaude: false,
    });
    expect(skippedClaude.ready).toBe(true);
    expect(skippedClaude.claudeVersion).toBeNull();
  });

  it('reports missing_files when any required engine file is absent', async () => {
    const profileDir = await makeTempDir('digger-ready-missing-');
    const res = await checkDiggerReadiness({
      profileDir,
      engineFiles: [join(profileDir, 'does-not-exist.ts')],
      requireClaude: false,
    });
    expect(res.ready).toBe(false);
    expect(res.problem).toBe('missing_files');
    expect(res.reason).toContain('does-not-exist.ts');
  });

  it('reports node_version when Node is older than required major', async () => {
    const profileDir = await makeTempDir('digger-ready-node-');
    const res = await checkDiggerReadiness({
      profileDir,
      nodeVersion: `${DIGGER_MIN_NODE_MAJOR - 2}.19.0`,
      requireClaude: false,
    });
    expect(res.ready).toBe(false);
    expect(res.problem).toBe('node_version');
    expect(res.nodeVersion).toBe(`${DIGGER_MIN_NODE_MAJOR - 2}.19.0`);
  });

  it('reports claude_missing, claude_version (version or digest mismatch), and claude_broken', async () => {
    const profileDir = await makeTempDir('digger-ready-claude-');
    const binDir = await makeTempDir('digger-ready-claude-bin-');

    const missing = await checkDiggerReadiness({
      profileDir,
      claudeBin: join(binDir, 'nonexistent-claude'),
    });
    expect(missing.ready).toBe(false);
    expect(missing.problem).toBe('claude_missing');

    const wrongVerBin = await makeFakeClaude(binDir, '1.9.0 (Claude Code)');
    const wrongVer = await checkDiggerReadiness({
      profileDir,
      claudeBin: wrongVerBin.path,
      expectedClaudeVersion: '2.1.12',
    });
    expect(wrongVer.ready).toBe(false);
    expect(wrongVer.problem).toBe('claude_version');
    expect(wrongVer.claudeVersion).toBe('1.9.0');

    const wrongHash = await checkDiggerReadiness({
      profileDir,
      claudeBin: wrongVerBin.path,
      expectedClaudeSha256: '0'.repeat(64),
    });
    expect(wrongHash.ready).toBe(false);
    expect(wrongHash.problem).toBe('claude_version');
    expect(wrongHash.reason).toContain('SHA-256');

    const brokenBin = await makeFakeClaude(binDir, 'segfault', 1);
    const broken = await checkDiggerReadiness({
      profileDir,
      claudeBin: brokenBin.path,
    });
    expect(broken.ready).toBe(false);
    expect(broken.problem).toBe('claude_broken');
  });

  it('reports storage when profileDir cannot be written', async () => {
    const dir = await makeTempDir('digger-ready-ro-');
    // Put a regular file where profileDir is expected so mkdir(profileDir/digger) fails deterministically even as root.
    const notADir = join(dir, 'file-not-dir');
    await writeFile(notADir, 'x');

    const res = await checkDiggerReadiness({
      profileDir: notADir,
      requireClaude: false,
    });
    expect(res.ready).toBe(false);
    expect(res.problem).toBe('storage');
    expect(res.reason).toContain('not writable');
  });
});
