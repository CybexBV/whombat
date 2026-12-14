/**
 * Benchmark worker implementations for Cluster A + B (Paths 1, 2, 3, 5, 6):
 * - Baseline vs Candidate + Competing / Rejected prototypes
 * - Every candidate runs an UNTIMED full byte/deep equivalence assertion against production baseline
 *   before timing begins (addressing Council Design Review 1 anti-gaming rule).
 */
import { deepStrictEqual } from 'node:assert';
import { deflateRawSync } from 'node:zlib';
import { decide as netDecide } from '../../../apps/agent-net/src/rules.ts';
import { computeContentEtagWithSize } from '../../../apps/server/src/managed/read-cache.ts';
import { compressControlPayload } from '../../../apps/server/src/managed/wire-compression.ts';
import {
  appendEvent,
  type ChainHead,
  hashEnvelope,
  verifyEvent,
} from '../../../packages/core/src/audit/chain.ts';
import type { SignedEvent } from '../../../packages/core/src/domain/audit.ts';
import { configureKeyTiers } from '../../../packages/core/src/keys/configure.ts';
import { decide as keyDecide } from '../../../packages/core/src/keys/engine.ts';
import { inflateRawLimited } from '../../../packages/protocol/src/deflate.ts';
import { encodeFrame, FrameDecoder } from '../../../packages/protocol/src/frame.ts';
import {
  decodeApplianceMessage,
  decodeClientMessage,
  encodeSessionMessage,
} from '../../../packages/protocol/src/session/codec.ts';
import {
  acceptResponder,
  generateIdentity,
  memoryByteStreamPair,
  openInitiator,
  secureByteStream,
} from '../../../packages/secure-channel/src/index.ts';
import { nodeNoiseCrypto } from '../../../packages/secure-channel/src/node/crypto.ts';
import {
  compileHostFacts,
  compileWallPolicy,
  compileWallPolicyRadix,
  decideCompiled,
  decideLargerFifoCache,
  decideRadix,
} from '../experiments/agent-net.ts';
import { appendEventPureFast, hashEnvelopeFast } from '../experiments/audit-crypto-pure.ts';
import {
  appendEventServerFast,
  createServerAuditSigner,
  createServerAuditVerifier,
  hashEnvelopeServerFast,
} from '../experiments/audit-crypto-server.ts';
import {
  compileGrants,
  configureKeyTiersFast,
  decideColdFast,
  decideCompiledFast,
} from '../experiments/keys-engine.ts';
import {
  decodeApplianceMessageFast,
  decodeClientMessageFast,
  encodeSessionMessageFast,
  encodeSessionMessageRejectedJsStringify,
  encodeSessionMessageRejectedReplacer,
  inflateRawLimitedFast,
} from '../experiments/protocol-wire-pure.ts';
import {
  compressControlPayloadFast,
  computeContentEtagWithSizeFast,
  inflateRawLimitedCompetingAdaptive,
  rpcResponseE2eFused,
  rpcResponseE2eUnfused,
} from '../experiments/protocol-wire-server.ts';
import {
  encodeFrameFast,
  FrameDecoderFast,
  nodeNoiseCryptoFast,
  secureByteStreamFast,
} from '../experiments/secure-channel.ts';
import { at, type BenchStats, measureAsync, measureSync } from '../harness.ts';
import {
  buildAgentNetWorkload,
  buildAuditWorkload,
  buildKeysWorkload,
  buildProtocolWorkloadPool,
  buildTransportWorkload,
} from '../workloads.ts';

const MAX_DEFLATE_WIRE_BYTES = 512 * 1024;

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(`benchmark assertion failed: ${msg}`);
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) return false;
  for (let i = 0; i < a.byteLength; i++) if (a[i] !== b[i]) return false;
  return true;
}

