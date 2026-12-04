// Zero-dependency Modbus TCP client for Nibe S-series heat pumps and SMO S40 (port 502).
import { connect } from 'node:net';
import { type ActionDeadline, ActionTooLateError, tooLate } from '../deadline.js';
import type { IntegrationContext } from '../integration.js';
import type { NibeModbusRegisterType } from './schema.js';

export type ModbusFailure = 'timeout' | 'unreachable' | 'closed' | 'exception' | 'protocol' | 'invalid';

export const MODBUS_EXCEPTIONS: Readonly<Record<number, string>> = {
  1: 'Illegal function',
  2: 'Illegal data address',
  3: 'Illegal data value',
  4: 'Server device failure',
  5: 'Acknowledge',
  6: 'Server device busy',
  8: 'Memory parity error',
  10: 'Gateway path unavailable',
  11: 'Gateway target device failed to respond',
};

export class ModbusError extends Error {
  constructor(
    readonly reason: ModbusFailure,
    message: string,
    readonly code: number | null = null,
  ) {
    super(message);
    this.name = 'ModbusError';
  }
}

export const MODBUS_LIMITS = {
  readBits: 2000,
  readRegisters: 125,
  writeRegisters: 123,
  address: 0xffff,
} as const;

export interface TcpSocketLike {
  write(data: Uint8Array): void;
  onData(handler: (chunk: Uint8Array) => void): void;
  onClose(handler: () => void): void;
  onError(handler: (err: Error) => void): void;
  destroy(): void;
}

export interface TcpConnectOptions {
  host: string;
  port: number;
  timeoutMs: number;
  ctx: Pick<IntegrationContext, 'setTimeout' | 'signal'>;
}

export type TcpConnector = (opts: TcpConnectOptions) => Promise<TcpSocketLike>;

/** Production TCP connector using Node's `node:net`. */
export const connectNodeTcp: TcpConnector = ({ host, port, timeoutMs, ctx }) =>
  new Promise((resolve, reject) => {
    if (ctx.signal.aborted) {
      reject(new ModbusError('closed', 'Connection aborted.'));
      return;
    }
    const socket = connect({ host, port });
    socket.setNoDelay(true);

    let settled = false;
    const cleanup = () => {
      timer.cancel();
      ctx.signal.removeEventListener('abort', onAbort);
    };
    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      socket.destroy();
      reject(new ModbusError('closed', 'Connection aborted.'));
    };
    const timer = ctx.setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      socket.destroy();
      reject(new ModbusError('timeout', 'Heat pump did not accept a TCP connection in time.'));
    }, timeoutMs);

    ctx.signal.addEventListener('abort', onAbort, { once: true });

    socket.once('connect', () => {
      if (settled) return;
      settled = true;
      cleanup();
      socket.removeAllListeners('error');
      resolve({
        write(data) {
          socket.write(data);
        },
        onData(handler) {
          socket.on('data', (chunk: Buffer) => handler(chunk));
        },
        onClose(handler) {
          socket.on('close', handler);
        },
        onError(handler) {
          socket.on('error', handler);
        },
        destroy() {
          socket.destroy();
        },
      });
    });

    socket.once('error', (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      socket.destroy();
      reject(new ModbusError('unreachable', err.message || ''));
    });
  });

export interface ModbusClientOptions {
  host: string;
  port: number;
  unitId: number;
  timeoutMs: number;
  connectTimeoutMs?: number;
  ctx: Pick<IntegrationContext, 'setTimeout' | 'signal' | 'now'>;
  connector?: TcpConnector;
}

interface PendingRequest {
  tid: number;
  fc: number;
  resolve(pdu: Buffer): void;
  reject(err: ModbusError): void;
  timer: { cancel(): void };
}

const READ_FC: Readonly<Record<NibeModbusRegisterType, number>> = {
  coil: 1,
  discrete: 2,
  holding: 3,
  input: 4,
};

