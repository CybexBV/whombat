// TCP coordinator reachability probes and wire framing for TI Z-Stack (ZNP UNPI), Silicon Labs EmberZNet
// (ASH v2 + EZSP), and dresden elektronik deCONZ (SLIP).
// Every adapter requires a valid protocol reply (never succeeding on bare TCP connect), and then reads whether the
// stick already holds a Zigbee network, and which one, the way herdsman itself reads it at start: Z-Stack's
// `hasConfigured` and NIB, Ember's `networkInit` + `getNetworkParameters`, deCONZ's stored extended PAN ID and key.
import { Socket } from 'node:net';
import { nib as zStackNib } from 'zigbee-herdsman/dist/adapter/z-stack/structs/entries/nib.js';
import type {
  ZigbeeAdapterKind,
  ZigbeeExistingNetworkStatus,
  ZigbeeProbeResult,
  ZigbeeStickNetwork,
} from './types.js';

// ---------------------------------------------------------------------------------------------------------------
// TI Z-Stack ZNP UNPI framing
// ---------------------------------------------------------------------------------------------------------------

const UNPI_SOF = 0xfe;
const ZNP_TYPE_SREQ = 0x01;
const ZNP_TYPE_SRSP = 0x03;
const ZNP_SUBSYS_SYS = 0x01;
const ZNP_CMD_SYS_PING = 0x01;
const ZNP_CMD_SYS_OSAL_NV_LENGTH = 0x13;
const ZNP_CMD_SYS_OSAL_NV_READ_EXT = 0x1c;

export const ZNP_NV_NIB = 0x0021;
export const ZNP_NV_HAS_CONFIGURED_ZSTACK3 = 0x0060;
export const ZNP_NV_HAS_CONFIGURED_ZSTACK1 = 0x0f00;
export const ZNP_HAS_CONFIGURED_VALUE = 0x55;

export interface DecodedZnpFrame {
  type: number;
  subsystem: number;
  commandId: number;
  data: Buffer;
}

/** Computes the XOR frame check sequence over length, cmd0, cmd1 and data bytes (TI ZNP UNPI spec). */
export function znpChecksum(bytes: Uint8Array): number {
  let fcs = 0;
  for (const b of bytes) fcs ^= b;
  return fcs;
}

/** Builds a TI Z-Stack ZNP UNPI frame (`FE len cmd0 cmd1 ...data fcs`). */
export function encodeZnpFrame(
  type: number,
  subsystem: number,
  commandId: number,
  data: Uint8Array = new Uint8Array(),
): Buffer {
  const cmd0 = ((type << 5) & 0xe0) | (subsystem & 0x1f);
  const body = Buffer.alloc(3 + data.length);
  body[0] = data.length;
  body[1] = cmd0;
  body[2] = commandId;
  if (data.length > 0) body.set(data, 3);
  const fcs = znpChecksum(body);
  return Buffer.concat([Buffer.from([UNPI_SOF]), body, Buffer.from([fcs])]);
}

/** Pre-encoded ZNP `SYS:ping` SREQ frame (`FE 00 21 01 20`). */
export const ZNP_SYS_PING_FRAME = encodeZnpFrame(ZNP_TYPE_SREQ, ZNP_SUBSYS_SYS, ZNP_CMD_SYS_PING);

/** Encodes a ZNP `SYS:osalNvLength` SREQ frame: the stick answers the item's length, 0 when it doesn't exist. */
export function encodeZnpOsalNvLength(nvId: number): Buffer {
  const data = Buffer.alloc(2);
  data.writeUInt16LE(nvId & 0xffff, 0);
  return encodeZnpFrame(ZNP_TYPE_SREQ, ZNP_SUBSYS_SYS, ZNP_CMD_SYS_OSAL_NV_LENGTH, data);
}

/** Encodes a ZNP `SYS:osalNvReadExt` SREQ frame for a 16-bit NV item ID and 16-bit offset (herdsman's read). */
export function encodeZnpOsalNvReadExt(nvId: number, offset = 0): Buffer {
  const data = Buffer.alloc(4);
  data.writeUInt16LE(nvId & 0xffff, 0);
  data.writeUInt16LE(offset & 0xffff, 2);
  return encodeZnpFrame(ZNP_TYPE_SREQ, ZNP_SUBSYS_SYS, ZNP_CMD_SYS_OSAL_NV_READ_EXT, data);
}

/** Parses the first complete valid ZNP UNPI frame from a buffer, returning null if incomplete or invalid. */
export function decodeZnpFrame(buf: Uint8Array): DecodedZnpFrame | null {
  const { frames } = decodeZnpFrames(Buffer.from(buf));
  return frames[0] ?? null;
}

/** Extracts all complete valid ZNP UNPI frames from a stream buffer and returns any incomplete tail. */
export function decodeZnpFrames(buf: Buffer): { frames: DecodedZnpFrame[]; rest: Buffer } {
  const frames: DecodedZnpFrame[] = [];
  let offset = 0;
  while (offset < buf.length) {
    const sofIdx = buf.indexOf(UNPI_SOF, offset);
    if (sofIdx < 0) {
      return { frames, rest: Buffer.alloc(0) };
    }
    if (buf.length - sofIdx < 5) {
      return { frames, rest: buf.subarray(sofIdx) };
    }
    const len = buf[sofIdx + 1] ?? 0;
    const frameLen = 4 + len + 1;
    if (buf.length - sofIdx < frameLen) {
      return { frames, rest: buf.subarray(sofIdx) };
    }
    const body = buf.subarray(sofIdx + 1, sofIdx + 4 + len);
    const expectedFcs = znpChecksum(body);
    if (buf[sofIdx + 4 + len] !== expectedFcs) {
      offset = sofIdx + 1;
      continue;
    }
    const cmd0 = buf[sofIdx + 2] ?? 0;
    frames.push({
      type: (cmd0 & 0xe0) >> 5,
      subsystem: cmd0 & 0x1f,
      commandId: buf[sofIdx + 3] ?? 0,
      data: Buffer.from(buf.subarray(sofIdx + 4, sofIdx + 4 + len)),
    });
    offset = sofIdx + frameLen;
  }
  return { frames, rest: Buffer.alloc(0) };
}

