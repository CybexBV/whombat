/**
 * A Finance answer's words and its Finance mark are read together (`financeMarked`, `financeOrGone` in
 * `finance-mark.ts`): when the owner deletes the answer right after something read its words, what that read hands on
 * (an automation step's output, a share link's copy, the assistant's read of a thread, what starts an automation) is
 * still the fixed line, never the words. An ordinary message still passes.
 * Needs Postgres: the race is between two queries and a delete through the commit pipeline, on real rows.
 */
import { IDLE_EXECUTION, newId } from '@whombat/core';
import { eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import type { AgentAuth } from '../auth/agent-tokens';
import { eventFacts } from '../automations/engine/event-facts';
import { dispatchResult } from '../automations/steps/dispatch-agent';
import type { AutomationStepRow } from '../automations/store';
import { deleteMessage } from '../commands/message-edits';
import { sendMessage } from '../commands/messages';
import { approvals, type events, messages } from '../db/schema/index';
import { financeSetEnabled } from '../finance/commands/settings';
import { callTool } from '../mcp/server';
import { IDS, TEST_BURROW_ID } from '../seed/test-world';
import { loadShareThread } from '../shares/snapshot';
import { deletedAfterRead } from '../test/deleted-after-read';
import { useTestServer } from '../test/harness';
import { agentTokenFor } from '../test/tokens';
import { withToolActivity } from './activity-mcp';

const t = useTestServer({ seed: true });
const CHAT = IDS.dmDusty;
const FIGURE = '€4.321,00';

async function said(text: string, threadRootId?: string): Promise<string> {
  const res = await t.commit(IDS.mara, sendMessage, {
    conversationId: CHAT,
    text,
    ...(threadRootId ? { threadRootId } : {}),
  });
  if (res.status !== 'ok') throw new Error(`not posted: ${res.status}`);
  return res.result.id;
}

/** A turn of Dusty's in a new thread of the owner's Chat, woken by the owner's words. */
async function turn(): Promise<AgentAuth & { root: string }> {
  const root = await said('How are my books?');
  const { dispatchId } = await agentTokenFor(t.services, t.burrowId, IDS.dusty, CHAT, {
    trigger: 'dm',
    messageId: root,
    threadRootId: root,
  });
  return { dispatchId, agentId: IDS.dusty, burrowId: t.burrowId, root };
}

/** The assistant's answer in its thread, after reading the books when `books`. */
async function answer(auth: AgentAuth & { root: string }, text: string, books: boolean) {
  if (books) {
    const read = await withToolActivity(t.services, auth, 'finance_overview', {}, () =>
      callTool(t.services, auth, 'finance_overview', {}),
    );
    expect(read.isError).not.toBe(true);
  }
  const res = await callTool(t.services, auth, 'reply_in_thread', { messageId: auth.root, text });
  expect(res.isError, JSON.stringify(res.structuredContent)).not.toBe(true);
  const id = (res.structuredContent as { messageId: string }).messageId;
  const [row] = await t.services.db.select().from(messages).where(eq(messages.id, id));
  if (!row) throw new Error('no message');
  expect(row.finance).toBe(books);
  return row;
}

/** The owner deletes the message, as from their phone. */
async function deleted(messageId: string): Promise<void> {
  const res = await t.commit(IDS.mara, deleteMessage, { messageId });
  if (res.status !== 'ok') throw new Error(`not deleted: ${res.status}`);
}

/** The agent step that woke the turn, as the automation collector reads it. */
const stepOf = (auth: AgentAuth & { root: string }) =>
  ({ promptMessageId: auth.root, dispatchId: auth.dispatchId, output: null }) as unknown as AutomationStepRow;

beforeAll(async () => {
  await t.commit(IDS.mara, financeSetEnabled, { enabled: true });
});

describe('a deleted Finance answer keeps its mark on words already read', () => {
  it('an automation step collects the line when the reply goes right after it was read', async () => {
    const books = await turn();
    const secret = await answer(books, `You owe ${FIGURE}.`, true);
    const race = deletedAfterRead(t.services);
    race.arm(secret.id, () => deleted(secret.id));
    const result = await dispatchResult(race.db, stepOf(books), IDS.dusty);
    expect(race.fired()).toBe(true);
    expect(result.messageIds).toEqual([secret.id]);
    expect(JSON.stringify(result)).not.toContain(FIGURE);
    expect(result.reply).toContain('Finance');
    expect(result.attachmentIds).toEqual([]);
  });

  it('an ordinary reply still reaches the step, also when it goes right after it was read', async () => {
    const plain = await turn();
    const reply = await answer(plain, 'Tea is ready.', false);
    expect((await dispatchResult(t.services.db, stepOf(plain), IDS.dusty)).reply).toBe('Tea is ready.');
    const race = deletedAfterRead(t.services);
    race.arm(reply.id, () => deleted(reply.id));
    const result = await dispatchResult(race.db, stepOf(plain), IDS.dusty);
    expect(race.fired()).toBe(true);
    expect(result.reply).toBe('Tea is ready.');
  });

  it('a share link’s copy shows the line when the answer goes right after the thread was read', async () => {
    const books = await turn();
    const secret = await answer(books, `You owe ${FIGURE}.`, true);
    const race = deletedAfterRead(t.services);
    race.arm(secret.id, () => deleted(secret.id));
    const thread = await loadShareThread(race.db, t.burrowId, IDS.mara, { rootId: books.root });
    expect(race.fired()).toBe(true);
    expect(JSON.stringify(thread.shown.map((m) => m.row.text))).not.toContain(FIGURE);
    expect(thread.shown.find((m) => m.row.id === secret.id)?.row.text).toContain('Finance');
  });

  it('the assistant reading the thread from elsewhere gets the line when the answer goes right after the read', async () => {
    const books = await turn();
    const secret = await answer(books, `You owe ${FIGURE}.`, true);
    const elsewhere = await turn();
    const race = deletedAfterRead(t.services);
    race.arm(secret.id, () => deleted(secret.id));
    const res = await callTool(race.services, elsewhere, 'read_conversation', {
      conversationId: CHAT,
      threadRootId: books.root,
      limit: 50,
    });
    expect(res.isError, JSON.stringify(res.structuredContent)).not.toBe(true);
    expect(race.fired()).toBe(true);
    const read = (res.structuredContent as { messages: { id: string; text: string }[] }).messages;
    expect(read.some((m) => m.id === secret.id)).toBe(true);
    expect(JSON.stringify(read)).not.toContain(FIGURE);
  });

  it('a Finance card deleted right after it was read starts no automation; an ordinary message does', async () => {
    const [card] = await t.services.db
      .insert(approvals)
      .values({
        id: newId('approval'),
        burrowId: TEST_BURROW_ID,
        number: 900_101,
        requesterId: IDS.dusty,
        keyId: 'billing.write',
        action: {
          type: 'custom',
          params: { name: 'post a booking in Finance', keyId: 'billing.write', data: { finance: 'post' } },
        },
        title: 'Post a booking',
        question: 'Post this booking?',
        target: 'Finance',
        whatHappens: [],
        explainer: '',
        summary: '',
        conditions: [],
        // Answered: a card still waiting holds work, so it can't be deleted.
        state: 'declined',
        execution: IDLE_EXECUTION,
        conversationId: CHAT,
        createdAt: new Date(),
      })
      .returning();
    if (!card) throw new Error('no card');
    const asked = await turn();
    const [cardMessage] = await t.services.db
      .insert(messages)
      .values({
        id: newId('message'),
        burrowId: TEST_BURROW_ID,
        conversationId: CHAT,
        authorId: IDS.dusty,
        createdAt: new Date(),
        text: `Post the booking of ${FIGURE}?`,
        threadRootId: asked.root,
        card: { kind: 'approval', approvalId: card.id },
      })
      .returning();
    if (!cardMessage) throw new Error('no card message');
    const posted = (messageId: string) =>
      ({
        id: newId('event'),
        type: 'message.posted',
        actorId: IDS.dusty,
        payload: { messageId },
      }) as unknown as typeof events.$inferSelect;
    const race = deletedAfterRead(t.services);
    race.arm(cardMessage.id, () => deleted(cardMessage.id));
    expect(await eventFacts(race.db, posted(cardMessage.id))).toBeNull();
    expect(race.fired()).toBe(true);

    const plain = await answer(await turn(), 'Tea is ready.', false);
    expect((await eventFacts(t.services.db, posted(plain.id)))?.scope).toMatchObject({
      text: 'Tea is ready.',
    });
  });
});
