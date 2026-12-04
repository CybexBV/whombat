// Verified HTTPS and WSS transport for HomeWizard API v2.
// Plain HTTP (v1) requests go through `IntegrationContext.fetch`; v2 HTTPS and WebSocket connections must validate
// against HomeWizard's Appliance Access CA and the device's `appliance/<type>/<serial>` certificate identity.

import type { IncomingMessage } from 'node:http';
import https from 'node:https';
import WebSocket from 'ws';
import type { IntegrationContext } from '../integration.js';
import {
  HOMEWIZARD_CA_CERT_PEM,
  HomeWizardTlsError,
  isTlsVerificationError,
  verifyHomeWizardPeerIdentity,
} from './tls.js';

const MAX_RESPONSE_BYTES = 1024 * 1024;
const DEFAULT_REQUEST_TIMEOUT_MS = 5_000;
const DEFAULT_WS_HANDSHAKE_TIMEOUT_MS = 10_000;

export interface HomeWizardHttpsRequest {
  host: string;
  port: number;
  path: string;
  method: 'GET' | 'POST' | 'PUT' | 'DELETE';
  headers?: Record<string, string>;
  body?: string;
  /** Expected `appliance/<type>/<serial>` CN, or null during initial manual-IP discovery before `/api` is read. */
  expectedCertId: string | null;
  timeoutMs?: number;
  /** Override CA PEM (defaults to HomeWizard's Appliance Access CA; overridden in loopback TLS tests). */
  caCertPem?: string;
  /** Ends the request too (an action's signal): one still waiting for a socket then never goes out. */
  signal?: AbortSignal;
}

export interface HomeWizardHttpsResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
  /** Verified `appliance/<type>/<serial>` identity extracted from the peer certificate, when available. */
  peerCertId: string | null;
}

export interface HomeWizardWsOptions {
  host: string;
  port: number;
  path: string;
  expectedCertId: string | null;
  handshakeTimeoutMs?: number;
  caCertPem?: string;
}

export interface HomeWizardWebSocket {
  send(text: string): void;
  close(): void;
  terminate(): void;
  onOpen(fn: () => void): void;
  onMessage(fn: (text: string) => void): void;
  onClose(fn: (code: number, reason: string) => void): void;
  onError(fn: (err: Error) => void): void;
  onUnexpectedResponse(fn: (status: number) => void): void;
}

export interface HomeWizardHttpsSession {
  readonly transport: HomeWizardTransport;
  close(): void;
}

export interface HomeWizardTransport {
  httpsRequest(ctx: IntegrationContext, req: HomeWizardHttpsRequest): Promise<HomeWizardHttpsResponse>;
  openWebSocket(ctx: IntegrationContext, opts: HomeWizardWsOptions): HomeWizardWebSocket;
  /**
   * Optional: creates a transport backed by one keep-alive HTTPS agent pinned to `expectedCertId` for the
   * lifetime of a running instance. Call `close()` when stopping or changing targets.
   */
  createPinnedSession?(opts: { expectedCertId: string; caCertPem?: string }): HomeWizardHttpsSession;
}

/** Raised when an HTTP/HTTPS request exceeds its timeout or is aborted after being sent. */
export class HomeWizardTimeoutError extends Error {
  readonly code = 'HOMEWIZARD_TIMEOUT';

  constructor(message = 'HomeWizard request timed out') {
    super(message);
    this.name = 'HomeWizardTimeoutError';
  }
}

/** Raised when a TCP connection fails before the device accepts the request (or resets mid-flight). */
export class HomeWizardNetworkError extends Error {
  readonly code = 'HOMEWIZARD_NETWORK';
  readonly beforeSend: boolean;

  constructor(message: string, beforeSend: boolean) {
    super(message);
    this.name = 'HomeWizardNetworkError';
    this.beforeSend = beforeSend;
  }
}

const PRE_SEND_NET_CODES = new Set([
  'ECONNREFUSED',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EADDRNOTAVAIL',
]);

export function formatHostForUrl(host: string): string {
  const trimmed = host.trim();
  if (trimmed.includes(':') && !trimmed.startsWith('[')) return `[${trimmed}]`;
  return trimmed;
}

function normalizeHeaders(raw: IncomingMessage['headers']): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v === 'string') out[k.toLowerCase()] = v;
    else if (Array.isArray(v)) out[k.toLowerCase()] = v.join(', ');
  }
  return out;
}

