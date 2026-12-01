/**
 * Extra-usage guard for personal Claude plans: caches the billing state per account for at most
 * 15 minutes, probes Claude Code's zero-inference `get_usage` control request when stale, and
 * fails closed whenever billing state is unknown or paid extra usage would apply.
 * Gateway turns skip this guard completely.
 */
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { AdmissionRelay } from './admission.js';
import { applyTrafficPolicy, configDirForEnv, OAUTH_TOKEN_ENV } from './env.js';
import { killProcessTree, spawnProcessGroup } from './process-tree.js';

export const EXTRA_USAGE_MODES = ['allow', 'notify', 'ask', 'stop'] as const;
export type ExtraUsageMode = (typeof EXTRA_USAGE_MODES)[number];

/** Maximum time a non-spilling usage reading stands before the next `get_usage` probe (15 minutes). */
export const RECHECK_MS = 15 * 60 * 1000;

export const DEFAULT_USAGE_PROBE_TIMEOUT_MS = 8_000;

export interface ExtraUsageStateEntry {
  usingOverage: boolean;
  /** Epoch milliseconds when the plan limit resets, or null if not reported. */
  resetsAtMs: number | null;
  /** Epoch milliseconds until which this cached reading remains valid. */
  untilMs: number;
}

export interface ExtraUsageConfig {
  /** Whombat defaults to `'stop'` on personal plans so paid extra usage is never billed unasked. */
  mode?: string;
  /** Optional ISO timestamp until which `'ask'` mode permits extra usage. */
  allowedUntil?: string | null;
  /** Optional early-stop threshold in `(0, 100]`; unset/invalid defaults to 100. */
  reservePercent?: number | string | null;
}

export interface RateLimitSummaryInput {
  usingOverage: boolean;
  overageStatus?: string;
  /** Epoch milliseconds (or seconds, auto-normalized) when the plan window resets. */
  resetsAt?: number | null;
  /** Max account-wide utilization fraction (0..1) from `unifiedWindows`. */
  utilization?: number | null;
}

export type UsageProbeResult =
  | { limits: Record<string, unknown>; reason: null; signedOut?: false }
  /** `signedOut`: Claude Code has no login at all, by its own word (`claude auth status`). */
  | { limits: null; reason: string; signedOut?: boolean };

export class ClaudeExtraUsageError extends Error {
  readonly statusCode: number | null;
  readonly reason: 'unknown' | 'spilling' | 'signed_out';
  /** ISO-8601 UTC timestamp (`YYYY-MM-DDTHH:MM:SSZ`) when the plan limit resets, or null. */
  readonly resetsAtIso: string | null;

  constructor(
    message: string,
    options: {
      reason: 'unknown' | 'spilling' | 'signed_out';
      resetsAtIso?: string | null;
      statusCode?: number | null;
    },
  ) {
    super(message);
    this.name = 'ClaudeExtraUsageError';
    this.reason = options.reason;
    this.resetsAtIso = options.resetsAtIso ?? null;
    this.statusCode =
      options.statusCode !== undefined ? options.statusCode : options.reason === 'spilling' ? 429 : null;
  }
}

/** Formats epoch milliseconds as `YYYY-MM-DDTHH:MM:SSZ` (matching `failures.ts` `claudePlanResetAt`). */
export function formatResetIso(epochMs: number): string {
  return new Date(epochMs).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

/** Computes the cache key for one Claude login: its normalized config directory + OAuth token digest. */
export function accountKey(env: Readonly<Record<string, string | undefined>>): string {
  const dir = resolve(configDirForEnv(env));
  const token = env[OAUTH_TOKEN_ENV];
  const digest = token ? createHash('sha256').update(token, 'utf8').digest('hex').slice(0, 16) : '';
  return `${dir}|${digest}`;
}

/** Normalizes a mode string; any unknown value defaults to `'stop'` so a typo never spends money. */
export function normalizeExtraUsageMode(raw: unknown, fallback: ExtraUsageMode = 'stop'): ExtraUsageMode {
  if (raw === undefined || raw === null) return fallback;
  const cleaned = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (cleaned === 'allow' || cleaned === 'notify' || cleaned === 'ask' || cleaned === 'stop') {
    return cleaned;
  }
  return 'stop';
}

/** Converts a finite percentage (or 0..1 fraction when `fraction` is true) to `0..100`, else null. */
export function usagePercent(value: unknown, fraction = false): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  return fraction && value <= 1 ? value * 100 : value;
}