function checkRange(address: number, quantity: number, max: number): void {
  if (!Number.isInteger(address) || address < 0 || address > MODBUS_LIMITS.address) {
    throw new ModbusError('invalid', `Address ${address} is outside 0–65535.`);
  }
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > max) {
    throw new ModbusError('invalid', `Quantity must be between 1 and ${max}.`);
  }
  if (address + quantity - 1 > MODBUS_LIMITS.address) {
    throw new ModbusError('invalid', 'Requested registers exceed address 65535.');
  }
}

function checkWord(value: number): void {
  if (!Number.isInteger(value) || value < 0 || value > 0xffff) {
    throw new ModbusError('invalid', `Value ${value} does not fit in a 16-bit register.`);
  }
}

function unpackBits(bytes: Buffer, count: number): boolean[] {
  const out: boolean[] = [];
  for (let i = 0; i < count; i++) {
    out.push((((bytes[i >> 3] ?? 0) >> (i & 7)) & 1) === 1);
  }
  return out;
}

/** Single-connection Modbus TCP client with MBAP framing and serialized in-flight requests. */
export class ModbusTcpClient {
  private readonly socket: TcpSocketLike;
  private readonly unitId: number;
  private readonly timeoutMs: number;
  private readonly ctx: Pick<IntegrationContext, 'setTimeout' | 'signal' | 'now'>;
  private buffer = Buffer.alloc(0);
  private nextTid = 1;
  private pending: PendingRequest | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private failure: ModbusError | null = null;

  private constructor(
    socket: TcpSocketLike,
    unitId: number,
    timeoutMs: number,
    ctx: Pick<IntegrationContext, 'setTimeout' | 'signal' | 'now'>,
  ) {
    this.socket = socket;
    this.unitId = unitId;
    this.timeoutMs = timeoutMs;
    this.ctx = ctx;
    socket.onData((chunk) => this.onData(chunk));
    socket.onError((err) =>
      this.fail(new ModbusError('closed', err.message || 'Modbus TCP connection broke.')),
    );
    socket.onClose(() => this.fail(new ModbusError('closed', 'Modbus TCP connection closed.')));
  }

  static async connect(options: ModbusClientOptions): Promise<ModbusTcpClient> {
    if (!Number.isInteger(options.unitId) || options.unitId < 0 || options.unitId > 255) {
      throw new ModbusError('invalid', 'Unit id must be 0–255.');
    }
    if (!Number.isInteger(options.port) || options.port < 1 || options.port > 65535) {
      throw new ModbusError('invalid', 'Port must be 1–65535.');
    }
    const connector = options.connector ?? connectNodeTcp;
    const socket = await connector({
      host: options.host,
      port: options.port,
      timeoutMs: options.connectTimeoutMs ?? options.timeoutMs,
      ctx: options.ctx,
    });
    return new ModbusTcpClient(socket, options.unitId, options.timeoutMs, options.ctx);
  }

  get isClosed(): boolean {
    return this.failure !== null;
  }

  close(): void {
    this.fail(new ModbusError('closed', 'Modbus TCP connection closed.'));
    this.socket.destroy();
  }

  readCoils(address: number, quantity: number): Promise<boolean[]> {
    return this.read('coil', address, quantity) as Promise<boolean[]>;
  }

  readDiscreteInputs(address: number, quantity: number): Promise<boolean[]> {
    return this.read('discrete', address, quantity) as Promise<boolean[]>;
  }

  readHoldingRegisters(address: number, quantity: number): Promise<number[]> {
    return this.read('holding', address, quantity) as Promise<number[]>;
  }

  readInputRegisters(address: number, quantity: number): Promise<number[]> {
    return this.read('input', address, quantity) as Promise<number[]>;
  }

