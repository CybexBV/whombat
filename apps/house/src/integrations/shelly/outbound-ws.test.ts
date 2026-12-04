// Local-port RFC 6455 server tests for Shelly's shared outbound WebSocket listener.
// Uses loopback (127.0.0.1) with OS-assigned ephemeral ports and closes every socket and server cleanly.
import net from 'node:net';
import { describe, expect, it } from 'vitest';
import type { IntegrationContext } from '../integration.js';
import {
  computeWsAccept,
  createOutboundWsHub,
  WS_OP_CLOSE,
  WS_OP_CONTINUATION,
  WS_OP_PING,
  WS_OP_PONG,
  WS_OP_TEXT,
} from './outbound-ws.js';

function noopLog(): IntegrationContext['log'] {
  return { info() {}, warn() {}, error() {} };
}

function maskClientFrame(opcode: number, payload: Buffer, fin = true): Buffer {
  const maskKey = Buffer.from([0x37, 0xfa, 0x21, 0x3d]);
  const masked = Buffer.alloc(payload.length);
  for (let i = 0; i < payload.length; i++) {
    masked[i] = (payload[i] ?? 0) ^ (maskKey[i & 3] ?? 0);
  }
  const b0 = (fin ? 0x80 : 0) | (opcode & 0x0f);
  if (payload.length < 126) {
    return Buffer.concat([Buffer.from([b0, 0x80 | payload.length]), maskKey, masked]);
  }
  const hdr = Buffer.alloc(4);
  hdr[0] = b0;
  hdr[1] = 0x80 | 126;
  hdr.writeUInt16BE(payload.length, 2);
  return Buffer.concat([hdr, maskKey, masked]);
}

function decodeServerFrame(buf: Buffer): { opcode: number; payload: Buffer; totalBytes: number } | null {
  if (buf.length < 2) return null;
  const b0 = buf[0] ?? 0;
  const b1 = buf[1] ?? 0;
  const opcode = b0 & 0x0f;
  let len = b1 & 0x7f;
  let offset = 2;
  if (len === 126) {
    if (buf.length < 4) return null;
    len = buf.readUInt16BE(2);
    offset = 4;
  }
  if (buf.length < offset + len) return null;
  return { opcode, payload: buf.subarray(offset, offset + len), totalBytes: offset + len };
}

interface RawWsClient {
  socket: net.Socket;
  statusLine: string;
  headersRaw: string;
  readFrame(timeoutMs?: number): Promise<{ opcode: number; payload: Buffer }>;
  waitClose(timeoutMs?: number): Promise<void>;
  close(): void;
}

