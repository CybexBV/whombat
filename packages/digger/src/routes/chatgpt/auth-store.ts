/**
 * Shared ChatGPT OAuth credential store compatible with Hermes's `auth.json` and `auth.lock`.
 *
 * While both Hermes and Digger coexist in the same profile, both engines serialize OAuth
 * single-use refresh-token rotation under the same `<profileDir>/auth.lock`. Before posting to
 * OpenAI's token endpoint, Digger re-reads `auth.json` under the lock and adopts any fresh token
 * pair that Hermes (or a concurrent call) just wrote instead of replaying a spent refresh token.
 */
import { randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import { open, readFile, rename, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { ModelTransportError } from '../../model/types.js';
import { classifyRouteHttpError, createRequestAbort } from '../shared/errors.js';
import { AuthLockError, DEFAULT_AUTH_LOCK_WAIT_MS, withAuthStoreLock } from './auth-lock.js';

export const AUTH_STORE_FILE = 'auth.json';
export const AUTH_STORE_VERSION = 1;
export const CODEX_PROVIDER_ID = 'openai-codex';
export const CODEX_OAUTH_CLIENT_ID = 'app_EMoamEEZ73f0CkXaXp7hrann';
export const CODEX_OAUTH_TOKEN_URL = 'https://auth.openai.com/oauth/token';
export const CODEX_REFRESH_SKEW_SECONDS = 120;
export const DEFAULT_CODEX_BASE_URL = 'https://chatgpt.com/backend-api/codex';
export const DEFAULT_REFRESH_TIMEOUT_MS = 20_000;
const OPENAI_AUTH_CLAIM = 'https://api.openai.com/auth';

export interface ChatGptAuthStoreOptions {
  /** Person's Hermes profile directory holding `auth.json` and `auth.lock`. */
  profileDir: string;
  /** OAuth token endpoint (default `https://auth.openai.com/oauth/token`; overridable in tests). */
  tokenUrl?: string;
  /** OAuth client ID (default Hermes/Codex public device-code client ID). */
  clientId?: string;
  /** Refresh access tokens with less than this many seconds left (default `120`). */
  refreshSkewSeconds?: number;
  /** Maximum milliseconds to wait for `auth.lock` (default `30000`). */
  lockWaitMs?: number;
  /** Timeout for the OAuth token refresh POST in milliseconds (default `20000`). */
  refreshTimeoutMs?: number;
  /** User-Agent sent to the OAuth token endpoint (default `'Whombat/0.2.0'`). */
  userAgent?: string;
  /** Custom `fetch` implementation (tests). */
  fetch?: typeof globalThis.fetch;
  /** Optional clock override for deterministic expiry and refresh tests. */
  now?: () => number;
  /** Optional override for the `flock` binary path. */
  flockBin?: string;
  /**
   * Refuse an `auth.json` that is a link or has a second name (`readAuthStore`'s `noFollow`): for readers outside a
   * turn's sandbox, where the profile is a folder the turn can write.
   */
  noFollow?: boolean;
}

export interface ResolvedChatGptCredential {
  accessToken: string;
  refreshable: boolean;
  source: 'singleton' | 'pool';
  baseUrl?: string;
  lastRefresh?: string | null;
  refreshed: boolean;
  adoptedFromDisk: boolean;
}

interface ParsedSingleton {
  accessToken: string;
  refreshToken: string;
  lastRefresh: string | null;
}

interface ParsedPoolEntry {
  accessToken: string;
  baseUrl?: string;
}

function isObj(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function nonEmptyStr(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

/** Decodes the payload claims of a JWT without signature verification, or returns null if malformed. */
export function decodeJwtClaims(token: string): Record<string, unknown> | null {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length < 2) return null;
  const part = parts[1];
  if (!part) return null;
  try {
    const padded = part.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (part.length % 4)) % 4);
    const json = Buffer.from(padded, 'base64').toString('utf8');
    const parsed: unknown = JSON.parse(json);
    return isObj(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Extracts `ChatGPT-Account-ID` and optional workspace residency header from a ChatGPT OAuth JWT,
 * matching Hermes's `agent/codex_headers.py`.
 */
export function extractCodexAccountHeaders(accessToken: string): Record<string, string> {
  const claims = decodeJwtClaims(accessToken);
  if (!claims) return {};
  const auth = claims[OPENAI_AUTH_CLAIM];
  if (!isObj(auth)) return {};
  const headers: Record<string, string> = {};
  const accountId = nonEmptyStr(auth.chatgpt_account_id);
  if (accountId) {
    headers['ChatGPT-Account-ID'] = accountId;
  }
  const residency = nonEmptyStr(auth.chatgpt_data_residency) ?? nonEmptyStr(auth.chatgpt_compute_residency);
  if (residency) {
    headers['x-openai-internal-codex-residency'] = residency;
  }
  return headers;
}

/** True when a JWT access token has expired or will expire within `skewSeconds`. */
export function isAccessTokenExpiring(
  accessToken: string,
  skewSeconds: number = CODEX_REFRESH_SKEW_SECONDS,
  nowMs: number = Date.now(),
): boolean {
  const claims = decodeJwtClaims(accessToken);
  if (!claims) return false;
  const exp = claims.exp;
  if (typeof exp !== 'number' || !Number.isFinite(exp)) return false;
  return exp - nowMs / 1000 <= skewSeconds;
}

function parseTimestampSeconds(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value > 1e11 ? value / 1000 : value;
  }
  if (typeof value === 'string' && value.trim()) {
    const ms = Date.parse(value);
    if (!Number.isNaN(ms)) return ms / 1000;
  }
  return null;
}

function extractSingleton(store: Record<string, unknown>): ParsedSingleton | null {
  const providers = isObj(store.providers) ? store.providers : null;
  const state = providers && isObj(providers[CODEX_PROVIDER_ID]) ? providers[CODEX_PROVIDER_ID] : null;
  if (!state) return null;
  const tokens = isObj(state.tokens) ? state.tokens : null;
  if (!tokens) return null;
  const accessToken = nonEmptyStr(tokens.access_token);
  const refreshToken = nonEmptyStr(tokens.refresh_token);
  if (!accessToken) return null;
  return {
    accessToken,
    refreshToken: refreshToken ?? '',
    lastRefresh: nonEmptyStr(state.last_refresh),
  };
}

function extractPoolFallback(store: Record<string, unknown>, nowMs: number): ParsedPoolEntry | null {
  const pool = isObj(store.credential_pool) ? store.credential_pool : null;
  const entries = pool && Array.isArray(pool[CODEX_PROVIDER_ID]) ? pool[CODEX_PROVIDER_ID] : null;
  if (!entries) return null;

  const nowSec = nowMs / 1000;
  for (const raw of entries) {
    if (!isObj(raw)) continue;
    const accessToken = nonEmptyStr(raw.access_token);
    if (!accessToken) continue;
    const resetAt = parseTimestampSeconds(raw.last_error_reset_at);
    if (resetAt !== null && resetAt > nowSec) continue;
    const baseUrl = nonEmptyStr(raw.base_url) ?? undefined;
    return { accessToken, baseUrl };
  }
  return null;
}

/** Longest `auth.json` read: a real one is a few kilobytes. */
const AUTH_STORE_MAX_BYTES = 1024 * 1024;

function notPlainFile(): ModelTransportError {
  return new ModelTransportError({
    message: 'The ChatGPT sign-in file here isn’t a plain file. Sign in again under Settings → AI accounts.',
    code: 'logged_out',
    statusCode: 401,
    retryable: false,
    credentialState: 'auth_revoked',
  });
}

/** A plain file's text, never through a link (non-blocking, so a FIFO planted there can't hang the reader). */
async function readPlainFile(path: string): Promise<string> {
  let fh: Awaited<ReturnType<typeof open>>;
  try {
    fh = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ELOOP') throw notPlainFile();
    throw err;
  }
  try {
    const info = await fh.stat();
    if (!info.isFile() || info.nlink !== 1 || info.size > AUTH_STORE_MAX_BYTES) throw notPlainFile();
    return await fh.readFile('utf8');
  } finally {
    await fh.close().catch(() => undefined);
  }
}

/**
 * The profile's `auth.json`, or null when there is none. `noFollow` refuses a link or a file with a second name there
 * (a reader outside the sandbox, on a profile a turn can write).
 */
export async function readAuthStore(
  profileDir: string,
  options: { noFollow?: boolean } = {},
): Promise<Record<string, unknown> | null> {
  const authPath = join(profileDir, AUTH_STORE_FILE);
  let text: string;
  try {
    text = options.noFollow ? await readPlainFile(authPath) : await readFile(authPath, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
  const clean = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const parsed: unknown = JSON.parse(clean);
  return isObj(parsed) ? parsed : null;
}

/** Atomically persists `auth.json` with 0600 permissions and directory fsync. */
export async function writeAuthStore(profileDir: string, store: Record<string, unknown>): Promise<void> {
  const authPath = join(profileDir, AUTH_STORE_FILE);
  const tmpPath = join(profileDir, `.auth.json.digger-${process.pid}-${randomBytes(6).toString('hex')}`);
  const payload = `${JSON.stringify(store, null, 2)}\n`;

  const fh = await open(tmpPath, 'wx', 0o600);
  try {
    await fh.writeFile(payload, 'utf8');
    // On the open file, not its name: nothing swapped in under that name meanwhile gets the mode.
    await fh.chmod(0o600);
    await fh.sync();
  } catch (err) {
    await fh.close().catch(() => undefined);
    await unlink(tmpPath).catch(() => undefined);
    throw err;
  }
  await fh.close();
  await rename(tmpPath, authPath);

  // Best-effort directory fsync matching Hermes and codex_auth.py.
  try {
    const dirFh = await open(profileDir, 'r');
    try {
      await dirFh.sync();
    } finally {
      await dirFh.close();
    }
  } catch {
    // Non-fatal on filesystems that reject fsync on directories.
  }
}

/** Mirrors a singleton refresh into Hermes's `device_code` / matching alias pool entries. */
function syncCodexPoolEntries(
  store: Record<string, unknown>,
  updated: { accessToken: string; refreshToken: string; lastRefresh: string },
  previousAccessToken: string | null,
): void {
  const pool = isObj(store.credential_pool) ? store.credential_pool : null;
  const entries = pool && Array.isArray(pool[CODEX_PROVIDER_ID]) ? pool[CODEX_PROVIDER_ID] : null;
  if (!entries) return;

  for (const entry of entries) {
    if (!isObj(entry)) continue;
    const source = entry.source;
    const isAlias =
      source === 'manual:device_code' &&
      Boolean(previousAccessToken && entry.access_token === previousAccessToken);
    if (source !== 'device_code' && !isAlias) continue;
    entry.access_token = updated.accessToken;
    entry.refresh_token = updated.refreshToken;
    entry.last_refresh = updated.lastRefresh;
    delete entry.last_status;
    delete entry.last_error_code;
    delete entry.last_error_reason;
    delete entry.last_error_message;
    delete entry.last_error_reset_at;
  }
}

export class ChatGptAuthStore {
  readonly #options: ChatGptAuthStoreOptions;
  readonly #tokenUrl: string;
  readonly #clientId: string;
  readonly #skewSeconds: number;
  readonly #lockWaitMs: number;
  readonly #refreshTimeoutMs: number;
  readonly #userAgent: string;

  constructor(options: ChatGptAuthStoreOptions) {
    this.#options = options;
    this.#tokenUrl = options.tokenUrl ?? CODEX_OAUTH_TOKEN_URL;
    this.#clientId = options.clientId ?? CODEX_OAUTH_CLIENT_ID;
    this.#skewSeconds = options.refreshSkewSeconds ?? CODEX_REFRESH_SKEW_SECONDS;
    this.#lockWaitMs = options.lockWaitMs ?? DEFAULT_AUTH_LOCK_WAIT_MS;
    this.#refreshTimeoutMs = options.refreshTimeoutMs ?? DEFAULT_REFRESH_TIMEOUT_MS;
    this.#userAgent = options.userAgent ?? 'Whombat/0.2.0';
  }

  #nowMs(): number {
    return this.#options.now ? this.#options.now() : Date.now();
  }

  /**
   * Resolves a usable ChatGPT access token from Hermes's `auth.json`.
   *
   * - Fast path: if the stored access token is valid (not expiring and `forceRefresh` is false),
   *   returns it immediately without taking `auth.lock`.
   * - Refresh path: acquires `<profileDir>/auth.lock`, re-reads `auth.json` fresh from disk, and
   *   adopts any rotated/fresher token Hermes already wrote without calling the OAuth endpoint.
   *   Only if still needed does it POST to the token endpoint and atomically write the rotated pair.
   */
  async resolve(
    options: { forceRefresh?: boolean; failedAccessToken?: string; signal?: AbortSignal } = {},
  ): Promise<ResolvedChatGptCredential> {
    const nowMs = this.#nowMs();
    const store = await readAuthStore(this.#options.profileDir, { noFollow: this.#options.noFollow });

    if (!store) {
      throw new ModelTransportError({
        message: 'No Codex credentials stored. Sign in again under Settings → AI accounts.',
        code: 'logged_out',
        statusCode: 401,
        retryable: false,
        credentialState: 'auth_revoked',
      });
    }

    const singleton = extractSingleton(store);
    if (!singleton) {
      const poolEntry = extractPoolFallback(store, nowMs);
      if (poolEntry) {
        return {
          accessToken: poolEntry.accessToken,
          refreshable: false,
          source: 'pool',
          baseUrl: poolEntry.baseUrl,
          lastRefresh: null,
          refreshed: false,
          adoptedFromDisk: false,
        };
      }
      throw new ModelTransportError({
        message: 'No Codex credentials stored. Sign in again under Settings → AI accounts.',
        code: 'logged_out',
        statusCode: 401,
        retryable: false,
        credentialState: 'auth_revoked',
      });
    }

    const expiring = isAccessTokenExpiring(singleton.accessToken, this.#skewSeconds, nowMs);
    if (!options.forceRefresh && !expiring) {
      return {
        accessToken: singleton.accessToken,
        refreshable: Boolean(singleton.refreshToken),
        source: 'singleton',
        lastRefresh: singleton.lastRefresh,
        refreshed: false,
        adoptedFromDisk: false,
      };
    }

    // If a reactive 401 happened on `failedAccessToken` and `auth.json` already holds a newer
    // non-expiring access token written by Hermes, adopt it immediately without taking the lock.
    if (options.failedAccessToken && singleton.accessToken !== options.failedAccessToken && !expiring) {
      return {
        accessToken: singleton.accessToken,
        refreshable: Boolean(singleton.refreshToken),
        source: 'singleton',
        lastRefresh: singleton.lastRefresh,
        refreshed: false,
        adoptedFromDisk: true,
      };
    }

    const observedAccessToken = options.failedAccessToken ?? singleton.accessToken;
    const observedRefreshToken = singleton.refreshToken;
    const observedLastRefresh = singleton.lastRefresh;

    try {
      return await withAuthStoreLock(
        this.#options.profileDir,
        async () => {
          const lockedNowMs = this.#nowMs();
          const freshStore = await readAuthStore(this.#options.profileDir, {
            noFollow: this.#options.noFollow,
          });
          if (!freshStore) {
            throw new ModelTransportError({
              message: 'No Codex credentials stored. Sign in again under Settings → AI accounts.',
              code: 'logged_out',
              statusCode: 401,
              retryable: false,
              credentialState: 'auth_revoked',
            });
          }

          const disk = extractSingleton(freshStore);
          if (!disk) {
            const poolEntry = extractPoolFallback(freshStore, lockedNowMs);
            if (poolEntry) {
              return {
                accessToken: poolEntry.accessToken,
                refreshable: false,
                source: 'pool',
                baseUrl: poolEntry.baseUrl,
                lastRefresh: null,
                refreshed: false,
                adoptedFromDisk: true,
              };
            }
            throw new ModelTransportError({
              message: 'No Codex credentials stored. Sign in again under Settings → AI accounts.',
              code: 'logged_out',
              statusCode: 401,
              retryable: false,
              credentialState: 'auth_revoked',
            });
          }

          // Never refresh a token that Hermes (or a concurrent call) just refreshed while we waited.
          const diskExpiring = isAccessTokenExpiring(disk.accessToken, this.#skewSeconds, lockedNowMs);
          const peerRotatedRefresh =
            Boolean(disk.refreshToken) &&
            Boolean(observedRefreshToken) &&
            disk.refreshToken !== observedRefreshToken;
          const peerWroteFreshAccess =
            disk.accessToken !== observedAccessToken &&
            (!diskExpiring || (disk.lastRefresh !== null && disk.lastRefresh !== observedLastRefresh));

          if (peerRotatedRefresh || peerWroteFreshAccess || (!options.forceRefresh && !diskExpiring)) {
            return {
              accessToken: disk.accessToken,
              refreshable: Boolean(disk.refreshToken),
              source: 'singleton',
              lastRefresh: disk.lastRefresh,
              refreshed: false,
              adoptedFromDisk: true,
            };
          }

          if (!disk.refreshToken) {
            throw new ModelTransportError({
              message: 'Codex token refresh failed: missing refresh token. Sign in again.',
              code: 'authentication_failed',
              statusCode: 401,
              retryable: false,
              credentialState: 'auth_revoked',
            });
          }

          // Stop may still end the turn here: nothing has been sent, so the sign-in is as it was.
          if (options.signal?.aborted) {
            throw new ModelTransportError({
              message: 'ChatGPT token refresh cancelled',
              code: 'cancelled',
              retryable: false,
            });
          }
          // From here Stop doesn't cut the refresh short: OpenAI may rotate the single-use refresh token as soon as it
          // gets the request, so the new pair has to be written before the lock is let go, or the person is signed
          // out. Only the refresh's own timeout ends it.
          const refreshed = await this.#postRefresh(disk.refreshToken);
          const nowIso = new Date(this.#nowMs()).toISOString().replace(/\.\d{3}Z$/, 'Z');
          const providers = isObj(freshStore.providers) ? { ...freshStore.providers } : {};
          const prevState = isObj(providers[CODEX_PROVIDER_ID]) ? { ...providers[CODEX_PROVIDER_ID] } : {};
          const prevTokens = isObj(prevState.tokens) ? { ...prevState.tokens } : {};

          const nextTokens = {
            ...prevTokens,
            access_token: refreshed.accessToken,
            refresh_token: refreshed.refreshToken,
          };
          providers[CODEX_PROVIDER_ID] = {
            ...prevState,
            auth_mode: 'chatgpt',
            last_refresh: nowIso,
            tokens: nextTokens,
          };

          const updatedStore: Record<string, unknown> = {
            ...freshStore,
            version: AUTH_STORE_VERSION,
            updated_at: nowIso,
            providers,
          };
          syncCodexPoolEntries(
            updatedStore,
            { accessToken: refreshed.accessToken, refreshToken: refreshed.refreshToken, lastRefresh: nowIso },
            disk.accessToken,
          );
          await writeAuthStore(this.#options.profileDir, updatedStore);

          return {
            accessToken: refreshed.accessToken,
            refreshable: true,
            source: 'singleton',
            lastRefresh: nowIso,
            refreshed: true,
            adoptedFromDisk: false,
          };
        },
        {
          waitMs: this.#lockWaitMs,
          signal: options.signal,
          flockBin: this.#options.flockBin,
        },
      );
    } catch (err) {
      if (err instanceof ModelTransportError) throw err;
      if (err instanceof AuthLockError) {
        if (err.code === 'cancelled') {
          throw new ModelTransportError({
            message: 'ChatGPT token refresh cancelled',
            code: 'cancelled',
            retryable: false,
          });
        }
        throw new ModelTransportError({
          message: err.message,
          code: err.code === 'busy' ? 'timeout' : 'native_error',
          retryable: err.code === 'busy',
        });
      }
      throw err;
    }
  }

  async #postRefresh(refreshToken: string): Promise<{ accessToken: string; refreshToken: string }> {
    const abort = createRequestAbort(undefined, this.#refreshTimeoutMs);
    try {
      const fetchImpl = this.#options.fetch ?? globalThis.fetch;
      const body = new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: refreshToken,
        client_id: this.#clientId,
      });

      const response = await fetchImpl(this.#tokenUrl, {
        method: 'POST',
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          accept: 'application/json',
          'user-agent': this.#userAgent,
        },
        body: body.toString(),
        signal: abort.signal,
      });

      if (response.status === 429) {
        const bodyText = await response.text().catch(() => '');
        throw new ModelTransportError(
          classifyRouteHttpError({
            providerLabel: 'ChatGPT',
            routeKind: 'chatgpt-subscription',
            status: 429,
            headers: response.headers,
            bodyText: bodyText || 'ChatGPT token refresh rate limited',
            nowMs: this.#nowMs(),
          }),
        );
      }

      if (!response.ok) {
        const bodyText = await response.text().catch(() => '');
        let detail = bodyText.trim();
        try {
          const parsed = JSON.parse(bodyText) as {
            error_description?: string;
            error?: string | { message?: string };
          };
          if (typeof parsed.error_description === 'string' && parsed.error_description.trim()) {
            detail = parsed.error_description.trim();
          } else if (typeof parsed.error === 'string' && parsed.error.trim()) {
            detail = parsed.error.trim();
          } else if (isObj(parsed.error) && typeof parsed.error.message === 'string') {
            detail = parsed.error.message.trim();
          }
        } catch {
          // Keep raw text.
        }
        const transient = response.status >= 500;
        throw new ModelTransportError({
          message: transient
            ? `ChatGPT token refresh server error (${response.status}): ${detail || 'unavailable'}`
            : `Codex token refresh failed (${response.status}): ${detail || 'invalid_grant'}. Sign in again.`,
          code: transient ? 'server_error' : 'authentication_failed',
          statusCode: response.status,
          retryable: transient,
          credentialState: transient ? 'outage' : 'auth_revoked',
          credentialUntil: null,
        });
      }

      let payload: unknown;
      try {
        payload = await response.json();
      } catch {
        throw new ModelTransportError({
          message: 'Codex token refresh returned invalid JSON.',
          code: 'upstream_incomplete',
          statusCode: response.status,
          retryable: true,
          credentialState: 'outage',
        });
      }

      const accessToken = isObj(payload) ? nonEmptyStr(payload.access_token) : null;
      if (!accessToken) {
        throw new ModelTransportError({
          message: 'Codex token refresh response was missing access_token. Sign in again.',
          code: 'authentication_failed',
          statusCode: response.status,
          retryable: false,
          credentialState: 'auth_revoked',
        });
      }
      const nextRefresh = (isObj(payload) ? nonEmptyStr(payload.refresh_token) : null) ?? refreshToken;
      return { accessToken, refreshToken: nextRefresh };
    } catch (err) {
      if (err instanceof ModelTransportError) throw err;
      if (abort.isTimedOut()) {
        throw new ModelTransportError({
          message: 'ChatGPT token refresh timed out',
          code: 'timeout',
          retryable: true,
        });
      }
      throw new ModelTransportError({
        message: `ChatGPT token refresh connection error: ${err instanceof Error ? err.message : String(err)}`,
        code: 'upstream_incomplete',
        retryable: true,
        credentialState: 'outage',
      });
    } finally {
      abort.cleanup();
    }
  }
}
