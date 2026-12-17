/**
 * Owner-authenticated browser ADB session over a one-time Whombat console stream.
 *
 * Exposes a typed `@yume-chan/adb` `Adb` instance for scrcpy and step-2 management tools without
 * exporting any arbitrary shell UI. Enforces one active session per paired target, bounded
 * delayed-ACK flow control, connect/auth/approval timeouts, a hard 10-minute session lifetime,
 * and automatic teardown if the target's browser key is deleted.
 */

import { Adb, type AdbBanner, AdbDaemonTransport } from '@yume-chan/adb';
import {
  type ConsoleAdbConnectionHandle,
  type ConsoleAdbConnectionOptions,
  type ConsoleAdbConnectionStats,
  createConsoleAdbConnection,
} from './consoleAdbConnection';
import {
  checkBrowserSupport,
  isPixelTransportError,
  type PixelBrowserEnv,
  PixelTransportError,
} from './errors';
import { createPixelAuthBundle, type PixelAdbKeyInfo, watchPixelAdbKeyDeletion } from './keys';
import {
  DEFAULT_CONSOLE_OPEN_TIMEOUT_MS,
  type OpenPixelConsoleFn,
  type PixelOwnerActionFn,
  requestPixelConsoleSocket,
} from './ticket';

export const DEFAULT_ADB_HANDSHAKE_TIMEOUT_MS = 10_000;
export const DEFAULT_ADB_APPROVAL_TIMEOUT_MS = 60_000;
/** Hard lifetime cap matching the appliance daemon's 10-minute browser ADB window. */
export const DEFAULT_MAX_SESSION_DURATION_MS = 10 * 60 * 1000;
/** Bounded ADB delayed-ACK window (1 MiB) instead of @yume-chan/adb's 32 MiB default. */
export const DEFAULT_INITIAL_DELAYED_ACK_BYTES = 1024 * 1024;
export const DEFAULT_ADB_READ_TIME_LIMIT_MS = 10_000;
const CLEANUP_TIMEOUT_MS = 2_000;

export type PixelAdbSessionState =
  | 'connecting'
  | 'authenticating'
  | 'awaiting_approval'
  | 'ready'
  | 'closing'
  | 'closed';

export type PixelSessionCloseReason =
  | 'client_closed'
  | 'expired'
  | 'key_deleted'
  | 'remote_closed'
  | 'transport_error';

export interface PixelSessionCloseInfo {
  readonly reason: PixelSessionCloseReason;
  readonly error: PixelTransportError | null;
}

export interface PixelAdbSessionStateDetail {
  readonly keyInfo?: PixelAdbKeyInfo;
  readonly closeInfo?: PixelSessionCloseInfo;
}

export interface ExpectedPixelDevice {
  readonly model?: string;
  readonly device?: string;
}

export interface OpenPixelAdbSessionOptions {
  /** Opaque identifier for the paired Pixel target (scopes browser key storage and concurrency). */
  readonly targetId: string;
  readonly burrow: string;
  readonly runOwnerAction: PixelOwnerActionFn;
  readonly openConsole: OpenPixelConsoleFn;
  readonly keyLabel?: string;
  readonly expectedDevice?: ExpectedPixelDevice;
  readonly connectTimeoutMs?: number;
  readonly handshakeTimeoutMs?: number;
  readonly approvalTimeoutMs?: number;
  readonly maxSessionDurationMs?: number;
  readonly initialDelayedAckBytes?: number;
  readonly readTimeLimitMs?: number;
  readonly connectionOptions?: Omit<ConsoleAdbConnectionOptions, 'signal'>;
  readonly onStateChange?: (state: PixelAdbSessionState, detail?: PixelAdbSessionStateDetail) => void;
  readonly onApprovalRequired?: (keyInfo: PixelAdbKeyInfo) => void;
  readonly signal?: AbortSignal;
  readonly env?: PixelBrowserEnv;
  readonly keyDbName?: string;
}

type CleanupFn = () => Promise<void> | void;
type StateListener = (state: PixelAdbSessionState, detail?: PixelAdbSessionStateDetail) => void;

const activeSessions = new Map<string, PixelAdbSession | 'opening'>();

/** Returns true when `targetId` already has an opening or active browser ADB session in this tab. */
export function hasActivePixelAdbSession(targetId: string): boolean {
  return activeSessions.has(targetId.trim());
}

