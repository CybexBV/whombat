import { describe, expect, it } from 'vitest';
import { fakeContext } from '../testing.js';
import {
  buildIncomingNibeGwFrame,
  encodeNibeChecksum,
  encodeNibeGwReadRequest,
  encodeNibeGwWriteRequest,
  NIBE_CHECKSUM_ESCAPE,
  NIBE_CMD_DATA,
  NIBE_CMD_PRODUCT_INFO,
  NIBE_CMD_READ_RESP,
  NIBE_CMD_WRITE_RESP,
  NIBE_MODBUS40_ADDR,
  NibeGwClient,
  NibeGwError,
  parseNibeGwFrame,
  type UdpSocketLike,
  verifyNibeChecksum,
} from './nibegw.js';

function makeFakeUdpSocket() {
  let msgHandler: ((msg: Uint8Array, rinfo: { address: string; port: number }) => void) | null = null;
  let boundPort: number | null = null;
  let closed = false;
  const sent: { data: Uint8Array; port: number; host: string }[] = [];

  const socket: UdpSocketLike = {
    async bind(port) {
      boundPort = port;
    },
    async send(data, port, host) {
      sent.push({ data: new Uint8Array(data), port, host });
    },
    onMessage(handler) {
      msgHandler = handler;
    },
    onError() {},
    async close() {
      closed = true;
    },
  };

  return {
    socket,
    sent,
    get boundPort() {
      return boundPort;
    },
    get closed() {
      return closed;
    },
    emit(msg: Uint8Array, address = '192.0.2.20', port = 9999) {
      msgHandler?.(msg, { address, port });
    },
  };
}

