// NibeGW UDP protocol framing and client for Nibe F-series heat pumps (MODBUS40 over RS-485 gateway).
import { createSocket } from 'node:dgram';
import { lookup } from 'node:dns/promises';
import { isIPv4 } from 'node:net';
import { type HouseNibeRelayStatus, isStrictIpv4 } from '@whombat/core';
import { type ActionDeadline, ActionTooLateError, tooLate } from '../deadline.js';
import type { IntegrationContext } from '../integration.js';
import type { NibeValueSize, NibeWordOrder } from './schema.js';
import { decodeNibeGwRaw32, encodeRawToUnsigned32 } from './value.js';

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

export type ParsedNibeGwRequest =
  | { kind: 'read_request'; registerId: number }
  | { kind: 'write_request'; registerId: number; raw32: number }
  | { kind: 'invalid' };

/**
 * Parses a host-to-gateway NibeGW UDP request (`0xC0 0x69 0x02 ...` read or `0xC0 0x6B 0x06 ...` write),
 * verifying frame length and XOR checksum. Used by the read-only side-by-side relay for Home Assistant.
 */
export function parseNibeGwRequest(packet: Uint8Array): ParsedNibeGwRequest {
  if (packet.length < 6 || packet[0] !== NIBE_REQ_START) return { kind: 'invalid' };
  const cmd = packet[1] ?? 0;
  const len = packet[2] ?? 0;
  if (cmd === NIBE_CMD_READ_REQ && len === 0x02 && packet.length >= 6) {
    const calc = xorChecksum(packet, 0, 5);
    if (!verifyNibeChecksum(calc, packet[5] ?? 0)) return { kind: 'invalid' };
    const registerId = (packet[3] ?? 0) | ((packet[4] ?? 0) << 8);
    return { kind: 'read_request', registerId };
  }
  if (cmd === NIBE_CMD_WRITE_REQ && len === 0x06 && packet.length >= 10) {
    const calc = xorChecksum(packet, 0, 9);
    if (!verifyNibeChecksum(calc, packet[9] ?? 0)) return { kind: 'invalid' };
    const registerId = (packet[3] ?? 0) | ((packet[4] ?? 0) << 8);
    const raw32 =
      ((packet[5] ?? 0) | ((packet[6] ?? 0) << 8) | ((packet[7] ?? 0) << 16) | ((packet[8] ?? 0) << 24)) >>>
      0;
    return { kind: 'write_request', registerId, raw32 };
  }
  return { kind: 'invalid' };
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

export type NibeGwFailure =
  | 'timeout'
  | 'closed'
  | 'send_failed'
  | 'resolve_failed'
  | 'invalid_relay'
  | 'unconfirmed';

export class NibeGwError extends Error {
  constructor(
    readonly reason: NibeGwFailure,
    message: string,
  ) {
    super(message);
    this.name = 'NibeGwError';
  }
}

export interface NibeGwRelayOptions {
  targetHost: string;
  targetPort: number;
  readOnly: true;
}

export interface NibeGwClientOptions {
  host: string;
  listenPort: number;
  readPort: number;
  writePort: number;
  ctx: Pick<IntegrationContext, 'setTimeout' | 'now' | 'log'>;
  socketFactory?: UdpSocketFactory;
  resolveHost?: HostResolver;
  /** Optional read-only side-by-side relay (usually Home Assistant); Whombat alone writes to the gateway. */
  relay?: NibeGwRelayOptions | null;
  relayReadTimeoutMs?: number;
  /** Word order for decoding 32-bit 0x6A read-back replies (`low_first` by default, `high_first` when 48852 = 0). */
  readWordOrder?: NibeWordOrder;
  /** How long an unsolicited 0x6A/0x6C external-controller alert stays active before clearing if quiet. */
  externalControllerWindowMs?: number;
  onData?: (entries: readonly NibeDataEntry[]) => void;
  onProductInfo?: (info: { version: number; model: string | null }) => void;
  onValidFrame?: (frame: ParsedNibeGwFrame, fromAddress: string) => void;
  onRelayWriteRefused?: (info: { registerId: number; fromAddress: string }) => void;
  onExternalController?: (reason: 'unsolicited_read_reply' | 'unsolicited_write_reply') => void;
  onRelayStatusChange?: (status: HouseNibeRelayStatus | null) => void;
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
      tainted: boolean;
      timeoutMs: number;
      resolve(result: { accepted: boolean; code: number }): void;
      reject(err: NibeGwError): void;
      timer: { cancel(): void };
    };

/** Maximum queued read requests relayed from Home Assistant so it cannot starve Whombat's own reads or writes. */
const MAX_RELAY_READ_QUEUE = 16;
const DEFAULT_RELAY_READ_TIMEOUT_MS = 2_000;
const DEFAULT_EXTERNAL_CONTROLLER_WINDOW_MS = 120_000;
const UNSOLICITED_WRITE_COOLDOWN_MS = 5_000;
/** Grace window for accepting a late 0x6A reply to a recently timed-out 0x69 read without flagging another controller. */
const LATE_READ_GRACE_MS = 15_000;
const MAX_TIMED_OUT_READ_REGISTERS = 64;
const MAX_TIMED_OUT_READS_PER_REGISTER = 8;
const WRITE_DENIED_FRAME = buildIncomingNibeGwFrame(
  NIBE_MODBUS40_ADDR,
  NIBE_CMD_WRITE_RESP,
  Uint8Array.of(0x00),
);

interface ResolvedRelay {
  targetHost: string;
  targetPort: number;
  allowedSources: ReadonlySet<string>;
}

/**
 * UDP client talking to an ESPHome or classic NibeGW gateway: accepts datagrams only from the gateway's
 * resolved IPv4 address(es), serializes read (`0x69`) and write (`0x6B`) requests, and enforces a full
 * cooldown window after any write timeout so a late `0x6C` reply can never confirm the next write.
 *
 * When `relay` is set, runs the read-only relay apart from Whombat's own pump control: an invalid relay target,
 * bind error on port 10000, or send error shows as a relay fault without ever stopping the gateway client.
 * Unsolicited `0x6A`/`0x6C` replies while the relay is on surface as another controller talking directly to the
 * gateway and prevent bare `0x6C` frames from confirming Whombat's own pending writes.
 */
export class NibeGwClient {
  private readonly socket: UdpSocketLike;
  private readonly relayWriteSocket: UdpSocketLike | null;
  private readonly relay: ResolvedRelay | null;
  private readonly opts: NibeGwClientOptions;
  private readonly targetHost: string;
  private readonly allowedSources: ReadonlySet<string>;
  private readonly readWordOrder: NibeWordOrder;
  private readonly externalControllerWindowMs: number;
  private readonly timedOutReads = new Map<number, number[]>();
  private queue: Promise<unknown> = Promise.resolve();
  private pendingRelayReads = 0;
  private pending: PendingWait | null = null;
  private cooldownWaiter: { cancel(): void } | null = null;
  private writeCooldownUntil = 0;
  private externalControllerDetectedAt: number | null = null;
  private relayStatusValue: HouseNibeRelayStatus | null;
  private closed = false;

  private constructor(
    socket: UdpSocketLike,
    relayWriteSocket: UdpSocketLike | null,
    relay: ResolvedRelay | null,
    initialRelayStatus: HouseNibeRelayStatus | null,
    opts: NibeGwClientOptions,
    targetHost: string,
    allowedSources: ReadonlySet<string>,
  ) {
    this.socket = socket;
    this.relayWriteSocket = relayWriteSocket;
    this.relay = relay;
    this.relayStatusValue = initialRelayStatus;
    this.opts = opts;
    this.targetHost = targetHost;
    this.allowedSources = allowedSources;
    this.readWordOrder = opts.readWordOrder ?? 'low_first';
    this.externalControllerWindowMs =
      opts.externalControllerWindowMs ?? DEFAULT_EXTERNAL_CONTROLLER_WINDOW_MS;
    socket.onMessage((msg, rinfo) => this.handleDatagram(msg, rinfo.address, 'listen'));
    socket.onError((err) => {
      this.opts.ctx.log.warn('NibeGW UDP socket error', { error: err.message });
    });
    if (relayWriteSocket) {
      relayWriteSocket.onMessage((msg, rinfo) => this.handleDatagram(msg, rinfo.address, 'write'));
      relayWriteSocket.onError((err) => {
        this.opts.ctx.log.warn('NibeGW relay write UDP socket error', { error: err.message });
      });
    }
  }

  /** Live runtime status of the optional read-only relay (null when relay is turned off). */
  get relayStatus(): HouseNibeRelayStatus | null {
    if (
      this.relayStatusValue?.state === 'external_controller' &&
      !this.isExternalControllerActive(this.opts.ctx.now())
    ) {
      this.relayStatusValue = this.relay ? { state: 'active' } : null;
    }
    return this.relayStatusValue;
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
    const allowedSources = new Set(addresses);

    // Always open Whombat's own NibeGW gateway socket first.
    const factory = opts.socketFactory ?? createNodeUdpSocket;
    const socket = factory();
    try {
      await socket.bind(opts.listenPort);
    } catch (err) {
      await socket.close().catch(() => undefined);
      throw err;
    }

    // Start the optional read-only relay apart from the gateway client: any target or port fault is reported
    // on the relay card without ever taking Whombat's own heat pump control down.
    let resolvedRelay: ResolvedRelay | null = null;
    let relayWriteSocket: UdpSocketLike | null = null;
    let initialRelayStatus: HouseNibeRelayStatus | null = null;
    if (opts.relay) {
      const rawHost = opts.relay.targetHost.trim();
      const normalizedRelay = isStrictIpv4(rawHost) ? normalizeIpv4(rawHost) : '';
      if (!normalizedRelay || allowedSources.has(normalizedRelay)) {
        const detail = !normalizedRelay
          ? `Relay target "${rawHost}" is not an IPv4 address.`
          : 'Relay target matches the NibeGW gateway address.';
        opts.ctx.log.warn('NibeGW relay disabled due to invalid target', { target: rawHost, detail });
        initialRelayStatus = { state: 'fault', faultCode: 'invalid_target', detail: detail.slice(0, 200) };
      } else {
        try {
          if (opts.writePort !== opts.listenPort) {
            relayWriteSocket = factory();
            await relayWriteSocket.bind(opts.writePort);
          }
          resolvedRelay = {
            targetHost: normalizedRelay,
            targetPort: opts.relay.targetPort,
            allowedSources: new Set([normalizedRelay]),
          };
          initialRelayStatus = { state: 'active' };
        } catch (err) {
          await relayWriteSocket?.close().catch(() => undefined);
          relayWriteSocket = null;
          const detail = err instanceof Error ? err.message.slice(0, 200) : String(err).slice(0, 200);
          opts.ctx.log.warn('NibeGW relay write port failed to bind; continuing without relay', {
            writePort: opts.writePort,
            error: detail,
          });
          initialRelayStatus = { state: 'fault', faultCode: 'bind_failed', detail };
        }
      }
    }

    return new NibeGwClient(
      socket,
      relayWriteSocket,
      resolvedRelay,
      initialRelayStatus,
      opts,
      targetHost,
      allowedSources,
    );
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
    this.timedOutReads.clear();
    await Promise.all([this.socket.close(), this.relayWriteSocket?.close() ?? Promise.resolve()]);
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

  private recordTimedOutRead(registerId: number, timeoutMs: number): void {
    const now = this.opts.ctx.now();
    this.pruneTimedOutReads(now);
    const expiresAt = now + Math.max(timeoutMs * 2, LATE_READ_GRACE_MS);
    let list = this.timedOutReads.get(registerId);
    if (!list) {
      if (this.timedOutReads.size >= MAX_TIMED_OUT_READ_REGISTERS) {
        const oldestKey = this.timedOutReads.keys().next().value;
        if (oldestKey !== undefined) this.timedOutReads.delete(oldestKey);
      }
      list = [];
      this.timedOutReads.set(registerId, list);
    }
    list.push(expiresAt);
    if (list.length > MAX_TIMED_OUT_READS_PER_REGISTER) list.shift();
  }

  private consumeTimedOutRead(registerId: number, now: number): boolean {
    this.pruneTimedOutReads(now);
    const list = this.timedOutReads.get(registerId);
    if (!list || list.length === 0) return false;
    list.shift();
    if (list.length === 0) this.timedOutReads.delete(registerId);
    return true;
  }

  private pruneTimedOutReads(now: number): void {
    for (const [regId, list] of this.timedOutReads) {
      let drop = 0;
      while (drop < list.length && (list[drop] ?? 0) < now) drop++;
      if (drop > 0) list.splice(0, drop);
      if (list.length === 0) this.timedOutReads.delete(regId);
    }
  }

  private async sendRead(registerId: number, timeoutMs: number): Promise<number> {
    if (this.closed) throw new NibeGwError('closed', 'NibeGW connection is closed.');
    const frame = encodeNibeGwReadRequest(registerId);
    return new Promise<number>((resolve, reject) => {
      const timer = this.opts.ctx.setTimeout(() => {
        if (this.pending?.kind === 'read' && this.pending.registerId === registerId) {
          this.pending = null;
          this.recordTimedOutRead(registerId, timeoutMs);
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
    const reply = await new Promise<{ accepted: boolean; code: number }>((resolve, reject) => {
      const entry: Extract<PendingWait, { kind: 'write' }> = {
        kind: 'write',
        tainted: Boolean(this.relay && this.isExternalControllerActive(this.opts.ctx.now())),
        timeoutMs,
        resolve,
        reject,
        timer: { cancel() {} },
      };
      const timer = this.opts.ctx.setTimeout(() => {
        if (this.pending === entry) {
          this.pending = null;
          this.writeCooldownUntil = this.opts.ctx.now() + timeoutMs;
          reject(new NibeGwError('timeout', 'NibeGW did not confirm the write request in time.'));
        }
      }, timeoutMs);
      entry.timer = timer;
      this.pending = entry;
      this.socket.send(frame, this.opts.writePort, this.targetHost).catch((err: unknown) => {
        if (this.pending === entry) {
          this.pending = null;
          timer.cancel();
          reject(new NibeGwError('send_failed', err instanceof Error ? err.message : ''));
        }
      });
    });

    // While the relay is on, bare 0x6C carries no register id so it could belong to another controller;
    // confirm an accepted write only after reading the register back via 0x69/0x6A and seeing the written value.
    if (reply.accepted && this.relay) {
      let readBackRaw32: number;
      try {
        readBackRaw32 = await this.sendRead(registerId, timeoutMs);
      } catch (err) {
        if (err instanceof NibeGwError && err.reason === 'closed') throw err;
        this.writeCooldownUntil = Math.max(this.writeCooldownUntil, this.opts.ctx.now() + timeoutMs);
        throw new NibeGwError(
          'unconfirmed',
          `Write reply was accepted, but reading back register ${registerId} did not succeed.`,
        );
      }
      const actual = decodeNibeGwRaw32(readBackRaw32, size, this.readWordOrder);
      if (actual !== rawValue) {
        this.writeCooldownUntil = Math.max(this.writeCooldownUntil, this.opts.ctx.now() + timeoutMs);
        throw new NibeGwError(
          'unconfirmed',
          `Write reply was accepted, but reading back register ${registerId} returned ${actual} instead of ${rawValue}.`,
        );
      }
    }

    return reply;
  }

  private isExternalControllerActive(now: number): boolean {
    return (
      this.externalControllerDetectedAt !== null &&
      now - this.externalControllerDetectedAt < this.externalControllerWindowMs
    );
  }

  private setRelayStatus(next: HouseNibeRelayStatus | null): void {
    const prev = this.relayStatusValue;
    if (prev?.state === next?.state && prev?.faultCode === next?.faultCode && prev?.detail === next?.detail) {
      return;
    }
    this.relayStatusValue = next;
    this.opts.onRelayStatusChange?.(next);
  }

  private recordExternalController(reason: 'unsolicited_read_reply' | 'unsolicited_write_reply'): void {
    const now = this.opts.ctx.now();
    this.externalControllerDetectedAt = now;
    if (reason === 'unsolicited_write_reply') {
      this.writeCooldownUntil = Math.max(this.writeCooldownUntil, now + UNSOLICITED_WRITE_COOLDOWN_MS);
    }
    if (this.pending?.kind === 'write') {
      this.pending.tainted = true;
    }
    this.opts.ctx.log.warn('NibeGW saw unsolicited reply; another controller is talking to the gateway', {
      reason,
    });
    if (this.relay) {
      this.setRelayStatus({ state: 'external_controller' });
    }
    this.opts.onExternalController?.(reason);
  }

  private handleDatagram(msg: Uint8Array, fromAddress: string, portKind: 'listen' | 'write'): void {
    if (this.closed) return;
    const normalizedFrom = normalizeIpv4(fromAddress);

    // Relay peer (Home Assistant) -> Whombat: accept `0x69` reads through the serialized queue; refuse `0x6B` writes.
    if (this.relay?.allowedSources.has(normalizedFrom)) {
      this.handleRelayPeerRequest(msg, normalizedFrom, portKind);
      return;
    }

    // Only accept pump frames from the gateway on the listen port.
    if (portKind !== 'listen' || !this.allowedSources.has(normalizedFrom)) return;

    const frame = parseNibeGwFrame(msg);
    if (frame.kind === 'invalid') return;

    // Forward every valid gateway frame except `0x6C` write replies to the read-only relay target.
    if (this.relay && frame.kind !== 'write_response') {
      const relay = this.relay;
      void this.socket.send(msg, relay.targetPort, relay.targetHost).then(
        () => {
          if (
            !this.closed &&
            this.relayStatusValue?.state === 'fault' &&
            this.relayStatusValue.faultCode === 'send_failed'
          ) {
            this.setRelayStatus(
              this.isExternalControllerActive(this.opts.ctx.now())
                ? { state: 'external_controller' }
                : { state: 'active' },
            );
          }
        },
        (err: unknown) => {
          if (!this.closed) {
            const detail = err instanceof Error ? err.message.slice(0, 200) : String(err).slice(0, 200);
            this.opts.ctx.log.warn('NibeGW relay forward failed', {
              target: relay.targetHost,
              error: detail,
            });
            if (this.relayStatusValue?.state !== 'external_controller') {
              this.setRelayStatus({ state: 'fault', faultCode: 'send_failed', detail });
            }
          }
        },
      );
    }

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
      } else if (this.consumeTimedOutRead(frame.id, this.opts.ctx.now())) {
        // Late 0x6A for a read Whombat or the relay recently timed out on: accept quietly without alerting.
      } else if (this.relay) {
        // An unsolicited 0x6A while the relay is on means another controller queried NibeGW directly.
        this.recordExternalController('unsolicited_read_reply');
      }
    } else if (frame.kind === 'write_response') {
      const now = this.opts.ctx.now();
      if (this.pending?.kind === 'write') {
        if (now < this.writeCooldownUntil) return;
        if (this.relay && (this.pending.tainted || this.isExternalControllerActive(now))) {
          // Bare 0x6C carries no register id, so it cannot confirm Whombat's write while another controller is active.
          const p = this.pending;
          this.pending = null;
          p.timer.cancel();
          this.writeCooldownUntil = now + p.timeoutMs;
          p.reject(
            new NibeGwError(
              'unconfirmed',
              'Another controller is talking directly to NibeGW; write confirmation could not be verified.',
            ),
          );
          return;
        }
        const p = this.pending;
        this.pending = null;
        p.timer.cancel();
        p.resolve({ accepted: frame.accepted, code: frame.code });
      } else if (now >= this.writeCooldownUntil && this.relay) {
        // Outside our own timed-out write cooldown, an unrequested 0x6C means another controller wrote to NibeGW directly.
        this.recordExternalController('unsolicited_write_reply');
      }
    }
  }

  private handleRelayPeerRequest(msg: Uint8Array, fromAddress: string, portKind: 'listen' | 'write'): void {
    const relay = this.relay;
    if (!relay) return;
    const req = parseNibeGwRequest(msg);
    if (req.kind === 'invalid') return;

    if (req.kind === 'write_request') {
      this.opts.ctx.log.warn('NibeGW relay refused write request from peer (read-only relay)', {
        register: req.registerId,
        from: fromAddress,
      });
      this.opts.onRelayWriteRefused?.({ registerId: req.registerId, fromAddress });
      // Reply immediately with 0x6C denied (0x00) so Home Assistant's nibe library stops retrying cleanly.
      void this.socket.send(WRITE_DENIED_FRAME, relay.targetPort, relay.targetHost).catch(() => undefined);
      return;
    }

    if (portKind !== 'listen') return;
    if (this.pendingRelayReads >= MAX_RELAY_READ_QUEUE) return;
    this.pendingRelayReads++;
    const timeoutMs = this.opts.relayReadTimeoutMs ?? DEFAULT_RELAY_READ_TIMEOUT_MS;
    void this.enqueue(async () => {
      try {
        // Sending through the same serialized queue guarantees HA reads never collide with Whombat writes or cooldowns;
        // the gateway's 0x6A reply flows back to HA automatically via `handleDatagram`.
        await this.sendRead(req.registerId, timeoutMs);
      } catch {
        // Timeout or close: Home Assistant retries its own reads on its polling schedule.
      } finally {
        this.pendingRelayReads = Math.max(0, this.pendingRelayReads - 1);
      }
    });
  }
}
