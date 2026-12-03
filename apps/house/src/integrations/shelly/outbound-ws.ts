// Shared RFC 6455 WebSocket listener server for sleeping Shelly Gen2/3/4 devices' outbound WebSocket.
// One ref-counted HTTP upgrade server per allocated listener port validates each connection's secret path
// token and every JSON-RPC frame's `src` device id before dispatching to the matching Shelly instance.
import { createHash, timingSafeEqual } from 'node:crypto';
import http from 'node:http';
import type { Duplex } from 'node:stream';
import type { IntegrationContext } from '../integration.js';
import type { OutboundWsRegistration, ShellyOutboundWsHub } from './types.js';

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_FRAME_BYTES = 256 * 1024;
const TOKEN_PATH_RE = /^\/shelly\/([a-zA-Z0-9_-]{16,128})$/;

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

interface PortServerState {
  server: http.Server;
  entries: Map<string, OutboundWsRegistration>;
  sockets: Set<Duplex>;
}

const serversByPort = new Map<number, PortServerState>();

function rejectUpgrade(socket: Duplex, status: string): void {
  try {
    socket.write(`HTTP/1.1 ${status}\r\nConnection: close\r\n\r\n`);
  } catch {
    // Ignore broken pipe.
  }
  socket.destroy();
}

function findEntryByToken(
  entries: ReadonlyMap<string, OutboundWsRegistration>,
  token: string,
): OutboundWsRegistration | null {
  for (const entry of entries.values()) {
    if (tokensEqual(entry.token, token)) return entry;
  }
  return null;
}

function attachOutboundSocket(
  socket: Duplex,
  initialHead: Buffer,
  entry: OutboundWsRegistration,
  portState: PortServerState,
  log: IntegrationContext['log'],
): void {
  portState.sockets.add(socket);
  let pending: Buffer<ArrayBufferLike> = initialHead.length > 0 ? Buffer.from(initialHead) : Buffer.alloc(0);
  let textChunks: Buffer[] = [];
  let textBytes = 0;
  let closed = false;

  const failClose = (code: number) => {
    if (closed) return;
    closed = true;
    try {
      socket.write(encodeWsClose(code));
    } catch {
      // Ignore write error while closing.
    }
    socket.destroy();
  };

  const handleText = (raw: string) => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return;
    const frame = parsed as Record<string, unknown>;
    if (!matchesRegisteredDevice(entry, frame)) {
      log.warn('Rejected Shelly outbound WebSocket frame with mismatched device id', {
        expected: entry.deviceId,
        got: typeof frame.src === 'string' ? frame.src : null,
      });
      failClose(1008);
      return;
    }
    try {
      entry.onFrame(frame);
    } catch (err) {
      log.warn('Shelly outbound WebSocket frame handler failed', {
        deviceId: entry.deviceId,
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
        deviceId: entry.deviceId,
        error: err instanceof Error ? err.message : String(err),
      });
      failClose(1011);
    }
  });
  socket.on('error', () => {
    closed = true;
    portState.sockets.delete(socket);
  });
  socket.on('close', () => {
    closed = true;
    portState.sockets.delete(socket);
  });

  if (pending.length > 0) {
    const initial = pending;
    pending = Buffer.alloc(0);
    processData(initial);
  }
}

function ensurePortServer(port: number, log: IntegrationContext['log']): PortServerState | null {
  const existing = serversByPort.get(port);
  if (existing) return existing;

  const entries = new Map<string, OutboundWsRegistration>();
  const sockets = new Set<Duplex>();
  const server = http.createServer((_req, res) => {
    res.writeHead(404);
    res.end();
  });
  const portState: PortServerState = { server, entries, sockets };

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
      const entry = findEntryByToken(entries, token);
      if (!entry) {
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
      attachOutboundSocket(socket, head, entry, portState, log);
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
  });

  try {
    server.listen(port);
  } catch (err) {
    log.warn('Shelly outbound WebSocket listen threw', {
      port,
      error: err instanceof Error ? err.message : String(err),
    });
    return null;
  }

  serversByPort.set(port, portState);
  return portState;
}

/** Returns the process-wide ref-counted outbound WebSocket hub for sleeping Gen2+ devices. */
export function getSharedOutboundWsHub(log: IntegrationContext['log']): ShellyOutboundWsHub {
  return {
    register(port, entry) {
      const state = ensurePortServer(port, log);
      if (!state) return () => {};
      const key = `${entry.mac}:${entry.token}`;
      state.entries.set(key, entry);
      return () => {
        state.entries.delete(key);
        if (state.entries.size === 0) {
          serversByPort.delete(port);
          for (const sock of state.sockets) {
            try {
              sock.destroy();
            } catch {
              // Ignore close errors.
            }
          }
          state.sockets.clear();
          try {
            state.server.close();
          } catch {
            // Ignore double-close.
          }
        }
      };
    },
  };
}