/** Parses an optional early-stop threshold in `(0, 100]`, defaulting to `100`. */
export function parseReservePercent(raw: unknown): number {
  if (raw === undefined || raw === null || raw === '') return 100;
  const num = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(num) || num <= 0 || num > 100) return 100;
  return num;
}

function normalizeEpochMs(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return null;
  // Native sends Unix seconds; tolerate milliseconds.
  return value > 1e11 ? value : value * 1000;
}

function parseIsoMs(value: unknown): number | null {
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isNaN(ms) ? null : ms;
  }
  if (typeof value !== 'string' || !value.trim()) return null;
  const ms = Date.parse(value.trim());
  return Number.isNaN(ms) ? null : ms;
}

/** In-memory extra-usage state cache keyed by account; nothing is persisted to disk. */
export class ExtraUsageStore {
  readonly #state = new Map<string, ExtraUsageStateEntry>();
  readonly #notified = new Set<string>();
  readonly #now: () => number;

  constructor(options: { now?: () => number } = {}) {
    this.#now = options.now ?? (() => Date.now());
  }

  get(key: string): ExtraUsageStateEntry | undefined {
    return this.#state.get(key);
  }

  clear(): void {
    this.#state.clear();
    this.#notified.clear();
  }

  #record(key: string, usingOverage: boolean, resetsAtMs: number | null): void {
    const now = this.#now();
    const untilMs = usingOverage && resetsAtMs !== null && resetsAtMs > now ? resetsAtMs : now + RECHECK_MS;
    this.#state.set(key, { usingOverage, resetsAtMs, untilMs });
  }

  /** Records an in-stream `rate_limit_event` reading; returns true on first notify warning for this window. */
  observeRateLimit(key: string, summary: RateLimitSummaryInput, config?: ExtraUsageConfig): boolean {
    let using = Boolean(summary.usingOverage);
    const resetsAtMs = normalizeEpochMs(summary.resetsAt);
    const mode = config ? normalizeExtraUsageMode(config.mode) : null;

    if (!using && config && summary.overageStatus === 'allowed' && (mode === 'ask' || mode === 'stop')) {
      const reserve = parseReservePercent(config.reservePercent);
      const used = usagePercent(summary.utilization, true);
      // A window at its reserve, the default 100 % included, is full: the next request would be paid extra usage.
      if (used !== null && used >= reserve) {
        using = true;
      }
    }
    this.#record(key, using, resetsAtMs);

    if (!using || mode !== 'notify') return false;
    const noticeKey = `${key}|${resetsAtMs ?? 'none'}`;
    if (this.#notified.has(noticeKey)) return false;
    this.#notified.add(noticeKey);
    return true;
  }

  /** Evaluates a `get_usage` `rate_limits` payload and caches the result for up to 15 minutes. */
  observeUsage(
    key: string,
    limits: Record<string, unknown>,
    threshold = 100,
  ): { usingOverage: boolean; resetsAtMs: number | null } {
    const extra =
      typeof limits.extra_usage === 'object' &&
      limits.extra_usage !== null &&
      !Array.isArray(limits.extra_usage)
        ? (limits.extra_usage as Record<string, unknown>)
        : {};
    const fullResets: unknown[] = [];

    const rawLimits = Array.isArray(limits.limits) ? limits.limits : [];
    for (const entry of rawLimits) {
      if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) continue;
      const e = entry as Record<string, unknown>;
      if (e.kind === 'session' || e.kind === 'weekly_all') {
        if ((usagePercent(e.percent) ?? 0) >= threshold) {
          fullResets.push(e.resets_at);
        }
      }
    }

    if (rawLimits.length === 0) {
      for (const name of ['five_hour', 'seven_day'] as const) {
        const win = limits[name];
        if (typeof win !== 'object' || win === null || Array.isArray(win)) continue;
        const w = win as Record<string, unknown>;
        if ((usagePercent(w.utilization, true) ?? 0) >= threshold) {
          fullResets.push(w.resets_at);
        }
      }
    }

    let resetsAtMs: number | null = null;
    for (const raw of fullResets) {
      const parsed = parseIsoMs(raw);
      if (parsed !== null && (resetsAtMs === null || parsed > resetsAtMs)) {
        resetsAtMs = parsed;
      }
    }
    const usingOverage = Boolean(extra.is_enabled) && fullResets.length > 0;
    this.#record(key, usingOverage, resetsAtMs);
    return { usingOverage, resetsAtMs };
  }

  /**
   * Admits or refuses a personal-plan request before spawning Claude Code.
   * Under `ask`/`stop`, probes `get_usage` only when no unexpired cached entry exists, and fails
   * closed when the probe cannot determine billing state or when extra usage would apply.
   */
  async admit(key: string, config: ExtraUsageConfig, probe: () => Promise<UsageProbeResult>): Promise<void> {
    const mode = normalizeExtraUsageMode(config.mode, 'stop');
    if (mode === 'allow' || mode === 'notify') return;

    const now = this.#now();
    if (mode === 'ask') {
      const allowedUntilMs = parseIsoMs(config.allowedUntil);
      if (allowedUntilMs !== null && allowedUntilMs > now) return;
    }

    const reserve = parseReservePercent(config.reservePercent);
    const known = this.#state.get(key);
    let usingOverage: boolean;
    let resetsAtMs: number | null;

    if (!known || now >= known.untilMs) {
      // Drop any stale answer first so a failed probe never leaves an expired "ok" in cache.
      this.#state.delete(key);
      const result = await probe();
      if (result.limits === null && result.signedOut) {
        // Nothing can be checked because nobody is signed in: the person needs the sign-in card, not a retry.
        throw new ClaudeExtraUsageError(
          'This Claude account is not signed in (Claude Code has no login), so the request was not sent. Sign in to Claude again.',
          { reason: 'signed_out', statusCode: null },
        );
      }
      if (result.limits === null) {
        throw new ClaudeExtraUsageError(
          `Could not check whether this Claude account is drawing paid extra usage (${result.reason}), and the extra_usage setting is '${mode}', so the request was not sent.`,
          { reason: 'unknown', statusCode: null },
        );
      }
      const observed = this.observeUsage(key, result.limits, reserve);
      usingOverage = observed.usingOverage;
      resetsAtMs = observed.resetsAtMs;
    } else {
      usingOverage = known.usingOverage;
      resetsAtMs = known.resetsAtMs;
    }

    if (!usingOverage) return;

    const resetsAtIso = resetsAtMs !== null ? formatResetIso(resetsAtMs) : null;
    const when = resetsAtIso ? ` The plan limit resets at ${resetsAtIso}.` : '';
    const what =
      reserve < 100
        ? `a plan window has reached the ${reserve}% extra_usage_reserve_percent, so the next request may be billed as extra usage`
        : 'this account is now drawing paid extra usage';
    throw new ClaudeExtraUsageError(
      `Claude plan limit reached: ${what}, and the extra_usage setting is '${mode}', so the request was not sent.${when}`,
      { reason: 'spilling', resetsAtIso, statusCode: 429 },
    );
  }
}

