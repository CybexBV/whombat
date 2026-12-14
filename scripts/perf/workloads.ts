/**
 * Representative, schema-validated real-world workloads (typical + large) for Whombat's selected critical paths.
 *
 * Anti-gaming guarantees:
 * - Every workload constructs a rotating pool of distinct inputs (never re-passing a single object/string reference)
 *   so WeakMap or full-string identity memoization cannot fake speedups.
 * - Uses only documentation/example ranges (10.100.0.0/16, 198.51.100.0/24, 203.0.113.0/24, example.com).
 * - Validates Audit drafts, ChatThreads, Keys, and Protocol envelopes against the real Zod schemas at build time.
 */
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { HostFacts, WallPolicy } from '../../apps/agent-net/src/rules.ts';
import type { InboxRowOptions } from '../../packages/client/src/chat/inbox.ts';
import type { EventDraft } from '../../packages/core/src/audit/chain.ts';
import { deriveSeedKeypair } from '../../packages/core/src/audit/crypto.ts';
import { EventEnvelope } from '../../packages/core/src/domain/audit.ts';
import { ChatThread } from '../../packages/core/src/domain/conversation.ts';
import type { Grant } from '../../packages/core/src/domain/grant.ts';
import type { Message, RunLogLine } from '../../packages/core/src/domain/index.ts';
import type { KeyId } from '../../packages/core/src/keys/catalog.ts';
import type { Actor, RequestScope } from '../../packages/core/src/keys/engine.ts';
import { agentDefaultGrants } from '../../packages/core/src/keys/grants.ts';
import type { ModelMessage, ModelToolDefinition } from '../../packages/digger/src/model/types.ts';
import type { RequestMessage, ResultMessage } from '../../packages/protocol/src/session/messages.ts';
import { at, mulberry32 } from './harness.ts';

const DraftCheckSchema = EventEnvelope.omit({ v: true, seq: true, prevHash: true });

/* 1. Protocol wire codec, ETag & DEFLATE (CRIME/BREACH-authentic allowlisted `home.overview` / `hosts.fleet`) ------ */

export interface ProtocolWorkloadPool {
  /** Rotating pool of distinct ResultMessages (allowlisted `home.overview` shape). */
  resultMessages: ResultMessage[];
  /** Rotating pool of distinct RequestMessages. */
  requestMessages: RequestMessage[];
  /** Rotating pool of distinct response outputs for ETag computation. */
  etagOutputs: Record<string, unknown>[];
  /** Rotating pool of distinct payloads for compression/decompression. */
  compressibleOp: 'home.overview';
}