function connectUpgrade(
  port: number,
  path: string,
  wsKey = 'dGhlIHNhbXBsZSBub25jZQ==',
): Promise<RawWsClient> {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host: '127.0.0.1', port });
    let headerBuf: Buffer = Buffer.alloc(0);
    let dataBuf: Buffer = Buffer.alloc(0);
    let upgraded = false;
    let closed = false;
    const frameWaiters: (() => void)[] = [];
    const closeWaiters: (() => void)[] = [];

    const notifyFrames = () => {
      for (const w of frameWaiters.splice(0)) w();
    };
    const notifyClose = () => {
      closed = true;
      for (const w of closeWaiters.splice(0)) w();
    };

    const makeClient = (statusLine: string, headersRaw: string): RawWsClient => ({
      socket,
      statusLine,
      headersRaw,
      readFrame(timeoutMs = 2000) {
        return new Promise((res, rej) => {
          const tryDecode = () => {
            const parsed = decodeServerFrame(dataBuf);
            if (!parsed) return false;
            dataBuf = dataBuf.subarray(parsed.totalBytes);
            res({ opcode: parsed.opcode, payload: parsed.payload });
            return true;
          };
          if (tryDecode()) return;
          const timer = setTimeout(() => rej(new Error('Timed out waiting for WS server frame')), timeoutMs);
          const onData = () => {
            if (tryDecode()) {
              clearTimeout(timer);
            } else if (!closed) {
              frameWaiters.push(onData);
            }
          };
          frameWaiters.push(onData);
        });
      },
      waitClose(timeoutMs = 2000) {
        if (closed) return Promise.resolve();
        return new Promise((res, rej) => {
          const timer = setTimeout(() => rej(new Error('Timed out waiting for socket close')), timeoutMs);
          closeWaiters.push(() => {
            clearTimeout(timer);
            res();
          });
        });
      },
      close() {
        socket.destroy();
      },
    });

    socket.on('connect', () => {
      socket.write(
        `GET ${path} HTTP/1.1\r\n` +
          `Host: 127.0.0.1:${port}\r\n` +
          'Upgrade: websocket\r\n' +
          'Connection: Upgrade\r\n' +
          `Sec-WebSocket-Key: ${wsKey}\r\n` +
          'Sec-WebSocket-Version: 13\r\n\r\n',
      );
    });

    socket.on('data', (chunk: Buffer) => {
      if (!upgraded) {
        headerBuf = Buffer.concat([headerBuf, chunk]);
        const sep = headerBuf.indexOf('\r\n\r\n');
        if (sep < 0) return;
        upgraded = true;
        const headersRaw = headerBuf.subarray(0, sep).toString('utf8');
        const statusLine = headersRaw.split('\r\n')[0] ?? '';
        const extra = headerBuf.subarray(sep + 4);
        if (extra.length > 0) dataBuf = Buffer.concat([dataBuf, extra]);
        resolve(makeClient(statusLine, headersRaw));
        notifyFrames();
        return;
      }
      dataBuf = Buffer.concat([dataBuf, chunk]);
      notifyFrames();
    });

    socket.on('close', notifyClose);
    socket.on('error', (err) => {
      if (!upgraded) reject(err);
      notifyClose();
    });
  });
}

async function waitFor(check: () => boolean, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error('Timed out waiting for condition');
    await new Promise((r) => setTimeout(r, 10));
  }
}

