/**
 * Isolated single-benchmark worker bundled with esbuild (matching production options, no `keepNames`)
 * and executed in a fresh `node --expose-gc` process by `scripts/perf/runner.ts`.
 *
 * Every benchmark runs strictly atomic workloads with:
 * - Rotating pools of distinct inputs (blocks identity/string memoization cheats)
 * - Explicit assertions that intended work actually ran (no silent failures/no-ops)
 * - Fixed `opsPerSample` shared identically between baseline and candidate
 * - Time-based warmup (>= 300ms) + GC/heap tracking + content-sensitive FNV-1a sink
 */
import { appendFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { deflateRawSync } from 'node:zlib';
import { decide as netDecide } from '../../apps/agent-net/src/rules.ts';
import { listThreadsIn } from '../../apps/server/src/chats/read.ts';
import { localizeTree } from '../../apps/server/src/i18n/phrases.ts';
import { SessionEventLog } from '../../apps/server/src/managed/events.ts';
import { computeContentEtagWithSize } from '../../apps/server/src/managed/read-cache.ts';
import { compressControlPayload } from '../../apps/server/src/managed/wire-compression.ts';
import { inboxRows } from '../../packages/client/src/chat/inbox.ts';
import { mapMessagesIn, mergeLogLines } from '../../packages/client/src/query/reducers.ts';
import {
  appendEvent,
  type ChainHead,
  hashEnvelope,
  verifyEvent,
} from '../../packages/core/src/audit/chain.ts';
import type { SignedEvent } from '../../packages/core/src/domain/audit.ts';
import { threadPreview } from '../../packages/core/src/domain/conversation.ts';
import { configureKeyTiers } from '../../packages/core/src/keys/configure.ts';
import { decide as keyDecide } from '../../packages/core/src/keys/engine.ts';
import { foldLead } from '../../packages/core/src/text/fold.ts';
import { parseMessage } from '../../packages/core/src/text/markdown.ts';
import { redactSummarySecrets } from '../../packages/digger/src/compress/prompt.ts';
import { estimateRequestTokens } from '../../packages/digger/src/compress/tokens.ts';
import { createSessionSearchTool } from '../../packages/digger/src/tools/session-search.ts';
import { createJsonlDiggerSessionReader } from '../../packages/digger/src/tools/session-search-stores.ts';
import { inflateRawLimited } from '../../packages/protocol/src/deflate.ts';
import { encodeFrame, FrameDecoder } from '../../packages/protocol/src/frame.ts';
import {
  decodeApplianceMessage,
  decodeClientMessage,
  encodeSessionMessage,
} from '../../packages/protocol/src/session/codec.ts';
import {
  acceptResponder,
  generateIdentity,
  memoryByteStreamPair,
  openInitiator,
  secureByteStream,
} from '../../packages/secure-channel/src/index.ts';
import { nodeNoiseCrypto } from '../../packages/secure-channel/src/node/crypto.ts';
import { at, type BenchStats, measureAsync, measureSync } from './harness.ts';
import { createPgPerfContext, homeOverview, sendMessage } from './pg-workloads.ts';
import {
  buildAgentNetWorkload,
  buildAuditWorkload,
  buildClientReducersWorkload,
  buildDiggerRedactWorkload,
  buildDiggerSearchWorkload,
  buildDiggerTokenWorkload,
  buildDutchHomeTreePool,
  buildKeysWorkload,
  buildMarkdownWorkload,
  buildProtocolWorkloadPool,
  buildTransportWorkload,
} from './workloads.ts';

export type VariantName = 'baseline' | 'candidate';

export interface BenchmarkSpec {
  id: string;
  pathGroup: string;
  label: string;
  targetRuntime: 'node-server' | 'pure-js-cross-runtime' | 'node-agent-net' | 'node-digger' | 'node-postgres';
  scale: 'typical' | 'large';
  notes?: string;
}

export interface WorkerResult {
  spec: BenchmarkSpec;
  variant: VariantName;
  stats: BenchStats;
  notes: string;
}

const MAX_DEFLATE_WIRE_BYTES = 512 * 1024;

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(`benchmark assertion failed: ${msg}`);
}