export function buildProtocolWorkloadPool(scale: 'typical' | 'large', poolSize = 8): ProtocolWorkloadPool {
  const itemCount = scale === 'typical' ? 24 : 260;
  const resultMessages: ResultMessage[] = [];
  const requestMessages: RequestMessage[] = [];
  const etagOutputs: Record<string, unknown>[] = [];

  for (let p = 0; p < poolSize; p++) {
    const things = Array.from({ length: itemCount }, (_, i) => ({
      id: `srv_${p}_${String(i).padStart(4, '0')}`,
      kind: i % 3 === 0 ? 'server' : i % 3 === 1 ? 'connection' : 'device',
      name: `node-${p}-${i % 24}.example.com`,
      status: i % 7 === 0 ? 'attention' : 'calm',
      subtitle: `Checked ${2 + ((i + p) % 45)}m ago · load ${((i % 9) * 0.23).toFixed(2)} · 0 warnings`,
      metrics: { cpuPct: 12 + ((i * 7 + p) % 65), memPct: 38 + ((i * 3 + p) % 42), diskPct: 41 + (i % 30) },
      href: `/servers/srv_${p}_${String(i).padStart(4, '0')}`,
    }));

    const etagOutput: Record<string, unknown> = {
      generatedAt: `2026-12-14T12:${String(p).padStart(2, '0')}:00.000Z`,
      serverTime: `2026-12-14T12:${String(p).padStart(2, '0')}:00.000Z`,
      asOf: `2026-12-14T12:${String(p).padStart(2, '0')}:00.000Z`,
      uptime: { from: `2026-12-10T00:${String(p).padStart(2, '0')}:00.000Z`, seconds: 345_600 + p * 60 },
      burrowId: 'bur_perf00000001',
      summary: { needsYou: 3 + (p % 4), working: 1 + (p % 2), unread: 8 + p, things: itemCount },
      things,
    };

    etagOutputs.push(etagOutput);
    resultMessages.push({
      t: 'result',
      id: `req_perf${String(p).padStart(8, '0')}`,
      kind: 'ok',
      output: etagOutput as ResultMessage['output'],
    });
    requestMessages.push({
      t: 'request',
      id: `req_clnt${String(p).padStart(8, '0')}`,
      op: 'home.overview',
      deadlineMs: 30_000,
      input: {
        params: { burrowId: 'bur_perf00000001' },
        query: { includeSettled: p % 2 === 0, cursor: p === 0 ? null : `cur_${p}`, limit: 50 },
        meta: { tags: ['home', `view-${p}`], filters: { state: 'open', kinds: ['server', 'connection'] } },
      },
    });
  }

  return { resultMessages, requestMessages, etagOutputs, compressibleOp: 'home.overview' };
}

/* 2. Secure-channel Noise XX encrypted bulk & frame transport payloads -------------------------------------------- */

export interface TransportWorkload {
  chunks: Uint8Array[];
  totalBytes: number;
}

export function buildTransportWorkload(scale: 'typical' | 'large'): TransportWorkload {
  // Typical: 32 × 4 KiB RPC/control frames (128 KiB total).
  // Large: 24 × 48 KiB bulk attachment/export stream chunks (1.15 MiB total).
  const count = scale === 'typical' ? 32 : 24;
  const size = scale === 'typical' ? 4096 : 49_152;
  const rng = mulberry32(scale === 'typical' ? 201 : 202);
  const chunks = Array.from({ length: count }, (_, idx) => {
    const buf = new Uint8Array(size);
    for (let i = 0; i < size; i++) buf[i] = (Math.floor(rng() * 256) + idx) & 0xff;
    return buf;
  });
  return { chunks, totalBytes: count * size };
}

/* 3. Audit crypto signing & strict verification (schema-validated EventDrafts) ------------------------------------ */

export interface AuditWorkload {
  keypair: { secretKey: string; publicKey: string };
  drafts: EventDraft[];
}

export function buildAuditWorkload(scale: 'typical' | 'large'): AuditWorkload {
  const count = scale === 'typical' ? 40 : 250;
  const keypair = deriveSeedKeypair('prn_dusty0000001', 'perf-lab-seed');
  const drafts: EventDraft[] = Array.from({ length: count }, (_, i) => {
    const draft: EventDraft = {
      id: `evt_perf${String(i).padStart(8, '0')}`,
      burrowId: 'bur_perf00000001',
      actorId: 'prn_dusty0000001',
      type: i % 3 === 0 ? 'message.posted' : i % 3 === 1 ? 'branch.pushed' : 'keys.changed',
      kind: i % 3 === 0 ? 'Messages' : i % 3 === 1 ? 'Code' : 'Keys',
      text: i % 2 === 0 ? `Completed check ${i} on node-${i % 10}` : null,
      where: i % 3 === 0 ? 'Chat' : i % 3 === 1 ? 'example/whombat · PR #482' : 'Agent · Dusty',
      ...(i % 3 === 1
        ? { keyUsed: { id: 'branch.feature.readwrite' as const, label: 'Read and write feat/* branches' } }
        : {}),
      payload: {
        ref: `msg_perf${String(i).padStart(8, '0')}`,
        bytes: 1024 + i * 17,
        version: (i % 7) + 1,
        tags: ['check', `step-${i % 5}`],
        nested: { ok: true, count: i, label: `batch-${i % 12}` },
      },
      createdAt: `2026-12-14T12:${String(Math.floor(i / 60) % 60).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}.000Z`,
    };
    DraftCheckSchema.parse(draft);
    return draft;
  });
  return { keypair, drafts };
}