/** Returns true when `buf` contains a valid ZNP `SYS:ping` SRSP (`FE 02 61 01 <capLo> <capHi> <fcs>`). */
export function isZnpPingResponse(buf: Uint8Array): boolean {
  const { frames } = decodeZnpFrames(Buffer.from(buf));
  return frames.some(
    (frame) =>
      frame.type === ZNP_TYPE_SRSP &&
      frame.subsystem === ZNP_SUBSYS_SYS &&
      frame.commandId === ZNP_CMD_SYS_PING &&
      frame.data.length >= 2,
  );
}

// ---------------------------------------------------------------------------------------------------------------
// Silicon Labs EmberZNet ASH v2 + EZSP framing
// ---------------------------------------------------------------------------------------------------------------

const ASH_FLAG = 0x7e;
const ASH_ESC = 0x7d;
const ASH_FLIP = 0x20;
const ASH_CANCEL = 0x1a;
const ASH_CTRL_RST = 0xc0;
const ASH_CTRL_RSTACK = 0xc1;
const ASH_VERSION = 0x02;
const ASH_RESERVED = new Set([0x7e, 0x11, 0x13, 0x7d, 0x18, 0x1a]);

/** Standard CRC-16/CCITT-FALSE (init 0xFFFF, polynomial 0x1021) used by ASH v2 frames. */
export function ashCrc16(bytes: Uint8Array): number {
  let crc = 0xffff;
  for (const byte of bytes) {
    crc ^= byte << 8;
    for (let bit = 0; bit < 8; bit++) {
      crc = (crc & 0x8000) !== 0 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
  }
  return crc;
}

/** ASH v2 data field pseudo-randomisation (LFSR seed 0x42, polynomial 0xB8). Symmetric for TX and RX. */
export function ashRandomize(bytes: Uint8Array): Buffer {
  const out = Buffer.alloc(bytes.length);
  let rand = 0x42;
  for (let i = 0; i < bytes.length; i++) {
    out[i] = (bytes[i] ?? 0) ^ rand;
    rand = (rand & 0x01) !== 0 ? (rand >> 1) ^ 0xb8 : rand >> 1;
  }
  return out;
}

function ashStuff(bytes: Uint8Array): Buffer {
  const out: number[] = [];
  for (const b of bytes) {
    if (ASH_RESERVED.has(b)) {
      out.push(ASH_ESC, b ^ ASH_FLIP);
    } else {
      out.push(b);
    }
  }
  return Buffer.from(out);
}

function ashUnstuff(bytes: Uint8Array): Buffer | null {
  const out: number[] = [];
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i] ?? 0;
    if (b === ASH_ESC) {
      i += 1;
      if (i >= bytes.length) return null;
      out.push((bytes[i] ?? 0) ^ ASH_FLIP);
    } else {
      out.push(b);
    }
  }
  return Buffer.from(out);
}

/** Encodes an ASH v2 frame (randomising DATA frame payloads when `(control & 0x80) === 0`). */
export function encodeAshFrame(control: number, data?: Uint8Array, prefixCancel = false): Buffer {
  const isData = (control & 0x80) === 0;
  const bodyData =
    data && data.length > 0 ? (isData ? ashRandomize(data) : Buffer.from(data)) : Buffer.alloc(0);
  const raw = Buffer.concat([Buffer.from([control]), bodyData]);
  const crc = ashCrc16(raw);
  const withCrc = Buffer.concat([raw, Buffer.from([(crc >> 8) & 0xff, crc & 0xff])]);
  const stuffed = ashStuff(withCrc);
  return prefixCancel
    ? Buffer.concat([Buffer.from([ASH_CANCEL]), stuffed, Buffer.from([ASH_FLAG])])
    : Buffer.concat([stuffed, Buffer.from([ASH_FLAG])]);
}

/** ASH v2 host reset frame (`1A C0 38 BC 7E`). */
export const ASH_RST_FRAME = encodeAshFrame(ASH_CTRL_RST, undefined, true);

/** ASH DATA frame 0 carrying the legacy EZSP `version(4)` request (`seq=0, ctrl=0, id=0, desired=4`). */
export const EMBER_EZSP_VERSION_FRAME = encodeAshFrame(0x00, Buffer.from([0x00, 0x00, 0x00, 0x04]));

