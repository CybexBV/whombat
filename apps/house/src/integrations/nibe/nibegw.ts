// NibeGW UDP protocol framing and client for Nibe F-series heat pumps (MODBUS40 over RS-485 gateway).
import { createSocket } from 'node:dgram';
import { lookup } from 'node:dns/promises';
import { isIPv4 } from 'node:net';
import { type ActionDeadline, ActionTooLateError, tooLate } from '../deadline.js';
import type { IntegrationContext } from '../integration.js';
import type { NibeValueSize } from './schema.js';
import { encodeRawToUnsigned32 } from './value.js';

export const NIBE_START_BYTE = 0x5c;
export const NIBE_HEADER_ZERO = 0x00;
export const NIBE_MODBUS40_ADDR = 0x20;
export const NIBE_CMD_DATA = 0x68;
export const NIBE_CMD_READ_REQ = 0x69;
export const NIBE_CMD_READ_RESP = 0x6a;
export const NIBE_CMD_WRITE_REQ = 0x6b;
export const NIBE_CMD_WRITE_RESP = 0x6c;
export const NIBE_CMD_PRODUCT_INFO = 0x6d;
export const NIBE_REQ_START = 0xc0;
export const NIBE_CHECKSUM_ESCAPE = 0xc5;
/**
 * F-series MODBUS40 Word Swap register: 1 (factory default) means 0x6A direct reads arrive low word first;
 * 0 means 0x6A replies arrive high word first. 0x68 LOG.SET and 0x6B writes are always low word first.
 */
export const NIBE_WORD_SWAP_REGISTER = 48852;
/** Fallback F-series register (BT1 outdoor temperature) used to verify gateway read replies when 48852 is absent. */
export const NIBE_PROBE_FALLBACK_REGISTER = 40004;

export interface NibeDataEntry {
  id: number;
  raw16: number;
}

export type ParsedNibeGwFrame =
  | { kind: 'data'; addr: number; entries: NibeDataEntry[] }
  | { kind: 'read_response'; addr: number; id: number; raw32: number }
  | { kind: 'write_response'; addr: number; accepted: boolean; code: number }
  | { kind: 'product_info'; addr: number; version: number; model: string | null }
  | { kind: 'ignored'; addr: number; cmd: number }
  | {
      kind: 'invalid';
      reason: 'too_short' | 'bad_start' | 'length_mismatch' | 'checksum_mismatch' | 'bad_payload';
    };

export function xorChecksum(bytes: Uint8Array, start = 0, end = bytes.length): number {
  let acc = 0;
  for (let i = start; i < end; i++) {
    acc ^= bytes[i] ?? 0;
  }
  return acc & 0xff;
}

/** Nibe substitutes a calculated 0x5C checksum with 0xC5 so it cannot collide with the frame start byte. */
export function encodeNibeChecksum(bytes: Uint8Array, start = 0, end = bytes.length): number {
  const sum = xorChecksum(bytes, start, end);
  return sum === NIBE_START_BYTE ? NIBE_CHECKSUM_ESCAPE : sum;
}

/** Strict checksum check requiring both 0x5C calculated and 0xC5 received for the escaped case. */
export function verifyNibeChecksum(calculated: number, received: number): boolean {
  return received === calculated || (calculated === NIBE_START_BYTE && received === NIBE_CHECKSUM_ESCAPE);
}

/** Collapses doubled 0x5C 0x5C escape sequences back into single 0x5C bytes. */
export function unescapeNibePayload(raw: Uint8Array): Uint8Array {
  const out: number[] = [];
  for (let i = 0; i < raw.length; i++) {
    const b = raw[i] ?? 0;
    out.push(b);
    if (b === NIBE_START_BYTE && raw[i + 1] === NIBE_START_BYTE) {
      i++;
    }
  }
  return Uint8Array.from(out);
}

/** Doubles 0x5C bytes inside a payload for RS-485 byte-stuffing. */
export function escapeNibePayload(payload: Uint8Array): Uint8Array {
  const out: number[] = [];
  for (const b of payload) {
    out.push(b);
    if (b === NIBE_START_BYTE) out.push(NIBE_START_BYTE);
  }
  return Uint8Array.from(out);
}

/** Encodes a host-to-gateway UDP read request (`0xC0 0x69 0x02 <regLo> <regHi> <chk>`). */
export function encodeNibeGwReadRequest(registerId: number): Uint8Array {
  if (!Number.isInteger(registerId) || registerId < 0 || registerId > 0xffff) {
    throw new RangeError(`Register id ${registerId} is outside 0–65535.`);
  }
  const frame = new Uint8Array(6);
  frame[0] = NIBE_REQ_START;
  frame[1] = NIBE_CMD_READ_REQ;
  frame[2] = 0x02;
  frame[3] = registerId & 0xff;
  frame[4] = (registerId >>> 8) & 0xff;
  frame[5] = encodeNibeChecksum(frame, 0, 5);
  return frame;
}