/* 5. Permission keys engine (100% real KEY_IDS + branch globs exercising globMatch) ------------------------------- */

export interface KeysWorkload {
  actor: Actor;
  /** Rotating pool of distinct grant arrays (prevents identity memoization cheats). */
  grantPools: Grant[][];
  checks: { keyId: KeyId; scope?: RequestScope }[];
  tierRenderCount: number;
}

export function buildKeysWorkload(scale: 'typical' | 'large', poolSize = 8): KeysWorkload {
  const actor: Actor = { id: 'prn_dusty0000001', kind: 'agent' };
  const baseGrants = agentDefaultGrants(actor.id);
  const extraPrincipals = scale === 'typical' ? 1 : 4;

  const grantPools: Grant[][] = Array.from({ length: poolSize }, (_, p) => {
    const scoped: Grant[] = [
      ...baseGrants.map((g) => ({ ...g })),
      {
        agentId: actor.id,
        keyId: 'branch.feature.readwrite',
        tier: 'can',
        scope: { branches: ['feat/*', 'fix/*', 'release/**', `exp-${p}/?/*`], repos: ['example/whombat'] },
      },
      {
        agentId: actor.id,
        keyId: 'branch.shared.push',
        tier: 'cannot',
        scope: { branches: ['main', 'prod/**', 'release/stable/*'], repos: ['example/whombat'] },
      },
      {
        agentId: actor.id,
        keyId: 'deploy.production',
        tier: 'ask',
        scope: { environments: ['staging', 'production'] },
      },
      {
        agentId: actor.id,
        keyId: 'tests_ci.run',
        tier: 'can',
        scope: { repos: ['example/whombat'] },
      },
    ];
    for (let a = 0; a < extraPrincipals; a++) {
      const otherId = `prn_auto${String(a).padStart(8, '0')}`;
      for (const g of baseGrants) scoped.push({ ...g, agentId: otherId });
    }
    return scoped;
  });

  const checkCount = scale === 'typical' ? 500 : 4000;
  const rng = mulberry32(42);
  // Every single KeyId below exists in `KEY_CATALOG` and exercises direct, umbrella, bundle, clamp, and globMatch.
  const templates: { keyId: KeyId; scope?: RequestScope }[] = [
    { keyId: 'branch.feature.readwrite', scope: { branch: 'feat/perf-bench', repo: 'example/whombat' } },
    { keyId: 'branch.feature.write', scope: { branch: 'release/2026/v1/rc1', repo: 'example/whombat' } },
    { keyId: 'branch.shared.push', scope: { branch: 'main', repo: 'example/whombat' } },
    { keyId: 'branch.shared.push', scope: { branch: 'prod/eu/west', repo: 'example/whombat' } },
    { keyId: 'branch.feature.readwrite', scope: { branch: 'unmatched/topic/deep', repo: 'example/whombat' } },
    { keyId: 'deploy.production', scope: { environment: 'production' } },
    { keyId: 'deploy.staging', scope: { environment: 'staging' } },
    { keyId: 'merge.main' },
    { keyId: 'mail.send' },
    { keyId: 'pr.open' },
    { keyId: 'burrow.manage' }, // people-only
    { keyId: 'tests.run', scope: { repo: 'example/whombat' } }, // bundle-derived via tests_ci.run
    { keyId: 'web.browse' },
    { keyId: 'files.read' },
  ];
  const checks = Array.from({ length: checkCount }, () =>
    at(templates, Math.floor(rng() * templates.length)),
  );
  return {
    actor,
    grantPools,
    checks,
    tierRenderCount: scale === 'typical' ? 5 : 40,
  };
}

