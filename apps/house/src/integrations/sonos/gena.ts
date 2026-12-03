// HTTP callback server for Sonos UPnP GENA event notifications (`NOTIFY`).
// Binds strictly to a declared listener port (and `ctx.localAddress` when known), caps connections and body size,
// enforces short header/request timeouts, checks source addresses against subscribed speakers, and tracks sockets
// so teardown closes cleanly.
import { randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import { networkInterfaces } from 'node:os';
import type { IntegrationContext } from '../integration.js';

const MAX_NOTIFY_BODY_BYTES = 256 * 1024;
const MIN_CONNECTIONS_CAP = 16;
const HEADERS_TIMEOUT_MS = 5_000;
const REQUEST_TIMEOUT_MS = 10_000;
const KEEP_ALIVE_TIMEOUT_MS = 5_000;
const MAX_HEADERS_COUNT = 64;

export interface GenaNotification {
  sid: string;
  seq: number | null;
  path: string;
  body: string;
  remoteAddress: string | null;
}

export type GenaNotifyAuthResult = 'ok' | 'forbidden' | 'not_found';

export interface GenaServer {
  readonly port: number;
  /** Returns the callback URL for `targetHost`, or `null` if no local address matches the speaker's subnet. */
  callbackUrl(path: string, targetHost: string): string | null;
  /** Updates the concurrent connection cap as the subscription count changes. */
  setMaxConnections(max: number): void;
  close(): Promise<void>;
}

export type GenaServerFactory = (opts: {
  port: number;
  localAddress?: string | null;
  maxConnections?: number;
  authorizeNotify: (meta: {
    path: string;
    sid: string;
    remoteAddress: string | null;
  }) => GenaNotifyAuthResult;
  onNotify: (notification: GenaNotification) => void;
  log: IntegrationContext['log'];
}) => Promise<GenaServer>;

/** Generates an unguessable path token for one GENA subscription callback URL. */
export function createSubscriptionToken(): string {
  return randomBytes(16).toString('hex');
}

/** Normalizes a socket or speaker IP address, stripping IPv4-mapped `::ffff:` prefixes and IPv6 zone ids. */
export function normalizeIpAddress(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let value = raw.trim().replace(/^\[|\]$/g, '');
  const zoneIdx = value.indexOf('%');
  if (zoneIdx >= 0) value = value.slice(0, zoneIdx);
  if (value.toLowerCase().startsWith('::ffff:')) {
    value = value.slice(7);
  }
  const normalized = value.toLowerCase();
  return normalized.length > 0 ? normalized : null;
}

function parseIpv4(ip: string): number | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let out = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number.parseInt(part, 10);
    if (n < 0 || n > 255) return null;
    out = ((out << 8) | n) >>> 0;
  }
  return out;
}

/**
 * Chooses the local address Sonos speakers can reach back on for a given speaker host.
 * Uses `explicitLocalAddress` when the host provided it; otherwise only returns an interface on the speaker's
 * subnet (or loopback for loopback targets), returning `null` rather than advertising an unreachable address.
 */
export function selectCallbackHost(targetHost: string, explicitLocalAddress?: string | null): string | null {
  const explicit = explicitLocalAddress?.trim();
  if (explicit) return explicit;
  if (targetHost === '127.0.0.1' || targetHost === 'localhost' || targetHost === '::1') {
    return '127.0.0.1';
  }

  const targetInt = parseIpv4(targetHost);
  if (targetInt === null) return null;

  const ifaces = networkInterfaces();
  for (const entries of Object.values(ifaces)) {
    if (!entries) continue;
    for (const info of entries) {
      if (info.family !== 'IPv4' || info.internal) continue;
      const addrInt = parseIpv4(info.address);
      const maskInt = parseIpv4(info.netmask);
      if (addrInt !== null && maskInt !== null && (addrInt & maskInt) === (targetInt & maskInt)) {
        return info.address;
      }
    }
  }

  return null;
}

function formatHostForUrl(host: string): string {
  return host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
}