describe('Shelly outbound WebSocket server on a local port', () => {
  it('rejects wrong tokens and bad paths, handles split messages, ping, close, wrong src, two devices, and unregister', async () => {
    const hub = createOutboundWsHub(noopLog(), { host: '127.0.0.1', idleTimeoutMs: 30_000 });
    const framesA: Record<string, unknown>[] = [];
    const framesB: Record<string, unknown>[] = [];
    const tokenA = 'aaaaaaaaaaaaaaaa0000000000000001';
    const tokenB = 'bbbbbbbbbbbbbbbb0000000000000002';

    const unsubA = hub.register(0, {
      token: tokenA,
      deviceId: 'shellyhtg3-aabbcc000001',
      mac: 'AABBCC000001',
      onFrame: (f) => framesA.push(f),
    });
    const unsubB = hub.register(0, {
      token: tokenB,
      deviceId: 'shellyplusht-aabbcc000002',
      mac: 'AABBCC000002',
      onFrame: (f) => framesB.push(f),
    });

    const socketsToClean: RawWsClient[] = [];
    try {
      const port = await hub.waitForPort(0);
      expect(port).toBeGreaterThan(0);

      // 1. Wrong token -> 401 Unauthorized; invalid path -> 404 Not Found.
      const wrongTok = await connectUpgrade(port, '/shelly/wrongtoken1234567890abcdef');
      socketsToClean.push(wrongTok);
      expect(wrongTok.statusLine).toContain('401');
      await wrongTok.waitClose();

      const badPath = await connectUpgrade(port, '/not-shelly/abc');
      socketsToClean.push(badPath);
      expect(badPath.statusLine).toContain('404');
      await badPath.waitClose();

      // 2. Connect device A and verify handshake + RFC 6455 split message (fragmented frames AND TCP chunk split).
      const clientA = await connectUpgrade(port, `/shelly/${tokenA}`);
      socketsToClean.push(clientA);
      expect(clientA.statusLine).toContain('101');
      expect(clientA.headersRaw).toContain(computeWsAccept('dGhlIHNhbXBsZSBub25jZQ=='));

      const part1 = '{"src":"shellyhtg3-aabbcc000001","method":"NotifyFullStatus",';
      const part2 = '"params":{"temperature:0":{"tC":21.5}}}';
      const frag1 = maskClientFrame(WS_OP_TEXT, Buffer.from(part1, 'utf8'), false);
      const frag2 = maskClientFrame(WS_OP_CONTINUATION, Buffer.from(part2, 'utf8'), true);
      // Also split the raw TCP buffer across two writes mid-frame!
      const combined = Buffer.concat([frag1, frag2]);
      clientA.socket.write(combined.subarray(0, 17));
      await new Promise((r) => setTimeout(r, 15));
      clientA.socket.write(combined.subarray(17));
      await waitFor(() => framesA.length === 1);
      expect(framesA[0]).toMatchObject({
        src: 'shellyhtg3-aabbcc000001',
        method: 'NotifyFullStatus',
        params: { 'temperature:0': { tC: 21.5 } },
      });
      expect(framesB).toHaveLength(0);

      // 3. Ping -> server replies with matching Pong payload.
      clientA.socket.write(maskClientFrame(WS_OP_PING, Buffer.from('hb-1', 'utf8')));
      const pong = await clientA.readFrame();
      expect(pong.opcode).toBe(WS_OP_PONG);
      expect(pong.payload.toString('utf8')).toBe('hb-1');

      // 4. Two devices on the same port: connect device B and push to B only.
      const clientB = await connectUpgrade(port, `/shelly/${tokenB}`);
      socketsToClean.push(clientB);
      expect(clientB.statusLine).toContain('101');
      clientB.socket.write(
        maskClientFrame(
          WS_OP_TEXT,
          Buffer.from(
            JSON.stringify({ src: 'shellyplusht-aabbcc000002', method: 'NotifyStatus', params: {} }),
          ),
        ),
      );
      await waitFor(() => framesB.length === 1);
      expect(framesB[0]?.src).toBe('shellyplusht-aabbcc000002');
      expect(framesA).toHaveLength(1);

      // 5. Wrong `src` on a separate connection for device A -> server replies with close 1008 and rejects frame.
      const badSrcClient = await connectUpgrade(port, `/shelly/${tokenA}`);
      socketsToClean.push(badSrcClient);
      expect(badSrcClient.statusLine).toContain('101');
      badSrcClient.socket.write(
        maskClientFrame(
          WS_OP_TEXT,
          Buffer.from(
            JSON.stringify({ src: 'shellyhtg3-otherdevice', method: 'NotifyFullStatus', params: {} }),
          ),
        ),
      );
      const close1008 = await badSrcClient.readFrame();
      expect(close1008.opcode).toBe(WS_OP_CLOSE);
      expect(close1008.payload.readUInt16BE(0)).toBe(1008);
      await badSrcClient.waitClose();
      expect(framesA).toHaveLength(1);

      // 6. Client Close frame -> server echoes close frame and closes cleanly.
      const closeTestClient = await connectUpgrade(port, `/shelly/${tokenB}`);
      socketsToClean.push(closeTestClient);
      expect(closeTestClient.statusLine).toContain('101');
      closeTestClient.socket.write(maskClientFrame(WS_OP_CLOSE, Buffer.from([0x03, 0xe8])));
      const closeEcho = await closeTestClient.readFrame();
      expect(closeEcho.opcode).toBe(WS_OP_CLOSE);
      await closeTestClient.waitClose();

      // 7. Unregistering device A closes device A's open socket immediately while device B stays alive!
      unsubA();
      await clientA.waitClose();

      clientB.socket.write(
        maskClientFrame(
          WS_OP_TEXT,
          Buffer.from(
            JSON.stringify({ src: 'shellyplusht-aabbcc000002', method: 'NotifyStatus', params: { n: 2 } }),
          ),
        ),
      );
      await waitFor(() => framesB.length === 2);

      // 8. Re-registering the same key before an old unregister runs must NOT delete the newer registration!
      const framesB2: Record<string, unknown>[] = [];
      const unsubB2 = hub.register(0, {
        token: tokenB,
        deviceId: 'shellyplusht-aabbcc000002',
        mac: 'AABBCC000002',
        onFrame: (f) => framesB2.push(f),
      });
      // Old unsubB closes old clientB socket, but MUST keep B2 registered!
      unsubB();
      await clientB.waitClose();
      expect(hub.activeServerCount()).toBe(1);

      const clientB2 = await connectUpgrade(port, `/shelly/${tokenB}`);
      socketsToClean.push(clientB2);
      expect(clientB2.statusLine).toContain('101');
      clientB2.socket.write(
        maskClientFrame(
          WS_OP_TEXT,
          Buffer.from(
            JSON.stringify({ src: 'shellyplusht-aabbcc000002', method: 'NotifyStatus', params: { n: 3 } }),
          ),
        ),
      );
      await waitFor(() => framesB2.length === 1);

      // Unregistering the last entry closes clientB2 and tears down the port server.
      unsubB2();
      await clientB2.waitClose();
      expect(hub.activeServerCount()).toBe(0);
    } finally {
      for (const c of socketsToClean) c.close();
      unsubA();
      unsubB();
    }
  });

  it('drops the server from the map on late EADDRINUSE listen error, reports it, and retries cleanly once free', async () => {
    // Occupy an ephemeral loopback port first.
    const blocker = net.createServer();
    await new Promise<void>((resolve) => blocker.listen(0, '127.0.0.1', resolve));
    const busyPort = (blocker.address() as net.AddressInfo).port;

    const hub = createOutboundWsHub(noopLog(), { host: '127.0.0.1', idleTimeoutMs: 10_000 });
    const listenErrors: Error[] = [];
    const token = 'cccccccccccccccc0000000000000003';

    const unsub1 = hub.register(busyPort, {
      token,
      deviceId: 'shellyhtg3-aabbcc000003',
      mac: 'AABBCC000003',
      onFrame: () => {},
      onListenError: (err) => listenErrors.push(err),
    });

    try {
      await waitFor(() => listenErrors.length === 1);
      expect(listenErrors[0]?.message).toMatch(/EADDRINUSE|in use/i);
      // Broken server must have been dropped from the hub map.
      expect(hub.activeServerCount()).toBe(0);
      unsub1();

      // Free the port and register again -> retry succeeds!
      await new Promise<void>((resolve) => blocker.close(() => resolve()));
      const frames: Record<string, unknown>[] = [];
      const unsub2 = hub.register(busyPort, {
        token,
        deviceId: 'shellyhtg3-aabbcc000003',
        mac: 'AABBCC000003',
        onFrame: (f) => frames.push(f),
      });
      try {
        const bound = await hub.waitForPort(busyPort);
        expect(bound).toBe(busyPort);
        const client = await connectUpgrade(busyPort, `/shelly/${token}`);
        try {
          expect(client.statusLine).toContain('101');
          client.socket.write(
            maskClientFrame(
              WS_OP_TEXT,
              Buffer.from(
                JSON.stringify({ src: 'shellyhtg3-aabbcc000003', method: 'NotifyStatus', params: {} }),
              ),
            ),
          );
          await waitFor(() => frames.length === 1);
        } finally {
          client.close();
        }
      } finally {
        unsub2();
      }
      expect(hub.activeServerCount()).toBe(0);
    } finally {
      blocker.close();
    }
  });

  it('closes idle accepted sockets after idleTimeoutMs', async () => {
    const hub = createOutboundWsHub(noopLog(), { host: '127.0.0.1', idleTimeoutMs: 80 });
    const token = 'dddddddddddddddd0000000000000004';
    const unsub = hub.register(0, {
      token,
      deviceId: 'shellyhtg3-aabbcc000004',
      mac: 'AABBCC000004',
      onFrame: () => {},
    });
    try {
      const port = await hub.waitForPort(0);
      const client = await connectUpgrade(port, `/shelly/${token}`);
      expect(client.statusLine).toContain('101');
      const frame = await client.readFrame(1000);
      expect(frame.opcode).toBe(WS_OP_CLOSE);
      expect(frame.payload.readUInt16BE(0)).toBe(1001);
      await client.waitClose(1000);
    } finally {
      unsub();
    }
  });
});