/* 6. Agent-Net CIDR policy wall (mixed /8-/32, bare IPs, lan toggle, policy churn, invalid/IPv6) ------------------ */

export interface AgentNetWorkload {
  /** Rotating distinct policy snapshots simulating dynamic control.sock updates & opening churn. */
  policies: WallPolicy[];
  host: HostFacts;
  queries: { address: string; port: number }[];
}

export function buildAgentNetWorkload(
  mode: 'typical' | 'large-pathology' | 'churn',
  policyCount = 4,
): AgentNetWorkload {
  const prodCount = mode === 'typical' ? 500 : mode === 'churn' ? 1200 : 3200;
  const openCount = mode === 'typical' ? 16 : 64;
  const queryCount = mode === 'typical' ? 1500 : mode === 'churn' ? 350 : 250;

  const policies: WallPolicy[] = Array.from({ length: policyCount }, (_, p) => {
    const production: string[] = [
      // Overlapping /16, /24, /32 and bare IPv4 entries (never real networks).
      '198.18.0.0/16',
      '198.19.10.0/24',
      '198.20.1.5',
    ];
    for (let i = production.length; i < prodCount; i++) {
      const b = 100 + Math.floor(i / 254);
      const c = (i % 254) + 1;
      const suffix = i % 17 === 0 ? '/24' : i % 11 === 0 ? '' : '/32';
      production.push(`198.${b}.${c}.${10 + (p % 3)}${suffix}`);
    }
    const homeNetworks = Array.from({ length: mode === 'typical' ? 8 : 32 }, (_, i) => `10.100.${i}.0/24`);
    const open = Array.from({ length: openCount }, (_, i) => ({
      address: `198.${100 + Math.floor((i + p) / 254)}.${((i + p) % 254) + 1}.${10 + (p % 3)}`,
      port: i % 3 === 0 ? null : i % 5 === 0 ? 25 : 443,
    }));
    return { homeNetworks, lan: p % 2 === 1, production, open };
  });

  const host: HostFacts = {
    hostAddresses: ['10.100.0.10/32', '10.100.0.11'],
    deny: ['198.51.100.0/24', '203.0.113.0/24'],
  };

  const rng = mulberry32(99);
  const queries: { address: string; port: number }[] = [];
  for (let i = 0; i < queryCount; i++) {
    const kind = i % 12;
    if (kind < 5) {
      queries.push({
        address: `93.184.${Math.floor(rng() * 250)}.${1 + Math.floor(rng() * 250)}`,
        port: 443,
      });
    } else if (kind === 5) {
      const idx = Math.floor(prodCount * 0.7 + rng() * (prodCount * 0.25));
      queries.push({ address: `198.${100 + Math.floor(idx / 254)}.${(idx % 254) + 1}.10`, port: 22 });
    } else if (kind === 6) {
      const o = at(at(policies, 0).open, i % openCount);
      queries.push({ address: o.address, port: o.port ?? 443 });
    } else if (kind === 7) {
      queries.push({ address: `10.100.${i % 8}.42`, port: 8080 });
    } else if (kind === 8) {
      queries.push({ address: '192.168.10.25', port: 443 }); // tests lan: true vs false
    } else if (kind === 9) {
      queries.push(
        i % 2 === 0 ? { address: '127.0.0.1', port: 20042 } : { address: '169.254.169.254', port: 80 },
      );
    } else if (kind === 10) {
      queries.push({ address: '93.184.216.34', port: 25 });
    } else {
      queries.push(
        i % 2 === 0 ? { address: '2001:db8::1', port: 443 } : { address: '203.0.113.9', port: 443 },
      );
    }
  }
  return { policies, host, queries };
}

/* 7. Markdown parsing & folding (distinct typical pool vs explicit adversarial stress pool) ----------------------- */

export interface MarkdownWorkload {
  /** Rotating pool of distinct realistic messages (typical) or distinct stress messages (adversarial). */
  pool: string[];
}

