/**
 * Whombat's own ChatGPT steps, for a Whombat without Hermes: the plugin's steps (`whombat_hermes.codex_auth`) done in
 * the runner's own process, answering with the same JSON. OpenAI's device-code login and a pasted access token are kept
 * in the same `auth.json`, in the form Hermes writes it, under the same `auth.lock`: Digger's turns read it, a Hermes
 * installed later reads it, and a profile from a Whombat with Hermes (or its backup) works here unchanged.
 *
 * Nothing here prints a token. Every file in a profile is opened without following a link and must have one name: the
 * profile is a folder a turn can write.
 */
import { randomBytes } from 'node:crypto';
import { lstat, open, realpath, rename, unlink } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import {
  AUTH_STORE_FILE,
  AUTH_STORE_VERSION,
  AuthLockError,
  ChatGptAuthStore,
  type ChatGptAuthStoreOptions,
  CODEX_OAUTH_CLIENT_ID,
  CODEX_OAUTH_TOKEN_URL,
  CODEX_PROVIDER_ID,
  DEFAULT_CODEX_BASE_URL,
  decodeJwtClaims,
  extractCodexAccountHeaders,
  ModelTransportError,
  readAuthStore,
  withAuthStoreLock,
  writeAuthStore,
} from '@whombat/digger/chatgpt-auth';

/** OpenAI's device-code issuer, as Hermes's login uses it. */
export const CHATGPT_ISSUER = 'https://auth.openai.com';
/** How long the person has to enter the code (Hermes polls this long). */
const CODE_MINUTES = 15;
/** How long `install`, `remove` and `lend` wait for the store's lock. */
const LOCK_WAIT_MS = 30_000;
/** `lend`'s refresh window, clamped: at least ten minutes left, at most a day asked for. */
const LEND_MIN_S = 600;
const LEND_MAX_S = 86_400;
/** A lent token must still have this long when it is handed over. */
const LEND_LEFT_S = 60;
/** One request to OpenAI. */
const REQUEST_TIMEOUT_MS = 15_000;
/** An answer from OpenAI's sign-in endpoints is a few hundred bytes. */
const BODY_MAX_BYTES = 1024 * 1024;
/** Polling survives this many network blips in a row. */
const POLL_BLIPS_MAX = 6;
const TOKEN_MAX = 16_384;

/** ChatGPT's models as Hermes 1.0.2 lists them (its `models` step): what a Whombat without Hermes offers. */
const MODEL_EFFORTS = ['none', 'low', 'medium', 'high', 'xhigh', 'max'] as const;
const MODELS: readonly { id: string; isDefault?: true }[] = [
  { id: 'gpt-6-sol', isDefault: true },
  { id: 'gpt-6-luna' },
  { id: 'gpt-5.6-sol' },
  { id: 'gpt-5.6-terra' },
  { id: 'gpt-5.6-luna' },
];

export interface ChatgptOwnOptions {
  /** OpenAI's sign-in host (default `https://auth.openai.com`). */
  issuer?: string;
  /** OpenAI's token endpoint (default `https://auth.openai.com/oauth/token`). */
  tokenUrl?: string;
  fetch?: typeof globalThis.fetch;
  /** util-linux `flock`, which takes the store's lock (default the one on `PATH`). */
  flockBin?: string;
  /** Milliseconds since the epoch (tests). */
  now?: () => number;
  /** Waits between polls and retries (tests make them instant). */
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
}

/** What one run of a step is given: the same as the plugin's process gets. */
export interface OwnStepRun {
  /** The step's `HERMES_HOME`: a staging home, or the person's profile. */
  home: string;
  stdin?: string;
  timeoutMs: number;
  signal?: AbortSignal;
  /** Each answer as it comes (the login's code arrives before the step ends). */
  onAnswer?: (answer: Record<string, unknown>) => void;
}

export interface OwnStepResult {
  code: number;
  answers: Record<string, unknown>[];
  failure: 'timeout' | 'cancelled' | null;
  /** What went wrong, for the log (never a token). */
  stderr: string;
}

class StepError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

/** A device login that ended without a login, with Hermes's own code for why. */
class LoginError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

/** The network failed (not an answer from OpenAI): worth trying again. */
class TransportError extends Error {}

interface Run {
  o: ChatgptOwnOptions;
  home: string;
  stdin: string;
  signal: AbortSignal;
  emit: (answer: Record<string, unknown>) => void;
}