/** Shared process-wide extra-usage cache (at most one probe per account every 15 minutes). */
export const defaultExtraUsageStore = new ExtraUsageStore();

export interface ProbeClaudeUsageOptions {
  /** Resolved Claude executable argv (e.g. `['/path/to/claude']` or `[node, fakeScript]`). */
  command: readonly string[];
  /** Prepared child environment (login applied, before quiet-traffic flags). */
  env: Readonly<Record<string, string>>;
  /** Exported caller environment used to detect explicit `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC`. */
  exportedEnv?: Readonly<Record<string, string | undefined>>;
  /** Upstream URL for the unused zero-inference admission relay (default `https://api.anthropic.com`). */
  upstreamUrl?: string;
  telemetry?: boolean;
  timeoutMs?: number;
  signal?: AbortSignal;
  tmpRoot?: string;
}

const AUTH_STATUS_TIMEOUT_MS = 5_000;

/** True only when `claude auth status --json` answers that it has no login at all; anything else is false. */
async function claudeSaysSignedOut(
  head: string,
  extraArgs: readonly string[],
  env: Readonly<Record<string, string>>,
  cwd: string,
  signal: AbortSignal | undefined,
): Promise<boolean> {
  if (signal?.aborted) return false;
  const child = spawnProcessGroup(head, [...extraArgs, 'auth', 'status', '--json'], { cwd, env });
  try {
    const stdout = await new Promise<string>((resolveOut) => {
      let buf = '';
      const done = () => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        resolveOut(buf);
      };
      const onAbort = () => {
        buf = '';
        done();
      };
      const timer = setTimeout(onAbort, AUTH_STATUS_TIMEOUT_MS);
      timer.unref?.();
      signal?.addEventListener('abort', onAbort, { once: true });
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (chunk: string) => {
        buf += chunk;
      });
      child.stdout.on('end', done);
      child.once('error', () => {
        buf = '';
        done();
      });
      child.stdin.on('error', () => {});
      child.stdin.end();
    });
    const start = stdout.indexOf('{');
    const end = stdout.lastIndexOf('}');
    if (start < 0 || end < start) return false;
    const status = JSON.parse(stdout.slice(start, end + 1)) as { loggedIn?: unknown; authMethod?: unknown };
    return status.loggedIn === false && status.authMethod === 'none';
  } catch {
    return false;
  } finally {
    await killProcessTree(child, { graceMs: 0, hardWaitMs: 1000 });
  }
}

