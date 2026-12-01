/**
 * What Finance gave back stays in the owner's private Chat (`finance-view.ts`, docs/architecture/finance.md): what the
 * assistant posts once a Finance answer is in view is a Finance answer itself; a turn with one in view (a fresh session
 * in that thread, a reminder, a yes to a Finance card) writes nothing to memory; no turn searches the engine's past
 * sessions, the owner's Chat included; search never finds a Finance answer, a read by a turn without one in view gets
 * one line, and its notification says only who answered in Finance.
 * Needs Postgres: turns, messages, activity rows, approvals, notifications and search entries are rows, and posting
 * goes through the commit pipeline.
 */
import { IDLE_EXECUTION, newId } from '@whombat/core';
import { and, eq, like } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import type { AgentAuth } from '../auth/agent-tokens';
import { createChannel } from '../channels/commands';
import { sendMessage } from '../commands/messages';
import { loadBurrowRow } from '../commit/pipeline';
import {
  approvals,
  changes,
  conversations,
  dispatches,
  doneTasks,
  events,
  financeModule,
  messages,
  notifications,
  searchDocuments,
} from '../db/schema/index';
import { buildFullGlance, QuestionNumbers } from '../desk/glance';
import { indexMessage } from '../domain/search-index';
import { financeSetEnabled } from '../finance/commands/settings';
import { needsYou } from '../home/overview';
import { tServer } from '../i18n/catalog';
import { callTool } from '../mcp/server';
import { onBehalfOf, TOOL_HANDLERS } from '../mcp/tools';
import { loadAgentRow, loadPrincipalRow } from '../read/principals';
import { workOverview } from '../read/work-overview';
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

/** A turn of Dusty's at the top of a flat room (a task chat), woken by the owner's words there. */
async function flatTurn(conversationId: string): Promise<AgentAuth> {
  const messageId = await said(conversationId, 'And the books?');
  const { dispatchId } = await agentTokenFor(t.services, t.burrowId, IDS.dusty, conversationId, {
    trigger: 'dm',
    messageId,
    threadRootId: null,
  });
  return { dispatchId, agentId: IDS.dusty, burrowId: t.burrowId };
}

/** A task chat: one of the owner's flat rooms with the assistant. */
async function taskChat(taskKey: string): Promise<string> {
  const room = newId('conversation');
  await db()
    .insert(conversations)
    .values({
      id: room,
      burrowId: TEST_BURROW_ID,
      kind: 'dm',
      slug: `dusty--mara--${taskKey}`,
      title: 'Dusty',
      topic: '',
      dmAgentId: IDS.dusty,
      dmPersonId: IDS.mara,
      taskKey,
      chatTitle: 'The books',
      createdAt: new Date(),
    });
  return room;
}

