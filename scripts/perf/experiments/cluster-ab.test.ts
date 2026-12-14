/** Differential checks against the shipping implementations. No live network, database or credentials. */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { constants, deflateRawSync, inflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { HeldPolicy } from '../../../apps/agent-net/src/held.ts';
import {
  type HostFacts,
  METADATA_V4,
  type WallPolicy,
  decide as wall,
} from '../../../apps/agent-net/src/rules.ts';
import { computeContentEtagWithSize } from '../../../apps/server/src/managed/read-cache.ts';
import { compressControlPayload } from '../../../apps/server/src/managed/wire-compression.ts';
import { canonicalJson } from '../../../packages/core/src/audit/canonical.ts';
import {
  appendEvent,
  envelopeOf,
  hashEnvelope,
  verifyEvent,
} from '../../../packages/core/src/audit/chain.ts';
import { deriveSeedKeypair, verifyBytes } from '../../../packages/core/src/audit/crypto.ts';
import type { EventEnvelope, SignedEvent } from '../../../packages/core/src/domain/audit.ts';
import type { Grant } from '../../../packages/core/src/domain/grant.ts';
import { KEY_IDS, type KeyId } from '../../../packages/core/src/keys/catalog.ts';
import { configureKeyTiers } from '../../../packages/core/src/keys/configure.ts';
import { decide, globMatch, type RequestScope } from '../../../packages/core/src/keys/engine.ts';
import { ALL_KEY_OPTIONS, KEY_TIER_CHOICES } from '../../../packages/core/src/keys/grants.ts';
import { decodeUtf8 } from '../../../packages/core/src/text/utf8.ts';
import { inflateRawLimited } from '../../../packages/protocol/src/deflate.ts';
import { encodeFrame, type Frame, FrameDecoder } from '../../../packages/protocol/src/frame.ts';
import {
  decodeApplianceMessage,
  decodeClientMessage,
  encodeSessionMessage,
} from '../../../packages/protocol/src/session/codec.ts';
import type { ResultMessage, SessionMessage } from '../../../packages/protocol/src/session/messages.ts';
import {
  acceptResponder,
  generateIdentity,
  memoryByteStreamPair,
  openInitiator,
  type SecureConnection,
  secureByteStream,
} from '../../../packages/secure-channel/src/index.ts';
import { nodeNoiseCrypto } from '../../../packages/secure-channel/src/node/crypto.ts';
import { at, mulberry32 } from '../harness.ts';
import { buildAuditWorkload, buildKeysWorkload, buildProtocolWorkloadPool } from '../workloads.ts';
import {
  compileHostFacts,
  compileWallPolicy,
  compileWallPolicyRadix,
  decideCompiled,
  decideLargerFifoCache,
  decideRadix,
} from './agent-net.ts';
import { appendEventPureFast, canonicalizeEnvelopeFast, hashEnvelopeFast } from './audit-crypto-pure.ts';
import {
  appendEventServerFast,
  createServerAuditSigner,
  createServerAuditVerifier,
  hashEnvelopeServerFast,
} from './audit-crypto-server.ts';
import {
  compileGrants,
  configureKeyTiersFast,
  decideColdFast,
  decideCompiledFast,
  globMatchFast,
} from './keys-engine.ts';
import {
  decodeApplianceMessageFast,
  decodeClientMessageFast,
  decodeUtf8Fast,
  encodeSessionMessageFast,
  encodeSessionMessageRejectedJsStringify,
  encodeSessionMessageRejectedReplacer,
  inflateRawLimitedFast,
  sanitizeDecodedJson,
  validateJsonValue,
} from './protocol-wire-pure.ts';
import {
  compressControlPayloadFast,
  computeContentEtagAndJson,
  computeContentEtagWithSizeFast,
  inflateRawLimitedCompetingAdaptive,
  rpcResponseE2eFused,
  rpcResponseE2eUnfused,
} from './protocol-wire-server.ts';
import {
  encodeFrameFast,
  FrameDecoderFast,
  nodeNoiseCryptoFast,
  secureByteStreamFast,
} from './secure-channel.ts';

const max = 524288;
const encoders = [
  encodeSessionMessageFast,
  encodeSessionMessageRejectedJsStringify,
  encodeSessionMessageRejectedReplacer,
];
const utf = (text: string) => new TextEncoder().encode(text);
const id = 'req_perf00000001';
const response = (output: unknown): ResultMessage => ({
  t: 'result',
  id,
  kind: 'ok',
  output: output as ResultMessage['output'],
});
function outcome(fn: () => unknown) {
  try {
    return fn();
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    return { name: error.name, message: error.message, code: 'code' in error ? error.code : undefined };
  }
}
function sameBytes(a: Uint8Array, b: Uint8Array) {
  expect(Buffer.compare(a, b)).toBe(0);
}
function bothDirections(bytes: Uint8Array, limit = max) {
  expect(decodeApplianceMessageFast(bytes, limit)).toStrictEqual(decodeApplianceMessage(bytes, limit));
  expect(decodeClientMessageFast(bytes, limit)).toStrictEqual(decodeClientMessage(bytes, limit));
}
function compareEncode(message: SessionMessage, limit = max) {
  const reference = outcome(() => encodeSessionMessage(message, limit));
  for (const encode of encoders) {
    const actual = outcome(() => encode(message, limit));
    if (actual instanceof Uint8Array && reference instanceof Uint8Array) sameBytes(actual, reference);
    else expect(actual).toStrictEqual(reference);
  }
}

describe('session envelopes', () => {
  it.each(['typical', 'large'] as const)('checks the complete %s pool, including the fused wire', (scale) => {
    const pool = buildProtocolWorkloadPool(scale);
    for (const message of [...pool.resultMessages, ...pool.requestMessages]) {
      compareEncode(message);
      bothDirections(encodeSessionMessage(message, max));
    }
    for (const [i, output] of pool.etagOutputs.entries()) {
      const expected = computeContentEtagWithSize(output);
      expect(computeContentEtagWithSizeFast(output)).toEqual(expected);
      const content = computeContentEtagAndJson(output);
      expect(content?.json.toString()).toBe(JSON.stringify(output));
      expect(content?.etag).toBe(expected.etag);
      expect(content?.bytes).toBe(expected.bytes);
      const base = at(pool.resultMessages, i);
      const bytes = encodeSessionMessage({ ...base, etag: expected.etag }, max);
      const production = compressControlPayload(bytes);
      if (!production) throw new Error('pool must compress');
      for (const candidate of [rpcResponseE2eUnfused, rpcResponseE2eFused]) {
        const compressed = candidate(output, base, bytes.length);
        if (!compressed) throw new Error('unexpected plain response');
        sameBytes(inflateRawSync(compressed), bytes);
        expect(outcome(() => candidate(output, base, bytes.length - 1))).toEqual(
          outcome(() => encodeSessionMessage({ ...base, etag: expected.etag }, bytes.length - 1)),
        );
      }
    }
  });
  it('handles hot and cold types, loose event fields and unknown envelope members', () => {
    for (const raw of [
      { t: 'ping', n: 0 },
      { t: 'pong', n: 0xffffffff },
      { t: 'accepted', id, at: '2026-01-01T10:00:00Z' },
      {
        t: 'event',
        ephemeral: true,
        sub: 'one',
        topic: 'conv:example',
        event: { type: 'new.kind', more: { n: 1 } },
      },
      {
        t: 'event',
        ephemeral: false,
        sub: 'one',
        cursor: '1',
        topic: 'conv:example',
        event: { type: 'new.kind', extra: true },
      },
      {
        t: 'error',
        code: 'invalid_message',
        retryable: false,
        message: 'x',
        fields: { a: ['x'] },
        details: { count: 1 },
      },
      { t: 'error', code: 'invalid_message', retryable: true, message: 'x' },
      { t: 'request', id, op: 'home.overview', input: null, deadlineMs: 30000, etag: 'one' },
      { ...response(null), notModified: true, etag: 'two' },
      { t: 'cancel', id },
      { t: 'new_kind' },
      { t: 'ping', n: -1 },
      { t: 'result', id, kind: 'ok' },
      { t: 'request', id, op: 'home.overview', deadlineMs: 30000 },
      { ...response(1), kind: 'x' },
      {
        t: 'error',
        code: 'invalid_message',
        retryable: false,
        message: 'x',
        details: [null],
        fields: { a: [10] },
      },
    ]) {
      const msg = { ...raw, irrelevant: 'strip' };
      compareEncode(msg as SessionMessage);
      const bytes = utf(JSON.stringify(msg));
      bothDirections(bytes);
      bothDirections(bytes, bytes.length - 1);
    }
    for (const text of ['null', '[]', '{', '{"t":1}', '{"t":"BAD"}', '']) bothDirections(utf(text));
  });
  it('rejects every non-JSON representation on the fast path and keeps codec diagnostics', () => {
    const cycle: unknown[] = [];
    cycle.push(cycle);
    expect(validateJsonValue(cycle)).toBe(false);
    for (const invalid of [
      NaN,
      Infinity,
      -Infinity,
      undefined,
      { a: undefined },
      [undefined],
      new Array(3),
      1n,
      () => 1,
      Symbol(),
      { [Symbol()]: true },
      new Date(0),
      new Map(),
      new Set(),
      /x/,
      new Uint8Array(4),
      { toJSON: () => 1 },
      Object.create({ toJSON: () => 1 }),
    ]) {
      expect(validateJsonValue(invalid)).toBe(false);
      compareEncode(response(invalid));
    }
    compareEncode(response('☃'), 1);
    for (const depth of [255, 256, 257]) {
      let value: unknown = -0;
      for (let n = 0; n < depth; n++) value = [value];
      expect(validateJsonValue(value)).toBe(depth <= 256);
      compareEncode(response(value));
      bothDirections(utf(JSON.stringify(response(value))));
    }
  });
  it('checks decimal overflow and removes own prototype keys even inside arrays', () => {
    for (const token of ['1e309', '-1e309', '9'.repeat(400), '-0', '1e-310']) {
      const bytes = utf(JSON.stringify(response([{ n: 'TOKEN' }])).replace('"TOKEN"', token));
      bothDirections(bytes);
      const result = decodeApplianceMessageFast(bytes);
      expect(result.ok).toBe(Number.isFinite(Number(token)));
      expect(sanitizeDecodedJson([JSON.parse(token)])).toBe(result.ok);
    }
    const key = '\\u005f_proto__';
    const raw = `{"__proto__":1,"arr":[{"${key}":2,"deep":{"__proto__":{"bad":true},"ok":3}}]}`;
    const bytes = utf(JSON.stringify(response('VALUE')).replace('"VALUE"', raw));
    bothDirections(bytes);
    expect(decodeApplianceMessageFast(bytes)).toEqual({
      ok: true,
      message: response({ arr: [{ deep: { ok: 3 } }] }),
    });
  });
  it('keeps opaque event extensions separate from typed JSON records', () => {
    const event = {
      t: 'event',
      ephemeral: true,
      sub: 'one',
      topic: 'conv:example',
      event: { type: 'new.kind', more: 'TOKEN' },
    };
    const request = { t: 'request', id, op: 'home.overview', input: 'TOKEN', deadlineMs: 30000 };
    const error = { t: 'error', code: 'invalid_message', retryable: false, message: 'x', details: 'TOKEN' };
    const eventWire = (token: string) => utf(JSON.stringify(event).replace('"TOKEN"', token));
    bothDirections(eventWire('{"n":-0}'));
    bothDirections(eventWire(`${'['.repeat(257)}0${']'.repeat(257)}`));
    // The production loose schema accepts these extension values verbatim.
    // The experiment applies the JSON safety rules to them as well.
    const overflow = eventWire('{"nested":[-1e309]}');
    expect(decodeApplianceMessage(overflow).ok).toBe(true);
    expect(decodeApplianceMessageFast(overflow)).toMatchObject({ ok: false, kind: 'invalid' });
    const reserved = eventWire('{"nested":{"__proto__":42,"v":1}}');
    expect(decodeApplianceMessageFast(reserved)).toStrictEqual(
      decodeApplianceMessage(eventWire('{"nested":{"v":1}}')),
    );
    for (const raw of [request, error]) {
      for (const token of ['{"nested":{"__proto__":42}}', '{"nested":[-1e309]}', '{"n":-0}']) {
        bothDirections(utf(JSON.stringify(raw).replace('"TOKEN"', token)));
      }
    }
  });
  it('preserves BOM and the exact offset of malformed UTF-8', () => {
    for (const vector of [
      [239, 187, 191],
      [192, 128],
      [237, 160, 128],
      [244, 144, 128, 128],
      [226, 130],
      [128],
      [244, 143, 191, 191],
    ]) {
      for (const prefix of [[], [97, 98]]) {
        const bytes = Uint8Array.from([...prefix, ...vector]);
        expect(decodeUtf8Fast(bytes)).toEqual(decodeUtf8(bytes));
        bothDirections(bytes);
      }
    }
    bothDirections(utf('\ufeff{"t":"ping","n":1}'));
  });
  it('keeps raw byte counts and stable ETags for hooks, inherited keys and omissions', () => {
    const skipped = { a: undefined, b: () => 0, c: Symbol(), d: { toJSON: () => undefined } };
    for (const value of [
      null,
      undefined,
      -0,
      1,
      '🥕',
      [1],
      {},
      skipped,
      { ...skipped, asOf: 1, z: 2 },
      { generatedAt: 1, first: 1, ...skipped, last: 2, uptime: { from: 'a', ...skipped, sec: 3 } },
      { generatedAt: 1, toJSON: () => ({ x: 4 }) },
      { uptime: { from: 'x', toJSON: () => 12 } },
      { serverTime: 3, foo: { toJSON: (k: string) => k } },
      Object.assign(Object.create({ generatedAt: 123 }), { n: 2 }),
      Object.create({ uptime: { from: 1, sec: 4 } }),
      Object.assign(Object.create(null), { uptime: { from: 1 }, ['__proto__']: 2 }),
    ])
      expect(computeContentEtagWithSizeFast(value)).toStrictEqual(computeContentEtagWithSize(value));
    for (const value of [
      1n,
      {
        toJSON() {
          throw new Error('fail');
        },
      },
    ]) {
      expect(computeContentEtagWithSizeFast(value)).toEqual({
        etag: expect.stringMatching(/^r1:[0-9a-f]{16}$/),
        bytes: 0,
      });
    }
  });
  it('preserves optional fields, alternate ordering, and invalid headers on the RPC fallback', () => {
    const output = { text: '☃'.repeat(1000) };
    const { etag } = computeContentEtagWithSize(output);
    for (const base of [
      { ...response(null), notModified: true as const },
      { ...response(null), id: 'short' },
      { output: null, kind: 'ok' as const, id, t: 'result' as const },
    ]) {
      const expected = outcome(() => encodeSessionMessage({ ...base, output, etag }, max));
      for (const send of [rpcResponseE2eFused, rpcResponseE2eUnfused]) {
        const actual = outcome(() => send(output, base, max));
        if (actual instanceof Uint8Array && expected instanceof Uint8Array)
          sameBytes(inflateRawSync(actual), expected);
        else expect(actual).toEqual(expected);
      }
    }
  });
  it('uses the same savings and decompressed and compressed size limits', () => {
    const rng = mulberry32(73);
    for (const size of [0, 511, 512, 513, 65536, 65537, max, max + 1]) {
      for (const bytes of [new Uint8Array(size), Uint8Array.from({ length: size }, () => rng() * 256)]) {
        const result = compressControlPayloadFast(bytes);
        expect(result === null).toBe(compressControlPayload(bytes) === null);
        if (result) sameBytes(inflateRawSync(result), bytes);
      }
    }
  });
});

// Write little-endian fields explicitly so malformed cases never depend on zlib's encoder.
function bits() {
  const values: number[] = [];
  let pos = 0;
  return {
    put(value: number, n: number) {
      for (let i = 0; i < n; i++, pos++) {
        const index = pos >>> 3;
        values[index] = (values[index] ?? 0) | (((value >>> i) & 1) << (pos & 7));
      }
    },
    finish: () => Uint8Array.from(values),
  };
}
function dynamic(repeat: 16 | 17 | 18 | 'first' | 'over' | 'incomplete') {
  const { put, finish } = bits();
  put(5, 3);
  put(repeat === 17 ? 2 : repeat === 18 ? 11 : 0, 5);
  put(repeat === 16 ? 3 : repeat === 17 ? 1 : 0, 5);
  put(14, 4);
  // Lengths 0 and 1 use two bits, 2/16/17/18 use three.
  for (const n of [3, 3, 3, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 3, 0, 2]) put(n, 3);
  if (repeat === 'first') {
    put(5, 3);
    put(0, 2);
    return finish();
  }
  function zeros(count: number) {
    put(7, 3);
    put(count - 11, 7);
  }
  zeros(138);
  if (repeat === 16) {
    zeros(115);
    put(1, 3);
    put(5, 3);
    put(3, 2);
    put(1, 3);
    put(3, 2); // EOB = 11, four length-two distance codes.
  } else if (repeat === 'over') {
    zeros(116);
    put(2, 2);
    put(2, 2);
    put(2, 2);
    put(0, 2);
  } else if (repeat === 'incomplete') {
    zeros(118);
    put(1, 3);
    put(0, 2);
  } else {
    zeros(118);
    put(2, 2);
    if (repeat === 17) {
      put(3, 3);
      put(0, 3);
      put(2, 2);
    } else zeros(12);
    put(0, 1); // The only literal code is EOB.
  }
  return finish();
}

describe('bounded raw DEFLATE', () => {
  it('differentially checks 240 seeded streams at levels 0 through 9 and all overlap distances 1–10', () => {
    const rng = mulberry32(512);
    for (let i = 0; i < 240; i++) {
      const data = new Uint8Array(64 + Math.floor(rng() * 8192));
      for (let j = 0; j < data.length; j++)
        data[j] = i < 10 ? j % (i + 1) : Math.floor(rng() * (i % 3 === 0 ? 256 : 11));
      const encoded = deflateRawSync(data, {
        level: i < 10 ? 9 : i % 10,
        strategy: i % 4 === 0 ? constants.Z_FIXED : constants.Z_DEFAULT_STRATEGY,
      });
      sameBytes(inflateRawLimited(encoded, data.length), data);
      for (const inflate of [inflateRawLimitedFast, inflateRawLimitedCompetingAdaptive]) {
        sameBytes(inflate(encoded, data.length), data);
        sameBytes(inflate(encoded, data.length + 1), data);
        expect(() => inflate(encoded, data.length - 1)).toThrow(
          expect.objectContaining({ code: 'too_large' }),
        );
      }
    }
  });
  it('uses the running history across many stored or compressed blocks and adaptive pushes', () => {
    const rng = mulberry32(74);
    const raw = Uint8Array.from({ length: 300000 }, () => rng() * 128);
    for (const level of [0, 6]) {
      const encoded = deflateRawSync(raw, { level });
      const expected = inflateRawSync(encoded);
      for (const inflate of [inflateRawLimitedFast, inflateRawLimitedCompetingAdaptive]) {
        sameBytes(inflate(encoded, max), expected);
        expect(() => inflate(encoded, raw.length - 1)).toThrow(
          expect.objectContaining({ code: 'too_large' }),
        );
      }
    }
  });
  it('accepts repeat codes across the literal/distance boundary and legal degenerate trees', () => {
    for (const repeat of [16, 17, 18] as const) {
      const data = dynamic(repeat);
      expect(inflateRawSync(data).length).toBe(0);
      sameBytes(inflateRawLimitedFast(data, 1), inflateRawLimited(data, 1));
    }
  });
  it('rejects invalid trees, bad lengths, missing history, reserved types and truncations', () => {
    const bad = bits();
    bad.put(3, 3);
    bad.put(64, 7);
    bad.put(0, 5); // fixed length 3, distance 1 without a literal
    const corrupt = [
      dynamic('first'),
      dynamic('over'),
      dynamic('incomplete'),
      bad.finish(),
      Uint8Array.of(7),
      Uint8Array.of(1, 1, 0, 0, 0, 1),
      Uint8Array.of(1, 1, 0, 254, 255),
      new Uint8Array(),
    ];
    for (const level of [0, 1, 9]) {
      const stream = deflateRawSync(utf('abcdef'.repeat(500)), { level });
      for (const n of [1, 2, stream.length - 1]) corrupt.push(stream.subarray(0, n));
    }
    for (const bytes of corrupt) {
      expect(() => inflateRawSync(bytes)).toThrow();
      expect(() => inflateRawLimitedFast(bytes, max)).toThrow(expect.objectContaining({ code: 'corrupt' }));
    }
    for (const limit of [0, -1, NaN, 1.5, Infinity])
      expect(() => inflateRawLimitedFast(Uint8Array.of(3, 0), limit)).toThrow(
        expect.objectContaining({ code: 'too_large' }),
      );
  });
  it('aborts a 20 MiB expansion at a literal or match boundary and caps every output allocation', () => {
    const raw = new Uint8Array(20 * 1024 * 1024);
    const bomb = deflateRawSync(raw, { level: 9 });
    expect(raw.length / bomb.length).toBeGreaterThan(1000);
    for (const limit of [1, 2, 257, 4096, max, raw.length - 1])
      expect(() => inflateRawLimitedFast(bomb, limit)).toThrow(
        expect.objectContaining({ code: 'too_large' }),
      );
    const exact = inflateRawLimitedFast(bomb, raw.length);
    sameBytes(exact, raw);
    expect(exact.buffer.byteLength).toBe(raw.length);
    expect(inflateRawLimitedFast(deflateRawSync(utf('a')), 64 * 1024 * 1024).buffer.byteLength).toBe(4096);
  });
});

describe('Noise and framing', () => {
  it('handles every frame kind, every split, and unsigned stream IDs', () => {
    const payload = utf('hello');
    const frames: Frame[] = [
      { type: 'data', streamId: 0xffffffff, payload },
      { type: 'control', streamId: 0, payload },
      { type: 'controlDeflate', streamId: 0, payload },
      { type: 'credit', streamId: 0x80000000, credit: 4096 },
      { type: 'reset', streamId: 9, code: 65535 },
      { type: 'end', streamId: 2 },
    ];
    const wire = Buffer.concat(frames.map((f) => encodeFrame(f)));
    for (const f of frames) sameBytes(encodeFrameFast(f), encodeFrame(f));
    for (const step of [1, 2, 3, 4, 8, 11, wire.length]) {
      const prod = new FrameDecoder(),
        fast = new FrameDecoderFast();
      for (let i = 0; i < wire.length; i += step) {
        const part = new Uint8Array(wire.subarray(i, i + step));
        expect(fast.push(part)).toEqual(prod.push(part));
        expect(fast.pending).toBe(prod.pending);
      }
    }
    const slab = new Uint8Array(65536);
    slab.set(wire);
    const small = at(new FrameDecoderFast().push(slab.subarray(0, wire.length)), 0);
    if (small.type !== 'data') throw new Error('missing data');
    expect(small.payload.buffer.byteLength).toBe(payload.length);
  });
  it('rejects large unsigned lengths before allocation, poisons failed decoders and checks payloads', () => {
    for (const n of [0, 4, 65542, 2 ** 31, 0xffffffff]) {
      const prefix = Buffer.alloc(4);
      prefix.writeUInt32BE(n);
      for (const split of [true, false]) {
        const fast = new FrameDecoderFast();
        const prod = new FrameDecoder();
        for (const bytes of split ? [...prefix].map((b) => Uint8Array.of(b)) : [prefix]) {
          expect(outcome(() => fast.push(bytes))).toEqual(outcome(() => prod.push(bytes)));
        }
        expect(() => fast.push(prefix)).toThrow(expect.objectContaining({ code: 'buffer_overflow' }));
        expect(fast.pending).toBe(0);
      }
    }
    for (const f of [
      { type: 'credit', streamId: 1, credit: 0 },
      { type: 'reset', streamId: 1, code: 65536 },
      { type: 'data', streamId: 0, payload: utf('abc') },
      { type: 'data', streamId: 1, payload: new Uint8Array(65537) },
      { type: 'control', streamId: 0, payload: utf('') },
      { type: 'end', streamId: -1 },
    ] as Frame[])
      expect(outcome(() => encodeFrameFast(f))).toEqual(outcome(() => encodeFrame(f)));
    for (const type of [0, 1, 2, 3, 4, 5, 6, 255]) {
      const bad = Uint8Array.of(0, 0, 0, 5, type, 0, 0, 0, 1);
      expect(outcome(() => new FrameDecoderFast().push(bad))).toEqual(
        outcome(() => new FrameDecoder().push(bad)),
      );
    }
  });
  it('uses the same AEAD for empty and nonempty associated data and never exposes failed plaintext', () => {
    const key = new Uint8Array(32).fill(17),
      nonce = new Uint8Array(12);
    for (const ad of [utf(''), utf('handshake')]) {
      for (const length of [0, 1, 1024, 1201, 49152]) {
        const data = new Uint8Array(length).fill(73);
        nonce[0] = (nonce[0] ?? 0) + 1;
        const cipher = nodeNoiseCryptoFast.chaCha20Poly1305Encrypt(data, nonce, ad, key).subarray();
        expect(cipher.length).toBe(length + 16);
        sameBytes(cipher, nodeNoiseCrypto.chaCha20Poly1305Encrypt(data, nonce, ad, key).subarray());
        sameBytes(nodeNoiseCryptoFast.chaCha20Poly1305Decrypt(cipher, nonce, ad, key).subarray(), data);
        cipher[cipher.length - 1] = (cipher.at(-1) ?? 0) ^ 1;
        const dst = new Uint8Array(length);
        expect(() => nodeNoiseCryptoFast.chaCha20Poly1305Decrypt(cipher, nonce, ad, key, dst)).toThrow();
        expect(dst.every((n) => n === 0)).toBe(true);
      }
      for (let n = 0; n < 16; n++)
        expect(() =>
          nodeNoiseCryptoFast.chaCha20Poly1305Decrypt(new Uint8Array(n), nonce, ad, key),
        ).toThrow();
    }
  });
  it('interoperates through an authenticated Noise XX handshake and a 1024-byte cap', async () => {
    const [a, b] = memoryByteStreamPair();
    const [client, box] = await Promise.all([generateIdentity(), generateIdentity()]);
    const limits = { maxMessageBytes: 1024 };
    const [sender, receiver] = await Promise.all([
      openInitiator({
        stream: a,
        identity: client,
        expectedAppliancePeerId: box.peerId,
        limits,
        crypto: nodeNoiseCryptoFast,
      }),
      acceptResponder({ stream: b, identity: box, limits, crypto: nodeNoiseCrypto }),
    ]);
    const input = secureByteStreamFast(sender),
      output = secureByteStream(receiver);
    const data = Buffer.alloc(11500, 17);
    input.write(data);
    data.fill(99);
    const finished = input.close();
    const parts: Uint8Array[] = [];
    for (let part = await output.read(); part; part = await output.read()) {
      expect(part.length).toBeLessThanOrEqual(1024);
      parts.push(part);
    }
    await finished;
    sameBytes(Buffer.concat(parts), Buffer.alloc(data.length, 17));
    await output.close();
  });
  it('coalesces owned bytes and includes the in-flight piece in drained and close', async () => {
    const sent: Uint8Array[] = [];
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let closed = false,
      drained = false;
    const connection = {
      maxMessageBytes: 1024,
      closed: new Promise(() => {}),
      async send(bytes: Uint8Array) {
        sent.push(bytes);
        await held;
      },
      async close() {
        closed = true;
      },
    } as unknown as SecureConnection;
    const stream = secureByteStreamFast(connection, { highWaterBytes: 1000 });
    const bytes = Buffer.alloc(500, 3);
    expect(stream.write(bytes)).toBe(true);
    expect(stream.write(bytes)).toBe(false);
    bytes.fill(7);
    const pending = stream.drained().then(() => {
      drained = true;
    });
    const close = stream.close();
    await Promise.resolve();
    await Promise.resolve();
    expect(sent).toHaveLength(1);
    expect(drained || closed).toBe(false);
    expect(() => stream.write(bytes)).toThrow();
    sameBytes(at(sent, 0), Buffer.alloc(1000, 3));
    release();
    await Promise.all([pending, close]);
    expect(closed && drained).toBe(true);
  });
  it('aborts on send failure and rejects outstanding and future callers', async () => {
    const reason = new Error('send failed');
    let aborted = false;
    const connection = {
      maxMessageBytes: 2,
      closed: new Promise(() => {}),
      send: async () => {
        throw reason;
      },
      abort() {
        aborted = true;
      },
    } as unknown as SecureConnection;
    const stream = secureByteStreamFast(connection, { highWaterBytes: 2 });
    stream.write(utf('abc'));
    await Promise.all([
      expect(stream.drained()).rejects.toBe(reason),
      expect(stream.close()).rejects.toBe(reason),
    ]);
    expect(aborted).toBe(true);
    expect(() => stream.write(utf('x'))).toThrow(reason);
    await expect(stream.drained()).rejects.toBe(reason);
    await expect(stream.close()).rejects.toBe(reason);
  });
});

const audit = buildAuditWorkload('typical');
const seed = audit.keypair.secretKey;
const draft = at(audit.drafts, 0);
const first = appendEvent(null, draft, seed);
const p = (1n << 255n) - 19n;
const L = (1n << 252n) + 27742317777372353535851937790883648493n;
const little = (n: bigint) => Buffer.from(n.toString(16).padStart(64, '0'), 'hex').reverse().toString('hex');
const negative = 1n << 255n;

describe('signed audit chain', () => {
  it('uses the same canonical bytes and rejection paths', () => {
    const plain = Object.assign(Object.create(null), {
      ['__proto__']: 1,
      '\uE000': 42,
      '😀': 7,
      items: [-0, 1e21, 1e-7],
      missing: undefined,
    });
    for (const payload of [
      plain,
      { key: '\ud800' },
      { '\udfff': 1 },
      { bad: NaN },
      { v: [undefined] },
      { v: new Array(1) },
      { v: new Date(0) },
      { v: new Map() },
      { v: 1n },
    ]) {
      const env: EventEnvelope = { ...first, payload };
      expect(outcome(() => canonicalizeEnvelopeFast(env))).toEqual(
        outcome(() => canonicalJson(envelopeOf(env))),
      );
      for (const hash of [hashEnvelopeFast, hashEnvelopeServerFast])
        expect(outcome(() => hash(env))).toEqual(outcome(() => hashEnvelope(env)));
    }
  });
  it('signs the same chain with portable, cached native and cold native keys', () => {
    let head: SignedEvent | null = null;
    const checker = createServerAuditVerifier();
    for (const entry of audit.drafts) {
      const event = appendEvent(head, entry, seed);
      expect(appendEventPureFast(head, entry, seed)).toEqual(event);
      expect(appendEventServerFast(head, entry, seed)).toEqual(event);
      expect(appendEventServerFast(head, entry, seed, { cache: false })).toEqual(event);
      expect(checker.verifyEvent(event, [event.signer])).toEqual(verifyEvent(event, [event.signer]));
      head = event;
    }
  });
  it('expires and invalidates signing identities and binds every rotation to its own seed', () => {
    let time = 0;
    const signer = createServerAuditSigner({ ttlMs: 5, now: () => time });
    const second = deriveSeedKeypair('example', 'second').secretKey;
    signer.appendEvent(null, draft, seed);
    expect(signer.appendEvent(null, draft, second)).toEqual(appendEvent(null, draft, second));
    expect(signer.size).toBe(2);
    time = 5;
    signer.appendEvent(null, draft, seed);
    expect(signer.size).toBe(1);
    signer.invalidate(draft.actorId);
    expect(signer.size).toBe(0);
    for (let i = 0; i < 257; i++) signer.appendEvent(null, draft, seed, { principalId: String(i) });
    expect(signer.size).toBe(256);
    signer.clear();
    expect(signer.size).toBe(0);
    expect(() => signer.appendEvent(null, draft, `${seed}00`)).toThrow();
  });
  it('orders failures and refuses every torsion key, noncanonical point and out-of-range scalar', () => {
    const checker = createServerAuditVerifier();
    const compare = (event: SignedEvent, keys?: string | readonly string[]) =>
      expect(checker.verifyEvent(event, keys)).toEqual(verifyEvent(event, keys));
    const broken = { ...first, sig: first.sig.toUpperCase() };
    compare({ ...broken, hash: '' }, []);
    compare(broken, []);
    compare(broken, 'wrong');
    compare(broken);
    compare({ ...first, signer: first.signer.toUpperCase() });
    const invalid = [p, p + 1n, negative - 1n, negative + 1n, negative + p - 1n].map(little);
    const small = [
      little(0n),
      little(1n),
      little(negative),
      little(p - 1n),
      '26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc05',
      '26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc85',
      'c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac037a',
      'c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac03fa',
    ];
    for (const signer of [...small, ...invalid, '', 'gg'.repeat(32)]) compare({ ...first, signer });
    expect(checker.size).toBe(0);
    for (const r of invalid) compare({ ...first, sig: r + first.sig.slice(64) });
    for (const s of [L, L + 1n, (1n << 256n) - 1n])
      compare({ ...first, sig: first.sig.slice(0, 64) + little(s) });
    // The test public point is B or B plus the order-two point. For torsion R,
    // the strict cofactored equation holds with S = challenge mod L.
    const y = (4n * ((p + 1n) / 5n)) % p;
    for (const signer of [little(y), little(negative + p - y)])
      for (const r of small) {
        const challenge = createHash('sha512')
          .update(Buffer.from(r + signer + first.hash, 'hex'))
          .digest()
          .reverse();
        const event = { ...first, signer, sig: r + little(BigInt(`0x${challenge.toString('hex')}`) % L) };
        expect(verifyEvent(event).ok).toBe(true);
        compare(event);
      }
  });
  it('bounds and clears the SPKI cache across 2000 different keys', () => {
    const checker = createServerAuditVerifier();
    for (let i = 0; i < 2000; i++) {
      const seed = createHash('sha256').update(String(i)).digest('hex');
      const signed = appendEventServerFast(null, draft, seed, { cache: false });
      expect(checker.verifyEvent(signed).ok).toBe(true);
    }
    expect(checker.size).toBe(1024);
    checker.clear();
    expect(checker.size).toBe(0);
  });
  const checker = createServerAuditVerifier();
  it.each(signatureCases())('agrees on $name', ({ key, msg, sig }) => {
    const data = Buffer.from(msg, 'hex');
    expect(checker.verifySignature(sig, data, key)).toBe(verifyBytes(sig, data, key));
  });
});

describe('permission snapshots', () => {
  const actor = { kind: 'agent' as const, id: 'example' };
  function check(grants: Grant[], key: KeyId, scope?: RequestScope) {
    const expected = decide(actor, grants, key, scope);
    expect(decideColdFast(actor, grants, key, scope)).toEqual(expected);
    expect(decideCompiledFast(actor, compileGrants(grants), key, scope)).toEqual(expected);
  }
  it('matches UTF-16 glob semantics across stars, slashes, newlines and reusable row growth', () => {
    const rng = mulberry32(512);
    const values = ['', 'a', '/', 'a/b', '😊', '\n', '\r', '\u2028', '\u2029', 'a/\n', 'a'.repeat(500)];
    const alphabet = ['*', '*', '?', '/', 'a', 'b', '😊', '\n', '\r', '\u2028', '\u2029'];
    const word = () =>
      Array.from({ length: Math.floor(rng() * 12) }, () =>
        at(alphabet, Math.floor(rng() * alphabet.length)),
      ).join('');
    for (const pattern of ['', '*', '**', '***', '?', '??', 'a*', '*/b', 'a*b', 'a/**', '?/***'])
      for (const value of values) expect(globMatchFast(pattern, value)).toBe(globMatch(pattern, value));
    for (let i = 0; i < 2000; i++) {
      const pattern = word(),
        value = word();
      expect(globMatchFast(pattern, value)).toBe(globMatch(pattern, value));
    }
  });
  it('matches every key, actor, scope, cap and option against randomized grants', () => {
    const rng = mulberry32(37);
    const custom = ALL_KEY_OPTIONS.map((option) => ({ ...option, defaultTier: 'can' as const }));
    const scope = {
      branch: 'feat/work',
      repo: 'example/project',
      environment: 'production',
      connection: 'example',
    };
    for (const pool of buildKeysWorkload('typical').grantPools) {
      const grants = pool.map((g) => ({ ...g, agentId: actor.id }));
      for (const keyId of KEY_IDS)
        grants.push({
          agentId: rng() < 0.2 ? 'other' : actor.id,
          keyId,
          tier: at(KEY_TIER_CHOICES, Math.floor(3 * rng())),
          scope: at(
            [
              {},
              { branches: [] },
              { branches: ['feat/*'] },
              { environments: ['production'] },
              { connections: ['example'] },
              { repos: ['other'] },
            ],
            Math.floor(6 * rng()),
          ),
        });
      const compiled = compileGrants(grants);
      for (const who of [actor, { ...actor, id: 'other' }, { ...actor, kind: 'person' as const }]) {
        for (const key of [...KEY_IDS, 'toString', '__proto__', 'constructor'] as KeyId[]) {
          const request = rng() < 0.5 ? undefined : scope;
          const expected = decide(who, grants, key, request);
          expect(decideColdFast(who, grants, key, request)).toEqual(expected);
          expect(decideCompiledFast(who, compiled, key, request)).toEqual(expected);
        }
      }
      for (const options of [undefined, ALL_KEY_OPTIONS, custom, []])
        expect(configureKeyTiersFast(grants, options)).toEqual(configureKeyTiers(grants, options));
    }
  });
  it('suppresses derived grants before checking scope and snapshots nested arrays', () => {
    const req = { branch: 'other/work' };
    const branches: string[] = [];
    const grants: Grant[] = [
      { agentId: actor.id, keyId: 'tests_ci.run', tier: 'can' },
      { agentId: actor.id, keyId: 'tests.run', tier: 'ask', scope: { branches } },
    ];
    const saved = compileGrants(grants);
    check(grants, 'tests.run', req);
    branches.push('**');
    expect(decideCompiledFast(actor, saved, 'tests.run', req).reason).toBe('out_of_scope');
    check(grants, 'tests.run', req);
    for (const keyId of ['branch.feature.write', 'branch.feature.readwrite'] as const) {
      for (const scope of [undefined, { branches: [] }, { branches: ['**'] }])
        for (const branch of ['feat/work', 'other/work']) {
          check([{ keyId, agentId: actor.id, tier: 'can', scope }], 'branch.feature.write', { branch });
        }
    }
  });
});

const empty: HostFacts = { hostAddresses: [], deny: [] };
function compareWall(policy: WallPolicy, host = empty) {
  const snapshot = compileWallPolicy(policy);
  const local = compileHostFacts(host);
  const radix = compileWallPolicyRadix(policy);
  return (address: string, port = 443) => {
    const expected = wall(address, port, policy, host);
    expect(decideCompiled(address, port, snapshot, local)).toEqual(expected);
    expect(decideLargerFifoCache(address, port, policy, host)).toEqual(expected);
    expect(decideRadix(address, port, radix, local)).toEqual(expected);
  };
}
describe('agent network', () => {
  const addr = '10.100.0.1';
  const base: WallPolicy = { homeNetworks: ['10.100.0.0/16'], lan: false, production: [addr], open: [] };
  it('keeps role boundaries, unsigned endpoints, openings and exact refusal order', () => {
    const high = '255.255.255.255';
    const ranges = ['255.255.255.254/32', `${high}/32`];
    expect([...compileHostFacts({ ...empty, deny: ranges }).deny]).toEqual([0xfffffffe, 0xffffffff]);
    const host = { hostAddresses: ['10.100.0.3'], deny: ['127.0.0.1', '10.100.0.4'] };
    for (const open of [
      [],
      [{ address: addr, port: null }],
      [{ address: addr, port: 25 }],
      [{ address: `${addr}/32`, port: 25 }],
    ]) {
      const compare = compareWall(
        { ...base, open, homeNetworks: ['0.0.0.0/0'], production: [addr, ...ranges] },
        host,
      );
      for (const ip of [
        addr,
        high,
        '0.0.0.0',
        '127.0.0.1',
        '10.100.0.3',
        '10.100.0.4',
        '10.100.0.5',
        '010.0.0.1',
        ` ${addr}`,
        `${addr} `,
        '::1',
        '::ffff:10.0.0.1',
        ...METADATA_V4.map((x) => x.split('/')[0] ?? ''),
      ])
        for (const port of [0, 1.5, NaN, 25, 443, 19999, 20000, 20099, 20100, 65535, 65536])
          compare(ip, port);
    }
    for (const cidr of [
      '10.100.0.1/08',
      '10.100.0.1/33',
      '1.2.3.4/24/extra',
      '10.100.0.1/24/extra',
      ' 10.100.0.1/32 ',
    ]) {
      const policy = { ...base, production: [cidr] };
      compareWall(policy)(addr);
      expect(compileWallPolicy(policy).production.length).toBe(cidr.endsWith('/33') ? 0 : 2);
    }
  });
  it('keeps the local network switch separate from metadata, production and openings', () => {
    for (const lan of [true, false]) {
      const policy = { ...base, homeNetworks: [], lan, open: [{ address: addr, port: null }] };
      const compare = compareWall(policy);
      for (const ip of [
        addr,
        '10.100.1.1',
        '198.51.100.4',
        '203.0.113.1',
        ...METADATA_V4.map((x) => x.split('/')[0] ?? ''),
      ]) {
        compare(ip, 25);
        compare(ip);
      }
    }
  });
  it('recompiles on host refresh and timed expiry without retaining an allowance', () => {
    let time = 0;
    const held = new HeldPolicy(() => time);
    held.set({ ...base, open: [{ address: addr, port: 443, ttlMs: 20 }] });
    for (const now of [0, 19, 20, 21]) {
      time = now;
      const policy = held.get();
      if (!policy) throw new Error('missing policy');
      for (const host of [empty, { ...empty, deny: [addr] }, { ...empty, hostAddresses: [addr] }])
        compareWall(policy, host)(addr);
    }
  });
  it('checks sorted and shuffled snapshots with 3200 overlapping entries', () => {
    const rng = mulberry32(63);
    const address = (i: number) => `10.100.${i >>> 8}.${i & 255}`;
    const production = Array.from(
      { length: 3200 },
      (_, i) => address(i * 19) + (i % 33 === 0 ? '/24' : i % 7 === 0 ? '/29' : '/32'),
    );
    for (const shuffle of [false, true]) {
      if (shuffle)
        for (let i = production.length - 1; i > 0; i--) {
          const j = Math.floor(rng() * (i + 1));
          [production[i], production[j]] = [at(production, j), at(production, i)];
        }
      const compare = compareWall({ ...base, production });
      for (let i = 0; i < 160; i++)
        compare(address(i % 2 === 0 ? i * 19 : Math.floor(rng() * 65536)), i % 3 === 0 ? 25 : 443);
    }
  });
});

it.each(['protocol-wire-pure', 'audit-crypto-pure', 'keys-engine'])(
  'bundles %s without Node globals or imports',
  (name) => {
    const entry = resolve('scripts/perf/experiments', `${name}.ts`);
    expect(readFileSync(entry, 'utf8')).not.toMatch(/\b(?:node:|Buffer\b|process\b)/);
    const code = execFileSync(
      resolve('scripts/package/node_modules/.bin/esbuild'),
      [
        entry,
        '--bundle',
        '--platform=neutral',
        '--minify',
        '--define:Buffer=__forbiddenBuffer',
        '--define:process=__forbiddenProcess',
      ],
      { maxBuffer: 8 * 1024 * 1024, encoding: 'utf8' },
    );
    expect(code).not.toMatch(/__forbidden(?:Buffer|Process)/);
  },
);

// Offline signature triples (public key : message : signature), preserving empty
// and malformed fields. The first 210 follow C2SP/Wycheproof's ed25519_test.json.
// The next 12 follow noble-curves/test/vectors/ed25519/edge-cases.json and the
// last 7 are additional cases in novifinancial/ed25519-speccheck/scripts/cases.json.
// Wycheproof and ed25519-speccheck test data are distributed under Apache-2.0.
function signatureCases() {
  const cases = `
7d4d0e7f6153a69b6242b522abbee685fda4420f8834b108c3bdae369ef549fa::d4fbdb52bfa726b44d1786a8c0d171c3e62ca83c9e5bbe63de0bb2483f8fd6cc1429ab72cafc41ab56af02ff8fcc43b99bfe4c7ae940f60f38ebaa9d311c4007 7d4d0e7f6153a69b6242b522abbee685fda4420f8834b108c3bdae369ef549fa:78:d80737358ede548acb173ef7e0399f83392fe8125b2ce877de7975d8b726ef5b1e76632280ee38afad12125ea44b961bf92f1178c9fa819d020869975bcbe109
7d4d0e7f6153a69b6242b522abbee685fda4420f8834b108c3bdae369ef549fa:54657374:7c38e026f29e14aabd059a0f2db8b0cd783040609a8be684db12f82a27774ab07a9155711ecfaf7f99f277bad0c6ae7e39d4eef676573336a5c51eb6f946b30d 7d4d0e7f6153a69b6242b522abbee685fda4420f8834b108c3bdae369ef549fa:48656c6c6f:1c1ad976cbaae3b31dee07971cf92c928ce2091a85f5899f5e11ecec90fc9f8e93df18c5037ec9b29c07195ad284e63d548cd0a6fe358cc775bd6c1608d2c905
7d4d0e7f6153a69b6242b522abbee685fda4420f8834b108c3bdae369ef549fa:313233343030:657c1492402ab5ce03e2c3a7f0384d051b9cf3570f1207fc78c1bcc98c281c2bf0cf5b3a289976458a1be6277a5055545253b45b07dcc1abd96c8b989c00f301 7d4d0e7f6153a69b6242b522abbee685fda4420f8834b108c3bdae369ef549fa:000000000000000000000000:d46543bfb892f84ec124dcdfc847034c19363bf3fc2fa89b1267833a14856e52e60736918783f950b6f1dd8d40dc343247cd43ce054c2d68ef974f7ed0f3c60f
7d4d0e7f6153a69b6242b522abbee685fda4420f8834b108c3bdae369ef549fa:6161616161616161616161616161616161616161616161616161616161616161616161616161616161616161616161616161616161616161616161616161616161:879350045543bc14ed2c08939b68c30d22251d83e018cacbaf0c9d7a48db577e80bdf76ce99e5926762bc13b7b3483260a5ef63d07e34b58eb9c14621ac92f00 7d4d0e7f6153a69b6242b522abbee685fda4420f8834b108c3bdae369ef549fa:202122232425262728292a2b2c2d2e2f303132333435363738393a3b3c3d3e3f404142434445464748494a4b4c4d4e4f505152535455565758595a5b5c5d5e5f60:7bdc3f9919a05f1d5db4a3ada896094f6871c1f37afc75db82ec3147d84d6f237b7e5ecc26b59cfea0c7eaf1052dc427b0f724615be9c3d3e01356c65b9b5109
7d4d0e7f6153a69b6242b522abbee685fda4420f8834b108c3bdae369ef549fa:ffffffffffffffffffffffffffffffff:5dbd7360e55aa38e855d6ad48c34bd35b7871628508906861a7c4776765ed7d1e13d910faabd689ec8618b78295c8ab8f0e19c8b4b43eb8685778499e943ae04 7d4d0e7f6153a69b6242b522abbee685fda4420f8834b108c3bdae369ef549fa:3f:00000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000
7d4d0e7f6153a69b6242b522abbee685fda4420f8834b108c3bdae369ef549fa:3f:00000000000000000000000000000000000000000000000000000000000000000100000000000000000000000000000000000000000000000000000000000000 7d4d0e7f6153a69b6242b522abbee685fda4420f8834b108c3bdae369ef549fa:3f:0000000000000000000000000000000000000000000000000000000000000000ecd3f55c1a631258d69cf7a2def9de1400000000000000000000000000000010
7d4d0e7f6153a69b6242b522abbee685fda4420f8834b108c3bdae369ef549fa:3f:0000000000000000000000000000000000000000000000000000000000000000edd3f55c1a631258d69cf7a2def9de1400000000000000000000000000000010 7d4d0e7f6153a69b6242b522abbee685fda4420f8834b108c3bdae369ef549fa:3f:0000000000000000000000000000000000000000000000000000000000000000edffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f
7d4d0e7f6153a69b6242b522abbee685fda4420f8834b108c3bdae369ef549fa:3f:01000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000 7d4d0e7f6153a69b6242b522abbee685fda4420f8834b108c3bdae369ef549fa:3f:01000000000000000000000000000000000000000000000000000000000000000100000000000000000000000000000000000000000000000000000000000000
7d4d0e7f6153a69b6242b522abbee685fda4420f8834b108c3bdae369ef549fa:3f:0100000000000000000000000000000000000000000000000000000000000000ecd3f55c1a631258d69cf7a2def9de1400000000000000000000000000000010 7d4d0e7f6153a69b6242b522abbee685fda4420f8834b108c3bdae369ef549fa:3f:0100000000000000000000000000000000000000000000000000000000000000edd3f55c1a631258d69cf7a2def9de1400000000000000000000000000000010
7d4d0e7f6153a69b6242b522abbee685fda4420f8834b108c3bdae369ef549fa:3f:0100000000000000000000000000000000000000000000000000000000000000edffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f 7d4d0e7f6153a69b6242b522abbee685fda4420f8834b108c3bdae369ef549fa:3f:edd3f55c1a631258d69cf7a2def9de14000000000000000000000000000000100000000000000000000000000000000000000000000000000000000000000000
7d4d0e7f6153a69b6242b522abbee685fda4420f8834b108c3bdae369ef549fa:3f:edd3f55c1a631258d69cf7a2def9de14000000000000000000000000000000100100000000000000000000000000000000000000000000000000000000000000 7d4d0e7f6153a69b6242b522abbee685fda4420f8834b108c3bdae369ef549fa:3f:edd3f55c1a631258d69cf7a2def9de1400000000000000000000000000000010ecd3f55c1a631258d69cf7a2def9de1400000000000000000000000000000010
7d4d0e7f6153a69b6242b522abbee685fda4420f8834b108c3bdae369ef549fa:3f:edd3f55c1a631258d69cf7a2def9de1400000000000000000000000000000010edd3f55c1a631258d69cf7a2def9de1400000000000000000000000000000010 7d4d0e7f6153a69b6242b522abbee685fda4420f8834b108c3bdae369ef549fa:3f:edd3f55c1a631258d69cf7a2def9de1400000000000000000000000000000010edffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f
7d4d0e7f6153a69b6242b522abbee685fda4420f8834b108c3bdae369ef549fa:3f:edffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f0000000000000000000000000000000000000000000000000000000000000000 7d4d0e7f6153a69b6242b522abbee685fda4420f8834b108c3bdae369ef549fa:3f:edffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f0100000000000000000000000000000000000000000000000000000000000000
7d4d0e7f6153a69b6242b522abbee685fda4420f8834b108c3bdae369ef549fa:3f:edffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7fecd3f55c1a631258d69cf7a2def9de1400000000000000000000000000000010 7d4d0e7f6153a69b6242b522abbee685fda4420f8834b108c3bdae369ef549fa:3f:edffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7fedd3f55c1a631258d69cf7a2def9de1400000000000000000000000000000010
7d4d0e7f6153a69b6242b522abbee685fda4420f8834b108c3bdae369ef549fa:3f:edffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7fedffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f 7d4d0e7f6153a69b6242b522abbee685fda4420f8834b108c3bdae369ef549fa:54657374:
7d4d0e7f6153a69b6242b522abbee685fda4420f8834b108c3bdae369ef549fa:54657374:7c38e026f29e14aabd059a0f2db8b0cd783040609a8be684db12f82a27774ab0 7d4d0e7f6153a69b6242b522abbee685fda4420f8834b108c3bdae369ef549fa:54657374:7c38e026f29e14aabd059a0f2db8b0cd783040609a8be684db12f82a27774ab07a9155711ecfaf7f99f277bad0c6ae7e39d4eef676573336a5c51eb6f946
7d4d0e7f6153a69b6242b522abbee685fda4420f8834b108c3bdae369ef549fa:54657374:7c38e026f29e14aabd059a0f2db8b0cd783040609a8be684db12f82a27774ab07a9155711ecfaf7f99f277bad0c6ae7e39d4eef676573336a5c51eb6f946b30d2020 7d4d0e7f6153a69b6242b522abbee685fda4420f8834b108c3bdae369ef549fa:54657374:7c38e026f29e14aabd059a0f2db8b0cd783040609a8be684db12f82a27774ab07a9155711ecfaf7f99f277bad0c6ae7e39d4eef676573336a5c51eb6f946b30d7d4d0e7f6153a69b6242b522abbee685fda4420f8834b108c3bdae369ef549fa
7d4d0e7f6153a69b6242b522abbee685fda4420f8834b108c3bdae369ef549fa:54657374:007c38e026f29e14aabd059a0f2db8b0cd783040609a8be684db12f82a27774ab07a9155711ecfaf7f99f277bad0c6ae7e39d4eef676573336a5c51eb6f946b30d 7d4d0e7f6153a69b6242b522abbee685fda4420f8834b108c3bdae369ef549fa:54657374:7c38e026f29e14aabd059a0f2db8b0cd783040609a8be684db12f82a27774ab0007a9155711ecfaf7f99f277bad0c6ae7e39d4eef676573336a5c51eb6f946b30d
7d4d0e7f6153a69b6242b522abbee685fda4420f8834b108c3bdae369ef549fa:54657374:7c38e026f29e14aabd059a0f2db8b0cd783040609a8be684db12f82a27774ab07a9155711ecfaf7f99f277bad0c6ae7e39d4eef676573336a5c51eb6f946b30d00 7d4d0e7f6153a69b6242b522abbee685fda4420f8834b108c3bdae369ef549fa:546573743137:93de3ca252426c95f735cb9edd92e83321ac62372d5aa5b379786bae111ab6b17251330e8f9a7c30d6993137c596007d7b001409287535ac4804e662bc58a3
7d4d0e7f6153a69b6242b522abbee685fda4420f8834b108c3bdae369ef549fa:54657374313236:dffed33a7f420b62bb1731cfd03be805affd18a281ec02b1067ba6e9d20826569e742347df59c88ae96db1f1969fb189b0ec34381d85633e1889da48d95e0e 7d4d0e7f6153a69b6242b522abbee685fda4420f8834b108c3bdae369ef549fa:546573743530:6e170c719577c25e0e1e8b8aa7a6346f8b109f37385cc2e85dc3b4c0f46a9c6bcafd67f52324c5dbaf40a1b673fb29c4a56052d2d6999d0838a8337bccb502
7d4d0e7f6153a69b6242b522abbee685fda4420f8834b108c3bdae369ef549fa:54657374333437:b0928b46e99fbbad3f5cb502d2cd309d94a7e86cfd4d84b1fcf4cea18075a9c36993c0582dba1e9e519fae5a8654f454201ae0c3cb397c37b8f4f8eef18400 7d4d0e7f6153a69b6242b522abbee685fda4420f8834b108c3bdae369ef549fa:313233343030:647c1492402ab5ce03e2c3a7f0384d051b9cf3570f1207fc78c1bcc98c281c2b1d125e5538f38afbcc1c84e489521083041d24bc6240767029da063271a1ff0c
7d4d0e7f6153a69b6242b522abbee685fda4420f8834b108c3bdae369ef549fa:313233343030:677c1492402ab5ce03e2c3a7f0384d051b9cf3570f1207fc78c1bcc98c281c2bc108ca4b87a49c9ed2cf383aecad8f54a962b2899da891e12004d7993a627e01 7d4d0e7f6153a69b6242b522abbee685fda4420f8834b108c3bdae369ef549fa:313233343030:617c1492402ab5ce03e2c3a7f0384d051b9cf3570f1207fc78c1bcc98c281c2b9ce23fc6213ed5b87912e9bbf92f5e2c780eae26d15c50a112d1e97d2ea33c06
7d4d0e7f6153a69b6242b522abbee685fda4420f8834b108c3bdae369ef549fa:313233343030:e57c1492402ab5ce03e2c3a7f0384d051b9cf3570f1207fc78c1bcc98c281c2bbb3eb51cd98dddb235a5f46f2bded6af184a58d09cce928bda43f41d69118a03 7d4d0e7f6153a69b6242b522abbee685fda4420f8834b108c3bdae369ef549fa:313233343030:657d1492402ab5ce03e2c3a7f0384d051b9cf3570f1207fc78c1bcc98c281c2bcd237dda9a116501f67a5705a854b9adc304f34720803a91b324f2c13e0f5a09
7d4d0e7f6153a69b6242b522abbee685fda4420f8834b108c3bdae369ef549fa:313233343030:657c1592402ab5ce03e2c3a7f0384d051b9cf3570f1207fc78c1bcc98c281c2b6b167bbdc0d881cc04d28905552c1876f3709851abc5007376940cc8a435c300 7d4d0e7f6153a69b6242b522abbee685fda4420f8834b108c3bdae369ef549fa:313233343030:657c1412402ab5ce03e2c3a7f0384d051b9cf3570f1207fc78c1bcc98c281c2b7fd2ac7da14afffcceeb13f2a0d6b887941cb1a5eb57a52f3cb131a16cce7b0e
7d4d0e7f6153a69b6242b522abbee685fda4420f8834b108c3bdae369ef549fa:313233343030:657c1492412ab5ce03e2c3a7f0384d051b9cf3570f1207fc78c1bcc98c281c2b7373ba13ebbef99cd2a8ead55ce735c987d85a35320925a8e871702dc7c5c40d 7d4d0e7f6153a69b6242b522abbee685fda4420f8834b108c3bdae369ef549fa:313233343030:657c1492402ab54e03e2c3a7f0384d051b9cf3570f1207fc78c1bcc98c281c2bd35bd331c03f0855504ca1cab87b83c36a028425a3cf007ede4f4254c261cb00
7d4d0e7f6153a69b6242b522abbee685fda4420f8834b108c3bdae369ef549fa:313233343030:657c1492402ab5ce02e2c3a7f0384d051b9cf3570f1207fc78c1bcc98c281c2bcb35101f73cf467deac8c1a03b6c3dc35af544132734b7e57ab20c89b2e4750d 7d4d0e7f6153a69b6242b522abbee685fda4420f8834b108c3bdae369ef549fa:313233343030:657c1492402ab5ce03e2c3a7f2384d051b9cf3570f1207fc78c1bcc98c281c2bb58d2e8878290bff8d3355fdd4ea381924ee578752354eb6dee678ab4011c301
7d4d0e7f6153a69b6242b522abbee685fda4420f8834b108c3bdae369ef549fa:313233343030:657c1492402ab5ce03e2c3a7f0384d851b9cf3570f1207fc78c1bcc98c281c2bb978c866187ffb1cc7b29a0b4045aefc08768df65717194ff0c6e63f4dea0d02 7d4d0e7f6153a69b6242b522abbee685fda4420f8834b108c3bdae369ef549fa:313233343030:657c1492402ab5ce03e2c3a7f0384d051b9cf3570f1207fc78c1bcc98c281d2b0576ecf8eaf675f00f3dfbe19f75b83b7607a6c96414f6821af920a2498d0305
7d4d0e7f6153a69b6242b522abbee685fda4420f8834b108c3bdae369ef549fa:313233343030:657c1492402ab5ce03e2c3a7f0384d051b9cf3570f1207fc78c1bcc98c289c2be5241a345c7b5428054c74b7c382fa10d4a5f1e8f8b79a71d3fdea2254f1ff0e 7d4d0e7f6153a69b6242b522abbee685fda4420f8834b108c3bdae369ef549fa:313233343030:657c1492402ab5ce03e2c3a7f0384d051b9cf3570f1207fc78c1bcc98c281c2a63950c85cd6dc96364e768de50ff7732b538f8a0b1615d799190ab600849230e
7d4d0e7f6153a69b6242b522abbee685fda4420f8834b108c3bdae369ef549fa:313233343030:657c1492402ab5ce03e2c3a7f0384d051b9cf3570f1207fc78c1bcc98c281c0b543bd3da0a56a8c9c152f59c9fec12f31fa66434d48b817b30d90cb4efa8b501 7d4d0e7f6153a69b6242b522abbee685fda4420f8834b108c3bdae369ef549fa:313233343030:657c1492402ab5ce03e2c3a7f0384d051b9cf3570f1207fc78c1bcc98c281c6b8da07efd07a6dafb015ed6a32fe136319a972ffbc341f3a0beae97ccf8136505
7d4d0e7f6153a69b6242b522abbee685fda4420f8834b108c3bdae369ef549fa:313233343030:657c1492402ab5ce03e2c3a7f0384d051b9cf3570f1207fc78c1bcc98c281cab227aedf259f910f0f3a759a335062665217925d019173b88917eae294f75d40f 7d4d0e7f6153a69b6242b522abbee685fda4420f8834b108c3bdae369ef549fa:313233343030:0000000000000000000000000000000000000000000000000000000000000000e0b8e7770d51c7a36375d006c5bffd6af43ff54aaf47e4330dc118c71d61ec02
7d4d0e7f6153a69b6242b522abbee685fda4420f8834b108c3bdae369ef549fa:313233343030:ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff463a1908382e7eb7693acef9884f7cf931a215e0791876be22c631a59881fd0e 7d4d0e7f6153a69b6242b522abbee685fda4420f8834b108c3bdae369ef549fa:313233343030:9a83eb6dbfd54a31fc1d3c580fc7b2fae4630ca8f0edf803873e433673d7e3d40e94254586cb6188c5386c3febed477cb9a6cb29e3979adc4cb27cf5278fb70a
7d4d0e7f6153a69b6242b522abbee685fda4420f8834b108c3bdae369ef549fa:54657374:7c38e026f29e14aabd059a0f2db8b0cd783040609a8be684db12f82a27774ab067654bce3832c2d76f8f6f5dafc08d9339d4eef676573336a5c51eb6f946b31d 7d4d0e7f6153a69b6242b522abbee685fda4420f8834b108c3bdae369ef549fa:54657374:7c38e026f29e14aabd059a0f2db8b0cd783040609a8be684db12f82a27774ab05439412b5395d42f462c67008eba6ca839d4eef676573336a5c51eb6f946b32d
7d4d0e7f6153a69b6242b522abbee685fda4420f8834b108c3bdae369ef549fa:54657374:7c38e026f29e14aabd059a0f2db8b0cd783040609a8be684db12f82a27774ab02ee12ce5875bf9dff26556464bae2ad239d4eef676573336a5c51eb6f946b34d 7d4d0e7f6153a69b6242b522abbee685fda4420f8834b108c3bdae369ef549fa:54657374:7c38e026f29e14aabd059a0f2db8b0cd783040609a8be684db12f82a27774ab0e2300459f1e742404cd934d2c595a6253ad4eef676573336a5c51eb6f946b38d
7d4d0e7f6153a69b6242b522abbee685fda4420f8834b108c3bdae369ef549fa:54657374:7c38e026f29e14aabd059a0f2db8b0cd783040609a8be684db12f82a27774ab07a9155711ecfaf7f99f277bad0c6ae7e39d4eef676573336a5c51eb6f946b32d 7d4d0e7f6153a69b6242b522abbee685fda4420f8834b108c3bdae369ef549fa:54657374:7c38e026f29e14aabd059a0f2db8b0cd783040609a8be684db12f82a27774ab07a9155711ecfaf7f99f277bad0c6ae7e39d4eef676573336a5c51eb6f946b34d
7d4d0e7f6153a69b6242b522abbee685fda4420f8834b108c3bdae369ef549fa:54657374:7c38e026f29e14aabd059a0f2db8b0cd783040609a8be684db12f82a27774ab07a9155711ecfaf7f99f277bad0c6ae7e39d4eef676573336a5c51eb6f946b38d 7d4d0e7f6153a69b6242b522abbee685fda4420f8834b108c3bdae369ef549fa:54657374:7c38e026f29e14aabd059a0f2db8b0cd783040609a8be684db12f82a27774ab0679155711ecfaf7f99f277bad0c6ae7e39d4eef676573336a5c51eb6f946b38d
a12c2beb77265f2aac953b5009349d94155a03ada416aad451319480e983ca4c::5056325d2ab440bf30bbf0f7173199aa8b4e6fbc091cf3eb6bc6cf87cd73d992ffc216c85e4ab5b8a0bbc7e9a6e9f8d33b7f6e5ac0ffdc22d9fcaf784af84302 a12c2beb77265f2aac953b5009349d94155a03ada416aad451319480e983ca4c:78:481fafbf4364d7b682475282f517a3ac0538c9a6b6a562e99a3d8e5afb4f90a559b056b9f07af023905753b02d95eb329a35c77f154b79abbcd291615ce42f02
a12c2beb77265f2aac953b5009349d94155a03ada416aad451319480e983ca4c:54657374:8a9bb4c465a3863abc9fd0dd35d80bb28f7d33d37d74679802d63f82b20da114b8d765a1206b3e9ad7cf2b2d8d778bb8651f1fa992db293c0039eacb6161480f a12c2beb77265f2aac953b5009349d94155a03ada416aad451319480e983ca4c:48656c6c6f:d839c20abfda1fd429531831c64f813f84b913e9928540310cf060b44c3dbf9457d44a7721fdc0d67724ff81cb450dd39b10cfb65db15dda4b8bf09d26bd3801
a12c2beb77265f2aac953b5009349d94155a03ada416aad451319480e983ca4c:313233343030:9bbb1052dcfa8ad2715c2eb716ae4f1902dea353d42ee09fd4c0b4fcb8b52b5219e2200016e1199d0061891c263e31b0bc3b55673c19610c4e0fa5408004160b a12c2beb77265f2aac953b5009349d94155a03ada416aad451319480e983ca4c:000000000000000000000000:f63b5c0667c7897fc283296416f7f60e84bbde9cbd832e56be463ed9f568069702b17a2f7c341ebf590706a6388ac76ac613c1675ec0f2c7118f2573422a500b
a12c2beb77265f2aac953b5009349d94155a03ada416aad451319480e983ca4c:6161616161616161616161616161616161616161616161616161616161616161616161616161616161616161616161616161616161616161616161616161616161:1bc44d7001e6b5b9090fef34b2ca480f9786bbefa7d279353e5881e8dfb91b803ccd46500e270ef0109bfd741037558832120bc2a4f20fbe7b5fb3c3aaf23e08 a12c2beb77265f2aac953b5009349d94155a03ada416aad451319480e983ca4c:202122232425262728292a2b2c2d2e2f303132333435363738393a3b3c3d3e3f404142434445464748494a4b4c4d4e4f505152535455565758595a5b5c5d5e5f60:ea8e22143b02372e76e99aece3ed36aec529768a27e2bb49bdc135d44378061e1f62d1ac518f33ebf37b2ee8cc6dde68a4bd7d4a2f4d6cb77f015f71ca9fc30d
a12c2beb77265f2aac953b5009349d94155a03ada416aad451319480e983ca4c:ffffffffffffffffffffffffffffffff:8acd679e1a914fc45d5fa83d3021f0509c805c8d271df54e52f43cfbd00cb6222bf81d58fe1de2de378df67ee9f453786626961fe50a9b05f12b6f0899ebdd0a d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a::e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e065224901555fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b
3d4017c3e843895a92b70aa74d1b7ebc9c982ccf2ec4968cc0cd55f12af4660c:72:92a009a9f0d4cab8720e820b5f642540a2b27b5416503f8fb3762223ebdb69da085ac1e43e15996e458f3613d0f11d8c387b2eaeb4302aeeb00d291612bb0c00 fc51cd8e6218a1a38da47ed00230f0580816ed13ba3303ac5deb911548908025:af82:6291d657deec24024827e69c3abe01a30ce548a284743a445e3680d7db5ac3ac18ff9b538d16f290ae67f760984dc6594a7c15e9716ed28dc027beceea1ec40a
278117fc144c72340f67d0f2316e8386ceffbf2b2428c9c51fef7c597f1d426e:08b8b2b733424243760fe426a4b54908632110a66c2f6591eabd3345e3e4eb98fa6e264bf09efe12ee50f8f54e9f77b1e355f6c50544e23fb1433ddf73be84d879de7c0046dc4996d9e773f4bc9efe5738829adb26c81b37c93a1b270b20329d658675fc6ea534e0810a4432826bf58c941efb65d57a338bbd2e26640f89ffbc1a858efcb8550ee3a5e1998bd177e93a7363c344fe6b199ee5d02e82d522c4feba15452f80288a821a579116ec6dad2b3b310da903401aa62100ab5d1a36553e06203b33890cc9b832f79ef80560ccb9a39ce767967ed628c6ad573cb116dbefefd75499da96bd68a8a97b928a8bbc103b6621fcde2beca1231d206be6cd9ec7aff6f6c94fcd7204ed3455c68c83f4a41da4af2b74ef5c53f1d8ac70bdcb7ed185ce81bd84359d44254d95629e9855a94a7c1958d1f8ada5d0532ed8a5aa3fb2d17ba70eb6248e594e1a2297acbbb39d502f1a8c6eb6f1ce22b3de1a1f40cc24554119a831a9aad6079cad88425de6bde1a9187ebb6092cf67bf2b13fd65f27088d78b7e883c8759d2c4f5c65adb7553878ad575f9fad878e80a0c9ba63bcbcc2732e69485bbc9c90bfbd62481d9089beccf80cfe2df16a2cf65bd92dd597b0707e0917af48bbb75fed413d238f5555a7a569d80c3414a8d0859dc65a46128bab27af87a71314f318c782b23ebfe808b82b0ce26401d2e22f04d83d1255dc51addd3b75a2b1ae0784504df543af8969be3ea7082ff7fc9888c144da2af58429ec96031dbcad3dad9af0dcbaaaf268cb8fcffead94f3c7ca495e056a9b47acdb751fb73e666c6c655ade8297297d07ad1ba5e43f1bca32301651339e22904cc8c42f58c30c04aafdb038dda0847dd988dcda6f3bfd15c4b4c4525004aa06eeff8ca61783aacec57fb3d1f92b0fe2fd1a85f6724517b65e614ad6808d6f6ee34dff7310fdc82aebfd904b01e1dc54b2927094b2db68d6f903b68401adebf5a7e08d78ff4ef5d63653a65040cf9bfd4aca7984a74d37145986780fc0b16ac451649de6188a7dbdf191f64b5fc5e2ab47b57f7f7276cd419c17a3ca8e1b939ae49e488acba6b965610b5480109c8b17b80e1b7b750dfc7598d5d5011fd2dcc5600a32ef5b52a1ecc820e308aa342721aac0943bf6686b64b2579376504ccc493d97e6aed3fb0f9cd71a43dd497f01f17c0e2cb3797aa2a2f256656168e6c496afc5fb93246f6b1116398a346f1a641f3b041e989f7914f90cc2c7fff357876e506b50d334ba77c225bc307ba537152f3f1610e4eafe595f6d9d90d11faa933a15ef1369546868a7f3a45a96768d40fd9d03412c091c6315cf4fde7cb68606937380db2eaaa707b4c4185c32eddcdd306705e4dc1ffc872eeee475a64dfac86aba41c0618983f8741c5ef68d3a101e8a3b8cac60c905c15fc910840b94c00a0b9d0:0aab4c900501b3e24d7cdf4663326a3a87df5e4843b2cbdb67cbf6e460fec350aa5371b1508f9f4528ecea23c436d94b5e8fcd4f681e30a6ac00a9704a188a03 100fdf47fb94f1536a4f7c3fda27383fa03375a8f527c537e6f1703c47f94f86:124e583f8b8eca58bb29c271b41d36986bbc45541f8e51f9cb0133eca447601e:dac119d6ca87fc59ae611c157048f4d4fc932a149dbe20ec6effd1436abf83ea05c7df0fef06147241259113909bc71bd3c53ba4464ffcad3c0968f2ffffff0f
100fdf47fb94f1536a4f7c3fda27383fa03375a8f527c537e6f1703c47f94f86:6a0bc2b0057cedfc0fa2e3f7f7d39279b30f454a69dfd1117c758d86b19d85e0:0971f86d2c9c78582524a103cb9cf949522ae528f8054dc20107d999be673ff4e25ebf2f2928766b1248bec6e91697775f8446639ede46ad4df4053000000010 8fd659b77b558ed93882c1157438450ac86ec62d421d568e98ee236f3810295a:b0729a713593a92e46b56eaa66b9e435f7a09a8e7de03b078f6f282285276635f301e7aaafe42187c45d6f5b13f9f16b11195cc125c05b90d24dfe4c:7db17557ac470c0eda4eedaabce99197ab62565653cf911f632ee8be0e5ffcfc88fb94276b42e0798fd3aa2f0318be7fc6a29fae75f70c3dcdc414a0ad866601
2a606bf67ac770c607038b004101b325edb569efd3413d2d1f2c3e6b4e6e3082:a8546e50ba31cae3234310d32672447be213fad91a227a19669c53d309b959782b0e6b71f8791fdb470043b58122003157d2d96a43a6cbd7d3a8d86bf4c97391883e268d50af80e1e6e12939c2bd50ca746cdadfad4edf1bda875299740724148efb1ebe73fb60088cda890317658627a5f7ab5a0c075d9d8f3f97b6492b35519e50ff6b38377432a7081f9176bb1c29a862deac1336ca20b097a47829cec10a6a7cec178eda2d12f6dc6c87f910454af0123555ba184e68804d9cced60fd5c8c90943e56599c8f0ba59a38491ba5e5a53460682474c07e40ca142983314fd762856bb1093f359da6eb0a756bd93a3160c10dd8feea6b97e7c6a17cb54bd5d7649c05c66d7bdee056671dfdaf689fa3945bb8e29a429f4bd5d355dce9687b06f01d5e33e3999f0e8:67d84d4c3945aaf06e06d524be63acbfb5dbb1988c4aea96a5ee9f7a9b9eecc29df4f66b8aa1d9e8607a58fb1ef0c2ad69aac005b4f58e34103344a9c8871a09 c9c946cbc5544ac74eef491f07c5881c16faf7ec31ce4aa91bb60ae7b4539051:cd2212eddb0706f62c995cef958634f0cb7793444cbf4d30e81c27c41ebea6cb02607510131f9c015692dfd521b148841e9a2d3564d20ac401f6cb8e40f520fe0cafbeaa88840b83013369d879f013463fe52a13267aa0c8c59c45cde9399cd1e6be8cc64cf48315ac2eb31a1c567a4fb7d601746d1f63b5ac020712adbbe07519bded6f:24087d47f3e20af51b9668ae0a88ce76586802d0ec75d8c0f28fc30962b5e1d1a1d509571a1624ed125a8df92a6e963728d6b5de99200b8e285f70feb6f05207
32ad026f693d0d2afe7f4388d91c4c964426fcb9e3665c3ebd8650009b815c8e:ec5c7cb078:d920d421a5956b69bfe1ba834c025e2babb6c7a6d78c97de1d9bb1116dfdd1185147b2887e34e15578172e150774275ea2aad9e02106f7e8ca1caa669a066f0c 32ad026f693d0d2afe7f4388d91c4c964426fcb9e3665c3ebd8650009b815c8e:4668c6a76f0e482190a7175b9f3806a5fe4314a004fa69f988373f7a:4f62daf7f7c162038552ad7d306e195baa37ecf6ca7604142679d7d1128e1f8af52e4cb3545748c44ef1ff1c64e877e4f4d248259b7f6eb56e3ef72097dc8e0c
c29ec1894e06d27b4e40486b4fa5063d66a746c7f9c323b12203c03b72b8b78a:0f325ffd87e58131ffa23c05ea4579513b287fdba87b44:6669acf94667c5b541afe5307bde9476b13ae7e0e6058a772101ac8eb0a94331428eb4db0a2c68a9b6c1763b8624dab259b0876cdcfaeacc17b21a18e3fc010a cfda5b899e35764c5229e59295fe1222b7ddce176643697c29e46ecbba10cf10:ec5c7cb078:30490c28f806298225df62103521dcee047153912c33ab8ab8bbdd1ffabd70fd4fdb360f05be535b067d1cf4e78c2cb432206bf280aab3bd21aaa1cb894c5b06
32ad026f693d0d2afe7f4388d91c4c964426fcb9e3665c3ebd8650009b815c8e:5dc9bb87eb11621a93f92abe53515697d2611b2eef73:deecafb6f2ede73fec91a6f10e45b9c1c61c4b9bfbe6b6147e2de0b1df6938971f7896c3ab83851fb5d9e537037bff0fca0ccb4a3cc38f056f91f7d7a0557e08 cfda5b899e35764c5229e59295fe1222b7ddce176643697c29e46ecbba10cf10:67484059b2490b1a0a4f8dee77979e26:4cd4f77ed473a6647387f3163541c67a1708a3c3bd1673247cb87f0cb68b3c56f04bfa72970c8a483efe659c87009ab4020b590b6641316b3deddb5450544e02
32ad026f693d0d2afe7f4388d91c4c964426fcb9e3665c3ebd8650009b815c8e:7dcfe60f881e1285676f35b68a1b2dbcdd7be6f719a288ababc28d36e3a42ac3010a1ca54b32760e74:7f8663cf98cbd39d5ff553f00bcf3d0d520605794f8866ce75714d77cc51e66c91818b657d7b0dae430a68353506edc4a714c345f5ddb5c8b958ba3d035f7a01 cfda5b899e35764c5229e59295fe1222b7ddce176643697c29e46ecbba10cf10:a020a4381dc9141f47ee508871ab7a8b5a3648727c4281ae9932376f23a8e1bcda0626b7129197d864178631ec89c4332dbb18:1e41a24fe732bd7cab14c2a2f5134ee8c87fcbd2e987e60957ed9239e5c32404d56977e1b4282871896cb10625a1937468e4dc266e16a9c1b8e9891177eca802
32ad026f693d0d2afe7f4388d91c4c964426fcb9e3665c3ebd8650009b815c8e:58e456064dff471109def4ca27fa8310a1df32739655b624f27e6418d34b7f007173f3faa5:6aab49e5c0bc309b783378ee03ffda282f0185cdf94c847701ff307a6ee8d0865411c44e0a8206f6a5f606107451940c2593af790ce1860f4c14ab25b2deae08 529919c9c780985a841c42ba6c180ff2d67a276ccfbe281080e47ab71a758f56:e1cbf2d86827825613fb7a85811d:01abfa4d6bbc726b196928ec84fd03f0c953a4fa2b228249562ff1442a4f63a7150b064f3712b51c2af768d2c2711a71aabf8d186833e941a0301b82f0502905
cfda5b899e35764c5229e59295fe1222b7ddce176643697c29e46ecbba10cf10:a25176b3afea318b2ec11ddacb10caf7179c0b3f8eabbfa2895581138d3c1e0e:2a833aadecd9f28235cb5896bf3781521dc71f28af2e91dbe1735a61dce3e31ac15ca24b3fc47817a59d386bbbb2ce60a6adc0a2703bb2bdea8f70f91051f706 32ad026f693d0d2afe7f4388d91c4c964426fcb9e3665c3ebd8650009b815c8e:a1:1a74ed2cbdc7d8f3827014e8e6ecf8fd2698ac8f86833acccdd400df710fe0d6b0543c9cfa00d52bf024ab7ce0d91981944097233ec134d5c7abbd44bfd32d0d
2252b3d57c74cbf8bc460dc2e082847926bc022f09ab6ae95756362bfd1167c1:975ef941710071a9e1e6325a0c860becd7c695b5117c3107b686e330e5:af0fd9dda7e03e12313410d8d8844ebb6fe6b7f65141f22d7bcba5695a25414a9e54326fb44d59fb14707899a8aae70857b23d4080d7ab2c396ef3a36d45ce02 c0a773110f975de3732355bb7ec7f0c41c091c0252966070205516693b992a4a::0280427e713378f49d478df6373c6cac847b622b567daa2376c839e7ac10e22c380ab0fa8617c9dcfe76c4d9db5459b21dc1413726e46cc8f387d359e344f407
cfda5b899e35764c5229e59295fe1222b7ddce176643697c29e46ecbba10cf10:a9e6d94870a67a9fe1cf13b1e6f9150cdd407bf6480ec841ea586ae3935e9787163cf419c1:c97e3190f83bae7729ba473ad46b420b8aad735f0808ea42c0f898ccfe6addd4fd9d9fa3355d5e67ee21ab7e1f805cd07f1fce980e307f4d7ad36cc924eef00c 32ad026f693d0d2afe7f4388d91c4c964426fcb9e3665c3ebd8650009b815c8e:11cb1eafa4c42a8402c4193c4696f7b2e6d4585e4b42dcf1a8b67a80b2da80bc9d4b649fb2f35eaf1f56c426fd0b:14ceb2eaf4688d995d482f44852d71ad878cd7c77b41e60b0065fd01a59b054ee74759224187dbde9e59a763a70277c960892ef89fba997aba2576b2c54ba608
c9c946cbc5544ac74eef491f07c5881c16faf7ec31ce4aa91bb60ae7b4539051:27d465bc632743522aefa23c:c2656951e2a0285585a51ff0eda7e9a23c2dfd2ffa273aee7808f4604e8f9a8c8ea49e9fce4eb2d8d75d36b7238fe6fc13b6c5d9427dd58f8c6615d033c0bd0f c29ec1894e06d27b4e40486b4fa5063d66a746c7f9c323b12203c03b72b8b78a:5ffa:931e5152fcef078c22cc5d6a3a65f06e396289f6f5f2d1efa6340254a53526ef5dc6874eeddf35c3f50991c53cd02bf06313e37d93ee1f7022128ffa3b8f300b
529919c9c780985a841c42ba6c180ff2d67a276ccfbe281080e47ab71a758f56:25:e4ae21f7a8f4b3b325c161a8c6e53e2edd7005b9c2f8a2e3b0ac4ba94aa80be6f2ee22ac8d4a96b9a3eb73a825e7bb5aff4a3393bf5b4a38119e9c9b1b041106 2252b3d57c74cbf8bc460dc2e082847926bc022f09ab6ae95756362bfd1167c1:80fdd6218f29c8c8f6bd820945f9b0854e3a8824:e097e0bd0370bff5bde359175a11b728ee9639095d5df8eda496395565616edfe079977f7d4dc8c75d6113a83d6a55e6e1676408c0967a2906339b43337dcb01
2a606bf67ac770c607038b004101b325edb569efd3413d2d1f2c3e6b4e6e3082:b477b0480bb84642608b908d29a51cf2fce63f24ee95:28fafbb62b4d688fa79e1ac92851f46e319b161f801d4dc09acc21fdd6780a2c4292b8c1003c61c2bcebe7f3f88ccc4bb26d407387c5f27cb8c94cf6ce810405 32ad026f693d0d2afe7f4388d91c4c964426fcb9e3665c3ebd8650009b815c8e:aa365b442d12b7f3c925:83c40ce13d483cc58ff65844875862d93df4bd367af77efa469ec06a8ed9e6d7905a04879535708ddf225567a815c9b941d405c98e918fd0c151165cea7fb101
54cda623245759ad6d43e620a606908befc633d60792bc7798447a0ef38e7311:27e792b28b2f1702:14d9b497c19b91d43481c55bb6f5056de252d9ecb637575c807e58e9b4c5eac8b284089d97e2192dc242014363208e2c9a3435edf8928fb1d893553e9be4c703 2362bac514d5fad33802642e979a1e82de6eb6f1bcbf6a5b304f2bb02b9e57fe:eef3bb0f617c17d0420c115c21c28e3762edc7b7fb048529b84a9c2bc6:242ddb3a5d938d07af690b1b0ef0fa75842c5f9549bf39c8750f75614c712e7cbaf2e37cc0799db38b858d41aec5b9dd2fca6a3c8e082c10408e2cf3932b9d08
32ad026f693d0d2afe7f4388d91c4c964426fcb9e3665c3ebd8650009b815c8e:475f:71a4a06a34075f2fd47bc3abf4714d46db7e97b08cb6180d3f1539ac50b18ce51f8af8ae95ed21d4fa0daab7235925631ecea1fd9d0d8a2ba7a7583fd04b900c 037b55b427dc8daa0f80fcebaf0846902309f8a6cf18b465c0ce9b6539629ac8:01234567:c964e100033ce8888b23466677da4f4aea29923f642ae508f9d0888d788150636ab9b2c3765e91bbb05153801114d9e52dc700df377212222bb766be4b8c020d
9c0007698f177998a7666c7cf7973e2b88e9c4946e33804a7bbe8968d2394b2e:9399a6db9433d2a28d2b0c11c8794ab7d108c95b:176065c6d64a136a2227687d77f61f3fca3b16122c966276fd9a8b14a1a2cea4c33b3533d11101717016684e3810efbea63bb23773f7cc480174199abd734f08 ed3a6f9721dc9729c1f76635bcf080d7036e1c2f0228654ccbbe1e738c17b963:7af783afbbd44c1833ab7237ecaf63b94ffdd003:7ca69331eec8610d38f00e2cdbd46966cb359dcde98a257ac6f362cc00c8f4fe85c02285fe4d66e31a44cadb2bf474e1a7957609eb4fe95a71473fe6699aa70d
4abfb535313705a6570018440cdec1a3ae33e51f352112fa6acbd0c6bc3ea859:321b5f663c19e30ee7bbb85e48ecf44db9d3f512:f296715e855d8aecccba782b670163dedc4458fe4eb509a856bcac450920fd2e95a3a3eb212d2d9ccaf948c39ae46a2548af125f8e2ad9b77bd18f92d59f9200 4f2162e6bf03a712db0efa418b7e7006e23871d9d7ec555a313885c4afd96385:c48890e92aeeb3af04858a8dc1d34f16a4347b91:367d07253a9d5a77d054b9c1a82d3c0a448a51905343320b3559325ef41839608aa45564978da1b2968c556cfb23b0c98a9be83e594d5e769d69d1156e1b1506
4abfb535313705a6570018440cdec1a3ae33e51f352112fa6acbd0c6bc3ea859:321b5f663c19e30ee7bbb85e48ecf44db9d3f512:f296715e855d8aecccba782b670163dedc4458fe4eb509a856bcac450920fd2e95a3a3eb212d2d9ccaf948c39ae46a2548af125f8e2ad9b77bd18f92d59f9200 4f2162e6bf03a712db0efa418b7e7006e23871d9d7ec555a313885c4afd96385:c48890e92aeeb3af04858a8dc1d34f16a4347b91:367d07253a9d5a77d054b9c1a82d3c0a448a51905343320b3559325ef41839608aa45564978da1b2968c556cfb23b0c98a9be83e594d5e769d69d1156e1b1506
0717d75ce27ea181ed5a30e6456c649b5cf453a6b4c12cd3f9fd16b31e0c25cd:26d5f0631f49106db58c4cfc903691134811b33c:9588e02bc815649d359ce710cdc69814556dd8c8bab1c468f40a49ebefb7f0de7ed49725edfd1b708fa1bad277c35d6c1b9c5ec25990997645780f9203d7dd08 db5b9eab7e84e5a13505865fa711c9c896c898609fc11fc9bc1e55028f9496df:2a71f064af982a3a1103a75cef898732d7881981:2217a0be57dd0d6c0090641496bcb65e37213f02a0df50aff0368ee2808e1376504f37b37494132dfc4d4887f58b9e86eff924040db3925ee4f8e1428c4c500e
7bac18f6d2625d3915f233434cda38a577247a7332a5170b37142a34644145e0:bf26796cef4ddafcf5033c8d105057db0210b6ad:1fda6dd4519fdbefb515bfa39e8e5911f4a0a8aa65f40ef0c542b8b34b87f9c249dc57f320718ff457ed5915c4d0fc352affc1287724d3f3a9de1ff777a02e01 7bac18f6d2625d3915f233434cda38a577247a7332a5170b37142a34644145e0:bf26796cef4ddafcf5033c8d105057db0210b6ad:1fda6dd4519fdbefb515bfa39e8e5911f4a0a8aa65f40ef0c542b8b34b87f9c249dc57f320718ff457ed5915c4d0fc352affc1287724d3f3a9de1ff777a02e01
38ead304624abebf3e2b31e20e5629531e3fc659008887c9106f5e55adbbc62a:ae03da6997e40cea67935020152d3a9a365cc055:068eafdc2f36b97f9bae7fbda88b530d16b0e35054d3a351e3a4c914b22854c711505e49682e1a447e10a69e3b04d0759c859897b64f71137acf355b63faf100 e9bc95049af7e4817b17c402269ba5e767b7348757ac8002fec9e08390c0a9cf:489d473f7fb83c7f6823baf65482517bccd8f4ea:43670abc9f09a8a415e76f4a21c6a46156f066b5a37b3c1e867cf67248c7b927e8d13a763e37abf936f5f27f7a8aa290539d21f740efd26b65fd5ad27085f400
ee8155ca4e8fe7bc5bca5992044eab7f8c3c6a13db1176f42f46c29da5b064f4:1b704d6692d60a07ad1e1d047b65e105a80d3459:56388f2228893b14ce4f2a5e0cc626591061de3a57c50a5ecab7b9d5bb2caeea191560a1cf2344c75fdb4a085444aa68d727b39f498169eaa82cf64a31f59803 db507bfcc9576393f7157bb360532b05c5fcf2e764b690cc6698a4a30d349095:dc87030862c4c32f56261e93a367caf458c6be27:553e5845fc480a577da6544e602caadaa00ae3e5aa3dce9ef332b1541b6d5f21bdf1d01e98baf80b8435f9932f89b3eb70f02da24787aac8e77279e797d0bd0b
994eaf03309d6ad9d95a656bc1744e2886f029023a3750b34f35086b3c7227f8:7f41ef68508343ef18813cb2fb332445ec6480cd:bc10f88081b7be1f2505b6e76c5c82e358cf21ec11b7df1f334fb587bada465b53d9f7b4d4fec964432ee91ead1bc32ed3c82f2167da1c834a37515df7fe130e 127d37e406e0d83e4b55a09e21e8f50fb88af47e4a43f018cdebffc1948757f0:e1ce107971534bc46a42ac609a1a37b4ca65791d:00c11e76b5866b7c37528b0670188c1a0473fb93c33b72ae604a8865a7d6e094ff722e8ede3cb18389685ff3c4086c29006047466f81e71a329711e0b9294709
d83ba84edfb4bec49f29be31d80a64b7c0b5a502438cdb1d0dd1e0e3e55786de:869a827397c585cf35acf88a8728833ab1c8c81e:0a6f0ac47ea136cb3ff00f7a96638e4984048999ee2da0af6e5c86bffb0e70bb97406b6ad5a4b764f7c99ebb6ec0fd434b8efe253b0423ef876c037998e8ab07 d3c9aa2f3d6ef217a166e8ae403ed436c37facbbe3beceb78df6eb439f8fa04a:619d8c4f2c93104be01cd574a385ceca08c33a9e:b7cbb942a6661e2312f79548224f3e44f5841c6e880c68340756a00ce94a914e8404858265985e6bb97ef01d2d7e5e41340309606bfc43c8c6a8f925126b3d09
d53280367c1c0b95ac4112218b92c6a71c51fb6312ce668de196c7d52a136155:5257a0bae8326d259a6ce97420c65e6c2794afe2:27a4f24009e579173ff3064a6eff2a4d20224f8f85fdec982a9cf2e6a3b51537348a1d7851a3a932128a923a393ea84e6b35eb3473c32dceb9d7e9cab03a0f0d 94ac2336ba97a476fb4c9f2b5563e4167ca292c6e99e422350a911ae3172c315:5acb6afc9b368f7acac0e71f6a4831c72d628405:985b605fe3f449f68081197a68c714da0bfbf6ac2ab9abb0508b6384ea4999cb8d79af98e86f589409e8d2609a8f8bd7e80aaa8d92a84e7737fbe8dcef41920a
e1e7316d231f7f275bdf403360304da1509fdf1af1fd25ca214eaac0a289398f:3c87b3453277b353941591fc7eaa7dd37604b42a:1c8fbda3d39e2b441f06da6071c13115cb4115c7c3341704cf6513324d4cf1ef4a1dd7678a048b0dde84e48994d080befcd70854079d44b6a0b0f9fa002d130c fffbeea71215efaf9888fec2cc68edb3703ff11a66fd629b53cbda5eabc18750:0a68e27ef6847bfd9e398b328a0ded3679d4649d:59097233eb141ed948b4f3c28a9496b9a7eca77454ecfe7e46737d1449a0b76b15aacf77cf48af27a668aa4434cfa26c504d75a2bcc4feac46465446234c0508
19ccc0527599cb032e0b4c4d74e60f13901768a99df041c3bc1bf6c0ef271169:4e9bef60737c7d4dd10bd52567e1473a36d3573d:519105608508fe2f1b6da4cc8b23e39798b1d18d25972beed0404cec722e01ba1b6a0f85e99e092cca8076b101b60d4ac5035684357f4d0daacdc642da742a06 0e726e27047563aa0a1a9c2e085d8d26af2acba129d0869c65031e3e6cac329a:cc82b3163efda3ba7e9240e765112caa69113694:d8b03ee579e73f16477527fc9dc37a72eaac0748a733772c483ba013944f01ef64fb4ec5e3a95021dc22f4ae282baff6e9b9cc8433c6b6710d82e7397d72ef04
e77717b54a2b5e5bce5bccb8f0c5fdb5fd7df77ac254020fc9120dc0d4df4178:923a5c9e7b5635bb6c32c5a408a4a15b652450eb:26da61fdfd38e6d01792813f27840c8b4766b0faaed39d0ee898cb450d94a5d5f57e58b6a003d7f9b56b20561954c6edcf66492d116b8b5e91f205a3a6449d0b 6220972d3f7d150b36790d7d522384876d64d640cd9913186815e1629582ed36:6f2f0245de4587062979d0422d349f93ccdc3af2:4adeaff7a58c5010a5a067feea0ae504d37b0c6a76c6c153e222f13409dff2df0fab69bc5059b97d925dc1b89e9851d7c627cb82d65585f9fd976124553f8902
7b64a28c50ec7678a90e3e1a21522e30ac9db7b5215aea2bfb33bea037eab987:6e911edb27a170b983d4dee1110554f804330f41:4204d620cde0c3008c0b2901f5d6b44f88f0e3cb4f4d62252bf6f3cb37c1fb150a9ccb296afe5e7c75f65b5c8edd13dc4910ffe1e1265b3707c59042cf9a5902 724452210a9e4c994819229bf12bf84e95768a3a97c08d8d8f5f939a4cad34c5:b8cf807eea809aaf739aa091f3b7a3f2fd39fb51:f8a69d3fd8c2ff0a9dec41e4c6b43675ce08366a35e220b1185ffc246c339e22c20ac661e866f52054015efd04f42eca2adcee6834c4df923b4a62576e4dff0e
bad265b294ed2f422cb6a141694086238fbfe987571aa765d8b4f3a24105aa01:01a2b5f7fee813b4e9bd7fc25137648004795010:61792c9442bc6338ac41fd42a40bee9b02ec1836503d60ff725128c63d72808880c36e6190b7da525cbee5d12900aa043547dd14a2709ef9e49d628f37f6b70c 0aaee4b723db9b51ba7d22eb23eb8a76a5ac02f4fc9dd06f77bea42e1d37ec5a:0fbf5d47cb5d498feace8f98f1896208da38a885:fa3cd41e3a8c00b19eecd404a63c3cb787cd30de0dfc936966cff2117f5aff18db6bef80fcfd8856f3fb2e9c3dc47593e9471103032af918feee638a33d40505
812344af15a91ba83c2c91e96f1727ac0f3c4c41385b9fa84efa399ada5168be:36e67c1939750bffb3e4ba6cb85562612275e862:97fbbcd7a1d0eb42d2f8c42448ef35a2c2472740556b645547865330d6c57068af377fced08aaf810c08cd3c43d296f1975710312e9334c98b485f831efa4103 0ee5cb5597fbdf8dccc48b01485e39b33aa133b52d30d23740277267cfec3e3e:13945c894c1d3fe8562e8b20e5f0efaa26ade8e3:d7dbaa337ffd2a5fd8d5fd8ad5aeccc0c0f83795c2c59fe62a40b87903b1ae62ed748a8df5af4d32f9f822a65d0e498b6f40eaf369a9342a1164ee7d08b58103
9fba1de92b60b5b4703089763d0d6f9125e4dd7efae41f08a22882aef96892c4:4de142af4b8402f80a47fa812df84f42e283cee7:09a2ed303a2fa7027a1dd7c3b0d25121eeed2b644a2fbc17aa0c8aea4524071ede7e7dd7a536d5497f8165d29e4e1b63200f74bbae39fbbbccb29889c62c1f09 7582ab1b52e1316e5c13671f43b39ca36b28133cd0832831bcddd0b0f23398cb:563357f41b8b23b1d83f19f5667177a67da20b18:e6884a6e6b2e60a0b5862251c001e7c79d581d777d6fc11d218d0aecd79f26a30e2ca22cc7c4674f8b72655bc4ee5cb5494ca07c05177656142ac55cc9d33e02
dd2d678bae222f3fb6e8278f08cc9e1a66339c926c29ac0a16f9717f5ee18cd8:931bbf9c877a6571cf7d4609fc3eb867edd43f51:6124c206d864507ea5d984b363b4cf583314db6856a45ded5e61eebff4d5e337e0b4c82b445ae2e52d549d2d961eace2ea01f81158e09a9686baa040db65ad08 ccbe7cb2e4bc215cee2f885e1d22f7e0d582b2bbbd782c104e548b152d26fc69:44530b0b34f598767a7b875b0caee3c7b9c502d1:cfbd450a2c83cb8436c348822fe3ee347d4ee937b7f2ea11ed755cc52852407c9eec2c1fa30d2f9aef90e89b2cc3bcef2b1b9ca59f712110d19894a9cf6a2802
d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a:313233343030:0100000000000000000000000000000000000000000000000000000000000080c803ee1f2342aa96ff698a393d1ab5e66f3eda101d6d120b394c3fd32c117d0a 0100000000000000000000000000000000000000000000000000000000000000:6d657373616765:58666666666666666666666666666666666666666666666666666666666666660100000000000000000000000000000000000000000000000000000000000000
c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac037a:746f7273696f6e2d312d3134:b63dd4baa9c75ea9f3f1021ada3bf7dd6872e4cfbdac9653965ef78c4be9845d27df2ce4101220ec96bc5ccbcefa1336871b76e6ef52a0fb35745bb187b1a10d 0000000000000000000000000000000000000000000000000000000000000080::c459280d27f66a3285aa648ca1cc444cdfcde27a6062d117c6cb399e0969d6edf8b80551824c3e7275922ac8751e59a42793406560453c4e366999f900480506
26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc05:746f7273696f6e2d332d34:afd0270f467226b517fa8f911d1d320906df0065fe0045593c8fd0394770b83e6bb6f264bca826f9a4631816571f8f42681a94db6d3f032e64721265a06c7009 ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f::f8cea2efb481e92ca61b8972098e07aa1c16f2166cbd8da7ae682b55e433693920b491d7e08ab6c8e521b2f0300befbfcbfd7078340bc153a251896ef8b7c805
26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc85:746f7273696f6e2d352d3231:54df79ed63c1bfdc39fd6408ad5f04143bcfc22b7e1dd0e5ea3bc00eccbbbf8260faa75789f6428d7a8a5a3b850b6779171de7edd504ffcfb5db320dd9864b06 0000000000000000000000000000000000000000000000000000000000000000::520679470254237dbe8f93dc12e8b05363f5236b5671ebff01251649930f6c287531efeb34b73a6fe0f3170a211ce386ae269b0d145d5a7e63bb4ba15ce0c408
c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac03fa:746f7273696f6e2d372d39:b57aca4330dc58dcfd4ca75a1f7f3161aaf394a57769c7a9e9837d27cf7a80f7e88557a67e0b4792628285f53ed0f4fac97bc187e436fac5ea0513d320d5560f 15deb30729eb3e465c88f11b57d0c8d36eb0f670c3b22d2f80ea6049eeb2c23b:6d697865642d6f726465722d302d312d38:49b0d4daf5493b98c7220f7b785fdf10f4befad3262e00f2cd6813c90d1319f6a7c6c0d69149f691d0c6b428642bb08d7046e0abff7e68e6b83547129f51080b
31f20adf0f25a04f6d0940d2eb6a0b7d4aa2f18c9571a6f7eb74bf059b0d7215::d9f1148f0b13b3e801455c65d8314e7103706166ac6844ad43ead64ee310cc9f04e345b79bca79e83fbe7511fb5d17b347e2a2a98c247a92ba81b4a182116b0f db3274482b52f4937b405c00496b0511a364c58d4798ceae171262803d465729:6d697865642d6f726465722d302d332d31:989e808156e71fb17c146080890b2726d0e9ba1ab29a0832b680bac5849c41e04e97cb8d756d0890b1c8d7eff77de4b1a0301404338874b8819c4bb5bf204a08
fb8ae86afa72f86ab074c3a51440df0d72c13c44cd1c4ae510681b419504974a::df0ea594369382b35dd6c26bb71a7984f0fda2890a19bbb69bbbaf62242ee74dd7f1bba3c0da7caa20ebf1337bcc2d39a2547e4e95e132a2daaf272439af8a05 d8214cf8d614c1b9a3770ee4a82f372c914f098f3c4dd2d07f159fb6114d3dc4:6d697865642d6f726465722d302d352d32:f31beed5c32641a1baca414ba1f6a39cd4e0da3fe95027d937a41df3d6a6e5a7f70d47674a0fb90b618e6465e7bd133f1615ae72eb790b05082342e12021180d
bc0df520f0da5fb092f6bf2d1495f482b55d0e736a8e5908148b40fa64f28dea::bef3aa8b7c0a70ef4b689bc839aff99c7cb5d62b3ec733079338400ec5deb0ccabaafcae9ecd7d8cff17c1094353e85ec9d201e41f308589a3141c23895c030d 12cd8bb7d4ad0b6c84bfa3ffb694faee5c9b3a72b8673151e8ed9d7fc2b9a8d6:6d697865642d6f726465722d302d372d33:71e7486ab6df0686580902797c785ffcfb2fe3b61d46c8e5da432e168e05d9c59ec91d092c7c8c635de89a97b37e383a4cec89d3c6015fb3fa7fbf43900dae04
c1b047f0106ff174487ba336a56d48127ed0563dcca139fd555cf113f609ac71::3c48db3cce8f2f154ddfe665a697de2f8dce6dd965eb0a18dbb95e90df01f2d595225ab03a2452216368b9f6f7590b72b804bb8d3258c4c9caa15922e3bff50a 280fa1145bb421c1586eeadfb0f96ba1a25673111eca768773dafedf9b4e5a38:6d697865642d6f726465722d312d322d38:5c56e4644b99902901a9666a72c52ab6b029d4e81b07bb84b875c39f8f911938db1068dfa06b293fdeadafa97613fe10b2684b85184f5fccc6503096c316ba00
66f35e3ae56c736132dde77ae1faaeb01ebfc1bd79c98d43737e945b0744aaed::5caa2cb4b66f9db52ca1dfa1a3068e36ba0fa66f3a5912d7ab9a55808edb6fe29be93e6714f72d9a0d83e736b88a4a74bd7237d739c85edbbfa99d5c518c7505 c243dfb46f771baa41247bdb387f07475c78b8b9bb99b1089be6fd371420ccc3:6d697865642d6f726465722d312d342d31:66250edaea83744886f3dfa139424148ced9e0646be033ab72b75d8413afbea453eefb6735dabe1491aff1f308bbd73060c669c3c3772ae2f94ab4f387642a02
2c4fb80fef900e8bb7845cc95a92b7ed812fa9c2335ec602aaa30eec09f6538e::fc91f328ca137afe81ff69d75118b89455b96d6fd6cb88a46b99fc68074175b1ac6be310033c348fe42f41cbef8c004774563c77ab781217c165d13fc273b202 c5f05eeba44bde3ea79115204f06945e5da98ceee13589788c25012064b1a5c7:6d697865642d6f726465722d312d362d34:cc93d04669be4a2b68dd7d82944563b4468fa1392ae97fa36fe388d89e3d81a59588aa307e357bd12635702d077014daf525afd7400acb78d0c9a2f9f506c60a
870ca1c51a938c9ecd2218851e05514fe1403e42863672bc8c816ba4f8bb5512::c28aa73d32d98a6f0f956392279cd13fc35d9d67ea54c99941eadea5d08ba760398f5845bbbb509102326b53ab93e33398b6c673331a194dd85173495e13ff0a 85e7bfc77e932799ae948a1abd8ea287c56dd48fb8b4221931e4f8652e1eea20:6d697865642d6f726465722d322d312d30:e85ba67b317ad0f48848892ce0a585d2d47ccd49e7895bf93629bf3e4723f92c3de51cdced1b12654fc834d3e675488e98f2628fa0a01b058f17dfb81603c300
349a3840d09eb68a97b06eae781f4fbece569c6ffd70c238ff8406ec82fb587d::1505ddb0ea2479d7751bdb60693727d448d1c22193cfe548ce6905f8c5da1a0c13a889c2a7d2b30c3b78015086972386d377060c9a97ea15d6dd8da04f8c7702 0cf1b0a8da530a0f0b30f5b130391652f249680e0f3f7c80284bdc5ab955cfa3:6d697865642d6f726465722d322d332d33:793423634e1945c284aa538008fa41767a46964acf14fddabc2ac7eeb3733b4a81b3075118fcaaf8499749a992df4949bc866de91ab0b1a98cae9459db2f710f
628c21a85bec28f1d0c0ea44b2c6e731f47a1b01be58d1028892f947351bfa61::f8410c87623213d696e74b9a23b30926fbf8036a931678db8155956440ac192e4ed451d782a41df339f56cd4e8482de55601eefd92301d55bb067e90bb5db009 68184038816cd866516b75e542715d783a922b70474bdde6ce1b079ad1e115df:6d697865642d6f726465722d322d352d38:a02a0c28d4735b1fa7803ce1e1f410828ffd07018b0b1f5255fe69381a04d788d575682aceb9efe1c12f158b920ef213bfbcc53cdbb36dbd81383ecd91b7dc03
b965c7bf2f614975684f915187e0b04131a96390028f3dc7007bf9137d04a782::358d21d481ef812343dffa2b55b1398ade7d630c64ff2a4f48c9a634f7ae9b9f99766d982121c3ea719b338e942d95557cf41e3385c269ba6f51aa31a4956e0a e10e4f5725acf5f0f4cf0a4ecfc6e9ad0db697f1f0c0837fd7b423a546aa305c:6d697865642d6f726465722d322d372d32:abce1d42c9c8da97d4ecebbbf58934b5d0f86a775a43c57fc0261b39be7a1ea1b0f208edcf4093ef5c61c9552bbcdd2946be36d1a1e7878d669a42bc523c5d0d
f2741795058d07954f8b3c5aebbf20f28d3ec3bb32e3b51aef97e4be6afb68b5:6d657373616765:854619fb2351b7a4f6ff982512e3be8c35bbb551991f42d241d44c7406dab4398188e758a19c325d24d683556dec79f7d72291a8e5c65f0ea440a95a28d4470d f2741795058d07954f8b3c5aebbf20f28d3ec3bb32e3b51aef97e4be6afb68b5:746f7273696f6e2d312d3134:e1427249d2d8f07b7ed4ef639de59e17c823e821ad0d0b1e693b826bdc4cf29e94a83d6d3f382dfe0a0c1f18b73d6a1b501bb9bcd1f7232cd60db05c8a9dc009
f2741795058d07954f8b3c5aebbf20f28d3ec3bb32e3b51aef97e4be6afb68b5::8dfc13f28ef98fc6a766f3bbd0c80cde4f9cafe4ba7687e7a993851f82338844a371f634c6f2e16292429426226090347e4d19c6ce60eb0e169fe9a00003d30b f2741795058d07954f8b3c5aebbf20f28d3ec3bb32e3b51aef97e4be6afb68b5:746f7273696f6e2d332d34:b149c4197787df8113491f36cb24dc5f11c1e80f9f51e1ae0031e674ea279f499df81717719f9c27b44611042cf20abb9bf0cbf0449a3b8040ea0fdaf1e93f01
f2741795058d07954f8b3c5aebbf20f28d3ec3bb32e3b51aef97e4be6afb68b5::7274931dbc8c3a18a739ff8f187bdb5e6b524320c6d3976b70ce7fc016449344cdfd9e0cc96ba9efe1bf71d8ef5339d9b70f8bceacfc66547e3b94d4e2deef06 f2741795058d07954f8b3c5aebbf20f28d3ec3bb32e3b51aef97e4be6afb68b5:746f7273696f6e2d352d3231:7e17e7cdfda11ab37b2bf09f724b0bc2c61bbbbe6516d261b291f44ac35238502071de037a3296bba04ee65258ae39b63407aba333342775a1d7b830b11c9a0a
f2741795058d07954f8b3c5aebbf20f28d3ec3bb32e3b51aef97e4be6afb68b5::42558ff4b1a47724c98fb3c15e1d64f68b49ab538b37c33f1c11d0fb44cc201d1b7557b725655fec353a5ae7a47d37e92ef62f9870ccd845298acb2e12246202 f2741795058d07954f8b3c5aebbf20f28d3ec3bb32e3b51aef97e4be6afb68b5:746f7273696f6e2d372d39:37dcc58c48d0bae5b932bcda52d52361abc2a5616bf77508a3978af9ca42964b9a481ff328c8b2263fdfd6e4a15cfa66908edb16891c9c05183cdfb87ea0fa0a
f2741795058d07954f8b3c5aebbf20f28d3ec3bb32e3b51aef97e4be6afb68b5:6d697865642d6f726465722d302d312d38:0ae8d293de2640c14c01f5a8c7c56d5a756128e90e436d3a2ffece7fd5830ba17181539db012fdf463ed03af9f531c663639fb86a9e2c3fee98690db160ae90a f2741795058d07954f8b3c5aebbf20f28d3ec3bb32e3b51aef97e4be6afb68b5::61c6d52a5a68f19f24ba14e5cf78fd8a7152ca7d3d40094d58852b2adef86e6959159edc65f0e997d058f1921fe7a042a70e0b4663008187a531ecd3e83a8604
f2741795058d07954f8b3c5aebbf20f28d3ec3bb32e3b51aef97e4be6afb68b5:6d697865642d6f726465722d302d332d31:ec00e7504ffa36aec4fb8e721b7f808ec6ca0cfc04a5017af6cdd48efc73d730c40e1874e3e43ff521d62142c8d5dfcbcc214ba2c47f7b5825f2956bd9f19505 f2741795058d07954f8b3c5aebbf20f28d3ec3bb32e3b51aef97e4be6afb68b5::4be9edab3535cc97587f84f2ed5881338755702cdc975a572e328352a5450dd56ff0fb42afb2cb9a1028eebb3ee0fba061789d4f7abaab06ca38ea332b1ed90c
f2741795058d07954f8b3c5aebbf20f28d3ec3bb32e3b51aef97e4be6afb68b5:6d697865642d6f726465722d302d352d32:fe7c8cfaefecc01cae674fb2fc92626d175752824d9756548dd601be73e4353072fd18da1e55e552d1becb2d3be3fe7bb60a2748fd648faa5f08a46d1b963004 f2741795058d07954f8b3c5aebbf20f28d3ec3bb32e3b51aef97e4be6afb68b5::a0a03118b7d9746f89b3d5a0deb5147c0f440e7d914ceb181232b972a099caefad8258c0fb0fef3e1da74d413d1da6c38a06f2a93abf3cec796ea701c1b1d601
f2741795058d07954f8b3c5aebbf20f28d3ec3bb32e3b51aef97e4be6afb68b5:6d697865642d6f726465722d302d372d33:944b48f67a3d51c002e3781990778b57bf71017639e0441de7ae467c55fabc26bef8cf69bfda88633828d56751cfd6c8c8180cec5efe057f97fc6c20b2a5290a 2bbc204b9088e455bedb8424c780f8b8a387474644664ef7641902c8ebdf333c::98b7602a3e45efb7d899687ee0ec2f81f7afe8056837a720e703b3e803cf1f8f3bbb3adeeaf502dd7222db467d04c0a8859a6a80f67c33a84674e2d0476a860e
2bbc204b9088e455bedb8424c780f8b8a387474644664ef7641902c8ebdf333c:6d697865642d6f726465722d312d322d38:c0f317d6b580cfd42ac199e94ce489706b6f33bb31c5300b5e13e97ca93a3e5b1268b95e1c103624704528f1c56d456bf957f7b627b4a4c33ff53a4ffe3ea007 2bbc204b9088e455bedb8424c780f8b8a387474644664ef7641902c8ebdf333c::920dc46731eabe1a17f4ecc0c494fdf61f75e25f11e04de75f632d574a5d51fc61d298f11ca8e5c3f9ccae708b5b2dedb525bf543cfa7b15a0fee46450544e0c
2bbc204b9088e455bedb8424c780f8b8a387474644664ef7641902c8ebdf333c:6d697865642d6f726465722d312d342d31:26eb6f36777f5d04275cc0e5743c8ab428799288c2df0d5b8700aaebbfc0c664ffa55f90637bc6817390c114526dadfd3bd8a49e1512ddaf0b1b975778f1ea0b 2bbc204b9088e455bedb8424c780f8b8a387474644664ef7641902c8ebdf333c::f107a692bf3ce4f10338f7b546bc16a194f625bf034e57ea9259b6102bfd9082c74224294c828a41ff069bac623f26b815cafe1b4af1bc0cf8297d0e39ea0505
2bbc204b9088e455bedb8424c780f8b8a387474644664ef7641902c8ebdf333c:6d697865642d6f726465722d312d362d34:4683fec91d18d841760debf390e7d41cd92ea386b9bb095a5e4629ea7a0f1c41c1daeb539b4a9373858d5f4b843022e91051dbd461b1359c20e2a0775a671300 2bbc204b9088e455bedb8424c780f8b8a387474644664ef7641902c8ebdf333c::390a6f169020d371c8a63ff2580fac5b24cccda3929ccf88d9481aa97d32be2fe410f91c0a22ce4a008e2191a3fc1d6ea2f26afb6d764328c478b40f1322a804
8b73de57a413d70e2f3f15bb4d3918ce0b85e4fe41a72efd776d06b8cae4059e:6d697865642d6f726465722d322d312d30:d637793ab7d172e2156000955e1fa77c3ba0641d9f6dd20362d208c8eb6d5de62d67eeebb72fe8fc50a77b5e7862dca0c5e40f1fde27a29e9a9c9fe81c545007 8b73de57a413d70e2f3f15bb4d3918ce0b85e4fe41a72efd776d06b8cae4059e::46d9381b0b3838aa7ee64fe8a1c7cfed680dc4c40e087417d5afe9bb38352ac06dfbfe9fac07dc83e62c61c1a75cfffee394644c5e3ff8431d3f41a119448b05
8b73de57a413d70e2f3f15bb4d3918ce0b85e4fe41a72efd776d06b8cae4059e:6d697865642d6f726465722d322d332d33:c12e8b07833d88c5c016117273fc60a9531c39ebf89de916839ae8789b535bbc6ebac6f1bc2f3523afa93142573d93643cb20a57f56a4c22dac587da32ddfd04 8b73de57a413d70e2f3f15bb4d3918ce0b85e4fe41a72efd776d06b8cae4059e::ea080c9adc37a7c93155883251286c8fd6dced33073582f6042c5a8cf02790f3b923a0a877b56c5dec0f79b7152f0192f74f3902281f165a4ccff2953d36590b
8b73de57a413d70e2f3f15bb4d3918ce0b85e4fe41a72efd776d06b8cae4059e:6d697865642d6f726465722d322d352d38:f6e379c50289cf1ac8c5c8caab924740c6bc07475104c9b714bda0288f7a91e986c33153568615a8d0f519d6a65b8821d2fcc7b1d8dc8d93fdef3f2142df100d 8b73de57a413d70e2f3f15bb4d3918ce0b85e4fe41a72efd776d06b8cae4059e::c275256bd5699eea59126cd9f5b22c540ebb873c80c046eb4dc7523bd2367a982283d5edbc2042101e67b803a9725e9f7b23f809172845e9ce670d511fab580f
8b73de57a413d70e2f3f15bb4d3918ce0b85e4fe41a72efd776d06b8cae4059e:6d697865642d6f726465722d322d372d32:845813c2ac916dc3977f05862e28fccb403d32f71fbcc817ae3ebe10d841c189dc8b663018aaa36438193f081ea7f57c904d32af78eb2fb20394d8eb640e6f06 d1e06adf4e05e248e1e52beca14b6be4da0af01b41645d2849b407ec22f41d47:af82:6291d657deec24024827e69c3abe01a30ce548a284743a445e3680d7db5ac3ac18ff9b538d16f290ae67f760984dc6594a7c15e9716ed28dc027beceea1ec40a
c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac03fa:8c93255d71dcab10e8f379c26200f3c7bd5f09d9bc3068d3ef4edeb4853022b6:c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac037a0000000000000000000000000000000000000000000000000000000000000000 c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac03fa:9bd9f44f4dcc75bd531b56b2cd280b0bb38fc1cd6d1230e14861d861de092e79:f7badec5b8abeaf699583992219b7b223f1df3fbbea919844e3f7c554a43dd43a5bb704786be79fc476f91d3f3f89b03984d8068dcf1bb7dfc6637b45450ac04
f7badec5b8abeaf699583992219b7b223f1df3fbbea919844e3f7c554a43dd43:aebf3f2601a0c8c5d39cc7d8911642f740b78168218da8471772b35f9d35b9ab:c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac03fa8c4bd45aecaca5b24fb97bc10ac27ac8751a7dfe1baff8b953ec9f5833ca260e cdb267ce40c5cd45306fa5d2f29731459387dbf9eb933b7bd5aed9a765b88d4d:9bd9f44f4dcc75bd531b56b2cd280b0bb38fc1cd6d1230e14861d861de092e79:9046a64750444938de19f227bb80485e92b83fdb4b6506c160484c016cc1852f87909e14428a7a1d62e9f22f3d3ad7802db02eb2e688b6c52fcd6648a98bd009
cdb267ce40c5cd45306fa5d2f29731459387dbf9eb933b7bd5aed9a765b88d4d:e47d62c63f830dc7a6851a0b1f33ae4bb2f507fb6cffec4011eaccd55b53f56c:160a1cb0dc9c0258cd0a7d23e94d8fa878bcb1925f2c64246b2dee1796bed5125ec6bc982a269b723e0668e540911a9a6a58921d6925e434ab10aa7940551a09 cdb267ce40c5cd45306fa5d2f29731459387dbf9eb933b7bd5aed9a765b88d4d:e47d62c63f830dc7a6851a0b1f33ae4bb2f507fb6cffec4011eaccd55b53f56c:21122a84e0b5fca4052f5b1235c80a537878b38f3142356b2c2384ebad4668b7e40bc836dac0f71076f9abe3a53f9c03c1ceeeddb658d0030494ace586687405
442aad9f089ad9e14647b1ef9099a1ff4798d78589e66f28eca69c11f582a623:85e241a07d148b41e47d62c63f830dc7a6851a0b1f33ae4bb2f507fb6cffec40:e96f66be976d82e60150baecff9906684aebb1ef181f67a7189ac78ea23b6c0e547f7690a0e2ddcd04d87dbc3490dc19b3b3052f7ff0538cb68afb369ba3a514 442aad9f089ad9e14647b1ef9099a1ff4798d78589e66f28eca69c11f582a623:85e241a07d148b41e47d62c63f830dc7a6851a0b1f33ae4bb2f507fb6cffec40:8ce5b96c8f26d0ab6c47958c9e68b937104cd36e13c33566acd2fe8d38aa19427e71f98a473474f2f13f06f97c20d58cc3f54b8bd0d272f42b695dd7e89a8c22
f7badec5b8abeaf699583992219b7b223f1df3fbbea919844e3f7c554a43dd43:9bedc267423725d473888631ebf45988bad3db83851ee85c85e241a07d148b41:ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff03be9678ac102edcd92b0210bb34d7428d12ffc5df5f37e359941266a4e35f0f f7badec5b8abeaf699583992219b7b223f1df3fbbea919844e3f7c554a43dd43:9bedc267423725d473888631ebf45988bad3db83851ee85c85e241a07d148b41:ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffca8c5b64cd208982aa38d4936621a4775aa233aa0505711d8fdcfdaa943d4908
ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff:e96b7021eb39c1a163b6da4e3093dcd3f21387da4cc4572be588fafae23c155b:a9d55260f765261eb9b84e106f665e00b867287a761990d7135963ee0a7d59dca5bb704786be79fc476f91d3f3f89b03984d8068dcf1bb7dfc6637b45450ac04 ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff:39a591f5321bbe07fd5a23dc2f39d025d74526615746727ceefd6e82ae65c06f:a9d55260f765261eb9b84e106f665e00b867287a761990d7135963ee0a7d59dca5bb704786be79fc476f91d3f3f89b03984d8068dcf1bb7dfc6637b45450ac04
c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac03fa:2a66241a42a9ee12994d8068dcf1bb7dfc6637b45450acd43711f637fa5080fc:c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac037a0000000000000000000000000000000000000000000000000000000000000000 c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac03fa:9bedc267423725d473888631ebf45988bad3db83851ee85c85e241a07d148b41:f7badec5b8abeaf699583992219b7b223f1df3fbbea919844e3f7c554a43dd43a5bb704786be79fc476f91d3f3f89b03984d8068dcf1bb7dfc6637b45450ac04
f7badec5b8abeaf699583992219b7b223f1df3fbbea919844e3f7c554a43dd43:9bedc267423725d473888631ebf45988bad3db83851ee85c85e241a07d148b41:c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac03fa182ef1a5b928da07fec769cc8a12db6bcf70dab3f3227fa315e9d5e3e01a3405 f7badec5b8abeaf699583992219b7b223f1df3fbbea919844e3f7c554a43dd43:fdaebc429f4a735932a160da1301080c13280eea8bc280d1b392c6b9e6ba3a5a:edffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f454d370c8d9fc323a41450f8d513eafeb5b0697390c1e505a0d4ddc71f566607
f7badec5b8abeaf699583992219b7b223f1df3fbbea919844e3f7c554a43dd43:84b698d39be126ff55fe45079e6c8bf64a0d7db6994560b4e96b7021eb39c1a1:edffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f084d5b99c2a9463d9c8bd5026916996984eeec87ddf1d3be329006ace1b37b09 ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f:e96b7021eb39c1a163b6da4e3093dcd3f21387da4cc4572be588fafae23c155b:a9d55260f765261eb9b84e106f665e00b867287a761990d7135963ee0a7d59dca5bb704786be79fc476f91d3f3f89b03984d8068dcf1bb7dfc6637b45450ac04
ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f:39a591f5321bbe07fd5a23dc2f39d025d74526615746727ceefd6e82ae65c06f:a9d55260f765261eb9b84e106f665e00b867287a761990d7135963ee0a7d59dca5bb704786be79fc476f91d3f3f89b03984d8068dcf1bb7dfc6637b45450ac04
`
    .trim()
    .split(/\s+/)
    .map((text, i) => {
      const triple = text.split(':');
      const name = i < 210 ? `Wycheproof ${i + 1}` : `Taming ${i - 210}`;
      return { name, key: at(triple, 0), msg: at(triple, 1), sig: at(triple, 2) };
    });
  if (cases.length !== 229) throw new Error('incomplete signature vectors');
  const local: { ed25519: { name: string; publicKey: string; message: string; signature: string }[] } =
    JSON.parse(readFileSync(resolve('contracts/vectors/signed.json'), 'utf8'));
  for (const { name, publicKey: key, message: msg, signature: sig } of local.ed25519)
    cases.push({ name, key, msg, sig });
  return cases;
}
