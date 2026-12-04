// Shared RFC 6455 WebSocket listener server for sleeping Shelly Gen2/3/4 devices' outbound WebSocket.
// One ref-counted HTTP upgrade server per allocated listener port validates each connection's secret path
// token and every JSON-RPC frame's `src` device id before dispatching to the matching Shelly instance.
import { createHash, timingSafeEqual } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Duplex } from 'node:stream';
import type { IntegrationContext } from '../integration.js';
import type { OutboundWsRegistration, ShellyOutboundWsHub } from './types.js';

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_FRAME_BYTES = 256 * 1024;
const TOKEN_PATH_RE = /^\/shelly\/([a-zA-Z0-9_-]{16,128})$/;
const DEFAULT_IDLE_TIMEOUT_MS = 120_000;
const TCP_KEEPALIVE_DELAY_MS = 30_000;

export const WS_OP_CONTINUATION = 0x0;
export const WS_OP_TEXT = 0x1;
export const WS_OP_CLOSE = 0x8;
export const WS_OP_PING = 0x9;
export const WS_OP_PONG = 0xa;

export interface DecodedWsFrame {
  fin: boolean;
  opcode: number;
  payload: Buffer;
}

export interface DecodeWsResult {
  frames: DecodedWsFrame[];
  remaining: Buffer;
  protocolError: boolean;
}

/** Formats the outbound WebSocket URL configured on a sleeping Gen2+ Shelly device. */
export function formatOutboundWsUrl(localAddress: string, port: number, token: string): string {
  const bare =
    localAddress.includes(':') && !localAddress.startsWith('[') ? `[${localAddress}]` : localAddress;
  return `ws://${bare}:${port}/shelly/${token}`;
}

