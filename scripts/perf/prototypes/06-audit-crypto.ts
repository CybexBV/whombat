import * as crypto from 'node:crypto';
import { Worker } from 'node:worker_threads';
import { ED25519_TORSION_SUBGROUP } from '@noble/curves/ed25519.js';
import { canonicalJson } from '../../../packages/core/src/audit/canonical.ts';
import {
  type ChainFailure,
  type ChainHead,
  type ChainVerification,
  ENVELOPE_KEYS,
  type EventFailure,
  envelopeOf,
  type verifyChain,
  verifyLink,
} from '../../../packages/core/src/audit/chain.ts';
import {
  type EventEnvelope,
  GENESIS_HASH,
  type SignedEvent,
} from '../../../packages/core/src/domain/audit.ts';

const keys = [...ENVELOPE_KEYS].sort();
function render(input: unknown, fields?: readonly string[]): string {
  if (input === null) return 'null';
  if (typeof input === 'boolean' || (typeof input === 'number' && Number.isFinite(input)))
    return String(input);
  if (typeof input === 'string' && input.isWellFormed()) return JSON.stringify(input);
  if (Array.isArray(input)) {
    let text = '[';
    for (let i = 0; i < input.length; i++) text += (i ? ',' : '') + render(input[i]);
    return `${text}]`;
  }
  if (typeof input !== 'object' || ![null, Object.prototype].includes(Object.getPrototypeOf(input)))
    throw Error();
  const obj = input as Record<string, unknown>;
  let text = '{';
  for (const key of fields ?? Object.keys(obj).sort()) {
    const x = obj[key];
    if (x === undefined) continue;
    if (!key.isWellFormed()) throw Error();
    text += `${(text.length > 1 ? ',' : '') + JSON.stringify(key)}:${render(x)}`;
  }
  return `${text}}`;
}

export function fastCanonical(value: unknown) {
  try {
    return render(value);
  } catch {
    return canonicalJson(value);
  }
}
export function canonicalEnvelope(event: EventEnvelope) {
  try {
    return render(event, keys);
  } catch {
    return canonicalJson(envelopeOf(event));
  }
}
function hash(event: EventEnvelope) {
  return crypto.createHash('sha256').update(canonicalEnvelope(event)).digest('hex');
}

// Keep only the current benchmark signer's key and derived public key.
let signer: { seed: string; key: crypto.KeyObject; publicKey: string } | undefined;
export function signNative(event: EventEnvelope, seed: string): SignedEvent {
  if (signer?.seed !== seed) {
    if (!/^[0-9a-f]{64}$/.test(seed)) throw TypeError('invalid seed');
    const key = crypto.createPrivateKey({
      key: Buffer.from(`302e020100300506032b657004220420${seed}`, 'hex'),
      format: 'der',
      type: 'pkcs8',
    });
    signer = {
      seed,
      key,
      publicKey: crypto
        .createPublicKey(key)
        .export({ format: 'der', type: 'spki' })
        .subarray(-32)
        .toString('hex'),
    };
  }
  const clean = envelopeOf(event);
  const digest = hash(clean);
  return {
    ...clean,
    hash: digest,
    signer: signer.publicKey,
    sig: crypto.sign(null, Buffer.from(digest, 'hex'), signer.key).toString('hex'),
  };
}

// Self-contained so the exact same verifier runs in the bundled child and in
// each warm thread. OpenSSL checks the cofactorless equation, unlike Noble.
function verifier(api: typeof crypto, torsion: readonly string[]) {
  const reject = new Set(torsion);
  const cache = new Map<string, crypto.KeyObject | null>();
  const p = (1n << 255n) - 19n;
  const order = (1n << 252n) + 27742317777372353535851937790883648493n;
  function little(b: Uint8Array) {
    return BigInt(`0x${Buffer.from(b).reverse().toString('hex')}`);
  }
  function canonical(point: Uint8Array) {
    const n = little(point),
      y = n & ((1n << 255n) - 1n);
    return y < p && (n === y || (y !== 1n && y !== p - 1n));
  }
  function keyFor(pub: Buffer) {
    const hex = pub.toString('hex');
    const old = cache.get(hex);
    if (old !== undefined) return old;
    const key =
      reject.has(hex) || !canonical(pub)
        ? null
        : api.createPublicKey({
            key: Buffer.from(`302a300506032b6570032100${hex}`, 'hex'),
            format: 'der',
            type: 'spki',
          });
    if (cache.size >= 1024) cache.clear();
    cache.set(hex, key);
    return key;
  }
  return (sig: Buffer, message: Uint8Array, pub: Buffer) => {
    try {
      if (
        sig.length !== 64 ||
        pub.length !== 32 ||
        !canonical(sig.subarray(0, 32)) ||
        little(sig.subarray(32)) >= order
      )
        return false;
      const key = keyFor(pub);
      return key !== null && api.verify(null, message, key, sig);
    } catch {
      return false;
    }
  };
}
const verify = verifier(crypto, ED25519_TORSION_SUBGROUP);
const validHex = (sig: string, pub: string) => /^[0-9a-f]{128}$/.test(sig) && /^[0-9a-f]{64}$/.test(pub);
export function strictVerify(signature: string, message: Uint8Array, publicKey: string) {
  return (
    validHex(signature, publicKey) &&
    verify(Buffer.from(signature, 'hex'), message, Buffer.from(publicKey, 'hex'))
  );
}

