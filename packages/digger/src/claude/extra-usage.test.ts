import { getEventListeners } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { mapModelErrorInfo } from '../usage/index.js';
import {
  accountKey,
  ClaudeExtraUsageError,
  classifyExtraUsageError,
  ExtraUsageStore,
  formatResetIso,
  parseRateLimitEvent,
  probeClaudeUsage,
  RECHECK_MS,
} from './index.js';

const here = dirname(fileURLToPath(import.meta.url));
const FAKE_CLAUDE = join(here, 'testing', 'fake-claude.mjs');

const temps: string[] = [];
function makeTemp(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  temps.push(dir);
  return dir;
}

afterEach(() => {
  while (temps.length > 0) {
    rmSync(temps.pop() as string, { recursive: true, force: true });
  }
});

describe('Extra-usage cache, fail-closed guard, and Whombat failures.ts compatibility', () => {
  it('caches a clean usage reading for 15 minutes and re-probes once expired', async () => {
    let nowMs = Date.parse('2026-11-30T12:00:00Z');
    const store = new ExtraUsageStore({ now: () => nowMs });
    const key = accountKey({ CLAUDE_CONFIG_DIR: '/srv/owner-claude' });
    let probeCount = 0;
    const probe = async () => {
      probeCount += 1;
      return {
        limits: { extra_usage: { is_enabled: true }, limits: [{ kind: 'session', percent: 45 }] },
        reason: null,
      };
    };

    await store.admit(key, { mode: 'stop' }, probe);
    expect(probeCount).toBe(1);

    // Within 15 minutes -> served from cache without re-probing.
    nowMs += RECHECK_MS - 1_000;
    await store.admit(key, { mode: 'stop' }, probe);
    expect(probeCount).toBe(1);

    // At 15 minutes -> stale entry evicted and re-probed.
    nowMs += 1_000;
    await store.admit(key, { mode: 'stop' }, probe);
    expect(probeCount).toBe(2);
  });

  it('fails closed on unknown billing state with exact Whombat-classifiable wording and never caches unknown', async () => {
    const store = new ExtraUsageStore();
    const key = accountKey({ CLAUDE_CONFIG_DIR: '/srv/owner-claude' });
    let probes = 0;

    for (let i = 0; i < 2; i++) {
      let caught: ClaudeExtraUsageError | null = null;
      try {
        await store.admit(key, { mode: 'stop' }, async () => {
          probes += 1;
          return { limits: null, reason: 'Claude Code did not answer in time' };
        });
      } catch (err) {
        caught = err as ClaudeExtraUsageError;
      }
      expect(caught).toBeInstanceOf(ClaudeExtraUsageError);
      if (!caught) expect.unreachable();
      expect(caught.reason).toBe('unknown');
      // Matches `packages/agent-runtime/src/failures.ts` provider rule.
      expect(caught.message).toMatch(
        /could not check whether this Claude account is drawing paid extra usage/i,
      );
      const info = classifyExtraUsageError(caught);
      expect(info.code).toBe('extra_usage_unknown');
      expect(info.retryable).toBe(true);
    }
    expect(probes).toBe(2);
  });

  it('refuses when paid extra usage applies (limits[] and legacy windows) with claudePlanResetAt-compatible ISO', async () => {
    const nowMs = Date.parse('2026-11-30T12:00:00Z');
    const resetIso = '2026-11-30T15:00:00Z';
    const store = new ExtraUsageStore({ now: () => nowMs });
    const key = accountKey({ CLAUDE_CONFIG_DIR: '/srv/owner-claude' });

    const cases = [
      { extra_usage: { is_enabled: true }, limits: [{ kind: 'session', percent: 100, resets_at: resetIso }] },
      { extra_usage: { is_enabled: true }, five_hour: { utilization: 1, resets_at: resetIso } },
    ];

    for (const body of cases) {
      store.clear();
      let caught: ClaudeExtraUsageError | null = null;
      try {
        await store.admit(key, { mode: 'stop' }, async () => ({ limits: body, reason: null }));
      } catch (err) {
        caught = err as ClaudeExtraUsageError;
      }
      expect(caught).toBeInstanceOf(ClaudeExtraUsageError);
      if (!caught) expect.unreachable();
      expect(caught.reason).toBe('spilling');
      expect(caught.resetsAtIso).toBe(resetIso);
      // Matches `packages/agent-runtime/src/failures.ts` `claudePlanResetAt` regex verbatim.
      expect(caught.message).toMatch(/\bplan limit resets at (\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ)/i);
      expect(caught.message).toContain(`plan limit resets at ${resetIso}`);

      const info = classifyExtraUsageError(caught);
      expect(info.code).toBe('extra_usage_blocked');
      expect(info.statusCode).toBe(429);
      expect(info.retryable).toBe(false);
      expect(info.credentialState).toBe('quota_exhausted');
      expect(info.credentialUntil).toBe(resetIso);
    }
  });

  it('acts on in-stream rate_limit_event overage and reserve thresholds, and treats unknown modes as stop', async () => {
    const nowMs = Date.parse('2026-11-30T12:00:00Z');
    const resetSec = Math.floor(Date.parse('2026-11-30T15:00:00Z') / 1000);
    const store = new ExtraUsageStore({ now: () => nowMs });
    const key = accountKey({ CLAUDE_CONFIG_DIR: '/srv/owner-claude' });

    const parsed = parseRateLimitEvent({
      type: 'rate_limit_event',
      rate_limit_info: {
        status: 'allowed_warning',
        rateLimitType: 'five_hour',
        overageStatus: 'allowed',
        isUsingOverage: false,
        resetsAt: resetSec,
        unifiedWindows: {
          five_hour: { utilization: 0.92, resetsAt: resetSec },
          seven_day: { utilization: 0.35, resetsAt: resetSec + 86400 },
        },
      },
    });
    expect(parsed).not.toBeNull();
    expect(parsed?.reading.utilization).toBe(0.92);
    expect(parsed?.reading.observation?.windows).toHaveLength(2);

    // Reserve at 90% stops the next turn from this rate_limit_event before any overage request.
    store.observeRateLimit(
      key,
      {
        usingOverage: false,
        overageStatus: 'allowed',
        resetsAt: resetSec,
        utilization: 0.92,
      },
      { mode: 'stpo', reservePercent: 90 }, // Typo mode treated as 'stop'.
    );
    let probed = false;
    await expect(
      store.admit(key, { mode: 'stpo', reservePercent: 90 }, async () => {
        probed = true;
        return { limits: {}, reason: null };
      }),
    ).rejects.toThrow(/90% extra_usage_reserve_percent/);
    expect(probed).toBe(false);
    expect(formatResetIso(resetSec * 1000)).toBe('2026-11-30T15:00:00Z');
  });

  it('counts a window reported full as drawing extra usage with the default reserve, so “stop” sends nothing more', async () => {
    const store = new ExtraUsageStore({ now: () => Date.UTC(2026, 10, 30, 12) });
    const resetSec = Date.UTC(2026, 10, 30, 15) / 1000;
    store.observeRateLimit(
      'acct-full',
      { usingOverage: false, overageStatus: 'allowed', resetsAt: resetSec, utilization: 1 },
      { mode: 'stop' },
    );
    let probed = false;
    await expect(
      store.admit('acct-full', { mode: 'stop' }, async () => {
        probed = true;
        return { limits: {}, reason: null };
      }),
    ).rejects.toThrow();
    expect(probed).toBe(false);
  });

  it('reads a plan window’s own utilization when the event names no unified windows', () => {
    const resetSec = Date.UTC(2026, 10, 30, 15) / 1000;
    const parsed = parseRateLimitEvent({
      type: 'rate_limit_event',
      rate_limit_info: {
        status: 'allowed_warning',
        rateLimitType: 'five_hour',
        overageStatus: 'allowed',
        isUsingOverage: false,
        resetsAt: resetSec,
        utilization: 1,
      },
    });
    // The window shows full, and the extra-usage guard is told so.
    expect(parsed?.reading.observation?.windows[0]?.usedPct).toBe(100);
    expect(parsed?.reading.utilization).toBe(1);
  });

  it('runs zero-inference probeClaudeUsage against fake-claude and handles success, missing login, and refusal', async () => {
    const dir = makeTemp('digger-usage-probe-');
    const cfgOk = join(dir, 'ok.json');
    writeFileSync(
      cfgOk,
      JSON.stringify({
        usageResponse: {
          rate_limits_available: true,
          rate_limits: {
            extra_usage: { is_enabled: false },
            limits: [{ kind: 'session', percent: 25, resets_at: '2030-01-01T00:00:00Z' }],
          },
        },
      }),
    );
    const okRes = await probeClaudeUsage({
      command: [process.execPath, FAKE_CLAUDE, '--fake-config', cfgOk],
      env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: dir },
      upstreamUrl: 'http://127.0.0.1:1',
      timeoutMs: 5000,
    });
    expect(okRes.reason).toBeNull();
    expect(okRes.limits?.limits).toEqual([
      { kind: 'session', percent: 25, resets_at: '2030-01-01T00:00:00Z' },
    ]);

    const cfgLoggedOut = join(dir, 'logged-out.json');
    writeFileSync(
      cfgLoggedOut,
      JSON.stringify({ usageResponse: { rate_limits_available: false, rate_limits: null } }),
    );
    const outRes = await probeClaudeUsage({
      command: [process.execPath, FAKE_CLAUDE, '--fake-config', cfgLoggedOut],
      env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: dir },
      upstreamUrl: 'http://127.0.0.1:1',
      timeoutMs: 5000,
    });
    expect(outRes.limits).toBeNull();
    expect(outRes.reason).toContain('no Claude subscription login');
    // Claude Code's own status (the stand-in's default) says signed in, so this isn't taken as signed out.
    expect(outRes.signedOut).toBeFalsy();
  });

  it('says a box is signed out only when Claude Code itself says so as well', async () => {
    const dir = makeTemp('digger-usage-signed-out-');
    // One turn's signal lives across many checks: a check leaves no listener of its own on it.
    const turn = new AbortController();
    const probeWith = async (config: Record<string, unknown>, env: Record<string, string> = {}) => {
      const path = join(dir, `${Object.keys(config).join('-')}-${Object.keys(env).join('-')}.json`);
      writeFileSync(path, JSON.stringify(config));
      const result = await probeClaudeUsage({
        command: [process.execPath, FAKE_CLAUDE, '--fake-config', path],
        env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: dir, ...env },
        upstreamUrl: 'http://127.0.0.1:1',
        timeoutMs: 5000,
        signal: turn.signal,
      });
      expect(getEventListeners(turn.signal, 'abort')).toHaveLength(0);
      return result;
    };
    const noLimits = { rate_limits_available: false, rate_limits: null };
    const signedOut = { loggedIn: false, authMethod: 'none' };

    expect((await probeWith({ usageResponse: noLimits, authStatus: signedOut })).signedOut).toBe(true);
    // A plan named in the answer, or a sign-in token, means a login is there.
    expect(
      (await probeWith({ usageResponse: { ...noLimits, subscription_type: 'max' }, authStatus: signedOut }))
        .signedOut,
    ).toBeFalsy();
    expect(
      (await probeWith({ usageResponse: noLimits, authStatus: signedOut }, { CLAUDE_CODE_OAUTH_TOKEN: 'x' }))
        .signedOut,
    ).toBeFalsy();
    // Claude Code's status says signed in: an outage of the usage answer, not a missing login.
    expect(
      (await probeWith({ usageResponse: noLimits, authStatus: { loggedIn: true, authMethod: 'claude.ai' } }))
        .signedOut,
    ).toBeFalsy();
  });

  it('turns a signed-out probe into the sign-in error, not “could not check extra usage”', async () => {
    const store = new ExtraUsageStore({ now: () => Date.UTC(2026, 11, 1, 12) });
    const err = await store
      .admit('acct-out', { mode: 'stop' }, async () => ({
        limits: null,
        reason: 'no Claude subscription login found',
        signedOut: true,
      }))
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ClaudeExtraUsageError);
    const info = classifyExtraUsageError(err as ClaudeExtraUsageError);
    expect(info).toMatchObject({ code: 'logged_out', retryable: false, credentialState: 'auth_expired' });
    expect(mapModelErrorInfo(info)).toMatchObject({ retryable: false, credentialState: 'auth_expired' });
  });
});
