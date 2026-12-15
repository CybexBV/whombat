import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createDeflateRaw, deflateRawSync } from 'node:zlib';
import {
  appErrorCode,
  createOperationAllowlist,
  DiagnosticBundle,
  diagnosticBundleBytes,
  diagnosticBundleProblems,
  encodeFrame,
  type Frame,
  FrameDecoder,
  FrameError,
  inflateRawLimited,
  pairingFingerprint,
  parsePasskeyUserHandle,
  passkeyEnrollChallengeBase64url,
  passkeyRegisterChallengeBase64url,
  passkeyUserHandleBase64url,
  SESSION_MAX_DECOMPRESSED_CONTROL_BYTES,
  UnsupportedVersionDetails,
  utf8Decode,
  utf8Encode,
  whoMustUpdate,
} from '@whombat/protocol';
import {
  decodeApplianceMessage,
  decodeClientMessage,
  encodeSessionMessage,
  passkeyRemoteHelpChallengeBase64url,
  type SessionMessage,
} from '@whombat/protocol/session';
import { describe, expect, it, vi } from 'vitest';

vi.hoisted(async () => {
  const { z } = await import('zod');
  z.config({ jitless: true });
});

import { inflateRawLimitedServer } from '../../../apps/server/src/managed/wire-compression.ts';
import { decodeControl } from '../../../packages/client/src/session/control-decode.ts';
import { sha256Hex } from '../../../packages/core/src/audit/crypto.ts';
import { DeflateError } from '../../../packages/protocol/src/deflate.ts';
import {
  decodeApplianceMessageBaseline,
  decodeClientMessageBaseline,
  encodeSessionMessageBaseline,
  inflateRawLimitedBaseline,
  utf8DecodeBaseline,
} from '../baselines/03-protocol-codec-baseline.ts';

const load = (name: string) =>
  JSON.parse(readFileSync(new URL(`../../../contracts/vectors/${name}`, import.meta.url), 'utf8'));
const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');

describe('frame vectors', () => {
  const toJson = (f: Frame) =>
    f.type === 'control' || f.type === 'controlDeflate' || f.type === 'data'
      ? { type: f.type, streamId: f.streamId, payloadHex: hex(f.payload) }
      : f;
  it('decode and re-encode', () => {
    const { cases } = load('frames.json');
    for (const c of cases) {
      const decoder = new FrameDecoder();
      const bytes = Uint8Array.from(Buffer.from(c.hex, 'hex'));
      if (c.error) {
        let error: unknown;
        try {
          decoder.push(bytes);
        } catch (e) {
          error = e;
        }
        expect(error, c.name).toBeInstanceOf(FrameError);
        expect((error as FrameError).code, c.name).toBe(c.error);
        continue;
      }
      const frames = decoder.push(bytes);
      expect(frames.map(toJson), c.name).toEqual(c.frames);
      expect(decoder.pending, c.name).toBe(c.pending);
      if (c.pending === 0) expect(frames.map((f) => hex(encodeFrame(f))).join(''), c.name).toBe(c.hex);
    }
  });
});

