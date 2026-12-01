/**
 * A turn with the owner's books open runs only Finance's short list (`mcp/finance-turn.ts`, `runtime/finance-view.ts`):
 * from its first Finance call on, from its start when what it reads holds a Finance answer, or from the read that shows
 * it one that came in later, the rest of Whombat's tools are refused before they read their arguments, it posts only in
 * its own conversation, its activity rows keep only the tool, the state and an error code, and its failure keeps no
 * detail. The mark stays with the turn and the engine
 * session it ran in, so a later turn on that session is a Finance turn however far the window moved, and a turn that
 * isn't served Finance never carries it on. A prompt shows a Finance answer outside the turn's own place as one line.
 * Needs Postgres: turns, their marks and sessions, messages, activity rows and failures are rows, and every call goes
 * through the MCP server and the commit pipeline.
 */
import { FINANCE_TURN_ELSEWHERE, FINANCE_TURN_REFUSED, newId } from '@whombat/core';
import { and, eq, like } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import type { AgentAuth } from '../auth/agent-tokens';
import { sendMessage } from '../commands/messages';
import { activities, conversations, dispatches, events, messages } from '../db/schema/index';
import { financeSetEnabled } from '../finance/commands/settings';
import { withToolActivity } from '../runtime/activity-mcp';
import { buildDispatchContext } from '../runtime/context';
import { recordTurnFailure } from '../runtime/failure';
import { FINANCE_VIEW_ROOM } from '../runtime/finance-view';
import { FINANCE_ANSWER_LINE } from '../runtime/outsiders-view';
import { chooseSession } from '../runtime/sessions';
import { IDS, TEST_BURROW_ID } from '../seed/test-world';
import { useTestServer } from '../test/harness';
import { agentTokenFor } from '../test/tokens';
import { callTool } from './server';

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

/** A turn of Dusty's in a thread (a new one unless named), woken by the owner's words. */
async function turn(
  options: { conversationId?: string; root?: string } = {},
): Promise<AgentAuth & { root: string }> {
  const conversationId = options.conversationId ?? CHAT;
  const messageId = await said(conversationId, 'How are my books?', options.root);
  const root = options.root ?? messageId;
  const { dispatchId } = await agentTokenFor(t.services, t.burrowId, IDS.dusty, conversationId, {
    trigger: 'dm',
    messageId,
    threadRootId: root,
  });
  return { dispatchId, agentId: IDS.dusty, burrowId: t.burrowId, root };
}

/** A turn of Dusty's at the top of a flat room, woken by the owner's words there. */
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

/** A call as the server runs every call: its activity row, then the tool. */
function call(auth: AgentAuth, name: string, args: unknown) {
  return withToolActivity(t.services, auth, name, args, () => callTool(t.services, auth, name, args));
}

async function readBooks(auth: AgentAuth): Promise<void> {
  const res = await call(auth, 'finance_overview', {});
  expect(res.isError, JSON.stringify(res.structuredContent)).not.toBe(true);
}

async function row(auth: AgentAuth) {
  const [found] = await db().select().from(dispatches).where(eq(dispatches.id, auth.dispatchId));
  if (!found) throw new Error('no turn');
  return found;
}

const refusal = (res: { structuredContent?: unknown }) =>
  (res.structuredContent as { error?: { code: string; message: string } }).error;

beforeAll(async () => {
  await t.commit(IDS.mara, financeSetEnabled, { enabled: true });
});

