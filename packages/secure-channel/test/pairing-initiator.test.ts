import { describe, expect, it } from 'vitest';
import {
  acceptResponder,
  DEFAULT_PROLOGUE,
  fingerprint,
  generateIdentity,
  HandshakeFailedError,
  memoryByteStreamPair,
  openPairingInitiator,
  PeerMismatchError,
} from '../src/index.js';

describe('openPairingInitiator', () => {
  it('refuses DEFAULT_PROLOGUE and empty prologues before sending any handshake bytes', async () => {
    const id = await generateIdentity();
    const [a] = memoryByteStreamPair();
    await expect(
      openPairingInitiator({ stream: a, identity: id, prologue: DEFAULT_PROLOGUE }),
    ).rejects.toBeInstanceOf(HandshakeFailedError);

    const [b] = memoryByteStreamPair();
    await expect(openPairingInitiator({ stream: b, identity: id, prologue: '' })).rejects.toBeInstanceOf(
      HandshakeFailedError,
    );
  });

  it('checks the 8-char fingerprint prefix and rejects mismatched peers before returning', async () => {
    const initiatorId = await generateIdentity();
    const responderId = await generateIdentity();
    const prefix = fingerprint(responderId.peerId).replace(/-/g, '').slice(0, 8).toLowerCase();
    const wrongPrefix = prefix === 'aaaaaaaa' ? 'bbbbbbbb' : 'aaaaaaaa';

    const [a1, b1] = memoryByteStreamPair();
    const [initResult, respResult] = await Promise.allSettled([
      openPairingInitiator({
        stream: a1,
        identity: initiatorId,
        prologue: 'whombat-home-pair/1',
        expectedFingerprintPrefix: wrongPrefix,
      }),
      acceptResponder({
        stream: b1,
        identity: responderId,
        prologue: 'whombat-home-pair/1',
      }),
    ]);
    expect(initResult.status).toBe('rejected');
    if (initResult.status === 'rejected') expect(initResult.reason).toBeInstanceOf(PeerMismatchError);
    if (respResult.status === 'fulfilled') respResult.value.abort();

    // Matching prefix succeeds and exchanges encrypted messages.
    const [a2, b2] = memoryByteStreamPair();
    const [client, server] = await Promise.all([
      openPairingInitiator({
        stream: a2,
        identity: initiatorId,
        prologue: 'whombat-home-pair/1',
        expectedFingerprintPrefix: prefix,
      }),
      acceptResponder({
        stream: b2,
        identity: responderId,
        prologue: 'whombat-home-pair/1',
      }),
    ]);
    expect(client.remotePeerId).toBe(responderId.peerId);
    expect(server.remotePeerId).toBe(initiatorId.peerId);
    await client.send(new TextEncoder().encode('hello'));
    expect(new TextDecoder().decode((await server.receive()) ?? new Uint8Array())).toBe('hello');
    await Promise.all([client.close(), server.close()]);
  });
});