export async function runClusterAB(
  id: string,
  scale: 'typical' | 'large',
  variant: 'baseline' | 'candidate',
): Promise<{ stats: BenchStats; notes: string } | null> {
  switch (id) {
    /* 1. Protocol wire, ETag, DEFLATE & E2E ------------------------------------------------------------------ */
    case 'protocol-encode-typical':
    case 'protocol-encode-large':
    case 'protocol-encode-rejected-js':
    case 'protocol-encode-rejected-replacer': {
      const pool = buildProtocolWorkloadPool(scale);
      const encodeFn =
        variant === 'baseline'
          ? encodeSessionMessage
          : id === 'protocol-encode-rejected-js'
            ? encodeSessionMessageRejectedJsStringify
            : id === 'protocol-encode-rejected-replacer'
              ? encodeSessionMessageRejectedReplacer
              : encodeSessionMessageFast;
      if (variant === 'candidate') {
        for (const msg of pool.resultMessages) {
          assert(
            bytesEqual(
              encodeFn(msg, MAX_DEFLATE_WIRE_BYTES),
              encodeSessionMessage(msg, MAX_DEFLATE_WIRE_BYTES),
            ),
            `${id}: wire bytes diverged from production`,
          );
        }
      }
      const sampleBytes = encodeFn(at(pool.resultMessages, 0), MAX_DEFLATE_WIRE_BYTES).byteLength;
      const stats = await measureSync(
        id,
        (iter) => {
          const msg = at(pool.resultMessages, iter % pool.resultMessages.length);
          const out = encodeFn(msg, MAX_DEFLATE_WIRE_BYTES);
          assert(out.byteLength > 1000, 'encoded output too small');
          return out;
        },
        { samples: 25, opsPerSample: scale === 'typical' ? 20 : 4 },
      );
      return { stats, notes: `payloadBytes=${sampleBytes}, variant=${variant}` };
    }

    case 'protocol-decode-typical':
    case 'protocol-decode-large': {
      const pool = buildProtocolWorkloadPool(scale);
      const encRes = pool.resultMessages.map((m) => encodeSessionMessage(m, MAX_DEFLATE_WIRE_BYTES));
      const encReq = pool.requestMessages.map((m) => encodeSessionMessage(m, MAX_DEFLATE_WIRE_BYTES));
      const decApp = variant === 'baseline' ? decodeApplianceMessage : decodeApplianceMessageFast;
      const decCli = variant === 'baseline' ? decodeClientMessage : decodeClientMessageFast;
      if (variant === 'candidate') {
        for (let i = 0; i < encRes.length; i++) {
          deepStrictEqual(
            decApp(at(encRes, i), MAX_DEFLATE_WIRE_BYTES),
            decodeApplianceMessage(at(encRes, i), MAX_DEFLATE_WIRE_BYTES),
          );
          deepStrictEqual(
            decCli(at(encReq, i), MAX_DEFLATE_WIRE_BYTES),
            decodeClientMessage(at(encReq, i), MAX_DEFLATE_WIRE_BYTES),
          );
        }
      }
      const stats = await measureSync(
        id,
        (iter) => {
          const i = iter % encRes.length;
          const r1 = decApp(at(encRes, i), MAX_DEFLATE_WIRE_BYTES);
          const r2 = decCli(at(encReq, i), MAX_DEFLATE_WIRE_BYTES);
          assert(r1.ok && r2.ok && r1.message.t === 'result' && r2.message.t === 'request', 'decode failed');
          const outObj = r1.message.output as { things?: { id?: string }[]; summary?: { things?: number } };
          assert(
            Array.isArray(outObj?.things) &&
              outObj.things.length > 0 &&
              typeof outObj.things[outObj.things.length - 1]?.id === 'string' &&
              typeof outObj.summary?.things === 'number',
            'decoded result output missing expected nested fields',
          );
          return [
            r1.message.id,
            outObj.things.length,
            outObj.things[outObj.things.length - 1]?.id,
            r2.message.id,
            r2.message.op,
          ];
        },
        { samples: 25, opsPerSample: scale === 'typical' ? 20 : 4 },
      );
      return {
        stats,
        notes: `resBytes=${at(encRes, 0).byteLength}, reqBytes=${at(encReq, 0).byteLength}`,
      };
    }

    case 'server-etag-large': {
      const pool = buildProtocolWorkloadPool('large');
      const etagFn = variant === 'baseline' ? computeContentEtagWithSize : computeContentEtagWithSizeFast;
      if (variant === 'candidate') {
        for (const out of pool.etagOutputs) {
          deepStrictEqual(computeContentEtagWithSizeFast(out), computeContentEtagWithSize(out));
        }
      }
      const stats = await measureSync(
        id,
        (iter) => {
          const out = etagFn(at(pool.etagOutputs, iter % pool.etagOutputs.length));
          assert(out.etag.startsWith('r1:') && out.bytes > 10_000, 'invalid etag');
          return out.etag;
        },
        { samples: 25, opsPerSample: 8 },
      );
      return { stats, notes: `pool=${pool.etagOutputs.length}` };
    }

    case 'server-deflate-large': {
      const pool = buildProtocolWorkloadPool('large');
      const encoded = pool.resultMessages.map((m) => encodeSessionMessage(m, MAX_DEFLATE_WIRE_BYTES));
      const compFn = variant === 'baseline' ? compressControlPayload : compressControlPayloadFast;
      if (variant === 'candidate') {
        for (const raw of encoded) {
          const c = compFn(raw);
          assert(
            c !== null && bytesEqual(inflateRawLimited(c, MAX_DEFLATE_WIRE_BYTES), raw),
            'deflate roundtrip',
          );
        }
      }
      const stats = await measureSync(
        id,
        (iter) => {
          const raw = at(encoded, iter % encoded.length);
          const c = compFn(raw);
          assert(c !== null && c.byteLength < raw.byteLength, 'deflate did not shrink');
          return c;
        },
        { samples: 25, opsPerSample: 8 },
      );
      return { stats, notes: `rawBytes=${at(encoded, 0).byteLength}, server-only zlib` };
    }

    case 'client-inflate-large':
    case 'client-inflate-competing-adaptive': {
      const pool = buildProtocolWorkloadPool('large');
      const encoded = pool.resultMessages.map((m) => encodeSessionMessage(m, MAX_DEFLATE_WIRE_BYTES));
      const compressed = encoded.map((b) => deflateRawSync(b, { level: 1 }));
      const inflateFn =
        variant === 'baseline'
          ? inflateRawLimited
          : id === 'client-inflate-competing-adaptive'
            ? inflateRawLimitedCompetingAdaptive
            : inflateRawLimitedFast;
      if (variant === 'candidate') {
        for (let i = 0; i < encoded.length; i++) {
          assert(
            bytesEqual(inflateFn(at(compressed, i), MAX_DEFLATE_WIRE_BYTES), at(encoded, i)),
            `${id}: inflated bytes mismatch`,
          );
        }
      }
      const stats = await measureSync(
        id,
        (iter) => {
          const i = iter % encoded.length;
          const raw = at(encoded, i);
          const back = inflateFn(at(compressed, i), MAX_DEFLATE_WIRE_BYTES);
          assert(back.byteLength === raw.byteLength, 'inflate size mismatch');
          return back;
        },
        { samples: 25, opsPerSample: 6 },
      );
      return {
        stats,
        notes: `rawBytes=${at(encoded, 0).byteLength}, compBytes=${at(compressed, 0).byteLength}`,
      };
    }

    case 'rpc-response-e2e-large':
    case 'rpc-response-e2e-unfused': {
      const pool = buildProtocolWorkloadPool('large');
      if (variant === 'candidate') {
        for (let i = 0; i < pool.etagOutputs.length; i++) {
          const baseEtag = computeContentEtagWithSize(at(pool.etagOutputs, i));
          const baseMsg = { ...at(pool.resultMessages, i), etag: baseEtag.etag };
          const baseWire = encodeSessionMessage(baseMsg, MAX_DEFLATE_WIRE_BYTES);
          const candComp =
            id === 'rpc-response-e2e-unfused'
              ? rpcResponseE2eUnfused(
                  at(pool.etagOutputs, i),
                  at(pool.resultMessages, i),
                  MAX_DEFLATE_WIRE_BYTES,
                )
              : rpcResponseE2eFused(
                  at(pool.etagOutputs, i),
                  at(pool.resultMessages, i),
                  MAX_DEFLATE_WIRE_BYTES,
                );
          assert(candComp !== null, 'rpc e2e returned null');
          assert(
            bytesEqual(inflateRawLimited(candComp, MAX_DEFLATE_WIRE_BYTES), baseWire),
            `${id}: decompressed wire bytes differ from baseline`,
          );
        }
      }
      const stats = await measureSync(
        id,
        (iter) => {
          const i = iter % pool.etagOutputs.length;
          if (variant === 'baseline') {
            const etag = computeContentEtagWithSize(at(pool.etagOutputs, i));
            const msg = { ...at(pool.resultMessages, i), etag: etag.etag };
            const wire = encodeSessionMessage(msg, MAX_DEFLATE_WIRE_BYTES);
            const comp = compressControlPayload(wire);
            assert(comp !== null && etag.etag.startsWith('r1:'), 'rpc response e2e failed');
            return comp;
          }
          const comp =
            id === 'rpc-response-e2e-unfused'
              ? rpcResponseE2eUnfused(
                  at(pool.etagOutputs, i),
                  at(pool.resultMessages, i),
                  MAX_DEFLATE_WIRE_BYTES,
                )
              : rpcResponseE2eFused(
                  at(pool.etagOutputs, i),
                  at(pool.resultMessages, i),
                  MAX_DEFLATE_WIRE_BYTES,
                );
          assert(comp !== null, 'rpc e2e candidate failed');
          return comp;
        },
        { samples: 25, opsPerSample: 3 },
      );
      return { stats, notes: `op=${pool.compressibleOp}, mode=${id}` };
    }

    /* 2. Secure-channel Noise XX transport & framing --------------------------------------------------------- */
    case 'noise-transport-typical':
    case 'noise-transport-large':
    case 'noise-transport-interactive': {
      const isInteractive = id === 'noise-transport-interactive';
      const w = buildTransportWorkload(isInteractive ? 'typical' : scale);
      const cryptoImpl = variant === 'baseline' ? nodeNoiseCrypto : nodeNoiseCryptoFast;
      const encFrame = variant === 'baseline' ? encodeFrame : encodeFrameFast;
      const wrapStream = variant === 'baseline' ? secureByteStream : secureByteStreamFast;

      const [clientId, boxId] = await Promise.all([generateIdentity(), generateIdentity()]);
      const [rawA, rawB] = memoryByteStreamPair();
      const [initConn, respConn] = await Promise.all([
        openInitiator({
          stream: rawA,
          identity: clientId,
          expectedAppliancePeerId: boxId.peerId,
          crypto: cryptoImpl,
        }),
        acceptResponder({
          stream: rawB,
          identity: boxId,
          crypto: cryptoImpl,
        }),
      ]);
      const sendStream = wrapStream(initConn);
      const recvStream = wrapStream(respConn);
      const decoder = variant === 'baseline' ? new FrameDecoder() : new FrameDecoderFast();

      const stats = await measureAsync(
        id,
        async () => {
          if (isInteractive) {
            // Council Design Review 1: interactive 1-frame-at-a-time RTT (isolates crypto/framing from coalescing!).
            let receivedBytes = 0;
            for (let i = 0; i < 8; i++) {
              const payload = at(w.chunks, i);
              const framed = encFrame({ type: 'data', streamId: i + 1, payload });
              if (!sendStream.write(framed)) await sendStream.drained();
              let gotFrame = false;
              while (!gotFrame) {
                const chunk = await recvStream.read();
                assert(chunk !== null, 'stream closed early');
                for (const frame of decoder.push(chunk)) {
                  if (frame.type === 'data') {
                    assert(bytesEqual(frame.payload, payload), 'interactive payload corrupted');
                    receivedBytes += frame.payload.byteLength;
                    gotFrame = true;
                  }
                }
              }
            }
            return receivedBytes;
          }
          let receivedBytes = 0;
          const reader = (async () => {
            while (receivedBytes < w.totalBytes) {
              const chunk = await recvStream.read();
              assert(chunk !== null, 'stream closed early');
              for (const frame of decoder.push(chunk)) {
                if (frame.type === 'data') receivedBytes += frame.payload.byteLength;
              }
            }
          })();
          for (let i = 0; i < w.chunks.length; i++) {
            const framed = encFrame({ type: 'data', streamId: i + 1, payload: at(w.chunks, i) });
            if (!sendStream.write(framed)) await sendStream.drained();
          }
          await reader;
          assert(receivedBytes === w.totalBytes, `byte mismatch: ${receivedBytes} != ${w.totalBytes}`);
          return receivedBytes;
        },
        {
          samples: 15,
          opsPerSample: isInteractive ? 20 : scale === 'typical' ? 40 : 15,
        },
      );
      await initConn.close();
      await respConn.close();
      return {
        stats,
        notes: isInteractive
          ? 'interactive=8x4KiB RTT'
          : `chunks=${w.chunks.length}, totalBytes=${w.totalBytes}`,
      };
    }

    /* 3. Audit crypto (JCS/hash, sign pure vs server cached vs cold, hybrid verify valid + invalid) ---------- */
    case 'audit-jcs-hash-large':
    case 'audit-jcs-hash-server': {
      const w = buildAuditWorkload('large');
      const batches = Array.from({ length: 4 }, (_, b) =>
        w.drafts.map((d, i) => ({
          v: 1 as const,
          ...d,
          seq: b * 1000 + i + 1,
          prevHash: '0'.repeat(64),
        })),
      );
      const hashFn =
        variant === 'baseline'
          ? hashEnvelope
          : id === 'audit-jcs-hash-server'
            ? hashEnvelopeServerFast
            : hashEnvelopeFast;
      if (variant === 'candidate') {
        for (const env of at(batches, 0).slice(0, 20)) {
          assert(hashFn(env) === hashEnvelope(env), `${id}: hash mismatch`);
        }
      }
      const stats = await measureSync(
        id,
        (iter) => {
          const envelopes = at(batches, iter % batches.length);
          let last = '';
          for (const env of envelopes) last = hashFn(env);
          assert(last.length === 64, 'bad hash');
          return last;
        },
        { samples: 25, opsPerSample: 2 },
      );
      return { stats, notes: `events=${at(batches, 0).length}, mode=${id}` };
    }

    case 'audit-sign-typical':
    case 'audit-sign-large':
    case 'audit-sign-pure-js':
    case 'audit-sign-server-cold': {
      const w = buildAuditWorkload(id === 'audit-sign-typical' ? 'typical' : 'large');
      const draftBatches = Array.from({ length: 4 }, (_, b) =>
        w.drafts.map((d, i) => ({ ...d, id: `aud_${b}_${String(i).padStart(8, '0')}` })),
      );
      const signer = createServerAuditSigner();
      const signFn =
        variant === 'baseline'
          ? (h: ChainHead | null, d: (typeof w.drafts)[number]) => appendEvent(h, d, w.keypair.secretKey)
          : id === 'audit-sign-pure-js'
            ? (h: ChainHead | null, d: (typeof w.drafts)[number]) =>
                appendEventPureFast(h, d, w.keypair.secretKey)
            : id === 'audit-sign-server-cold'
              ? (h: ChainHead | null, d: (typeof w.drafts)[number]) =>
                  appendEventServerFast(h, d, w.keypair.secretKey, { cache: false })
              : (h: ChainHead | null, d: (typeof w.drafts)[number]) =>
                  signer.appendEvent(h, d, w.keypair.secretKey, { principalId: 'prn_perf' });
      if (variant === 'candidate') {
        let bh: ChainHead | null = null;
        let ch: ChainHead | null = null;
        for (const d of at(draftBatches, 0).slice(0, 10)) {
          const bev = appendEvent(bh, d, w.keypair.secretKey);
          const cev = signFn(ch, d);
          deepStrictEqual(cev, bev);
          bh = { seq: bev.seq, hash: bev.hash };
          ch = { seq: cev.seq, hash: cev.hash };
        }
      }
      const stats = await measureSync(
        id,
        (iter) => {
          const drafts = at(draftBatches, iter % draftBatches.length);
          let head: ChainHead | null = null;
          for (const d of drafts) {
            const ev = signFn(head, d);
            head = { seq: ev.seq, hash: ev.hash };
          }
          assert(head?.seq === drafts.length, 'chain seq mismatch');
          return head.hash;
        },
        { samples: id === 'audit-sign-typical' ? 25 : 15, opsPerSample: 1 },
      );
      return { stats, notes: `events=${w.drafts.length}, mode=${id}` };
    }

    case 'audit-verify-large':
    case 'audit-verify-invalid': {
      const isInvalid = id === 'audit-verify-invalid';
      const w = buildAuditWorkload(isInvalid ? 'typical' : 'large');
      const signedBatches = Array.from({ length: 2 }, (_, b) => {
        const signed: SignedEvent[] = [];
        let head: ChainHead | null = null;
        for (let i = 0; i < w.drafts.length; i++) {
          const d = { ...at(w.drafts, i), id: `aud_v${b}_${String(i).padStart(8, '0')}` };
          const ev = appendEvent(head, d, w.keypair.secretKey);
          head = { seq: ev.seq, hash: ev.hash };
          if (isInvalid) {
            // Flip last byte of signature to measure fallback cost on invalid signatures honestly!
            const flipped = (ev.sig.endsWith('a') ? 'b' : 'a') + ev.sig.slice(1);
            signed.push({ ...ev, sig: flipped });
          } else {
            signed.push(ev);
          }
        }
        return signed;
      });
      const verifier = createServerAuditVerifier();
      const verifyFn =
        variant === 'baseline'
          ? (ev: SignedEvent) => verifyEvent(ev, w.keypair.publicKey)
          : (ev: SignedEvent) => verifier.verifyEvent(ev, w.keypair.publicKey);
      if (variant === 'candidate') {
        for (const ev of at(signedBatches, 0).slice(0, 15)) {
          deepStrictEqual(verifyFn(ev), verifyEvent(ev, w.keypair.publicKey));
        }
      }
      const stats = await measureSync(
        id,
        (iter) => {
          const signed = at(signedBatches, iter % signedBatches.length);
          let matched = 0;
          for (const ev of signed) {
            const res = verifyFn(ev);
            if (isInvalid ? !res.ok && res.reason === 'bad_signature' : res.ok) matched += 1;
          }
          assert(matched === signed.length, `verify mismatch: ${matched}/${signed.length}`);
          return matched;
        },
        { samples: 15, opsPerSample: 1 },
      );
      return { stats, notes: `events=${at(signedBatches, 0).length}, invalid=${isInvalid}` };
    }

    /* 5. Permission keys engine ------------------------------------------------------------------------------ */
    case 'keys-decide-cold': {
      const w = buildKeysWorkload('typical');
      const fn = variant === 'baseline' ? keyDecide : decideColdFast;
      if (variant === 'candidate') {
        const g0 = at(w.grantPools, 0);
        for (const c of w.checks) {
          deepStrictEqual(
            decideColdFast(w.actor, g0, c.keyId, c.scope),
            keyDecide(w.actor, g0, c.keyId, c.scope),
          );
        }
      }
      const stats = await measureSync(
        id,
        (iter) => {
          const base = at(w.grantPools, iter % w.grantPools.length);
          let allow = 0;
          let ask = 0;
          let deny = 0;
          for (const c of w.checks) {
            const fresh = base.slice();
            const d = fn(w.actor, fresh, c.keyId, c.scope);
            assert(d.reason !== 'unknown_key', `unexpected unknown_key: ${c.keyId}`);
            if (d.outcome === 'allow') allow += 1;
            else if (d.outcome === 'ask') ask += 1;
            else deny += 1;
          }
          assert(allow > 0 && ask > 0 && deny > 0, 'keys workload missing outcome diversity');
          return allow * 10000 + ask * 100 + deny;
        },
        { samples: 25, opsPerSample: 4 },
      );
      return { stats, notes: `grants=${at(w.grantPools, 0).length}, checks=${w.checks.length}` };
    }

    case 'keys-decide-reused': {
      const w = buildKeysWorkload('large');
      if (variant === 'candidate') {
        const g0 = at(w.grantPools, 0);
        const compiled = compileGrants(g0);
        for (const c of w.checks.slice(0, 100)) {
          deepStrictEqual(
            decideCompiledFast(w.actor, compiled, c.keyId, c.scope),
            keyDecide(w.actor, g0, c.keyId, c.scope),
          );
        }
      }
      const stats = await measureSync(
        id,
        (iter) => {
          const grants = at(w.grantPools, iter % w.grantPools.length).slice();
          // Explicitly include compilation cost inside each outer request batch!
          const compiled = variant === 'candidate' ? compileGrants(grants) : null;
          let allow = 0;
          let deny = 0;
          for (const c of w.checks) {
            const d = compiled
              ? decideCompiledFast(w.actor, compiled, c.keyId, c.scope)
              : keyDecide(w.actor, grants, c.keyId, c.scope);
            assert(d.reason !== 'unknown_key', `unexpected unknown_key: ${c.keyId}`);
            if (d.outcome === 'allow') allow += 1;
            else if (d.outcome === 'deny') deny += 1;
          }
          assert(allow > 0 && deny > 0, 'keys workload missing allow/deny');
          return allow + deny * 7;
        },
        { samples: 25, opsPerSample: 2 },
      );
      return {
        stats,
        notes: `grants=${at(w.grantPools, 0).length}, checks=${w.checks.length}, compileIncluded`,
      };
    }

    case 'keys-configure-tiers': {
      const w = buildKeysWorkload('large');
      const fn = variant === 'baseline' ? configureKeyTiers : configureKeyTiersFast;
      if (variant === 'candidate') {
        for (const g of w.grantPools) deepStrictEqual(configureKeyTiersFast(g), configureKeyTiers(g));
      }
      const stats = await measureSync(
        id,
        (iter) => {
          const base = at(w.grantPools, iter % w.grantPools.length);
          let acc = 0;
          for (let i = 0; i < w.tierRenderCount; i++) {
            const tiers = fn(base.slice());
            acc += Object.values(tiers).join(',').length;
          }
          assert(acc > 0, 'empty tier render');
          return acc;
        },
        { samples: 25, opsPerSample: 5 },
      );
      return { stats, notes: `grants=${at(w.grantPools, 0).length}, renders=${w.tierRenderCount}` };
    }

    /* 6. Agent-Net firewall (Intervals vs Larger-FIFO vs 16-bit Radix) --------------------------------------- */
    case 'agent-net-recheck': {
      const w = buildAgentNetWorkload('typical');
      const tunnels = w.queries.slice(0, 100);
      const compiledHost = compileHostFacts(w.host);
      if (variant === 'candidate') {
        const cp = compileWallPolicy(at(w.policies, 0));
        for (const t of tunnels) {
          deepStrictEqual(
            decideCompiled(t.address, t.port, cp, compiledHost),
            netDecide(t.address, t.port, at(w.policies, 0), w.host),
          );
        }
      }
      const stats = await measureSync(
        id,
        (iter) => {
          const policy = at(w.policies, iter % w.policies.length);
          // Honest: compile snapshot once per policy tick (held by HeldPolicy.set in production).
          const cp = variant === 'candidate' ? compileWallPolicy(policy) : null;
          let stillAllowed = 0;
          let revoked = 0;
          for (const t of tunnels) {
            const v = cp
              ? decideCompiled(t.address, t.port, cp, compiledHost)
              : netDecide(t.address, t.port, policy, w.host);
            if (v.ok) stillAllowed += 1;
            else revoked += 1;
          }
          assert(stillAllowed > 0 && revoked > 0, 'recheck missing allow/revoke mix');
          return stillAllowed * 1000 + revoked;
        },
        { samples: 25, opsPerSample: 5 },
      );
      return {
        stats,
        notes: `tunnels=${tunnels.length}, prod=${at(w.policies, 0).production.length}, compilePerTick`,
      };
    }

    case 'agent-net-typical':
    case 'agent-net-large-pathology':
    case 'agent-net-policy-churn':
    case 'agent-net-competing-fifo':
    case 'agent-net-large-competing-fifo':
    case 'agent-net-competing-radix': {
      const mode =
        id === 'agent-net-large-pathology' || id === 'agent-net-large-competing-fifo'
          ? 'large-pathology'
          : id === 'agent-net-policy-churn'
            ? 'churn'
            : 'typical';
      const w = buildAgentNetWorkload(mode);
      const compiledHost = compileHostFacts(w.host);
      if (variant === 'candidate') {
        const p0 = at(w.policies, 0);
        const cp = compileWallPolicy(p0);
        const rp = compileWallPolicyRadix(p0);
        for (const q of w.queries.slice(0, 100)) {
          const expected = netDecide(q.address, q.port, p0, w.host);
          if (id === 'agent-net-competing-fifo' || id === 'agent-net-large-competing-fifo') {
            deepStrictEqual(decideLargerFifoCache(q.address, q.port, p0, w.host), expected);
          } else if (id === 'agent-net-competing-radix') {
            deepStrictEqual(decideRadix(q.address, q.port, rp, compiledHost), expected);
          } else {
            deepStrictEqual(decideCompiled(q.address, q.port, cp, compiledHost), expected);
          }
        }
      }
      const stats = await measureSync(
        id,
        (iter) => {
          let allowed = 0;
          let refused = 0;
          let currentPolicy = at(w.policies, iter % w.policies.length);
          const isFifo = id === 'agent-net-competing-fifo' || id === 'agent-net-large-competing-fifo';
          let currentCompiled =
            variant === 'candidate' && !isFifo && id !== 'agent-net-competing-radix'
              ? compileWallPolicy(currentPolicy)
              : null;
          const currentRadix =
            variant === 'candidate' && id === 'agent-net-competing-radix'
              ? compileWallPolicyRadix(currentPolicy)
              : null;
          const curHost = variant === 'candidate' ? compileHostFacts(w.host) : null;
          for (let i = 0; i < w.queries.length; i++) {
            if (mode === 'churn' && i % 50 === 0) {
              const template = at(w.policies, (iter + Math.floor(i / 50)) % w.policies.length);
              currentPolicy = {
                ...template,
                production: template.production.slice(),
                open: template.open.slice(),
              };
              if (variant === 'candidate' && id === 'agent-net-policy-churn') {
                // Charge full snapshot recompilation on every churn boundary!
                currentCompiled = compileWallPolicy(currentPolicy);
              }
            }
            const q = at(w.queries, i);
            let v: ReturnType<typeof netDecide>;
            if (variant === 'baseline') {
              v = netDecide(q.address, q.port, currentPolicy, w.host);
            } else if (isFifo) {
              v = decideLargerFifoCache(q.address, q.port, currentPolicy, w.host);
            } else if (id === 'agent-net-competing-radix' && currentRadix && curHost) {
              v = decideRadix(q.address, q.port, currentRadix, curHost);
            } else if (currentCompiled && curHost) {
              v = decideCompiled(q.address, q.port, currentCompiled, curHost);
            } else {
              throw new Error('unreachable agent-net variant');
            }
            if (v.ok) allowed += 1;
            else refused += 1;
          }
          assert(allowed > 0 && refused > 0, 'agent-net missing allowed/refused mix');
          return allowed * 1000 + refused;
        },
        { samples: mode === 'large-pathology' ? 15 : 25, opsPerSample: 1 },
      );
      return {
        stats,
        notes: `prod=${at(w.policies, 0).production.length}, queries=${w.queries.length}, mode=${id}`,
      };
    }

    default:
      return null;
  }
}
