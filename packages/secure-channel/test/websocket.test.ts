import { sha256 } from '@noble/hashes/sha2.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  generateIdentity,
  MAX_MESSAGE_BYTES,
  type SecureChannelError,
  webSocketByteStream,
} from '../src/index.js';
import { connectPair, dec, enc, openWs, settle, startSpliceRelay, wsStreams } from './support.js';

/**
 * Wait until a counter stops growing for a moment: the writer behind it is blocked on backpressure. A short quiet
 * suffices: a writer that ignores backpressure never yields, so it has written everything before the first look.
 */
async function untilStalled(count: () => number, quietMs = 25): Promise<number> {
  let last = -1;
  for (let round = 0; round < 100 && count() !== last; round++) {
    last = count();
    await new Promise((r) => setTimeout(r, quietMs));
  }
  return count();
}

describe('over real WebSockets through a splice relay', () => {
  let relay: Awaited<ReturnType<typeof startSpliceRelay>>;
  beforeAll(async () => {
    relay = await startSpliceRelay();
  });
  afterAll(async () => {
    await relay.close();
  });

  it('handshakes, pins, and exchanges bidirectional messages', async () => {
    const { c, a, client, appliance } = await connectPair({ streams: await wsStreams(relay.url) });
    expect(c.remotePeerId).toBe(appliance.peerId);
    expect(a.remotePeerId).toBe(client.peerId);
    await c.send(enc('ping'));
    expect(dec(await a.receive())).toBe('ping');
    await a.send(enc('pong'));
    expect(dec(await c.receive())).toBe('pong');
    await c.close();
    expect(await a.receive()).toBeNull();
    expect(await a.closed).toBeUndefined();
  });

  it('transfers 4 MiB each way at once, intact', async () => {
    const { c, a } = await connectPair({ streams: await wsStreams(relay.url) });
    const total = 4 * 1024 * 1024;
    const src = new Uint8Array(total);
    for (let o = 0; o < total; o += 65536) crypto.getRandomValues(src.subarray(o, o + 65536));
    const want = Buffer.from(sha256(src)).toString('hex');
    const pump = async (from: typeof c, to: typeof a) => {
      const sending = (async () => {
        for (let o = 0; o < total; o += MAX_MESSAGE_BYTES) {
          await from.send(src.subarray(o, Math.min(o + MAX_MESSAGE_BYTES, total)));
        }
      })();
      const got = new Uint8Array(total);
      let off = 0;
      while (off < total) {
        const m = await to.receive();
        if (!m) throw new Error('early end');
        got.set(m, off);
        off += m.byteLength;
      }
      await sending;
      return Buffer.from(sha256(got)).toString('hex');
    };
    const [h1, h2] = await Promise.all([pump(c, a), pump(a, c)]);
    expect(h1).toBe(want);
    expect(h2).toBe(want);
    await c.close();
  });

  it('many concurrent handshakes through the relay', async () => {
    const appliance = await generateIdentity();
    const pairs = await Promise.all(
      Array.from({ length: 5 }, async () => connectPair({ appliance, streams: await wsStreams(relay.url) })),
    );
    await Promise.all(
      pairs.map(async ({ c, a }, i) => {
        await c.send(enc(`n${i}`));
        expect(dec(await a.receive())).toBe(`n${i}`);
        await c.close();
      }),
    );
  });
});

describe('WebSocket adapter bounds', () => {
  it('oversize WebSocket message -> FRAME_TOO_LARGE; text message -> PROTOCOL_ERROR', async () => {
    const relay = await startSpliceRelay({ maxPayload: 4 * 1024 * 1024 });
    try {
      for (const [payload, code] of [
        [new Uint8Array(300 * 1024), 'FRAME_TOO_LARGE'],
        ['text', 'PROTOCOL_ERROR'],
      ] as const) {
        const sid = `bounds-${code}`;
        const [evil, victimWs] = await Promise.all([
          openWs(`${relay.url}/c/${sid}`, 4 * 1024 * 1024),
          openWs(`${relay.url}/a/${sid}`, 4 * 1024 * 1024),
        ]);
        const victim = webSocketByteStream(victimWs as never, { maxMessageBytes: 256 * 1024 });
        // The splice closes both sides on text; send text straight to the victim's peer socket instead.
        if (typeof payload === 'string') {
          const r = settle(victim.read());
          victimWs.emit('message', Buffer.from(payload), false);
          expect(((await r) as { error: SecureChannelError }).error.code).toBe(code);
        } else {
          evil.send(payload);
          const r = await settle(victim.read());
          expect((r as { error: SecureChannelError }).error.code).toBe(code);
        }
        evil.close();
      }
    } finally {
      await relay.close();
    }
  });

  it('pauses a Node ws socket when the reader lags (receive backpressure reaches TCP)', async () => {
    const relay = await startSpliceRelay();
    try {
      const { client, appliance } = await wsStreams(relay.url);
      const big = new Uint8Array(200 * 1024);
      let written = 0;
      // Nobody reads `appliance`; writer honours backpressure.
      const writer = (async () => {
        for (let i = 0; i < 400; i++) {
          if (!client.write(big)) await client.drained();
          written += big.byteLength;
        }
      })();
      // Stalled and bounded by adapter + relay + kernel socket buffers, far below the 78 MiB it wants to write.
      expect(await untilStalled(() => written)).toBeLessThan(40 * 1024 * 1024);
      let got = 0;
      while (got < 400 * big.byteLength) {
        const m = await appliance.read();
        if (!m) break;
        got += m.byteLength;
      }
      await writer;
      expect(got).toBe(400 * big.byteLength);
      await client.close();
    } finally {
      await relay.close();
    }
  });
});