function classifyNetworkError(err: unknown): Error {
  if (err instanceof HomeWizardTlsError || err instanceof HomeWizardTimeoutError) return err;
  if (isTlsVerificationError(err)) {
    return new HomeWizardTlsError(err instanceof Error ? err.message : 'TLS certificate verification failed');
  }
  const code = err && typeof err === 'object' ? (err as { code?: unknown }).code : undefined;
  const msg = err instanceof Error ? err.message : 'Network request failed';
  const beforeSend = typeof code === 'string' && PRE_SEND_NET_CODES.has(code);
  return new HomeWizardNetworkError(msg, beforeSend);
}

function runHttpsRequest(
  ctx: IntegrationContext,
  req: HomeWizardHttpsRequest,
  pinned: {
    agent: https.Agent;
    expectedCertId: string;
    getPeerCertId: () => string | null;
  } | null,
): Promise<HomeWizardHttpsResponse> {
  return new Promise<HomeWizardHttpsResponse>((resolve, reject) => {
    if (ctx.signal.aborted || req.signal?.aborted) {
      reject(new HomeWizardTimeoutError('Request aborted'));
      return;
    }

    if (
      pinned &&
      req.expectedCertId !== null &&
      req.expectedCertId.toLowerCase() !== pinned.expectedCertId.toLowerCase()
    ) {
      reject(
        new HomeWizardTlsError(
          `Pinned session is bound to ${pinned.expectedCertId}, cannot request ${req.expectedCertId}`,
        ),
      );
      return;
    }

    let settled = false;
    let peerCertId: string | null = null;
    const timeoutMs = req.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
    const bodyBuf = req.body !== undefined ? Buffer.from(req.body, 'utf8') : null;
    const headers: Record<string, string> = {
      ...req.headers,
    };
    if (
      bodyBuf !== null &&
      headers['Content-Length'] === undefined &&
      headers['content-length'] === undefined
    ) {
      headers['Content-Length'] = String(bodyBuf.byteLength);
    }

    const cleanup = () => {
      timer.cancel();
      ctx.signal.removeEventListener('abort', onAbort);
      req.signal?.removeEventListener('abort', onAbort);
    };

    const finish = (err: Error | null, res?: HomeWizardHttpsResponse) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (err) reject(err);
      else if (res) resolve(res);
    };

    const requestOptions: https.RequestOptions = pinned
      ? {
          hostname: req.host,
          port: req.port,
          path: req.path,
          method: req.method,
          headers,
          agent: pinned.agent,
        }
      : {
          hostname: req.host,
          port: req.port,
          path: req.path,
          method: req.method,
          headers,
          // One-off requests (setup, remove) avoid pooling so each call enforces its own cert check and leaves no idle sockets.
          agent: false,
          ca: req.caCertPem ?? HOMEWIZARD_CA_CERT_PEM,
          rejectUnauthorized: true,
          checkServerIdentity: (_host, cert) =>
            verifyHomeWizardPeerIdentity(cert, req.expectedCertId, (matched) => {
              peerCertId = matched;
            }),
        };

    const clientReq = https.request(requestOptions, (res) => {
      const chunks: Buffer[] = [];
      let totalBytes = 0;
      res.on('data', (chunk: Buffer | string) => {
        const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk;
        totalBytes += buf.byteLength;
        if (totalBytes > MAX_RESPONSE_BYTES) {
          clientReq.destroy(new HomeWizardNetworkError('Response exceeded size limit', false));
          return;
        }
        chunks.push(buf);
      });
      res.on('end', () => {
        finish(null, {
          status: res.statusCode ?? 0,
          headers: normalizeHeaders(res.headers),
          body: Buffer.concat(chunks).toString('utf8'),
          peerCertId: pinned ? pinned.getPeerCertId() : peerCertId,
        });
      });
      res.on('error', (err) => finish(classifyNetworkError(err)));
    });

    const onAbort = () => {
      clientReq.destroy();
      finish(new HomeWizardTimeoutError('Request aborted'));
    };
    ctx.signal.addEventListener('abort', onAbort, { once: true });
    req.signal?.addEventListener('abort', onAbort, { once: true });

    const timer = ctx.setTimeout(() => {
      clientReq.destroy();
      finish(new HomeWizardTimeoutError(`Timed out after ${timeoutMs} ms`));
    }, timeoutMs);

    clientReq.on('error', (err) => finish(classifyNetworkError(err)));
    if (bodyBuf !== null) clientReq.write(bodyBuf);
    clientReq.end();
  });
}

