import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  applyTrafficPolicy,
  bundledClaudeBinary,
  claudeBinaryVersion,
  cliEnv,
  GatewayConfigError,
  processWorkdir,
  reapOrphanedRefreshLock,
  resetClaudeVersionCache,
  resetProcessWorkdir,
  resolveClaudeBinary,
  sharedWorkdir,
  validateGatewayOptions,
} from './index.js';

const temps: string[] = [];
function makeTemp(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  temps.push(dir);
  return dir;
}

afterEach(() => {
  resetClaudeVersionCache();
  resetProcessWorkdir();
  while (temps.length > 0) {
    const dir = temps.pop() as string;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('Claude environment, traffic policy, gateway validation, and workdir', () => {
  it('filters secrets out of cliEnv while preserving system settings, proxy, certs, and CLAUDE_CONFIG_DIR', () => {
    const filtered = cliEnv({
      PATH: '/usr/bin:/bin',
      HOME: '/home/tester',
      CLAUDE_CONFIG_DIR: '/srv/claude-login',
      HTTPS_PROXY: 'http://10.100.0.1:8080',
      SSL_CERT_FILE: '/etc/ssl/certs/ca.pem',
      DISABLE_TELEMETRY: '1',
      CLAUDE_CODE_ENTRYPOINT: 'inherited-sdk',
      WHOMBAT_MCP_TOKEN: 'mcp-secret',
      WHOMBAT_VAULT_MCP_0_H0: 'vault-secret',
      ANTHROPIC_API_KEY: 'sk-ant-secret',
      ANTHROPIC_AUTH_TOKEN: 'tok-secret',
      CLAUDE_CODE_OAUTH_TOKEN: 'oat-secret',
      GITHUB_TOKEN: 'ghp-secret',
      MY_CUSTOM_API_KEY: 'custom-secret',
    });

    expect(filtered.PATH).toBe('/usr/bin:/bin');
    expect(filtered.CLAUDE_CONFIG_DIR).toBe('/srv/claude-login');
    expect(filtered.HTTPS_PROXY).toBe('http://10.100.0.1:8080');
    expect(filtered.SSL_CERT_FILE).toBe('/etc/ssl/certs/ca.pem');
    expect(filtered.DISABLE_TELEMETRY).toBe('1');
    expect(filtered.CLAUDE_CODE_ENTRYPOINT).toBeUndefined();
    expect(filtered.WHOMBAT_MCP_TOKEN).toBeUndefined();
    expect(filtered.WHOMBAT_VAULT_MCP_0_H0).toBeUndefined();
    expect(filtered.ANTHROPIC_API_KEY).toBeUndefined();
    expect(filtered.ANTHROPIC_AUTH_TOKEN).toBeUndefined();
    expect(filtered.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined();
    expect(filtered.GITHUB_TOKEN).toBeUndefined();
    expect(filtered.MY_CUSTOM_API_KEY).toBeUndefined();
  });

  it('lets Claude Code keep its own caller name and honors telemetry setting without stripping user opt-outs', () => {
    const ownPlan = applyTrafficPolicy({ CLAUDE_CODE_ENTRYPOINT: 'parent-caller' }, { telemetry: true });
    expect(ownPlan.CLAUDE_CODE_ENTRYPOINT).toBeUndefined();
    expect(ownPlan.CLAUDE_CODE_DISABLE_ARTIFACT).toBe('1');
    expect(ownPlan.DISABLE_AUTOUPDATER).toBe('1');
    expect(ownPlan.DISABLE_UPDATES).toBe('1');
    expect(ownPlan.CLAUDE_CODE_DISABLE_TERMINAL_TITLE).toBe('1');
    expect(ownPlan.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC).toBeUndefined();
    expect(ownPlan.DISABLE_TELEMETRY).toBeUndefined();

    const optedOut = applyTrafficPolicy({ DISABLE_TELEMETRY: '1' }, { telemetry: true });
    expect(optedOut.DISABLE_TELEMETRY).toBe('1');

    const quiet = applyTrafficPolicy({}, { telemetry: false });
    expect(quiet.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC).toBe('1');
    expect(quiet.DISABLE_TELEMETRY).toBe('1');
    expect(quiet.DISABLE_ERROR_REPORTING).toBe('1');
  });

  it('strictly validates AI gateway URLs, tokens, and forbids mixing with personal claudeConfigDir', () => {
    expect(
      validateGatewayOptions({
        gatewayBaseUrl: 'http://127.0.0.1:47104/ai-gateway/claude',
        gatewayToken: 'whombat-pod',
      }),
    ).toEqual({ baseUrl: 'http://127.0.0.1:47104/ai-gateway/claude', token: 'whombat-pod' });

    const invalidUrls = [
      'https://api.anthropic.com',
      'https://gateway.example.com/ai-gateway/claude',
      'http://secret@127.0.0.1:47104/ai-gateway/claude',
      'http://127.0.0.1:47104/mcp',
      'http://127.0.0.1:47104/ai-gateway/claude?token=secret',
      'http://127.0.0.1:47104/ai-gateway/claude#frag',
    ];
    for (const url of invalidUrls) {
      expect(() => validateGatewayOptions({ gatewayBaseUrl: url, gatewayToken: 'tok' })).toThrow(
        GatewayConfigError,
      );
    }

    expect(() =>
      validateGatewayOptions({
        gatewayBaseUrl: 'http://127.0.0.1:47104/ai-gateway/claude',
        gatewayToken: '   ',
      }),
    ).toThrow(/active turn token/);

    expect(() =>
      validateGatewayOptions({
        gatewayBaseUrl: 'http://127.0.0.1:47104/ai-gateway/claude',
        gatewayToken: 'tok',
        claudeConfigDir: '/srv/personal-login',
      }),
    ).toThrow(GatewayConfigError);
  });

  it('reaps stale empty .oauth_refresh.lock directories but preserves fresh or non-empty locks', () => {
    const dir = makeTemp('digger-lock-');
    const lock = join(dir, '.oauth_refresh.lock');
    mkdirSync(lock);

    // Fresh lock stays.
    expect(reapOrphanedRefreshLock({ CLAUDE_CONFIG_DIR: dir }, Date.now())).toBe(false);
    expect(existsSync(lock)).toBe(true);

    // Stale non-empty lock stays.
    const marker = join(lock, 'holder');
    writeFileSync(marker, 'pid');
    const oldDate = new Date(Date.now() - 120_000);
    utimesSync(lock, oldDate, oldDate);
    expect(reapOrphanedRefreshLock({ CLAUDE_CONFIG_DIR: dir }, Date.now())).toBe(false);
    expect(existsSync(lock)).toBe(true);

    // Stale empty lock is removed.
    rmSync(marker);
    utimesSync(lock, oldDate, oldDate);
    expect(reapOrphanedRefreshLock({ CLAUDE_CONFIG_DIR: dir }, Date.now())).toBe(true);
    expect(existsSync(lock)).toBe(false);
  });

  it('resolves explicit commands and falls back to install prefixes for a missing or outdated PATH CLI', async () => {
    const dir = makeTemp('digger-bin-');
    const oldBinDir = join(dir, 'old-path');
    const homeDir = join(dir, 'home');
    const newBinDir = join(homeDir, '.local', 'bin');
    mkdirSync(oldBinDir, { recursive: true });
    mkdirSync(newBinDir, { recursive: true });

    const oldClaude = join(oldBinDir, 'claude');
    writeFileSync(oldClaude, '#!/bin/sh\necho "2.1.100 (Claude Code)"\n');
    chmodSync(oldClaude, 0o755);

    const newClaude = join(newBinDir, 'claude');
    writeFileSync(newClaude, '#!/bin/sh\necho "2.1.302 (Claude Code)"\n');
    chmodSync(newClaude, 0o755);

    // Explicit command is never second-guessed.
    expect(await resolveClaudeBinary(oldClaude, { PATH: oldBinDir, HOME: homeDir })).toEqual([oldClaude]);

    // A bare `claude` missing from PATH is found in the usual install directories.
    const emptyBinDir = join(dir, 'empty-path');
    mkdirSync(emptyBinDir);
    expect(await resolveClaudeBinary('claude', { PATH: emptyBinDir, HOME: homeDir })).toEqual([newClaude]);

    // WHOMBAT_CLAUDE_PATH wins over default resolution.
    expect(await resolveClaudeBinary(undefined, { WHOMBAT_CLAUDE_PATH: newClaude })).toEqual([newClaude]);

    // With no bundled binary, an outdated `claude` on PATH gives way to a current one in an install directory.
    if (bundledClaudeBinary() === null) {
      expect(await resolveClaudeBinary(undefined, { PATH: oldBinDir, HOME: homeDir })).toEqual([newClaude]);
    }
  });

  it('asks the CLI its version without holding up the engine, and waits a while before asking a failing one again', async () => {
    const dir = makeTemp('digger-ver-');
    const slow = join(dir, 'slow-claude');
    writeFileSync(slow, '#!/bin/sh\nsleep 0.3\necho "2.1.302 (Claude Code)"\n');
    chmodSync(slow, 0o755);
    let ticked = false;
    const timer = setTimeout(() => {
      ticked = true;
    }, 20);
    expect(await claudeBinaryVersion(slow, { PATH: '/usr/bin:/bin' })).toEqual([2, 1, 302]);
    clearTimeout(timer);
    expect(ticked).toBe(true);

    const runs = join(dir, 'runs');
    const failing = join(dir, 'failing-claude');
    writeFileSync(failing, `#!/bin/sh\necho run >> '${runs}'\nexit 1\n`);
    chmodSync(failing, 0o755);
    const count = () =>
      existsSync(runs) ? readFileSync(runs, 'utf8').split('\n').filter(Boolean).length : 0;
    expect(await claudeBinaryVersion(failing, { PATH: '/usr/bin:/bin' })).toBeNull();
    expect(await claudeBinaryVersion(failing, { PATH: '/usr/bin:/bin' })).toBeNull();
    expect(count()).toBe(1);
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(Date.now() + 31_000);
      expect(await claudeBinaryVersion(failing, { PATH: '/usr/bin:/bin' })).toBeNull();
      expect(count()).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('creates a stable private workdir and refuses symlinks or unsafe parents', () => {
    const parent = makeTemp('digger-wd-');
    chmodSync(parent, 0o1777); // Sticky like /tmp.
    const first = sharedWorkdir(parent);
    const second = sharedWorkdir(parent);
    expect(first).not.toBeNull();
    expect(first).toBe(second);

    // Replace with a symlink -> sharedWorkdir refuses and falls back to private processWorkdir.
    rmSync(first as string, { recursive: true, force: true });
    const target = join(parent, 'target');
    mkdirSync(target, { mode: 0o700 });
    symlinkSync(target, first as string);
    expect(sharedWorkdir(parent)).toBeNull();

    const fallback = processWorkdir(parent);
    expect(fallback).not.toBe(first);
    expect(processWorkdir(parent)).toBe(fallback);
  });
});