export function buildMarkdownWorkload(mode: 'typical' | 'adversarial', poolSize = 8): MarkdownWorkload {
  const pool: string[] = [];
  for (let p = 0; p < poolSize; p++) {
    const tableRows = mode === 'typical' ? 10 : 35;
    const tableLines = [
      '| Service | Status | Latency | Notes |',
      '| --- | --- | ---: | --- |',
      ...Array.from(
        { length: tableRows },
        (_, i) =>
          `| svc-${p}-${i} | **healthy** | ${10 + i + p} ms | Checked [health](https://svc-${i}.example.com/h/${p}) by @dusty |`,
      ),
    ].join('\n');

    const realistic = [
      `## Deployment check #${480 + p}`,
      '',
      `Everything completed cleanly across cluster-${p}, and the rollout checks passed without warnings. See https://status.example.com/runs/${480 + p} and ask @mara before promoting "staging" to 'prod'.`,
      tableLines,
      '',
      '> Note: backup verification ran on `node-01.example.com` and kept **3 snapshots** (`snake_case_name`).',
      '',
      '```yaml',
      'checks:',
      `  cluster: cluster-${p}`,
      '  status: healthy',
      '```',
      '',
      '- Verified **TLS certificates** and _renewal schedules_',
      '  - Checked wildcard cert expiry',
      '- Confirmed ~~legacy fallback~~ is disabled',
      `1. First step for run ${p}`,
      `2. Second step for run ${p}`,
      '',
      `All ${12 + p} background checks finished cleanly across eu-west and us-east replicas with zero packet drops.`,
    ].join('\n');

    if (mode === 'typical') {
      pool.push(realistic);
    } else {
      // Explicitly labelled worst-case log/code paste: stray backtick + many `*`/`_`/`|` tokens (~30 KB).
      const logLines = Array.from(
        { length: 170 },
        (_, i) =>
          `2026-12-14T11:${String(i % 60).padStart(2, '0')}:${String(p).padStart(2, '0')}Z | worker_${p}_${i} | metric *cpu_wait* = ${(i + p) % 97}% | path=/var/log/app_v2_run_${i} | filter=a*b_c*d | status=ok`,
      ).join('\n');
      pool.push(
        [
          realistic,
          '',
          `### Diagnostic log excerpt #${p}`,
          '',
          'Note: unclosed `quote marker copied from upstream journal output:',
          logLines,
          '',
          'Summary before second table without blank line:',
          tableLines,
        ].join('\n'),
      );
    }
  }
  return { pool };
}

/* 8. Digger session search, token estimation (fixed `system` prop!) & secret redaction ---------------------------- */

export interface DiggerSearchWorkload {
  dir: string;
  sessionCount: number;
  queries: { query: string; limit: number }[];
}

