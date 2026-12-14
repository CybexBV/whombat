import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createDeflateRaw, deflateRawSync, inflateRawSync } from 'node:zlib';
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
  pairingFingerprint,
  parsePasskeyUserHandle,
  passkeyEnrollChallengeBase64url,
  passkeyRegisterChallengeBase64url,
  passkeyUserHandleBase64url,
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

import { decodeControl } from '../../../packages/client/src/session/control-decode.ts';
import { sha256Hex } from '../../../packages/core/src/audit/crypto.ts';
import { DeflateError } from '../../../packages/protocol/src/deflate.ts';
import {
  adaptiveInflate,
  fastAppliance,
  fastClient,
  fastEncode,
  fastUtf8,
  nodeInflater,
} from '../prototypes/03-protocol-codec.ts';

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

  it('strip unknown members, skip unknown types, reject invalid messages', () => {
    for (const c of v.messages) {
      const bytes = utf8Encode(JSON.stringify(c.json));
      const r = c.direction === 'client' ? fastClient(bytes) : fastAppliance(bytes);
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
    // Remote help, each choice is its own challenge.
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
      const r = fastAppliance(utf8Encode(JSON.stringify(c.json)));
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

it('checks secret operations and client decoder parity including BOM', () => {
  const v = load('session.json');
  const allow = createOperationAllowlist();
  expect(allow.ops.filter((k) => allow.get(k)?.secret).sort()).toEqual([...v.secretOps].sort());

  for (const c of v.messages) {
    const plain = utf8Encode(JSON.stringify(c.json));
    const bom = utf8Encode(`\ufeff${JSON.stringify(c.json)}`);
    expect(fastClient(plain)).toEqual(decodeClientMessage(plain));
    expect(fastAppliance(plain)).toEqual(decodeApplianceMessage(plain));
    expect(fastAppliance(bom)).toEqual(decodeApplianceMessage(bom));
    expect(fastAppliance(bom).ok).toBe(false);
    expect(decodeControl(bom)).toEqual(decodeControl(plain));
  }
});
it('keeps strict offsets and encode/decode key semantics', () => {
  for (const invalid of [[255], [240, 144], [237, 160, 128], [192, 128], [226, 40, 161]]) {
    const b = Uint8Array.of(97, 98, ...invalid);
    let msg = '';
    try {
      utf8Decode(b);
    } catch (e) {
      msg = (e as Error).message;
    }
    expect(msg).toBeTruthy();
    expect(() => fastUtf8(b)).toThrow(msg);
  }
  const obj = JSON.parse('{"__proto__":123,"prototype":4,"constructor":5}');
  const msg = { t: 'result', kind: 'ok', id: 'a'.repeat(16), output: [obj], unknown: 7 } as const;
  const bytes = fastEncode({ ...msg, output: [obj] });
  expect(bytes).toEqual(utf8Encode(JSON.stringify(msg)));
  expect(fastAppliance(bytes)).toEqual(decodeApplianceMessage(bytes));
  for (const bad of [NaN, Infinity, undefined, new Date(), { [Symbol('key')]: 1 }]) {
    const input = { ...msg, output: { bad } } as unknown as SessionMessage;
    expect(() => encodeSessionMessage(input)).toThrow();
    expect(() => fastEncode(input)).toThrow();
  }
});
it('stops at the output limit even on a highly compressible 100 MiB stream', async () => {
  const compressor = createDeflateRaw();
  const pieces: Buffer[] = [];
  compressor.on('data', (b) => pieces.push(b));
  const chunk = Buffer.alloc(1024 * 1024);
  for (let i = 0; i < 100; i++) if (!compressor.write(chunk)) await once(compressor, 'drain');
  compressor.end();
  await once(compressor, 'end');
  const bomb = Buffer.concat(pieces);
  expect(bomb.length).toBeLessThan(110000);
  for (const fn of [adaptiveInflate, nodeInflater(inflateRawSync)]) {
    for (const [b, limit, code] of [
      [bomb, 524288, 'too_large'],
      [deflateRawSync(Buffer.alloc(17)), 16, 'too_large'],
      [Uint8Array.of(255), 16, 'corrupt'],
      [new Uint8Array(), 16, 'corrupt'],
    ] as const) {
      expect(() => fn(b, limit)).toThrow(expect.objectContaining({ name: DeflateError.name, code }));
    }
    for (const size of [16, 65536, 524288]) {
      const data = Buffer.alloc(size, 'example');
      expect(Buffer.from(fn(deflateRawSync(data), size)).equals(data)).toBe(true);
    }
  }
});