async function runBounded(fn: () => PromiseLike<void> | void, timeoutMs: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    await Promise.race([
      Promise.resolve().then(fn),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, timeoutMs);
      }),
    ]);
  } catch {
    // Teardown steps are best-effort and must not leave remaining resources unreleased.
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

export class PixelAdbSession {
  /** Authenticated `@yume-chan/adb` instance for scrcpy and typed management operations. */
  readonly adb: Adb;
  readonly targetId: string;
  readonly sessionId: string;
  readonly banner: AdbBanner;
  readonly keyInfo: PixelAdbKeyInfo;
  readonly startedAt: number;
  #expiresAt: number;

  #state: PixelAdbSessionState = 'ready';
  #closePromise: Promise<PixelSessionCloseInfo>;
  #resolveClose!: (info: PixelSessionCloseInfo) => void;
  #closingPromise: Promise<void> | null = null;
  #expiryTimer: ReturnType<typeof setTimeout> | null = null;
  #stopKeyWatch: (() => void) | null = null;
  readonly #connectionHandle: ConsoleAdbConnectionHandle;
  readonly #listeners = new Set<StateListener>();
  readonly #cleanups = new Set<CleanupFn>();
  readonly #onReleaseSlot: () => void;

  /** @internal Constructed by `openPixelAdbSession`. */
  constructor(init: {
    adb: Adb;
    transport: AdbDaemonTransport;
    connectionHandle: ConsoleAdbConnectionHandle;
    targetId: string;
    sessionId: string;
    keyInfo: PixelAdbKeyInfo;
    startedAt: number;
    expiresAt: number;
    onReleaseSlot: () => void;
    initialListeners?: readonly StateListener[];
  }) {
    this.adb = init.adb;
    this.targetId = init.targetId;
    this.sessionId = init.sessionId;
    this.banner = init.transport.banner;
    this.keyInfo = init.keyInfo;
    this.startedAt = init.startedAt;
    this.#expiresAt = init.expiresAt;
    this.#connectionHandle = init.connectionHandle;
    this.#onReleaseSlot = init.onReleaseSlot;

    if (init.initialListeners) {
      for (const listener of init.initialListeners) {
        this.#listeners.add(listener);
      }
    }

    this.#closePromise = new Promise<PixelSessionCloseInfo>((resolve) => {
      this.#resolveClose = resolve;
    });

    this.#armExpiry();

    this.#stopKeyWatch = watchPixelAdbKeyDeletion(this.targetId, () => {
      void this.#teardown(
        'key_deleted',
        new PixelTransportError('unauthorized', 'Browser ADB key was deleted for this target.'),
      );
    });

    void init.transport.disconnected.then(
      () => {
        if (this.#state !== 'closing' && this.#state !== 'closed') {
          void this.#teardown('remote_closed', null);
        }
      },
      (cause: unknown) => {
        if (this.#state !== 'closing' && this.#state !== 'closed') {
          const err = isPixelTransportError(cause)
            ? cause
            : new PixelTransportError('session_closed', 'ADB transport disconnected unexpectedly.', {
                cause,
              });
          void this.#teardown('transport_error', err);
        }
      },
    );
  }

  get state(): PixelAdbSessionState {
    return this.#state;
  }

  get expiresAt(): number {
    return this.#expiresAt;
  }

  // The daemon fixes the end of this session when it connects. A later lease renewal
  // cannot extend it. All tools, including the final APK check, share this deadline.
  limitDeadline(until: number): void {
    if (this.#state !== 'ready' || !Number.isFinite(until) || until >= this.#expiresAt) return;
    this.#expiresAt = until;
    if (this.#expiryTimer !== null) clearTimeout(this.#expiryTimer);
    this.#armExpiry();
  }

  #armExpiry(): void {
    const remaining = Math.max(0, this.expiresAt - Date.now());
    this.#expiryTimer = setTimeout(() => {
      void this.#teardown(
        'expired',
        new PixelTransportError('session_expired', 'Pixel ADB session reached its maximum duration.'),
      );
    }, remaining);
  }

  get remainingMs(): number {
    if (this.#state === 'closed') return 0;
    return Math.max(0, this.expiresAt - Date.now());
  }

  get stats(): ConsoleAdbConnectionStats {
    return this.#connectionHandle.stats();
  }

  get closed(): Promise<PixelSessionCloseInfo> {
    return this.#closePromise;
  }

  onStateChange(listener: StateListener): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  /** Register a dependent consumer (such as a scrcpy screen session) to tear down before ADB closes. */
  registerCleanup(cleanup: CleanupFn): () => void {
    if (this.#state === 'closing' || this.#state === 'closed') {
      void runBounded(cleanup, CLEANUP_TIMEOUT_MS);
      return () => {};
    }
    this.#cleanups.add(cleanup);
    return () => {
      this.#cleanups.delete(cleanup);
    };
  }

  close(reason: PixelSessionCloseReason = 'client_closed'): Promise<void> {
    return this.#teardown(reason, null);
  }

  #emitState(state: PixelAdbSessionState, detail?: PixelAdbSessionStateDetail): void {
    this.#state = state;
    for (const listener of [...this.#listeners]) {
      try {
        listener(state, detail);
      } catch {
        // Listener errors must never block lifecycle transitions or cleanup.
      }
    }
  }

  #teardown(reason: PixelSessionCloseReason, error: PixelTransportError | null): Promise<void> {
    if (this.#closingPromise) return this.#closingPromise;

    this.#closingPromise = (async () => {
      if (this.#expiryTimer !== null) {
        clearTimeout(this.#expiryTimer);
        this.#expiryTimer = null;
      }
      this.#stopKeyWatch?.();
      this.#stopKeyWatch = null;

      this.#emitState('closing');

      const cleanups = [...this.#cleanups];
      this.#cleanups.clear();
      for (const cleanup of cleanups) {
        await runBounded(cleanup, CLEANUP_TIMEOUT_MS);
      }

      await runBounded(() => this.adb.close(), CLEANUP_TIMEOUT_MS);
      this.#connectionHandle.close(reason);
      this.#onReleaseSlot();

      const closeInfo: PixelSessionCloseInfo = { reason, error };
      this.#emitState('closed', { closeInfo });
      this.#listeners.clear();
      this.#resolveClose(closeInfo);
    })();

    return this.#closingPromise;
  }
}

