/**
 * Unix-socket client for Whombat's runner logins service (`WHOMBAT_LOGINS_SOCKET`).
 *
 * Every request in a person's pod carries `"session": attemptRef`, binding logins fetches,
 * save-login / 2FA code prompts, and kept-sites operations strictly to this dispatch attempt.
 * Destroys the socket immediately when `signal` aborts so a Stop cancels any waiting prompt card.
 */
import { connect, type Socket } from 'node:net';

export const LOGINS_SOCKET_ENV = 'WHOMBAT_LOGINS_SOCKET';
export const LOGIN_FETCH_TIMEOUT_MS = 30_000;
/** Covers Whombat's wait for the person on a login card (10 min) plus runner margin. */
export const LOGIN_ASK_TIMEOUT_MS = 660_000;
/** Covers Whombat's wait for the person on a one-time-code card (5 min) plus runner margin. */
export const CODE_ASK_TIMEOUT_MS = 360_000;
export const KEPT_SITES_TIMEOUT_MS = 60_000;

const MAX_RESPONSE_BYTES = 1024 * 1024;

export class LoginUnavailableError extends Error {
  readonly cancelled: boolean;
  constructor(message: string, options: { cancelled?: boolean } = {}) {
    super(message);
    this.name = 'LoginUnavailableError';
    this.cancelled = options.cancelled ?? false;
  }
}

export interface LoginsSocketOptions {
  /** Override socket path (defaults to `process.env.WHOMBAT_LOGINS_SOCKET`). */
  readonly socketPath?: string;
  /** Per-attempt pod routing reference (`digger-att-...`), sent as `session`. */
  readonly attemptRef?: string;
  /** Total deadline in milliseconds. */
  readonly timeoutMs?: number;
  /** Aborts the socket immediately (Stop / turn end). */
  readonly signal: AbortSignal;
  /** Environment override for `WHOMBAT_LOGINS_SOCKET` resolution. */
  readonly env?: Readonly<Record<string, string | undefined>>;
}

/** Resolves the logins Unix socket path, or returns null when logins are unavailable. */
export function resolveLoginsSocket(
  explicit?: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
): string | null {
  const path = (explicit ?? env[LOGINS_SOCKET_ENV] ?? '').trim();
  return path || null;
}

/**
 * Sends one JSON line to the runner's logins Unix socket and reads one JSON line back.
 * Attaches `session: attemptRef` whenever `attemptRef` is provided so the pod's logins router
 * grants access only to this attempt's live binding.
 */
export function exchangeLoginsSocket(
  request: Record<string, unknown>,
  options: LoginsSocketOptions,
): Promise<Record<string, unknown>> {
  if (options.signal.aborted) {
    return Promise.reject(new LoginUnavailableError('Cancelled.', { cancelled: true }));
  }
  const socketPath = resolveLoginsSocket(options.socketPath, options.env);
  if (!socketPath) {
    return Promise.reject(new LoginUnavailableError('Whombat’s logins aren’t reachable in this turn.'));
  }

  const payload: Record<string, unknown> = { ...request };
  if (options.attemptRef) {
    payload.session = options.attemptRef;
  }
  const encoded = `${JSON.stringify(payload)}\n`;
  const timeoutMs = options.timeoutMs ?? LOGIN_FETCH_TIMEOUT_MS;

  return new Promise<Record<string, unknown>>((resolve, reject) => {
    let settled = false;
    let totalBytes = 0;
    const chunks: Buffer[] = [];
    let socket: Socket | null = null;
    let timer: NodeJS.Timeout | null = null;

    const cleanup = () => {
      if (timer) clearTimeout(timer);
      timer = null;
      options.signal.removeEventListener('abort', onAbort);
      if (socket && !socket.destroyed) socket.destroy();
    };

    const fail = (err: LoginUnavailableError) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };

    const succeed = (answer: Record<string, unknown>) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(answer);
    };

    const onAbort = () => {
      fail(new LoginUnavailableError('Cancelled.', { cancelled: true }));
    };

    options.signal.addEventListener('abort', onAbort, { once: true });

    timer = setTimeout(() => {
      fail(new LoginUnavailableError('Whombat’s logins service didn’t answer in time.'));
    }, timeoutMs);
    timer.unref?.();

    const tryFinish = (allowEof: boolean) => {
      const buf = Buffer.concat(chunks);
      const nl = buf.indexOf(0x0a);
      if (nl === -1 && !allowEof) return;
      const lineBuf = nl >= 0 ? buf.subarray(0, nl) : buf;
      const text = lineBuf.toString('utf8').trim();
      if (!text) {
        fail(new LoginUnavailableError('Whombat’s answer couldn’t be read.'));
        return;
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        fail(new LoginUnavailableError('Whombat’s answer couldn’t be read.'));
        return;
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        fail(new LoginUnavailableError('Whombat’s answer couldn’t be read.'));
        return;
      }
      succeed(parsed as Record<string, unknown>);
    };

    try {
      socket = connect(socketPath);
    } catch (err) {
      const name = err instanceof Error ? err.name : 'Error';
      fail(new LoginUnavailableError(`Whombat’s logins aren’t reachable (${name}).`));
      return;
    }

    socket.on('connect', () => {
      if (settled || !socket) return;
      socket.write(encoded);
    });

    socket.on('data', (chunk: Buffer) => {
      if (settled) return;
      totalBytes += chunk.length;
      if (totalBytes > MAX_RESPONSE_BYTES) {
        fail(new LoginUnavailableError('Whombat’s answer was too long.'));
        return;
      }
      chunks.push(chunk);
      if (chunk.includes(0x0a)) {
        tryFinish(false);
      }
    });

    socket.on('end', () => {
      if (!settled) tryFinish(true);
    });

    socket.on('close', () => {
      if (!settled) tryFinish(true);
    });

    socket.on('error', (err) => {
      fail(new LoginUnavailableError(`Whombat’s logins aren’t reachable (${err.name}).`));
    });
  });
}

