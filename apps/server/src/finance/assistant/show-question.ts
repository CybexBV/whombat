/**
 * `finance_show_question` (docs/architecture/finance.md, “The assistant”): one of To do's questions shown in the owner's
 * Chat as a card. The assistant names the question by To do's own key (the digest's `card`) and says it in one plain
 * sentence; the message holds that sentence and the card (`FinanceQuestionCard`: the key and the documents it is about),
 * and the apps read the question itself live from To do by its key, with To do's own answer buttons. So a tap there is
 * the owner's own, as in To do, and a question answered or changed meanwhile shows as answered.
 *
 * The message is a Finance answer of the owner's private Chat (`messages.finance`): only that Chat shows its words and
 * card; everything else that reads it gets the fixed line. It wakes nobody and tells nobody by itself: the turn's own
 * reply after it does.
 */
import {
  ConversationId,
  FINANCE_LIST_MAX,
  FINANCE_QUESTION_CARD_DOCUMENTS_MAX,
  FINANCE_QUESTION_CARDS_PER_TURN,
  type FinanceChatScope,
  FinanceQuestionCard,
  type FinanceTodoItem,
  type FinanceTodoList,
  MessageId,
  type TodoGroup,
} from '@whombat/core';
import {
  beforeStartEntryKey,
  groupEntryKey,
  invoiceGroupEntryKey,
  paymentGroupEntryKey,
  questionEntryKind,
  receiptGroupEntryKey,
  setupEntryKey,
  supplierEntryKey,
} from '@whombat/core/finance';
import { SESSION_PROTOCOL } from '@whombat/protocol/session';
import { and, count, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Db, Tx } from '../../db/client';
import { messages } from '../../db/schema/index';
import { postMessage } from '../../domain/messages';
import { ApiError, badRequest } from '../../lib/errors';
import type { ToolContext } from '../../mcp/tools';
import { loadConversationRow } from '../../read/conversations';
import { financeCommand, financeError } from '../module';
import { financeTodo } from '../todo';
import type { TodoReader } from './digest';
import { type TodoScope, todoFilter } from './scope';

/** To do's parts a question is found among: the first page's cards and the rows read. */
type TodoParts = Pick<
  FinanceTodoList,
  | 'items'
  | 'supplierCards'
  | 'businessGroups'
  | 'paymentGroups'
  | 'receiptGroups'
  | 'invoiceGroups'
  | 'beforeStart'
  | 'setup'
>;

/** Each once, in order, at most as many as a card keeps. */
function documents(ids: readonly (string | null | undefined)[]): string[] {
  return [...new Set(ids.filter((id): id is string => !!id))].slice(0, FINANCE_QUESTION_CARD_DOCUMENTS_MAX);
}

/** Rows nothing the owner does settles now (a late customer invoice, a mail still looked up): the walk leaves them out. */
const waitsForLater = (item: Pick<FinanceTodoItem, 'kind' | 'waitsOn'>) =>
  item.kind === 'overdue_invoice' || item.waitsOn === 'arrival_lookup';

/** The documents a row is about: its own, the one it asks how it was paid, the invoice a payment pays. */
function rowDocuments(item: FinanceTodoItem): string[] {
  return documents([item.dossier?.id, item.itemAsk?.dossierId, item.related?.dossier?.id]);
}

/**
 * The question `entry` names, when `todo` holds it waiting: the documents it is about (none for a payment's or a setup
 * question). Null when it isn't there: answered, changed, or no question at all (*Book all*). A supplier's card asks
 * only until a choice is made on it. Pure.
 */
export function questionIn(todo: TodoParts, entry: string): { dossierIds: string[] } | null {
  const kind = questionEntryKind(entry);
  const found = <T>(list: readonly T[] | undefined, key: (x: T) => string) =>
    (list ?? []).find((x) => key(x) === entry);
  switch (kind) {
    case null:
      return null;
    case 'supplier': {
      const c = found(todo.supplierCards, supplierEntryKey);
      return c && c.chosen === null ? { dossierIds: documents((c.dossiers ?? []).map((d) => d.id)) } : null;
    }
    case 'business_group': {
      const g = found(todo.businessGroups, groupEntryKey);
      return g ? { dossierIds: documents(g.dossiers.map((d) => d.id)) } : null;
    }
    case 'payment_group':
      return found(todo.paymentGroups, paymentGroupEntryKey) ? { dossierIds: [] } : null;
    case 'receipt_group': {
      const g = found(todo.receiptGroups, receiptGroupEntryKey);
      return g ? { dossierIds: documents(g.receipts.map((r) => r.dossierId)) } : null;
    }
    case 'invoice_group': {
      const g = found(todo.invoiceGroups, invoiceGroupEntryKey);
      return g ? { dossierIds: documents(g.invoices.map((r) => r.dossierId)) } : null;
    }
    case 'before_start': {
      const g = found(todo.beforeStart, beforeStartEntryKey);
      return g ? { dossierIds: documents(g.dossiers.map((d) => d.id)) } : null;
    }
    case 'setup':
      return found(todo.setup, setupEntryKey) ? { dossierIds: [] } : null;
    case 'row': {
      const item = todo.items.find((i) => i.key === entry);
      return item && !waitsForLater(item) ? { dossierIds: rowDocuments(item) } : null;
    }
  }
}

/** Pages of a section read to find a row past its first: as far as the walk one card at a time reads. */
const ROW_PAGES_MAX = 5;

/**
 * The question as the owner's newest app shows it now, for every business: each card on the first page of its section
 * (the choices; *before the books* with what needs a look), a row in its section page by page, the choices first.
 */