function isObj(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

const nowMs = (r: Run) => r.o.now?.() ?? Date.now();

/** `2026-12-12T10:00:00Z`: Hermes's own stamp, to the second. */
const stampOf = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');

function wait(r: Run, ms: number): Promise<void> {
  return r.o.sleep ? r.o.sleep(ms, r.signal) : delay(ms, undefined, { signal: r.signal });
}

function parseJson(body: string): Record<string, unknown> {
  const value: unknown = JSON.parse(body);
  if (!isObj(value)) throw new Error('The answer isn’t a JSON object.');
  return value;
}

/** The step's input (`{}` when there is none). */
function input(r: Run): Record<string, unknown> {
  if (!r.stdin.trim()) return {};
  try {
    const value: unknown = JSON.parse(r.stdin);
    return isObj(value) ? value : {};
  } catch {
    throw new StepError('invalid', 'The input isn’t JSON.');
  }
}

/* OpenAI's endpoints ------------------------------------------------------------------------------------------- */

interface Reply {
  status: number;
  headers: Headers;
  body: string;
}

async function readCapped(res: Response): Promise<string> {
  if (!res.body) return '';
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > BODY_MAX_BYTES) {
      await reader.cancel().catch(() => {});
      throw new Error('OpenAI’s answer was larger than a sign-in answer can be.');
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** One request, 15 s at most, redirects not followed. A network failure is a `TransportError`. */
async function request(r: Run, url: string, init: RequestInit): Promise<Reply> {
  const signal = AbortSignal.any([r.signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]);
  let res: Response;
  try {
    res = await (r.o.fetch ?? globalThis.fetch)(url, { ...init, redirect: 'manual', signal });
  } catch (err) {
    if (r.signal.aborted) throw err;
    throw new TransportError(errorText(err), { cause: err });
  }
  try {
    return { status: res.status, headers: res.headers, body: await readCapped(res) };
  } catch (err) {
    if (r.signal.aborted) throw err;
    throw new TransportError(errorText(err), { cause: err });
  }
}

/** A sign-in request: a network blip is tried twice more (the person may already have entered the code). */
async function loginPost(
  r: Run,
  url: string,
  init: RequestInit,
  failure: readonly [what: string, code: string],
): Promise<Reply> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await request(r, url, { ...init, method: 'POST' });
    } catch (err) {
      if (r.signal.aborted) throw err;
      if (!(err instanceof TransportError) || attempt === 3)
        throw new LoginError(failure[1], `${failure[0]}: ${errorText(err)}`);
      await wait(r, attempt * 1000);
    }
  }
}

/** `Retry-After` in seconds (a number or an HTTP date); null without one. */
function retryAfterSeconds(headers: Headers, now: number): number | null {
  const raw = headers.get('retry-after')?.trim();
  if (!raw) return null;
  if (/^\d+$/.test(raw)) return Number(raw);
  const at = Date.parse(raw);
  return Number.isNaN(at) ? null : Math.max(0, Math.ceil((at - now) / 1000));
}

interface DeviceCode {
  userCode: string;
  deviceAuthId: string;
  intervalS: number;
}

/** OpenAI's one-time code, retried (2, 4, 8 s, or as OpenAI says) while OpenAI is busy. */
async function requestDeviceCode(r: Run, issuer: string, clientId: string): Promise<DeviceCode> {
  const attempts = 4;
  let reply!: Reply;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    reply = await loginPost(
      r,
      `${issuer}/api/accounts/deviceauth/usercode`,
      { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ client_id: clientId }) },
      ['Failed to request device code', 'device_code_request_failed'],
    );
    if (reply.status !== 429) break;
    if (attempt < attempts) {
      const after = retryAfterSeconds(reply.headers, nowMs(r));
      await wait(r, Math.max(1, Math.min(after ?? 2 ** attempt, 60)) * 1000);
    }
  }
  if (reply.status === 429)
    throw new LoginError('codex_rate_limited', 'OpenAI is rate-limiting sign-in requests (HTTP 429).');
  if (reply.status !== 200)
    throw new LoginError('device_code_request_error', `Device code request returned status ${reply.status}.`);
  let data: Record<string, unknown>;
  try {
    data = parseJson(reply.body);
  } catch {
    throw new LoginError('device_code_incomplete', 'Device code response isn’t JSON.');
  }
  const userCode = text(data.user_code);
  const deviceAuthId = text(data.device_auth_id);
  if (!userCode || !deviceAuthId)
    throw new LoginError('device_code_incomplete', 'Device code response missing required fields.');
  const interval = Number.parseInt(String(data.interval ?? '5'), 10);
  return { userCode, deviceAuthId, intervalS: Math.max(3, Number.isFinite(interval) ? interval : 5) };
}