/** Shows only scheme, host, and port (never path, query, userinfo, or secret token). */
export function maskOutboundWsUrl(url: string): string {
  const trimmed = url.trim();
  try {
    const parsed = new URL(trimmed);
    if (
      parsed.protocol === 'ws:' ||
      parsed.protocol === 'wss:' ||
      parsed.protocol === 'http:' ||
      parsed.protocol === 'https:'
    ) {
      return `${parsed.protocol}//${parsed.host}`;
    }
  } catch {
    // Fall through to stripping path/query for malformed strings.
  }
  return trimmed.replace(/(\/\/[^/?#]*).*/, '$1').replace(/(\/shelly\/)[^\s/?#]+/gi, '$1***');
}

/**
 * True when `currentServer` points to this box's own `/shelly/...` outbound WebSocket endpoint —
 * matching either `localAddress` (even if the port changed) or `listenerPort` (even if the box's
 * IP address changed), so re-pairing updates it silently without exposing any previous token.
 */
export function isOwnOutboundWsServer(
  currentServer: string,
  localAddress: string,
  listenerPort?: number,
): boolean {
  let parsed: URL;
  try {
    parsed = new URL(currentServer.trim());
  } catch {
    return false;
  }
  if (parsed.protocol !== 'ws:' && parsed.protocol !== 'wss:') return false;
  if (!parsed.pathname.startsWith('/shelly/')) return false;
  const serverHost = parsed.hostname
    .replace(/^\[|\]$/g, '')
    .trim()
    .toLowerCase();
  const boxHost = localAddress
    .trim()
    .replace(/^\[|\]$/g, '')
    .toLowerCase();
  if (serverHost && boxHost && serverHost === boxHost) return true;
  if (listenerPort !== undefined && listenerPort >= 1 && listenerPort <= 65535) {
    const parsedPort = parsed.port ? Number.parseInt(parsed.port, 10) : parsed.protocol === 'wss:' ? 443 : 80;
    if (parsedPort === listenerPort) return true;
  }
  return false;
}

/** Extracts the secret token from an HTTP upgrade request path `/shelly/<token>`, or null if invalid. */
export function extractOutboundToken(requestUrl: string | undefined): string | null {
  if (!requestUrl) return null;
  const pathname = requestUrl.split('?')[0] ?? '';
  const m = TOKEN_PATH_RE.exec(pathname);
  return m?.[1] ?? null;
}

/** Constant-time string comparison for outbound WebSocket path tokens. */
export function tokensEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

/** Computes the RFC 6455 `Sec-WebSocket-Accept` response header value. */
export function computeWsAccept(secWebSocketKey: string): string {
  return createHash('sha1').update(`${secWebSocketKey.trim()}${WS_GUID}`, 'utf8').digest('base64');
}

/** Validates that an inbound JSON-RPC frame's `src` belongs to the registered Shelly device. */
export function matchesRegisteredDevice(
  entry: Pick<OutboundWsRegistration, 'deviceId'>,
  frame: Record<string, unknown>,
): boolean {
  const src = typeof frame.src === 'string' ? frame.src.trim().toLowerCase() : '';
  const expected = entry.deviceId.trim().toLowerCase();
  return Boolean(src && expected && src === expected);
}

/** Encodes a server-to-client unmasked RFC 6455 frame. */
export function encodeWsFrame(opcode: number, payload: Buffer = Buffer.alloc(0)): Buffer {
  const len = payload.length;
  let header: Buffer;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payload]);
}

/** Encodes a close frame with a 2-byte status code. */
export function encodeWsClose(code: number): Buffer {
  const body = Buffer.alloc(2);
  body.writeUInt16BE(code, 0);
  return encodeWsFrame(WS_OP_CLOSE, body);
}

/**
 * Decodes complete client-to-server RFC 6455 WebSocket frames from `buf`.
 * Rejects unmasked client frames and oversized frames with `protocolError: true`.
 */
export function decodeWsFrames(buf: Buffer): DecodeWsResult {
  const frames: DecodedWsFrame[] = [];
  let offset = 0;

  while (offset + 2 <= buf.length) {
    const b0 = buf[offset] ?? 0;
    const b1 = buf[offset + 1] ?? 0;
    const fin = (b0 & 0x80) !== 0;
    const rsv = b0 & 0x70;
    const opcode = b0 & 0x0f;
    const masked = (b1 & 0x80) !== 0;
    if (rsv !== 0 || !masked) {
      return { frames, remaining: Buffer.alloc(0), protocolError: true };
    }

    let payloadLen = b1 & 0x7f;
    let headerEnd = offset + 2;

    if (payloadLen === 126) {
      if (buf.length < headerEnd + 2) break;
      payloadLen = buf.readUInt16BE(headerEnd);
      headerEnd += 2;
    } else if (payloadLen === 127) {
      if (buf.length < headerEnd + 8) break;
      const bigLen = buf.readBigUInt64BE(headerEnd);
      if (bigLen > BigInt(MAX_FRAME_BYTES)) {
        return { frames, remaining: Buffer.alloc(0), protocolError: true };
      }
      payloadLen = Number(bigLen);
      headerEnd += 8;
    }

    if (payloadLen > MAX_FRAME_BYTES) {
      return { frames, remaining: Buffer.alloc(0), protocolError: true };
    }

    const maskEnd = headerEnd + 4;
    const frameEnd = maskEnd + payloadLen;
    if (buf.length < frameEnd) break;

    const mask0 = buf[headerEnd] ?? 0;
    const mask1 = buf[headerEnd + 1] ?? 0;
    const mask2 = buf[headerEnd + 2] ?? 0;
    const mask3 = buf[headerEnd + 3] ?? 0;
    const masks = [mask0, mask1, mask2, mask3];

    const payload = Buffer.allocUnsafe(payloadLen);
    for (let i = 0; i < payloadLen; i++) {
      payload[i] = (buf[maskEnd + i] ?? 0) ^ (masks[i & 3] ?? 0);
    }

    frames.push({ fin, opcode, payload });
    offset = frameEnd;
  }

  return { frames, remaining: buf.subarray(offset), protocolError: false };
}

interface StoredEntry {
  key: string;
  entry: OutboundWsRegistration;
  sockets: Set<Duplex>;
}

interface PortServerState {
  port: number;
  server: http.Server;
  entries: Map<string, StoredEntry>;
  sockets: Set<Duplex>;
  listening: boolean;
  closed: boolean;
  ready: Promise<number>;
}

const sharedServersByPort = new Map<number, PortServerState>();

function rejectUpgrade(socket: Duplex, status: string): void {
  try {
    socket.write(`HTTP/1.1 ${status}\r\nConnection: close\r\n\r\n`);
  } catch {
    // Ignore broken pipe.
  }
  socket.destroy();
}

function findEntryByToken(entries: ReadonlyMap<string, StoredEntry>, token: string): StoredEntry | null {
  for (const stored of entries.values()) {
    if (tokensEqual(stored.entry.token, token)) return stored;
  }
  return null;
}

function closeSocketGracefully(socket: Duplex, code: number): void {
  try {
    socket.write(encodeWsClose(code));
  } catch {
    // Ignore write error while closing.
  }
  try {
    socket.destroy();
  } catch {
    // Ignore destroy error.
  }
}

function teardownPortServer(map: Map<number, PortServerState>, port: number, state: PortServerState): void {
  if (map.get(port) === state) {
    map.delete(port);
  }
  if (state.closed) return;
  state.closed = true;
  for (const sock of state.sockets) {
    try {
      sock.destroy();
    } catch {
      // Ignore close errors.
    }
  }
  state.sockets.clear();
  for (const stored of state.entries.values()) {
    stored.sockets.clear();
  }
  try {
    state.server.close();
  } catch {
    // Ignore double-close.
  }
}

function attachOutboundSocket(
  socket: Duplex,
  initialHead: Buffer,
  stored: StoredEntry,
  portState: PortServerState,
  idleTimeoutMs: number,
  log: IntegrationContext['log'],
): void {
  portState.sockets.add(socket);
  stored.sockets.add(socket);

  // Enable TCP keepalive and an idle timeout so dead half-open sockets from sleeping sensors are reclaimed.
  if ('setKeepAlive' in socket && typeof socket.setKeepAlive === 'function') {
    socket.setKeepAlive(true, TCP_KEEPALIVE_DELAY_MS);
  }

  let pending: Buffer<ArrayBufferLike> = initialHead.length > 0 ? Buffer.from(initialHead) : Buffer.alloc(0);
  let textChunks: Buffer[] = [];
  let textBytes = 0;
  let closed = false;

  const detach = () => {
    closed = true;
    portState.sockets.delete(socket);
    stored.sockets.delete(socket);
  };

  const failClose = (code: number) => {
    if (closed) return;
    detach();
    closeSocketGracefully(socket, code);
  };

  if (idleTimeoutMs > 0 && 'setTimeout' in socket && typeof socket.setTimeout === 'function') {
    socket.setTimeout(idleTimeoutMs, () => {
      failClose(1001);
    });
  }

  const handleText = (raw: string) => {
    // Refuse frames if this registration has since been unregistered or superseded.
    if (portState.entries.get(stored.key) !== stored) {
      failClose(1001);
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return;
    const frame = parsed as Record<string, unknown>;
    if (!matchesRegisteredDevice(stored.entry, frame)) {
      log.warn('Rejected Shelly outbound WebSocket frame with mismatched device id', {
        expected: stored.entry.deviceId,
        got: typeof frame.src === 'string' ? frame.src : null,
      });
      failClose(1008);
      return;
    }
    try {
      stored.entry.onFrame(frame);
    } catch (err) {
      log.warn('Shelly outbound WebSocket frame handler failed', {
        deviceId: stored.entry.deviceId,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const processData = (chunk: Buffer) => {
    if (closed) return;
    pending = pending.length > 0 ? Buffer.concat([pending, chunk]) : chunk;
    if (pending.length > MAX_FRAME_BYTES + 16) {
      failClose(1009);
      return;
    }
    const decoded = decodeWsFrames(pending);
    if (decoded.protocolError) {
      failClose(1002);
      return;
    }
    pending = decoded.remaining;

    for (const f of decoded.frames) {
      if (f.opcode === WS_OP_PING) {
        try {
          socket.write(encodeWsFrame(WS_OP_PONG, f.payload));
        } catch {
          failClose(1011);
        }
      } else if (f.opcode === WS_OP_CLOSE) {
        failClose(1000);
        return;
      } else if (f.opcode === WS_OP_TEXT || f.opcode === WS_OP_CONTINUATION) {
        textBytes += f.payload.length;
        if (textBytes > MAX_FRAME_BYTES) {
          failClose(1009);
          return;
        }
        textChunks.push(f.payload);
        if (f.fin) {
          const text = Buffer.concat(textChunks).toString('utf8');
          textChunks = [];
          textBytes = 0;
          handleText(text);
          if (closed) return;
        }
      }
    }
  };

  socket.on('data', (chunk: Buffer) => {
    try {
      processData(chunk);
    } catch (err) {
      log.warn('Shelly outbound WebSocket socket error', {
        deviceId: stored.entry.deviceId,
        error: err instanceof Error ? err.message : String(err),
      });
      failClose(1011);
    }
  });
  socket.on('error', () => {
    detach();
  });
  socket.on('close', () => {
    detach();
  });

  if (pending.length > 0) {
    const initial = pending;
    pending = Buffer.alloc(0);
    processData(initial);
  }
}

interface HubOptions {
  host?: string;
  idleTimeoutMs?: number;
}

function ensurePortServer(
  serversByPort: Map<number, PortServerState>,
  port: number,
  log: IntegrationContext['log'],
  opts?: HubOptions,
): PortServerState | null {
  const existing = serversByPort.get(port);
  if (existing && !existing.closed) return existing;

  const idleTimeoutMs = opts?.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS;
  const entries = new Map<string, StoredEntry>();
  const sockets = new Set<Duplex>();
  const server = http.createServer((_req, res) => {
    res.writeHead(404);
    res.end();
  });

  let resolveReady!: (boundPort: number) => void;
  let rejectReady!: (err: Error) => void;
  const ready = new Promise<number>((resolve, reject) => {
    resolveReady = resolve;
    rejectReady = reject;
  });
  // Prevent unhandled rejection if no caller awaits `ready` (e.g. fire-and-forget production startup).
  ready.catch(() => {});

  const portState: PortServerState = {
    port,
    server,
    entries,
    sockets,
    listening: false,
    closed: false,
    ready,
  };

  server.on('listening', () => {
    portState.listening = true;
    const addr = server.address();
    const boundPort = addr && typeof addr === 'object' ? (addr as AddressInfo).port : port;
    resolveReady(boundPort);
    for (const stored of [...portState.entries.values()]) {
      try {
        stored.entry.onListening?.();
      } catch {
        // Ignore callback error.
      }
    }
  });

  server.on('upgrade', (req, socket, head) => {
    try {
      const token = extractOutboundToken(req.url);
      if (!token) {
        rejectUpgrade(socket, '404 Not Found');
        return;
      }
      const wsKey = req.headers['sec-websocket-key'];
      if (typeof wsKey !== 'string' || !wsKey.trim()) {
        rejectUpgrade(socket, '400 Bad Request');
        return;
      }
      const stored = findEntryByToken(entries, token);
      if (!stored) {
        rejectUpgrade(socket, '401 Unauthorized');
        return;
      }
      const accept = computeWsAccept(wsKey);
      socket.write(
        'HTTP/1.1 101 Switching Protocols\r\n' +
          'Upgrade: websocket\r\n' +
          'Connection: Upgrade\r\n' +
          `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
      );
      attachOutboundSocket(socket, head, stored, portState, idleTimeoutMs, log);
    } catch (err) {
      log.warn('Shelly outbound WebSocket upgrade failed', {
        port,
        error: err instanceof Error ? err.message : String(err),
      });
      rejectUpgrade(socket, '500 Internal Server Error');
    }
  });

  server.on('error', (err) => {
    log.warn('Shelly outbound WebSocket listener failed', {
      port,
      error: err.message,
    });
    if (!portState.listening) {
      // Late listen failure (e.g. EADDRINUSE): drop the broken server from the map so future registrations
      // can retry, and notify any currently registered instances so they report health false.
      const registered = [...portState.entries.values()];
      teardownPortServer(serversByPort, port, portState);
      rejectReady(err);
      for (const stored of registered) {
        try {
          stored.entry.onListenError?.(err);
        } catch {
          // Ignore callback error.
        }
      }
    }
  });

  try {
    if (opts?.host) {
      server.listen(port, opts.host);
    } else {
      server.listen(port);
    }
  } catch (err) {
    const error = err instanceof Error ? err : new Error(String(err));
    log.warn('Shelly outbound WebSocket listen threw', {
      port,
      error: error.message,
    });
    rejectReady(error);
    return null;
  }

  serversByPort.set(port, portState);
  return portState;
}

export interface ManagedOutboundWsHub extends ShellyOutboundWsHub {
  /** Resolves with the actual bound port once the server for `port` is listening. */
  waitForPort(port: number): Promise<number>;
  /** Number of currently open port servers managed by this hub. */
  activeServerCount(): number;
}

function createHubOverMap(
  serversByPort: Map<number, PortServerState>,
  log: IntegrationContext['log'],
  opts?: HubOptions,
): ManagedOutboundWsHub {
  return {
    register(port, entry) {
      const state = ensurePortServer(serversByPort, port, log, opts);
      if (!state) {
        entry.onListenError?.(new Error(`Unable to listen on port ${port}`));
        return () => {};
      }
      const key = `${entry.mac}:${entry.token}`;
      const stored: StoredEntry = { key, entry, sockets: new Set() };
      state.entries.set(key, stored);
      if (state.listening) {
        try {
          entry.onListening?.();
        } catch {
          // Ignore callback error.
        }
      }
      return () => {
        // Close open sockets belonging to this registration immediately.
        for (const sock of [...stored.sockets]) {
          closeSocketGracefully(sock, 1001);
        }
        stored.sockets.clear();
        // Delete the entry ONLY when the map still holds this exact registration.
        if (state.entries.get(key) === stored) {
          state.entries.delete(key);
        }
        if (state.entries.size === 0 && serversByPort.get(port) === state) {
          teardownPortServer(serversByPort, port, state);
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

/** Creates an isolated outbound WebSocket hub (used by local-port server tests). */
export function createOutboundWsHub(log: IntegrationContext['log'], opts?: HubOptions): ManagedOutboundWsHub {
  return createHubOverMap(new Map<number, PortServerState>(), log, opts);
}

/** Returns the process-wide ref-counted outbound WebSocket hub for sleeping Gen2+ devices. */
export function getSharedOutboundWsHub(log: IntegrationContext['log']): ShellyOutboundWsHub {
  return createHubOverMap(sharedServersByPort, log);
}