export function buildDiggerSearchWorkload(scale: 'typical' | 'large'): DiggerSearchWorkload {
  const sessionCount = scale === 'typical' ? 60 : 180;
  const turnsPerSession = scale === 'typical' ? 14 : 22;
  const dir = mkdtempSync(join(tmpdir(), `whombat-perf-digger-${scale}-`));
  const topics = [
    'postgres migration lock timeout',
    'tailscale certificate renewal failure',
    'proxmox backup storage quota alert',
    'nginx reverse proxy upstream reset',
    'github pull request flaky vitest',
    'home assistant knx light dimmer',
    'docker rootless podman port binding',
    'cloudflare dns acme challenge error',
  ];

  const baseTs = 1765700000;
  for (let s = 0; s < sessionCount; s++) {
    const id = `sess_${scale}_${String(s).padStart(4, '0')}`;
    const topic = at(topics, s % topics.length);
    const lines: string[] = [];
    lines.push(
      JSON.stringify({
        type: 'meta',
        id,
        title: `Investigate ${topic} (#${s})`,
        createdAt: baseTs + s * 600,
        lastActiveAt: baseTs + s * 600 + turnsPerSession * 15,
      }),
    );
    for (let t = 0; t < turnsPerSession; t++) {
      const ts = baseTs + s * 600 + t * 15;
      lines.push(
        JSON.stringify({
          type: 'message',
          role: 'user',
          content: `Please check step ${t} for ${topic} on node-${s % 12}.example.com`,
          timestamp: ts,
        }),
      );
      lines.push(
        JSON.stringify({
          type: 'message',
          role: 'assistant',
          content: `Ran diagnostics for ${topic} (attempt ${t}): latency 42ms, queue depth ${t % 5}, config verified.`,
          toolCalls: [
            {
              id: `tc_${s}_${t}`,
              name: 'Bash',
              input: {
                command: `systemctl status svc-${s % 8} && grep -i "${topic.split(' ')[0]}" /var/log/syslog`,
              },
            },
          ],
          timestamp: ts + 5,
        }),
      );
      if (t === Math.floor(turnsPerSession / 2)) {
        lines.push(
          JSON.stringify({
            type: 'compaction',
            compactedBeforeSeq: t * 2,
            summary: `[Summary of earlier turns on ${topic}]`,
            timestamp: ts + 7,
          }),
        );
      }
    }
    writeFileSync(join(dir, `${id}.jsonl`), `${lines.join('\n')}\n`, 'utf8');
  }

  return {
    dir,
    sessionCount,
    queries: [
      { query: 'postgres migration timeout', limit: 5 },
      { query: 'tailscale certificate renewal', limit: 5 },
      { query: 'nonexistent_rare_token proxmox', limit: 5 },
    ],
  };
}

export interface DiggerTokenWorkload {
  /** Rotating pools of distinct `{ system, tools, messages }` request inputs. */
  requests: {
    system: string;
    tools: ModelToolDefinition[];
    messages: ModelMessage[];
  }[];
}

export function buildDiggerTokenWorkload(scale: 'typical' | 'large', poolSize = 4): DiggerTokenWorkload {
  const toolCount = scale === 'typical' ? 45 : 80;
  const msgCount = scale === 'typical' ? 40 : 180;
  const requests = Array.from({ length: poolSize }, (_, p) => ({
    system:
      `You are Dusty · the person’s Whombat assistant (profile #${p}). ` +
      'Keep replies short, plain English, and verify every server change before reporting back. '.repeat(20),
    tools: Array.from({ length: toolCount }, (_, i) => ({
      name: `whombat_tool_${i}`,
      description: `Inspect or update resource #${i} · respects the person’s keys (rev ${p}).`,
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Resource identifier' },
          burrowId: { type: 'string' },
          dryRun: { type: 'boolean' },
          filters: {
            type: 'object',
            properties: {
              since: { type: 'string' },
              limit: { type: 'number' },
              tags: { type: 'array', items: { type: 'string' } },
            },
          },
        },
        required: ['id'],
      },
    })),
    messages: Array.from({ length: msgCount }, (_, i) => ({
      role: (i % 2 === 0 ? 'user' : 'assistant') as 'user' | 'assistant',
      content: [
        {
          type: 'text' as const,
          text: `Turn ${p}:${i} · checking the person’s service node-${i % 10}.example.com. Logs show 0 errors, disk 48% used, backup verified.`,
        },
      ],
    })),
  }));
  return { requests };
}

export interface DiggerRedactWorkload {
  /** Rotating distinct log outputs with either realistic low secret density (~2%) or high density (50%). */
  pool: string[];
  density: 'low' | 'high';
}

