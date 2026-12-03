// Shared ref-counted HTTP callback server for Sonos UPnP GENA event notifications (`NOTIFY`).
// Listener ports are handed out per integration, not per instance, so multiple Sonos households share one
// module-level HTTP server per allocated port. Each instance registers under its own random path prefix
// (`/sonos/<instanceToken>/...`); unregistering removes only that instance's registration and tears down
// the port server when the last instance leaves. Enforces connection and body caps, short timeouts, and
// source-IP checks against subscribed speakers, and evicts broken servers on late listen errors.
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import { networkInterfaces } from 'node:os';
import type { IntegrationContext } from '../integration.js';

const MAX_NOTIFY_BODY_BYTES = 256 * 1024;
const MIN_CONNECTIONS_CAP = 16;
const HEADERS_TIMEOUT_MS = 5_000;
const REQUEST_TIMEOUT_MS = 10_000;
const KEEP_ALIVE_TIMEOUT_MS = 5_000;
const MAX_HEADERS_COUNT = 64;
const INSTANCE_PATH_RE = /^\/sonos\/([a-zA-Z0-9_-]{16,128})(?:\/|$)/;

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
  /** Updates this instance's share of the concurrent connection cap as its subscription count changes. */
  setMaxConnections(max: number): void;
  /** Unregisters this instance from the shared port listener (closing the server when the last leaves). */
  close(): Promise<void>;
}

export type GenaServerFactory = (opts: {
  port: number;
  instanceToken?: string;
  localAddress?: string | null;
  maxConnections?: number;
  authorizeNotify: (meta: {
    path: string;
    sid: string;
    remoteAddress: string | null;
  }) => GenaNotifyAuthResult;
  onNotify: (notification: GenaNotification) => void;
  onListenError?: (err: Error) => void;
  log: IntegrationContext['log'];
}) => Promise<GenaServer>;

export interface GenaHubEntry {
  instanceToken: string;
  localAddress?: string | null;
  maxConnections?: number;
  authorizeNotify: (meta: {
    path: string;
    sid: string;
    remoteAddress: string | null;
  }) => GenaNotifyAuthResult;
  onNotify: (notification: GenaNotification) => void;
  onListenError?: (err: Error) => void;
  log: IntegrationContext['log'];
}

export interface GenaHubRegistration {
  readonly instanceToken: string;
  /** Resolves with the bound port once the shared server on this port is listening. */
  waitForReady(): Promise<number>;
  /** Returns the callback URL for `targetHost`, or `null` if no local address matches the speaker's subnet. */
  callbackUrl(path: string, targetHost: string): string | null;
  /** Updates this registration's share of the concurrent connection cap. */
  setMaxConnections(max: number): void;
  /** Removes only this registration; tears down the port listener when the last registration leaves. */
  unregister(): Promise<void>;
}

export interface ManagedGenaHub {
  register(port: number, entry: GenaHubEntry): GenaHubRegistration;
  waitForPort(port: number): Promise<number>;
  activeServerCount(): number;
  registrationCount(port: number): number;
}

/** Generates an unguessable path token for one Sonos instance prefix or GENA subscription callback URL. */
export function createSubscriptionToken(): string {
  return randomBytes(16).toString('hex');
}

/** Extracts the per-instance token from a `/sonos/<instanceToken>/...` path, or null if absent/invalid. */
export function extractInstanceToken(pathname: string): string | null {
  const match = INSTANCE_PATH_RE.exec(pathname);
  return match?.[1] ?? null;
}

/** Constant-time comparison for per-instance GENA path tokens. */
export function tokensEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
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

interface StoredEntry {
  token: string;
  entry: GenaHubEntry;
  maxConnections: number;
}

interface PortServerState {
  port: number;
  boundPort: number;
  server: Server;
  entries: Map<string, StoredEntry>;
  sockets: Set<Socket>;
  maxConnections: number;
  listening: boolean;
  closed: boolean;
  ready: Promise<number>;
  closePromise: Promise<void> | null;
  log: IntegrationContext['log'];
}