/** Encodes a host-to-gateway UDP write request (`0xC0 0x6B 0x06 <regLo> <regHi> <val0..3 LE> <chk>`). */
export function encodeNibeGwWriteRequest(
  registerId: number,
  rawValue: number,
  size: NibeValueSize,
): Uint8Array {
  if (!Number.isInteger(registerId) || registerId < 0 || registerId > 0xffff) {
    throw new RangeError(`Register id ${registerId} is outside 0–65535.`);
  }
  const u32 = encodeRawToUnsigned32(rawValue, size);
  const frame = new Uint8Array(10);
  frame[0] = NIBE_REQ_START;
  frame[1] = NIBE_CMD_WRITE_REQ;
  frame[2] = 0x06;
  frame[3] = registerId & 0xff;
  frame[4] = (registerId >>> 8) & 0xff;
  frame[5] = u32 & 0xff;
  frame[6] = (u32 >>> 8) & 0xff;
  frame[7] = (u32 >>> 16) & 0xff;
  frame[8] = (u32 >>> 24) & 0xff;
  frame[9] = encodeNibeChecksum(frame, 0, 9);
  return frame;
}

/**
 * Builds a pump-to-host NibeGW frame the way the RS-485 bus does: 0x5C bytes in the payload are doubled,
 * LEN counts the wire bytes after doubling, and the XOR checksum covers those wire bytes.
 */
export function buildIncomingNibeGwFrame(
  addr: number,
  cmd: number,
  payload: Uint8Array,
  opts?: { escape?: boolean },
): Uint8Array {
  const wirePayload = opts?.escape === false ? payload : escapeNibePayload(payload);
  const wireLen = wirePayload.length & 0xff;
  const headerAndWire = new Uint8Array(3 + wirePayload.length);
  headerAndWire[0] = addr & 0xff;
  headerAndWire[1] = cmd & 0xff;
  headerAndWire[2] = wireLen;
  headerAndWire.set(wirePayload, 3);
  const chk = encodeNibeChecksum(headerAndWire, 0, headerAndWire.length);

  const frame = new Uint8Array(6 + wirePayload.length);
  frame[0] = NIBE_START_BYTE;
  frame[1] = NIBE_HEADER_ZERO;
  frame[2] = addr & 0xff;
  frame[3] = cmd & 0xff;
  frame[4] = wireLen;
  frame.set(wirePayload, 5);
  frame[frame.length - 1] = chk;
  return frame;
}

function xorHeaderAndPayload(addr: number, cmd: number, len: number, data: Uint8Array): number {
  let acc = (addr ^ cmd ^ len) & 0xff;
  for (let i = 0; i < data.length; i++) {
    acc ^= data[i] ?? 0;
  }
  return acc & 0xff;
}

/**
 * Parses the first frame block in an incoming NibeGW UDP datagram: validates wire length (`6 + LEN`)
 * and XOR checksum at byte `5 + LEN` on the wire bytes, ignoring any trailing ACK (`0x06`), NAK (`0x15`),
 * or subsequent block appended by ESPHome NibeGW v3.2.0+, then unescapes `0x5C 0x5C` sequences.
 */
