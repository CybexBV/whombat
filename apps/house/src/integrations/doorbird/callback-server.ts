// Shared per-port local HTTP callback listener for DoorBird HTTP favorite pushes.
// Listener ports are allocated per integration (not per instance), so every DoorBird instance shares
// one ref-counted HTTP server per port at module level, routed by each instance's random path token
// (`/doorbird/<token>/...`). Each registration validates its own station IP, never throws on malformed
// percent-encoding, removes only its own entry on unregister, and drops broken servers on late listen errors.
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

export interface CallbackRegistration {
  /** Per-instance random path token routed under `/doorbird/<token>/...`. */
  token: string;
  /** Station host (IP literal or hostname) whose requests are allowed to trigger callbacks. */
  allowedHost: string;
  onEvent: (event: DoorBirdCallbackEvent) => void;
  onListenError?: (err: Error) => void;
  resolveHostAddresses?: HostAddressResolver;
  log?: IntegrationContext['log'];
}

export interface CallbackHubOptions {
  bindHost?: string;
}

export interface DoorBirdCallbackHub {
  /**
   * Registers one DoorBird instance on the shared HTTP listener for `port`.
   * Starts the port's HTTP server on first registration and closes it when the last registration unregisters.
   * The returned unregister function removes only this exact registration.
   */
  register(port: number, registration: CallbackRegistration): () => Promise<void>;
  /** Resolves with the bound TCP port once listening, or rejects on listen failure. */
  waitForPort(port: number): Promise<number>;
  /** Number of currently open port servers managed by this hub. */
  activeServerCount(): number;
}

export interface StartCallbackServerOptions {
  port: number;
  localAddress: string;
  /** Station host (IP literal or hostname) whose requests are allowed to trigger callbacks. */
  allowedHost: string;
  bindHost?: string;
  token: string;
  onEvent: (event: DoorBirdCallbackEvent) => void;
  onListenError?: (err: Error) => void;
  log: IntegrationContext['log'];
  resolveHostAddresses?: HostAddressResolver;
  hub?: DoorBirdCallbackHub;
}

export type CallbackServerFactory = (options: StartCallbackServerOptions) => Promise<CallbackServer>;

const HOST_CACHE_TTL_MS = 60_000;

interface StoredEntry {
  key: string;
  entry: CallbackRegistration;
  log: IntegrationContext['log'];
  isAllowedPeer: (remoteAddress: string | undefined) => Promise<boolean>;
}

interface PortServerState {
  port: number;
  server: http.Server;
  entries: Map<string, StoredEntry>;
  listening: boolean;
  closed: boolean;
  ready: Promise<number>;
  closePromise: Promise<void> | null;
}

const sharedServersByPort = new Map<number, PortServerState>();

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

function parseCallbackRequest(
  rawUrl: string | undefined,
): { token: string; event: DoorBirdCallbackEvent } | null {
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
  if (!token) return null;

  const kind = parts[2];
  if (kind === 'motion' && parts.length === 3) {
    return { token, event: { kind: 'motion' } };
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
    return { token, event: { kind: 'doorbell', param: rawParam } };
  }
  return null;
}

/**
 * Parses an incoming DoorBird callback path (`/doorbird/<token>/motion` or
 * `/doorbird/<token>/doorbell/<param>`). Returns null on malformed percent-encoding or bad paths.
 */
export function parseCallbackPath(
  rawUrl: string | undefined,
  expectedToken: string,
): DoorBirdCallbackEvent | null {
  const parsed = parseCallbackRequest(rawUrl);
  if (!parsed || !tokensMatch(parsed.token, expectedToken)) return null;
  return parsed.event;
}

async function defaultResolveHostAddresses(host: string): Promise<string[]> {
  const records = await dns.lookup(host, { all: true });
  return records.map((r) => r.address);
}