  async read(table: 'holding' | 'input', address: number, quantity: number): Promise<number[]>;
  async read(table: 'coil' | 'discrete', address: number, quantity: number): Promise<boolean[]>;
  async read(table: NibeModbusRegisterType, address: number, quantity: number): Promise<number[] | boolean[]>;
  async read(
    table: NibeModbusRegisterType,
    address: number,
    quantity: number,
  ): Promise<number[] | boolean[]> {
    const bits = table === 'coil' || table === 'discrete';
    checkRange(address, quantity, bits ? MODBUS_LIMITS.readBits : MODBUS_LIMITS.readRegisters);
    const req = Buffer.alloc(5);
    req[0] = READ_FC[table];
    req.writeUInt16BE(address, 1);
    req.writeUInt16BE(quantity, 3);
    const pdu = await this.request(req);
    const byteCount = pdu[1] ?? 0;
    const data = pdu.subarray(2);
    const expected = bits ? Math.ceil(quantity / 8) : quantity * 2;
    if (byteCount !== expected || data.length !== expected) {
      throw new ModbusError('protocol', 'Unexpected Modbus byte count.');
    }
    if (bits) return unpackBits(data, quantity);
    const words: number[] = [];
    for (let i = 0; i < quantity; i++) {
      words.push(data.readUInt16BE(i * 2));
    }
    return words;
  }

  /** FC05: writes one coil. */
  async writeSingleCoil(address: number, value: boolean, deadline?: ActionDeadline): Promise<void> {
    checkRange(address, 1, 1);
    const req = Buffer.alloc(5);
    req[0] = 5;
    req.writeUInt16BE(address, 1);
    req.writeUInt16BE(value ? 0xff00 : 0x0000, 3);
    const pdu = await this.request(req, deadline);
    if (pdu.length < 5 || !pdu.subarray(0, 5).equals(req)) {
      throw new ModbusError('protocol', 'Heat pump did not confirm coil write.');
    }
  }

  /** FC06: writes one 16-bit holding register. */
  async writeSingleRegister(address: number, value: number, deadline?: ActionDeadline): Promise<void> {
    checkRange(address, 1, 1);
    checkWord(value);
    const req = Buffer.alloc(5);
    req[0] = 6;
    req.writeUInt16BE(address, 1);
    req.writeUInt16BE(value, 3);
    const pdu = await this.request(req, deadline);
    if (pdu.length < 5 || !pdu.subarray(0, 5).equals(req)) {
      throw new ModbusError('protocol', 'Heat pump did not confirm register write.');
    }
  }

  /** FC16: writes multiple consecutive 16-bit holding registers (used for 32-bit settings). */
  async writeMultipleRegisters(
    address: number,
    values: readonly number[],
    deadline?: ActionDeadline,
  ): Promise<void> {
    checkRange(address, values.length, MODBUS_LIMITS.writeRegisters);
    for (const v of values) checkWord(v);
    const req = Buffer.alloc(6 + values.length * 2);
    req[0] = 16;
    req.writeUInt16BE(address, 1);
    req.writeUInt16BE(values.length, 3);
    req[5] = values.length * 2;
    values.forEach((v, i) => {
      req.writeUInt16BE(v, 6 + i * 2);
    });
    const pdu = await this.request(req, deadline);
    if (pdu.length < 5 || !pdu.subarray(0, 5).equals(req.subarray(0, 5))) {
      throw new ModbusError('protocol', 'Heat pump did not confirm multi-register write.');
    }
  }

  /** FC43/14 Read Device Identification (basic): returns vendor/product/revision when supported, else null. */
  async readDeviceIdentification(): Promise<{ vendor?: string; product?: string; revision?: string } | null> {
    let pdu: Buffer;
    try {
      pdu = await this.request(Buffer.from([0x2b, 0x0e, 0x01, 0x00]));
    } catch (err) {
      if (err instanceof ModbusError && err.reason === 'exception') return null;
      throw err;
    }
    if (pdu[1] !== 0x0e || pdu.length < 7) return null;
    const count = pdu[6] ?? 0;
    const out: { vendor?: string; product?: string; revision?: string } = {};
    let at = 7;
    for (let i = 0; i < count && at + 2 <= pdu.length; i++) {
      const id = pdu[at] ?? 0;
      const len = pdu[at + 1] ?? 0;
      if (at + 2 + len > pdu.length) break;
      const text = pdu
        .subarray(at + 2, at + 2 + len)
        .toString('latin1')
        // biome-ignore lint/suspicious/noControlCharactersInRegex: clean control characters from device identification strings.
        .replace(/[\u0000-\u001f\u007f]/g, '')
        .trim()
        .slice(0, 60);
      if (id === 0 && text) out.vendor = text;
      if (id === 1 && text) out.product = text;
      if (id === 2 && text) out.revision = text;
      at += 2 + len;
    }
    return out.vendor || out.product ? out : null;
  }

