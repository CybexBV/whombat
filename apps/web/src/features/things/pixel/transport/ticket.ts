/**
 * One-time browser ADB console ticket helper.
 *
 * Protocol:
 * 1. Generate a fresh 32-byte random token formatted as 64 lowercase hex characters.
 * 2. Compute `target = sha256(utf8(token))` formatted as 64 lowercase hex characters.
 * 3. Call the caller's signed owner action (`things.action`) with `{ action: 'adb_browser', target }`.
 * 4. After the owner action succeeds, open the encrypted console stream via
 *    `openConsole({ burrow, sessionId: 'pixel-' + target, token })`.
 *
 * The raw token is strictly ephemeral: it is never returned, logged, or persisted.
 */

import { assertSecureCryptoContext, type PixelBrowserEnv, PixelTransportError } from './errors';
import { formatLowerHex } from './md5';

export const PIXEL_BROWSER_ACTION = 'adb_browser' as const;
export const PIXEL_CONSOLE_SESSION_PREFIX = 'pixel-' as const;
export const DEFAULT_CONSOLE_OPEN_TIMEOUT_MS = 15_000;

export const PIXEL_SOCKET_STATE = {
  CONNECTING: 0,
  OPEN: 1,
  CLOSING: 2,
  CLOSED: 3,
} as const;

export interface PixelConsoleErrorInfo {
  readonly code: string;
  readonly message: string;
}

export interface PixelConsoleOpenEvent {
  readonly type: 'open';
}

export interface PixelConsoleMessageEvent {
  readonly type: 'message';
  readonly data: ArrayBuffer;
}

export interface PixelConsoleCloseEvent {
  readonly type: 'close';
  readonly code: number;
  readonly reason: string;
  readonly wasClean: boolean;
}

export interface PixelConsoleErrorEvent {
  readonly type: 'error';
}

/**
 * Structural subset of `@whombat/client/session`'s `ConsoleSocket` used by the browser ADB engine.
 * Using a structural contract avoids coupling unit tests to session internals while staying
 * directly assignable from `ApplianceSession.openConsole(...)`.
 */
export interface PixelConsoleSocket {
  readonly readyState: number;
  binaryType: 'arraybuffer' | 'blob';
  readonly bufferedAmount: number;
  readonly error: PixelConsoleErrorInfo | null;
  onopen: ((event: PixelConsoleOpenEvent) => void) | null;
  onmessage: ((event: PixelConsoleMessageEvent) => void) | null;
  onclose: ((event: PixelConsoleCloseEvent) => void) | null;
  onerror: ((event: PixelConsoleErrorEvent) => void) | null;
  addEventListener(type: 'open', listener: (event: PixelConsoleOpenEvent) => void): void;
  addEventListener(type: 'message', listener: (event: PixelConsoleMessageEvent) => void): void;
  addEventListener(type: 'close', listener: (event: PixelConsoleCloseEvent) => void): void;
  addEventListener(type: 'error', listener: (event: PixelConsoleErrorEvent) => void): void;
  removeEventListener(type: 'open', listener: (event: PixelConsoleOpenEvent) => void): void;
  removeEventListener(type: 'message', listener: (event: PixelConsoleMessageEvent) => void): void;
  removeEventListener(type: 'close', listener: (event: PixelConsoleCloseEvent) => void): void;
  removeEventListener(type: 'error', listener: (event: PixelConsoleErrorEvent) => void): void;
  send(data: ArrayBuffer | ArrayBufferView): void;
  close(code?: number, reason?: string): void;
}

export interface PixelConsoleTarget {
  readonly burrow: string;
  readonly sessionId: string;
  readonly token: string;
}

export interface PixelOwnerActionPayload {
  readonly action: typeof PIXEL_BROWSER_ACTION;
  /** Lowercase 64-char SHA-256 hex of UTF-8 token. */
  readonly target: string;
}

export type PixelOwnerActionFn = (payload: PixelOwnerActionPayload) => Promise<unknown>;
export type OpenPixelConsoleFn = (target: PixelConsoleTarget) => PixelConsoleSocket | null;

export interface RequestPixelConsoleOptions {
  readonly burrow: string;
  readonly runOwnerAction: PixelOwnerActionFn;
  readonly openConsole: OpenPixelConsoleFn;
  readonly signal?: AbortSignal;
  readonly env?: PixelBrowserEnv;
}

export interface PixelConsoleTicketResult {
  readonly socket: PixelConsoleSocket;
  readonly sessionId: string;
  readonly target: string;
}

interface EphemeralTicket {
  readonly token: string;
  readonly target: string;
  readonly sessionId: string;
}

const textEncoder = new TextEncoder();