function parseSeqHeader(raw: string | string[] | undefined): number | null {
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (!value) return null;
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const parsed = Number.parseInt(trimmed, 10);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

function handleNotifyRequest(
  req: IncomingMessage,
  res: ServerResponse,
  authorizeNotify: (meta: {
    path: string;
    sid: string;
    remoteAddress: string | null;
  }) => GenaNotifyAuthResult,
  onNotify: (notification: GenaNotification) => void,
  log: IntegrationContext['log'],
): void {
  const remoteAddress = normalizeIpAddress(req.socket.remoteAddress);

  if ((req.method ?? '').toUpperCase() !== 'NOTIFY') {
    res.writeHead(405, { Allow: 'NOTIFY', 'Content-Length': '0' });
    res.end();
    return;
  }

  const rawSid = req.headers.sid;
  const sid = (Array.isArray(rawSid) ? rawSid[0] : rawSid)?.trim() ?? '';
  if (!sid) {
    res.writeHead(412, { 'Content-Length': '0' });
    res.end();
    return;
  }

  let path: string;
  try {
    path = new URL(req.url ?? '/', 'http://localhost').pathname;
  } catch {
    res.writeHead(400, { 'Content-Length': '0' });
    res.end();
    return;
  }

  const verdict = authorizeNotify({ path, sid, remoteAddress });
  if (verdict === 'forbidden') {
    log.warn('sonos GENA NOTIFY rejected from unexpected address', { path, remoteAddress });
    res.writeHead(403, { 'Content-Length': '0' });
    res.end();
    req.resume();
    return;
  }
  if (verdict === 'not_found') {
    res.writeHead(404, { 'Content-Length': '0' });
    res.end();
    req.resume();
    return;
  }

  const seq = parseSeqHeader(req.headers.seq);
  const chunks: Buffer[] = [];
  let bytes = 0;
  let aborted = false;

  req.on('data', (chunk: Buffer | string) => {
    if (aborted) return;
    const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk;
    bytes += buf.length;
    if (bytes > MAX_NOTIFY_BODY_BYTES) {
      aborted = true;
      log.warn('sonos GENA NOTIFY body exceeded limit', {
        path,
        remoteAddress,
        maxBytes: MAX_NOTIFY_BODY_BYTES,
      });
      res.writeHead(413, { 'Content-Length': '0' });
      res.end();
      req.destroy();
      return;
    }
    chunks.push(buf);
  });

  req.on('end', () => {
    if (aborted) return;
    const body = Buffer.concat(chunks).toString('utf8');
    res.writeHead(200, { 'Content-Length': '0' });
    res.end();
    try {
      onNotify({ sid, seq, path, body, remoteAddress });
    } catch (err) {
      log.warn('sonos GENA notification handler failed', {
        err: err instanceof Error ? err.message : String(err),
      });
    }
  });

  req.on('error', () => {
    if (!res.writableEnded) {
      res.writeHead(400, { 'Content-Length': '0' });
      res.end();
    }
  });
}

/** Starts a local HTTP server receiving UPnP GENA `NOTIFY` callbacks on `opts.port` and `opts.localAddress` when set. */
export async function startHttpGenaServer(opts: {
  port: number;
  localAddress?: string | null;
  maxConnections?: number;
  authorizeNotify: (meta: {
    path: string;
    sid: string;
    remoteAddress: string | null;
  }) => GenaNotifyAuthResult;
  onNotify: (notification: GenaNotification) => void;
  log: IntegrationContext['log'];
}): Promise<GenaServer> {
  const sockets = new Set<Socket>();
  let maxConnections = Math.max(MIN_CONNECTIONS_CAP, opts.maxConnections ?? MIN_CONNECTIONS_CAP);
  const server = createServer((req, res) => {
    handleNotifyRequest(req, res, opts.authorizeNotify, opts.onNotify, opts.log);
  });

  server.headersTimeout = HEADERS_TIMEOUT_MS;
  server.requestTimeout = REQUEST_TIMEOUT_MS;
  server.keepAliveTimeout = KEEP_ALIVE_TIMEOUT_MS;
  server.maxHeadersCount = MAX_HEADERS_COUNT;
  server.maxConnections = maxConnections;

  server.on('connection', (socket: Socket) => {
    if (sockets.size >= maxConnections) {
      opts.log.warn('sonos GENA callback connection cap reached', { maxConnections });
      socket.destroy();
      return;
    }
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });

  const bindHost = opts.localAddress?.trim() || '0.0.0.0';

  await new Promise<void>((resolve, reject) => {
    const onError = (err: Error) => {
      server.off('listening', onListening);
      reject(err);
    };
    const onListening = () => {
      server.off('error', onError);
      resolve();
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(opts.port, bindHost);
  });

  const addr = server.address() as AddressInfo | null;
  const boundPort = addr?.port ?? opts.port;

  let closed = false;
  return {
    port: boundPort,
    callbackUrl(path: string, targetHost: string): string | null {
      const host = selectCallbackHost(targetHost, opts.localAddress);
      if (!host) return null;
      const normalizedPath = path.startsWith('/') ? path : `/${path}`;
      return `http://${formatHostForUrl(host)}:${boundPort}${normalizedPath}`;
    },
    setMaxConnections(max: number): void {
      maxConnections = Math.max(MIN_CONNECTIONS_CAP, Math.floor(max));
      server.maxConnections = maxConnections;
    },
    async close(): Promise<void> {
      if (closed) return;
      closed = true;
      for (const socket of sockets) socket.destroy();
      sockets.clear();
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
      });
    },
  };
}
