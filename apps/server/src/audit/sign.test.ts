import {
  appendEvent,
  CanonicalJsonError,
  canonicalEnvelope,
  canonicalJson,
  deriveSeedKeypair,
  type EventDraft,
  type EventEnvelope,
  envelopeOf,
  GENESIS_HASH,
  generateKeypair,
  hashEnvelope,
  hexToBytes,
  signBytes,
  signEnvelope,
  utf8ToBytes,
  verifyBytes,
  verifyChain,
  verifyEvent,
} from '@whombat/core';
import { describe, expect, it } from 'vitest';
import {
  appendEventNative,
  clearNativeSignerCache,
  hashEnvelopeNative,
  nativeSignerCacheSize,
  signBytesNative,
  signEnvelopeNative,
} from './sign';

function makeDraft(overrides: Partial<EventDraft> = {}): EventDraft {
  return {
    id: 'evt_0123456789ab',
    burrowId: 'bur_example',
    actorId: 'prn_dusty',
    type: 'message.posted',
    kind: 'Messages',
    text: 'Posted an update',
    where: 'Chat',
    payload: {
      channel: 'general',
      count: 42,
      nested: { b: true, a: [null, 'héllo', -0, 3.5] },
    },
    createdAt: '2026-10-01T12:00:00.000Z',
    ...overrides,
  };
}

describe('server native audit signing', () => {
  it('matches RFC 8032 test vector 1 byte-for-byte with core signBytes', () => {
    clearNativeSignerCache();
    const sk = '9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60';
    const pk = 'd75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a';
    const expectedSig =
      'e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e065224901555fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b';

    const sig = signBytesNative(new Uint8Array(0), sk);
    expect(sig).toBe(expectedSig);
    expect(sig).toBe(signBytes(new Uint8Array(0), sk));
    expect(verifyBytes(sig, new Uint8Array(0), pk)).toBe(true);
  });

  it('produces byte-identical signed events and hashes to core across chains and large payloads', () => {
    clearNativeSignerCache();
    const dusty = deriveSeedKeypair('prn_dusty');
    const mara = deriveSeedKeypair('prn_mara');
    const keys = new Map([
      ['prn_dusty', dusty.publicKey],
      ['prn_mara', mara.publicKey],
    ]);

    const largeItems = Array.from({ length: 400 }, (_, i) => ({
      index: i,
      label: `item-${i}-€`,
      active: i % 2 === 0,
      tags: ['alpha', null, i * 0.25],
    }));

    let coreHead = null;
    let nativeHead = null;
    const nativeChain = [];

    for (let i = 0; i < 12; i++) {
      const actorId = i % 2 === 0 ? 'prn_dusty' : 'prn_mara';
      const sk = i % 2 === 0 ? dusty.secretKey : mara.secretKey;
      const draft = makeDraft({
        id: `evt_${i.toString(16).padStart(12, '0')}`,
        actorId,
        text: i === 5 ? null : `Event ${i}`,
        keyNote: i === 3 ? 'asks a person first' : undefined,
        payload: i === 11 ? { rows: largeItems, summary: { total: largeItems.length } } : { seq: i },
      });

      const fromCore = appendEvent(coreHead, draft, sk);
      const fromNative = appendEventNative(nativeHead, draft, sk);

      expect(fromNative).toEqual(fromCore);
      expect(hashEnvelopeNative(fromNative).toString('hex')).toBe(hashEnvelope(fromCore));
      expect(canonicalEnvelope(fromNative)).toBe(canonicalJson(envelopeOf(fromCore)));
      expect(verifyEvent(fromNative, keys.get(actorId))).toEqual({ ok: true });

      coreHead = { seq: fromCore.seq, hash: fromCore.hash };
      nativeHead = { seq: fromNative.seq, hash: fromNative.hash };
      nativeChain.push(fromNative);
    }

    const report = verifyChain(nativeChain, {
      burrowId: 'bur_example',
      keysOf: (id) => keys.get(id),
    });
    expect(report).toMatchObject({ ok: true, checked: 12, failures: [] });
  });

  it('handles key rotation, uppercase hex seeds, and bounds the LRU cache at 64 entries', () => {
    clearNativeSignerCache();
    const first = generateKeypair();
    const rotated = generateKeypair();
    const envelope: EventEnvelope = { v: 1, seq: 1, prevHash: GENESIS_HASH, ...makeDraft() };

    const s1 = signEnvelopeNative(envelope, first.secretKey);
    const s2 = signEnvelopeNative(envelope, rotated.secretKey);
    expect(s1.signer).toBe(first.publicKey);
    expect(s2.signer).toBe(rotated.publicKey);
    expect(s1.sig).not.toBe(s2.sig);
    expect(s1).toEqual(signEnvelope(envelope, first.secretKey));
    expect(s2).toEqual(signEnvelope(envelope, rotated.secretKey));

    // Uppercase seed matches core byte-for-byte.
    const upper = signEnvelopeNative(envelope, first.secretKey.toUpperCase());
    expect(upper).toEqual(signEnvelope(envelope, first.secretKey.toUpperCase()));
    expect(upper.sig).toBe(s1.sig);

    // Signing with >64 distinct keys keeps cache bounded at 64.
    clearNativeSignerCache();
    for (let i = 0; i < 80; i++) {
      const sk = (i + 1).toString(16).padStart(64, '0');
      const sig = signBytesNative(utf8ToBytes(`msg-${i}`), sk);
      expect(sig).toBe(signBytes(utf8ToBytes(`msg-${i}`), sk));
    }
    expect(nativeSignerCacheSize()).toBe(64);
  });

  it('preserves exact error behavior for invalid seeds and invalid envelopes', () => {
    const envelope: EventEnvelope = { v: 1, seq: 1, prevHash: GENESIS_HASH, ...makeDraft() };
    const msg = hexToBytes(hashEnvelope(envelope));

    for (const badSeed of ['', 'ab'.repeat(31), 'zz'.repeat(32), 'ab'.repeat(33)]) {
      let coreErr: Error | undefined;
      try {
        signBytes(msg, badSeed);
      } catch (err) {
        coreErr = err as Error;
      }
      expect(coreErr).toBeDefined();
      expect(() => signBytesNative(msg, badSeed)).toThrow(coreErr?.message);
      expect(() => signEnvelopeNative(envelope, badSeed)).toThrow(coreErr?.message);
    }

    // Invalid envelope fails canonicalization before checking seed, matching core order.
    const badEnvelope = { ...envelope, payload: { bad: Number.NaN } };
    expect(() => signEnvelopeNative(badEnvelope, 'not-hex')).toThrow(CanonicalJsonError);
  });
});