/** EZSP frame ids the probe uses (herdsman `EzspFrameID`). */
export const EZSP_ID_VERSION = 0x0000;
export const EZSP_ID_NETWORK_INIT = 0x0017;
export const EZSP_ID_STACK_STATUS_HANDLER = 0x0019;
export const EZSP_ID_GET_NETWORK_PARAMETERS = 0x0028;
/** `EmberNetworkInitBitmask.PARENT_INFO_IN_TOKEN | END_DEVICE_REJOIN_ON_REBOOT`, as herdsman's `initTrustCenter`. */
const EZSP_NETWORK_INIT_BITMASK = 0x0003;
/** Frame control bits of an EZSP reply (herdsman `ezsp/consts`). */
const EZSP_FRAME_CONTROL_RESPONSE = 0x80;
const EZSP_FRAME_CONTROL_ASYNCH_CB = 0x10;
/** Network-init answers: EmberStatus before EZSP 14, SLStatus from 14 (herdsman `EMBER_TO_SL_STATUS_MAP`). */
const EMBER_STATUS_NOT_JOINED = 0x93;
const SL_STATUS_NOT_JOINED = 0x17;
/** The oldest EZSP herdsman's Ember adapter starts (its `EZSP_MIN_PROTOCOL_VERSION`, EmberZNet 7.4). */
export const EMBER_MIN_EZSP_VERSION = 13;

/** Builds an ASH DATA control byte: frame number, retransmit flag, and the next frame number expected from the NCP. */
export function ashDataControl(frmNum: number, ackNum: number, reTx = false): number {
  return ((frmNum & 0x07) << 4) | (reTx ? 0x08 : 0x00) | (ackNum & 0x07);
}

/** Encodes an EZSP command in the extended frame format (EZSP 8+): `seq, fc lo, fc hi = 0x01, id lo, id hi, params`. */
export function encodeEzspExtended(
  seq: number,
  frameId: number,
  params: Uint8Array = new Uint8Array(),
): Buffer {
  return Buffer.concat([
    Buffer.from([seq & 0xff, 0x00, 0x01, frameId & 0xff, (frameId >> 8) & 0xff]),
    Buffer.from(params),
  ]);
}

export interface DecodedEzspFrame {
  seq: number;
  frameControl: number;
  frameId: number;
  params: Buffer;
}

/** Decodes an extended-format EZSP frame (the format every frame after the first `version` uses). */
export function decodeEzspExtended(data: Buffer): DecodedEzspFrame | null {
  if (data.length < 5) return null;
  return {
    seq: data[0] ?? 0,
    frameControl: data[1] ?? 0,
    frameId: (data[3] ?? 0) | ((data[4] ?? 0) << 8),
    params: data.subarray(5),
  };
}

export interface DecodedAshFrame {
  control: number;
  data: Buffer;
}

/** Extracts complete CRC-verified ASH v2 frames from a stream buffer (de-randomising DATA frames). */
export function decodeAshFrames(buf: Buffer): { frames: DecodedAshFrame[]; rest: Buffer } {
  const frames: DecodedAshFrame[] = [];
  let start = 0;
  while (start < buf.length) {
    const flagIdx = buf.indexOf(ASH_FLAG, start);
    if (flagIdx < 0) {
      return { frames, rest: buf.subarray(start) };
    }
    let slice = buf.subarray(start, flagIdx);
    start = flagIdx + 1;
    const cancelIdx = slice.lastIndexOf(ASH_CANCEL);
    if (cancelIdx >= 0) {
      slice = slice.subarray(cancelIdx + 1);
    }
    if (slice.length < 3) continue;
    const unstuffed = ashUnstuff(slice);
    if (!unstuffed || unstuffed.length < 3) continue;
    const payloadWithCtrl = unstuffed.subarray(0, unstuffed.length - 2);
    const rxCrc = ((unstuffed[unstuffed.length - 2] ?? 0) << 8) | (unstuffed[unstuffed.length - 1] ?? 0);
    if (ashCrc16(payloadWithCtrl) !== rxCrc) continue;
    const control = payloadWithCtrl[0] ?? 0;
    const rawData = payloadWithCtrl.subarray(1);
    const isData = (control & 0x80) === 0;
    frames.push({
      control,
      data: isData ? ashRandomize(rawData) : Buffer.from(rawData),
    });
  }
  return { frames, rest: Buffer.alloc(0) };
}

function isAshRstack(frame: DecodedAshFrame): boolean {
  return frame.control === ASH_CTRL_RSTACK && frame.data.length >= 2 && frame.data[0] === ASH_VERSION;
}

function isEzspVersionResponse(frame: DecodedAshFrame): boolean {
  if ((frame.control & 0x80) !== 0) return false;
  const d = frame.data;
  // Legacy EZSP VERSION response: [seq, frameControl (bit 7 = 1), frameId (0x00), protocolVersion, stackType, stackVerLo, stackVerHi]
  return d.length >= 7 && (d[1] ?? 0) >= 0x80 && d[2] === 0x00 && (d[3] ?? 0) >= 4;
}

// ---------------------------------------------------------------------------------------------------------------
// dresden elektronik deCONZ SLIP framing (VERSION 0x0D & READ_PARAMETER 0x0A)
// ---------------------------------------------------------------------------------------------------------------

const SLIP_END = 0xc0;
const SLIP_ESC = 0xdb;
const SLIP_ESC_END = 0xdc;
const SLIP_ESC_ESC = 0xdd;

const DECONZ_CMD_VERSION = 0x0d;
const DECONZ_CMD_READ_PARAMETER = 0x0a;

/** deCONZ parameter ids the probe reads (herdsman `deconz/driver/constants` `ParamId`). */
export const DECONZ_PARAM_NWK_PANID = 0x05;
export const DECONZ_PARAM_NWK_EXTENDED_PANID = 0x08;
export const DECONZ_PARAM_APS_USE_EXTENDED_PANID = 0x0b;
export const DECONZ_PARAM_STK_NETWORK_KEY = 0x18;