export const BENCHMARK_SPECS: readonly BenchmarkSpec[] = [
  // Path 1: Protocol wire codec, ETag, DEFLATE & cross-layer RPC response pipeline
  {
    id: 'protocol-encode-typical',
    pathGroup: 'protocol-wire',
    label: 'RPC encodeSessionMessage (typical)',
    targetRuntime: 'pure-js-cross-runtime',
    scale: 'typical',
  },
  {
    id: 'protocol-encode-large',
    pathGroup: 'protocol-wire',
    label: 'RPC encodeSessionMessage (large)',
    targetRuntime: 'pure-js-cross-runtime',
    scale: 'large',
  },
  {
    id: 'protocol-decode-typical',
    pathGroup: 'protocol-wire',
    label: 'RPC decode client+appliance (typical)',
    targetRuntime: 'pure-js-cross-runtime',
    scale: 'typical',
  },
  {
    id: 'protocol-decode-large',
    pathGroup: 'protocol-wire',
    label: 'RPC decode client+appliance (large)',
    targetRuntime: 'pure-js-cross-runtime',
    scale: 'large',
  },
  {
    id: 'server-etag-large',
    pathGroup: 'protocol-wire',
    label: 'Server computeContentEtagWithSize (large)',
    targetRuntime: 'node-server',
    scale: 'large',
  },
  {
    id: 'server-deflate-large',
    pathGroup: 'protocol-wire',
    label: 'Server compressControlPayload (large)',
    targetRuntime: 'node-server',
    scale: 'large',
  },
  {
    id: 'client-inflate-large',
    pathGroup: 'protocol-wire',
    label: 'Client inflateRawLimited (large, pure JS)',
    targetRuntime: 'pure-js-cross-runtime',
    scale: 'large',
  },
  {
    id: 'rpc-response-e2e-large',
    pathGroup: 'protocol-wire',
    label: 'Cross-layer server RPC response (ETag + encode + compress)',
    targetRuntime: 'node-server',
    scale: 'large',
  },

  // Path 2: Secure-channel Noise XX transport & framing
  {
    id: 'noise-transport-typical',
    pathGroup: 'secure-channel-transport',
    label: 'Noise XX + framing transport (32×4 KiB)',
    targetRuntime: 'node-server',
    scale: 'typical',
  },
  {
    id: 'noise-transport-large',
    pathGroup: 'secure-channel-transport',
    label: 'Noise XX + framing bulk stream (24×48 KiB)',
    targetRuntime: 'node-server',
    scale: 'large',
  },

  // Path 3: Audit crypto (split JCS/hash, sign, verify)
  {
    id: 'audit-jcs-hash-large',
    pathGroup: 'audit-crypto',
    label: 'Audit RFC 8785 JCS + SHA-256 (250 events)',
    targetRuntime: 'pure-js-cross-runtime',
    scale: 'large',
  },
  {
    id: 'audit-sign-typical',
    pathGroup: 'audit-crypto',
    label: 'Audit chained Ed25519 sign (40 events)',
    targetRuntime: 'node-server',
    scale: 'typical',
  },
  {
    id: 'audit-sign-large',
    pathGroup: 'audit-crypto',
    label: 'Audit chained Ed25519 sign (250 events)',
    targetRuntime: 'node-server',
    scale: 'large',
  },
  {
    id: 'audit-verify-large',
    pathGroup: 'audit-crypto',
    label: 'Audit strict RFC 8032 verify (250 events)',
    targetRuntime: 'node-server',
    scale: 'large',
  },

  // Path 4: Realtime ring retention, eviction, fanout, replay & GDPR erasure (16 MiB production cap)
  {
    id: 'realtime-ring-typical',
    pathGroup: 'realtime-ring',
    label: 'SessionEventLog 16 MiB ring burst + fanout (5 subs)',
    targetRuntime: 'node-server',
    scale: 'typical',
  },
  {
    id: 'realtime-ring-large',
    pathGroup: 'realtime-ring',
    label: 'SessionEventLog 16 MiB ring burst + fanout + replay + erase (20 subs)',
    targetRuntime: 'node-server',
    scale: 'large',
  },

  // Path 5: Permission keys engine (real KEY_IDS + branch globs, split cold/reused/tiers)
  {
    id: 'keys-decide-cold',
    pathGroup: 'keys-engine',
    label: 'Keys decide() cold fresh grants + globs (500 checks)',
    targetRuntime: 'pure-js-cross-runtime',
    scale: 'typical',
  },
  {
    id: 'keys-decide-reused',
    pathGroup: 'keys-engine',
    label: 'Keys decide() reused policy + globs (4000 checks)',
    targetRuntime: 'pure-js-cross-runtime',
    scale: 'large',
  },
  {
    id: 'keys-configure-tiers',
    pathGroup: 'keys-engine',
    label: 'Keys configureKeyTiers() (40 renders)',
    targetRuntime: 'pure-js-cross-runtime',
    scale: 'large',
  },

  // Path 6: Agent-Net CIDR policy wall (typical honest, large cache-thrash pathology, and policy churn)
  {
    id: 'agent-net-typical',
    pathGroup: 'agent-net-policy',
    label: 'Agent-Net decide() 500 prod CIDRs (honest baseline)',
    targetRuntime: 'node-agent-net',
    scale: 'typical',
  },
  {
    id: 'agent-net-large-pathology',
    pathGroup: 'agent-net-policy',
    label: 'Agent-Net decide() 3200 prod CIDRs (cache-thrash pathology)',
    targetRuntime: 'node-agent-net',
    scale: 'large',
  },
  {
    id: 'agent-net-recheck',
    pathGroup: 'agent-net-policy',
    label: 'Agent-Net 1 Hz recheck across 100 open tunnels (500 prod CIDRs)',
    targetRuntime: 'node-agent-net',
    scale: 'typical',
  },
  {
    id: 'agent-net-policy-churn',
    pathGroup: 'agent-net-policy',
    label: 'Agent-Net decide() with dynamic policy/opening churn',
    targetRuntime: 'node-agent-net',
    scale: 'large',
  },

  // Path 7: Markdown parsing & folding (split typical parse, typical fold+preview, adversarial stress)
  {
    id: 'markdown-parse-typical',
    pathGroup: 'markdown-fold',
    label: 'Markdown parseMessage() realistic pool',
    targetRuntime: 'pure-js-cross-runtime',
    scale: 'typical',
  },
  {
    id: 'markdown-fold-typical',
    pathGroup: 'markdown-fold',
    label: 'Markdown foldLead() + threadPreview() realistic pool',
    targetRuntime: 'pure-js-cross-runtime',
    scale: 'typical',
  },
  {
    id: 'markdown-adversarial',
    pathGroup: 'markdown-fold',
    label: 'Markdown parse+fold 30 KB log w/ stray backtick (stress)',
    targetRuntime: 'pure-js-cross-runtime',
    scale: 'large',
  },

  // Path 8: Digger agent hot paths (split session search cold+append, token estimate, redact low/high)
  {
    id: 'digger-search-typical',
    pathGroup: 'digger-agent',
    label: 'Digger session_search 60 JSONL sessions (fresh reader + append)',
    targetRuntime: 'node-digger',
    scale: 'typical',
  },
  {
    id: 'digger-search-large',
    pathGroup: 'digger-agent',
    label: 'Digger session_search 180 JSONL sessions (fresh reader + append)',
    targetRuntime: 'node-digger',
    scale: 'large',
  },
  {
    id: 'digger-tokens-large',
    pathGroup: 'digger-agent',
    label: 'Digger estimateRequestTokens (system + 80 tools + 180 msgs)',
    targetRuntime: 'node-digger',
    scale: 'large',
  },
  {
    id: 'digger-redact-low',
    pathGroup: 'digger-agent',
    label: 'Digger redactSummarySecrets (2000 lines, realistic ~2% secrets)',
    targetRuntime: 'node-digger',
    scale: 'large',
  },
  {
    id: 'digger-redact-high',
    pathGroup: 'digger-agent',
    label: 'Digger redactSummarySecrets (2000 lines, dense 50% secrets)',
    targetRuntime: 'node-digger',
    scale: 'large',
  },

  // Path 9: Client realtime reducers & pure-JS Dutch localization
  {
    id: 'client-merge-logs-unbounded',
    pathGroup: 'client-reducers',
    label: 'Client mergeLogLines() 240 chunks (cap=Infinity)',
    targetRuntime: 'pure-js-cross-runtime',
    scale: 'large',
  },
  {
    id: 'client-merge-logs-bounded',
    pathGroup: 'client-reducers',
    label: 'Client mergeLogLines() 240 chunks (cap=500)',
    targetRuntime: 'pure-js-cross-runtime',
    scale: 'typical',
  },
  {
    id: 'client-map-messages',
    pathGroup: 'client-reducers',
    label: 'Client mapMessagesIn() 40 pages × 50 msgs (referential check)',
    targetRuntime: 'pure-js-cross-runtime',
    scale: 'large',
  },
  {
    id: 'client-inbox-rows-nl',
    pathGroup: 'client-reducers',
    label: 'Client inboxRows() 250 Dutch threads across DST',
    targetRuntime: 'pure-js-cross-runtime',
    scale: 'large',
  },
  {
    id: 'server-nl-localize',
    pathGroup: 'client-reducers',
    label: 'Server localizeTree() nl-NL (200 Home items)',
    targetRuntime: 'node-server',
    scale: 'large',
  },

  // Path 10a: Server Postgres 17 hot reads & writes (atomic, drained background, real durability)
  {
    id: 'pg-chats-threads-large',
    pathGroup: 'server-postgres',
    label: 'Postgres listThreadsIn() limit=50 on realistic seeded burrow',
    targetRuntime: 'node-postgres',
    scale: 'large',
  },
  {
    id: 'pg-home-overview-large',
    pathGroup: 'server-postgres',
    label: 'Postgres homeOverview() on realistic seeded burrow',
    targetRuntime: 'node-postgres',
    scale: 'large',
  },
  {
    id: 'pg-commit-send-message',
    pathGroup: 'server-postgres',
    label: 'Postgres Pipeline.commit(sendMessage) person+agent (10 msgs)',
    targetRuntime: 'node-postgres',
    scale: 'typical',
  },
];