export function parseNibeGwFrame(packet: Uint8Array): ParsedNibeGwFrame {
  if (packet.length < 6) return { kind: 'invalid', reason: 'too_short' };
  if (packet[0] !== NIBE_START_BYTE || packet[1] !== NIBE_HEADER_ZERO) {
    return { kind: 'invalid', reason: 'bad_start' };
  }

  const addr = packet[2] ?? 0;
  const cmd = packet[3] ?? 0;
  const declaredLen = packet[4] ?? 0;
  const checksumIndex = 5 + declaredLen;

  if (packet.length < checksumIndex + 1) {
    return { kind: 'invalid', reason: 'length_mismatch' };
  }
  const rawBody = packet.subarray(5, checksumIndex);
  const receivedChk = packet[checksumIndex] ?? 0;

  const calc = xorHeaderAndPayload(addr, cmd, declaredLen, rawBody);
  if (!verifyNibeChecksum(calc, receivedChk)) {
    return { kind: 'invalid', reason: 'checksum_mismatch' };
  }

  const data = unescapeNibePayload(rawBody);

  if (addr !== NIBE_MODBUS40_ADDR) {
    return { kind: 'ignored', addr, cmd };
  }

  if (cmd === NIBE_CMD_DATA) {
    const entries: NibeDataEntry[] = [];
    for (let i = 0; i + 4 <= data.length; i += 4) {
      const id = (data[i] ?? 0) | ((data[i + 1] ?? 0) << 8);
      if (id === 0xffff) continue;
      const raw16 = (data[i + 2] ?? 0) | ((data[i + 3] ?? 0) << 8);
      entries.push({ id, raw16 });
    }
    return { kind: 'data', addr, entries };
  }

  if (cmd === NIBE_CMD_READ_RESP) {
    if (data.length < 4) return { kind: 'invalid', reason: 'bad_payload' };
    const id = (data[0] ?? 0) | ((data[1] ?? 0) << 8);
    const raw32 =
      data.length >= 6
        ? ((data[2] ?? 0) | ((data[3] ?? 0) << 8) | ((data[4] ?? 0) << 16) | ((data[5] ?? 0) << 24)) >>> 0
        : ((data[2] ?? 0) | ((data[3] ?? 0) << 8)) >>> 0;
    return { kind: 'read_response', addr, id, raw32 };
  }

  if (cmd === NIBE_CMD_WRITE_RESP) {
    if (data.length < 1) return { kind: 'invalid', reason: 'bad_payload' };
    const code = data[0] ?? 0;
    return { kind: 'write_response', addr, accepted: code === 0x01, code };
  }

  if (cmd === NIBE_CMD_PRODUCT_INFO) {
    if (data.length < 4) return { kind: 'invalid', reason: 'bad_payload' };
    const version = ((data[1] ?? 0) << 8) | (data[2] ?? 0);
    const modelBytes = data.subarray(3);
    const model = Buffer.from(modelBytes)
      .toString('latin1')
      // biome-ignore lint/suspicious/noControlCharactersInRegex: strip trailing NULs and control bytes from pump model text.
      .replace(/[\u0000-\u001f\u007f]/g, '')
      .trim()
      .slice(0, 80);
    return { kind: 'product_info', addr, version, model: model || null };
  }

  return { kind: 'ignored', addr, cmd };
}

export interface UdpSocketLike {
  bind(port: number): Promise<void>;
  send(data: Uint8Array, port: number, host: string): Promise<void>;
  onMessage(handler: (msg: Uint8Array, rinfo: { address: string; port: number }) => void): void;
  onError(handler: (err: Error) => void): void;
  close(): Promise<void>;
  localPort?(): number;
}

export type UdpSocketFactory = () => UdpSocketLike;
export type HostResolver = (host: string) => Promise<string[]>;

export function normalizeIpv4(address: string): string {
  const trimmed = address.trim().toLowerCase();
  return trimmed.startsWith('::ffff:') ? trimmed.slice(7) : trimmed;
}

/** Resolves a gateway hostname to IPv4 addresses once, short-circuiting IPv4 literals. */
export async function resolveHostIpv4(host: string): Promise<string[]> {
  const trimmed = normalizeIpv4(host);
  if (isIPv4(trimmed)) return [trimmed];
  const entries = await lookup(trimmed, { family: 4, all: true });
  return [...new Set(entries.map((e) => normalizeIpv4(e.address)).filter((a) => isIPv4(a)))];
}

/** Real UDPv4 socket wrapper for production use on the box (binds exclusively so no other process shares the port). */
export function createNodeUdpSocket(): UdpSocketLike {
  const socket = createSocket('udp4');
  let closed = false;
  return {
    bind(port) {
      return new Promise((resolve, reject) => {
        const onErr = (err: Error) => {
          socket.off('listening', onListening);
          reject(err);
        };
        const onListening = () => {
          socket.off('error', onErr);
          resolve();
        };
        socket.once('error', onErr);
        socket.once('listening', onListening);
        socket.bind(port);
      });
    },
    localPort() {
      return socket.address().port;
    },
    send(data, port, host) {
      return new Promise((resolve, reject) => {
        if (closed) {
          reject(new Error('UDP socket is closed.'));
          return;
        }
        socket.send(data, port, host, (err) => {
          if (err) reject(err);
          else resolve();
        });
      });
    },
    onMessage(handler) {
      socket.on('message', (msg, rinfo) => handler(msg, { address: rinfo.address, port: rinfo.port }));
    },
    onError(handler) {
      socket.on('error', handler);
    },
    close() {
      if (closed) return Promise.resolve();
      closed = true;
      return new Promise((resolve) => {
        try {
          socket.close(() => resolve());
        } catch {
          resolve();
        }
      });
    },
  };
}

