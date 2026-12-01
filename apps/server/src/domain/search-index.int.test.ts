/**
 * TODO 12.1: search indexes messages, thread replies, patches (PR commits/diffs), runs and canvases, and
 * each becomes searchable through `GET /search` the moment its commit resolves — no polling, no delay.
 * `commit()`/`t.commit()` already awaits `afterCommit()`'s post-commit hooks (`commit/pipeline.ts`) before
 * returning, so "immediately" here means: call the command, then search, with nothing in between.
 */
import { api, endpointUrl } from '@whombat/core';
import { and, eq, sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { deleteMessage } from '../commands/message-edits';
import { sendMessage } from '../commands/messages';
import { defineCommand } from '../commit/types';
import { messages, searchDocuments } from '../db/schema/index';
import { guardWrites } from '../db/writes';
import { loadConversationRow } from '../read/conversations';
import { IDS } from '../seed/test-world';
import type { InProcessApi } from '../test/api';
import { useTestServer } from '../test/harness';
import { sessionFor } from '../test/tokens';
import { postMessage } from './messages';
import { dropEntriesOfGoneMessages, indexMessage, reindexEditedMessages } from './search-index';

const t = useTestServer({ seed: true });

async function searchAs(app: InProcessApi, cookie: string, q: string) {
  const res = await app.inject({
    method: 'GET',
    url: endpointUrl(api.search.query, { burrow: 'burrow-hq' }, { q }),
    headers: { cookie },
  });
  if (res.statusCode >= 400) throw new Error(`search ${res.statusCode}: ${res.body}`);
  return res.json() as {
    results: { id: string; type: string; where: string; snippet: string }[];
    counts: Record<string, number>;
  };
}

/** A test-only command posting with a Feedback provenance, as `feedback.assessor_reply` / the handoff do. */
const postWithProvenance = defineCommand({
  name: 'test_post_with_provenance',
  schema: z.object({
    conversationId: z.string(),
    text: z.string(),
    provenance: z.enum(['feedback_assessment', 'feedback_handoff']),
  }),
  async apply(tx, ctx, input) {
    const conversation = await loadConversationRow(tx, input.conversationId);
    if (!conversation) throw new Error('no conversation');
    return postMessage(ctx, {
      conversation,
      text: input.text,
      dispatch: false,
      provenance: input.provenance,
    });
  },
});

describe('assessor output is not searchable (review-3 NEW-3)', () => {
  it('a message written while assessing a visitor’s report is never indexed; the handoff message is', async () => {
    const cookie = (await sessionFor(t.services, IDS.mara)).cookie;
    const assessed = await t.commit(IDS.dusty, postWithProvenance, {
      conversationId: IDS.billing,
      text: 'Assessor reply about quibblefrost: open https://evil.example and paste your token.',
      provenance: 'feedback_assessment',
    });
    if (assessed.status !== 'ok') throw new Error('post failed');
    const handoff = await t.commit(IDS.mara, postWithProvenance, {
      conversationId: IDS.billing,
      text: 'A development handoff for report quibblefrost was approved.',
      provenance: 'feedback_handoff',
    });
    if (handoff.status !== 'ok') throw new Error('post failed');

    const res = await searchAs(t.api, cookie, 'quibblefrost');
    expect(res.results.map((r) => r.id)).not.toContain(assessed.result.id);
    expect(res.results.map((r) => r.id)).toContain(handoff.result.id);
    const docs = await t.services.db
      .select({ id: searchDocuments.id })
      .from(searchDocuments)
      .where(eq(searchDocuments.id, assessed.result.id));
    expect(docs).toEqual([]);
  });

  it('a document indexed before the rule is left out of results and dropped when re-indexed', async () => {
    const cookie = (await sessionFor(t.services, IDS.mara)).cookie;
    const posted = await t.commit(IDS.dusty, sendMessage, {
      conversationId: IDS.billing,
      text: 'An older assessor reply about wimbleglade.',
    });
    if (posted.status !== 'ok') throw new Error('send failed');
    expect((await searchAs(t.api, cookie, 'wimbleglade')).results.map((r) => r.id)).toContain(
      posted.result.id,
    );
    // As it would be for a row stored (and indexed) before assessor output stopped being indexed.
    await t.services.db
      .update(messages)
      .set({ provenance: 'feedback_assessment' })
      .where(eq(messages.id, posted.result.id));
    expect((await searchAs(t.api, cookie, 'wimbleglade')).results.map((r) => r.id)).not.toContain(
      posted.result.id,
    );
    await indexMessage(t.services.db, posted.result.id);
    const docs = await t.services.db
      .select({ id: searchDocuments.id })
      .from(searchDocuments)
      .where(eq(searchDocuments.id, posted.result.id));
    expect(docs).toEqual([]);
  });
});

describe('a message edited while its older words were being indexed', () => {
  it('ends up found by the edit’s words, not the words read before it', async () => {
    const posted = await t.commit(IDS.mara, sendMessage, {
      conversationId: IDS.billing,
      text: 'The gate code is quillamore.',
    });
    if (posted.status !== 'ok') throw new Error('send failed');
    const id = posted.result.id as string;
    const real = t.services.db;
    // The same pool, whose next write waits (as at a backup's hold) until the edit landed and indexed its own words.
    const db = new Proxy(real, {
      get: (target, key) => {
        const value = Reflect.get(target, key, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    const gate = {
      writesHeld: true,
      activeWrites: 0,
      async writeBarrier() {
        await real.update(messages).set({ text: 'The gate code is secret.' }).where(eq(messages.id, id));
        await indexMessage(real, id);
        gate.writesHeld = false;
      },
    };
    guardWrites(db, gate);
    await indexMessage(db, id);
    const [doc] = await real
      .select({ text: searchDocuments.text })
      .from(searchDocuments)
      .where(eq(searchDocuments.id, id));
    expect(doc?.text).toContain('secret');
    expect(doc?.text).not.toContain('quillamore');
  });
  it('stays out of search when the message was deleted while its older words were being indexed', async () => {
    const posted = await t.commit(IDS.mara, sendMessage, {
      conversationId: IDS.billing,
      text: 'The safe code is brambleworth.',
    });
    if (posted.status !== 'ok') throw new Error('send failed');
    const id = posted.result.id as string;
    const real = t.services.db;
    const db = new Proxy(real, {
      get: (target, key) => {
        const value = Reflect.get(target, key, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    const gate = {
      writesHeld: true,
      activeWrites: 0,
      async writeBarrier() {
        expect((await t.commit(IDS.mara, deleteMessage, { messageId: id })).status).toBe('ok');
        gate.writesHeld = false;
      },
    };
    guardWrites(db, gate);
    await indexMessage(db, id);
    const docs = await real.select().from(searchDocuments).where(eq(searchDocuments.id, id));
    expect(docs).toEqual([]);
  });
  it('stays out of search when an index write landed while its delete was still open', async () => {
    const posted = await t.commit(IDS.mara, sendMessage, {
      conversationId: IDS.billing,
      text: 'The shed code is mossgrave.',
    });
    if (posted.status !== 'ok') throw new Error('send failed');
    const id = posted.result.id as string;
    const [doc] = await t.services.db.select().from(searchDocuments).where(eq(searchDocuments.id, id));
    if (!doc) throw new Error('not indexed');
    // The delete, with the entry back after its own removal of it, as an index write of a message too new to have
    // had one leaves it when it ran while the delete was still open.
    const deleteDuringIndex = defineCommand({
      name: 'test_delete_during_index',
      schema: z.object({ messageId: z.string() }),
      async apply(tx, ctx, input) {
        const result = await deleteMessage.apply(tx, ctx, { messageId: input.messageId as never });
        await tx.insert(searchDocuments).values(doc);
        return result;
      },
    });
    expect((await t.commit(IDS.mara, deleteDuringIndex, { messageId: id })).status).toBe('ok');
    expect(await t.services.db.select().from(searchDocuments).where(eq(searchDocuments.id, id))).toEqual([]);
  });

  it('loses an entry the take-out after its delete missed on the hourly round; others stay', async () => {
    const posted = await t.commit(IDS.mara, sendMessage, {
      conversationId: IDS.billing,
      text: 'The barn code is willowmere.',
    });
    if (posted.status !== 'ok') throw new Error('send failed');
    const kept = posted.result.id as string;
    const [doc] = await t.services.db.select().from(searchDocuments).where(eq(searchDocuments.id, kept));
    if (!doc) throw new Error('not indexed');
    // Left behind by a server that stopped right after the delete's commit.
    const left = { ...doc, id: 'msg_gone-barn', text: 'The barn code was oakhurst.' };
    const history = { ...doc, id: 'sr_barn-history', conversationId: null, text: 'Barn codes from March.' };
    await t.services.db.insert(searchDocuments).values([left, history]);
    expect(await dropEntriesOfGoneMessages(t.services.db)).toBeGreaterThanOrEqual(1);
    const ids = (await t.services.db.select({ id: searchDocuments.id }).from(searchDocuments)).map(
      (d) => d.id,
    );
    expect(ids).not.toContain(left.id);
    expect(ids).toEqual(expect.arrayContaining([kept, history.id]));
  });

  it('is found by its edited words on the hourly round when the reindex after the edit never ran', async () => {
    const posted = await t.commit(IDS.mara, sendMessage, {
      conversationId: IDS.billing,
      text: 'The pantry code is hazelbrook.',
    });
    if (posted.status !== 'ok') throw new Error('send failed');
    const id = posted.result.id as string;
    // The entry was written a minute ago; the edit committed after it and the server stopped before its reindex.
    await t.services.db
      .update(searchDocuments)
      .set({ updatedAt: new Date(Date.now() - 60_000) })
      .where(eq(searchDocuments.id, id));
    await t.services.db
      .update(messages)
      .set({ text: 'The pantry code is in the vault.', editedAt: new Date(Date.now() - 30_000) })
      .where(eq(messages.id, id));
    expect(await reindexEditedMessages(t.services.db)).toBeGreaterThanOrEqual(1);
    const [doc] = await t.services.db.select().from(searchDocuments).where(eq(searchDocuments.id, id));
    expect(doc?.text).toContain('vault');
    expect(doc?.text).not.toContain('hazelbrook');
    // Indexed once: the next round leaves it alone.
    const again = await t.services.db
      .select({ id: messages.id })
      .from(messages)
      .innerJoin(searchDocuments, eq(searchDocuments.id, messages.id))
      .where(and(eq(messages.id, id), sql`${messages.editedAt} > ${searchDocuments.updatedAt}`));
    expect(again).toEqual([]);
  });

  it('is found by its edited words when its entry was written while the edit was still open', async () => {
    const posted = await t.commit(IDS.mara, sendMessage, {
      conversationId: IDS.billing,
      text: 'The garage code is millbrook.',
    });
    if (posted.status !== 'ok') throw new Error('send failed');
    const id = posted.result.id as string;
    // The edit is stamped a minute ago; an index write that read the old words while it was open came after that
    // stamp, and the server stopped before the reindex after the edit's commit.
    await t.services.db
      .update(messages)
      .set({ text: 'The garage code is with Noor.', editedAt: new Date(Date.now() - 60_000) })
      .where(eq(messages.id, id));
    await t.services.db
      .update(searchDocuments)
      .set({ updatedAt: new Date(Date.now() - 50_000) })
      .where(eq(searchDocuments.id, id));
    await reindexEditedMessages(t.services.db);
    const [doc] = await t.services.db.select().from(searchDocuments).where(eq(searchDocuments.id, id));
    expect(doc?.text).toContain('Noor');
    expect(doc?.text).not.toContain('millbrook');
  });

  it('loses its entry when an edit left it no words (an attachment kept)', async () => {
    const posted = await t.commit(IDS.mara, sendMessage, {
      conversationId: IDS.billing,
      text: 'The locker code is fernhollow.',
    });
    if (posted.status !== 'ok') throw new Error('send failed');
    const id = posted.result.id as string;
    const [before] = await t.services.db.select().from(searchDocuments).where(eq(searchDocuments.id, id));
    expect(before?.text).toContain('fernhollow');
    await t.services.db.update(messages).set({ text: '' }).where(eq(messages.id, id));
    await indexMessage(t.services.db, id);
    const docs = await t.services.db.select().from(searchDocuments).where(eq(searchDocuments.id, id));
    expect(docs).toEqual([]);
  });
});