/** Computes the 16-bit little-endian two's-complement checksum used by deCONZ serial frames. */
export function deconzChecksum(bytes: Uint8Array): Buffer {
  let sum = 0;
  for (const b of bytes) sum += b;
  const crc = (~sum + 1) & 0xffff;
  return Buffer.from([crc & 0xff, (crc >> 8) & 0xff]);
}

/** Encodes a deCONZ command frame with 2-byte checksum and SLIP delimiters. */
export function encodeDeconzFrame(payload: Uint8Array): Buffer {
  const frame = Buffer.concat([Buffer.from(payload), deconzChecksum(payload)]);
  const out: number[] = [SLIP_END];
  for (const b of frame) {
    if (b === SLIP_END) out.push(SLIP_ESC, SLIP_ESC_END);
    else if (b === SLIP_ESC) out.push(SLIP_ESC, SLIP_ESC_ESC);
    else out.push(b);
  }
  out.push(SLIP_END);
  return Buffer.from(out);
}

/** Decodes complete checksum-verified deCONZ SLIP frames from a stream buffer. */
export function decodeDeconzFrames(buf: Buffer): { frames: Buffer[]; rest: Buffer } {
  const frames: Buffer[] = [];
  let start = 0;
  while (start < buf.length) {
    const endIdx = buf.indexOf(SLIP_END, start);
    if (endIdx < 0) {
      return { frames, rest: buf.subarray(start) };
    }
    const raw = buf.subarray(start, endIdx);
    start = endIdx + 1;
    if (raw.length < 4) continue;

    const decoded: number[] = [];
    let valid = true;
    for (let i = 0; i < raw.length; i++) {
      const b = raw[i] ?? 0;
      if (b === SLIP_ESC) {
        i += 1;
        if (i >= raw.length) {
          valid = false;
          break;
        }
        const esc = raw[i] ?? 0;
        if (esc === SLIP_ESC_END) decoded.push(SLIP_END);
        else if (esc === SLIP_ESC_ESC) decoded.push(SLIP_ESC);
        else {
          valid = false;
          break;
        }
      } else {
        decoded.push(b);
      }
    }
    if (!valid || decoded.length < 4) continue;
    const frameBuf = Buffer.from(decoded);
    const body = frameBuf.subarray(0, frameBuf.length - 2);
    const expected = deconzChecksum(body);
    if (frameBuf[frameBuf.length - 2] !== expected[0] || frameBuf[frameBuf.length - 1] !== expected[1]) {
      continue;
    }
    frames.push(body);
  }
  return { frames, rest: Buffer.alloc(0) };
}

/** deCONZ `VERSION` (`0x0D`) request frame (seq=1). */
export const DECONZ_VERSION_FRAME = encodeDeconzFrame(
  Buffer.from([DECONZ_CMD_VERSION, 0x01, 0x00, 0x09, 0x00, 0x00, 0x00, 0x00, 0x00]),
);

/**
 * deCONZ `READ_PARAMETER` (`0x0A`) request, laid out as herdsman's `sendReadParameterRequest`: command, sequence,
 * reserved, frame length and payload length (16-bit LE), the parameter id, then its argument (the key index).
 */
export function encodeDeconzReadParameter(
  seq: number,
  parameterId: number,
  arg: Uint8Array = new Uint8Array(),
): Buffer {
  const frameLength = 8 + arg.length;
  const payloadLength = 1 + arg.length;
  return encodeDeconzFrame(
    Buffer.concat([
      Buffer.from([
        DECONZ_CMD_READ_PARAMETER,
        seq & 0xff,
        0x00,
        frameLength & 0xff,
        (frameLength >> 8) & 0xff,
        payloadLength & 0xff,
        (payloadLength >> 8) & 0xff,
        parameterId,
      ]),
      Buffer.from(arg),
    ]),
  );
}

// ---------------------------------------------------------------------------------------------------------------
// Socket probe runner
// ---------------------------------------------------------------------------------------------------------------

export class ZigbeeProbeError extends Error {
  readonly code: 'not_reached' | 'timed_out';
  constructor(code: 'not_reached' | 'timed_out', message: string) {
    super(message);
    this.code = code;
  }
}

interface ProbeSession {
  socket: Socket;
  write(data: Buffer): void;
  readChunk(timeoutMs: number): Promise<Buffer>;
  close(): void;
}