function assertExpectedDevice(banner: AdbBanner, expected: ExpectedPixelDevice | undefined): void {
  if (!expected) return;
  if (expected.model && banner.model !== expected.model) {
    throw new PixelTransportError('device_mismatch', 'The connected phone did not match this Pixel.');
  }
  if (expected.device && banner.device !== expected.device) {
    throw new PixelTransportError('device_mismatch', 'The connected phone did not match this Pixel.');
  }
}

/**
 * Authorize, open, and authenticate a browser ADB session for `targetId`.
 *
 * Only one session may be open per `targetId` at a time. Callers receive a `PixelAdbSession`
 * exposing the authenticated `@yume-chan/adb` `Adb` instance for remote screen and management tools.
 */
export async function openPixelAdbSession(options: OpenPixelAdbSessionOptions): Promise<PixelAdbSession> {
  const targetId = options.targetId.trim();
  if (!targetId) {
    throw new PixelTransportError('protocol_error', 'A non-empty targetId is required.');
  }

  const support = checkBrowserSupport(options.env);
  if (!support.adbSupported) {
    const code = support.reasons[0] ?? 'insecure_context';
    throw new PixelTransportError(code, `Browser cannot open a Pixel ADB session (${code}).`);
  }

  if (options.signal?.aborted) {
    throw new PixelTransportError('aborted', 'Pixel ADB session open was aborted.');
  }

  if (activeSessions.has(targetId)) {
    throw new PixelTransportError(
      'session_already_active',
      'An active browser ADB session already exists for this target.',
    );
  }

  let released = false;
  const releaseSlot = () => {
    if (released) return;
    released = true;
    activeSessions.delete(targetId);
  };

  // The key can be forgotten in another tab while Android still shows
  // its prompt. Watch until the live session takes over the subscription.
  const forgotten = new AbortController();
  const signal = options.signal ? AbortSignal.any([options.signal, forgotten.signal]) : forgotten.signal;
  const stopOpeningWatch = watchPixelAdbKeyDeletion(targetId, () => forgotten.abort());
  activeSessions.set(targetId, 'opening');
  let connectionHandle: ConsoleAdbConnectionHandle | null = null;
  let socketToClose: { close(code?: number, reason?: string): void } | null = null;
  let transport: AdbDaemonTransport | null = null;

  const notify = (state: PixelAdbSessionState, detail?: PixelAdbSessionStateDetail) => {
    try {
      options.onStateChange?.(state, detail);
    } catch {
      // Ignore callback errors during state notifications.
    }
  };

  try {
    const connectTimeoutMs = options.connectTimeoutMs ?? DEFAULT_CONSOLE_OPEN_TIMEOUT_MS;
    const handshakeTimeoutMs = options.handshakeTimeoutMs ?? DEFAULT_ADB_HANDSHAKE_TIMEOUT_MS;
    const approvalTimeoutMs = options.approvalTimeoutMs ?? DEFAULT_ADB_APPROVAL_TIMEOUT_MS;
    const maxSessionDurationMs = Math.min(
      Math.max(1, options.maxSessionDurationMs ?? DEFAULT_MAX_SESSION_DURATION_MS),
      DEFAULT_MAX_SESSION_DURATION_MS,
    );
    const initialDelayedAckBytes = Math.min(
      Math.max(0, options.initialDelayedAckBytes ?? DEFAULT_INITIAL_DELAYED_ACK_BYTES),
      4 * 1024 * 1024,
    );
    const readTimeLimitMs = options.readTimeLimitMs ?? DEFAULT_ADB_READ_TIME_LIMIT_MS;

    let authTimer: ReturnType<typeof setTimeout> | null = null;
    let rejectAuthTimeout: ((err: PixelTransportError) => void) | null = null;
    let awaitingApproval = false;

    const clearAuthTimer = () => {
      if (authTimer !== null) {
        clearTimeout(authTimer);
        authTimer = null;
      }
    };

    const armAuthTimer = (ms: number, code: 'auth_timeout' | 'approval_timeout', message: string) => {
      clearAuthTimer();
      authTimer = setTimeout(() => {
        const err = new PixelTransportError(code, message);
        connectionHandle?.close(code);
        rejectAuthTimeout?.(err);
      }, ms);
    };

    const authBundle = await createPixelAuthBundle(targetId, {
      env: options.env,
      dbName: options.keyDbName,
      label: options.keyLabel,
      onApprovalRequired(keyInfo) {
        awaitingApproval = true;
        armAuthTimer(
          approvalTimeoutMs,
          'approval_timeout',
          `Android USB debugging approval was not granted within ${approvalTimeoutMs} ms.`,
        );
        notify('awaiting_approval', { keyInfo });
        options.onApprovalRequired?.(keyInfo);
      },
    });

    notify('connecting', { keyInfo: authBundle.keyInfo });

    const ticket = await requestPixelConsoleSocket({
      burrow: options.burrow,
      runOwnerAction: options.runOwnerAction,
      openConsole: options.openConsole,
      signal,
      env: options.env,
    });
    socketToClose = ticket.socket;

    connectionHandle = await createConsoleAdbConnection(ticket.socket, {
      ...options.connectionOptions,
      connectTimeoutMs,
      signal,
    });

    const startedAt = Date.now();
    const expiresAt = startedAt + maxSessionDurationMs;

    notify('authenticating', { keyInfo: authBundle.keyInfo });

    const authAbortHandler = () => {
      const err = new PixelTransportError('aborted', 'ADB authentication was aborted.');
      connectionHandle?.close('aborted');
      rejectAuthTimeout?.(err);
    };
    signal.addEventListener('abort', authAbortHandler, { once: true });

    try {
      const authTimeoutPromise = new Promise<never>((_resolve, reject) => {
        rejectAuthTimeout = reject;
      });
      armAuthTimer(
        handshakeTimeoutMs,
        'auth_timeout',
        `ADB authentication handshake did not respond within ${handshakeTimeoutMs} ms.`,
      );

      transport = await Promise.race([
        AdbDaemonTransport.authenticate({
          serial: ticket.sessionId,
          connection: connectionHandle.connection,
          credentialStore: authBundle.credentialStore,
          authenticators: authBundle.authenticators,
          initialDelayedAckBytes,
          readTimeLimit: readTimeLimitMs,
        }),
        authTimeoutPromise,
      ]);
    } catch (cause) {
      if (isPixelTransportError(cause)) throw cause;
      const msg = cause instanceof Error ? cause.message : '';
      if (awaitingApproval || msg.includes('No authenticator can handle')) {
        throw new PixelTransportError(
          'unauthorized',
          'Android rejected or closed the USB debugging authorization request.',
          { cause },
        );
      }
      throw new PixelTransportError('session_closed', 'ADB authentication failed.', { cause });
    } finally {
      clearAuthTimer();
      rejectAuthTimeout = null;
      signal.removeEventListener('abort', authAbortHandler);
    }

    // A leftover CNXN or a phone with unauthenticated debugging must never
    // grant a session. Android has to challenge this browser's own key.
    if (!authBundle.signedChallenge)
      throw new PixelTransportError('unauthorized', 'Missing Android authorization challenge.');
    if (signal.aborted) throw new PixelTransportError('aborted', 'ADB authentication was aborted.');
    assertExpectedDevice(
      transport.banner,
      options.expectedDevice ?? { model: 'Pixel 9 Pro XL', device: 'komodo' },
    );

    const adb = new Adb(transport);
    const session = new PixelAdbSession({
      adb,
      transport,
      connectionHandle,
      targetId,
      sessionId: ticket.sessionId,
      keyInfo: authBundle.keyInfo,
      startedAt,
      expiresAt,
      onReleaseSlot: releaseSlot,
      initialListeners: options.onStateChange ? [options.onStateChange] : undefined,
    });

    activeSessions.set(targetId, session);
    notify('ready', { keyInfo: authBundle.keyInfo });
    return session;
  } catch (err) {
    if (transport) {
      await runBounded(() => transport?.close(), CLEANUP_TIMEOUT_MS);
    }
    if (connectionHandle) {
      connectionHandle.close('open_failed');
    } else if (socketToClose) {
      try {
        socketToClose.close(1000, 'open_failed');
      } catch {
        // Ignore close errors during open rollback.
      }
    }
    releaseSlot();
    throw err;
  } finally {
    stopOpeningWatch();
  }
}