/** Compute lowercase SHA-256 hex of UTF-8 text using WebCrypto. */
export async function sha256Utf8Hex(value: string, cryptoImpl: Crypto): Promise<string> {
  const bytes = textEncoder.encode(value);
  const digest = await cryptoImpl.subtle.digest('SHA-256', bytes);
  return formatLowerHex(new Uint8Array(digest));
}

/** Generate a one-time random 32-byte hex token and its SHA-256 target digest. */
async function generateEphemeralTicket(env?: PixelBrowserEnv): Promise<EphemeralTicket> {
  const cryptoImpl = assertSecureCryptoContext(env);
  const randomBytes = new Uint8Array(32);
  cryptoImpl.getRandomValues(randomBytes);
  const token = formatLowerHex(randomBytes);
  randomBytes.fill(0);
  const target = await sha256Utf8Hex(token, cryptoImpl);
  return {
    token,
    target,
    sessionId: `${PIXEL_CONSOLE_SESSION_PREFIX}${target}`,
  };
}

/**
 * Authorize and open a one-time Pixel ADB console stream.
 *
 * The raw token is generated locally, passed only to `openConsole`, and never returned,
 * stored, or embedded in errors.
 */
export async function requestPixelConsoleSocket(
  options: RequestPixelConsoleOptions,
): Promise<PixelConsoleTicketResult> {
  if (!options.burrow?.trim()) {
    throw new PixelTransportError('protocol_error', 'A non-empty burrow identifier is required.');
  }
  if (options.signal?.aborted) {
    throw new PixelTransportError('aborted', 'Pixel console request was aborted.');
  }

  const ticket = await generateEphemeralTicket(options.env);
  if (options.signal?.aborted) {
    throw new PixelTransportError('aborted', 'Pixel console request was aborted.');
  }

  await options.runOwnerAction({
    action: PIXEL_BROWSER_ACTION,
    target: ticket.target,
  });

  if (options.signal?.aborted) {
    throw new PixelTransportError('aborted', 'Pixel console request was aborted after approval.');
  }

  const socket = options.openConsole({
    burrow: options.burrow,
    sessionId: ticket.sessionId,
    token: ticket.token,
  });

  if (!socket) {
    throw new PixelTransportError(
      'console_unavailable',
      'The appliance session does not support opening a console stream.',
    );
  }

  socket.binaryType = 'arraybuffer';
  return {
    socket,
    sessionId: ticket.sessionId,
    target: ticket.target,
  };
}

export interface WaitForConsoleOpenOptions {
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
}

/** Wait until a console socket reaches OPEN, with timeout and abort cleanup. */
export function waitForConsoleOpen(
  socket: PixelConsoleSocket,
  options: WaitForConsoleOpenOptions = {},
): Promise<void> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_CONSOLE_OPEN_TIMEOUT_MS;
  if (socket.readyState === PIXEL_SOCKET_STATE.OPEN) {
    return Promise.resolve();
  }
  if (socket.readyState === PIXEL_SOCKET_STATE.CLOSING || socket.readyState === PIXEL_SOCKET_STATE.CLOSED) {
    const detail = socket.error?.code ? ` (${socket.error.code})` : '';
    return Promise.reject(
      new PixelTransportError('session_closed', `Console stream closed before opening${detail}.`),
    );
  }
  if (options.signal?.aborted) {
    socket.close(1000, 'aborted');
    return Promise.reject(new PixelTransportError('aborted', 'Console open was aborted.'));
  }

  return new Promise<void>((resolve, reject) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const cleanup = () => {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      socket.removeEventListener('open', onOpen);
      socket.removeEventListener('close', onClose);
      options.signal?.removeEventListener('abort', onAbort);
    };

    const fail = (err: PixelTransportError, shouldClose: boolean) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (shouldClose) {
        try {
          socket.close(1000, err.code);
        } catch {
          // Ignore close errors on already-failed sockets.
        }
      }
      reject(err);
    };

    const onOpen = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve();
    };

    const onClose = (event: PixelConsoleCloseEvent) => {
      const codeDetail = socket.error?.code ?? `close ${event.code}`;
      fail(
        new PixelTransportError('session_closed', `Console stream closed before opening (${codeDetail}).`),
        false,
      );
    };

    const onAbort = () => {
      fail(new PixelTransportError('aborted', 'Console open was aborted.'), true);
    };

    socket.addEventListener('open', onOpen);
    socket.addEventListener('close', onClose);
    options.signal?.addEventListener('abort', onAbort, { once: true });

    timer = setTimeout(() => {
      fail(
        new PixelTransportError('connect_timeout', `Console stream did not open within ${timeoutMs} ms.`),
        true,
      );
    }, timeoutMs);
  });
}