describe('a turn with the owner’s books open', () => {
  it('calls only Finance’s short list from its first Finance call on, and its rows keep no words', async () => {
    const books = await turn();
    const before = await call(books, 'set_status', { doing: 'Tidying the inbox' });
    expect(before.isError, JSON.stringify(before.structuredContent)).not.toBe(true);
    expect((await row(books)).finance).toBe(false);

    await readBooks(books);
    expect((await row(books)).finance).toBe(true);
    const words = `Acme Supplies B.V. ${FIGURE}`;
    for (const [name, args] of [
      ['set_status', { doing: words }],
      ['pin_widget', { title: words }],
      ['plan_create', { title: words }],
      ['schedule', { prompt: words }],
      ['mail_send', { to: 'books@example.com', body: words }],
      ['connection_call', { handle: words }],
      ['delegate_offer', { brief: words }],
      ['share_link', { title: words }],
      ['upload_file', { name: words }],
      ['request_approval', { title: words }],
      ['settings_open', { body: words }],
      ['whombat_backup', {}],
      ['browser_preview', { url: `https://example.com/${encodeURIComponent(words)}` }],
      ['weather_forecast', { place: words }],
    ] as const) {
      const res = await call(books, name, args);
      expect(res.isError, name).toBe(true);
      expect(refusal(res), name).toEqual({ code: 'forbidden', message: FINANCE_TURN_REFUSED });
    }
    expect((await call(books, 'read_conversation', { conversationId: CHAT, limit: 5 })).isError).not.toBe(
      true,
    );
    expect(await db().select().from(events).where(like(events.text, '%Acme%'))).toEqual([]);

    // Its rows: the tool and how it ended, an error code at most; never an object or the words it was given.
    const rows = await db().select().from(activities).where(eq(activities.dispatchId, books.dispatchId));
    const refused = rows.filter((r) => r.tool === 'whombat.set_status' && r.status === 'failed');
    expect(refused).toHaveLength(1);
    expect(refused[0]).toMatchObject({ object: null, evidence: { input: null, output: 'forbidden' } });
    expect(rows.find((r) => r.tool === 'whombat.browser_preview')?.object ?? null).toBeNull();
    expect(JSON.stringify(rows)).not.toMatch(/Acme|4\.321|example\.com/);
  });

  it('posts only in its own conversation', async () => {
    const books = await turn();
    await readBooks(books);
    const elsewhere = await callTool(t.services, books, 'post_message', {
      conversationId: IDS.billing,
      text: `We owe ${FIGURE}.`,
    });
    expect(refusal(elsewhere)).toEqual({ code: 'forbidden', message: FINANCE_TURN_ELSEWHERE });
    const there = await said(IDS.billing, 'Anything new?');
    const reply = await callTool(t.services, books, 'reply_in_thread', { messageId: there, text: FIGURE });
    expect(refusal(reply)).toEqual({ code: 'forbidden', message: FINANCE_TURN_ELSEWHERE });
    expect(
      await db()
        .select()
        .from(messages)
        .where(and(eq(messages.conversationId, IDS.billing), like(messages.text, '%4.321%'))),
    ).toEqual([]);

    const here = await callTool(t.services, books, 'reply_in_thread', {
      messageId: books.root,
      text: FIGURE,
    });
    expect(here.isError, JSON.stringify(here.structuredContent)).not.toBe(true);
  });

  it('becomes one when it reads an answer that came into its thread after it started', async () => {
    const late = await turn();
    expect((await buildDispatchContext(t.services, await row(late))).financeTurn).toBeUndefined();
    const other = await turn({ root: late.root });
    await readBooks(other);
    const answer = await call(other, 'reply_in_thread', { messageId: late.root, text: FIGURE });
    expect(answer.isError, JSON.stringify(answer.structuredContent)).not.toBe(true);
    // Not seen yet, so nothing is closed.
    expect((await call(late, 'set_status', { doing: 'Reading the thread' })).isError).not.toBe(true);

    const read = await call(late, 'read_conversation', {
      conversationId: CHAT,
      threadRootId: late.root,
      limit: 10,
    });
    expect(JSON.stringify(read.structuredContent)).toContain(FIGURE);
    expect((await row(late)).finance).toBe(true);
    expect(refusal(await call(late, 'set_status', { doing: FIGURE }))?.message).toBe(FINANCE_TURN_REFUSED);
  });

  it('is one from its start when what it reads holds a Finance answer, and its session carries the mark for good', async () => {
    const room = await taskChat('tsk_carry');
    const first = await flatTurn(room);
    await readBooks(first);
    const posted = await callTool(t.services, first, 'post_message', { conversationId: room, text: FIGURE });
    expect(posted.isError, JSON.stringify(posted.structuredContent)).not.toBe(true);

    // A fresh session reads the answer in its window: a Finance turn from its start, with no Finance call.
    const reader = await flatTurn(room);
    expect((await buildDispatchContext(t.services, await row(reader))).financeTurn).toBe(true);
    expect((await row(reader)).finance).toBe(true);
    expect(refusal(await call(reader, 'set_status', { doing: FIGURE }))?.message).toBe(FINANCE_TURN_REFUSED);
    // It ended in its session, served no Finance tool (as with Finance off).
    const now = new Date();
    await db()
      .update(dispatches)
      .set({
        state: 'done',
        claimedAt: now,
        finishedAt: now,
        providerSessionId: 'hermes:books-carry',
        servedTools: ['post_message', 'read_conversation'],
      })
      .where(eq(dispatches.id, reader.dispatchId));

    // The window moves past the answer.
    for (let i = 0; i <= FINANCE_VIEW_ROOM; i++) await said(room, `Note ${i}`);
    const next = await flatTurn(room);
    const queued = await row(next);
    // A turn not served Finance starts afresh; one served it carries the session on and is a Finance turn.
    expect(await chooseSession(db(), queued, ['post_message'])).toBeNull();
    await db()
      .update(dispatches)
      .set({ servedTools: ['post_message', 'finance_overview'] })
      .where(eq(dispatches.id, reader.dispatchId));
    expect(await chooseSession(db(), queued, ['post_message', 'finance_overview'])).toBe(
      'hermes:books-carry',
    );
    await db()
      .update(dispatches)
      .set({ providerSessionId: 'hermes:books-carry' })
      .where(eq(dispatches.id, next.dispatchId));
    const carried = await buildDispatchContext(t.services, await row(next));
    expect(carried).toMatchObject({ financeTurn: true, memoryWrites: false });
    expect(refusal(await call(next, 'pin_widget', { title: FIGURE }))?.message).toBe(FINANCE_TURN_REFUSED);
  });

  it('a prompt shows a Finance answer outside the turn’s own place as one line', async () => {
    const room = await taskChat('tsk_prompt');
    const books = await flatTurn(room);
    await readBooks(books);
    const posted = await callTool(t.services, books, 'post_message', { conversationId: room, text: FIGURE });
    const answer = (posted.structuredContent as { messageId: string }).messageId;

    // A thread in that room: its own place holds no Finance answer, the room's top level does.
    const aside = await said(room, 'About the fridge');
    const fridge = await turn({ conversationId: room, root: aside });
    const ctx = await buildDispatchContext(t.services, await row(fridge));
    const shown = [...ctx.window, ...(ctx.thread ? [ctx.thread.root, ...ctx.thread.replies] : [])];
    expect(shown.find((m) => m.id === answer)?.text).toBe(FINANCE_ANSWER_LINE);
    expect(JSON.stringify(ctx)).not.toContain('4.321');
    expect(ctx.financeTurn).toBeUndefined();
  });

  it('keeps no detail of its failure and says only Whombat’s sentence', async () => {
    const books = await turn();
    await readBooks(books);
    await db().update(dispatches).set({ state: 'failed' }).where(eq(dispatches.id, books.dispatchId));
    const res = await t.commit(IDS.dusty, recordTurnFailure, {
      dispatchId: books.dispatchId,
      code: 'internal',
      refusal: `Acme Supplies B.V. owes ${FIGURE}`,
      fallbackText: `Acme Supplies B.V. owes ${FIGURE}`,
      error: `tool output: Acme Supplies B.V. owes ${FIGURE}`,
    });
    expect(res.status).toBe('ok');
    const failed = await row(books);
    expect(failed.failure?.detail ?? null).toBeNull();
    expect(JSON.stringify(failed.failure)).not.toMatch(/Acme|4\.321/);
    const posted = await db()
      .select()
      .from(messages)
      .where(and(eq(messages.conversationId, CHAT), like(messages.text, '%Acme%')));
    expect(posted).toEqual([]);
  });
});
