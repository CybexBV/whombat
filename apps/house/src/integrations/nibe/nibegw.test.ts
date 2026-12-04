import { describe, expect, it } from 'vitest';
import { fakeContext } from '../testing.js';
import {
  buildIncomingNibeGwFrame,
  createNodeUdpSocket,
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
  parseNibeGwRequest,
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
    const read = encodeNibeGwReadRequest(40004);
    expect([...read]).toEqual([0xc0, 0x69, 0x02, 0x44, 0x9c, 0xc0 ^ 0x69 ^ 0x02 ^ 0x44 ^ 0x9c]);

    const write = encodeNibeGwWriteRequest(47011, -2, 's8');
    expect([...write.subarray(0, 9)]).toEqual([0xc0, 0x6b, 0x06, 0xa3, 0xb7, 0xfe, 0xff, 0xff, 0xff]);
    expect(write[9]).toBe(encodeNibeChecksum(write, 0, 9));
  });

  it('substitutes 0x5C checksum with 0xC5 and rejects false 0xC5 matches', () => {
    const read5c = encodeNibeGwReadRequest(247);
    expect(read5c[5]).toBe(NIBE_CHECKSUM_ESCAPE);

    expect(verifyNibeChecksum(0x5c, 0xc5)).toBe(true);
    expect(verifyNibeChecksum(0x5c, 0x5c)).toBe(true);
    expect(verifyNibeChecksum(0x12, 0xc5)).toBe(false);
    expect(verifyNibeChecksum(0xc5, 0xc5)).toBe(true);
  });

  it('parses wire-escaped 0x68 and 0x6A frames containing 0x5C (outdoor 9.2 °C) without shifting', () => {
    // Bus wire model: payload has 0x5C doubled, LEN counts the doubled wire bytes, and CHK XORs the wire bytes.
    // Entry 1: reg 40004 (0x9C44) = 0x005C (92 => 9.2 °C)
    // Entry 2: reg 40008 (0x9C48) = 0x016D (365 => 36.5 °C)
    // Entry 3: padding 0xFFFF
    const logical = Uint8Array.from([0x44, 0x9c, 0x5c, 0x00, 0x48, 0x9c, 0x6d, 0x01, 0xff, 0xff, 0x00, 0x00]);
    const wire = buildIncomingNibeGwFrame(NIBE_MODBUS40_ADDR, NIBE_CMD_DATA, logical);
    // One 0x5C byte doubled -> wire payload is 13 bytes (not 12), LEN byte equals 13.
    expect(wire[4]).toBe(logical.length + 1);
    expect(wire.length).toBe(6 + logical.length + 1);

    expect(parseNibeGwFrame(wire)).toEqual({
      kind: 'data',
      addr: NIBE_MODBUS40_ADDR,
      entries: [
        { id: 40004, raw16: 92 },
        { id: 40008, raw16: 365 },
      ],
    });

    // Same wire-length doubling on a 0x6A read reply containing 0x005C (and double 0x5C5C).
    const readResp5c = buildIncomingNibeGwFrame(
      NIBE_MODBUS40_ADDR,
      NIBE_CMD_READ_RESP,
      Uint8Array.from([0x44, 0x9c, 0x5c, 0x00, 0x00, 0x00]),
    );
    expect(readResp5c[4]).toBe(7);
    expect(parseNibeGwFrame(readResp5c)).toEqual({
      kind: 'read_response',
      addr: NIBE_MODBUS40_ADDR,
      id: 40004,
      raw32: 0x005c,
    });

    const readResp5c5c = buildIncomingNibeGwFrame(
      NIBE_MODBUS40_ADDR,
      NIBE_CMD_READ_RESP,
      Uint8Array.from([0x44, 0x9c, 0x5c, 0x5c, 0x00, 0x00]),
    );
    expect(readResp5c5c[4]).toBe(8);
    expect(parseNibeGwFrame(readResp5c5c)).toEqual({
      kind: 'read_response',
      addr: NIBE_MODBUS40_ADDR,
      id: 40004,
      raw32: 0x5c5c,
    });
  });

  it('parses 0x6C write responses and 0x6D product info', () => {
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

  it('parses datagrams with trailing ACK (0x06), NAK (0x15) or following blocks appended by ESPHome NibeGW v3.2.0+', () => {
    // 0x68 data frame containing 0x5C (9.2 °C = 0x005C) followed by ESPHome's appended ACK (0x06).
    const dataFrame = buildIncomingNibeGwFrame(
      NIBE_MODBUS40_ADDR,
      NIBE_CMD_DATA,
      Uint8Array.from([0x44, 0x9c, 0x5c, 0x00, 0x48, 0x9c, 0x6d, 0x01]),
    );
    const dataWithAck = Uint8Array.from([...dataFrame, 0x06]);
    expect(parseNibeGwFrame(dataWithAck)).toEqual({
      kind: 'data',
      addr: NIBE_MODBUS40_ADDR,
      entries: [
        { id: 40004, raw16: 92 },
        { id: 40008, raw16: 365 },
      ],
    });

    // 0x6A read reply followed by trailing ACK (0x06).
    const readFrame = buildIncomingNibeGwFrame(
      NIBE_MODBUS40_ADDR,
      NIBE_CMD_READ_RESP,
      Uint8Array.from([0xd4, 0xbe, 0x01, 0x00, 0x00, 0x00]),
    );
    const readWithAck = Uint8Array.from([...readFrame, 0x06]);
    expect(parseNibeGwFrame(readWithAck)).toEqual({
      kind: 'read_response',
      addr: NIBE_MODBUS40_ADDR,
      id: 48852,
      raw32: 1,
    });

    // Valid frame followed by trailing NAK (0x15) or a second block: reads the first block by 5 + LEN.
    const readWithNak = Uint8Array.from([...readFrame, 0x15]);
    expect(parseNibeGwFrame(readWithNak)).toEqual({
      kind: 'read_response',
      addr: NIBE_MODBUS40_ADDR,
      id: 48852,
      raw32: 1,
    });

    // Truncated frame shorter than 6 + LEN must still fail with length_mismatch.
    expect(parseNibeGwFrame(readFrame.subarray(0, readFrame.length - 1))).toEqual({
      kind: 'invalid',
      reason: 'length_mismatch',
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

describe('NibeGwClient security, cooldown and socket binding', () => {
  it('binds production UDP socket exclusively so a second socket on the same port fails with EADDRINUSE', async () => {
    const first = createNodeUdpSocket();
    const second = createNodeUdpSocket();
    try {
      await first.bind(0);
      const port = first.localPort?.();
      expect(port).toBeGreaterThan(0);
      await expect(second.bind(port ?? 0)).rejects.toMatchObject({ code: 'EADDRINUSE' });
    } finally {
      await second.close();
      await first.close();
    }
  });

  it('resolves gateway hostname once and drops datagrams from any other sender IP', async () => {
    const ctx = fakeContext();
    const fake = makeFakeUdpSocket();
    let resolveCalls = 0;
    const seenData: number[] = [];

    const client = await NibeGwClient.open({
      host: 'nibegw.example.com',
      listenPort: 9999,
      readPort: 9999,
      writePort: 10000,
      ctx,
      socketFactory: () => fake.socket,
      resolveHost: async (host) => {
        resolveCalls++;
        expect(host).toBe('nibegw.example.com');
        return ['192.0.2.20'];
      },
      onData: (entries) => {
        for (const e of entries) seenData.push(e.raw16);
      },
    });
    expect(resolveCalls).toBe(1);

    // Spoofed 0x68 data frame from another LAN host must be dropped.
    fake.emit(
      buildIncomingNibeGwFrame(NIBE_MODBUS40_ADDR, NIBE_CMD_DATA, Uint8Array.from([0x44, 0x9c, 0x99, 0x09])),
      '192.0.2.99',
    );
    expect(seenData).toEqual([]);

    // Real gateway frame is accepted.
    fake.emit(
      buildIncomingNibeGwFrame(NIBE_MODBUS40_ADDR, NIBE_CMD_DATA, Uint8Array.from([0x44, 0x9c, 0xd7, 0x00])),
      '192.0.2.20',
    );
    expect(seenData).toEqual([215]);

    // Spoofed 0x6C write confirmation from another IP must NOT confirm a pending write.
    const writeP = client.writeRegister(47011, 2, 's8', 2_000);
    await Promise.resolve();
    expect(fake.sent[0]?.host).toBe('192.0.2.20');
    fake.emit(
      buildIncomingNibeGwFrame(NIBE_MODBUS40_ADDR, NIBE_CMD_WRITE_RESP, Uint8Array.from([0x01])),
      '192.0.2.99',
    );
    // Real gateway rejects the write (0x00): write must receive false, not spoofed true.
    fake.emit(
      buildIncomingNibeGwFrame(NIBE_MODBUS40_ADDR, NIBE_CMD_WRITE_RESP, Uint8Array.from([0x00])),
      '192.0.2.20',
    );
    expect(await writeP).toEqual({ accepted: false, code: 0 });

    await client.close();
  });

  it('enforces a full cooldown after a write timeout so a late 0x6C cannot confirm the next write', async () => {
    const ctx = fakeContext();
    const fake = makeFakeUdpSocket();
    const client = await NibeGwClient.open({
      host: '192.0.2.20',
      listenPort: 9999,
      readPort: 9999,
      writePort: 10000,
      ctx,
      socketFactory: () => fake.socket,
    });

    // Write #1 times out after 2,000 ms.
    const write1 = client.writeRegister(47011, 1, 's8', 2_000);
    await Promise.resolve();
    expect(fake.sent).toHaveLength(1);
    ctx.advance(2_000);
    await expect(write1).rejects.toMatchObject({ reason: 'timeout' });
    await expect(write1).rejects.toBeInstanceOf(NibeGwError);

    // Start Write #2 immediately: it must wait one more timeout window (2,000 ms) before sending 0x6B.
    const write2 = client.writeRegister(47011, 2, 's8', 2_000);
    await Promise.resolve();
    expect(fake.sent).toHaveLength(1);

    // Late 0x6C 0x01 from Write #1 arrives during cooldown (+500 ms): must be ignored!
    ctx.advance(500);
    fake.emit(
      buildIncomingNibeGwFrame(NIBE_MODBUS40_ADDR, NIBE_CMD_WRITE_RESP, Uint8Array.from([0x01])),
      '192.0.2.20',
    );
    await Promise.resolve();
    expect(fake.sent).toHaveLength(1);

    // After the remaining 1,500 ms cooldown elapses, Write #2 is sent.
    ctx.advance(1_500);
    await Promise.resolve();
    expect(fake.sent).toHaveLength(2);
    expect(fake.sent[1]?.port).toBe(10000);

    // Write #2's actual 0x6C 0x00 rejection settles Write #2 accurately.
    fake.emit(
      buildIncomingNibeGwFrame(NIBE_MODBUS40_ADDR, NIBE_CMD_WRITE_RESP, Uint8Array.from([0x00])),
      '192.0.2.20',
    );
    expect(await write2).toEqual({ accepted: false, code: 0 });

    await client.close();
    expect(fake.closed).toBe(true);
  });

  it('parses host-to-gateway read and write requests and rejects corrupt checksums', () => {
    const read = encodeNibeGwReadRequest(40004);
    expect(parseNibeGwRequest(read)).toEqual({ kind: 'read_request', registerId: 40004 });

    const write = encodeNibeGwWriteRequest(47011, -2, 's8');
    expect(parseNibeGwRequest(write)).toEqual({
      kind: 'write_request',
      registerId: 47011,
      raw32: 0xffff_fffe,
    });

    const bad = new Uint8Array(write);
    bad[bad.length - 1] = (bad[bad.length - 1] ?? 0) ^ 0xff;
    expect(parseNibeGwRequest(bad)).toEqual({ kind: 'invalid' });
    expect(parseNibeGwRequest(Uint8Array.of(0xc0, 0x69, 0x02))).toEqual({ kind: 'invalid' });
  });

  it('relays gateway frames and Home Assistant reads both ways while refusing HA writes read-only', async () => {
    const ctx = fakeContext();
    const sockets: ReturnType<typeof makeFakeUdpSocket>[] = [];
    const refusedWrites: { registerId: number; fromAddress: string }[] = [];

    const client = await NibeGwClient.open({
      host: '10.100.0.20',
      listenPort: 9999,
      readPort: 9999,
      writePort: 10000,
      relay: { targetHost: '10.100.0.50', targetPort: 9999, readOnly: true },
      relayReadTimeoutMs: 1_500,
      ctx,
      socketFactory: () => {
        const s = makeFakeUdpSocket();
        sockets.push(s);
        return s.socket;
      },
      onRelayWriteRefused: (info) => refusedWrites.push(info),
    });

    // Listen socket (9999) + relay write socket (10000) both bound.
    expect(sockets).toHaveLength(2);
    const listenSock = sockets[0] as ReturnType<typeof makeFakeUdpSocket>;
    const writeSock = sockets[1] as ReturnType<typeof makeFakeUdpSocket>;
    expect(listenSock.boundPort).toBe(9999);
    expect(writeSock.boundPort).toBe(10000);

    // 1. Gateway -> HA: 0x68 data push forwarded verbatim to Home Assistant.
    const dataFrame = buildIncomingNibeGwFrame(
      NIBE_MODBUS40_ADDR,
      NIBE_CMD_DATA,
      Uint8Array.from([0x44, 0x9c, 0xd7, 0x00]),
    );
    listenSock.emit(dataFrame, '10.100.0.20');
    expect(listenSock.sent).toHaveLength(1);
    expect(listenSock.sent[0]).toEqual({ data: dataFrame, port: 9999, host: '10.100.0.50' });

    // 2. HA -> Gateway -> HA: HA sends 0x69 read request; Whombat forwards to gateway and relays 0x6A reply back to HA.
    const haReadReq = encodeNibeGwReadRequest(40008);
    listenSock.emit(haReadReq, '10.100.0.50');
    await Promise.resolve();
    expect(listenSock.sent.at(-1)).toEqual({ data: haReadReq, port: 9999, host: '10.100.0.20' });

    const gwReadResp = buildIncomingNibeGwFrame(
      NIBE_MODBUS40_ADDR,
      NIBE_CMD_READ_RESP,
      Uint8Array.from([0x48, 0x9c, 0x54, 0x01, 0x00, 0x00]),
    );
    listenSock.emit(gwReadResp, '10.100.0.20');
    expect(listenSock.sent.at(-1)).toEqual({ data: gwReadResp, port: 9999, host: '10.100.0.50' });
    const flush = async () => {
      for (let i = 0; i < 6; i++) await Promise.resolve();
    };
    await flush();

    // 3. Whombat write + queued HA read: Whombat writes to gateway; gateway's 0x6C reply is NOT forwarded to HA!
    const writeP = client.writeRegister(47011, 2, 's8', 2_000);
    await flush();
    const haQueuedRead = encodeNibeGwReadRequest(40012);
    listenSock.emit(haQueuedRead, '10.100.0.50');
    await flush();
    // HA's read waits behind Whombat's active write.
    expect(listenSock.sent.at(-1)).toMatchObject({ host: '10.100.0.20', port: 10000 });

    const sentCountBeforeAck = listenSock.sent.length;
    listenSock.emit(
      buildIncomingNibeGwFrame(NIBE_MODBUS40_ADDR, NIBE_CMD_WRITE_RESP, Uint8Array.from([0x01])),
      '10.100.0.20',
    );
    await flush();
    // While the relay is on, 0x6C is never forwarded to HA; Whombat verifies by reading register 47011 back first!
    const expectedReadBack = encodeNibeGwReadRequest(47011);
    expect(listenSock.sent.slice(sentCountBeforeAck)).toEqual([
      { data: expectedReadBack, port: 9999, host: '10.100.0.20' },
    ]);
    // Gateway answers the 0x69 read-back with the written value 2 (forwarded to HA, and confirms Whombat's write).
    const readBackResp = buildIncomingNibeGwFrame(
      NIBE_MODBUS40_ADDR,
      NIBE_CMD_READ_RESP,
      Uint8Array.from([0xa3, 0xb7, 0x02, 0x00, 0x00, 0x00]),
    );
    listenSock.emit(readBackResp, '10.100.0.20');
    expect(await writeP).toEqual({ accepted: true, code: 1 });
    await flush();
    // After confirmation, the queued HA read is released to the gateway!
    expect(listenSock.sent.slice(sentCountBeforeAck)).toEqual([
      { data: expectedReadBack, port: 9999, host: '10.100.0.20' },
      { data: readBackResp, port: 9999, host: '10.100.0.50' },
      { data: haQueuedRead, port: 9999, host: '10.100.0.20' },
    ]);
    // Answer the queued read so the queue drains.
    listenSock.emit(
      buildIncomingNibeGwFrame(
        NIBE_MODBUS40_ADDR,
        NIBE_CMD_READ_RESP,
        Uint8Array.from([0x4c, 0x9c, 0x20, 0x01, 0x00, 0x00]),
      ),
      '10.100.0.20',
    );
    await Promise.resolve();

    // 4. HA -> Gateway write (0x6B) on port 10000: NEVER forwarded to gateway; Whombat replies 0x6C 0x00 (denied) to HA.
    const gwCountBefore = listenSock.sent.filter((p) => p.host === '10.100.0.20').length;
    writeSock.emit(encodeNibeGwWriteRequest(47011, 5, 's8'), '10.100.0.50');
    expect(refusedWrites).toEqual([{ registerId: 47011, fromAddress: '10.100.0.50' }]);
    expect(listenSock.sent.filter((p) => p.host === '10.100.0.20')).toHaveLength(gwCountBefore);
    const denial = listenSock.sent.at(-1);
    expect(denial?.host).toBe('10.100.0.50');
    expect(denial?.port).toBe(9999);
    expect(parseNibeGwFrame(denial?.data ?? new Uint8Array())).toEqual({
      kind: 'write_response',
      addr: NIBE_MODBUS40_ADDR,
      accepted: false,
      code: 0,
    });

    // 5. Unknown third IP is ignored on both ports.
    const sentBeforeUnknown = listenSock.sent.length;
    listenSock.emit(encodeNibeGwReadRequest(40004), '10.100.0.99');
    writeSock.emit(encodeNibeGwWriteRequest(47011, 5, 's8'), '10.100.0.99');
    expect(listenSock.sent).toHaveLength(sentBeforeUnknown);

    await client.close();
    expect(listenSock.closed).toBe(true);
    expect(writeSock.closed).toBe(true);
  });

  it('isolates relay faults (non-IPv4, gateway loop, port 10000 bind failure, send failure) without taking NibeGW down', async () => {
    const ctx = fakeContext();
    const listenSock1 = makeFakeUdpSocket();
    const clientBadHost = await NibeGwClient.open({
      host: '10.100.0.20',
      listenPort: 9999,
      readPort: 9999,
      writePort: 10000,
      relay: { targetHost: 'ha.local', targetPort: 9999, readOnly: true },
      ctx,
      socketFactory: () => listenSock1.socket,
    });
    expect(clientBadHost.relayStatus).toMatchObject({ state: 'fault', faultCode: 'invalid_target' });
    // Whombat's own read still works normally despite the bad relay address.
    const readP1 = clientBadHost.readRegister(40004, 2_000);
    await Promise.resolve();
    listenSock1.emit(
      buildIncomingNibeGwFrame(
        NIBE_MODBUS40_ADDR,
        NIBE_CMD_READ_RESP,
        Uint8Array.from([0x44, 0x9c, 0x78, 0x00, 0x00, 0x00]),
      ),
      '10.100.0.20',
    );
    expect(await readP1).toBe(120);
    await clientBadHost.close();

    // Relay target equal to gateway IP also records a relay fault while keeping the gateway client open.
    const listenSockLoop = makeFakeUdpSocket();
    const clientLoop = await NibeGwClient.open({
      host: '10.100.0.20',
      listenPort: 9999,
      readPort: 9999,
      writePort: 10000,
      relay: { targetHost: '10.100.0.20', targetPort: 9999, readOnly: true },
      ctx,
      socketFactory: () => listenSockLoop.socket,
    });
    expect(clientLoop.relayStatus).toMatchObject({ state: 'fault', faultCode: 'invalid_target' });
    await clientLoop.close();

    // Relay write port 10000 bind failure (EADDRINUSE) leaves the main gateway client open and working.
    const listenSockBind = makeFakeUdpSocket();
    let sockCalls = 0;
    const clientBindFault = await NibeGwClient.open({
      host: '10.100.0.20',
      listenPort: 9999,
      readPort: 9999,
      writePort: 10000,
      relay: { targetHost: '10.100.0.50', targetPort: 9999, readOnly: true },
      ctx,
      socketFactory: () => {
        sockCalls++;
        if (sockCalls === 1) return listenSockBind.socket;
        return {
          ...makeFakeUdpSocket().socket,
          async bind() {
            throw new Error('bind EADDRINUSE 0.0.0.0:10000');
          },
        };
      },
    });
    expect(clientBindFault.relayStatus).toMatchObject({
      state: 'fault',
      faultCode: 'bind_failed',
      detail: expect.stringContaining('EADDRINUSE'),
    });
    const writeP = clientBindFault.writeRegister(47011, 1, 's8', 2_000);
    await Promise.resolve();
    listenSockBind.emit(
      buildIncomingNibeGwFrame(NIBE_MODBUS40_ADDR, NIBE_CMD_WRITE_RESP, Uint8Array.from([0x01])),
      '10.100.0.20',
    );
    expect(await writeP).toEqual({ accepted: true, code: 1 });
    await clientBindFault.close();

    // Relay send failure surfaces a fault on the relay without affecting Whombat's own frames.
    const listenSockSend = makeFakeUdpSocket();
    const writeSockSend = makeFakeUdpSocket();
    const baseSend = listenSockSend.socket.send;
    listenSockSend.socket.send = async (data, port, host) => {
      if (host === '10.100.0.50') throw new Error('ENETUNREACH');
      return baseSend(data, port, host);
    };
    let sIdx = 0;
    const clientSendFault = await NibeGwClient.open({
      host: '10.100.0.20',
      listenPort: 9999,
      readPort: 9999,
      writePort: 10000,
      relay: { targetHost: '10.100.0.50', targetPort: 9999, readOnly: true },
      ctx,
      socketFactory: () => (sIdx++ === 0 ? listenSockSend.socket : writeSockSend.socket),
    });
    expect(clientSendFault.relayStatus).toEqual({ state: 'active' });
    listenSockSend.emit(
      buildIncomingNibeGwFrame(NIBE_MODBUS40_ADDR, NIBE_CMD_DATA, Uint8Array.from([0x44, 0x9c, 0x20, 0x00])),
      '10.100.0.20',
    );
    await Promise.resolve();
    await Promise.resolve();
    expect(clientSendFault.relayStatus).toMatchObject({ state: 'fault', faultCode: 'send_failed' });
    await clientSendFault.close();
  });

  it('detects unsolicited 0x6A/0x6C while relay is on and never confirms Whombat pending writes from them', async () => {
    const ctx = fakeContext();
    const listenSock = makeFakeUdpSocket();
    const writeSock = makeFakeUdpSocket();
    const reasons: string[] = [];
    let sIdx = 0;
    const client = await NibeGwClient.open({
      host: '10.100.0.20',
      listenPort: 9999,
      readPort: 9999,
      writePort: 10000,
      relay: { targetHost: '10.100.0.50', targetPort: 9999, readOnly: true },
      ctx,
      socketFactory: () => (sIdx++ === 0 ? listenSock.socket : writeSock.socket),
      onExternalController: (r) => reasons.push(r),
    });

    const flush = async () => {
      for (let i = 0; i < 4; i++) await Promise.resolve();
    };

    // 1. While Whombat has a pending write, an unsolicited 0x6A arrives (another controller talking directly to NibeGW).
    const writeP1 = client.writeRegister(47011, 2, 's8', 2_000);
    await flush();
    listenSock.emit(
      buildIncomingNibeGwFrame(
        NIBE_MODBUS40_ADDR,
        NIBE_CMD_READ_RESP,
        Uint8Array.from([0x44, 0x9c, 0x78, 0x00, 0x00, 0x00]),
      ),
      '10.100.0.20',
    );
    expect(reasons).toEqual(['unsolicited_read_reply']);
    expect(client.relayStatus).toEqual({ state: 'external_controller' });

    // A bare 0x6C arriving now MUST NOT confirm Whombat's tainted write.
    listenSock.emit(
      buildIncomingNibeGwFrame(NIBE_MODBUS40_ADDR, NIBE_CMD_WRITE_RESP, Uint8Array.from([0x01])),
      '10.100.0.20',
    );
    await expect(writeP1).rejects.toMatchObject({ reason: 'unconfirmed' });

    // 2. An unsolicited 0x6C when Whombat has no pending write (after cooldown) also flags external_controller.
    ctx.advance(130_000);
    expect(client.relayStatus).toEqual({ state: 'active' });
    listenSock.emit(
      buildIncomingNibeGwFrame(NIBE_MODBUS40_ADDR, NIBE_CMD_WRITE_RESP, Uint8Array.from([0x01])),
      '10.100.0.20',
    );
    expect(reasons).toEqual(['unsolicited_read_reply', 'unsolicited_write_reply']);
    expect(client.relayStatus).toEqual({ state: 'external_controller' });

    // A subsequent write while external_controller is active cannot be confirmed by bare 0x6C either.
    ctx.advance(6_000); // past write cooldown, still within external controller window
    const writeP2 = client.writeRegister(47011, 3, 's8', 2_000);
    await flush();
    listenSock.emit(
      buildIncomingNibeGwFrame(NIBE_MODBUS40_ADDR, NIBE_CMD_WRITE_RESP, Uint8Array.from([0x01])),
      '10.100.0.20',
    );
    await expect(writeP2).rejects.toMatchObject({ reason: 'unconfirmed' });

    await client.close();
  });

  it('accepts late 0x6A replies to timed-out reads (own or relayed HA) quietly without flagging another controller', async () => {
    const ctx = fakeContext();
    const listenSock = makeFakeUdpSocket();
    const writeSock = makeFakeUdpSocket();
    const reasons: string[] = [];
    let sIdx = 0;
    const client = await NibeGwClient.open({
      host: '10.100.0.20',
      listenPort: 9999,
      readPort: 9999,
      writePort: 10000,
      relay: { targetHost: '10.100.0.50', targetPort: 9999, readOnly: true },
      relayReadTimeoutMs: 500,
      ctx,
      socketFactory: () => (sIdx++ === 0 ? listenSock.socket : writeSock.socket),
      onExternalController: (r) => reasons.push(r),
    });

    const flush = async () => {
      for (let i = 0; i < 6; i++) await Promise.resolve();
    };

    // 1. Whombat's own read times out; late 0x6A arrives -> status stays active and next write still confirms.
    const timedOutRead = client.readRegister(40004, 500);
    await flush();
    ctx.advance(500);
    await expect(timedOutRead).rejects.toMatchObject({ reason: 'timeout' });

    listenSock.emit(
      buildIncomingNibeGwFrame(
        NIBE_MODBUS40_ADDR,
        NIBE_CMD_READ_RESP,
        Uint8Array.from([0x44, 0x9c, 0x78, 0x00, 0x00, 0x00]),
      ),
      '10.100.0.20',
    );
    expect(reasons).toEqual([]);
    expect(client.relayStatus).toEqual({ state: 'active' });

    // 2. Relayed HA read times out; late 0x6A arrives -> forwarded to HA and NOT flagged as external_controller.
    listenSock.emit(encodeNibeGwReadRequest(40008), '10.100.0.50');
    await flush();
    ctx.advance(500);
    await flush();
    listenSock.emit(
      buildIncomingNibeGwFrame(
        NIBE_MODBUS40_ADDR,
        NIBE_CMD_READ_RESP,
        Uint8Array.from([0x48, 0x9c, 0x54, 0x01, 0x00, 0x00]),
      ),
      '10.100.0.20',
    );
    expect(reasons).toEqual([]);
    expect(client.relayStatus).toEqual({ state: 'active' });

    // 3. Next write confirms normally via 0x6C + matching 0x69/0x6A read-back.
    const writeP = client.writeRegister(47011, 2, 's8', 1_000);
    await flush();
    listenSock.emit(
      buildIncomingNibeGwFrame(NIBE_MODBUS40_ADDR, NIBE_CMD_WRITE_RESP, Uint8Array.from([0x01])),
      '10.100.0.20',
    );
    await flush();
    expect(listenSock.sent.at(-1)).toEqual({
      data: encodeNibeGwReadRequest(47011),
      port: 9999,
      host: '10.100.0.20',
    });
    listenSock.emit(
      buildIncomingNibeGwFrame(
        NIBE_MODBUS40_ADDR,
        NIBE_CMD_READ_RESP,
        Uint8Array.from([0xa3, 0xb7, 0x02, 0x00, 0x00, 0x00]),
      ),
      '10.100.0.20',
    );
    expect(await writeP).toEqual({ accepted: true, code: 1 });
    expect(client.relayStatus).toEqual({ state: 'active' });

    // 4. A second unrequested 0x6A for 40004 (already consumed) DOES flag external_controller.
    listenSock.emit(
      buildIncomingNibeGwFrame(
        NIBE_MODBUS40_ADDR,
        NIBE_CMD_READ_RESP,
        Uint8Array.from([0x44, 0x9c, 0x78, 0x00, 0x00, 0x00]),
      ),
      '10.100.0.20',
    );
    expect(reasons).toEqual(['unsolicited_read_reply']);
    expect(client.relayStatus).toEqual({ state: 'external_controller' });

    await client.close();
  });

  it('requires 0x69/0x6A read-back to match written value while relay is on, rejecting foreign 0x6C with unconfirmed', async () => {
    const ctx = fakeContext();
    const listenSock = makeFakeUdpSocket();
    const writeSock = makeFakeUdpSocket();
    let sIdx = 0;
    const client = await NibeGwClient.open({
      host: '10.100.0.20',
      listenPort: 9999,
      readPort: 9999,
      writePort: 10000,
      relay: { targetHost: '10.100.0.50', targetPort: 9999, readOnly: true },
      ctx,
      socketFactory: () => (sIdx++ === 0 ? listenSock.socket : writeSock.socket),
    });

    const flush = async () => {
      for (let i = 0; i < 6; i++) await Promise.resolve();
    };

    // Whombat writes 2 to register 47011, a foreign 0x6C 0x01 arrives first, and read-back shows old value 0 -> unconfirmed.
    const writeP = client.writeRegister(47011, 2, 's8', 1_000);
    await flush();
    listenSock.emit(
      buildIncomingNibeGwFrame(NIBE_MODBUS40_ADDR, NIBE_CMD_WRITE_RESP, Uint8Array.from([0x01])),
      '10.100.0.20',
    );
    await flush();
    expect(listenSock.sent.at(-1)).toEqual({
      data: encodeNibeGwReadRequest(47011),
      port: 9999,
      host: '10.100.0.20',
    });
    listenSock.emit(
      buildIncomingNibeGwFrame(
        NIBE_MODBUS40_ADDR,
        NIBE_CMD_READ_RESP,
        Uint8Array.from([0xa3, 0xb7, 0x00, 0x00, 0x00, 0x00]),
      ),
      '10.100.0.20',
    );
    await expect(writeP).rejects.toMatchObject({ reason: 'unconfirmed' });

    await client.close();
  });
});
