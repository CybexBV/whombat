/**
 * What the assistant's help with To do keeps to (docs/architecture/finance.md, “The assistant”). When the owner asks for
 * help from a business or VAT period picked in To do, the first message of the thread carries that selection
 * (`PillCard.financeScope`, set by `chats.start` only), and in that thread the digest reads only that business and
 * period, a question card is found only there, and an answer is saved only for what waits there. A period is To do's
 * own filter (the days the VAT return dates each item on), read row by row, so no answer reaches into other periods.
 * The selection is structured; nothing is read back from the words of a message.
 */
import { FinanceChatScope, type FinanceProposedAnswer, type FinanceTodoItem } from '@whombat/core';
import { setupEntryKey, supplierEntryKey } from '@whombat/core/finance';
import { and, eq } from 'drizzle-orm';
import type { Db, Tx } from '../../db/client';
import { financeAdministrations, messages } from '../../db/schema/index';
import { ApiError } from '../../lib/errors';
import type { DispatchRow } from '../../runtime/context';
import { readChoices, type TodoReader } from './digest';

/** A business, a period, both or neither (everything). */
export interface TodoScope {
  administrationId?: string | undefined;
  period?: string | undefined;
}

/** Whether the business is one of the box's own: a thread is kept only to one of those. */
export async function ownBusiness(tx: Db | Tx, burrowId: string, administrationId: string): Promise<boolean> {
  const [row] = await tx
    .select({ id: financeAdministrations.id })
    .from(financeAdministrations)
    .where(
      and(eq(financeAdministrations.id, administrationId), eq(financeAdministrations.burrowId, burrowId)),
    );
  return row !== undefined;
}

/** The To do selection the turn's thread keeps to, or null for a thread that keeps to none. */
export async function threadScope(
  db: Db,
  dispatch: Pick<DispatchRow, 'conversationId' | 'threadRootId'>,
): Promise<FinanceChatScope | null> {
  if (!dispatch.threadRootId) return null;
  const [root] = await db
    .select({ card: messages.card })
    .from(messages)
    .where(and(eq(messages.id, dispatch.threadRootId), eq(messages.conversationId, dispatch.conversationId)));
  const card = root?.card;
  if (card?.kind !== 'pill' || !card.financeScope) return null;
  const parsed = FinanceChatScope.safeParse(card.financeScope);
  return parsed.success ? parsed.data : null;
}

/** Why a call reaches outside the thread's selection, in words the assistant reads (`details.code` names it). */
export function outsideThread(message: string): ApiError {
  return new ApiError('bad_request', message, { details: { code: 'outside_thread' } });
}

const OTHER_SELECTION =
  'This chat is about one business or VAT period the owner picked in To do. Leave administrationId and period out, or give the same ones; for anything else, tell the owner they can ask from To do.';

/**
 * What a read keeps to: the thread's selection, narrowed by what the call names; a call naming another business or
 * period than the thread's is refused.
 */
export function scopeFor(thread: FinanceChatScope | null, asked: TodoScope): TodoScope {
  if (!thread) return { administrationId: asked.administrationId, period: asked.period };
  const differs = (mine: string | undefined, theirs: string | undefined) =>
    mine !== undefined && theirs !== undefined && mine !== theirs;
  if (differs(thread.administrationId, asked.administrationId) || differs(thread.period, asked.period))
    throw outsideThread(OTHER_SELECTION);
  return {
    administrationId: thread.administrationId ?? asked.administrationId,
    period: thread.period ?? asked.period,
  };
}

/**
 * To do's filter for a scope, as the owner's To do reads it with that business and period picked. A period asks for its
 * rows one by one (`individual`): a card gathering a supplier's or a party's items of every period stays out, so one
 * answer can't reach past it.
 */
export function todoFilter(scope: TodoScope): {
  administrationId?: string;
  period?: string;
  individual?: true;
} {
  return {
    ...(scope.administrationId ? { administrationId: scope.administrationId } : {}),
    ...(scope.period ? { period: scope.period, individual: true as const } : {}),
  };
}

/** Whether a scope narrows anything. */
export const scoped = (scope: TodoScope) =>
  scope.administrationId !== undefined || scope.period !== undefined;

/** What waits within a scope, as answers name it. */
export interface ScopeWaiting {
  bankLines: Set<string>;
  dossiers: Set<string>;
  suppliers: Set<string>;
  businessGroups: Set<string>;
  setup: Set<string>;
  /** Whether every page was read: past the pages read, an answer is refused as unknown rather than guessed. */
  complete: boolean;
}

function rowIds(item: FinanceTodoItem, w: ScopeWaiting) {
  if (item.bankLine) w.bankLines.add(item.bankLine.id);
  if (item.dossier) w.dossiers.add(item.dossier.id);
  if (item.itemAsk) w.dossiers.add(item.itemAsk.dossierId);
}

/** What waits in To do's choices within the scope, read as the owner's To do reads it with it picked. */
export async function scopeWaiting(r: TodoReader, scope: TodoScope): Promise<ScopeWaiting> {
  const { first, items, complete } = await readChoices(r, scope);
  const w: ScopeWaiting = {
    bankLines: new Set(),
    dossiers: new Set(),
    suppliers: new Set(),
    businessGroups: new Set(),
    setup: new Set(),
    complete,
  };
  for (const item of items) rowIds(item, w);
  for (const g of first.paymentGroups ?? []) for (const l of g.lines) w.bankLines.add(l.id);
  for (const g of first.receiptGroups ?? []) for (const x of g.receipts) w.dossiers.add(x.dossierId);
  for (const g of first.invoiceGroups ?? []) for (const x of g.invoices) w.dossiers.add(x.dossierId);
  for (const c of first.supplierCards ?? []) w.suppliers.add(supplierEntryKey(c));
  for (const g of first.businessGroups ?? []) w.businessGroups.add(`${g.by}|${g.key}`);
  for (const s of first.setup ?? []) w.setup.add(setupEntryKey(s));
  return w;
}

/** Whether an answer acts only on something that waits within the scope. */
export function answerInScope(a: FinanceProposedAnswer, w: ScopeWaiting): boolean {
  switch (a.kind) {
    case 'payment':
      return w.bankLines.has(a.bankLineId);
    case 'business':
    case 'receipt':
      return w.dossiers.has(a.dossierId);
    case 'supplier':
      return w.suppliers.has(
        supplierEntryKey({ administrationId: a.administrationId, counterpartyId: a.counterpartyId }),
      );
    case 'business_group':
      return w.businessGroups.has(`${a.by}|${a.key}`);
    case 'setup_later':
      return w.setup.has(setupEntryKey({ administrationId: a.administrationId, key: a.key }));
  }
}
