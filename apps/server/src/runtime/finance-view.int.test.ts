/**
 * What Finance gave back stays in the owner's private Chat (`finance-view.ts`, docs/architecture/finance.md): what the
 * assistant posts once a Finance answer is in view is a Finance answer itself; a turn with one in view (a fresh session
 * in that thread, a reminder, a yes to a Finance card) writes nothing to memory; in the owner's Chat the engine's search
 * of past sessions counts as Finance's; search never finds a Finance answer, a read from another thread or a channel
 * gets one line, and its notification says only who answered in Finance.
 * Needs Postgres: turns, messages, activity rows, approvals, notifications and search entries are rows, and posting
 * goes through the commit pipeline.
 */
import { IDLE_EXECUTION, newId } from '@whombat/core';
import { eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import type { AgentAuth } from '../auth/agent-tokens';
import { createChannel } from '../channels/commands';
import { sendMessage } from '../commands/messages';
import {
  approvals,
  dispatches,
  financeModule,
  messages,
  notifications,
  searchDocuments,
} from '../db/schema/index';
import { financeSetEnabled } from '../finance/commands/settings';
import { tServer } from '../i18n/catalog';
import { callTool } from '../mcp/server';
import { IDS, TEST_BURROW_ID } from '../seed/test-world';
import { useTestServer } from '../test/harness';
import { agentTokenFor } from '../test/tokens';
import { withToolActivity } from './activity-mcp';
import { buildDispatchContext, WINDOW_SIZE } from './context';
import { FINANCE_VIEW_ROOM } from './finance-view';
import { FINANCE_ANSWER_LINE } from './outsiders-view';

const t = useTestServer({ seed: true });
const CHAT = IDS.dmDusty;
const db = () => t.services.db;
const FIGURE = '€4.321,00';

async function said(conversationId: string, text: string, threadRootId?: string): Promise<string> {
  const res = await t.commit(IDS.mara, sendMessage, {
    conversationId,
    text,
    ...(threadRootId ? { threadRootId } : {}),
  });
  if (res.status !== 'ok') throw new Error(`not posted: ${res.status}`);
  return res.result.id;
}

/** A turn of Dusty's in a thread of the owner's Chat (a new one unless named), woken by the owner's words. */
async function turn(
  options: { conversationId?: string; root?: string; trigger?: 'dm' | 'schedule' | 'mention' } = {},
): Promise<AgentAuth & { root: string }> {
  const conversationId = options.conversationId ?? CHAT;
  const messageId = await said(conversationId, 'How are my books?', options.root);
  const root = options.root ?? messageId;
  const { dispatchId } = await agentTokenFor(t.services, t.burrowId, IDS.dusty, conversationId, {
    trigger: options.trigger ?? 'dm',
    messageId,
    threadRootId: root,
  });
  return { dispatchId, agentId: IDS.dusty, burrowId: t.burrowId, root };
}

/** A Finance tool called in the turn, recorded as the server records every call. */
async function readBooks(auth: AgentAuth): Promise<void> {
  const res = await withToolActivity(t.services, auth, 'finance_overview', {}, () =>
    callTool(t.services, auth, 'finance_overview', {}),
  );
  expect(res.isError).not.toBe(true);
}

/** The assistant's answer in its thread; its stored row. */
async function answer(auth: AgentAuth & { root: string }, text: string) {
  const res = await callTool(t.services, auth, 'reply_in_thread', { messageId: auth.root, text });
  expect(res.isError, JSON.stringify(res.structuredContent)).not.toBe(true);
  const id = (res.structuredContent as { messageId: string }).messageId;
  const [row] = await db().select().from(messages).where(eq(messages.id, id));
  if (!row) throw new Error('no message');
  return row;
}

async function context(auth: AgentAuth) {
  const [row] = await db().select().from(dispatches).where(eq(dispatches.id, auth.dispatchId));
  if (!row) throw new Error('no turn');
  return buildDispatchContext(t.services, row);
}

async function readConversation(auth: AgentAuth, conversationId: string, threadRootId: string) {
  const res = await callTool(t.services, auth, 'read_conversation', {
    conversationId,
    threadRootId,
    limit: 50,
  });
  expect(res.isError, JSON.stringify(res.structuredContent)).not.toBe(true);
  return (res.structuredContent as { messages: { id: string; text: string }[] }).messages;
}

beforeAll(async () => {
  await t.commit(IDS.mara, financeSetEnabled, { enabled: true });
});

describe('what Finance gave back stays in the owner’s Chat', () => {
  it('the view reads as many of a room’s messages as a turn’s window', () => {
    expect(FINANCE_VIEW_ROOM).toBe(WINDOW_SIZE);
  });

  it('marks what the assistant posts once a Finance answer is in view, and carries the mark through its thread', async () => {
    const books = await turn();
    expect((await answer(books, 'Let me look.')).finance).toBe(false);
    await readBooks(books);
    expect((await answer(books, `You owe ${FIGURE}.`)).finance).toBe(true);

    // A reminder in that thread: a fresh session, no Finance call, a Finance answer in view.
    const reminder = await turn({ root: books.root, trigger: 'schedule' });
    expect((await context(reminder)).memoryWrites).toBe(false);
    expect((await answer(reminder, `Remember the ${FIGURE}.`)).finance).toBe(true);

    // Another thread of the same Chat has none in view.
    const other = await turn();
    expect((await context(other)).memoryWrites).toBeUndefined();
    expect((await answer(other, 'Tea is ready.')).finance).toBe(false);
  });

  it('a turn carrying on after a yes to a Finance card writes nothing to memory, wherever the card was', async () => {
    const [card] = await db()
      .insert(approvals)
      .values({
        id: newId('approval'),
        burrowId: TEST_BURROW_ID,
        number: 900_001,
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
        conditions: [
          { id: 'yes', label: 'You say yes', met: true, kind: 'person_approves', approverIds: [IDS.mara] },
        ],
        state: 'approved',
        execution: IDLE_EXECUTION,
        conversationId: CHAT,
        createdAt: new Date(),
      })
      .returning();
    if (!card) throw new Error('no card');
    const granted = await turn();
    await db().update(dispatches).set({ approvalId: card.id }).where(eq(dispatches.id, granted.dispatchId));
    expect((await context(granted)).memoryWrites).toBe(false);
  });

  it('in the owner’s Chat a search of past sessions counts as Finance’s; elsewhere there is none', async () => {
    const made = await t.commit(IDS.mara, createChannel, { name: 'books-view' });
    if (made.status !== 'ok') throw new Error('no channel');
    const mine = await context(await turn());
    expect(mine.privateSessions).toBe(true);
    expect(mine.pastSessions).toBeUndefined();
    const shared = await context(
      await turn({ conversationId: made.result.conversationId, trigger: 'mention' }),
    );
    expect(shared.pastSessions).toBe(false);
    expect(shared.privateSessions).toBeUndefined();
    // A box that never had Finance: as before.
    await db().delete(financeModule).where(eq(financeModule.burrowId, TEST_BURROW_ID));
    try {
      const plain = await context(await turn());
      expect(plain.privateSessions).toBeUndefined();
      expect(plain.pastSessions).toBeUndefined();
    } finally {
      await t.commit(IDS.mara, financeSetEnabled, { enabled: true });
    }
  });

  it('search never finds a Finance answer; a read from elsewhere gets one line; its notice names only who answered', async () => {
    const books = await turn();
    await readBooks(books);
    const secret = await answer(books, `Acme Supplies B.V. is owed ${FIGURE}.`);
    expect(secret.finance).toBe(true);
    await t.services.background.settle();

    expect(await db().select().from(searchDocuments).where(eq(searchDocuments.id, secret.id))).toEqual([]);

    // The Inbox row and push preview: who answered, in Finance; never the figure.
    const told = await db().select().from(notifications).where(eq(notifications.messageId, secret.id));
    expect(told.length).toBeGreaterThan(0);
    const line = tServer(null, 'finance.answer.notice', { agent: 'Dusty' });
    for (const row of told) {
      expect(row.text).toBe(line);
      expect(JSON.stringify(row)).not.toContain(FIGURE);
    }

    // Its own thread reads it in full; another thread of the Chat and a channel's turn get the line.
    const own = await readConversation(await turn({ root: books.root }), CHAT, books.root);
    expect(own.find((m) => m.id === secret.id)?.text).toContain(FIGURE);
    const elsewhere = await readConversation(await turn(), CHAT, books.root);
    expect(elsewhere.find((m) => m.id === secret.id)?.text).toBe(FINANCE_ANSWER_LINE);
    const made = await t.commit(IDS.mara, createChannel, { name: 'books-read' });
    if (made.status !== 'ok') throw new Error('no channel');
    const channelTurn = await turn({ conversationId: made.result.conversationId, trigger: 'mention' });
    const read = await readConversation(channelTurn, CHAT, books.root);
    expect(read.find((m) => m.id === secret.id)?.text).toBe(FINANCE_ANSWER_LINE);
    expect(JSON.stringify(read)).not.toContain(FIGURE);
  });
});