/**
 * Runs Claude Code's zero-inference `get_usage` control request behind an unused admission relay.
 * Sends no user message and terminates the full process tree before cleaning up its scratch cwd.
 */
export async function probeClaudeUsage(options: ProbeClaudeUsageOptions): Promise<UsageProbeResult> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_USAGE_PROBE_TIMEOUT_MS;
  const childEnv: Record<string, string> = { ...options.env };
  applyTrafficPolicy(childEnv, { telemetry: options.telemetry ?? true });
  const exported = options.exportedEnv ?? options.env;
  if (!exported.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC) {
    // Nonessential traffic off makes Claude Code skip the `get_usage` fetch (`rate_limits: null`).
    delete childEnv.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC;
  }

  const scratch = mkdtempSync(join(options.tmpRoot ?? tmpdir(), 'digger-claude-usage-'));
  const relay = await AdmissionRelay.start({
    upstreamUrl: options.upstreamUrl ?? 'https://api.anthropic.com',
    timeoutMs,
  });

  let child: ReturnType<typeof spawnProcessGroup> | null = null;
  try {
    childEnv.ANTHROPIC_BASE_URL = relay.url;
    const head = options.command[0] as string;
    const extraArgs = options.command.slice(1);
    const args = [
      ...extraArgs,
      '-p',
      '--input-format',
      'stream-json',
      '--output-format',
      'stream-json',
      '--verbose',
      '--tools',
      '',
      '--setting-sources',
      '',
      '--strict-mcp-config',
      '--mcp-config',
      '{"mcpServers":{}}',
      '--disable-slash-commands',
      '--no-session-persistence',
    ];

    if (options.signal?.aborted) {
      return { limits: null, reason: 'usage probe cancelled' };
    }

    child = spawnProcessGroup(head, args, { cwd: scratch, env: childEnv });
    const proc = child;

    const requestLine = `${JSON.stringify({
      type: 'control_request',
      request_id: 'digger-usage',
      request: { subtype: 'get_usage', skip_behaviors: true },
    })}\n`;

    const stdout = await new Promise<string>((resolveOut, rejectOut) => {
      let buf = '';
      let settled = false;
      const done = (err: Error | null, text = '') => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        options.signal?.removeEventListener('abort', onAbort);
        if (err) rejectOut(err);
        else resolveOut(text);
      };
      const onAbort = () => {
        const err = new Error('usage probe cancelled');
        err.name = 'AbortError';
        done(err);
      };
      const timer = setTimeout(() => {
        const err = new Error('Claude Code did not answer in time');
        err.name = 'TimeoutError';
        done(err);
      }, timeoutMs);
      timer.unref?.();
      options.signal?.addEventListener('abort', onAbort, { once: true });

      proc.stdout.setEncoding('utf8');
      proc.stdout.on('data', (chunk: string) => {
        buf += chunk;
        // Resolve as soon as the matching control_response line arrives so we never wait on slow teardown.
        for (const line of buf.split('\n')) {
          if (!line.startsWith('{')) continue;
          try {
            const parsed = JSON.parse(line) as {
              type?: unknown;
              response?: { request_id?: unknown };
            };
            if (parsed.type === 'control_response' && parsed.response?.request_id === 'digger-usage') {
              done(null, buf);
              return;
            }
          } catch {
            // Incomplete line.
          }
        }
      });
      proc.stdout.on('end', () => done(null, buf));
      proc.once('error', (err) => done(err));
      proc.stdin.on('error', () => {
        // Broken pipe if child exited early; stdout still counts.
      });
      proc.stdin.write(requestLine);
      proc.stdin.end();
    });

    let responseObj: Record<string, unknown> | null = null;
    for (const line of stdout.split('\n')) {
      if (!line.startsWith('{')) continue;
      try {
        const parsed = JSON.parse(line) as { type?: unknown; response?: Record<string, unknown> };
        if (parsed.type === 'control_response' && parsed.response?.request_id === 'digger-usage') {
          responseObj = parsed.response;
          break;
        }
      } catch {
        // Ignore non-JSON lines.
      }
    }

    if (!responseObj) {
      return { limits: null, reason: 'Claude Code gave no usage answer (needs a version with get_usage)' };
    }
    if (responseObj.subtype !== 'success') {
      return {
        limits: null,
        reason: 'Claude Code refused the usage request (needs a version with get_usage)',
      };
    }
    const body =
      typeof responseObj.response === 'object' &&
      responseObj.response !== null &&
      !Array.isArray(responseObj.response)
        ? (responseObj.response as Record<string, unknown>)
        : {};
    const limits = body.rate_limits;
    if (typeof limits === 'object' && limits !== null && !Array.isArray(limits)) {
      return { limits: limits as Record<string, unknown>, reason: null };
    }
    if (!body.rate_limits_available) {
      const reason = 'no Claude subscription login found (run `claude` and log in)';
      // No plan limits to give is a missing login only when nothing else explains it (a plan named in the answer, a
      // sign-in token, traffic switched off) and Claude Code's own status agrees: a sign-in card shown to a working
      // plan would hide it, so anything unclear stays "could not check".
      const signedOut =
        body.rate_limits_available === false &&
        !(typeof body.subscription_type === 'string' && body.subscription_type.trim()) &&
        !childEnv[OAUTH_TOKEN_ENV] &&
        !childEnv.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC &&
        (await claudeSaysSignedOut(head, extraArgs, childEnv, scratch, options.signal));
      return signedOut ? { limits: null, reason, signedOut: true } : { limits: null, reason };
    }
    if (childEnv.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC) {
      return {
        limits: null,
        reason:
          'Claude Code skips the usage fetch with nonessential traffic off (CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC is exported)',
      };
    }
    return { limits: null, reason: 'Claude Code returned no plan limits' };
  } catch (err) {
    if (err instanceof Error && err.name === 'TimeoutError') {
      return { limits: null, reason: 'Claude Code did not answer in time' };
    }
    if (err instanceof Error && err.name === 'AbortError') {
      return { limits: null, reason: 'usage probe cancelled' };
    }
    return { limits: null, reason: 'Claude Code gave no usage answer (needs a version with get_usage)' };
  } finally {
    if (child) {
      await killProcessTree(child, { graceMs: 0, hardWaitMs: 1000 });
    }
    await relay.close();
    try {
      rmSync(scratch, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
}