/** Production Node.js transport pinning HomeWizard's CA and `appliance/<type>/<serial>` certificate identity. */
export const defaultHomeWizardTransport: HomeWizardTransport = {
  httpsRequest(ctx, req) {
    return runHttpsRequest(ctx, req, null);
  },

  createPinnedSession(opts) {
    const expectedCertId = opts.expectedCertId;
    let verifiedPeerCertId: string | null = expectedCertId;
    const agent = new https.Agent({
      keepAlive: true,
      maxSockets: 2,
      ca: opts.caCertPem ?? HOMEWIZARD_CA_CERT_PEM,
      rejectUnauthorized: true,
      checkServerIdentity: (_host, cert) =>
        verifyHomeWizardPeerIdentity(cert, expectedCertId, (matched) => {
          verifiedPeerCertId = matched;
        }),
    });

    const sessionTransport: HomeWizardTransport = {
      httpsRequest(ctx, req) {
        return runHttpsRequest(ctx, req, {
          agent,
          expectedCertId,
          getPeerCertId: () => verifiedPeerCertId,
        });
      },
      openWebSocket(ctx, wsOpts) {
        return defaultHomeWizardTransport.openWebSocket(ctx, wsOpts);
      },
    };

    return {
      transport: sessionTransport,
      close() {
        agent.destroy();
      },
    };
  },

  openWebSocket(ctx, opts) {
    const url = `wss://${formatHostForUrl(opts.host)}:${opts.port}${opts.path}`;
    const agent = new https.Agent({
      ca: opts.caCertPem ?? HOMEWIZARD_CA_CERT_PEM,
      rejectUnauthorized: true,
      checkServerIdentity: (_host, cert) => verifyHomeWizardPeerIdentity(cert, opts.expectedCertId),
    });
    const ws = new WebSocket(url, {
      agent,
      handshakeTimeout: opts.handshakeTimeoutMs ?? DEFAULT_WS_HANDSHAKE_TIMEOUT_MS,
      maxPayload: MAX_RESPONSE_BYTES,
    });

    const errorHandlers: ((err: Error) => void)[] = [];
    const unexpectedHandlers: ((status: number) => void)[] = [];
    let cleaned = false;
    let intentionalClose = false;

    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      ctx.signal.removeEventListener('abort', onAbort);
      agent.destroy();
    };
    const forceTerminate = () => {
      intentionalClose = true;
      try {
        ws.terminate();
      } catch {
        // Ignore already-closed socket errors during teardown.
      }
      cleanup();
    };
    const onAbort = () => forceTerminate();

    // Always attach an error listener before any terminate() call so aborting a CONNECTING
    // handshake never becomes an uncaught EventEmitter 'error' exception.
    ws.on('error', (err) => {
      if (intentionalClose) return;
      const classified = classifyNetworkError(err);
      for (const fn of errorHandlers) fn(classified);
    });
    ws.once('close', cleanup);
    ws.on('unexpected-response', (_req, res) => {
      const status = res.statusCode ?? 0;
      res.resume();
      res.destroy();
      forceTerminate();
      for (const fn of unexpectedHandlers) fn(status);
    });

    if (ctx.signal.aborted) {
      forceTerminate();
    } else {
      ctx.signal.addEventListener('abort', onAbort, { once: true });
    }

    return {
      send(text) {
        if (ws.readyState === WebSocket.OPEN) ws.send(text);
      },
      close() {
        intentionalClose = true;
        ctx.signal.removeEventListener('abort', onAbort);
        if (ws.readyState === WebSocket.CONNECTING) {
          forceTerminate();
        } else if (ws.readyState === WebSocket.OPEN) {
          ws.close();
        } else {
          cleanup();
        }
      },
      terminate() {
        forceTerminate();
      },
      onOpen(fn) {
        ws.on('open', fn);
      },
      onMessage(fn) {
        ws.on('message', (data) => {
          const text =
            typeof data === 'string' ? data : Buffer.isBuffer(data) ? data.toString('utf8') : String(data);
          fn(text);
        });
      },
      onClose(fn) {
        ws.on('close', (code, reason) => fn(code, reason.toString('utf8')));
      },
      onError(fn) {
        errorHandlers.push(fn);
      },
      onUnexpectedResponse(fn) {
        unexpectedHandlers.push(fn);
      },
    };
  },
};