function createPeerChecker(
  allowedHost: string,
  log: IntegrationContext['log'],
  resolveHostAddresses?: HostAddressResolver,
): (remoteAddress: string | undefined) => Promise<boolean> {
  const normalizedAllowed = normalizeIpAddress(allowedHost);
  const allowedIsIp = normalizedAllowed !== null && net.isIP(normalizedAllowed) !== 0;
  const resolveHost = resolveHostAddresses ?? defaultResolveHostAddresses;
  let cachedResolved: { expiresAt: number; ips: Set<string> } | null = null;

  return async (remoteAddress: string | undefined): Promise<boolean> => {
    const peer = normalizeIpAddress(remoteAddress);
    if (!peer || !normalizedAllowed) return false;
    if (allowedIsIp) return peer === normalizedAllowed;

    const now = Date.now();
    if (!cachedResolved || now >= cachedResolved.expiresAt) {
      try {
        const addrs = await resolveHost(allowedHost);
        const ips = new Set<string>();
        for (const a of addrs) {
          const norm = normalizeIpAddress(a);
          if (norm) ips.add(norm);
        }
        cachedResolved = { expiresAt: now + HOST_CACHE_TTL_MS, ips };
      } catch (err) {
        log.warn('doorbird: unable to resolve station hostname for callback check', {
          host: allowedHost,
          error: err instanceof Error ? err.message : String(err),
        });
        return false;
      }
    }
    return cachedResolved.ips.has(peer);
  };
}

function findEntryByToken(entries: ReadonlyMap<string, StoredEntry>, token: string): StoredEntry | null {
  for (const stored of entries.values()) {
    if (tokensMatch(token, stored.entry.token)) return stored;
  }
  return null;
}

function closePortServer(
  serversByPort: Map<number, PortServerState>,
  port: number,
  state: PortServerState,
): Promise<void> {
  if (serversByPort.get(port) === state) {
    serversByPort.delete(port);
  }
  if (state.closePromise) return state.closePromise;
  state.closed = true;
  state.closePromise = new Promise<void>((resolve) => {
    try {
      state.server.closeAllConnections?.();
      state.server.close(() => resolve());
    } catch {
      resolve();
    }
  });
  return state.closePromise;
}