async function runBaseline(spec: BenchmarkSpec): Promise<{ stats: BenchStats; notes: string }> {
  switch (spec.id) {
    case 'protocol-encode-typical':
    case 'protocol-encode-large': {
      const pool = buildProtocolWorkloadPool(spec.scale);
      const sampleBytes = encodeSessionMessage(at(pool.resultMessages, 0), MAX_DEFLATE_WIRE_BYTES).byteLength;
      const stats = await measureSync(
        spec.id,
        (iter) => {
          const msg = at(pool.resultMessages, iter % pool.resultMessages.length);
          const out = encodeSessionMessage(msg, MAX_DEFLATE_WIRE_BYTES);
          assert(out.byteLength > 1000, 'encoded output too small');
          return out;
        },
        { samples: 25, opsPerSample: spec.scale === 'typical' ? 20 : 4 },
      );
      return { stats, notes: `payloadBytes=${sampleBytes}` };
    }

    case 'protocol-decode-typical':
    case 'protocol-decode-large': {
      const pool = buildProtocolWorkloadPool(spec.scale);
      const encRes = pool.resultMessages.map((m) => encodeSessionMessage(m, MAX_DEFLATE_WIRE_BYTES));
      const encReq = pool.requestMessages.map((m) => encodeSessionMessage(m, MAX_DEFLATE_WIRE_BYTES));
      const stats = await measureSync(
        spec.id,
        (iter) => {
          const i = iter % encRes.length;
          const r1 = decodeApplianceMessage(at(encRes, i), MAX_DEFLATE_WIRE_BYTES);
          const r2 = decodeClientMessage(at(encReq, i), MAX_DEFLATE_WIRE_BYTES);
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
        { samples: 25, opsPerSample: spec.scale === 'typical' ? 20 : 4 },
      );
      return { stats, notes: `resBytes=${at(encRes, 0).byteLength}, reqBytes=${at(encReq, 0).byteLength}` };
    }

    case 'server-etag-large': {
      const pool = buildProtocolWorkloadPool('large');
      const stats = await measureSync(
        spec.id,
        (iter) => {
          const out = computeContentEtagWithSize(at(pool.etagOutputs, iter % pool.etagOutputs.length));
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
      const stats = await measureSync(
        spec.id,
        (iter) => {
          const raw = at(encoded, iter % encoded.length);
          const c = compressControlPayload(raw);
          assert(c !== null && c.byteLength < raw.byteLength, 'deflate did not shrink');
          return c;
        },
        { samples: 25, opsPerSample: 8 },
      );
      return {
        stats,
        notes: `rawBytes=${at(encoded, 0).byteLength}, server-only zlib`,
      };
    }

    case 'client-inflate-large': {
      const pool = buildProtocolWorkloadPool('large');
      const encoded = pool.resultMessages.map((m) => encodeSessionMessage(m, MAX_DEFLATE_WIRE_BYTES));
      const compressed = encoded.map((b) => deflateRawSync(b, { level: 1 }));
      const stats = await measureSync(
        spec.id,
        (iter) => {
          const i = iter % encoded.length;
          const raw = at(encoded, i);
          const back = inflateRawLimited(at(compressed, i), MAX_DEFLATE_WIRE_BYTES);
          assert(back.byteLength === raw.byteLength, 'inflate size mismatch');
          return back;
        },
        { samples: 25, opsPerSample: 6 },
      );
      return {
        stats,
        notes: `rawBytes=${at(encoded, 0).byteLength}, compBytes=${at(compressed, 0).byteLength}, pure-js`,
      };
    }

    case 'rpc-response-e2e-large': {
      const pool = buildProtocolWorkloadPool('large');
      const stats = await measureSync(
        spec.id,
        (iter) => {
          const i = iter % pool.etagOutputs.length;
          const etag = computeContentEtagWithSize(at(pool.etagOutputs, i));
          const msg = { ...at(pool.resultMessages, i), etag: etag.etag };
          const wire = encodeSessionMessage(msg, MAX_DEFLATE_WIRE_BYTES);
          const comp = compressControlPayload(wire);
          assert(comp !== null && etag.etag.startsWith('r1:'), 'rpc response e2e failed');
          return comp;
        },
        { samples: 25, opsPerSample: 3 },
      );
      return { stats, notes: `op=${pool.compressibleOp}` };
    }

    case 'noise-transport-typical':
    case 'noise-transport-large': {
      const w = buildTransportWorkload(spec.scale);
      const [clientId, boxId] = await Promise.all([generateIdentity(), generateIdentity()]);
      const [rawA, rawB] = memoryByteStreamPair();
      const [initConn, respConn] = await Promise.all([
        openInitiator({
          stream: rawA,
          identity: clientId,
          expectedAppliancePeerId: boxId.peerId,
          crypto: nodeNoiseCrypto,
        }),
        acceptResponder({
          stream: rawB,
          identity: boxId,
          crypto: nodeNoiseCrypto,
        }),
      ]);
      const sendStream = secureByteStream(initConn);
      const recvStream = secureByteStream(respConn);
      const decoder = new FrameDecoder();

      const stats = await measureAsync(
        spec.id,
        async () => {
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
            const framed = encodeFrame({ type: 'data', streamId: i + 1, payload: at(w.chunks, i) });
            if (!sendStream.write(framed)) await sendStream.drained();
          }
          await reader;
          assert(receivedBytes === w.totalBytes, `byte mismatch: ${receivedBytes} != ${w.totalBytes}`);
          return receivedBytes;
        },
        // Amortize steady-state major GC (~13.6ms) across every sample (~30-45ms/sample).
        { samples: 15, opsPerSample: spec.scale === 'typical' ? 40 : 15 },
      );
      await initConn.close();
      await respConn.close();
      return { stats, notes: `chunks=${w.chunks.length}, totalBytes=${w.totalBytes}` };
    }

    case 'audit-jcs-hash-large': {
      const w = buildAuditWorkload('large');
      // Rotate cloned envelope batches so object-identity memoization cannot cheat.
      const batches = Array.from({ length: 4 }, (_, b) =>
        w.drafts.map((d, i) => ({
          v: 1 as const,
          ...d,
          seq: b * 1000 + i + 1,
          prevHash: '0'.repeat(64),
        })),
      );
      const stats = await measureSync(
        spec.id,
        (iter) => {
          const envelopes = at(batches, iter % batches.length);
          let last = '';
          for (const env of envelopes) last = hashEnvelope(env);
          assert(last.length === 64, 'bad hash');
          return last;
        },
        { samples: 25, opsPerSample: 2 },
      );
      return { stats, notes: `events=${at(batches, 0).length}, pure-js` };
    }

    case 'audit-sign-typical':
    case 'audit-sign-large': {
      const w = buildAuditWorkload(spec.scale);
      const draftBatches = Array.from({ length: 4 }, (_, b) =>
        w.drafts.map((d, i) => ({ ...d, id: `aud_${b}_${String(i).padStart(8, '0')}` })),
      );
      const stats = await measureSync(
        spec.id,
        (iter) => {
          const drafts = at(draftBatches, iter % draftBatches.length);
          let head: ChainHead | null = null;
          for (const d of drafts) {
            const ev = appendEvent(head, d, w.keypair.secretKey);
            head = { seq: ev.seq, hash: ev.hash };
          }
          assert(head?.seq === drafts.length, 'chain seq mismatch');
          return head.hash;
        },
        { samples: spec.scale === 'typical' ? 25 : 15, opsPerSample: 1 },
      );
      return { stats, notes: `events=${w.drafts.length}, server-adapter vs @whombat/core pure-js` };
    }

    case 'audit-verify-large': {
      const w = buildAuditWorkload('large');
      const signedBatches = Array.from({ length: 2 }, (_, b) => {
        const signed: SignedEvent[] = [];
        let head: ChainHead | null = null;
        for (let i = 0; i < w.drafts.length; i++) {
          const d = { ...at(w.drafts, i), id: `aud_v${b}_${String(i).padStart(8, '0')}` };
          const ev = appendEvent(head, d, w.keypair.secretKey);
          head = { seq: ev.seq, hash: ev.hash };
          signed.push(ev);
        }
        return signed;
      });
      const stats = await measureSync(
        spec.id,
        (iter) => {
          const signed = at(signedBatches, iter % signedBatches.length);
          let ok = 0;
          for (const ev of signed) {
            const res = verifyEvent(ev, w.keypair.publicKey);
            if (res.ok) ok += 1;
          }
          assert(ok === signed.length, `verify failed: ${ok}/${signed.length}`);
          return ok;
        },
        { samples: 15, opsPerSample: 1 },
      );
      return {
        stats,
        notes: `events=${at(signedBatches, 0).length}, server-adapter vs @whombat/core pure-js`,
      };
    }

    case 'realtime-ring-typical':
    case 'realtime-ring-large': {
      const pg = await createPgPerfContext('typical');
      try {
        const subCount = spec.scale === 'typical' ? 5 : 20;
        const burstCount = spec.scale === 'typical' ? 200 : 800;
        // Production defaults: 16 MiB byte cap + 200,000 count cap!
        const log = new SessionEventLog(pg.services, {
          maxAgeMs: 60 * 60_000,
          maxCount: 200_000,
          maxBytes: 16 * 1024 * 1024,
          sweepMs: 60 * 60_000,
        });
        await log.start();
        // Let the retired `session_events` cleanup query finish before timing.
        await new Promise((r) => setTimeout(r, 30));

        const burrowTopic = `burrow:${pg.burrowId}`;
        const convTopic = `conv:${pg.conversationId}`;
        const eventPool = Array.from({ length: 16 }, (_, idx) => ({
          type: 'activity.updated' as const,
          activity: {
            id: `act_perf${String(idx).padStart(8, '0')}`,
            burrowId: pg.burrowId,
            conversationId: pg.conversationId,
            kind: 'run',
            state: 'running',
            title: `Checking services batch ${idx} — ${'x'.repeat(320)}`,
            updatedAt: `2026-12-14T12:${String(idx).padStart(2, '0')}:00.000Z`,
          },
        })) as unknown as Parameters<typeof pg.services.bus.publish>[0]['event'][];

        // Fill ring past 16 MiB so production byte-cap eviction & `compactRingIfNeeded()` run on every burst!
        let fillSeq = 0;
        while (log.currentFloor === 0 && fillSeq < 45_000) {
          pg.services.bus.publish({
            topic: fillSeq % 4 === 0 ? convTopic : burrowTopic,
            event: at(eventPool, fillSeq % eventPool.length),
            eventId: null,
            at: '2026-12-14T12:00:00.000Z',
          });
          fillSeq += 1;
        }
        assert(log.currentFloor > 0, 'ring did not reach 16 MiB eviction threshold');

        let deliveredBytes = 0;
        let deliveredCount = 0;
        const handles: { close(): void }[] = [];
        for (let s = 0; s < subCount; s++) {
          const h = await log.subscribe(
            {
              accountId: pg.accountId,
              generation: 1,
              // Mix modern and older-protocol subscribers.
              protocolMinor: s % 5 === 0 ? 100 : 134,
              send: (ev) => {
                deliveredCount += 1;
                // Read concrete fields without per-sub JSON.stringify (keeps ring overhead unmasked).
                deliveredBytes += (ev.cursor?.length ?? 0) + ev.topic.length + ev.event.type.length;
              },
              overflow: () => {
                throw new Error('unexpected subscriber overflow');
              },
            },
            { id: `sub_${s}`, topics: [burrowTopic, convTopic], after: null },
          );
          handles.push(h);
        }

        const stats = await measureAsync(
          spec.id,
          async (iter) => {
            const beforeCount = deliveredCount;
            const beforeBytes = deliveredBytes;
            const cursorBefore = log.cursor(1);
            const liveRunId = `run_erase_${iter}`;
            for (let i = 0; i < burstCount; i++) {
              const isErasableRun = spec.scale === 'large' && i % 40 === 1;
              const ev = isErasableRun
                ? ({
                    type: 'automation.run.updated' as const,
                    run: { id: liveRunId, burrowId: pg.burrowId, state: 'running' },
                  } as unknown as Parameters<typeof pg.services.bus.publish>[0]['event'])
                : at(eventPool, (iter + i) % eventPool.length);
              pg.services.bus.publish({
                topic: isErasableRun ? burrowTopic : i % 4 === 0 ? convTopic : burrowTopic,
                event: ev,
                eventId: null,
                at: '2026-12-14T12:05:00.000Z',
              });
            }
            await log.flushed();
            const got = deliveredCount - beforeCount;
            assert(got === burstCount * subCount, `delivered ${got} != ${burstCount * subCount}`);
            if (spec.scale === 'large') {
              // Exercise replay before erase, then GDPR erase of real live run events and verify removal!
              let replayed = 0;
              const rh = await log.subscribe(
                {
                  accountId: pg.accountId,
                  generation: 1,
                  protocolMinor: 134,
                  send: () => {
                    replayed += 1;
                  },
                  overflow: () => {},
                },
                { id: `replay_${iter}`, topics: [burrowTopic, convTopic], after: cursorBefore },
              );
              rh.close();
              assert(replayed === burstCount, `replayed ${replayed} != ${burstCount}`);
              const erased = log.erase({ burrowId: pg.burrowId, runIds: [liveRunId] });
              const expectedErased = Math.floor((burstCount + 38) / 40);
              assert(erased === expectedErased, `erased ${erased} != ${expectedErased}`);
              let afterErase = 0;
              const rh2 = await log.subscribe(
                {
                  accountId: pg.accountId,
                  generation: 1,
                  protocolMinor: 134,
                  send: () => {
                    afterErase += 1;
                  },
                  overflow: () => {},
                },
                { id: `replay_post_${iter}`, topics: [burrowTopic, convTopic], after: cursorBefore },
              );
              rh2.close();
              assert(
                afterErase === burstCount - expectedErased,
                `erase did not remove run events: ${afterErase} != ${burstCount - expectedErased}`,
              );
            }
            return deliveredBytes - beforeBytes;
          },
          { samples: 15, opsPerSample: 1 },
        );

        for (const h of handles) h.close();
        log.close();
        return {
          stats,
          notes: `fillSeq=${fillSeq}, floor=${log.currentFloor}, burst=${burstCount}, subs=${subCount}`,
        };
      } finally {
        await pg.close();
      }
    }

    case 'keys-decide-cold': {
      const w = buildKeysWorkload('typical');
      const stats = await measureSync(
        spec.id,
        (iter) => {
          const base = at(w.grantPools, iter % w.grantPools.length);
          let allow = 0;
          let ask = 0;
          let deny = 0;
          for (const c of w.checks) {
            // Fresh copy simulating `loadGrants(tx)` returning a brand-new array per commit.
            const fresh = base.slice();
            const d = keyDecide(w.actor, fresh, c.keyId, c.scope);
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
      const stats = await measureSync(
        spec.id,
        (iter) => {
          // Fresh grant snapshot per outer batch (simulates one request/render reusing one loaded grant array).
          const grants = at(w.grantPools, iter % w.grantPools.length).slice();
          let allow = 0;
          let deny = 0;
          for (const c of w.checks) {
            const d = keyDecide(w.actor, grants, c.keyId, c.scope);
            assert(d.reason !== 'unknown_key', `unexpected unknown_key: ${c.keyId}`);
            if (d.outcome === 'allow') allow += 1;
            else if (d.outcome === 'deny') deny += 1;
          }
          assert(allow > 0 && deny > 0, 'keys workload missing allow/deny');
          return allow + deny * 7;
        },
        { samples: 25, opsPerSample: 2 },
      );
      return { stats, notes: `grants=${at(w.grantPools, 0).length}, checks=${w.checks.length}` };
    }

    case 'keys-configure-tiers': {
      const w = buildKeysWorkload('large');
      const stats = await measureSync(
        spec.id,
        (iter) => {
          const base = at(w.grantPools, iter % w.grantPools.length);
          let acc = 0;
          for (let i = 0; i < w.tierRenderCount; i++) {
            // Fresh shallow clone per render so WeakMap<Grant[]> cannot skip compilation.
            const tiers = configureKeyTiers(base.slice());
            acc += Object.values(tiers).join(',').length;
          }
          assert(acc > 0, 'empty tier render');
          return acc;
        },
        { samples: 25, opsPerSample: 5 },
      );
      return { stats, notes: `grants=${at(w.grantPools, 0).length}, renders=${w.tierRenderCount}` };
    }

    case 'agent-net-recheck': {
      // Models apps/agent-net/src/proxy.ts `recheck()` ticking every 1s across 100 open tunnels.
      const w = buildAgentNetWorkload('typical');
      const tunnels = w.queries.slice(0, 100);
      const stats = await measureSync(
        spec.id,
        (iter) => {
          const policy = at(w.policies, iter % w.policies.length);
          let stillAllowed = 0;
          let revoked = 0;
          for (const t of tunnels) {
            const v = netDecide(t.address, t.port, policy, w.host);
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
        notes: `tunnels=${tunnels.length}, prod=${at(w.policies, 0).production.length}, 1Hz loop`,
      };
    }

    case 'agent-net-typical':
    case 'agent-net-large-pathology':
    case 'agent-net-policy-churn': {
      const mode =
        spec.id === 'agent-net-typical'
          ? 'typical'
          : spec.id === 'agent-net-large-pathology'
            ? 'large-pathology'
            : 'churn';
      const w = buildAgentNetWorkload(mode);
      const stats = await measureSync(
        spec.id,
        (iter) => {
          let allowed = 0;
          let refused = 0;
          let currentPolicy = at(w.policies, iter % w.policies.length);
          for (let i = 0; i < w.queries.length; i++) {
            if (mode === 'churn' && i % 50 === 0) {
              const template = at(w.policies, (iter + Math.floor(i / 50)) % w.policies.length);
              // Fresh object & array refs on every churn boundary so policy index compilation is honestly timed.
              currentPolicy = {
                ...template,
                production: template.production.slice(),
                open: template.open.slice(),
              };
            }
            const q = at(w.queries, i);
            const v = netDecide(q.address, q.port, currentPolicy, w.host);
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
        notes: `prod=${at(w.policies, 0).production.length}, queries=${w.queries.length}, mode=${mode}`,
      };
    }

    case 'markdown-parse-typical': {
      const w = buildMarkdownWorkload('typical');
      const stats = await measureSync(
        spec.id,
        (iter) => {
          const src = at(w.pool, iter % w.pool.length);
          const blocks = parseMessage(src);
          assert(blocks.length >= 6, 'too few markdown blocks');
          const last = at(blocks, blocks.length - 1);
          return blocks.length * 31 + at(blocks, 0).type.length + last.type.length;
        },
        { samples: 25, opsPerSample: 25 },
      );
      return { stats, notes: `chars=${at(w.pool, 0).length}, pool=${w.pool.length}` };
    }

    case 'markdown-fold-typical': {
      const w = buildMarkdownWorkload('typical');
      const stats = await measureSync(
        spec.id,
        (iter) => {
          const src = at(w.pool, iter % w.pool.length);
          const lead = foldLead(src);
          const prev = threadPreview(src);
          assert(lead !== null && prev.length > 10, 'fold/preview failed');
          return lead + prev;
        },
        { samples: 25, opsPerSample: 20 },
      );
      return { stats, notes: `chars=${at(w.pool, 0).length}, pool=${w.pool.length}` };
    }

    case 'markdown-adversarial': {
      const w = buildMarkdownWorkload('adversarial');
      const stats = await measureSync(
        spec.id,
        (iter) => {
          const src = at(w.pool, iter % w.pool.length);
          const lead = foldLead(src);
          const blocks = parseMessage(src);
          assert(blocks.length >= 8 && lead !== null, 'adversarial parse/fold failed');
          return lead.length + blocks.length;
        },
        { samples: 25, opsPerSample: 2 },
      );
      return { stats, notes: `chars=${at(w.pool, 0).length}, stress=unclosed-backtick+tables` };
    }

    case 'digger-search-typical':
    case 'digger-search-large': {
      const w = buildDiggerSearchWorkload(spec.scale);
      let appendSeq = 0;
      const liveFile = join(w.dir, `sess_${spec.scale}_0000.jsonl`);
      try {
        const toolCtx = {
          signal: new AbortController().signal,
          dispatchId: 'dsp_perf00000001',
          cwd: w.dir,
          sandbox: 'read-only' as const,
          env: {},
        };
        const stats = await measureAsync(
          spec.id,
          async () => {
            // Fresh reader per tool call (exact production lifecycle in `resolveStores()`!).
            const tool = createSessionSearchTool({
              diggerReader: createJsonlDiggerSessionReader(w.dir),
              hermesDbPath: null,
            });
            const outputs: string[] = [];
            for (const q of w.queries) {
              const res = await tool.run({ query: q.query, limit: q.limit }, toolCtx as never);
              assert(res.ok, 'session_search failed');
              outputs.push(res.output);
            }
            return outputs;
          },
          {
            // Fixed warmup count so faster candidates cannot append more live lines than baseline!
            fixedWarmupIters: 3,
            samples: spec.scale === 'typical' ? 15 : 10,
            opsPerSample: 1,
            beforeSample: () => {
              appendSeq += 1;
              appendFileSync(
                liveFile,
                `${JSON.stringify({
                  type: 'message',
                  role: 'assistant',
                  content: `Live append seq ${appendSeq}: postgres migration timeout check verified`,
                  timestamp: 1765799000 + appendSeq,
                })}\n`,
              );
            },
            afterSample: (_s, lastRes) => {
              const outputs = lastRes as string[];
              assert(Array.isArray(outputs) && outputs.length === w.queries.length, 'missing outputs');
              for (let i = 0; i < outputs.length; i++) {
                const parsed = JSON.parse(at(outputs, i)) as { count: number };
                assert(parsed.count > 0, `session_search returned 0 hits for "${at(w.queries, i).query}"`);
              }
            },
          },
        );
        return {
          stats,
          notes: `sessions=${w.sessionCount}, queries=${w.queries.length}, freshReader+untimedAppend`,
        };
      } finally {
        rmSync(w.dir, { recursive: true, force: true });
      }
    }

    case 'digger-tokens-large': {
      const w = buildDiggerTokenWorkload('large');
      const stats = await measureSync(
        spec.id,
        (iter) => {
          const req = at(w.requests, iter % w.requests.length);
          const est = estimateRequestTokens(req);
          assert(
            est.systemTokens > 100 && est.toolsTokens > 1000 && est.messagesTokens > 1000,
            'zero token estimate',
          );
          return est.totalTokens;
        },
        { samples: 25, opsPerSample: 10 },
      );
      const firstReq = at(w.requests, 0);
      return { stats, notes: `tools=${firstReq.tools.length}, msgs=${firstReq.messages.length}` };
    }

    case 'digger-redact-low':
    case 'digger-redact-high': {
      const density = spec.id === 'digger-redact-low' ? 'low' : 'high';
      const w = buildDiggerRedactWorkload(density, 'large');
      const stats = await measureSync(
        spec.id,
        (iter) => {
          const raw = at(w.pool, iter % w.pool.length);
          const out = redactSummarySecrets(raw);
          assert(
            out.includes('[REDACTED]') && !out.includes('s3cr3tPass') && !out.includes('sk-proj-'),
            'redaction missed secret',
          );
          return out;
        },
        { samples: 25, opsPerSample: 4 },
      );
      return { stats, notes: `chars=${at(w.pool, 0).length}, density=${density}` };
    }

    case 'client-merge-logs-unbounded':
    case 'client-merge-logs-bounded': {
      const cap = spec.id === 'client-merge-logs-unbounded' ? Number.POSITIVE_INFINITY : 500;
      const w = buildClientReducersWorkload('large');
      const stats = await measureSync(
        spec.id,
        () => {
          let lines: ReturnType<typeof mergeLogLines> = [];
          for (const chunk of w.logChunks) lines = mergeLogLines(lines, chunk, cap);
          const expected = Math.min(cap, w.logChunks.length * at(w.logChunks, 0).length);
          assert(lines.length === expected, `merged log length ${lines.length} != ${expected}`);
          return lines;
        },
        { samples: 25, opsPerSample: 1 },
      );
      return { stats, notes: `chunks=${w.logChunks.length}, cap=${cap}` };
    }

    case 'client-map-messages': {
      const w = buildClientReducersWorkload('large');
      const inf = { pages: w.pages, pageParams: w.pages.map((_, i) => i) };
      const stats = await measureSync(
        spec.id,
        (iter) => {
          // Alternate no-op and single-hit updates to measure realistic cache patching & referential stability.
          const target = iter % 2 === 0 ? 'msg_not_present' : w.targetMessageId;
          const next = mapMessagesIn(inf, (m) => (m.id === target ? { ...m, text: `${m.text}!` } : m));
          if (target === 'msg_not_present') assert(next === inf, 'no-op broke referential stability');
          else assert(next !== inf, 'hit did not produce new ref');
          return next.pages.length;
        },
        { samples: 25, opsPerSample: 40 },
      );
      return { stats, notes: `pages=${w.pages.length}, msgs=2000` };
    }

    case 'client-inbox-rows-nl': {
      const w = buildClientReducersWorkload('large');
      const stats = await measureSync(
        spec.id,
        (iter) => {
          const threads = at(w.threadPools, iter % w.threadPools.length);
          const rows = inboxRows(threads, w.unread, w.inboxOptions);
          assert(
            rows.length === threads.length &&
              at(rows, 0).href.includes('?thread=') &&
              rows.some((r) => r.unread > 0),
            'invalid inboxRows output or missing unread matches',
          );
          return rows;
        },
        { samples: 25, opsPerSample: 1 },
      );
      return { stats, notes: `threads=${at(w.threadPools, 0).length}, locale=nl-NL` };
    }

    case 'server-nl-localize': {
      const pool = buildDutchHomeTreePool('large');
      const stats = await measureSync(
        spec.id,
        (iter) => {
          const out = localizeTree(at(pool, iter % pool.length), 'nl-NL') as {
            summary?: { headline?: string; subline?: string };
            needsYou?: { title?: string }[];
            things?: { line?: string }[];
          };
          assert(
            out.summary?.headline === 'Overzicht' &&
              out.summary.subline?.includes('Vandaag') &&
              out.needsYou?.[0]?.title === 'Opnieuw inloggen' &&
              out.things?.[0]?.line?.includes('Draait goed'),
            `Dutch localization failed: ${JSON.stringify({ s: out.summary, n0: out.needsYou?.[0]?.title, t0: out.things?.[0]?.line })}`,
          );
          return `${out.summary.headline}:${out.things?.[0]?.line ?? ''}`;
        },
        { samples: 25, opsPerSample: 4 },
      );
      return { stats, notes: `items=200, locale=nl-NL` };
    }

    case 'pg-chats-threads-large': {
      const pg = await createPgPerfContext('large');
      try {
        const place = {
          id: pg.conversationId,
          agentId: pg.agentId,
          burrowId: pg.burrowId,
          personId: pg.personId,
          room: 'chat' as const,
        };
        const stats = await measureAsync(
          spec.id,
          async () => {
            const listed = await listThreadsIn(pg.services.db, place, { limit: 50, state: 'open' });
            assert(listed.threads.length === 50 && (listed.settledCount ?? 0) > 0, 'listThreadsIn empty');
            return listed.threads.map((t) => t.rootId).join(',');
          },
          { samples: 15, opsPerSample: 1 },
        );
        return { stats, notes: `threads=360, replies=3600, limit=50` };
      } finally {
        await pg.close();
      }
    }

    case 'pg-home-overview-large': {
      const pg = await createPgPerfContext('large');
      try {
        const stats = await measureAsync(
          spec.id,
          async () => {
            const ov = await homeOverview(pg.services, pg.viewer, { protocolMinor: 134 });
            assert(
              ov.chats.length > 0 &&
                (ov.needsYouList?.length ?? 0) >= 4 &&
                at(ov.chats, 0).state === 'working',
              `homeOverview missing expected sections (needsYou=${ov.needsYouList?.length ?? 0}, chatState=${ov.chats[0]?.state})`,
            );
            return `${ov.summary.needsYou}:${ov.chats.length}:${ov.things.length}`;
          },
          { samples: 15, opsPerSample: 1 },
        );
        return { stats, notes: `seeded=360threads+approvals+runs+projects` };
      } finally {
        await pg.close();
      }
    }

    case 'pg-commit-send-message': {
      const pg = await createPgPerfContext('typical');
      let seq = 0;
      try {
        const batch = 10;
        const stats = await measureAsync(
          spec.id,
          async (iter) => {
            let committed = 0;
            for (let i = 0; i < batch; i++) {
              // Spread writes across distinct threads & alternate person + agent authors.
              const rootId = at(pg.rootIds, (iter * batch + i) % pg.rootIds.length);
              const actorId = i % 2 === 0 ? pg.personId : pg.agentId;
              const r = await pg.services.pipeline.commit(
                sendMessage,
                {
                  conversationId: pg.conversationId,
                  threadRootId: rootId,
                  text: `Perf reply #${seq++}: status verified cleanly on node-${i}.`,
                },
                { burrowId: pg.burrowId, actorId },
              );
              if (r.status === 'ok') committed += 1;
            }
            // Drain fire-and-forget background hooks cleanly between samples!
            await pg.drainBackground();
            assert(committed === batch, `committed ${committed} != ${batch}`);
            return committed;
          },
          // Fixed warmup count so faster candidates perform identical pre-timing commits & thread reopens.
          { fixedWarmupIters: 3, samples: 15, opsPerSample: 1 },
        );
        return { stats, notes: `batch=${batch} (5 person + 5 agent, drained bg)` };
      } finally {
        await pg.close();
      }
    }

    default:
      throw new Error(`Unknown benchmark id: ${spec.id}`);
  }
}

async function main() {
  const args = process.argv.slice(2);
  const idIdx = args.indexOf('--id');
  const varIdx = args.indexOf('--variant');
  const id = idIdx >= 0 ? args[idIdx + 1] : undefined;
  const variant = ((varIdx >= 0 ? args[varIdx + 1] : 'baseline') ?? 'baseline') as VariantName;
  const spec = BENCHMARK_SPECS.find((s) => s.id === id);
  if (!spec) throw new Error(`Unknown benchmark id: ${id ?? '(missing)'}`);

  const { stats, notes } = await runBaseline(spec);
  const out: WorkerResult = { spec, variant, stats, notes };
  process.stdout.write(`__PERF_RESULT__${JSON.stringify(out)}\n`);
}

if (process.argv[1]?.endsWith('worker.mjs') || process.argv.includes('--id')) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
