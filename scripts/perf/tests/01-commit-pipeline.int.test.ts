/**
 * Path 1 equivalence: the lean pipeline (1a) and group commit (1b) sign exactly as noble does, keep one unbroken hash
 * chain under concurrency, isolate a failing command inside a batch, and keep a sent message searchable at once.
 * Needs Postgres: the chain, savepoints and the search index are the database's.
 */
import {
  generateKeypair,
  hexToBytes,
  publicKeyOf,
  signBytes,
  signEnvelope,
  verifyChain,
} from '@whombat/core';
import { asc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { rowToSignedEvent } from '../../../apps/server/src/audit/events.ts';
import { runLogLines } from '../../../apps/server/src/commands/agent-runs.ts';
import { sendMessage } from '../../../apps/server/src/commands/messages.ts';
import { holdsBurrowLock } from '../../../apps/server/src/commit/lock-scope.ts';
import { defineCommand } from '../../../apps/server/src/commit/types.ts';
import { burrows, events, principals, searchDocuments } from '../../../apps/server/src/db/schema/index.ts';
import { ApiError } from '../../../apps/server/src/lib/errors.ts';
import { loadPrincipalRow } from '../../../apps/server/src/read/principals.ts';
import { search } from '../../../apps/server/src/read/search.ts';
import { createPerfDb, type PerfDbHandle } from '../lib/pg-lease.ts';
import { SeededRng } from '../lib/prng.ts';
import {
  type CommitWorld,
  GroupCommitter,
  LeanPipeline,
  NativeKeyCache,
  nativeKeyFromSeed,
  nativeSignBytes,
  nativeSignEnvelope,
  openCommitWorld,
} from '../prototypes/01-commit-pipeline.ts';

// The services reach the agent runtime, two of whose `@whombat/digger/…` imports name exports the perf config's source
// alias can't resolve. Nothing here signs in or runs the assistant, so those two modules are stubbed.
vi.mock('../../../packages/agent-runtime/src/providers/login/chatgpt-own.ts', () => ({}));
vi.mock('../../../packages/agent-runtime/src/digger/index.ts', () => ({}));

/** RFC 8032 section 7.1, tests 1 to 3: secret seed, public key, message, signature. */
const RFC8032 = [
  {
    seedHex: '9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60',
    public: 'd75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a',
    message: '',
    signature:
      'e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e065224901555fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b',
  },
  {
    seedHex: '4ccd089b28ff96da9db6c346ec114e0f5b8a319f35aba624da8cf6ed4fb8a6fb',
    public: '3d4017c3e843895a92b70aa74d1b7ebc9c982ccf2ec4968cc0cd55f12af4660c',
    message: '72',
    signature:
      '92a009a9f0d4cab8720e820b5f642540a2b27b5416503f8fb3762223ebdb69da085ac1e43e15996e458f3613d0f11d8c387b2eaeb4302aeeb00d291612bb0c00',
  },
  {
    seedHex: 'c5aa8df43f9f837bedb7442f31dcb7b166d38535076f094b85ce3a2e0b4458f7',
    public: 'fc51cd8e6218a1a38da47ed00230f0580816ed13ba3303ac5deb911548908025',
    message: 'af82',
    signature:
      '6291d657deec24024827e69c3abe01a30ce548a284743a445e3680d7db5ac3ac18ff9b538d16f290ae67f760984dc6594a7c15e9716ed28dc027beceea1ec40a',
  },
];

let handle: PerfDbHandle;
let world: CommitWorld;
/** Every public key a principal signed with during the suite (a rotation adds one). */
const keysByActor = new Map<string, string[]>();

async function rememberKeys(): Promise<void> {
  const rows = await world.services.db
    .select({ id: principals.id, publicKey: principals.publicKey })
    .from(principals);
  for (const r of rows) {
    const list = keysByActor.get(r.id) ?? [];
    if (!list.includes(r.publicKey)) list.push(r.publicKey);
    keysByActor.set(r.id, list);
  }
}

async function burrowChain() {
  const rows = await world.services.db
    .select()
    .from(events)
    .where(eq(events.burrowId, world.burrowId))
    .orderBy(asc(events.seq));
  return rows.map(rowToSignedEvent);
}

async function expectWholeChain(): Promise<number> {
  await world.services.background.settle();
  const chain = await burrowChain();
  chain.forEach((e, i) => {
    expect(e.seq).toBe(i + 1);
  });
  const verdict = verifyChain(chain, { keysOf: (id) => keysByActor.get(id), burrowId: world.burrowId });
  expect(verdict.failures).toEqual([]);
  expect(verdict.ok).toBe(true);
  return chain.length;
}

function runLog(i: number) {
  return { run: world.runNumber, lines: [`$ step ${i}`, `✓ step ${i} passed`] };
}

beforeAll(async () => {
  handle = await createPerfDb('perf_commit_test', 10);
  world = await openCommitWorld(handle);
  await rememberKeys();
});

afterAll(async () => {
  await world?.close();
  await handle?.drop();
});

describe('native Ed25519 signing', () => {
  it('matches the RFC 8032 vectors and noble byte for byte', () => {
    for (const v of RFC8032) {
      const key = nativeKeyFromSeed(v.seedHex);
      expect(key.publicKey).toBe(v.public);
      expect(publicKeyOf(v.seedHex)).toBe(v.public);
      const message = hexToBytes(v.message);
      expect(nativeSignBytes(message, key.privateKey)).toBe(v.signature);
      expect(signBytes(message, v.seedHex)).toBe(v.signature);
    }
    const rng = new SeededRng(0x8032);
    for (let i = 0; i < 64; i++) {
      const pair = generateKeypair();
      const message = rng.bytes(rng.int(0, 300));
      const key = nativeKeyFromSeed(pair.secretKey);
      expect(key.publicKey).toBe(pair.publicKey);
      expect(nativeSignBytes(message, key.privateKey)).toBe(signBytes(message, pair.secretKey));
    }
  });

  it('signs real envelopes exactly as signEnvelope does', async () => {
    const chain = await burrowChain();
    expect(chain.length).toBeGreaterThan(5);
    const rows = await world.services.db.select().from(principals);
    const secrets = new Map(rows.map((r) => [r.id, world.services.custody.decrypt(r.id, r.secretKeyEnc)]));
    for (const event of chain) {
      const secret = secrets.get(event.actorId);
      if (!secret) continue;
      const native = nativeSignEnvelope(event, nativeKeyFromSeed(secret));
      const noble = signEnvelope(event, secret);
      expect(native).toEqual(noble);
      expect(native.sig).toBe(event.sig);
      expect(native.hash).toBe(event.hash);
    }
  });

  it('keys the cache by principal and stored key, so a rotated key is a new entry', () => {
    const custody = world.services.custody;
    const cache = new NativeKeyCache(custody);
    const first = custody.newPrincipalKeys('prn_rotating');
    const second = custody.newPrincipalKeys('prn_rotating');
    const a = cache.keyFor('prn_rotating', first.secretKeyEnc);
    expect(cache.keyFor('prn_rotating', first.secretKeyEnc)).toBe(a);
    const b = cache.keyFor('prn_rotating', second.secretKeyEnc);
    expect(a.publicKey).toBe(first.publicKey);
    expect(b.publicKey).toBe(second.publicKey);
    expect(b.publicKey).not.toBe(a.publicKey);
    expect(cache.size).toBe(2);
    expect(() => cache.keyFor('prn_other', first.secretKeyEnc)).toThrow();
  });
});

describe('the lean pipeline (1a)', () => {
  it('makes a sent message searchable inside its own commit', async () => {
    const lean = new LeanPipeline(world.services);
    const word = 'quokkazebra';
    const res = await lean.commit(
      sendMessage,
      { conversationId: world.conversationId, text: `The ${word} invoice goes out on Friday.` },
      { burrowId: world.burrowId, actorId: world.personId },
    );
    expect(res.status).toBe('ok');
    if (res.status !== 'ok') return;
    expect(lean.stats.droppedIndexHooks).toBe(1);
    expect(lean.stats.inTxIndexed).toBeGreaterThanOrEqual(1);
    // No settle: what the commit returned with is already in the index.
    const [doc] = await world.services.db
      .select({ id: searchDocuments.id })
      .from(searchDocuments)
      .where(eq(searchDocuments.id, res.result.id));
    expect(doc?.id).toBe(res.result.id);
    const [burrow] = await world.services.db.select().from(burrows).where(eq(burrows.id, world.burrowId));
    const viewer = await loadPrincipalRow(world.services.db, world.personId);
    if (!burrow || !viewer) throw new Error('seeded world missing');
    const found = await search(
      world.services.db,
      viewer,
      burrow,
      { q: word, type: 'all', limit: 10 },
      new Date(),
    );
    expect(found.results.map((r) => r.id)).toContain(res.result.id);
  });

  it('keeps one unbroken chain under concurrent writers', async () => {
    const lean = new LeanPipeline(world.services);
    const writes = Array.from({ length: 24 }, (_, i) =>
      i % 3 === 0
        ? lean.commit(
            sendMessage,
            { conversationId: world.conversationId, text: `Concurrent note ${i}` },
            { burrowId: world.burrowId, actorId: world.personId },
          )
        : lean.commit(runLogLines, runLog(i), { burrowId: world.burrowId, actorId: world.agentId }),
    );
    const results = await Promise.all(writes);
    expect(results.every((r) => r.status === 'ok')).toBe(true);
    expect(lean.queue.maxDepth).toBeGreaterThan(1);
    await expectWholeChain();
  });

  it('refuses a revoked principal even with its key cached', async () => {
    const lean = new LeanPipeline(world.services);
    const send = () =>
      lean.commit(
        sendMessage,
        { conversationId: world.conversationId, text: 'Before and after a revocation.' },
        { burrowId: world.burrowId, actorId: world.personId },
      );
    expect((await send()).status).toBe('ok');
    expect(lean.keys?.size).toBe(1);
    await world.services.db
      .update(principals)
      .set({ revokedAt: new Date() })
      .where(eq(principals.id, world.personId));
    try {
      await expect(send()).rejects.toMatchObject({ code: 'forbidden' });
    } finally {
      await world.services.db
        .update(principals)
        .set({ revokedAt: null })
        .where(eq(principals.id, world.personId));
    }
  });

  it('signs with the new key after a rotation', async () => {
    const lean = new LeanPipeline(world.services);
    const send = () =>
      lean.commit(
        sendMessage,
        { conversationId: world.conversationId, text: 'Signed around a key rotation.' },
        { burrowId: world.burrowId, actorId: world.personId },
      );
    const before = await send();
    const rotated = world.services.custody.newPrincipalKeys(world.personId);
    await world.services.db
      .update(principals)
      .set({
        publicKey: rotated.publicKey,
        fingerprint: rotated.fingerprint,
        secretKeyEnc: rotated.secretKeyEnc,
      })
      .where(eq(principals.id, world.personId));
    await rememberKeys();
    const after = await send();
    if (before.status !== 'ok' || after.status !== 'ok') throw new Error('sends failed');
    const signerOf = async (id: string) => {
      const [row] = await world.services.db
        .select({ signer: events.signer })
        .from(events)
        .where(eq(events.id, id));
      return row?.signer;
    };
    expect(await signerOf(after.eventIds[0] as string)).toBe(rotated.publicKey);
    expect(await signerOf(before.eventIds[0] as string)).not.toBe(rotated.publicKey);
    expect(lean.keys?.size).toBe(2);
    await expectWholeChain();
  });
});

describe('group commit (1b)', () => {
  const lockSeen: boolean[] = [];
  const probe = defineCommand({
    name: 'perf_probe',
    schema: z.object({ tag: z.string(), fail: z.boolean() }),
    async apply(_tx, ctx, input) {
      lockSeen.push(holdsBurrowLock());
      const event = await ctx.emit({
        type: 'run.log',
        kind: 'Code',
        text: null,
        where: 'probe',
        payload: { tag: input.tag },
      });
      if (input.fail) throw new ApiError('conflict', `probe ${input.tag} failed`);
      return { eventId: event.id };
    },
  });

  it('keeps one unbroken chain with batched run_log writers', async () => {
    const lean = new LeanPipeline(world.services);
    const group = new GroupCommitter(lean);
    const results = await Promise.all(
      Array.from({ length: 30 }, (_, i) =>
        group.commit(runLogLines, runLog(i), { burrowId: world.burrowId, actorId: world.agentId }),
      ),
    );
    expect(results.every((r) => r.status === 'ok')).toBe(true);
    const counts = results.map((r) => (r.status === 'ok' ? r.result.logCount : -1));
    expect(new Set(counts).size).toBe(30);
    expect(Math.max(...group.batchSizes)).toBeGreaterThan(1);
    expect(Math.max(...group.batchSizes)).toBeLessThanOrEqual(12);
    await expectWholeChain();
  });

  it('rolls back only the failing command of a batch, holding the lock in every follower', async () => {
    const lean = new LeanPipeline(world.services);
    const group = new GroupCommitter(lean, {
      eligible: (name) => name === 'perf_probe' || name === 'run_log',
    });
    lockSeen.length = 0;
    const before = (await burrowChain()).length;
    const tags = ['a', 'b', 'c', 'd', 'e'];
    const settled = await Promise.allSettled(
      tags.map((tag) =>
        group.commit(probe, { tag, fail: tag === 'c' }, { burrowId: world.burrowId, actorId: world.agentId }),
      ),
    );
    expect(group.batchSizes).toEqual([5]);
    expect(lockSeen).toEqual([true, true, true, true, true]);
    expect(settled.map((s) => s.status)).toEqual([
      'fulfilled',
      'fulfilled',
      'rejected',
      'fulfilled',
      'fulfilled',
    ]);
    const failed = settled[2] as PromiseRejectedResult;
    expect(failed.reason).toBeInstanceOf(ApiError);
    const total = await expectWholeChain();
    expect(total).toBe(before + 4);
    const tagsStored = (await burrowChain())
      .slice(before)
      .map((e) => (e.payload as { tag?: string }).tag)
      .filter(Boolean);
    expect(tagsStored).toEqual(['a', 'b', 'd', 'e']);
  });

  it('coalesced durable run_log keeps chain integrity, per-caller logCount, and respects maintenance writesHeld', async () => {
    const lean = new LeanPipeline(world.services, { synchronousCommit: 'on' });
    const group = new GroupCommitter(lean, { coalesce: true });
    const beforeChain = (await burrowChain()).length;

    const results = await Promise.all(
      Array.from({ length: 8 }, (_, i) =>
        group.commit(runLogLines, runLog(100 + i), { burrowId: world.burrowId, actorId: world.agentId }),
      ),
    );
    expect(results.every((r) => r.status === 'ok')).toBe(true);
    const counts = results.map((r) => (r.status === 'ok' ? r.result.logCount : -1));
    // Every caller gets its own distinct monotonically advancing logCount even inside a coalesced event.
    expect(new Set(counts).size).toBe(8);
    expect(counts).toEqual([...counts].sort((a, b) => a - b));
    const afterChain = await expectWholeChain();
    expect(afterChain - beforeChain).toBeLessThan(8);
    expect(afterChain - beforeChain).toBeGreaterThanOrEqual(1);

    // While maintenance holds writes mid-transaction, coalescing must NOT merge followers into the open batch.
    const heldGroup = new GroupCommitter(lean, { coalesce: true });
    const p1 = heldGroup.commit(runLogLines, runLog(200), {
      burrowId: world.burrowId,
      actorId: world.agentId,
    });
    const p2 = heldGroup.commit(runLogLines, runLog(201), {
      burrowId: world.burrowId,
      actorId: world.agentId,
    });
    // p1 synchronously passed dbWrite's barrier and is awaiting Postgres BEGIN/lock; hold writes now so p2 cannot merge.
    world.services.maintenance.drain('test-backup', new Date(), {
      requestId: 'test-backup',
      scope: 'writes',
    });
    try {
      const r1 = await p1;
      expect(r1.status).toBe('ok');
      expect(heldGroup.heldSkips).toBeGreaterThanOrEqual(1);
      expect((await burrowChain()).length).toBe(afterChain + 1);
    } finally {
      world.services.maintenance.resume('test-backup');
    }
    const r2 = await p2;
    expect(r2.status).toBe('ok');
    expect(await expectWholeChain()).toBe(afterChain + 2);
  });
});