function findEntryByToken(
  entries: ReadonlyMap<string, StoredEntry>,
  instanceToken: string,
): StoredEntry | null {
  for (const stored of entries.values()) {
    if (tokensEqual(stored.token, instanceToken)) return stored;
  }
  return null;
}

function recomputeMaxConnections(state: PortServerState): void {
  let total = 0;
  for (const stored of state.entries.values()) {
    total += stored.maxConnections;
  }
  const nextCap = Math.max(MIN_CONNECTIONS_CAP, Math.floor(total));
  state.maxConnections = nextCap;
  state.server.maxConnections = nextCap;
}

function handleNotifyRequest(req: IncomingMessage, res: ServerResponse, state: PortServerState): void {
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

  const instanceToken = extractInstanceToken(path);
  if (!instanceToken) {
    res.writeHead(404, { 'Content-Length': '0' });
    res.end();
    req.resume();
    return;
  }

  const stored = findEntryByToken(state.entries, instanceToken);
  if (!stored) {
    res.writeHead(404, { 'Content-Length': '0' });
    res.end();
    req.resume();
    return;
  }

  const { entry } = stored;
  const verdict = entry.authorizeNotify({ path, sid, remoteAddress });
  if (verdict === 'forbidden') {
    entry.log.warn('sonos GENA NOTIFY rejected from unexpected address', { path, remoteAddress });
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
      entry.log.warn('sonos GENA NOTIFY body exceeded limit', {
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
    // Refuse dispatch if this registration was removed or replaced while the request body streamed in.
    if (state.entries.get(stored.token) !== stored) {
      res.writeHead(404, { 'Content-Length': '0' });
      res.end();
      return;
    }
    const body = Buffer.concat(chunks).toString('utf8');
    res.writeHead(200, { 'Content-Length': '0' });
    res.end();
    try {
      entry.onNotify({ sid, seq, path, body, remoteAddress });
    } catch (err) {
      entry.log.warn('sonos GENA notification handler failed', {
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

function teardownPortServer(
  serversByPort: Map<number, PortServerState>,
  closingByPort: Map<number, Promise<void>>,
  port: number,
  state: PortServerState,
): Promise<void> {
  if (serversByPort.get(port) === state) {
    serversByPort.delete(port);
  }
  if (state.closePromise) return state.closePromise;
  state.closed = true;

  for (const sock of state.sockets) {
    try {
      sock.destroy();
    } catch {
      // Ignore socket close errors during teardown.
    }
  }
  state.sockets.clear();

  const closePromise = new Promise<void>((resolve) => {
    if (!state.server.listening) {
      try {
        state.server.close();
      } catch {
        // Ignore close on non-listening server.
      }
      resolve();
      return;
    }
    try {
      state.server.close(() => resolve());
    } catch {
      resolve();
    }
  }).finally(() => {
    if (closingByPort.get(port) === closePromise) {
      closingByPort.delete(port);
    }
  });

  state.closePromise = closePromise;
  closingByPort.set(port, closePromise);
  return closePromise;
}

function ensurePortServer(
  serversByPort: Map<number, PortServerState>,
  closingByPort: Map<number, Promise<void>>,
  port: number,
  bindHost: string,
  initialCap: number,
  log: IntegrationContext['log'],
): { state: PortServerState | null; error?: Error } {
  const existing = serversByPort.get(port);
  if (existing && !existing.closed) {
    return { state: existing };
  }

  let resolveReady: (boundPort: number) => void = () => {};
  let rejectReady: (err: Error) => void = () => {};
  let readySettled = false;
  const ready = new Promise<number>((resolve, reject) => {
    resolveReady = (bound) => {
      if (readySettled) return;
      readySettled = true;
      resolve(bound);
    };
    rejectReady = (err) => {
      if (readySettled) return;
      readySettled = true;
      reject(err);
    };
  });
  // Prevent unhandled rejection when callers use synchronous `register()` with `onListenError`.
  ready.catch(() => {});

  const entries = new Map<string, StoredEntry>();
  const sockets = new Set<Socket>();
  const maxConnections = Math.max(MIN_CONNECTIONS_CAP, Math.floor(initialCap));

  const server = createServer((req, res) => {
    handleNotifyRequest(req, res, portState);
  });

  const portState: PortServerState = {
    port,
    boundPort: port,
    server,
    entries,
    sockets,
    maxConnections,
    listening: false,
    closed: false,
    ready,
    closePromise: null,
    log,
  };

  server.headersTimeout = HEADERS_TIMEOUT_MS;
  server.requestTimeout = REQUEST_TIMEOUT_MS;
  server.keepAliveTimeout = KEEP_ALIVE_TIMEOUT_MS;
  server.maxHeadersCount = MAX_HEADERS_COUNT;
  server.maxConnections = maxConnections;

  server.on('connection', (socket: Socket) => {
    if (portState.sockets.size >= portState.maxConnections) {
      portState.log.warn('sonos GENA callback connection cap reached', {
        maxConnections: portState.maxConnections,
      });
      socket.destroy();
      return;
    }
    portState.sockets.add(socket);
    socket.on('close', () => portState.sockets.delete(socket));
  });

  server.on('clientError', (_err, socket) => {
    if (socket.writable) {
      socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
    } else {
      socket.destroy();
    }
  });

  server.on('listening', () => {
    portState.listening = true;
    const addr = server.address();
    const bound = addr && typeof addr === 'object' ? (addr as AddressInfo).port : port;
    portState.boundPort = bound;
    resolveReady(bound);
  });

  server.on('error', (err: Error) => {
    portState.log.warn('sonos GENA callback listener failed', {
      port,
      err: err.message,
    });
    if (!portState.listening || !server.listening) {
      // Late listen failure (e.g. EADDRINUSE): drop the broken server from the map so future registrations
      // can retry, and notify every registered instance so each falls back cleanly to polling.
      const registered = [...portState.entries.values()];
      void teardownPortServer(serversByPort, closingByPort, port, portState);
      rejectReady(err);
      for (const stored of registered) {
        try {
          stored.entry.onListenError?.(err);
        } catch {
          // Ignore callback errors during listener failure cleanup.
        }
      }
    }
  });

  try {
    server.listen(port, bindHost);
  } catch (err) {
    const error = err instanceof Error ? err : new Error(String(err));
    portState.log.warn('sonos GENA callback listen threw', {
      port,
      err: error.message,
    });
    rejectReady(error);
    return { state: null, error };
  }

  serversByPort.set(port, portState);
  return { state: portState };
}

function createHubOverMaps(
  serversByPort: Map<number, PortServerState>,
  closingByPort: Map<number, Promise<void>>,
): ManagedGenaHub {
  return {
    register(port, entry) {
      const bindHost = entry.localAddress?.trim() || '0.0.0.0';
      const initialCap = Math.max(
        MIN_CONNECTIONS_CAP,
        Math.floor(entry.maxConnections ?? MIN_CONNECTIONS_CAP),
      );
      const { state, error } = ensurePortServer(
        serversByPort,
        closingByPort,
        port,
        bindHost,
        initialCap,
        entry.log,
      );

      if (!state) {
        const listenErr = error ?? new Error(`Unable to listen on port ${port}`);
        try {
          entry.onListenError?.(listenErr);
        } catch {
          // Ignore callback error.
        }
        return {
          instanceToken: entry.instanceToken,
          waitForReady: () => Promise.reject(listenErr),
          callbackUrl: () => null,
          setMaxConnections() {},
          async unregister() {},
        };
      }

      const stored: StoredEntry = {
        token: entry.instanceToken,
        entry,
        maxConnections: initialCap,
      };
      state.entries.set(entry.instanceToken, stored);
      recomputeMaxConnections(state);

      let unregistered = false;
      return {
        instanceToken: entry.instanceToken,
        waitForReady: () => state.ready,
        callbackUrl(path: string, targetHost: string): string | null {
          const host = selectCallbackHost(targetHost, entry.localAddress);
          if (!host) return null;
          const normalizedPath = path.startsWith('/') ? path : `/${path}`;
          return `http://${formatHostForUrl(host)}:${state.boundPort}${normalizedPath}`;
        },
        setMaxConnections(max: number): void {
          if (unregistered || state.closed) return;
          stored.maxConnections = Math.max(MIN_CONNECTIONS_CAP, Math.floor(max));
          if (state.entries.get(stored.token) === stored) {
            recomputeMaxConnections(state);
          }
        },
        async unregister(): Promise<void> {
          if (unregistered) return;
          unregistered = true;
          // Remove only our exact registration; a newer registration with the same token stays intact.
          if (state.entries.get(stored.token) === stored) {
            state.entries.delete(stored.token);
          }
          if (state.entries.size === 0 && serversByPort.get(port) === state) {
            await teardownPortServer(serversByPort, closingByPort, port, state);
          } else if (!state.closed) {
            recomputeMaxConnections(state);
          }
        },
      };
    },

    waitForPort(port) {
      const state = serversByPort.get(port);
      if (!state) return Promise.reject(new Error(`No listener active for port ${port}`));
      return state.ready;
    },

    activeServerCount() {
      return serversByPort.size;
    },

    registrationCount(port) {
      return serversByPort.get(port)?.entries.size ?? 0;
    },
  };
}

// Module-level shared listener registry: all Sonos instances in the process share one HTTP server per port.
const sharedServersByPort = new Map<number, PortServerState>();
const sharedClosingByPort = new Map<number, Promise<void>>();
const sharedGenaHub = createHubOverMaps(sharedServersByPort, sharedClosingByPort);

/** Creates an isolated shared-port GENA hub (used by local-port hub tests). */
export function createGenaHub(): ManagedGenaHub {
  return createHubOverMaps(new Map<number, PortServerState>(), new Map<number, Promise<void>>());
}

/** Returns the module-level ref-counted GENA callback hub shared across Sonos instances. */
export function getSharedGenaHub(): ManagedGenaHub {
  return sharedGenaHub;
}

/**
 * Registers one Sonos instance on the module-level shared GENA HTTP listener for `opts.port`, awaiting
 * initial bind readiness so callback URLs carry the actual bound port.
 */
export async function startHttpGenaServer(opts: {
  port: number;
  instanceToken?: string;
  localAddress?: string | null;
  maxConnections?: number;
  authorizeNotify: (meta: {
    path: string;
    sid: string;
    remoteAddress: string | null;
  }) => GenaNotifyAuthResult;
  onNotify: (notification: GenaNotification) => void;
  onListenError?: (err: Error) => void;
  log: IntegrationContext['log'];
}): Promise<GenaServer> {
  // Wait for any in-flight teardown on this port to finish releasing the socket before rebinding.
  const pendingClose = sharedClosingByPort.get(opts.port);
  if (pendingClose) {
    await pendingClose;
  }

  let readySettled = false;
  const reg = sharedGenaHub.register(opts.port, {
    instanceToken: opts.instanceToken ?? createSubscriptionToken(),
    localAddress: opts.localAddress,
    maxConnections: opts.maxConnections,
    authorizeNotify: opts.authorizeNotify,
    onNotify: opts.onNotify,
    onListenError(err) {
      if (readySettled) {
        opts.onListenError?.(err);
      }
    },
    log: opts.log,
  });

  let boundPort: number;
  try {
    boundPort = await reg.waitForReady();
    readySettled = true;
  } catch (err) {
    readySettled = true;
    await reg.unregister();
    throw err;
  }

  return {
    port: boundPort,
    callbackUrl: (path, targetHost) => reg.callbackUrl(path, targetHost),
    setMaxConnections: (max) => reg.setMaxConnections(max),
    close: () => reg.unregister(),
  };
}