export interface FetchedLoginSecret {
  readonly password: string;
  readonly otp: string | null;
}

/** Fetches one Vault login's password (and optional current OTP) from the runner's logins socket. */
export async function fetchLoginSecret(
  entryId: string,
  options: LoginsSocketOptions,
): Promise<FetchedLoginSecret> {
  const answer = await exchangeLoginsSocket(
    { entry: entryId },
    { ...options, timeoutMs: options.timeoutMs ?? LOGIN_FETCH_TIMEOUT_MS },
  );
  if (answer.error) {
    const msg = String(answer.error || 'Whombat didn’t give this login.').slice(0, 200);
    throw new LoginUnavailableError(msg);
  }
  const password = answer.password;
  if (typeof password !== 'string' || !password) {
    throw new LoginUnavailableError('Whombat didn’t give this login’s password.');
  }
  const otp = typeof answer.otp === 'string' && answer.otp ? answer.otp : null;
  return { password, otp };
}

export type PersonLoginAskResult =
  | { readonly ok: true; readonly identifier: string; readonly password: string; readonly entryId: string }
  | { readonly ok: false; readonly declined: true; readonly error: string };

/** Asks the person on a card in the thread to save a login for `origin`. */
export async function askPersonForLogin(
  origin: string,
  options: LoginsSocketOptions & { readonly username?: string | null },
): Promise<PersonLoginAskResult> {
  const answer = await exchangeLoginsSocket(
    { ask: 'login', origin, username: options.username ?? null },
    { ...options, timeoutMs: options.timeoutMs ?? LOGIN_ASK_TIMEOUT_MS },
  );
  const identifier = answer.identifier;
  const password = answer.password;
  const entry = answer.entry;
  if (typeof identifier === 'string' && identifier && typeof password === 'string' && password) {
    return {
      ok: true,
      identifier,
      password,
      entryId: typeof entry === 'string' && entry ? entry : `saved_${Date.now()}`,
    };
  }
  return {
    ok: false,
    declined: true,
    error:
      typeof answer.error === 'string' && answer.error
        ? answer.error.slice(0, 300)
        : 'The person chose not to save a login for this site. Do not ask again this turn.',
  };
}

export type PersonCodeAskResult =
  | { readonly ok: true; readonly code: string }
  | { readonly ok: false; readonly declined: true; readonly error: string };

/** Asks the person on a card in the thread for a one-time code for `origin`. */
export async function askPersonForCode(
  origin: string,
  options: LoginsSocketOptions & { readonly username?: string | null },
): Promise<PersonCodeAskResult> {
  const answer = await exchangeLoginsSocket(
    { ask: 'code', origin, username: options.username ?? null },
    { ...options, timeoutMs: options.timeoutMs ?? CODE_ASK_TIMEOUT_MS },
  );
  const code = answer.code;
  if (typeof code === 'string' && code.trim()) {
    return { ok: true, code: code.trim() };
  }
  return {
    ok: false,
    declined: true,
    error:
      typeof answer.error === 'string' && answer.error
        ? answer.error.slice(0, 300)
        : 'The person did not enter a code. Do not ask again this turn.',
  };
}