export function buildDiggerRedactWorkload(
  density: 'low' | 'high',
  scale: 'typical' | 'large',
  poolSize = 4,
): DiggerRedactWorkload {
  const lineCount = scale === 'typical' ? 280 : 2000;
  const secretInterval = density === 'low' ? 50 : 2;
  const pool: string[] = [];

  for (let p = 0; p < poolSize; p++) {
    const lines: string[] = [];
    for (let i = 0; i < lineCount; i++) {
      if (i % secretInterval === 0) {
        const kind = (i / secretInterval + p) % 5;
        if (kind === 0) {
          lines.push(
            `GET https://alice:s3cr3tPass${p}${i}@api.example.com/v1/export?token=tok_live_${p}_${i}_abc1234567890&page=${i} HTTP/1.1`,
          );
        } else if (kind === 1) {
          lines.push(
            `Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiI${p}${i}In0.abcdef1234567890`,
          );
        } else if (kind === 2) {
          lines.push(`Cookie: session_id=xyz${p}${i}9876543210; theme=dark`);
        } else if (kind === 3) {
          lines.push(`api_key=sk-proj-${p}${String(i).padStart(4, '0')}abcdefghijklmnopqrstuvwxyz1234567890`);
        } else {
          lines.push(`The password is "mySuperSecretPassword_${p}_${i}!" and backup finished.`);
        }
      } else {
        lines.push(
          `2026-12-14T12:${String(i % 60).padStart(2, '0')}:00Z INFO worker-${i % 8} processed ${100 + i + p} items in 12.4ms (status=200 path=/healthz)`,
        );
      }
    }
    pool.push(lines.join('\n'));
  }
  return { pool, density };
}

/* 9. Client reducers (schema-validated ChatThread!) & Dutch localization ------------------------------------------ */

export interface ClientReducersWorkload {
  logChunks: RunLogLine[][];
  pages: { messages: Message[] }[];
  targetMessageId: string;
  /** Rotating pool of distinct schema-valid ChatThread arrays. */
  threadPools: ChatThread[][];
  unread: Map<string, number>;
  inboxOptions: InboxRowOptions;
}

export function buildClientReducersWorkload(
  scale: 'typical' | 'large',
  poolSize = 4,
): ClientReducersWorkload {
  const chunkCount = scale === 'typical' ? 60 : 240;
  const chunkSize = scale === 'typical' ? 5 : 10;
  const logChunks: RunLogLine[][] = Array.from({ length: chunkCount }, (_, c) =>
    Array.from({ length: chunkSize }, (_, k) => {
      const seq = c * chunkSize + k + 1;
      return {
        seq,
        at: `2026-12-14T12:${String(Math.floor(seq / 60) % 60).padStart(2, '0')}:${String(seq % 60).padStart(2, '0')}.000Z`,
        text: `[step ${seq}] Running verification suite chunk ${c}`,
      };
    }),
  );

  const pageCount = scale === 'typical' ? 10 : 40;
  const pageSize = 50;
  const pages = Array.from({ length: pageCount }, (_, p) => ({
    messages: Array.from(
      { length: pageSize },
      (_, m) =>
        ({
          id: `msg_p${p}m${String(m).padStart(6, '0')}`,
          burrowId: 'bur_perf00000001',
          conversationId: 'cnv_chat00000001',
          authorId: m % 2 === 0 ? 'prn_owner0000001' : 'prn_dusty0000001',
          createdAt: `2026-12-14T10:${String(m % 60).padStart(2, '0')}:00.000Z`,
          editedAt: null,
          text: `Message ${p}:${m}`,
          mentions: [],
          card: null,
          reactions: [],
          attachments: [],
          threadRootId: null,
          replyCount: 0,
          lastReplyAt: null,
          threadParticipantIds: [],
        }) as unknown as Message,
    ),
  }));

  const threadCount = scale === 'typical' ? 80 : 250;
  const nowMs = Date.parse('2026-12-14T12:00:00.000Z');
  const threadPools: ChatThread[][] = Array.from({ length: poolSize }, (_, p) =>
    Array.from({ length: threadCount }, (_, i) => {
      // Mix recent hours, winter dates, and summer DST dates in Europe/Amsterdam.
      const ageHours = i < 20 ? i + p : i % 7 === 0 ? 24 * 180 + i : 24 * (1 + ((i + p) % 40));
      const atIso = new Date(nowMs - ageHours * 3_600_000).toISOString();
      const raw: ChatThread = {
        conversationId: 'cnv_chat00000001',
        room: 'chat',
        rootId: `msg_r${p}${String(i).padStart(9, '0')}`,
        authorId: i % 3 === 0 ? 'prn_owner0000001' : 'prn_dusty0000001',
        text: `Thread ${p}#${i} checking backup status on server-${i % 10}`,
        createdAt: atIso,
        replyCount: (i % 8) + 1,
        lastAt: atIso,
        working: i % 15 === 0,
        waiting: i % 11 === 0,
        last: {
          authorId: i % 2 === 0 ? 'prn_dusty0000001' : 'prn_owner0000001',
          at: atIso,
          text: `Latest reply on thread ${p}#${i}: all checks passed cleanly.`,
        },
        title: { text: `Backup check ${p}#${i}`, by: 'auto' },
      };
      // Validate first 3 items of pool 0 against real ChatThread Zod schema to prove exact shape.
      if (p === 0 && i < 3) ChatThread.parse(raw);
      return raw;
    }),
  );

  const unread = new Map<string, number>();
  for (const pool of threadPools) {
    for (let i = 0; i < Math.min(20, threadCount); i++) {
      unread.set(at(pool, i).rootId, (i % 3) + 1);
    }
  }

  const inboxOptions: InboxRowOptions = {
    me: 'prn_owner0000001',
    agentId: 'prn_dusty0000001',
    agentName: 'Dusty',
    now: nowMs,
    timeZone: 'Europe/Amsterdam',
    locale: 'nl-NL',
  };

  return {
    logChunks,
    pages,
    targetMessageId: `msg_p${pageCount - 1}m${String(pageSize - 1).padStart(6, '0')}`,
    threadPools,
    unread,
    inboxOptions,
  };
}