export type NibeGwFailure = 'timeout' | 'closed' | 'send_failed' | 'resolve_failed';

export class NibeGwError extends Error {
  constructor(
    readonly reason: NibeGwFailure,
    message: string,
  ) {
    super(message);
    this.name = 'NibeGwError';
  }
}

export interface NibeGwClientOptions {
  host: string;
  listenPort: number;
  readPort: number;
  writePort: number;
  ctx: Pick<IntegrationContext, 'setTimeout' | 'now' | 'log'>;
  socketFactory?: UdpSocketFactory;
  resolveHost?: HostResolver;
  onData?: (entries: readonly NibeDataEntry[]) => void;
  onProductInfo?: (info: { version: number; model: string | null }) => void;
  onValidFrame?: (frame: ParsedNibeGwFrame, fromAddress: string) => void;
}

type PendingWait =
  | {
      kind: 'read';
      registerId: number;
      resolve(raw32: number): void;
      reject(err: NibeGwError): void;
      timer: { cancel(): void };
    }
  | {
      kind: 'write';
      resolve(result: { accepted: boolean; code: number }): void;
      reject(err: NibeGwError): void;
      timer: { cancel(): void };
    };

/**
 * UDP client talking to an ESPHome or classic NibeGW gateway: accepts datagrams only from the gateway's
 * resolved IPv4 address(es), serializes read (`0x69`) and write (`0x6B`) requests, and enforces a full
 * cooldown window after any write timeout so a late `0x6C` reply can never confirm the next write.
 */
export class NibeGwClient {
  private readonly socket: UdpSocketLike;
  private readonly opts: NibeGwClientOptions;
  private readonly targetHost: string;
  private readonly allowedSources: ReadonlySet<string>;
  private queue: Promise<unknown> = Promise.resolve();
  private pending: PendingWait | null = null;
  private cooldownWaiter: { cancel(): void } | null = null;
  private writeCooldownUntil = 0;
  private closed = false;

  private constructor(
    socket: UdpSocketLike,
    opts: NibeGwClientOptions,
    targetHost: string,
    allowedSources: ReadonlySet<string>,
  ) {
    this.socket = socket;
    this.opts = opts;
    this.targetHost = targetHost;
    this.allowedSources = allowedSources;
    socket.onMessage((msg, rinfo) => this.handleDatagram(msg, rinfo.address));
    socket.onError((err) => {
      this.opts.ctx.log.warn('NibeGW UDP socket error', { error: err.message });
    });
  }

  static async open(opts: NibeGwClientOptions): Promise<NibeGwClient> {
    const resolver = opts.resolveHost ?? resolveHostIpv4;
    let addresses: string[];
    try {
      addresses = (await resolver(opts.host)).map(normalizeIpv4).filter(Boolean);
    } catch (err) {
      throw new NibeGwError(
        'resolve_failed',
        err instanceof Error ? err.message : `Could not resolve ${opts.host}.`,
      );
    }
    const targetHost = addresses[0];
    if (!targetHost) {
      throw new NibeGwError('resolve_failed', `No IPv4 address found for ${opts.host}.`);
    }

    const factory = opts.socketFactory ?? createNodeUdpSocket;
    const socket = factory();
    try {
      await socket.bind(opts.listenPort);
    } catch (err) {
      await socket.close().catch(() => undefined);
      throw err;
    }
    return new NibeGwClient(socket, opts, targetHost, new Set(addresses));
  }

  /** Sends one `0x69` read request and waits for the matching `0x6A` reply. */
  readRegister(registerId: number, timeoutMs: number): Promise<number> {
    return this.enqueue(() => this.sendRead(registerId, timeoutMs));
  }