async function openProbeSession(
  host: string,
  port: number,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<ProbeSession> {
  if (signal?.aborted) {
    throw new ZigbeeProbeError('timed_out', 'Setup aborted.');
  }

  const socket = await new Promise<Socket>((resolve, reject) => {
    const sock = new Socket();
    let settled = false;
    const onAbort = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      sock.destroy();
      reject(new ZigbeeProbeError('timed_out', 'Setup aborted.'));
    };
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', onAbort);
      sock.destroy();
      reject(new ZigbeeProbeError('timed_out', `Timed out connecting to ${host}:${port}.`));
    }, timeoutMs);

    signal?.addEventListener('abort', onAbort, { once: true });

    sock.once('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      sock.destroy();
      reject(new ZigbeeProbeError('not_reached', err.message || `Could not reach ${host}:${port}.`));
    });

    sock.once('connect', () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      resolve(sock);
    });

    sock.connect(port, host);
  });

  const queue: Buffer[] = [];
  let closed = false;
  let closeError: string | null = null;
  let waiter: {
    resolve: (b: Buffer) => void;
    reject: (err: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  } | null = null;

  const flushError = (code: 'not_reached' | 'timed_out', msg: string) => {
    closed = true;
    closeError = msg;
    if (waiter) {
      const w = waiter;
      waiter = null;
      clearTimeout(w.timer);
      w.reject(new ZigbeeProbeError(code, msg));
    }
  };

  socket.on('data', (chunk) => {
    const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
    if (waiter) {
      const w = waiter;
      waiter = null;
      clearTimeout(w.timer);
      w.resolve(buf);
    } else {
      queue.push(buf);
    }
  });
  socket.on('error', (err) => flushError('not_reached', err.message || 'Coordinator connection failed.'));
  socket.on('close', () => flushError('not_reached', 'Coordinator closed the connection before answering.'));

  const onAbort = () => {
    flushError('timed_out', 'Setup aborted.');
    socket.destroy();
  };
  signal?.addEventListener('abort', onAbort, { once: true });

  return {
    socket,
    write(data: Buffer) {
      socket.write(data);
    },
    readChunk(ms: number): Promise<Buffer> {
      const queued = queue.shift();
      if (queued) return Promise.resolve(queued);
      if (closed) {
        return Promise.reject(new ZigbeeProbeError('not_reached', closeError ?? 'Connection closed.'));
      }
      if (signal?.aborted) {
        return Promise.reject(new ZigbeeProbeError('timed_out', 'Setup aborted.'));
      }
      return new Promise<Buffer>((resolve, reject) => {
        const timer = setTimeout(() => {
          if (waiter?.timer === timer) {
            waiter = null;
            reject(new ZigbeeProbeError('timed_out', 'Coordinator did not answer in time.'));
          }
        }, ms);
        waiter = { resolve, reject, timer };
      });
    },
    close() {
      signal?.removeEventListener('abort', onAbort);
      if (waiter) {
        clearTimeout(waiter.timer);
        waiter = null;
      }
      socket.removeAllListeners();
      socket.destroy();
    },
  };
}

async function waitForZnpFrame(
  session: ProbeSession,
  state: { buf: Buffer },
  predicate: (frame: DecodedZnpFrame) => boolean,
  timeoutMs: number,
): Promise<DecodedZnpFrame> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const { frames, rest } = decodeZnpFrames(state.buf);
    state.buf = rest;
    const match = frames.find(predicate);
    if (match) return match;
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      throw new ZigbeeProbeError('timed_out', 'Z-Stack coordinator did not answer SYS:ping.');
    }
    const chunk = await session.readChunk(remaining);
    state.buf = Buffer.concat([state.buf, chunk]);
  }
}

async function probeZStackSession(session: ProbeSession, timeoutMs: number): Promise<ZigbeeProbeResult> {
  const rxState = { buf: Buffer.alloc(0) };

  // 1. Require a valid ZNP SYS:ping SRSP.
  session.write(ZNP_SYS_PING_FRAME);
  await waitForZnpFrame(
    session,
    rxState,
    (f) =>
      f.type === ZNP_TYPE_SRSP &&
      f.subsystem === ZNP_SUBSYS_SYS &&
      f.commandId === ZNP_CMD_SYS_PING &&
      f.data.length >= 2,
    timeoutMs,
  );

  // 2. Read the NV items herdsman decides by (`hasConfigured`, the NIB), without writing anything.
  const nvTimeout = Math.min(600, timeoutMs);
  const sysReply = (commandId: number) =>
    waitForZnpFrame(
      session,
      rxState,
      (f) => f.type === ZNP_TYPE_SRSP && f.subsystem === ZNP_SUBSYS_SYS && f.commandId === commandId,
      nvTimeout,
    );
  // As herdsman's `readItem`: the item's length says whether it exists (0: missing); once it exists, a read that
  // fails is a failed read (whether the stick holds a network is then unknown), never "nothing stored".
  const readNvItem = async (nvId: number): Promise<Buffer | null> => {
    session.write(encodeZnpOsalNvLength(nvId));
    const lengthReply = await sysReply(ZNP_CMD_SYS_OSAL_NV_LENGTH);
    if (lengthReply.data.length < 2) throw new Error('Unreadable NV length reply.');
    const length = lengthReply.data.readUInt16LE(0);
    if (length === 0) return null;
    const chunks: Buffer[] = [];
    let offset = 0;
    while (offset < length) {
      session.write(encodeZnpOsalNvReadExt(nvId, offset));
      const rsp = await sysReply(ZNP_CMD_SYS_OSAL_NV_READ_EXT);
      const status = rsp.data[0] ?? 1;
      const len = rsp.data[1] ?? 0;
      if (status !== 0 || len === 0 || rsp.data.length < 2 + len) {
        throw new Error(`NV item 0x${nvId.toString(16)} could not be read.`);
      }
      chunks.push(rsp.data.subarray(2, 2 + len));
      offset += len;
    }
    return Buffer.concat(chunks).subarray(0, length);
  };

  try {
    const cfg3 = await readNvItem(ZNP_NV_HAS_CONFIGURED_ZSTACK3);
    const configured =
      cfg3?.[0] === ZNP_HAS_CONFIGURED_VALUE ||
      (await readNvItem(ZNP_NV_HAS_CONFIGURED_ZSTACK1))?.[0] === ZNP_HAS_CONFIGURED_VALUE;
    const nibRaw = await readNvItem(ZNP_NV_NIB);
    const nib = nibRaw ? parseZStackNib(nibRaw) : 'blank';
    if (configured || typeof nib === 'object') {
      return {
        reachable: true,
        detectedAdapter: 'zstack',
        existingNetwork: 'present',
        ...(typeof nib === 'object' ? { network: nib } : {}),
      };
    }
    // A NIB herdsman's parser doesn't know might still hold a network: don't call that empty.
    const existingNetwork: ZigbeeExistingNetworkStatus = nib === 'unreadable' ? 'unknown' : 'none';
    return { reachable: true, detectedAdapter: 'zstack', existingNetwork };
  } catch {
    // The stick answered SYS:ping but not the NV reads: whether it holds a network is unknown.
    return { reachable: true, detectedAdapter: 'zstack', existingNetwork: 'unknown' };
  }
}

