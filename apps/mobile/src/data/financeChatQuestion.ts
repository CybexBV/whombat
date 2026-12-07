/**
 * A Finance question under the assistant's message in the owner's Chat (Whombat docs/decisions/finance.md, “Finance
 * questions in Chat: the phone card”): the message names To do's own key for the question (`FinanceQuestionCard.entry`)
 * and the documents it was about. Pure, so it is tested on its own:
 *
 * - `chatQuestionState`: where the question stands in To do as the phone reads it: its card, to answer in place; still
 *   waiting but answered on the web; or gone from To do, so answered.
 * - `questionDocumentRow`: a document as the card lists it: who it is from, its day and number, its amount and its
 *   original.
 * - `documentsShown`: the first five, until the owner asks for all.
 * - `listShownBelow`: whether the documents already list what the card itself would.
 */
import { reviewEntries } from '@whombat/client/finance/review';
import type { FinanceDossier, FinancePaymentGroup, FinanceTodoList } from '@whombat/core';
import { questionEntryKind } from '@whombat/core/finance';
import { mobileTranslator } from '../i18n/translate';
import { financeDate, financeMoney } from './financeFormat';
import { itemWebPath, type QuestionCard } from './financeQuestions';

/** How many documents show before “Show all {n}”. */
export const CHAT_DOCUMENTS_SHOWN = 5;

export type ChatQuestionState =
  /** To do still asks it, and the phone has its card. */
  | { state: 'live'; card: QuestionCard }
  /** To do still asks it, but the phone has no card for it (a setup fact, documents before the books start): the web. */
  | { state: 'web'; path: string }
  /** To do no longer holds it: answered, here, elsewhere or by Whombat itself. */
  | { state: 'answered' };

/** The parts of To do's first page a question can be in. */
export type ChatQuestionTodo = Pick<FinanceTodoList, 'items'> &
  Partial<
    Pick<
      FinanceTodoList,
      | 'supplierCards'
      | 'businessGroups'
      | 'receiptGroups'
      | 'invoiceGroups'
      | 'beforeStart'
      | 'setup'
      | 'nextCursor'
    >
  >;

const enc = encodeURIComponent;

/**
 * Where the question `entry` stands, from To do's first page as it was read, the phone's cards made from it and the
 * party's payments as shown. To do holds it when its walk has it (`reviewEntries`, the web's too); a row past the first
 * page can't be told answered, so it opens on the web.
 */
export function chatQuestionState(
  entry: string,
  todo: ChatQuestionTodo,
  cards: readonly QuestionCard[],
  paymentGroups: readonly FinancePaymentGroup[],
): ChatQuestionState {
  const card = cards.find((c) => c.key === entry);
  if (card) return { state: 'live', card };
  const kind = questionEntryKind(entry);
  if (!kind) return { state: 'answered' };
  const held = reviewEntries({
    items: todo.items,
    bookAll: null,
    supplierCards: todo.supplierCards ?? [],
    businessGroups: todo.businessGroups ?? [],
    paymentGroups,
    receiptGroups: todo.receiptGroups ?? [],
    invoiceGroups: todo.invoiceGroups ?? [],
    beforeStart: todo.beforeStart ?? [],
    setup: todo.setup ?? [],
  }).find((e) => e.key === entry);
  if (!held) {
    if (kind === 'row' && todo.nextCursor) return { state: 'web', path: '/finance/todo' };
    return { state: 'answered' };
  }
  const item = kind === 'row' ? todo.items.find((i) => i.key === entry) : undefined;
  if (item) return { state: 'web', path: itemWebPath(item) };
  return {
    state: 'web',
    path: held.administrationId ? `/finance/todo?admin=${enc(held.administrationId)}` : '/finance/todo',
  };
}

/** One document the question is about, as the card lists it. */
export interface QuestionDocumentRow {
  dossierId: string;
  /** Who it is from (the customer, for a sale); the file's name when it names nobody. */
  name: string;
  /** Its day and number, quieter: `9 Nov 2026 · F2026001`. */
  note: string | null;
  amount: string | null;
  /** What a screen reader says for the row. */
  label: string;
  /** The file it came as, which a tap opens; null when it has none. */
  original: { id: string; name: string; mediaType: string } | null;
}

/** A document as the card lists it, from Finance's dossier read. */
export function questionDocumentRow(dossier: FinanceDossier, locale?: string | null): QuestionDocumentRow {
  const { t } = mobileTranslator(locale);
  const fields = dossier.fields;
  const sale = dossier.kind === 'sales_invoice' || dossier.kind === 'sales_credit_note';
  const file =
    dossier.documents.find((d) => d.role === 'original')?.document ?? dossier.documents[0]?.document ?? null;
  const party = (sale ? fields.buyer.name : fields.supplier.name)?.trim();
  const name = party || file?.name || t('finance.q.unnamed');
  const day = fields.issueDate ? financeDate(fields.issueDate, locale) : null;
  const note = [day, fields.invoiceNumber?.trim() || null].filter(Boolean).join(' · ') || null;
  const amount = fields.totalGross !== null ? financeMoney(fields.totalGross, fields.currency, locale) : null;
  return {
    dossierId: dossier.id,
    name,
    note,
    amount,
    label: [name, day, fields.invoiceNumber, amount].filter(Boolean).join(', '),
    original: file ? { id: file.id, name: file.name, mediaType: file.mediaType } : null,
  };
}

/** The documents to read and show: the first five, or all once asked; `more` is how many “Show all” adds. */
export function documentsShown(
  dossierIds: readonly string[],
  all: boolean,
): { ids: readonly string[]; more: number } {
  if (all || dossierIds.length <= CHAT_DOCUMENTS_SHOWN) return { ids: dossierIds, more: 0 };
  return {
    ids: dossierIds.slice(0, CHAT_DOCUMENTS_SHOWN),
    more: dossierIds.length - CHAT_DOCUMENTS_SHOWN,
  };
}

/**
 * Whether the card's own list (a business's receipts, a supplier's invoices) is only documents the chat card lists with
 * their originals already, so the same names don't show twice. A party's payments stay.
 */
export function listShownBelow(
  card: Pick<QuestionCard, 'list' | 'listAll'>,
  dossierIds: readonly string[],
): boolean {
  const rows = card.listAll ?? card.list ?? [];
  if (!rows.length || !dossierIds.length) return false;
  const ids = new Set(dossierIds);
  return rows.every((r) => ids.has(r.key));
}
