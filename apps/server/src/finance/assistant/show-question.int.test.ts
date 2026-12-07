/**
 * The assistant shows one of To do's questions in the owner's Chat as a card (docs/architecture/finance.md, “The
 * assistant”): a waiting “Which business?” group posts its card with the group's documents, in the turn's own thread, as
 * a Finance answer that wakes and tells nobody by itself; a question that no longer waits, *Book all*, a turn that isn't
 * the owner's own and a fourth card in one turn are refused; and everything else that reads the message (another
 * thread, a channel, a member's turn, a shared link, search) gets the fixed line without the card.
 * Needs Postgres: the card is found in To do as the app reads it, from real dossiers and questions, and posted through
 * the commit pipeline.
 */
import { type DispatchTrigger, FINANCE_QUESTION_CARDS_PER_TURN, newId } from '@whombat/core';
import { emptyInvoiceFields } from '@whombat/core/finance';
import { eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import type { AgentAuth } from '../../auth/agent-tokens';
import { createChannel } from '../../channels/commands';
import { addTestMember } from '../../channels/testing';
import { sendMessage } from '../../commands/messages';
import {
  dispatches,
  financeDossiers,
  financeQuestions,
  messages,
  notifications,
  searchDocuments,
} from '../../db/schema/index';
import { callTool } from '../../mcp/server';
import { loadMessages } from '../../read/messages';
import { FINANCE_ANSWER_LINE } from '../../runtime/outsiders-view';
import { IDS, TEST_BURROW_ID } from '../../seed/test-world';
import { loadShareThread } from '../../shares/snapshot';
import { financeVatKit } from '../../test/finance-vat';
import { useTestServer } from '../../test/harness';
import { agentTokenFor } from '../../test/tokens';

const t = useTestServer({ seed: true, app: true });
const kit = financeVatKit(t);
const db = () => t.services.db;
const CHAT = IDS.dmDusty;
const SUPPLIER = 'Voorbeeld Drukkerij B.V.';
const QUESTION = 'Which business are the 2 Voorbeeld Drukkerij bills for?';

let documents: string[] = [];
let entry = '';

/** A turn of Dusty's in a thread of its own, woken by the owner's message there unless said otherwise. */
async function turn(
  options: { conversationId?: string; trigger?: DispatchTrigger; askedById?: string } = {},
): Promise<AgentAuth & { root: string }> {
  const conversationId = options.conversationId ?? CHAT;
  const posted = await t.commit(IDS.mara, sendMessage, {
    conversationId,
    text: 'Shall we go through To do?',
  });
  if (posted.status !== 'ok') throw new Error(posted.status);
  const root = posted.result.id;
  const { dispatchId } = await agentTokenFor(t.services, t.burrowId, IDS.dusty, conversationId, {
    trigger: options.trigger ?? 'dm',
    messageId: root,
    threadRootId: root,
  });
  if (options.askedById)
    await db().update(dispatches).set({ askedById: options.askedById }).where(eq(dispatches.id, dispatchId));
  return { dispatchId, agentId: IDS.dusty, burrowId: t.burrowId, root };
}

async function call(auth: AgentAuth, name: string, args: Record<string, unknown>) {
  const res = await callTool(t.services, auth, name, args);
  const text = res.content.map((c) => ('text' in c ? c.text : '')).join('\n');
  // biome-ignore lint/suspicious/noExplicitAny: a tool's answer, read by the test
  return { isError: res.isError === true, text, body: (res.structuredContent ?? {}) as any };
}

const show = (auth: AgentAuth, card = entry) =>
  call(auth, 'finance_show_question', { entry: card, question: QUESTION });

async function messageRow(id: string) {
  const [row] = await db().select().from(messages).where(eq(messages.id, id));
  if (!row) throw new Error('no message');
  return row;
}

/** A conversation read in a turn: the card's message as that turn sees it. */
async function readAs(auth: AgentAuth, root: string, id: string) {
  const res = await call(auth, 'read_conversation', { conversationId: CHAT, threadRootId: root, limit: 50 });
  expect(res.isError, res.text).toBe(false);
  return (res.body.messages as { id: string; text: string; card: unknown }[]).find((m) => m.id === id);
}

/** A purchase invoice from the supplier that waits for “Which business?”. */
async function waiting(party: string, n: number): Promise<string> {
  const id = newId('financeDossier');
  const at = new Date(Date.UTC(2026, 6, 1) + n * 1000);
  await db()
    .insert(financeDossiers)
    .values({
      id,
      burrowId: TEST_BURROW_ID,
      adminId: null,
      kind: 'purchase_invoice',
      status: 'needs_review',
      fields: {
        ...emptyInvoiceFields(),
        documentType: 'invoice',
        currency: 'EUR',
        issueDate: '2026-07-01',
        invoiceNumber: `F202600${n}`,
        supplier: { ...emptyInvoiceFields().supplier, name: SUPPLIER },
        totalNet: 2_000 + n,
        totalVat: 0,
        totalGross: 2_000 + n,
        amountDue: 2_000 + n,
      },
      counterpartyId: party,
      checks: [{ id: 'sums', ok: true, fields: [] }],
      routing: { decision: 'ask', rule: null, evidence: [], candidates: [], reason: 'no_evidence' },
      createdAt: at,
      updatedAt: at,
    });
  await db()
    .insert(financeQuestions)
    .values({
      id: newId('financeQuestion'),
      burrowId: TEST_BURROW_ID,
      dossierId: id,
      adminId: null,
      reason: 'choose_administration',
      status: 'open',
      dossierVersion: 1,
      createdAt: at,
    });
  return id;
}

beforeAll(async () => {
  await kit.init();
  const admins: string[] = [];
  for (const name of ['Print Biz', 'Other Biz']) {
    const made = await kit.apiCall('finance.administrationsCreate', { body: kit.adminBody(name) });
    admins.push(made.administration.id);
  }
  const party = await kit.seedParty(admins[0] as string, SUPPLIER);
  documents = [await waiting(party, 1), await waiting(party, 2)];
  const digest = await call(await turn(), 'finance_todo_digest', {});
  expect(digest.isError, digest.text).toBe(false);
  const group = digest.body.whichBusiness.groups.find((g: { name: string | null }) => g.name === SUPPLIER);
  expect(group?.card).toMatch(/^business_group:/);
  entry = group.card;
}, 60_000);

describe('a question from To do as a card in the owner’s Chat', () => {
  it('posts a waiting group with its documents in the turn’s thread, as a Finance answer that wakes and tells nobody', async () => {
    const mine = await turn();
    const res = await show(mine);
    expect(res.isError, res.text).toBe(false);
    expect(res.body.status).toBe('ok');
    const row = await messageRow(res.body.messageId);
    expect(row).toMatchObject({
      conversationId: CHAT,
      threadRootId: mine.root,
      authorId: IDS.dusty,
      dispatchId: mine.dispatchId,
      text: QUESTION,
      finance: true,
      card: { kind: 'finance_question', entry },
    });
    expect([...(row.card as { dossierIds: string[] }).dossierIds].sort()).toEqual([...documents].sort());
    // The owner's own Chat shows the card as stored.
    const [owners] = await loadMessages(db(), [row], IDS.mara);
    expect(owners?.card).toMatchObject({ kind: 'finance_question', entry });
    await t.services.background.settle();
    expect(await db().select().from(dispatches).where(eq(dispatches.messageId, row.id))).toEqual([]);
    expect(await db().select().from(notifications).where(eq(notifications.messageId, row.id))).toEqual([]);
    expect(await db().select().from(searchDocuments).where(eq(searchDocuments.id, row.id))).toEqual([]);
  });

  it('refuses a question that no longer waits, and *Book all*, which is none', async () => {
    const mine = await turn();
    const gone = await show(mine, 'business_group:supplier:nobody');
    expect(gone.isError).toBe(true);
    expect(gone.body.error).toMatchObject({ code: 'conflict', details: { code: 'not_waiting' } });
    const row = await show(mine, `d:${newId('financeDossier')}`);
    expect(row.body.error?.details?.code).toBe('not_waiting');
    const bookAll = await show(mine, 'book_all');
    expect(bookAll.body.error?.code).toBe('bad_request');
    expect(await db().select().from(messages).where(eq(messages.dispatchId, mine.dispatchId))).toEqual([]);
  });

  it('refuses outside the owner’s own turn: one Whombat woke by itself, or one a member asked for', async () => {
    const member = await addTestMember(t, 'Noor', 'talk', IDS.mara);
    for (const auth of [await turn({ trigger: 'schedule' }), await turn({ askedById: member })]) {
      const res = await show(auth);
      expect(res.isError).toBe(true);
      expect(['forbidden', 'not_allowed']).toContain(res.body.error?.code);
      expect(await db().select().from(messages).where(eq(messages.dispatchId, auth.dispatchId))).toEqual([]);
    }
  });

  it('shows a few a turn and refuses the next', async () => {
    const mine = await turn();
    for (let i = 0; i < FINANCE_QUESTION_CARDS_PER_TURN; i++) {
      const res = await show(mine);
      expect(res.isError, res.text).toBe(false);
    }
    const more = await show(mine);
    expect(more.body.error?.details?.code).toBe('cards_per_turn');
    const posted = await db().select().from(messages).where(eq(messages.dispatchId, mine.dispatchId));
    expect(posted).toHaveLength(FINANCE_QUESTION_CARDS_PER_TURN);
  });

  it('reads as the fixed line without the card everywhere but its own thread of the owner’s Chat', async () => {
    const mine = await turn();
    const res = await show(mine);
    expect(res.isError, res.text).toBe(false);
    const id = res.body.messageId as string;

    // Another thread of the owner's Chat, a channel's turn and a member's turn read one line, without the card.
    const member = await addTestMember(t, 'Sam', 'talk', IDS.mara);
    const made = await t.commit(IDS.mara, createChannel, { name: 'books-cards' });
    if (made.status !== 'ok') throw new Error('no channel');
    const readers = [
      await turn(),
      await turn({ conversationId: made.result.conversationId, trigger: 'mention' }),
      await turn({ askedById: member }),
    ];
    for (const reader of readers) {
      const seen = await readAs(reader, mine.root, id);
      expect(seen?.text).toBe(FINANCE_ANSWER_LINE);
      expect(seen?.card).toBeNull();
    }

    // A shared link of the thread shows the line in the owner's words, and leaves the card out.
    const shared = await loadShareThread(db(), t.burrowId, IDS.mara, { rootId: mine.root });
    const line = shared.shown.find((m) => m.row.id === id);
    expect(line?.row.card).toBeNull();
    expect(line?.row.text).not.toBe(QUESTION);
    expect(JSON.stringify(shared.shown)).not.toContain(entry);
  });
});