export async function waitingQuestion(
  r: TodoReader,
  entry: string,
  /** Within the selection the thread keeps to, as To do reads it with that business and period picked. */
  scope: TodoScope = {},
): Promise<{ dossierIds: string[] } | null> {
  const kind = questionEntryKind(entry);
  if (kind === null) return null;
  const rolesReady = await r.services.financeGate.rolesReady();
  const read = (group: TodoGroup, cursor: string | null) =>
    financeTodo(
      r.services.db,
      r.burrowId,
      { ...todoFilter(scope), group, limit: FINANCE_LIST_MAX, ...(cursor ? { cursor } : {}) },
      SESSION_PROTOCOL.minor,
      rolesReady,
      r.today,
      r.now,
    );
  const sections: TodoGroup[] =
    kind === 'row' ? ['choice', 'look', 'ready'] : kind === 'before_start' ? ['look'] : ['choice'];
  for (const group of sections) {
    let cursor: string | null = null;
    for (let page = 0; page < (kind === 'row' ? ROW_PAGES_MAX : 1); page++) {
      const list = await read(group, cursor);
      const found = questionIn(list, entry);
      if (found) return found;
      cursor = list.nextCursor;
      if (!cursor) break;
    }
  }
  return null;
}

/** Why a question can't be shown, in words the assistant reads (`details.code` names it). */
function refusal(code: 'not_waiting' | 'cards_per_turn', message: string): ApiError {
  return new ApiError('conflict', message, { details: { code } });
}

const NOT_WAITING =
  'That question doesn’t wait in To do any more: it was answered or changed. Read finance_todo_digest again.';
const NOT_WAITING_HERE =
  'That question doesn’t wait in the business or VAT period this chat is about: it was answered, changed, or belongs elsewhere. Read finance_todo_digest again.';
const PER_TURN = `You showed ${FINANCE_QUESTION_CARDS_PER_TURN} questions in this turn already. End it with one short line, and show more when the owner asks for them.`;

/** How many question cards this turn posted. */
async function cardsInTurn(db: Db | Tx, turnId: string): Promise<number> {
  const [row] = await db
    .select({ n: count() })
    .from(messages)
    .where(and(eq(messages.dispatchId, turnId), sql`${messages.card}->>'kind' = 'finance_question'`));
  return row?.n ?? 0;
}

/**
 * Posts the question and its card in the turn's own place, as the assistant: only in the owner's own turn (the
 * command's actor check) and their private Chat with it, at most a few a turn, as a Finance answer.
 */
export const financeShowQuestion = financeCommand({
  name: 'finance_show_question',
  schema: z.object({
    turnId: z.string().min(1),
    conversationId: ConversationId,
    threadRootId: MessageId.nullable(),
    question: z.string().trim().min(1).max(300),
    card: FinanceQuestionCard,
  }),
  // Nothing is booked or answered: the owner's tap on the card is what saves an answer.
  assistant: 'direct',
  async apply(tx, ctx, input, { ownerId }): Promise<{ messageId: string }> {
    const conversation = await loadConversationRow(tx, input.conversationId);
    if (
      conversation?.burrowId !== ctx.burrow.id ||
      conversation.kind !== 'dm' ||
      conversation.dmPersonId !== ownerId ||
      conversation.dmAgentId !== ctx.actor.id
    )
      throw financeError('owner_only', 'Finance is only for the owner’s own conversation with you.');
    // Counted under the commit's lock, so two calls at once can't both be the third.
    if ((await cardsInTurn(tx, input.turnId)) >= FINANCE_QUESTION_CARDS_PER_TURN)
      throw refusal('cards_per_turn', PER_TURN);
    const posted = await postMessage(ctx, {
      conversation,
      text: input.question,
      card: input.card,
      threadRootId: input.threadRootId,
      mentions: [],
      // The card names the owner's documents: their Chat only, whatever the turn's mark says.
      finance: true,
      // It asks nothing of anyone by itself, and the turn's reply after it is what the owner hears about.
      dispatch: false,
      notify: false,
    });
    return { messageId: posted.id };
  },
});

/**
 * The tool's work, in a turn whose Finance check passed already: refuse *Book all* and a fourth card, find the question
 * waiting in To do now with the documents it is about, then post it where the turn's reply goes.
 */
export async function showQuestion(
  ctx: ToolContext,
  input: { entry: string; question: string },
  reader: TodoReader,
  /** The selection the turn's thread keeps to: the question must wait there, and the card reads it there. */
  thread: FinanceChatScope | null = null,
) {
  if (questionEntryKind(input.entry) === null)
    throw badRequest('That isn’t one of To do’s questions: show one by its card from finance_todo_digest.');
  if ((await cardsInTurn(ctx.services.db, ctx.dispatch.id)) >= FINANCE_QUESTION_CARDS_PER_TURN)
    throw refusal('cards_per_turn', PER_TURN);
  const found = await waitingQuestion(reader, input.entry, thread ?? {});
  if (!found) throw refusal('not_waiting', thread ? NOT_WAITING_HERE : NOT_WAITING);
  return ctx.services.pipeline.commit(
    financeShowQuestion,
    {
      turnId: ctx.dispatch.id,
      conversationId: ctx.dispatch.conversationId,
      // Where the turn's final reply goes: the turn's thread, else the top of the conversation.
      threadRootId: ctx.dispatch.threadRootId ?? null,
      question: input.question,
      card: {
        kind: 'finance_question',
        entry: input.entry,
        dossierIds: found.dossierIds,
        ...(thread ? { scope: thread } : {}),
      },
    },
    { burrowId: ctx.burrowId, actorId: ctx.agentId, onBehalfOf: ctx.onBehalfOf },
  );
}