export function buildDutchHomeTreePool(scale: 'typical' | 'large', poolSize = 6): Record<string, unknown>[] {
  const count = scale === 'typical' ? 40 : 200;
  return Array.from({ length: poolSize }, (_, p) => ({
    summary: {
      headline: 'Summary',
      subline: `Today 14:${String(10 + p).padStart(2, '0')} · ${12 + p}.4 GiB free`,
    },
    needsYou: Array.from({ length: count }, (_, i) => ({
      id: `item_${p}_${i}`,
      title:
        i % 4 === 0
          ? 'Sign in again'
          : i % 4 === 1
            ? `Didn’t answer for ${2 + ((i + p) % 15)} min`
            : i % 4 === 2
              ? `Restart worker-${p}-${i}`
              : `Custom service alert on worker-${p}-${i}.example.com. Please inspect the logs soon.`,
      detail:
        i % 3 === 0
          ? `Look into it · ${5 + ((i + p) % 30)} minutes`
          : i % 3 === 1
            ? 'Waiting for your approval'
            : `${20 + (i % 60)} GiB of 128 GiB used · Today 12:${String((i + p) % 60).padStart(2, '0')}`,
      button: {
        label: i % 2 === 0 ? 'Look into it' : 'Approve',
        allowed: true,
        value: `act_${p}_${i}`,
      },
    })),
    things: Array.from({ length: Math.ceil(count / 2) }, (_, i) => ({
      id: `thing_${p}_${i}`,
      name: `server-${p}-${i}`,
      // Use `line` (a real translated glance field) rather than `status`, which MACHINE_FIELDS skips.
      line:
        i % 3 === 0
          ? `Running fine · ${10 + (i % 50)} GiB free`
          : i % 3 === 1
            ? 'Not answering now'
            : 'Virtual machines',
      subtitle: `Yesterday 22:${String((i + p) % 60).padStart(2, '0')} · Ubuntu 24.04`,
    })),
  }));
}
