import { describe, expect, it } from 'vitest';
import { fakeContext } from '../testing.js';
import {
  buildModbusTcpFrame,
  ModbusError,
  ModbusTcpClient,
  type TcpConnector,
  type TcpSocketLike,
} from './modbus.js';

function makeFakeTcp() {
  let dataHandler: ((chunk: Uint8Array) => void) | null = null;
  let closeHandler: (() => void) | null = null;
  let errorHandler: ((err: Error) => void) | null = null;
  let destroyed = false;
  const written: Buffer[] = [];
  let onWrite: ((frame: Buffer) => void) | null = null;

  const socket: TcpSocketLike = {
    write(chunk) {
      const buf = Buffer.from(chunk);
      written.push(buf);
      onWrite?.(buf);
    },
    onData(h) {
      dataHandler = h;
    },
    onClose(h) {
      closeHandler = h;
    },
    onError(h) {
      errorHandler = h;
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      closeHandler?.();
    },
  };

  const connector: TcpConnector = async () => socket;

  return {
    connector,
    written,
    setOnWrite(fn: (frame: Buffer) => void) {
      onWrite = fn;
    },
    push(chunk: Uint8Array) {
      dataHandler?.(chunk);
    },
    close() {
      closeHandler?.();
    },
    error(err: Error) {
      errorHandler?.(err);
    },
    get destroyed() {
      return destroyed;
    },
  };
}

describe('ModbusTcpClient', () => {
  it('reads input/holding registers, coils and discrete inputs across fragmented chunks', async () => {
    const ctx = fakeContext();
    const fake = makeFakeTcp();
    fake.setOnWrite((req) => {
      const tid = req.readUInt16BE(0);
      const unit = req[6] ?? 1;
      const fc = req[7] ?? 0;
      if (fc === 4) {
        // Return two 16-bit words (0x00D7 = 215, 0xFFCC = -52) split into two TCP chunks.
        const frame = buildModbusTcpFrame(tid, unit, Uint8Array.from([4, 4, 0x00, 0xd7, 0xff, 0xcc]));
        // Send a mismatched TID first to verify it is ignored cleanly.
        fake.push(buildModbusTcpFrame(tid + 99, unit, Uint8Array.from([4, 2, 0x12, 0x34])));
        fake.push(frame.subarray(0, 5));
        fake.push(frame.subarray(5));
      } else if (fc === 1) {
        fake.push(buildModbusTcpFrame(tid, unit, Uint8Array.from([1, 1, 0b0000_0101])));
      } else if (fc === 2) {
        fake.push(buildModbusTcpFrame(tid, unit, Uint8Array.from([2, 1, 0b0000_0010])));
      }
    });

    const client = await ModbusTcpClient.connect({
      host: '198.51.100.10',
      port: 502,
      unitId: 1,
      timeoutMs: 3_000,
      ctx,
      connector: fake.connector,
    });

    expect(await client.readInputRegisters(1, 2)).toEqual([0x00d7, 0xffcc]);
    expect(await client.readCoils(10, 3)).toEqual([true, false, true]);
    expect(await client.readDiscreteInputs(20, 2)).toEqual([false, true]);
    client.close();
  });

  it('writes single coil (FC05), single register (FC06) and multiple registers (FC16)', async () => {
    const ctx = fakeContext();
    const fake = makeFakeTcp();
    fake.setOnWrite((req) => {
      const tid = req.readUInt16BE(0);
      const unit = req[6] ?? 1;
      const pdu = req.subarray(7);
      const fc = pdu[0] ?? 0;
      if (fc === 5 || fc === 6) {
        fake.push(buildModbusTcpFrame(tid, unit, pdu));
      } else if (fc === 16) {
        fake.push(buildModbusTcpFrame(tid, unit, pdu.subarray(0, 5)));
      }
    });

    const client = await ModbusTcpClient.connect({
      host: '198.51.100.10',
      port: 502,
      unitId: 1,
      timeoutMs: 3_000,
      ctx,
      connector: fake.connector,
    });

    await client.writeSingleCoil(5, true);
    await client.writeSingleRegister(30, 0xfffe);
    await client.writeMultipleRegisters(100, [0x0001, 0x0002]);
    expect(fake.written).toHaveLength(3);
    client.close();
  });

  it('reads FC43/14 device identification and falls back to null on exception', async () => {
    const ctx = fakeContext();
    const fake = makeFakeTcp();
    let mode: 'ok' | 'unsupported' = 'ok';
    fake.setOnWrite((req) => {
      const tid = req.readUInt16BE(0);
      const unit = req[6] ?? 1;
      if (mode === 'ok') {
        const vendor = Buffer.from('NIBE');
        const product = Buffer.from('S1155-12');
        const pdu = Buffer.concat([
          Buffer.from([0x2b, 0x0e, 0x01, 0x01, 0x00, 0x00, 0x02]),
          Buffer.from([0x00, vendor.length]),
          vendor,
          Buffer.from([0x01, product.length]),
          product,
        ]);
        fake.push(buildModbusTcpFrame(tid, unit, pdu));
      } else {
        fake.push(buildModbusTcpFrame(tid, unit, Uint8Array.from([0x2b | 0x80, 1])));
      }
    });

    const client = await ModbusTcpClient.connect({
      host: '198.51.100.10',
      port: 502,
      unitId: 1,
      timeoutMs: 3_000,
      ctx,
      connector: fake.connector,
    });

    expect(await client.readDeviceIdentification()).toEqual({ vendor: 'NIBE', product: 'S1155-12' });
    mode = 'unsupported';
    expect(await client.readDeviceIdentification()).toBeNull();
    client.close();
  });

  it('surfaces Modbus exceptions, timeouts, and bad MBAP protocol headers', async () => {
    const ctx = fakeContext();
    const fake = makeFakeTcp();
    let behavior: 'exception' | 'timeout' | 'bad_proto' = 'exception';
    fake.setOnWrite((req) => {
      const tid = req.readUInt16BE(0);
      const unit = req[6] ?? 1;
      if (behavior === 'exception') {
        fake.push(buildModbusTcpFrame(tid, unit, Uint8Array.from([3 | 0x80, 3])));
      } else if (behavior === 'bad_proto') {
        const bad = buildModbusTcpFrame(tid, unit, Uint8Array.from([3, 2, 0, 1]));
        bad.writeUInt16BE(0x1234, 2);
        fake.push(bad);
      }
    });

    const client = await ModbusTcpClient.connect({
      host: '198.51.100.10',
      port: 502,
      unitId: 1,
      timeoutMs: 2_000,
      ctx,
      connector: fake.connector,
    });

    await expect(client.readHoldingRegisters(10, 1)).rejects.toMatchObject({
      reason: 'exception',
      code: 3,
    });

    behavior = 'timeout';
    const pending = client.readHoldingRegisters(10, 1);
    await Promise.resolve();
    ctx.advance(2_000);
    await expect(pending).rejects.toMatchObject({ reason: 'timeout' });

    behavior = 'bad_proto';
    await expect(client.readHoldingRegisters(10, 1)).rejects.toBeInstanceOf(ModbusError);
    expect(client.isClosed).toBe(true);
    expect(fake.destroyed).toBe(true);
  });
});
