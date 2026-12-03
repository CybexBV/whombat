// HTTP callback server for Sonos UPnP GENA event notifications (`NOTIFY`).
// Binds to a port from the house service's listener block (`ctx.listenerPorts`) and tracks open sockets so teardown
// closes cleanly without hanging on keep-alive connections.
import { randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import { networkInterfaces } from 'node:os';
import type { IntegrationContext } from '../integration.js';

const MAX_NOTIFY_BODY_BYTES = 256 * 1024;

export interface GenaNotification {
  sid: string;
  seq: number | null;
  path: string;
  body: string;
}

export interface GenaServer {
  readonly port: number;
  callbackUrl(path: string, targetHost: string): string;
  close(): Promise<void>;
}

export type GenaServerFactory = (opts: {
  port: number;
  localAddress?: string;
  onNotify: (notification: GenaNotification) => void;
  log: IntegrationContext['log'];
}) => Promise<GenaServer>;

/** Generates an unguessable path token for one GENA subscription callback URL. */
export function createSubscriptionToken(): string {
  return randomBytes(16).toString('hex');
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

/** Chooses the local IPv4 address Sonos speakers can reach back on for a given speaker host. */
export function selectCallbackHost(targetHost: string, explicitLocalAddress?: string): string {
  if (explicitLocalAddress?.trim()) return explicitLocalAddress.trim();
  if (targetHost === '127.0.0.1' || targetHost === 'localhost' || targetHost === '::1') {
    return '127.0.0.1';
  }

  const targetInt = parseIpv4(targetHost);
  const ifaces = networkInterfaces();
  let firstExternalIpv4: string | null = null;

  for (const entries of Object.values(ifaces)) {
    if (!entries) continue;
    for (const info of entries) {
      if (info.family !== 'IPv4' || info.internal) continue;
      if (!firstExternalIpv4) firstExternalIpv4 = info.address;
      if (targetInt !== null) {
        const addrInt = parseIpv4(info.address);
        const maskInt = parseIpv4(info.netmask);
        if (addrInt !== null && maskInt !== null && (addrInt & maskInt) === (targetInt & maskInt)) {
          return info.address;
        }
      }
    }
  }

  return firstExternalIpv4 ?? '127.0.0.1';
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
  onNotify: (notification: GenaNotification) => void,
  log: IntegrationContext['log'],
): void {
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
      onNotify({ sid, seq, path, body });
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

/** Starts a local HTTP server receiving UPnP GENA `NOTIFY` callbacks on `opts.port` (0 picks an ephemeral port). */
export async function startHttpGenaServer(opts: {
  port: number;
  localAddress?: string;
  onNotify: (notification: GenaNotification) => void;
  log: IntegrationContext['log'];
}): Promise<GenaServer> {
  const sockets = new Set<Socket>();
  const server = createServer((req, res) => {
    handleNotifyRequest(req, res, opts.onNotify, opts.log);
  });

  server.on('connection', (socket: Socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });

  const bindHost =
    opts.localAddress === '127.0.0.1' || opts.localAddress === '::1' ? opts.localAddress : '0.0.0.0';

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
    callbackUrl(path: string, targetHost: string): string {
      const host = formatHostForUrl(selectCallbackHost(targetHost, opts.localAddress));
      const normalizedPath = path.startsWith('/') ? path : `/${path}`;
      return `http://${host}:${boundPort}${normalizedPath}`;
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