const workerCode = `
const {parentPort,workerData}=require('node:worker_threads');
const verify=(${verifier.toString()})(require('node:crypto'),workerData);
parentPort.on('message', data=>{
 const b=Buffer.from(data);
 const result=new Uint8Array(b.length/128);
 for(let i=0;i<result.length;i++){
 const j=i*128;
 result[i]=Number(verify(b.subarray(j+32,j+96),b.subarray(j,j+32),b.subarray(j+96,j+128)));
 }
 parentPort.postMessage(result,[result.buffer]);
});
parentPort.postMessage('ready');
`;
class Lane {
  private worker = new Worker(workerCode, { eval: true, workerData: ED25519_TORSION_SUBGROUP });
  private pending: Array<{ resolve: (value: Uint8Array) => void; reject: (e: unknown) => void }> = [];
  private failure: unknown;
  readonly ready = new Promise<void>((resolve, reject) => {
    this.worker.on('message', (data) => {
      if (data === 'ready') resolve();
      else this.pending.shift()?.resolve(data);
    });
    this.worker.on('error', (e) => {
      this.failure = e;
      reject(e);
      for (const p of this.pending.splice(0)) p.reject(e);
    });
  });
  run(data: ArrayBuffer) {
    return new Promise<Uint8Array>((resolve, reject) => {
      if (this.failure) return reject(this.failure);
      this.pending.push({ resolve, reject });
      this.worker.postMessage(data, [data]);
    });
  }
  close() {
    return this.worker.terminate();
  }
}

export class VerifyPool {
  private readonly lanes = Array.from({ length: 4 }, () => new Lane());
  readonly ready = Promise.all(this.lanes.map((w) => w.ready));
  async batch(events: readonly SignedEvent[]) {
    // One contiguous transferable per shard. A transferable cannot belong to
    // multiple workers. The four together use exactly 128 bytes per row.
    const width = Math.ceil(events.length / this.lanes.length);
    const jobs = this.lanes.map((w, index) => {
      const start = index * width;
      const count = Math.max(0, Math.min(width, events.length - start));
      const data = new ArrayBuffer(count * 128);
      const buf = Buffer.from(data);
      for (let i = 0; i < count; i++) {
        const e = events[start + i] as SignedEvent;
        if (!validHex(e.sig, e.signer)) continue; // zero slot has a rejected torsion key
        buf.write(e.hash, i * 128, 32, 'hex');
        buf.write(e.sig, i * 128 + 32, 64, 'hex');
        buf.write(e.signer, i * 128 + 96, 32, 'hex');
      }
      return w.run(data);
    });
    return Buffer.concat(await Promise.all(jobs));
  }
  close() {
    return Promise.all(this.lanes.map((w) => w.close()));
  }
}

type Options = NonNullable<Parameters<typeof verifyChain>[1]>;
function prepare(events: readonly SignedEvent[], options: Options) {
  const burrow = options.burrowId ?? events[0]?.burrowId;
  let head: ChainHead | null = options.from ?? null;
  const checks: SignedEvent[] = [];
  const failures: ChainFailure[][] = [];
  const indices: number[] = [];
  for (const [i, e] of events.entries()) {
    const reasons: ChainFailure[] = [];
    failures.push(reasons);
    const fail = (reason: EventFailure) => reasons.push({ id: e.id, seq: e.seq, reason });
    const link = verifyLink(head, e);
    if (link) fail(link);
    if (burrow && burrow !== e.burrowId) fail('burrow_mismatch');
    const allowed = options.keysOf ? (options.keysOf(e.actorId) ?? []) : undefined;
    if (hash(e) !== e.hash) fail('hash_mismatch');
    else if (Array.isArray(allowed) && !allowed.length) fail('unknown_signer');
    else if (
      allowed !== undefined &&
      !(typeof allowed === 'string' ? allowed === e.signer : allowed.includes(e.signer))
    )
      fail('signer_mismatch');
    else {
      checks.push(e);
      indices.push(i);
    }
    head = { seq: e.seq, hash: e.hash };
  }
  return {
    checks,
    finish(results: Uint8Array): ChainVerification {
      if (results.length !== checks.length) throw Error('missing signature results');
      for (const [i, e] of checks.entries()) {
        if (!results[i])
          failures[indices[i] as number]?.push({ seq: e.seq, id: e.id, reason: 'bad_signature' });
      }
      const list = failures.flat();
      return { ok: list.length === 0, checked: events.length, head, failures: list };
    },
  };
}
export function verifyNative(events: readonly SignedEvent[], options: Options = {}) {
  const batch = prepare(events, options);
  return batch.finish(
    Uint8Array.from(batch.checks, (e) => Number(strictVerify(e.sig, Buffer.from(e.hash, 'hex'), e.signer))),
  );
}
export async function verifyParallel(
  pool: VerifyPool,
  events: readonly SignedEvent[],
  options: Options = {},
) {
  const batch = prepare(events, options);
  return batch.finish(await pool.batch(batch.checks));
}
export function makeChain(count: number, seed: string) {
  const events: SignedEvent[] = [];
  for (let seq = 1; seq <= count; seq++) {
    events.push(
      signNative(
        {
          v: 1,
          id: `evt_${seq.toString(16).padStart(12, '0')}`,
          burrowId: 'bur_example',
          actorId: 'prn_example',
          kind: 'Messages',
          type: 'message.posted',
          text: 'Example',
          where: 'Chat',
          createdAt: '2026-01-01T00:00:00Z',
          payload: { seq, items: ['example', null, true] },
          seq,
          prevHash: events.at(-1)?.hash ?? GENESIS_HASH,
        },
        seed,
      ),
    );
  }
  return events;
}