async function readRoom(auth: AgentAuth, conversationId: string) {
  const res = await callTool(t.services, auth, 'read_conversation', { conversationId, limit: 50 });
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

    // The card in a thread of the Chat: read from another thread it is one line too, its own thread reads it whole.
    const asked = await turn();
    const [cardMessage] = await db()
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
    const elsewhere = await readConversation(await turn(), CHAT, asked.root);
    expect(elsewhere.find((m) => m.id === cardMessage.id)?.text).toBe(FINANCE_ANSWER_LINE);
    expect(JSON.stringify(elsewhere)).not.toContain(FIGURE);
    const own = await readConversation(await turn({ root: asked.root }), CHAT, asked.root);
    expect(own.find((m) => m.id === cardMessage.id)?.text).toContain(FIGURE);
  });

  it('once Finance was here no turn searches past sessions, the owner’s private Chat included', async () => {
    const made = await t.commit(IDS.mara, createChannel, { name: 'books-view' });
    if (made.status !== 'ok') throw new Error('no channel');
    expect((await context(await turn())).pastSessions).toBe(false);
    const shared = await context(
      await turn({ conversationId: made.result.conversationId, trigger: 'mention' }),
    );
    expect(shared.pastSessions).toBe(false);
    // A box that never had Finance: as before.
    await db().delete(financeModule).where(eq(financeModule.burrowId, TEST_BURROW_ID));
    try {
      expect((await context(await turn())).pastSessions).toBeUndefined();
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
    // Nor an entry made before its mark: search leaves it out while it is there.
    await db().update(messages).set({ finance: false }).where(eq(messages.id, secret.id));
    await indexMessage(db(), secret.id);
    await db().update(messages).set({ finance: true }).where(eq(messages.id, secret.id));
    expect(await db().select().from(searchDocuments).where(eq(searchDocuments.id, secret.id))).toHaveLength(
      1,
    );
    const found = await callTool(t.services, books, 'search', { query: 'Acme' });
    expect(found.isError, JSON.stringify(found.structuredContent)).not.toBe(true);
    expect(JSON.stringify(found.structuredContent)).not.toContain(secret.id);
    await db().delete(searchDocuments).where(eq(searchDocuments.id, secret.id));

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

  it('a flat room’s older Finance answer reads as one line to a turn whose window has moved past it', async () => {
    // A task chat: one of the owner's flat rooms with the assistant.
    const room = newId('conversation');
    await db().insert(conversations).values({
      id: room,
      burrowId: TEST_BURROW_ID,
      kind: 'dm',
      slug: 'dusty--mara--tsk_books',
      title: 'Dusty',
      topic: '',
      dmAgentId: IDS.dusty,
      dmPersonId: IDS.mara,
      taskKey: 'tsk_books',
      chatTitle: 'The books',
      createdAt: new Date(),
    });
    const books = await flatTurn(room);
    await readBooks(books);
    const res = await callTool(t.services, books, 'post_message', {
      conversationId: room,
      text: `You owe ${FIGURE}.`,
    });
    expect(res.isError, JSON.stringify(res.structuredContent)).not.toBe(true);
    const secret = (res.structuredContent as { messageId: string }).messageId;
    const [row] = await db().select().from(messages).where(eq(messages.id, secret));
    expect(row?.finance).toBe(true);
    for (let i = 0; i <= FINANCE_VIEW_ROOM; i++) await said(room, `Note ${i}`);

    // Its window no longer shows the answer: memory stays open, so a long read gets the line.
    const later = await flatTurn(room);
    expect((await context(later)).memoryWrites).toBeUndefined();
    const read = await readRoom(later, room);
    expect(read.find((m) => m.id === secret)?.text).toBe(FINANCE_ANSWER_LINE);
    expect(JSON.stringify(read)).not.toContain(FIGURE);

    // A turn there that has Finance in view (it ran a Finance tool) reads it in full.
    const again = await flatTurn(room);
    await readBooks(again);
    expect((await readRoom(again, room)).find((m) => m.id === secret)?.text).toContain(FIGURE);
  });

  it('a flat room’s Finance answer at the edge of a turn’s window stays in view when a new message pushes it out', async () => {
    const room = await taskChat('tsk_edge');
    const books = await flatTurn(room);
    await readBooks(books);
    const res = await callTool(t.services, books, 'post_message', {
      conversationId: room,
      text: `You owe ${FIGURE}.`,
    });
    expect(res.isError, JSON.stringify(res.structuredContent)).not.toBe(true);
    const secret = (res.structuredContent as { messageId: string }).messageId;
    // With the new turn's request the answer is the oldest of the room's latest messages its window shows.
    for (let i = 0; i < FINANCE_VIEW_ROOM - 2; i++) await said(room, `Note ${i}`);
    const edge = await flatTurn(room);
    expect((await context(edge)).memoryWrites).toBe(false);

    // The owner says one more thing before the reply: the answer is past the room's latest messages now.
    await said(room, 'One more thing');
    expect((await readRoom(edge, room)).find((m) => m.id === secret)?.text).toContain(FIGURE);
    const reply = await callTool(t.services, edge, 'post_message', { conversationId: room, text: 'Noted.' });
    expect(reply.isError, JSON.stringify(reply.structuredContent)).not.toBe(true);
    const [row] = await db()
      .select()
      .from(messages)
      .where(eq(messages.id, (reply.structuredContent as { messageId: string }).messageId));
    expect(row?.finance).toBe(true);
  });

  it('a turn with Finance in view reports no change and keeps its task chat’s title', async () => {
    const room = await taskChat('tsk_title');
    const books = await flatTurn(room);
    await readBooks(books);
    const changed = await callTool(t.services, books, 'report_change', {
      title: `Paid Acme Supplies B.V. ${FIGURE}`,
    });
    expect(changed.isError, JSON.stringify(changed.structuredContent)).not.toBe(true);
    expect(changed.structuredContent).toMatchObject({ status: 'ok' });
    expect(await db().select().from(changes).where(like(changes.title, '%Acme%'))).toEqual([]);
    expect(
      await db()
        .select()
        .from(events)
        .where(and(eq(events.type, 'change.reported'), like(events.text, '%Acme%'))),
    ).toEqual([]);

    // The assistant isn't served set_chat_title in a person's turn; should it ever be, the title stays.
    const [row] = await db().select().from(dispatches).where(eq(dispatches.id, books.dispatchId));
    if (!row) throw new Error('no turn');
    const named = await TOOL_HANDLERS.set_chat_title(
      {
        services: t.services,
        agentId: IDS.dusty,
        burrowId: TEST_BURROW_ID,
        dispatch: row,
        onBehalfOf: await onBehalfOf(t.services, row),
      },
      { title: 'Acme Supplies B.V. invoice' },
    );
    expect(named).toMatchObject({ status: 'ok' });
    const [chat] = await db().select().from(conversations).where(eq(conversations.id, room));
    expect(chat).toMatchObject({ chatTitle: 'The books', chatRetitledAt: null });
  });

  it('a Finance question shows in the Inbox, the work list and on the desk by its fixed line only; its done words stay', async () => {
    const books = await turn();
    await readBooks(books);
    const res = await callTool(t.services, books, 'reply_in_thread', {
      messageId: books.root,
      text: `Shall I book ${FIGURE} for Acme Supplies B.V.?`,
      asks: true,
      suggestions: [`Book ${FIGURE}`, 'Not yet'],
    });
    expect(res.isError, JSON.stringify(res.structuredContent)).not.toBe(true);
    const id = (res.structuredContent as { messageId: string }).messageId;
    const [question] = await db().select().from(messages).where(eq(messages.id, id));
    expect(question).toMatchObject({ asks: true, finance: true });
    const burrow = await loadBurrowRow(db(), TEST_BURROW_ID);
    const owner = await loadPrincipalRow(db(), IDS.mara);
    const agent = await loadAgentRow(db(), TEST_BURROW_ID);
    if (!burrow || !owner?.accountId || !agent) throw new Error('no owner');
    const line = tServer(null, 'finance.answer.notice', { agent: 'Dusty' });

    // Home's Inbox: who asked, in Finance; no quick replies, no chat title.
    const item = (await needsYou(t.services, { burrow, principal: owner })).find((i) => i.ref?.id === id);
    expect(item?.title).toBe(line);
    expect(item?.replies).toBeUndefined();
    expect(JSON.stringify(item)).not.toMatch(/4\.321|Acme/);

    // The work list: the same line, opened where its words show.
    const work = await workOverview(t.services, owner, TEST_BURROW_ID);
    const listed = work.sections.flatMap((s) => s.items).find((i) => i.id === `question:${id}`);
    expect(listed?.title).toBe(line);
    expect(listed?.actions).toEqual(['open']);
    expect(JSON.stringify(listed)).not.toMatch(/4\.321|Acme/);

    // The desk: the line, no detail, answered on the phone.
    const numbers = new QuestionNumbers();
    const glance = await buildFullGlance(
      t.services,
      { burrow, person: owner, agent, accountId: owner.accountId, timeZone: burrow.timeZone },
      numbers,
    );
    const ask = glance.asks.find((a) => a.number === numbers.of(id));
    expect(ask).toMatchObject({ kind: 'question', title: line, onDesk: false, phoneReason: 'money' });
    expect(ask?.detail).toBeUndefined();

    // What the turn finished isn't listed: its words would reach the desk.
    const done = await callTool(t.services, books, 'report_done', { summary: `Booked ${FIGURE}` });
    expect(done.isError, JSON.stringify(done.structuredContent)).not.toBe(true);
    expect(await db().select().from(doneTasks).where(eq(doneTasks.dispatchId, books.dispatchId))).toEqual([]);
    expect(JSON.stringify(glance)).not.toMatch(/4\.321|Acme/);
  });
});