function ensurePortServer(
  serversByPort: Map<number, PortServerState>,
  port: number,
  log: IntegrationContext['log'],
  opts?: CallbackHubOptions,
): PortServerState | null {
  const existing = serversByPort.get(port);
  if (existing && !existing.closed) return existing;

  const entries = new Map<string, StoredEntry>();

  let resolveReady: (boundPort: number) => void = () => {};
  let rejectReady: (err: Error) => void = () => {};
  const ready = new Promise<number>((resolve, reject) => {
    resolveReady = resolve;
    rejectReady = reject;
  });
  // Prevent unhandled rejection when a caller relies on `onListenError` instead of awaiting `waitForPort`.
  ready.catch(() => {});

  const handleRequest = async (req: http.IncomingMessage, res: http.ServerResponse) => {
    const method = (req.method ?? 'GET').toUpperCase();
    // Drain any unexpected body so connections can close cleanly.
    req.resume();

    if (method !== 'GET' && method !== 'POST') {
      res.statusCode = 405;
      res.end();
      return;
    }

    const parsed = parseCallbackRequest(req.url);
    if (!parsed) {
      res.statusCode = 404;
      res.end();
      return;
    }

    const stored = findEntryByToken(entries, parsed.token);
    if (!stored) {
      res.statusCode = 404;
      res.end();
      return;
    }

    if (!(await stored.isAllowedPeer(req.socket.remoteAddress))) {
      res.statusCode = 403;
      res.end();
      return;
    }

    // Recheck registration after awaiting hostname lookup so an unregistered instance never fires.
    if (entries.get(stored.key) !== stored) {
      res.statusCode = 404;
      res.end();
      return;
    }

    res.statusCode = 204;
    res.end();
    try {
      stored.entry.onEvent(parsed.event);
    } catch (err) {
      stored.log.error('doorbird: callback handler failed', {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const server = http.createServer((req, res) => {
    void handleRequest(req, res).catch((err: unknown) => {
      log.error('doorbird: callback request failed', {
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

  const portState: PortServerState = {
    port,
    server,
    entries,
    listening: false,
    closed: false,
    ready,
    closePromise: null,
  };

  const failStartup = (err: Error) => {
    const registered = [...portState.entries.values()];
    void closePortServer(serversByPort, port, portState);
    rejectReady(err);
    for (const stored of registered) {
      try {
        stored.entry.onListenError?.(err);
      } catch {
        // Ignore callback error.
      }
    }
  };

  server.on('listening', () => {
    if (portState.closed) {
      try {
        server.closeAllConnections?.();
        server.close();
      } catch {
        // Ignore close errors.
      }
      rejectReady(new Error('doorbird callback listener closed before listening'));
      return;
    }
    portState.listening = true;
    const addr = server.address();
    if (!addr || typeof addr === 'string') {
      failStartup(new Error('callback server did not bind a TCP port'));
      return;
    }
    resolveReady(addr.port);
  });

  server.on('error', (err) => {
    log.warn('doorbird: callback listener failed', {
      port,
      error: err.message,
    });
    if (!portState.listening) {
      // Late listen failure (e.g. EADDRINUSE): drop the broken server from the map so future
      // registrations can retry once the port is free, and notify currently registered instances.
      failStartup(err);
    }
  });

  const bindHost = opts?.bindHost ?? '0.0.0.0';
  try {
    server.listen(port, bindHost);
  } catch (err) {
    const error = err instanceof Error ? err : new Error(String(err));
    log.warn('doorbird: callback listener listen threw', {
      port,
      error: error.message,
    });
    portState.closed = true;
    rejectReady(error);
    return null;
  }

  serversByPort.set(port, portState);
  return portState;
}

function createHubOverMap(
  serversByPort: Map<number, PortServerState>,
  log: IntegrationContext['log'],
  opts?: CallbackHubOptions,
): DoorBirdCallbackHub {
  return {
    register(port, registration) {
      const state = ensurePortServer(serversByPort, port, log, opts);
      if (!state) {
        try {
          registration.onListenError?.(new Error(`Unable to listen on port ${port}`));
        } catch {
          // Ignore callback error.
        }
        return async () => {};
      }
      const entryLog = registration.log ?? log;
      const key = registration.token;
      const stored: StoredEntry = {
        key,
        entry: registration,
        log: entryLog,
        isAllowedPeer: createPeerChecker(
          registration.allowedHost,
          entryLog,
          registration.resolveHostAddresses,
        ),
      };
      state.entries.set(key, stored);

      let unregistered = false;
      return async () => {
        if (unregistered) return;
        unregistered = true;
        // Remove ONLY if this exact registration is still the active one for its token.
        if (state.entries.get(key) === stored) {
          state.entries.delete(key);
        }
        if (state.entries.size === 0 && serversByPort.get(port) === state) {
          await closePortServer(serversByPort, port, state);
        }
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
  };
}

/** Creates an isolated callback hub (for tests checking ref-counting and late listen errors). */
export function createCallbackHub(
  log: IntegrationContext['log'],
  opts?: CallbackHubOptions,
): DoorBirdCallbackHub {
  return createHubOverMap(new Map<number, PortServerState>(), log, opts);
}

/** Returns the module-level ref-counted callback hub shared by all DoorBird instances on each port. */
export function getSharedCallbackHub(
  log: IntegrationContext['log'],
  opts?: CallbackHubOptions,
): DoorBirdCallbackHub {
  return createHubOverMap(sharedServersByPort, log, opts);
}

/** Registers one DoorBird instance on the shared HTTP callback listener for its allocated port. */
export async function startCallbackServer(options: StartCallbackServerOptions): Promise<CallbackServer> {
  const hub =
    options.hub ??
    getSharedCallbackHub(options.log, options.bindHost ? { bindHost: options.bindHost } : undefined);

  const unregister = hub.register(options.port, {
    token: options.token,
    allowedHost: options.allowedHost,
    onEvent: options.onEvent,
    onListenError: options.onListenError,
    resolveHostAddresses: options.resolveHostAddresses,
    log: options.log,
  });

  let boundPort: number;
  try {
    boundPort = await hub.waitForPort(options.port);
  } catch (err) {
    await unregister();
    throw err;
  }

  const urlHost = formatUrlHost(options.localAddress);
  const base = `http://${urlHost}:${boundPort}/doorbird/${options.token}`;

  return {
    port: boundPort,
    localAddress: options.localAddress,
    urlForDoorbell(param: string) {
      return `${base}/doorbell/${encodeURIComponent(param)}`;
    },
    urlForMotion() {
      return `${base}/motion`;
    },
    close: unregister,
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