describe('session vectors (forward compatibility)', () => {
  const v = load('session.json');

  it('strip unknown members, skip unknown types, reject invalid messages identically to baseline', () => {
    for (const c of v.messages) {
      const bytes = utf8Encode(JSON.stringify(c.json));
      const r = c.direction === 'client' ? decodeClientMessage(bytes) : decodeApplianceMessage(bytes);
      const base =
        c.direction === 'client' ? decodeClientMessageBaseline(bytes) : decodeApplianceMessageBaseline(bytes);
      expect(r, c.name).toEqual(base);
      expect(r.ok ? 'ok' : r.kind, c.name).toBe(c.expect);
      if (r.ok) expect(r.message, c.name).toEqual(c.output ?? c.json);
    }
  });

  it('diagnostic bundles: allowlisted fields only, hashed as canonical JSON', () => {
    for (const c of v.diagnosticBundles) {
      const parsed = DiagnosticBundle.safeParse(c.bundle);
      const valid = parsed.success && diagnosticBundleProblems(parsed.data).length === 0;
      expect(valid, c.name).toBe(c.valid);
      if (c.valid) expect(sha256Hex(diagnosticBundleBytes(c.bundle)), c.name).toBe(c.sha256);
    }
  });

  it('pairing fingerprints', () => {
    for (const c of v.pairingFingerprints) expect(pairingFingerprint(c.peerId)).toBe(c.fingerprint);
  });

  it('passkey user handles and challenges', () => {
    for (const c of v.passkeys.userHandles) {
      expect(passkeyUserHandleBase64url(c.appliance)).toBe(c.userHandle);
      expect(parsePasskeyUserHandle(c.userHandle)).toBe(c.appliance);
    }
    for (const c of v.passkeys.enroll) expect(passkeyEnrollChallengeBase64url(c)).toBe(c.challenge);
    for (const c of v.passkeys.register) expect(passkeyRegisterChallengeBase64url(c)).toBe(c.challenge);
    expect(v.passkeys.remoteHelp.length).toBeGreaterThan(1);
    for (const c of v.passkeys.remoteHelp) expect(passkeyRemoteHelpChallengeBase64url(c)).toBe(c.challenge);
    const challenges = v.passkeys.remoteHelp.map((c: { challenge: string }) => c.challenge);
    expect(new Set(challenges).size).toBe(challenges.length);
  });

  it('keep command inputs strict', () => {
    const allow = createOperationAllowlist();
    for (const c of v.inputs) {
      const spec = allow.get(c.op);
      expect(spec, c.op).toBeDefined();
      expect(spec?.input.safeParse(c.input).success, c.name).toBe(c.valid);
    }
  });
});

describe('session error vectors', () => {
  const v = load('session.json');

  it('carry application codes in details and version ranges', () => {
    for (const c of v.errors) {
      const bytes = utf8Encode(JSON.stringify(c.json));
      const r = decodeApplianceMessage(bytes);
      expect(r, c.name).toEqual(decodeApplianceMessageBaseline(bytes));
      expect(r.ok, c.name).toBe(true);
      if (!r.ok || r.message.t !== 'error') continue;
      if (c.appCode) expect(appErrorCode(r.message.details), c.name).toBe(c.appCode);
      if (c.mustUpdate)
        expect(
          whoMustUpdate(c.clientMajors, UnsupportedVersionDetails.parse(r.message.details)),
          c.name,
        ).toBe(c.mustUpdate);
    }
  });
});

it('checks secret operations and integrated codec parity against frozen baseline including BOM and large messages', () => {
  const v = load('session.json');
  const allow = createOperationAllowlist();
  expect(allow.ops.filter((k) => allow.get(k)?.secret).sort()).toEqual([...v.secretOps].sort());

  for (const c of v.messages) {
    const plain = utf8Encode(JSON.stringify(c.json));
    const bom = utf8Encode(`\ufeff${JSON.stringify(c.json)}`);
    expect(decodeClientMessage(plain)).toEqual(decodeClientMessageBaseline(plain));
    expect(decodeApplianceMessage(plain)).toEqual(decodeApplianceMessageBaseline(plain));
    expect(decodeApplianceMessage(bom)).toEqual(decodeApplianceMessageBaseline(bom));
    expect(decodeApplianceMessage(bom).ok).toBe(false);
    expect(decodeControl(bom)).toEqual(decodeControl(plain));
  }

  // Large (~58 KB) control message round-trip matches baseline byte-for-byte,
  // and an oversized (>64 KiB) message fails identically under the default cap
  // while round-tripping identically under the 512 KiB decompressed ceiling.
  const largeRows = Array.from({ length: 750 }, (_, i) => ({
    id: i,
    title: `row-${i}-€`,
    active: i % 2 === 0,
    labels: [i, null, 'example'],
  }));
  const largeResult = { t: 'result', id: 'req_0123456789abcdef', kind: 'ok', output: largeRows } as const;
  const encoded = encodeSessionMessage(largeResult as unknown as SessionMessage);
  expect(encoded.length).toBeGreaterThan(50_000);
  expect(encoded).toEqual(encodeSessionMessageBaseline(largeResult as unknown as SessionMessage));
  expect(decodeApplianceMessage(encoded)).toEqual(decodeApplianceMessageBaseline(encoded));

  const decompressedRows = Array.from({ length: 1200 }, (_, i) => ({
    id: i,
    title: `row-${i}-€`,
    active: i % 2 === 0,
    labels: [i, null, 'example'],
  }));
  const decompressedResult = {
    t: 'result',
    id: 'req_0123456789abcdef',
    kind: 'ok',
    output: decompressedRows,
  } as const;
  expect(() => encodeSessionMessage(decompressedResult as unknown as SessionMessage)).toThrow(
    /exceeds 65536/,
  );
  const wideEncoded = encodeSessionMessage(
    decompressedResult as unknown as SessionMessage,
    SESSION_MAX_DECOMPRESSED_CONTROL_BYTES,
  );
  expect(wideEncoded).toEqual(
    encodeSessionMessageBaseline(
      decompressedResult as unknown as SessionMessage,
      SESSION_MAX_DECOMPRESSED_CONTROL_BYTES,
    ),
  );
  expect(decodeApplianceMessage(wideEncoded, SESSION_MAX_DECOMPRESSED_CONTROL_BYTES)).toEqual(
    decodeApplianceMessageBaseline(wideEncoded, SESSION_MAX_DECOMPRESSED_CONTROL_BYTES),
  );
});