/** Waits for the person to enter the code (403 and 404 mean not yet), for 15 minutes at most. */
async function pollAuthorization(
  r: Run,
  issuer: string,
  device: DeviceCode,
): Promise<Record<string, unknown>> {
  const started = nowMs(r);
  let blips = 0;
  while (nowMs(r) - started < CODE_MINUTES * 60_000) {
    await wait(r, device.intervalS * 1000);
    let reply: Reply;
    try {
      reply = await request(r, `${issuer}/api/accounts/deviceauth/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ device_auth_id: device.deviceAuthId, user_code: device.userCode }),
      });
    } catch (err) {
      if (r.signal.aborted) throw err;
      if (!(err instanceof TransportError))
        throw new LoginError(
          'device_code_poll_error',
          `Device auth polling request failed: ${errorText(err)}`,
        );
      blips += 1;
      if (blips >= POLL_BLIPS_MAX)
        throw new LoginError(
          'device_code_poll_error',
          `Device auth polling request failed after ${blips} consecutive transport errors: ${errorText(err)}`,
        );
      continue;
    }
    blips = 0;
    if (reply.status === 200) {
      try {
        return parseJson(reply.body);
      } catch {
        throw new LoginError('device_code_poll_error', 'Device auth polling answer isn’t JSON.');
      }
    }
    if (reply.status !== 403 && reply.status !== 404)
      throw new LoginError('device_code_poll_error', `Device auth polling returned status ${reply.status}.`);
  }
  throw new LoginError('device_code_timeout', `Login timed out after ${CODE_MINUTES} minutes.`);
}

/** The approved code for the tokens. */
async function exchangeCode(
  r: Run,
  issuer: string,
  clientId: string,
  approved: Record<string, unknown>,
): Promise<{ access: string; refresh: string }> {
  const code = text(approved.authorization_code);
  const verifier = text(approved.code_verifier);
  if (!code || !verifier)
    throw new LoginError(
      'device_code_incomplete_exchange',
      'Device auth response missing authorization_code or code_verifier.',
    );
  const reply = await loginPost(
    r,
    r.o.tokenUrl ?? CODEX_OAUTH_TOKEN_URL,
    {
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        redirect_uri: `${issuer}/deviceauth/callback`,
        client_id: clientId,
        code_verifier: verifier,
      }).toString(),
    },
    ['Token exchange failed', 'token_exchange_failed'],
  );
  if (reply.status === 429)
    throw new LoginError(
      'codex_rate_limited',
      'OpenAI is rate-limiting sign-in requests during token exchange.',
    );
  if (reply.status !== 200)
    throw new LoginError('token_exchange_error', `Token exchange returned status ${reply.status}.`);
  let tokens: Record<string, unknown>;
  try {
    tokens = parseJson(reply.body);
  } catch {
    throw new LoginError('token_exchange_error', 'Token exchange answer isn’t JSON.');
  }
  const access = text(tokens.access_token);
  if (!access)
    throw new LoginError('token_exchange_no_access_token', 'Token exchange did not return an access_token.');
  return { access, refresh: text(tokens.refresh_token) };
}

/** Why a device login ended without a login, as the plugin says it (`login_failure`). */
export function chatgptOwnLoginFailure(err: unknown): { reason: string; detail: string } {
  const code = err instanceof LoginError ? err.code : '';
  const detail = errorText(err).slice(0, 300);
  if (code === 'device_code_timeout') return { reason: 'expired', detail };
  if (
    code === 'device_code_request_failed' ||
    code === 'token_exchange_failed' ||
    (code === 'device_code_poll_error' && /transport/i.test(detail))
  )
    return { reason: 'network', detail };
  // The usercode endpoint refuses device-code sign-in for this account or workspace.
  if (code === 'device_code_request_error' && detail.includes('404')) return { reason: 'disabled', detail };
  if (code === 'codex_rate_limited') return { reason: 'busy', detail };
  return { reason: 'failed', detail };
}

/* The store --------------------------------------------------------------------------------------------------- */

/** A regular file with one name (never a link). */
async function plainFile(path: string): Promise<boolean> {
  const info = await lstat(path).catch(() => null);
  return Boolean(info?.isFile() && info.nlink === 1);
}

async function syncDir(dir: string): Promise<void> {
  try {
    const fh = await open(dir, 'r');
    try {
      await fh.sync();
    } finally {
      await fh.close();
    }
  } catch {
    // Some file systems refuse fsync on a folder; the rename stands.
  }
}

/** Runs `body` under the store's lock in `home` (the lock Hermes and Digger take). */
async function locked<T>(r: Run, home: string, body: () => Promise<T>): Promise<T> {
  try {
    return await withAuthStoreLock(home, body, {
      waitMs: LOCK_WAIT_MS,
      signal: r.signal,
      ...(r.o.flockBin ? { flockBin: r.o.flockBin } : {}),
    });
  } catch (err) {
    if (err instanceof AuthLockError && err.code === 'busy')
      throw new StepError('busy', 'The sign-in file was kept busy; try again.');
    throw err;
  }
}

/** A ChatGPT login Hermes's read-only resolution would find: the device login's pair, or a usable access token. */
function signedIn(store: Record<string, unknown> | null, now: number): boolean {
  if (!store) return false;
  const providers = isObj(store.providers) ? store.providers : {};
  const state = isObj(providers[CODEX_PROVIDER_ID]) ? providers[CODEX_PROVIDER_ID] : null;
  const tokens = state && isObj(state.tokens) ? state.tokens : null;
  if (tokens && text(tokens.access_token) && text(tokens.refresh_token)) return true;
  const pool = isObj(store.credential_pool) ? store.credential_pool : {};
  const entries = Array.isArray(pool[CODEX_PROVIDER_ID]) ? pool[CODEX_PROVIDER_ID] : [];
  return entries.some((entry: unknown) => {
    if (!isObj(entry) || !text(entry.access_token)) return false;
    const reset = typeof entry.last_error_reset_at === 'number' ? entry.last_error_reset_at : null;
    return reset === null || reset * 1000 <= now;
  });
}

async function storeOf(home: string): Promise<Record<string, unknown> | null> {
  return readAuthStore(home, { noFollow: true }).catch(() => null);
}

/** An access token alone as one of the store's own pool entries (what `hermes auth add` writes). */
function poolEntry(token: string, label: string, baseUrl: string): Record<string, unknown> {
  return {
    id: randomBytes(3).toString('hex'),
    label,
    auth_type: 'api_key',
    priority: 0,
    source: 'manual',
    access_token: token,
    last_status: null,
    last_status_at: null,
    last_error_code: null,
    last_error_reason: null,
    last_error_message: null,
    last_error_reset_at: null,
    base_url: baseUrl,
    request_count: 0,
  };
}

function authStore(r: Run, home: string, extra: Partial<ChatGptAuthStoreOptions> = {}): ChatGptAuthStore {
  return new ChatGptAuthStore({
    profileDir: home,
    noFollow: true,
    lockWaitMs: LOCK_WAIT_MS,
    ...(r.o.fetch ? { fetch: r.o.fetch } : {}),
    ...(r.o.tokenUrl ? { tokenUrl: r.o.tokenUrl } : {}),
    ...(r.o.flockBin ? { flockBin: r.o.flockBin } : {}),
    ...(r.o.now ? { now: r.o.now } : {}),
    ...extra,
  });
}

/** The access token's `exp`, in seconds; null when it says none. */
function expiresAtSeconds(token: string): number | null {
  const exp = decodeJwtClaims(token)?.exp;
  return typeof exp === 'number' && Number.isFinite(exp) ? exp : null;
}

/** A failed resolution as the plugin says it: sign in again, or a failure to retry. */
function resolveFailure(err: unknown): StepError {
  if (
    err instanceof ModelTransportError &&
    (err.credentialState === 'auth_revoked' || err.code === 'logged_out')
  )
    return new StepError('not_signed_in', 'The ChatGPT sign-in needs signing in again.');
  const code = err instanceof ModelTransportError ? err.code : 'auth_error';
  return new StepError('failed', `${code}: ${errorText(err)}`.slice(0, 300));
}

/* The steps ---------------------------------------------------------------------------------------------------- */

async function loginStep(r: Run): Promise<number> {
  const issuer = r.o.issuer ?? CHATGPT_ISSUER;
  let device: DeviceCode;
  try {
    device = await requestDeviceCode(r, issuer, CODEX_OAUTH_CLIENT_ID);
  } catch (err) {
    if (r.signal.aborted) throw err;
    r.emit({ event: 'done', ok: false, ...chatgptOwnLoginFailure(err) });
    return 1;
  }
  r.emit({
    event: 'code',
    verificationUri: `${issuer}/codex/device`,
    userCode: device.userCode,
    expiresInMinutes: CODE_MINUTES,
  });
  try {
    const approved = await pollAuthorization(r, issuer, device);
    const tokens = await exchangeCode(r, issuer, CODEX_OAUTH_CLIENT_ID, approved);
    const now = nowMs(r);
    // The form Hermes's `_save_codex_tokens` writes: the device login is the profile's ChatGPT provider.
    await writeAuthStore(r.home, {
      version: AUTH_STORE_VERSION,
      providers: {
        [CODEX_PROVIDER_ID]: {
          tokens: { access_token: tokens.access, refresh_token: tokens.refresh },
          last_refresh: stampOf(now),
          auth_mode: 'chatgpt',
        },
      },
      active_provider: CODEX_PROVIDER_ID,
      updated_at: new Date(now).toISOString(),
    });
  } catch (err) {
    if (r.signal.aborted) throw err;
    r.emit({ event: 'done', ok: false, ...chatgptOwnLoginFailure(err) });
    return 1;
  }
  if (!signedIn(await storeOf(r.home), nowMs(r))) {
    r.emit({ event: 'done', ok: false, reason: 'failed', detail: 'The sign-in wasn’t kept.' });
    return 1;
  }
  r.emit({ event: 'done', ok: true });
  return 0;
}

async function tokenStep(r: Run): Promise<void> {
  const token = r.stdin.trim();
  if (!token || token.length > TOKEN_MAX || /\s/.test(token))
    throw new StepError('invalid', 'That doesn’t look like a Codex access token.');
  await writeAuthStore(r.home, {
    version: AUTH_STORE_VERSION,
    credential_pool: {
      [CODEX_PROVIDER_ID]: [poolEntry(token, 'Codex access token', DEFAULT_CODEX_BASE_URL)],
    },
    updated_at: new Date(nowMs(r)).toISOString(),
  });
  if (!signedIn(await storeOf(r.home), nowMs(r)))
    throw new StepError('failed', 'The access token wasn’t kept.');
  r.emit({ ok: true });
}

async function installStep(r: Run): Promise<void> {
  const from = input(r).from;
  if (typeof from !== 'string' || !isAbsolute(from))
    throw new StepError('invalid', 'Say where the staged sign-in is.');
  const source = join(from, AUTH_STORE_FILE);
  if (!(await plainFile(source))) throw new StepError('not_found', 'There’s no staged sign-in to keep.');
  await locked(r, r.home, async () => {
    // A rename: the file isn't read here, and a link at the target is replaced, never followed.
    await rename(source, join(r.home, AUTH_STORE_FILE));
    await syncDir(r.home);
  });
  r.emit({ ok: true });
}

async function removeStep(r: Run): Promise<void> {
  const target = join(r.home, AUTH_STORE_FILE);
  if (!(await lstat(target).catch(() => null))) {
    r.emit({ ok: true, removed: false });
    return;
  }
  let removed = false;
  await locked(r, r.home, async () => {
    try {
      await unlink(target);
      removed = true;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }
    await syncDir(r.home);
  });
  r.emit({ ok: true, removed });
}

/**
 * The person's access token alone into `to`, the outsiders' profile, for one turn: refreshed first in the person's own
 * store when it has less than `minSeconds` left (Digger's refresh, under the store's lock, the rotated pair written
 * back there). `to` gets one pool entry and no refresh token, so nothing there can refresh or spend the person's
 * rotation.
 */
async function lendStep(r: Run): Promise<void> {
  const payload = input(r);
  const to = payload.to;
  const seconds = payload.minSeconds ?? LEND_MIN_S;
  if (typeof to !== 'string' || !isAbsolute(to) || typeof seconds !== 'number' || !Number.isInteger(seconds))
    throw new StepError('invalid', 'Say which profile the token is lent to, and for how long.');
  const info = await lstat(to).catch(() => null);
  if (!info?.isDirectory()) throw new StepError('invalid', 'The outsiders’ profile isn’t a folder.');
  if ((await realpath(to)) === (await realpath(r.home).catch(() => r.home)))
    throw new StepError('invalid', 'A token is lent to another profile, never the person’s own.');
  const window = Math.max(LEND_MIN_S, Math.min(LEND_MAX_S, seconds));
  let accessToken: string;
  let baseUrl: string;
  try {
    const creds = await authStore(r, r.home, { refreshSkewSeconds: window }).resolve({ signal: r.signal });
    accessToken = creds.accessToken.trim();
    baseUrl = creds.baseUrl ?? DEFAULT_CODEX_BASE_URL;
  } catch (err) {
    if (r.signal.aborted) throw err;
    throw resolveFailure(err);
  }
  if (!accessToken) throw new StepError('not_signed_in', 'There’s no ChatGPT sign-in here.');
  const exp = expiresAtSeconds(accessToken);
  if (exp !== null && exp - nowMs(r) / 1000 < LEND_LEFT_S)
    throw new StepError(
      'expired',
      'The ChatGPT sign-in’s access token has run out and couldn’t be refreshed.',
    );
  const entry = poolEntry(accessToken, 'Lent for one turn', baseUrl);
  await locked(r, to, () =>
    // The whole store: nothing of an earlier turn's, and no device login to refresh.
    writeAuthStore(to, {
      credential_pool: { [CODEX_PROVIDER_ID]: [entry] },
      version: AUTH_STORE_VERSION,
      updated_at: new Date(nowMs(r)).toISOString(),
    }),
  );
  r.emit({ ok: true, expiresAt: exp !== null ? stampOf(exp * 1000) : null });
}

/** Where ChatGPT's usage is read for a backend URL (the Codex CLI's split: `/wham/usage` or `/api/codex/usage`). */
export function chatgptUsageUrl(baseUrl: string | undefined): string {
  const normalized = (baseUrl?.trim().replace(/\/+$/, '') || DEFAULT_CODEX_BASE_URL).replace(/\/codex$/, '');
  return `${normalized}${normalized.includes('/backend-api') ? '/wham' : '/api/codex'}/usage`;
}

function resetIso(value: unknown): string | null {
  if (typeof value === 'number' && Number.isFinite(value)) return new Date(value * 1000).toISOString();
  if (typeof value !== 'string' || !value.trim()) return null;
  const raw = value.trim();
  const at = Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(raw) ? raw : `${raw}Z`);
  return Number.isNaN(at) ? null : new Date(at).toISOString();
}

/** ChatGPT's usage answer as the plugin's `usage` step says it: each window's share, length and reset, the plan. */
export function chatgptOwnUsageAnswer(raw: Record<string, unknown>): Record<string, unknown> {
  const rate = isObj(raw.rate_limit) ? raw.rate_limit : {};
  const windows: Record<string, unknown>[] = [];
  for (const key of ['primary_window', 'secondary_window']) {
    const window = rate[key];
    if (!isObj(window)) continue;
    const used = window.used_percent;
    const seconds = window.limit_window_seconds;
    windows.push({
      usedPercent: typeof used === 'number' && Number.isFinite(used) ? used : null,
      windowMinutes: typeof seconds === 'number' && seconds > 0 ? Math.round(seconds / 60) : null,
      resetsAt: resetIso(window.reset_at),
    });
  }
  const plan = raw.plan_type;
  return {
    plan: typeof plan === 'string' && plan && plan !== 'unknown' ? plan : null,
    windows,
    limited: rate.limit_reached === true || rate.allowed === false,
  };
}

async function usageStep(r: Run): Promise<void> {
  const store = await storeOf(r.home);
  if (!signedIn(store, nowMs(r))) throw new StepError('not_signed_in', 'There’s no ChatGPT sign-in here.');
  const auth = authStore(r, r.home);
  const providers = store && isObj(store.providers) ? store.providers : {};
  const state = isObj(providers[CODEX_PROVIDER_ID]) ? providers[CODEX_PROVIDER_ID] : {};
  // The store's own account id wins over the token's claim (Hermes's usage read).
  const accountId = isObj(state.tokens) ? text(state.tokens.account_id) : '';
  const read = async (forceRefresh: boolean, failed?: string) => {
    let creds: Awaited<ReturnType<ChatGptAuthStore['resolve']>>;
    try {
      creds = await auth.resolve({
        signal: r.signal,
        ...(forceRefresh ? { forceRefresh, ...(failed ? { failedAccessToken: failed } : {}) } : {}),
      });
    } catch (err) {
      if (r.signal.aborted) throw err;
      throw resolveFailure(err);
    }
    const reply = await request(r, chatgptUsageUrl(creds.baseUrl), {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${creds.accessToken}`,
        Accept: 'application/json',
        'User-Agent': 'codex-cli',
        ...extractCodexAccountHeaders(creds.accessToken),
        ...(accountId ? { 'ChatGPT-Account-ID': accountId } : {}),
      },
    }).catch((err: unknown) => {
      if (r.signal.aborted) throw err;
      throw new StepError('failed', `The usage read failed: ${errorText(err)}`.slice(0, 300));
    });
    return { reply, token: creds.accessToken };
  };
  let { reply, token } = await read(false);
  // A token OpenAI no longer takes: refreshed once, as Hermes's usage read does.
  if (reply.status === 401) ({ reply, token } = await read(true, token));
  if (reply.status < 200 || reply.status >= 300)
    throw new StepError('failed', `The usage read returned status ${reply.status}.`);
  let raw: Record<string, unknown>;
  try {
    raw = parseJson(reply.body);
  } catch {
    throw new StepError('failed', 'The usage answer isn’t JSON.');
  }
  r.emit(chatgptOwnUsageAnswer(raw));
}