  /** Sends one `0x6B` write request and waits for the `0x6C` accept/reject reply. */
  writeRegister(
    registerId: number,
    rawValue: number,
    size: NibeValueSize,
    timeoutMs: number,
    /** The action it belongs to: not sent once its deadline passed (`ActionTooLateError`). */
    deadline?: ActionDeadline,
  ): Promise<{ accepted: boolean; code: number }> {
    return this.enqueue(() => this.sendWrite(registerId, rawValue, size, timeoutMs, deadline));
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    const w = this.cooldownWaiter;
    if (w) {
      this.cooldownWaiter = null;
      w.cancel();
    }
    const p = this.pending;
    if (p) {
      this.pending = null;
      p.timer.cancel();
      p.reject(new NibeGwError('closed', 'NibeGW connection was closed.'));
    }
    await this.socket.close();
  }

  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn);
    this.queue = run.catch(() => undefined);
    return run;
  }

  private waitCooldown(waitMs: number): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const timer = this.opts.ctx.setTimeout(() => {
        this.cooldownWaiter = null;
        if (this.closed) reject(new NibeGwError('closed', 'NibeGW connection was closed.'));
        else resolve();
      }, waitMs);
      this.cooldownWaiter = {
        cancel() {
          timer.cancel();
          reject(new NibeGwError('closed', 'NibeGW connection was closed.'));
        },
      };
    });
  }

  private async sendRead(registerId: number, timeoutMs: number): Promise<number> {
    if (this.closed) throw new NibeGwError('closed', 'NibeGW connection is closed.');
    const frame = encodeNibeGwReadRequest(registerId);
    return new Promise<number>((resolve, reject) => {
      const timer = this.opts.ctx.setTimeout(() => {
        if (this.pending?.kind === 'read' && this.pending.registerId === registerId) {
          this.pending = null;
          reject(new NibeGwError('timeout', 'NibeGW did not answer the read request in time.'));
        }
      }, timeoutMs);
      this.pending = { kind: 'read', registerId, resolve, reject, timer };
      this.socket.send(frame, this.opts.readPort, this.targetHost).catch((err: unknown) => {
        if (this.pending?.kind === 'read' && this.pending.registerId === registerId) {
          this.pending = null;
          timer.cancel();
          reject(new NibeGwError('send_failed', err instanceof Error ? err.message : ''));
        }
      });
    });
  }

  private async sendWrite(
    registerId: number,
    rawValue: number,
    size: NibeValueSize,
    timeoutMs: number,
    deadline?: ActionDeadline,
  ): Promise<{ accepted: boolean; code: number }> {
    if (this.closed) throw new NibeGwError('closed', 'NibeGW connection is closed.');
    const now = this.opts.ctx.now();

    // Wait out any cooldown from a previous timed-out write so a late 0x6C cannot confirm this write. A write that
    // could only go after its action's deadline (its turn in the queue came late, or the cooldown runs past it) isn't
    // sent at all.
    const remainingCooldown = this.writeCooldownUntil - now;
    if (deadline && tooLate(deadline, now + Math.max(0, remainingCooldown))) throw new ActionTooLateError();
    if (remainingCooldown > 0) {
      await this.waitCooldown(remainingCooldown);
      if (this.closed) throw new NibeGwError('closed', 'NibeGW connection is closed.');
      if (deadline && tooLate(deadline, this.opts.ctx.now())) throw new ActionTooLateError();
    }

    const frame = encodeNibeGwWriteRequest(registerId, rawValue, size);
    return new Promise<{ accepted: boolean; code: number }>((resolve, reject) => {
      const timer = this.opts.ctx.setTimeout(() => {
        if (this.pending?.kind === 'write') {
          this.pending = null;
          this.writeCooldownUntil = this.opts.ctx.now() + timeoutMs;
          reject(new NibeGwError('timeout', 'NibeGW did not confirm the write request in time.'));
        }
      }, timeoutMs);
      this.pending = { kind: 'write', resolve, reject, timer };
      this.socket.send(frame, this.opts.writePort, this.targetHost).catch((err: unknown) => {
        if (this.pending?.kind === 'write') {
          this.pending = null;
          timer.cancel();
          reject(new NibeGwError('send_failed', err instanceof Error ? err.message : ''));
        }
      });
    });
  }

  private handleDatagram(msg: Uint8Array, fromAddress: string): void {
    if (this.closed) return;
    const normalizedFrom = normalizeIpv4(fromAddress);
    if (!this.allowedSources.has(normalizedFrom)) return;

    const frame = parseNibeGwFrame(msg);
    if (frame.kind === 'invalid') return;

    this.opts.onValidFrame?.(frame, normalizedFrom);

    if (frame.kind === 'data') {
      this.opts.onData?.(frame.entries);
    } else if (frame.kind === 'product_info') {
      this.opts.onProductInfo?.({ version: frame.version, model: frame.model });
    } else if (frame.kind === 'read_response') {
      if (this.pending?.kind === 'read' && this.pending.registerId === frame.id) {
        const p = this.pending;
        this.pending = null;
        p.timer.cancel();
        p.resolve(frame.raw32);
      }
    } else if (frame.kind === 'write_response') {
      if (this.opts.ctx.now() < this.writeCooldownUntil) return;
      if (this.pending?.kind === 'write') {
        const p = this.pending;
        this.pending = null;
        p.timer.cancel();
        p.resolve({ accepted: frame.accepted, code: frame.code });
      }
    }
  }
}
