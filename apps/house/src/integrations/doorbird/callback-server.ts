// Small local HTTP callback server for DoorBird HTTP favorite pushes.
// Binds a port from the house service's listener block, validates a per-instance random path token
// in constant time, and closes cleanly on stop() or ctx.signal abort.
import { timingSafeEqual } from 'node:crypto';
import http from 'node:http';
import os from 'node:os';
import type { IntegrationContext } from '../integration.js';
import type { DoorBirdCallbackEvent } from './types.js';

export interface CallbackServer {
  readonly port: number;
  urlForDoorbell(param: string): string;
  urlForMotion(): string;
  close(): Promise<void>;
}

export interface StartCallbackServerOptions {
  port: number;
  localAddress: string;
  bindHost?: string;
  token: string;
  onEvent: (event: DoorBirdCallbackEvent) => void;
  log: IntegrationContext['log'];
}

export type CallbackServerFactory = (options: StartCallbackServerOptions) => Promise<CallbackServer>;

function formatUrlHost(address: string): string {
  return address.includes(':') && !address.startsWith('[') ? `[${address}]` : address;
}

function tokensMatch(actual: string, expected: string): boolean {
  const a = Buffer.from(actual, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/** Parses an incoming DoorBird callback path (`/doorbird/<token>/motion` or `/doorbird/<token>/doorbell/<param>`). */
export function parseCallbackPath(
  rawUrl: string | undefined,
  expectedToken: string,
): DoorBirdCallbackEvent | null {
  if (!rawUrl) return null;
  let pathname: string;
  try {
    pathname = new URL(rawUrl, 'http://localhost').pathname;
  } catch {
    return null;
  }
  const parts = pathname.split('/').filter(Boolean);
  if (parts.length < 3 || parts.length > 4) return null;
  if (parts[0] !== 'doorbird') return null;

  const token = parts[1] ?? '';
  if (!tokensMatch(token, expectedToken)) return null;

  const kind = parts[2];
  if (kind === 'motion' && parts.length === 3) {
    return { kind: 'motion' };
  }
  if (kind === 'doorbell') {
    const rawParam = parts[3] ? decodeURIComponent(parts[3]).trim() : '1';
    if (!rawParam || rawParam.length > 32) return null;
    return { kind: 'doorbell', param: rawParam };
  }
  return null;
}

/** Starts the lightweight HTTP callback server on the allocated listener port. */
export async function startCallbackServer(options: StartCallbackServerOptions): Promise<CallbackServer> {
  const server = http.createServer((req, res) => {
    const method = (req.method ?? 'GET').toUpperCase();
    // Drain any unexpected body so connections can close cleanly.
    req.resume();

    if (method !== 'GET' && method !== 'POST') {
      res.statusCode = 405;
      res.end();
      return;
    }

    const event = parseCallbackPath(req.url, options.token);
    if (!event) {
      res.statusCode = 404;
      res.end();
      return;
    }

    res.statusCode = 204;
    res.end();
    try {
      options.onEvent(event);
    } catch (err) {
      options.log.error('doorbird: callback handler failed', {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });

  server.requestTimeout = 10_000;
  server.headersTimeout = 5_000;
  server.keepAliveTimeout = 5_000;

  const bindHost = options.bindHost ?? '0.0.0.0';
  const boundPort = await new Promise<number>((resolve, reject) => {
    const onError = (err: Error) => {
      server.off('listening', onListening);
      reject(err);
    };
    const onListening = () => {
      server.off('error', onError);
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        reject(new Error('callback server did not bind a TCP port'));
        return;
      }
      resolve(addr.port);
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(options.port, bindHost);
  });

  const urlHost = formatUrlHost(options.localAddress);
  const base = `http://${urlHost}:${boundPort}/doorbird/${options.token}`;
  let closed = false;

  return {
    port: boundPort,
    urlForDoorbell(param: string) {
      return `${base}/doorbell/${encodeURIComponent(param)}`;
    },
    urlForMotion() {
      return `${base}/motion`;
    },
    async close() {
      if (closed) return;
      closed = true;
      await new Promise<void>((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      });
    },
  };
}

function ipv4PrefixMatchScore(a: string, b: string): number {
  const pa = a.split('.');
  const pb = b.split('.');
  if (pa.length !== 4 || pb.length !== 4) return 0;
  let score = 0;
  for (let i = 0; i < 4; i++) {
    if (pa[i] === pb[i]) score++;
    else break;
  }
  return score;
}

/**
 * Picks the local IP address a DoorBird on the LAN can call back to:
 * prefers `ctx.localAddress` when provided by the house service, falling back to a non-internal
 * IPv4 interface address closest to `deviceHost`.
 */
export function resolveLocalAddress(ctx: IntegrationContext, deviceHost: string): string | null {
  const explicit = ctx.localAddress?.trim();
  if (explicit) return explicit;
  const ifaces = os.networkInterfaces();
  const candidates: string[] = [];
  for (const entries of Object.values(ifaces)) {
    if (!entries) continue;
    for (const entry of entries) {
      if (entry.internal || entry.family !== 'IPv4') continue;
      if (entry.address.startsWith('169.254.')) continue;
      candidates.push(entry.address);
    }
  }
  if (candidates.length === 0) return null;
  if (/^\d+\.\d+\.\d+\.\d+$/.test(deviceHost)) {
    candidates.sort((a, b) => ipv4PrefixMatchScore(b, deviceHost) - ipv4PrefixMatchScore(a, deviceHost));
  }
  return candidates[0] ?? null;
}
