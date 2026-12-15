import { createHash, createPublicKey, verify } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { ED25519_TORSION_SUBGROUP, ed25519 } from '@noble/curves/ed25519.js';
import { describe, expect, it } from 'vitest';
import {
  appendEventNative,
  clearNativeSignerCache,
  hashEnvelopeNative,
  signBytesNative,
  signEnvelopeNative,
} from '../../../apps/server/src/audit/sign.ts';
import { verifyDeviceRequest } from '../../../packages/control-contracts/src/device/envelope.ts';
import {
  DeviceRegistration,
  verifyRegistration,
} from '../../../packages/control-contracts/src/device/provisioning.ts';
import { CanonicalJsonError, canonicalJson } from '../../../packages/core/src/audit/canonical.ts';
import {
  canonicalEnvelope,
  envelopeOf,
  hashEnvelope,
  signEnvelope,
  verifyChain,
} from '../../../packages/core/src/audit/chain.ts';
import { hexToBytes, signBytes, verifyBytes } from '../../../packages/core/src/audit/crypto.ts';
import { peerIdFromEd25519PublicKey } from '../../../packages/protocol/src/bytes.ts';
import { verifyAssignment } from '../../../packages/release/src/assignment.ts';
import { tupleDigest } from '../../../packages/release/src/tuple.ts';
import {
  appendEventBaseline,
  canonicalJsonBaseline,
  hashEnvelopeBaseline,
  signEnvelopeBaseline,
} from '../baselines/06-audit-crypto-baseline.ts';
import {
  makeChain,
  strictVerify,
  VerifyPool,
  verifyNative,
  verifyParallel,
} from '../prototypes/06-audit-crypto.ts';

const load = (name: string) =>
  JSON.parse(readFileSync(new URL(`../../../contracts/vectors/${name}`, import.meta.url), 'utf8'));

describe('signed-document vectors', () => {
  const v = load('signed.json');

  it('device requests', () => {
    for (const c of v.deviceRequests.cases) {
      const r = verifyDeviceRequest(c.envelope, {
        audience: c.audience ?? v.deviceRequests.audience,
        now: c.now,
        publicKeyOf: (d) => v.deviceRequests.publicKeys[d],
        claimNonce: () => true,
      });
      expect(r.ok ? 'ok' : r.error, c.name).toBe(c.expect);
    }
  });

  it('registrations', () => {
    for (const c of v.registrations)
      expect(verifyRegistration(DeviceRegistration.parse(c.registration)), c.name).toBe(c.expect);
  });

  it('assignments', () => {
    for (const c of v.assignments.cases) {
      const r = verifyAssignment(c.doc, {
        keys: v.assignments.keys,
        env: c.env,
        device: c.device,
        now: c.now,
        lastSequence: c.lastSequence,
      });
      expect(r.ok ? 'ok' : r.error, c.name).toBe(c.expect);
    }
  });

  it('strict Ed25519', () => {
    for (const c of v.ed25519) {
      expect(verifyBytes(c.signature, hexToBytes(c.message), c.publicKey), c.name).toBe(c.expect);
      expect(strictVerify(c.signature, hexToBytes(c.message), c.publicKey), c.name).toBe(c.expect);
    }
  });

  it('PeerIds of Ed25519 keys', () => {
    for (const c of v.peerIds) expect(peerIdFromEd25519PublicKey(hexToBytes(c.publicKey))).toBe(c.peerId);
  });

  it('tuple digest and integrated canonical JSON', () => {
    expect(tupleDigest(v.tupleDigest.tuple)).toBe(v.tupleDigest.digest);
    for (const c of v.canonical) {
      expect(canonicalJson(c.value)).toBe(c.canonical);
      expect(canonicalJson(c.value)).toBe(canonicalJsonBaseline(c.value));
    }
  });
});