/**
 * Reads a Z-Stack NIB with herdsman's own parser (which knows the aligned and unaligned layouts): the network's PAN ID
 * and extended PAN ID (big-endian), `blank` when it holds no network, `unreadable` when the layout is unknown.
 */
export function parseZStackNib(raw: Buffer): ZigbeeStickNetwork | 'blank' | 'unreadable' {
  let parsed: ReturnType<typeof zStackNib>;
  try {
    parsed = zStackNib(raw);
  } catch {
    return 'unreadable';
  }
  const extendedPanId = Buffer.from(parsed.extendedPANID).toString('hex');
  if (parsed.nwkPanId === 0xffff || isBlankId(extendedPanId)) return 'blank';
  return { panId: parsed.nwkPanId, extendedPanId };
}

/**
 * Whether the stick holds the network Whombat knows, decided the way herdsman decides to start a stick as it is rather
 * than form over it: the same PAN ID and extended PAN ID (both in Whombat's big-endian order); Z-Stack's start also
 * takes the extended PAN ID reversed, which older herdsman releases wrote.
 */
export function compareStickNetwork(
  check: Pick<ZigbeeProbeResult, 'existingNetwork' | 'network'>,
  network: { panId: number; extendedPanId: string },
  adapter?: ZigbeeAdapterKind,
): 'empty' | 'same' | 'other' | 'unknown' {
  if (check.existingNetwork === 'none') return 'empty';
  if (check.existingNetwork !== 'present' || !check.network) return 'unknown';
  const held = check.network.extendedPanId.toLowerCase();
  const known = network.extendedPanId.toLowerCase();
  const reversed = Buffer.from(known, 'hex').reverse().toString('hex');
  const sameId = held === known || (adapter === 'zstack' && held === reversed);
  return sameId && check.network.panId === network.panId ? 'same' : 'other';
}

function isBlankId(hex: string): boolean {
  return /^(?:0+|f+)$/i.test(hex);
}

/** Waits for an ASH frame; frames that arrived after it (a reply and a callback in one chunk) wait for the next call. */
async function waitForAshFrame(
  session: ProbeSession,
  state: { buf: Buffer; frames?: DecodedAshFrame[] },
  predicate: (frame: DecodedAshFrame) => boolean,
  timeoutMs: number,
  timeoutMsg: string,
): Promise<DecodedAshFrame> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const { frames, rest } = decodeAshFrames(state.buf);
    state.buf = rest;
    const queue = [...(state.frames ?? []), ...frames];
    state.frames = [];
    for (let i = 0; i < queue.length; i++) {
      const frame = queue[i] as DecodedAshFrame;
      if (predicate(frame)) {
        state.frames = queue.slice(i + 1);
        return frame;
      }
    }
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      throw new ZigbeeProbeError('timed_out', timeoutMsg);
    }
    const chunk = await session.readChunk(remaining);
    state.buf = Buffer.concat([state.buf, chunk]);
  }
}

async function probeEmberSession(session: ProbeSession, timeoutMs: number): Promise<ZigbeeProbeResult> {
  const rxState: { buf: Buffer; frames?: DecodedAshFrame[] } = { buf: Buffer.alloc(0) };
  const deadline = Date.now() + timeoutMs;
  const remaining = () => Math.max(1, deadline - Date.now());

  // 1. ASH v2 reset handshake -> require RSTACK.
  session.write(ASH_RST_FRAME);
  await waitForAshFrame(
    session,
    rxState,
    isAshRstack,
    timeoutMs,
    'Ember coordinator did not reply to ASH reset with RSTACK.',
  );

  // 2. EZSP VERSION request -> require a valid EZSP VERSION response.
  session.write(EMBER_EZSP_VERSION_FRAME);
  const versionFrame = await waitForAshFrame(
    session,
    rxState,
    isEzspVersionResponse,
    timeoutMs,
    'Ember coordinator did not reply to EZSP version request.',
  );

  // 3. Ask the stick whether it holds a network, as herdsman's `initTrustCenter` does. Herdsman only starts from
  // EZSP 13; an older stick can't be asked here and is never called empty.
  const ezspVersion = versionFrame.data[3] ?? 0;
  let existingNetwork: ZigbeeExistingNetworkStatus = 'unknown';
  let network: ZigbeeStickNetwork | undefined;
  if (ezspVersion >= 8) {
    try {
      const ezsp = new EzspProbeLink(session, rxState, versionFrame.control);
      const accepted = await ezsp.request(EZSP_ID_VERSION, Buffer.from([ezspVersion]), remaining());
      if ((accepted.params[0] ?? 0) === ezspVersion) {
        const init = new Uint8Array([
          EZSP_NETWORK_INIT_BITMASK & 0xff,
          (EZSP_NETWORK_INIT_BITMASK >> 8) & 0xff,
        ]);
        const initReply = await ezsp.request(EZSP_ID_NETWORK_INIT, init, remaining());
        const initStatus = readEzspStatus(initReply.params, 0, ezspVersion);
        if (initStatus === 0) {
          existingNetwork = 'present';
          // The network comes up a moment later (stackStatusHandler); its parameters are readable from then on.
          await ezsp
            .waitForCallback(EZSP_ID_STACK_STATUS_HANDLER, Math.min(2000, remaining()))
            .catch(() => null);
          const paramsReply = await ezsp.request(EZSP_ID_GET_NETWORK_PARAMETERS, undefined, remaining());
          network = readEmberNetwork(paramsReply.params, ezspVersion) ?? undefined;
        } else if (initStatus === (ezspVersion < 14 ? EMBER_STATUS_NOT_JOINED : SL_STATUS_NOT_JOINED)) {
          existingNetwork = 'none';
        }
      }
    } catch {
      // A stick that answered VERSION but not these requests: whether it holds a network is unknown.
    }
  }

  return {
    reachable: true,
    detectedAdapter: 'ember',
    existingNetwork,
    ...(network ? { network } : {}),
    ezspVersion,
  };
}