describe('NibeGW frame codec', () => {
  it('encodes 0x69 read requests and 0x6B write requests with documented XOR checksum', () => {
    // Register 40004 = 0x9C44 -> LE: 0x44, 0x9C
    const read = encodeNibeGwReadRequest(40004);
    expect([...read]).toEqual([0xc0, 0x69, 0x02, 0x44, 0x9c, 0xc0 ^ 0x69 ^ 0x02 ^ 0x44 ^ 0x9c]);

    // Register 47011 = 0xB7A3 -> LE: 0xA3, 0xB7; value -2 (s8) -> 0xFFFFFFFE LE
    const write = encodeNibeGwWriteRequest(47011, -2, 's8');
    expect([...write.subarray(0, 9)]).toEqual([0xc0, 0x6b, 0x06, 0xa3, 0xb7, 0xfe, 0xff, 0xff, 0xff]);
    expect(write[9]).toBe(encodeNibeChecksum(write, 0, 9));
  });

  it('substitutes 0x5C checksum with 0xC5 and rejects false 0xC5 matches', () => {
    // Find a register whose read-request XOR evaluates to 0x5C:
    // 0xC0 ^ 0x69 ^ 0x02 = 0xAB. We want 0xAB ^ lo ^ hi = 0x5C => lo ^ hi = 0xF7 (e.g. lo=0xF7, hi=0x00 => reg 247)
    const read5c = encodeNibeGwReadRequest(247);
    expect(read5c[5]).toBe(NIBE_CHECKSUM_ESCAPE);

    expect(verifyNibeChecksum(0x5c, 0xc5)).toBe(true);
    expect(verifyNibeChecksum(0x5c, 0x5c)).toBe(true);
    // Strict AND rule: 0xC5 is ONLY valid when calculated is 0x5C (or 0xC5 itself).
    expect(verifyNibeChecksum(0x12, 0xc5)).toBe(false);
    expect(verifyNibeChecksum(0xc5, 0xc5)).toBe(true);
  });

  it('parses 0x68 data frames, skips 0xFFFF padding, and unescapes 0x5C 0x5C bytes', () => {
    // Entry 1: reg 40004 (0x9C44) = 0x005C (92 => 9.2 °C, contains 0x5C!)
    // Entry 2: padding 0xFFFF
    const payload = Uint8Array.from([0x44, 0x9c, 0x5c, 0x00, 0xff, 0xff, 0x00, 0x00]);
    const escaped = buildIncomingNibeGwFrame(NIBE_MODBUS40_ADDR, NIBE_CMD_DATA, payload, { escape: true });
    // Payload had one 0x5C, so escaped wire frame is 1 byte longer than 6 + payload.length.
    expect(escaped.length).toBe(6 + payload.length + 1);

    const parsed = parseNibeGwFrame(escaped);
    expect(parsed).toEqual({
      kind: 'data',
      addr: NIBE_MODBUS40_ADDR,
      entries: [{ id: 40004, raw16: 0x005c }],
    });

    // Also accepts already-unescaped UDP frames from ESPHome/classic gateways.
    const unescaped = buildIncomingNibeGwFrame(NIBE_MODBUS40_ADDR, NIBE_CMD_DATA, payload, { escape: false });
    expect(parseNibeGwFrame(unescaped)).toEqual(parsed);
  });

  it('parses 0x6A read response, 0x6C write response and 0x6D product info', () => {
    const readResp = buildIncomingNibeGwFrame(
      NIBE_MODBUS40_ADDR,
      NIBE_CMD_READ_RESP,
      Uint8Array.from([0x44, 0x9c, 0xd7, 0x00, 0x00, 0x00]),
    );
    expect(parseNibeGwFrame(readResp)).toEqual({
      kind: 'read_response',
      addr: NIBE_MODBUS40_ADDR,
      id: 40004,
      raw32: 215,
    });

    const writeOk = buildIncomingNibeGwFrame(
      NIBE_MODBUS40_ADDR,
      NIBE_CMD_WRITE_RESP,
      Uint8Array.from([0x01]),
    );
    expect(parseNibeGwFrame(writeOk)).toEqual({
      kind: 'write_response',
      addr: NIBE_MODBUS40_ADDR,
      accepted: true,
      code: 1,
    });

    const writeFail = buildIncomingNibeGwFrame(
      NIBE_MODBUS40_ADDR,
      NIBE_CMD_WRITE_RESP,
      Uint8Array.from([0x00]),
    );
    expect(parseNibeGwFrame(writeFail)).toEqual({
      kind: 'write_response',
      addr: NIBE_MODBUS40_ADDR,
      accepted: false,
      code: 0,
    });

    const productPayload = Uint8Array.from([0x00, 0x25, 0x80, ...Buffer.from('F1155-12\0\0', 'ascii')]);
    const prod = buildIncomingNibeGwFrame(NIBE_MODBUS40_ADDR, NIBE_CMD_PRODUCT_INFO, productPayload);
    expect(parseNibeGwFrame(prod)).toEqual({
      kind: 'product_info',
      addr: NIBE_MODBUS40_ADDR,
      version: 0x2580,
      model: 'F1155-12',
    });
  });

  it('rejects corrupted frames and ignores non-MODBUS40 addresses', () => {
    expect(parseNibeGwFrame(Uint8Array.from([0x5c, 0x00, 0x20]))).toEqual({
      kind: 'invalid',
      reason: 'too_short',
    });
    const valid = buildIncomingNibeGwFrame(NIBE_MODBUS40_ADDR, NIBE_CMD_WRITE_RESP, Uint8Array.from([0x01]));
    const corrupted = new Uint8Array(valid);
    corrupted[corrupted.length - 1] = (corrupted[corrupted.length - 1] ?? 0) ^ 0xff;
    expect(parseNibeGwFrame(corrupted)).toEqual({
      kind: 'invalid',
      reason: 'checksum_mismatch',
    });

    const rmu = buildIncomingNibeGwFrame(0x19, NIBE_CMD_DATA, Uint8Array.from([0x01, 0x02, 0x03, 0x04]));
    expect(parseNibeGwFrame(rmu)).toEqual({ kind: 'ignored', addr: 0x19, cmd: NIBE_CMD_DATA });
  });
});

describe('NibeGwClient', () => {
  it('sends reads and writes to their respective ports and times out cleanly on fake clock', async () => {
    const ctx = fakeContext();
    const fake = makeFakeUdpSocket();
    const client = await NibeGwClient.open({
      host: '192.0.2.20',
      listenPort: 9999,
      readPort: 10000,
      writePort: 10001,
      ctx,
      socketFactory: () => fake.socket,
    });

    expect(fake.boundPort).toBe(9999);

    const readPromise = client.readRegister(40004, 3_000);
    await Promise.resolve();
    expect(fake.sent).toHaveLength(1);
    expect(fake.sent[0]?.port).toBe(10000);

    fake.emit(
      buildIncomingNibeGwFrame(
        NIBE_MODBUS40_ADDR,
        NIBE_CMD_READ_RESP,
        Uint8Array.from([0x44, 0x9c, 0x10, 0x01, 0x00, 0x00]),
      ),
    );
    expect(await readPromise).toBe(0x0110);

    const writePromise = client.writeRegister(47011, 2, 's8', 3_000);
    await Promise.resolve();
    expect(fake.sent).toHaveLength(2);
    expect(fake.sent[1]?.port).toBe(10001);

    ctx.advance(3_000);
    await expect(writePromise).rejects.toMatchObject({ reason: 'timeout' });
    await expect(writePromise).rejects.toBeInstanceOf(NibeGwError);

    await client.close();
    expect(fake.closed).toBe(true);
  });
});