it('keeps strict UTF-8 offsets and encode/decode key semantics identical to baseline', () => {
  for (const invalid of [[255], [240, 144], [237, 160, 128], [192, 128], [226, 40, 161]]) {
    const b = Uint8Array.of(97, 98, ...invalid);
    let msg = '';
    try {
      utf8DecodeBaseline(b);
    } catch (e) {
      msg = (e as Error).message;
    }
    expect(msg).toBeTruthy();
    expect(() => utf8Decode(b)).toThrow(msg);
  }
  const obj = JSON.parse('{"__proto__":123,"prototype":4,"constructor":5}');
  const msg = { t: 'result', kind: 'ok', id: 'a'.repeat(16), output: [obj], unknown: 7 } as const;
  const bytes = encodeSessionMessage({ ...msg, output: [obj] } as unknown as SessionMessage);
  expect(bytes).toEqual(encodeSessionMessageBaseline({ ...msg, output: [obj] } as unknown as SessionMessage));
  expect(bytes).toEqual(utf8Encode(JSON.stringify(msg)));
  expect(decodeApplianceMessage(bytes)).toEqual(decodeApplianceMessageBaseline(bytes));
  // biome-ignore lint/suspicious/noSparseArray: explicitly testing sparse array parity
  const sparse = [1, , 2];
  for (const bad of [NaN, Infinity, undefined, new Date(), sparse, { [Symbol('key')]: 1 }]) {
    const input = { ...msg, output: { bad } } as unknown as SessionMessage;
    let baseMsg = '';
    try {
      encodeSessionMessageBaseline(input);
    } catch (e) {
      baseMsg = (e as Error).message;
    }
    expect(baseMsg).toBeTruthy();
    expect(() => encodeSessionMessage(input)).toThrow(baseMsg);
  }
});

it('stops at the output limit on a 100 MiB bomb and preserves exact equivalence across portable and server inflate', async () => {
  const compressor = createDeflateRaw();
  const pieces: Buffer[] = [];
  compressor.on('data', (b) => pieces.push(b));
  const chunk = Buffer.alloc(1024 * 1024);
  for (let i = 0; i < 100; i++) if (!compressor.write(chunk)) await once(compressor, 'drain');
  compressor.end();
  await once(compressor, 'end');
  const bomb = Buffer.concat(pieces);
  expect(bomb.length).toBeLessThan(110000);
  const valid = deflateRawSync(Buffer.from('example-stream '.repeat(120)));

  for (const fn of [inflateRawLimitedBaseline, inflateRawLimited, inflateRawLimitedServer]) {
    for (const [b, limit, code] of [
      [bomb, 524288, 'too_large'],
      [deflateRawSync(Buffer.alloc(17)), 16, 'too_large'],
      [valid, 0, 'too_large'],
      [valid, 1.5, 'too_large'],
      [valid.subarray(0, valid.length - 1), 8192, 'corrupt'],
      [Uint8Array.of(255), 16, 'corrupt'],
      [new Uint8Array(), 16, 'corrupt'],
    ] as const) {
      expect(() => fn(b, limit)).toThrow(expect.objectContaining({ name: DeflateError.name, code }));
    }
    for (const size of [0, 16, 65536, 524288]) {
      const data = Buffer.alloc(size, 'example');
      const limit = Math.max(1, size);
      const comp = deflateRawSync(data);
      expect(Buffer.from(fn(comp, limit)).equals(data)).toBe(true);
    }
  }
});