/** Reads an EZSP status: one EmberStatus byte before EZSP 14, a 32-bit SLStatus from 14 on (herdsman `readStatus`). */
function readEzspStatus(params: Buffer, offset: number, ezspVersion: number): number | null {
  if (ezspVersion < 14) return params.length > offset ? (params[offset] ?? null) : null;
  return params.length >= offset + 4 ? params.readUInt32LE(offset) : null;
}

/**
 * Reads `getNetworkParameters`' reply (status, node type, `EmberNetworkParameters`): the extended PAN ID comes in
 * the stick's raw byte order and is turned big-endian, the order Whombat stores.
 */
function readEmberNetwork(params: Buffer, ezspVersion: number): ZigbeeStickNetwork | null {
  const statusLength = ezspVersion < 14 ? 1 : 4;
  if (readEzspStatus(params, 0, ezspVersion) !== 0) return null;
  const at = statusLength + 1; // after the node type
  if (params.length < at + 10) return null;
  const extendedPanId = Buffer.from(params.subarray(at, at + 8))
    .reverse()
    .toString('hex');
  const panId = params.readUInt16LE(at + 8);
  if (isBlankId(extendedPanId)) return null;
  return { panId, extendedPanId };
}

/**
 * One EZSP conversation over ASH for the probe: numbers the host's DATA frames, acknowledges every frame the stick
 * sends (so it never resends), and matches replies by EZSP sequence and frame id, setting callbacks aside.
 */
class EzspProbeLink {
  private hostFrame = 1; // frame 0 carried the legacy VERSION request
  private ncpNext: number;
  private seq = 1;
  private readonly callbacks: DecodedEzspFrame[] = [];

  constructor(
    private readonly session: ProbeSession,
    private readonly rxState: { buf: Buffer; frames?: DecodedAshFrame[] },
    firstNcpControl: number,
  ) {
    this.ncpNext = (((firstNcpControl >> 4) & 0x07) + 1) & 0x07;
    session.write(encodeAshFrame(0x80 | this.ncpNext));
  }

  async request(
    frameId: number,
    params: Uint8Array | undefined,
    timeoutMs: number,
  ): Promise<DecodedEzspFrame> {
    const seq = this.seq;
    this.seq = (this.seq + 1) & 0xff;
    const control = ashDataControl(this.hostFrame, this.ncpNext);
    this.hostFrame = (this.hostFrame + 1) & 0x07;
    this.session.write(encodeAshFrame(control, encodeEzspExtended(seq, frameId, params)));
    return await this.next(
      (f) =>
        (f.frameControl & EZSP_FRAME_CONTROL_RESPONSE) !== 0 &&
        (f.frameControl & EZSP_FRAME_CONTROL_ASYNCH_CB) === 0 &&
        f.seq === seq &&
        f.frameId === frameId,
      timeoutMs,
    );
  }

  async waitForCallback(frameId: number, timeoutMs: number): Promise<DecodedEzspFrame> {
    const index = this.callbacks.findIndex((f) => f.frameId === frameId);
    if (index >= 0) return this.callbacks.splice(index, 1)[0] as DecodedEzspFrame;
    return await this.next(
      (f) => (f.frameControl & EZSP_FRAME_CONTROL_ASYNCH_CB) !== 0 && f.frameId === frameId,
      timeoutMs,
    );
  }

  private async next(match: (f: DecodedEzspFrame) => boolean, timeoutMs: number): Promise<DecodedEzspFrame> {
    const frame = await waitForAshFrame(
      this.session,
      this.rxState,
      (frame) => {
        if ((frame.control & 0x80) !== 0) return false;
        const frmNum = (frame.control >> 4) & 0x07;
        if (frmNum !== this.ncpNext) {
          // A frame sent again (or out of order): acknowledge what we have and skip it.
          this.session.write(encodeAshFrame(0x80 | this.ncpNext));
          return false;
        }
        this.ncpNext = (frmNum + 1) & 0x07;
        this.session.write(encodeAshFrame(0x80 | this.ncpNext));
        const ezsp = decodeEzspExtended(frame.data);
        if (!ezsp) return false;
        if (match(ezsp)) return true;
        if ((ezsp.frameControl & EZSP_FRAME_CONTROL_ASYNCH_CB) !== 0) this.callbacks.push(ezsp);
        return false;
      },
      timeoutMs,
      'Ember coordinator did not answer.',
    );
    const ezsp = decodeEzspExtended(frame.data);
    if (!ezsp) throw new ZigbeeProbeError('timed_out', 'Ember coordinator did not answer.');
    return ezsp;
  }
}

