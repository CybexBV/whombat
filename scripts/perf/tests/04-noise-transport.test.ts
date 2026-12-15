import {
  INITIAL_WINDOW_BYTES,
  MAX_MESSAGE_BYTES,
  memoryByteStreamPair,
  type SecureConnection,
  secureByteStream,
} from '@whombat/secure-channel';
import { expect, it } from 'vitest';
import { secureByteStreamBaseline } from '../baselines/04-noise-transport-baseline.ts';
import { SeededRng } from '../lib/prng.ts';
import { asStream, connect, MiB, sendPacked, transfer } from '../prototypes/04-noise-transport.ts';

const fixed = { receiveWindowBytes: INITIAL_WINDOW_BYTES };
const openStream = (c: SecureConnection, variant: '4a' | '4b', highWaterBytes = MiB) =>
  variant === '4a' ? secureByteStream(c, { highWaterBytes }) : asStream(c, '4b', highWaterBytes);

for (const variant of ['4a', '4b'] as const) {
  it(`${variant} interoperates in both roles with unmodified baseline peer and retained transport buffers`, async () => {
    for (const client of [true, false]) {
      const pair = memoryByteStreamPair();
      const wire = pair[client ? 0 : 1];
      const write = wire.write.bind(wire);
      // Retain every original reference until a later turn.
      wire.write = (b) => {
        queueMicrotask(() => write(b));
        return true;
      };
      const { initiator, responder } = await connect(client, fixed, pair);
      const [candidate, stock] = client ? [initiator, responder] : [responder, initiator];
      const stream = openStream(candidate, variant, 65536);
      const peer = secureByteStreamBaseline(stock);
      const data = new SeededRng(40).bytes(2 * MiB + 3);
      const result = await transfer(stream, peer, data, 512, true);
      expect(result.stalls).toBeGreaterThan(0);
      expect(result.bytes).toBe(data.length);
      expect(candidate.stats().framesSent).toBeLessThan(4000);
      await transfer(peer, stream, data, 65536, true);
      await stream.close();
      expect(await peer.read()).toBeNull();
      await expect(candidate.send(data.subarray(0, 1))).rejects.toBeDefined();
    }
  });
  it(`${variant} keeps all queued writes intact when the wire defers consumption`, async () => {
    const pair = memoryByteStreamPair();
    const { initiator, responder } = await connect(false, fixed, pair);
    const wire = pair[0];
    const write = wire.write.bind(wire);
    const deferred: Uint8Array[] = [];
    wire.write = (b) => {
      deferred.push(b);
      return true;
    };
    const stream = openStream(initiator, variant, 1);
    const buffer = Buffer.alloc(1024);
    for (let i = 0; i < 180; i++) {
      buffer.fill(i);
      stream.write(buffer);
    }
    buffer.fill(255);
    await stream.drained();
    expect(deferred.length).toBeGreaterThan(2);
    wire.write = write;
    for (const frame of deferred) write(frame);
    await stream.close();
    const received: Uint8Array[] = [];
    for await (const part of responder) received.push(part);
    const bytes = Buffer.concat(received);
    expect(bytes.length).toBe(180 * 1024);
    for (let i = 0; i < 180; i++)
      expect(bytes.subarray(i * 1024, (i + 1) * 1024).equals(Buffer.alloc(1024, i))).toBe(true);
  });
  it(`${variant} rejects tampering and rekeys by reconnecting`, async () => {
    const pair = memoryByteStreamPair();
    const { initiator, responder } = await connect(false, fixed, pair);
    const write = pair[0].write.bind(pair[0]);
    pair[0].write = (b) => {
      const copy = new Uint8Array(b);
      copy[4] = (copy[4] ?? 0) ^ 1;
      return write(copy);
    };
    openStream(initiator, variant).write(Uint8Array.of(42));
    await expect(responder.receive()).rejects.toMatchObject({ code: 'DECRYPT_FAILED' });
    const fresh = await connect(false, { ...fixed, rekey: { maxMessages: 1 } });
    const stream = openStream(fresh.initiator, variant, 1);
    stream.write(Uint8Array.of(1));
    await stream.drained();
    expect(Array.from((await fresh.responder.receive()) as Uint8Array)).toEqual([1]);
    stream.write(Uint8Array.of(2));
    await expect(stream.drained()).rejects.toMatchObject({ code: 'REKEY_REQUIRED' });
    expect(fresh.initiator.rekeyRequired).toBe(true);
    const reconnected = await connect(false, fixed);
    const nextStream = openStream(reconnected.initiator, variant);
    nextStream.write(Uint8Array.of(2));
    expect(Array.from((await reconnected.responder.receive()) as Uint8Array)).toEqual([2]);
    await nextStream.close();
  });
  it(`${variant} stalls until the receiver returns credit`, async () => {
    const { initiator, responder } = await connect(false, fixed);
    const stream = openStream(initiator, variant, MAX_MESSAGE_BYTES);
    const data = new Uint8Array(8 * MAX_MESSAGE_BYTES);
    expect(stream.write(data)).toBe(false);
    let drained = false;
    const wait = stream.drained().then(() => {
      drained = true;
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(drained).toBe(false);
    for (let i = 0; i < 8; i++) expect((await responder.receive())?.length).toBe(MAX_MESSAGE_BYTES);
    await wait;
    await stream.close();
  });
}
it('integrated secureByteStream preserves bulk 4 MiB byte streams and custom maxMessageBytes', async () => {
  const { initiator, responder } = await connect(false, {
    receiveWindowBytes: 4 * MiB,
    maxMessageBytes: 16384,
  });
  const out = secureByteStream(responder);
  const input = secureByteStreamBaseline(initiator);
  const data = new SeededRng(41).bytes(4 * MiB + 11);
  const res = await transfer(out, input, data, 1024, true);
  expect(res.bytes).toBe(data.length);
  expect(responder.stats().bytesSent).toBe(data.length);
  await out.close();
  expect(await input.read()).toBeNull();
});
it('packs independent messages in one frame followed by a final close', async () => {
  const { initiator, responder } = await connect(false, fixed);
  const parts = [Uint8Array.of(1), new Uint8Array(0), Uint8Array.of(2, 3)];
  await sendPacked(initiator, parts);
  expect(initiator.stats().framesSent).toBe(1);
  await initiator.close();
  for (const part of parts) expect(Array.from((await responder.receive()) as Uint8Array)).toEqual([...part]);
  expect(await responder.receive()).toBeNull();
});
it('rejects a DATA record following an authenticated CLOSE in the same frame', async () => {
  const { initiator, responder } = await connect(false, fixed);
  const raw = initiator as SecureConnection & { secured: { send(data: Uint8Array): boolean } };
  raw.secured.send(Uint8Array.of(1, 0, 0, 0, 0, 0, 0, 0, 0, 0));
  await expect(responder.receive()).rejects.toMatchObject({ code: 'PROTOCOL_ERROR' });
});
