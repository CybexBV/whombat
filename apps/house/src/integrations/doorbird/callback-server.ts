// Small local HTTP callback server for DoorBird HTTP favorite pushes.
// Binds a port from the house service's listener block, accepts callbacks only from the station's
// own IP address, validates a per-instance random path token in constant time, never throws on
// malformed percent-encoding, and closes cleanly on stop() or ctx.signal abort.
import { timingSafeEqual } from 'node:crypto';
import dns from 'node:dns/promises';
import http from 'node:http';
import net from 'node:net';
import type { IntegrationContext } from '../integration.js';
import type { DoorBirdCallbackEvent } from './types.js';

export interface CallbackServer {
  readonly port: number;
  readonly localAddress: string;
  urlForDoorbell(param: string): string;
  urlForMotion(): string;
  close(): Promise<void>;
}

export type HostAddressResolver = (host: string) => Promise<string[]>;

export interface StartCallbackServerOptions {
  port: number;
  localAddress: string;
  /** Station host (IP literal or hostname) whose requests are allowed to trigger callbacks. */
  allowedHost: string;
  bindHost?: string;
  token: string;
  onEvent: (event: DoorBirdCallbackEvent) => void;
  log: IntegrationContext['log'];
  resolveHostAddresses?: HostAddressResolver;
}

export type CallbackServerFactory = (options: StartCallbackServerOptions) => Promise<CallbackServer>;

const HOST_CACHE_TTL_MS = 60_000;

function formatUrlHost(address: string): string {
  return address.includes(':') && !address.startsWith('[') ? `[${address}]` : address;
}

/** Normalizes remote socket addresses (strips IPv4-mapped `::ffff:` prefix and IPv6 zone IDs). */
export function normalizeIpAddress(raw: string | undefined | null): string | null {
  if (!raw) return null;
  let addr = raw.trim().toLowerCase();
  if (!addr) return null;
  if (addr.startsWith('[') && addr.endsWith(']')) {
    addr = addr.slice(1, -1);
  }
  const zoneIdx = addr.indexOf('%');
  if (zoneIdx >= 0) {
    addr = addr.slice(0, zoneIdx);
  }
  if (addr.startsWith('::ffff:')) {
    const mapped = addr.slice('::ffff:'.length);
    if (net.isIPv4(mapped)) return mapped;
  }
  return addr;
}

function tokensMatch(actual: string, expected: string): boolean {
  const a = Buffer.from(actual, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/**
 * Parses an incoming DoorBird callback path (`/doorbird/<token>/motion` or
 * `/doorbird/<token>/doorbell/<param>`). Returns null on malformed percent-encoding or bad paths.
 */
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
    let rawParam = '1';
    if (parts[3] !== undefined) {
      try {
        rawParam = decodeURIComponent(parts[3]).trim();
      } catch {
        return null;
      }
    }
    if (!rawParam || rawParam.length > 32) return null;
    return { kind: 'doorbell', param: rawParam };
  }
  return null;
}

async function defaultResolveHostAddresses(host: string): Promise<string[]> {
  const records = await dns.lookup(host, { all: true });
  return records.map((r) => r.address);
}

/** Starts the lightweight HTTP callback server on the allocated listener port. */
export async function startCallbackServer(options: StartCallbackServerOptions): Promise<CallbackServer> {
  const normalizedAllowed = normalizeIpAddress(options.allowedHost);
  const allowedIsIp = normalizedAllowed !== null && net.isIP(normalizedAllowed) !== 0;
  const resolveHost = options.resolveHostAddresses ?? defaultResolveHostAddresses;
  let cachedResolved: { expiresAt: number; ips: Set<string> } | null = null;

  const isAllowedPeer = async (remoteAddress: string | undefined): Promise<boolean> => {
    const peer = normalizeIpAddress(remoteAddress);
    if (!peer || !normalizedAllowed) return false;
    if (allowedIsIp) return peer === normalizedAllowed;

    const now = Date.now();
    if (!cachedResolved || now >= cachedResolved.expiresAt) {
      try {
        const addrs = await resolveHost(options.allowedHost);
        const ips = new Set<string>();
        for (const a of addrs) {
          const norm = normalizeIpAddress(a);
          if (norm) ips.add(norm);
        }
        cachedResolved = { expiresAt: now + HOST_CACHE_TTL_MS, ips };
      } catch (err) {
        options.log.warn('doorbird: unable to resolve station hostname for callback check', {
          host: options.allowedHost,
          error: err instanceof Error ? err.message : String(err),
        });
        return false;
      }
    }
    return cachedResolved.ips.has(peer);
  };

  const handleRequest = async (req: http.IncomingMessage, res: http.ServerResponse) => {
    const method = (req.method ?? 'GET').toUpperCase();
    // Drain any unexpected body so connections can close cleanly.
    req.resume();

    if (!(await isAllowedPeer(req.socket.remoteAddress))) {
      res.statusCode = 403;
      res.end();
      return;
    }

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
  };

  const server = http.createServer((req, res) => {
    void handleRequest(req, res).catch((err: unknown) => {
      options.log.error('doorbird: callback request failed', {
        error: err instanceof Error ? err.message : String(err),
      });
      if (!res.writableEnded) {
        res.statusCode = 500;
        res.end();
      }
    });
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
    localAddress: options.localAddress,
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

/**
 * Returns the home-network callback address only when explicitly supplied by the house service host.
 * Never guesses from host network interfaces.
 */
export function resolveLocalAddress(ctx: IntegrationContext): string | null {
  const explicit = ctx.localAddress?.trim();
  return explicit || null;
}