async function waitForDeconzFrame(
  session: ProbeSession,
  state: { buf: Buffer },
  predicate: (frame: Buffer) => boolean,
  timeoutMs: number,
  timeoutMsg: string,
): Promise<Buffer> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const { frames, rest } = decodeDeconzFrames(state.buf);
    state.buf = rest;
    const match = frames.find(predicate);
    if (match) return match;
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      throw new ZigbeeProbeError('timed_out', timeoutMsg);
    }
    const chunk = await session.readChunk(remaining);
    state.buf = Buffer.concat([state.buf, chunk]);
  }
}

async function probeDeconzSession(session: ProbeSession, timeoutMs: number): Promise<ZigbeeProbeResult> {
  const rxState = { buf: Buffer.alloc(0) };

  // 1. Require a valid deCONZ VERSION (0x0D) response.
  session.write(DECONZ_VERSION_FRAME);
  await waitForDeconzFrame(
    session,
    rxState,
    (f) => f.length >= 9 && f[0] === DECONZ_CMD_VERSION && f[2] === 0x00 && f.readUInt32LE(5) > 0,
    timeoutMs,
    'deCONZ coordinator did not reply with a valid firmware version.',
  );

  // 2. Read what the stick stores, as herdsman's driver does at start: a stick that isn't connected right now can
  // still hold a network (its extended PAN ID and network key), and starting a new one would wipe it.
  try {
    const readParameter = async (
      seq: number,
      parameterId: number,
      arg?: Uint8Array,
    ): Promise<Buffer | null> => {
      session.write(encodeDeconzReadParameter(seq, parameterId, arg));
      const rsp = await waitForDeconzFrame(
        session,
        rxState,
        (f) => f.length >= 8 && f[0] === DECONZ_CMD_READ_PARAMETER && f[1] === seq && f[7] === parameterId,
        Math.min(600, timeoutMs),
        'Timed out reading deCONZ parameters.',
      );
      if (rsp[2] !== 0x00) return null;
      return rsp.subarray(8);
    };
    const panRaw = await readParameter(0x03, DECONZ_PARAM_NWK_PANID);
    const apsExtRaw = await readParameter(0x04, DECONZ_PARAM_APS_USE_EXTENDED_PANID);
    const nwkExtRaw = await readParameter(0x05, DECONZ_PARAM_NWK_EXTENDED_PANID);
    const keyRaw = await readParameter(0x06, DECONZ_PARAM_STK_NETWORK_KEY, Uint8Array.from([0x00]));
    if (!apsExtRaw || apsExtRaw.length < 8 || !keyRaw || keyRaw.length < 17) {
      return { reachable: true, detectedAdapter: 'deconz', existingNetwork: 'unknown' };
    }
    // 64-bit values come little-endian on the wire; Whombat's order is the number written out (big-endian).
    const hex64 = (raw: Buffer | null) =>
      raw && raw.length >= 8 ? raw.readBigUInt64LE(0).toString(16).padStart(16, '0') : '0'.repeat(16);
    const apsExt = hex64(apsExtRaw);
    const nwkExt = hex64(nwkExtRaw);
    const key = keyRaw.subarray(1, 17).toString('hex'); // after the key index
    if (isBlankId(apsExt) && isBlankId(nwkExt) && isBlankId(key)) {
      return { reachable: true, detectedAdapter: 'deconz', existingNetwork: 'none' };
    }
    const extendedPanId = isBlankId(apsExt) ? nwkExt : apsExt;
    const panId = panRaw && panRaw.length >= 2 ? panRaw.readUInt16LE(0) : null;
    const network =
      !isBlankId(extendedPanId) && panId !== null && panId !== 0xffff ? { panId, extendedPanId } : undefined;
    return {
      reachable: true,
      detectedAdapter: 'deconz',
      existingNetwork: 'present',
      ...(network ? { network } : {}),
    };
  } catch {
    return { reachable: true, detectedAdapter: 'deconz', existingNetwork: 'unknown' };
  }
}

/**
 * Verifies TCP reachability and protocol identity of a network coordinator or serial-bridged USB stick.
 * Requires a valid protocol reply (`SYS:ping` on Z-Stack, ASH RSTACK + EZSP version on Ember, SLIP version on
 * deCONZ) and checks for an existing Zigbee network on the stick where supported.
 */
export async function probeZigbeeTcp(
  host: string,
  port: number,
  options: { adapter: ZigbeeAdapterKind; timeoutMs: number; signal?: AbortSignal },
): Promise<ZigbeeProbeResult> {
  const { adapter, timeoutMs, signal } = options;
  const session = await openProbeSession(host, port, timeoutMs, signal);
  try {
    if (adapter === 'zstack') {
      return await probeZStackSession(session, timeoutMs);
    }
    if (adapter === 'ember') {
      return await probeEmberSession(session, timeoutMs);
    }
    return await probeDeconzSession(session, timeoutMs);
  } finally {
    session.close();
  }
}