  /** Sends `pdu` when its turn comes; a write for an action whose deadline passed by then isn't sent. */
  private request(pdu: Buffer, deadline?: ActionDeadline): Promise<Buffer> {
    const run = this.queue.then(() => {
      if (deadline && tooLate(deadline, this.ctx.now())) throw new ActionTooLateError();
      return this.send(pdu);
    });
    this.queue = run.catch(() => undefined);
    return run;
  }

  private send(pdu: Buffer): Promise<Buffer> {
    if (this.failure) return Promise.reject(this.failure);
    const tid = this.nextTid;
    this.nextTid = (this.nextTid % 0xffff) + 1;
    const frame = Buffer.alloc(7 + pdu.length);
    frame.writeUInt16BE(tid, 0);
    frame.writeUInt16BE(0, 2);
    frame.writeUInt16BE(pdu.length + 1, 4);
    frame[6] = this.unitId;
    pdu.copy(frame, 7);

    return new Promise<Buffer>((resolve, reject) => {
      const timer = this.ctx.setTimeout(() => {
        if (this.pending?.tid !== tid) return;
        this.pending = null;
        reject(new ModbusError('timeout', 'Heat pump did not answer the Modbus request in time.'));
      }, this.timeoutMs);
      this.pending = { tid, fc: pdu[0] ?? 0, resolve, reject, timer };
      try {
        this.socket.write(frame);
      } catch (err) {
        this.pending = null;
        timer.cancel();
        reject(
          new ModbusError('closed', err instanceof Error ? err.message : 'Failed to write Modbus frame.'),
        );
      }
    });
  }

  private onData(chunk: Uint8Array): void {
    this.buffer = Buffer.concat([this.buffer, Buffer.from(chunk)]);
    while (this.buffer.length >= 7) {
      const protocol = this.buffer.readUInt16BE(2);
      const length = this.buffer.readUInt16BE(4);
      if (protocol !== 0 || length < 2 || length > 254) {
        this.fail(new ModbusError('protocol', 'Invalid Modbus TCP MBAP header.'));
        this.socket.destroy();
        return;
      }
      if (this.buffer.length < 6 + length) return;
      const tid = this.buffer.readUInt16BE(0);
      const pdu = Buffer.from(this.buffer.subarray(7, 6 + length));
      this.buffer = this.buffer.subarray(6 + length);
      this.deliver(tid, pdu);
    }
  }

  private deliver(tid: number, pdu: Buffer): void {
    const p = this.pending;
    if (!p || p.tid !== tid) return;
    this.pending = null;
    p.timer.cancel();
    const fc = pdu[0] ?? 0;
    if (fc === (p.fc | 0x80)) {
      const code = pdu[1] ?? 0;
      p.reject(
        new ModbusError(
          'exception',
          `Modbus exception ${code}: ${MODBUS_EXCEPTIONS[code] ?? 'Unknown error'}`,
          code,
        ),
      );
      return;
    }
    if (fc !== p.fc) {
      p.reject(new ModbusError('protocol', 'Modbus function code mismatch.'));
      return;
    }
    p.resolve(pdu);
  }

  private fail(err: ModbusError): void {
    if (!this.failure) this.failure = err;
    const p = this.pending;
    if (p) {
      this.pending = null;
      p.timer.cancel();
      p.reject(err);
    }
  }
}

/** Builds a raw MBAP + PDU frame (used by tests to construct recorded Modbus TCP replies). */
export function buildModbusTcpFrame(tid: number, unitId: number, pdu: Uint8Array): Buffer {
  const buf = Buffer.alloc(7 + pdu.length);
  buf.writeUInt16BE(tid & 0xffff, 0);
  buf.writeUInt16BE(0, 2);
  buf.writeUInt16BE(pdu.length + 1, 4);
  buf[6] = unitId & 0xff;
  Buffer.from(pdu).copy(buf, 7);
  return buf;
}