const order = (1n << 252n) + 27742317777372353535851937790883648493n;
const le = (n: bigint) => Buffer.from(n.toString(16).padStart(64, '0'), 'hex').reverse().toString('hex');
const little = (bytes: Buffer) => BigInt(`0x${bytes.reverse().toString('hex')}`);
const seed = 'ab'.repeat(32);

it('matches frozen baseline JCS ordering, omitted fields, large payloads, and exact rejection paths', () => {
  const large = {
    rows: Array.from({ length: 400 }, (_, i) => ({
      z: i,
      a: `row-${i}-€`,
      flags: [true, false, null, -0],
      optional: i % 2 === 0 ? undefined : 'kept',
    })),
    summary: { count: 400 },
  };
  for (const value of [
    { 10: 1, 2: 2, '\u{10000}': 3, '\ue000': 4, z: undefined, n: -0 },
    [true, 0.5],
    Object.create(null),
    { only: 1 },
    { b: 1, a: 2 },
    large,
  ]) {
    expect(canonicalJson(value)).toEqual(canonicalJsonBaseline(value));
  }
  for (const value of [
    new Array(1).concat(1),
    ['\ud800'],
    { '\udfff': false },
    { nested: { bad: Number.NaN } },
    new Date(),
    new Map(),
    Infinity,
    NaN,
    1n,
  ]) {
    let baseErr: Error | undefined;
    try {
      canonicalJsonBaseline(value);
    } catch (e) {
      baseErr = e as Error;
    }
    expect(baseErr).toBeInstanceOf(CanonicalJsonError);
    expect(() => canonicalJson(value)).toThrow(baseErr?.message);
  }
});

it('integrated server signing matches frozen baseline byte-for-byte including large payloads and rotation', () => {
  clearNativeSignerCache();
  const baseEvent = makeChain(1, seed)[0];
  if (!baseEvent) throw Error();
  const env = envelopeOf(baseEvent);
  const largeEnv = {
    ...env,
    payload: {
      items: Array.from({ length: 400 }, (_, i) => ({ k: i, v: `entry-${i}`, ok: i % 2 === 0 })),
    },
  };

  for (const target of [env, largeEnv]) {
    const baseline = signEnvelopeBaseline(target, seed);
    const core = signEnvelope(target, seed);
    const native = signEnvelopeNative(target, seed);
    expect(canonicalEnvelope(target)).toBe(canonicalJsonBaseline(envelopeOf(target)));
    expect(hashEnvelope(target)).toBe(hashEnvelopeBaseline(target));
    expect(hashEnvelopeNative(target).toString('hex')).toBe(baseline.hash);
    expect(core).toEqual(baseline);
    expect(native).toEqual(baseline);
    expect(verifyChain([native]).ok).toBe(true);
  }

  // Rotation and multi-signer parity with appendEventBaseline.
  const otherSeed = 'cd'.repeat(32);
  const e1 = appendEventNative(
    null,
    {
      id: 'evt_000000000001',
      burrowId: 'bur_example',
      actorId: 'prn_one',
      type: 'message.posted',
      kind: 'Messages',
      text: 'One',
      where: 'Chat',
      payload: { a: 1 },
      createdAt: '2026-01-01T00:00:00Z',
    },
    seed,
  );
  const e1Base = appendEventBaseline(
    null,
    {
      id: 'evt_000000000001',
      burrowId: 'bur_example',
      actorId: 'prn_one',
      type: 'message.posted',
      kind: 'Messages',
      text: 'One',
      where: 'Chat',
      payload: { a: 1 },
      createdAt: '2026-01-01T00:00:00Z',
    },
    seed,
  );
  expect(e1).toEqual(e1Base);
  expect(signBytesNative(hexToBytes(e1.hash), otherSeed)).toBe(signBytes(hexToBytes(e1.hash), otherSeed));
});