/** The `models` step's answer: Hermes 1.0.2's ChatGPT models. */
export function chatgptOwnModelsAnswer(): { models: Record<string, unknown>[] } {
  return {
    models: MODELS.map((m) => ({
      id: m.id,
      efforts: [...MODEL_EFFORTS],
      isDefault: m.isDefault === true,
      fast: true,
    })),
  };
}

/** The login says its own exit code; the others end 0 unless they throw. */
const STEPS: Record<string, (r: Run) => Promise<unknown>> = {
  login: loginStep,
  token: tokenStep,
  install: installStep,
  remove: removeStep,
  lend: lendStep,
  status: async (r) => {
    r.emit({ signedIn: signedIn(await storeOf(r.home), nowMs(r)) });
  },
  usage: usageStep,
  models: async (r) => {
    r.emit(chatgptOwnModelsAnswer());
  },
};

/** Runs one step in this process, as the plugin's would run: its answers, its exit code, why it was stopped. */
export async function runOwnChatgptStep(
  options: ChatgptOwnOptions,
  op: string,
  run: OwnStepRun,
): Promise<OwnStepResult> {
  const answers: Record<string, unknown>[] = [];
  const controller = new AbortController();
  let failure: OwnStepResult['failure'] = null;
  const stop = (why: 'timeout' | 'cancelled') => {
    failure ??= why;
    controller.abort(new Error(`stopped (${why})`));
  };
  const timer = setTimeout(() => stop('timeout'), run.timeoutMs);
  timer.unref?.();
  const onAbort = () => stop('cancelled');
  run.signal?.addEventListener('abort', onAbort, { once: true });
  if (run.signal?.aborted) onAbort();
  const r: Run = {
    o: options,
    home: run.home,
    stdin: run.stdin ?? '',
    signal: controller.signal,
    emit: (answer) => {
      answers.push(answer);
      run.onAnswer?.(answer);
    },
  };
  try {
    const step = STEPS[op];
    if (!step) throw new StepError('invalid', `One step: ${Object.keys(STEPS).join(', ')}.`);
    const code = await step(r);
    return { code: typeof code === 'number' ? code : 0, answers, failure, stderr: '' };
  } catch (err) {
    if (err instanceof StepError) {
      r.emit({ code: err.code, message: err.message });
      return { code: 1, answers, failure, stderr: '' };
    }
    const said = `${err instanceof Error ? err.name : 'Error'}: ${errorText(err)}`;
    if (!controller.signal.aborted) r.emit({ code: 'failed', message: said.slice(0, 300) });
    return { code: 1, answers, failure, stderr: said.slice(-2000) };
  } finally {
    clearTimeout(timer);
    run.signal?.removeEventListener('abort', onAbort);
  }
}