it('rejects invalid key and scalar encodings', () => {
  const e = makeChain(1, seed)[0];
  if (!e) throw Error();
  const msg = hexToBytes(e.hash);
  expect(signEnvelopeNative(e, seed)).toEqual(signEnvelopeBaseline(e, seed));
  expect(verifyBytes(e.sig, msg, e.signer)).toBe(true);
  expect(strictVerify(e.sig, msg, e.signer)).toBe(true);
  for (const bad of [
    ...ED25519_TORSION_SUBGROUP,
    le(1n + (1n << 255n)),
    le((1n << 256n) - 20n),
    le((1n << 255n) - 19n),
  ]) {
    expect(strictVerify(e.sig, msg, bad)).toBe(false);
  }
  for (const bad of [le(1n + (1n << 255n)), le((1n << 256n) - 20n), le((1n << 255n) - 19n)])
    expect(strictVerify(bad + e.sig.slice(64), msg, e.signer)).toBe(false);
  expect(strictVerify(e.sig.toUpperCase(), msg, e.signer)).toBe(false);
  expect(strictVerify(e.sig, msg, e.signer.toUpperCase())).toBe(false);
  const s = little(Buffer.from(e.sig.slice(64), 'hex'));
  for (const n of [order, s + order])
    expect(strictVerify(e.sig.slice(0, 64) + le(n), msg, e.signer)).toBe(false);
});

it('keeps production cofactored verification unchanged while experimental probe stays cofactorless', () => {
  const { BASE, ZERO } = ed25519.Point;
  const torsion = ed25519.Point.fromHex(ED25519_TORSION_SUBGROUP[4] as string);
  const msg = Buffer.from('example');
  for (const [R, mixed, diverges] of [
    [ZERO, true, true],
    [BASE, true, true],
    [torsion, false, true],
    [ZERO, false, false],
  ] as const) {
    for (let a = 1n; ; a++) {
      const A = BASE.multiply(a).add(mixed ? torsion : ZERO);
      const k =
        little(createHash('sha512').update(R.toBytes()).update(A.toBytes()).update(msg).digest()) % order;
      if (mixed && !(k & 1n)) continue;
      const sig = R.toHex() + le(((R === BASE ? 1n : 0n) + k * a) % order);
      // Production verifyBytes remains unchanged (Noble cofactored verification).
      expect(verifyBytes(sig, msg, A.toHex())).toBe(true);
      const key = createPublicKey({
        key: Buffer.from(`302a300506032b6570032100${A.toHex()}`, 'hex'),
        type: 'spki',
        format: 'der',
      });
      const native = verify(null, msg, key, Buffer.from(sig, 'hex'));
      if (diverges) expect(native).toBe(false);
      expect(strictVerify(sig, msg, A.toHex())).toBe(native);
      break;
    }
  }
});

it('reports failures in event order including simultaneous faults and shard boundaries', async () => {
  const events = makeChain(17, seed);
  const pool = new VerifyPool();
  try {
    await pool.ready;
    expect(await verifyParallel(pool, events)).toEqual(verifyChain(events));
    const rows = events.map((e, i) => {
      switch (i) {
        case 0:
          return { ...e, seq: 7, burrowId: 'bur_other', hash: 'a'.repeat(64) };
        case 3:
          return { ...e, prevHash: '1'.repeat(64) };
        case 5:
          return { ...e, sig: e.sig.toUpperCase() };
        case 7:
          return signEnvelopeNative({ ...e, actorId: 'prn_other' }, seed);
        case 10:
          return signEnvelopeNative({ ...e, actorId: 'prn_unknown' }, seed);
        case 16:
          return { ...e, sig: '0'.repeat(128) };
        default:
          return e;
      }
    });
    const options = {
      burrowId: 'bur_example',
      keysOf: (actor: string) =>
        actor === 'prn_unknown' ? undefined : actor === 'prn_other' ? '0'.repeat(64) : events[0]?.signer,
    };
    const expected = verifyChain(rows, options);
    expect(new Set(expected.failures.map((f) => f.reason)).size).toBe(7);
    expect(verifyNative(rows, options)).toEqual(expected);
    expect(await verifyParallel(pool, rows, options)).toEqual(expected);
  } finally {
    await pool.close();
  }
});
