/**
 * Copies Finance settles by itself, and whose word a copy is (docs/architecture/finance.md, “Dossiers, routing and
 * questions”). A twin (`twins.ts`) normally asks the owner. Finance settles it without asking only when it can tell for
 * sure: the two came in the same mail and say the same invoice (a supplier that bills through Stripe sends the invoice
 * and its payment receipt together), or one is the other sent again, page for page the same text. Of an invoice and
 * its payment receipt from one mail the invoice is the one kept, so the books and the accountant get the invoice.
 *
 * A copy is the person's when they said so (they answered “Yes, a copy”, or marked it a copy on its page): it stays as
 * they left it. Every other copy is Finance's own. One Finance settled follows its original: it moves with it, points
 * past it when the original becomes a copy itself, and asks when the original no longer says the same; it never goes
 * live by itself. One that only asks (Finance's open guess) is planned again from today's facts and goes live when
 * nothing is its twin. Finance's decision is kept as its own answer to the copy question (withdrawn, with `automatic`
 * and why), so the two can't be confused later; a person's is an answered question.
 */
import {
  type DossierStatus,
  type FinanceRouting,
  type InvoiceFields,
  type JsonObject,
  newId,
} from '@whombat/core';
import { and, asc, eq, inArray, isNotNull, ne, notInArray, or, sql } from 'drizzle-orm';
import type { ApplyContext } from '../../commit/types';
import type { Db, Tx } from '../../db/client';
import {
  financeDocumentPages,
  financeDocumentSources,
  financeDocuments,
  financeDossierDocuments,
  financeDossiers,
  financeProposals,
  financeQuestions,
} from '../../db/schema/index';
import { closeQuestions } from './questions';
import { PDF_TEXT_MAX_CHARS } from './read';
import {
  currencyOfFields,
  grossOfFields,
  isSameKindNumberedTwin,
  liveTwins,
  NOT_LIVE_DOSSIER_STATUSES,
  twinKindGroup,
  twinKindsFor,
} from './twins';
import type { DossierRow, QuestionRow } from './views';

type Reader = Pick<Db | Tx, 'select'>;

/** Why Finance settled a copy by itself: the same mail says the same invoice, or the same text came again. */
export type CopyReason = 'same_mail' | 'same_text';

const asCopyReason = (value: unknown): CopyReason => (value === 'same_mail' ? 'same_mail' : 'same_text');

/** What the copy rules compare of one dossier. */
export interface CopySide {
  adminId: string | null;
  counterpartyId: string | null;
  kind: string;
  invoiceNumberNorm: string | null;
  fields: Pick<InvoiceFields, 'currency' | 'totalGross' | 'amountDue' | 'issueDate'>;
  /** The mails its documents came in (`connectionId` and `messageId`). */
  mails: readonly string[];
  /**
   * Each document's text, page by page with whitespace made even; null for a document whose text isn't whole (a page
   * without text, pages not read, or cut at the reader's limit), which never counts as the same text.
   */
  texts: readonly (string | null)[];
  /** Its page 1 reads as a payment receipt (and it holds no e-invoice). */
  paymentReceipt: boolean;
}

/** One mail, as a key: the connection it came through and its message id. */
export function mailKey(ref: JsonObject): string | null {
  const messageId = typeof ref.messageId === 'string' ? ref.messageId : null;
  if (!messageId) return null;
  const connectionId = typeof ref.connectionId === 'string' ? ref.connectionId : '';
  return `${connectionId}\u0000${messageId}`;
}

/** A page's text with its whitespace made even, so two readings of one file compare equal. */
export function evenText(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

// A payment receipt's title, near the top of page 1. Not how the reader types the document: Stripe's receipt prints
// “Invoice number” and is read as an invoice; this tells the two apart for copies only.
const RECEIPT_TITLE =
  /^(?:payment\s+)?(?:receipt|betaalbewijs|betalingsbewijs|kwitantie|ontvangstbewijs|quittance|re[çc]u|quittung|zahlungsbeleg|zahlungsbest[äa]tigung)\b/i;
// An invoice's title: the word alone, or with the invoice's own number (one with a digit), never a label such as
// “Invoice number” or “Invoice date”, which a receipt prints too.
const INVOICE_TITLE =
  /^(?:tax\s+|vat\s+|btw[-\s]?)?(?:invoice|factuur|rechnung|facture|fattura|factura)(?:\s*(?:#|no\.?|nr\.?)?\s*(?=[\w\-/.]*\d)[\w\-/.]+)?\s*:?$/i;
/** How many lines from the top of page 1 a title may stand. */
const TITLE_LINES = 8;
// Stripe's receipt has both of these (“Date paid”, “Amount paid”); a paid invoice says what is due.
const PAID_PAIRS: readonly [RegExp, RegExp][] = [
  [/\bdate paid\b/i, /\bamount paid\b/i],
  [/\b(?:betaaldatum|datum betaald)\b/i, /\b(?:betaald bedrag|bedrag betaald)\b/i],
];

/**
 * Whether page 1's text reads as a payment receipt. The first title near the top decides: a receipt's says so, an
 * invoice's says it isn't one, also when the invoice was paid and says when and how much. Without a title, a page that
 * says when and how much was paid is one.
 */
export function readsAsPaymentReceipt(page1: string): boolean {
  const lines = page1
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, TITLE_LINES);
  for (const line of lines) {
    if (RECEIPT_TITLE.test(line)) return true;
    if (INVOICE_TITLE.test(line)) return false;
  }
  return PAID_PAIRS.some(([when, much]) => when.test(page1) && much.test(page1));
}

/** How many days a payment receipt may come after its invoice and still be paid for that invoice. */
export const RECEIPT_DAYS = 45;

const DAY_MS = 86_400_000;
const dayNumber = (day: string): number | null => {
  const ms = Date.parse(`${day}T00:00:00Z`);
  return Number.isNaN(ms) ? null : Math.round(ms / DAY_MS);
};

const sameNumber = (a: CopySide, b: CopySide) =>
  a.invoiceNumberNorm !== null && a.invoiceNumberNorm !== '' && a.invoiceNumberNorm === b.invoiceNumberNorm;
const sameParty = (a: CopySide, b: CopySide) =>
  a.counterpartyId !== null && a.counterpartyId === b.counterpartyId;
const sameMoney = (a: CopySide, b: CopySide) => {
  const currency = currencyOfFields(a.fields as InvoiceFields);
  const gross = grossOfFields(a.fields as InvoiceFields);
  return (
    currency !== null &&
    currency === currencyOfFields(b.fields as InvoiceFields) &&
    gross !== null &&
    gross === grossOfFields(b.fields as InvoiceFields)
  );
};
const sameDay = (a: CopySide, b: CopySide) =>
  a.fields.issueDate !== null && a.fields.issueDate === b.fields.issueDate;
const sharesMail = (a: CopySide, b: CopySide) => a.mails.some((m) => b.mails.includes(m));

/**
 * One of the two is the payment receipt of the other: exactly one reads as a receipt, and it is dated on the invoice's
 * day or up to `RECEIPT_DAYS` after it. A receipt from before its invoice, or months later, is another month's.
 */
function paidAfter(a: CopySide, b: CopySide): boolean {
  if (a.paymentReceipt === b.paymentReceipt) return false;
  const [receipt, invoice] = a.paymentReceipt ? [a, b] : [b, a];
  const paid = receipt.fields.issueDate ? dayNumber(receipt.fields.issueDate) : null;
  const issued = invoice.fields.issueDate ? dayNumber(invoice.fields.issueDate) : null;
  if (paid === null || issued === null) return false;
  return paid >= issued && paid - issued <= RECEIPT_DAYS;
}

/** The same invoice by what both say: supplier, kind group, number, currency and total, and day (or paid after it). */
function samePurchase(a: CopySide, b: CopySide): boolean {
  return (
    sameParty(a, b) &&
    twinKindGroup(a.kind) === twinKindGroup(b.kind) &&
    sameNumber(a, b) &&
    sameMoney(a, b) &&
    (sameDay(a, b) || paidAfter(a, b))
  );
}

/**
 * `a` is a copy of `b` from the same mail: the same business (or `a` still waits for one, so it never asks which
 * business a copy is for), supplier, kind group, number, currency and total, and the same day, or one of them is the
 * payment receipt of the other (paid on its day or up to `RECEIPT_DAYS` later).
 */
export function sameMailCopy(a: CopySide, b: CopySide): boolean {
  return (a.adminId === null || a.adminId === b.adminId) && sharesMail(a, b) && samePurchase(a, b);
}

/** Every document of both has its whole text, and the two say the same, page for page. */
function sameWholeText(a: CopySide, b: CopySide): boolean {
  if (a.texts.length === 0 || a.texts.length !== b.texts.length) return false;
  if ([...a.texts, ...b.texts].some((text) => text === null)) return false;
  const left = [...(a.texts as string[])].sort();
  const right = [...(b.texts as string[])].sort();
  return left.every((text, i) => text === right[i]);
}

/** The same invoice sent again: the same business, supplier, kind, number, money and day, and the same whole text. */
export function sameTextCopy(a: CopySide, b: CopySide): boolean {
  if (a.adminId === null || a.adminId !== b.adminId) return false;
  if (!sameParty(a, b) || a.kind !== b.kind || !sameNumber(a, b) || !sameMoney(a, b) || !sameDay(a, b))
    return false;
  return sameWholeText(a, b);
}

/** Why `copy` is surely a copy of `original`, or null when the owner is asked. */
export function copyReason(copy: CopySide, original: CopySide): CopyReason | null {
  if (sameMailCopy(copy, original)) return 'same_mail';
  if (sameTextCopy(copy, original)) return 'same_text';
  return null;
}

/**
 * Whether a copy Finance settled still says what its original says, wherever the original is now: for the same mail
 * the same purchase (supplier, kind group, number, money, and day or paid after it), for the same text also the same
 * kind and day. Its mail and text don't change; what a reader or a person corrects does.
 */
export function stillCopyOf(copy: CopySide, original: CopySide, because: CopyReason): boolean {
  if (because === 'same_text')
    return copy.kind === original.kind && samePurchase(copy, original) && sameDay(copy, original);
  return samePurchase(copy, original);
}

/**
 * Whether `invoice` takes the place of `receipt`: one mail's invoice and its payment receipt, the invoice in the
 * receipt's business or still waiting for one (it then takes the receipt's business).
 */
export function takesReceiptsPlace(invoice: CopySide, receipt: CopySide): boolean {
  return (
    (invoice.adminId === null || invoice.adminId === receipt.adminId) &&
    sameMailCopy(invoice, receipt) &&
    receipt.paymentReceipt &&
    !invoice.paymentReceipt
  );
}

/**
 * What the copy rules read of a dossier: its own fields, the mails and text of its documents (and of `documentIds`, a
 * new dossier's documents, attached only after it is written).
 */
export async function copySide(
  db: Reader,
  row: Pick<DossierRow, 'id' | 'adminId' | 'counterpartyId' | 'kind' | 'invoiceNumberNorm' | 'fields'>,
  documentIds: readonly string[] = [],
): Promise<CopySide> {
  const attached = await db
    .select({ id: financeDossierDocuments.documentId })
    .from(financeDossierDocuments)
    .where(eq(financeDossierDocuments.dossierId, row.id));
  const ids = [...new Set([...attached.map((d) => d.id), ...documentIds])];
  const side: CopySide = {
    adminId: row.adminId,
    counterpartyId: row.counterpartyId,
    kind: row.kind,
    invoiceNumberNorm: row.invoiceNumberNorm,
    fields: row.fields,
    mails: [],
    texts: [],
    paymentReceipt: false,
  };
  if (ids.length === 0) return side;
  const [sources, pages, documents] = await Promise.all([
    db
      .select({ source: financeDocumentSources.source, sourceRef: financeDocumentSources.sourceRef })
      .from(financeDocumentSources)
      .where(inArray(financeDocumentSources.documentId, ids)),
    db
      .select({
        documentId: financeDocumentPages.documentId,
        page: financeDocumentPages.page,
        text: financeDocumentPages.text,
      })
      .from(financeDocumentPages)
      .where(inArray(financeDocumentPages.documentId, ids))
      .orderBy(asc(financeDocumentPages.documentId), asc(financeDocumentPages.page)),
    db
      .select({
        id: financeDocuments.id,
        mediaType: financeDocuments.mediaType,
        pageCount: financeDocuments.pageCount,
      })
      .from(financeDocuments)
      .where(inArray(financeDocuments.id, ids)),
  ]);
  const mails = sources.flatMap((s) => {
    const key = s.source === 'mail' ? mailKey(s.sourceRef) : null;
    return key ? [key] : [];
  });
  const firstPages = pages.filter((p) => p.page === 1 && p.text.trim());
  const eInvoice = documents.some((d) => d.mediaType.includes('xml'));
  return {
    ...side,
    mails: [...new Set(mails)],
    texts: documents.map((d) =>
      wholeText(
        d.pageCount,
        pages.filter((p) => p.documentId === d.id),
      ),
    ),
    paymentReceipt:
      !eInvoice && firstPages.length > 0 && firstPages.every((p) => readsAsPaymentReceipt(p.text)),
  };
}

/**
 * A document's text as one string, or null unless it is whole: every page it has (its page count known) has text, and
 * nothing came near the reader's limit, where the rest would have been cut.
 */
export function wholeText(
  pageCount: number | null,
  pages: readonly { page: number; text: string }[],
): string | null {
  if (!pageCount || pageCount < 1) return null;
  const texts = pages.map((p) => ({ page: p.page, text: evenText(p.text) })).filter((p) => p.text);
  if (texts.length !== pageCount || texts.some((p) => p.page < 1 || p.page > pageCount)) return null;
  const length = pages.reduce((sum, p) => sum + p.text.length + 2, 0);
  if (length >= PDF_TEXT_MAX_CHARS) return null;
  return [`pages:${pageCount}`, ...texts.map((p) => `${p.page}:${p.text}`)].join('\f');
}

/**
 * Live dossiers that may be the same invoice from the same mail as `row` (the same supplier, kind group and number):
 * for a dossier that waits for a business, those waiting or placed; for a placed one, those that wait. Twins in one
 * business are found by `liveTwins`.
 */
async function sameMailNamesakes(db: Reader, row: DossierRow): Promise<DossierRow[]> {
  if (!row.counterpartyId || !row.invoiceNumberNorm) return [];
  return db
    .select()
    .from(financeDossiers)
    .where(
      and(
        eq(financeDossiers.burrowId, row.burrowId),
        eq(financeDossiers.counterpartyId, row.counterpartyId),
        inArray(financeDossiers.kind, twinKindsFor(row.kind)),
        eq(financeDossiers.invoiceNumberNorm, row.invoiceNumberNorm),
        notInArray(financeDossiers.status, NOT_LIVE_DOSSIER_STATUSES),
        ne(financeDossiers.id, row.id),
        ...(row.adminId ? [sql`${financeDossiers.adminId} is null`] : []),
      ),
    )
    .orderBy(asc(financeDossiers.createdAt), asc(financeDossiers.id));
}

/** What twins make of a dossier as planned now. */
export type CopyOutcome =
  /** No live twin: it is an invoice of its own; `gathers`: waiting documents from its mail that become its copies. */
  | { kind: 'none'; gathers: DossierRow[] }
  /**
   * A copy of `of`: settled by Finance (`because`), or asking the owner (`because` null). `lifts`: `of` waits for a
   * business and takes this one's (an invoice taking its payment receipt's place).
   */
  | { kind: 'copy'; of: DossierRow; because: CopyReason | null; lifts: boolean }
  /** An invoice that takes the place of its mail's payment receipt, which becomes its copy. */
  | { kind: 'displaces'; receipt: DossierRow };

const NONE: CopyOutcome = { kind: 'none', gathers: [] };

/**
 * Whether nothing about a dossier is anyone's yet, so Finance may make it a copy or move it by itself: live and not
 * booked, no booking but a draft booking's rules made (none approved, posted or rejected), no field a person or the
 * assistant set, not typed, and no question a person answered. A person's “Which business?” doesn't count: where it is
 * a copy, its invoice is in that same business.
 */
export async function mayGiveWay(db: Reader, receipt: DossierRow): Promise<boolean> {
  if (receipt.status === 'booked' || NOT_LIVE_DOSSIER_STATUSES.includes(receipt.status as DossierStatus))
    return false;
  return nobodysYet(db, receipt);
}

/** Nothing about a dossier is anyone's yet, whatever its status (one being planned may still be Finance's copy). */
async function nobodysYet(db: Reader, receipt: DossierRow): Promise<boolean> {
  if (receipt.status === 'booked' || receipt.status === 'not_invoice') return false;
  if (receipt.receipt !== null) return false;
  if (Object.values(receipt.evidence).some((e) => e.source === 'person' || e.source === 'assistant'))
    return false;
  const [proposals, answered] = await Promise.all([
    db
      .select({ status: financeProposals.status, madeBy: financeProposals.madeBy })
      .from(financeProposals)
      .where(and(eq(financeProposals.dossierId, receipt.id), ne(financeProposals.status, 'superseded'))),
    db
      .select({ id: financeQuestions.id })
      .from(financeQuestions)
      .where(
        and(
          eq(financeQuestions.dossierId, receipt.id),
          eq(financeQuestions.status, 'answered'),
          isNotNull(financeQuestions.answeredBy),
          ne(financeQuestions.reason, 'choose_administration'),
        ),
      )
      .limit(1),
  ]);
  if (proposals.some((p) => p.status !== 'draft' || p.madeBy !== 'rule')) return false;
  return answered.length === 0;
}

/**
 * Whether `row` is a copy and of what, as twins find it now. `settles`: Finance may settle it by itself (the save path);
 * otherwise a twin always asks. `documentIds`: a new dossier's documents, attached after it is written. A twin the
 * person said it isn't a copy of is never settled by itself: it asks, unless an accepted pair answers it.
 */
export async function copyOutcome(
  db: Reader,
  row: DossierRow,
  options: { settles: boolean; documentIds?: readonly string[] | undefined },
): Promise<CopyOutcome> {
  if (!options.settles) {
    const [twin] = await liveTwins(db, row);
    return twin ? { kind: 'copy', of: twin, because: null, lifts: false } : NONE;
  }
  const refused = await notCopiesOf(db, row.id);
  const twins = await liveTwins(db, row);
  const [twin] = twins;
  if (twin) {
    const mine = await copySide(db, row, options.documentIds);
    const theirs = await copySide(db, twin);
    const because = refused.has(twin.id) ? null : copyReason(mine, theirs);
    if (
      because === 'same_mail' &&
      twins.length === 1 &&
      twin.adminId === row.adminId &&
      takesReceiptsPlace(mine, theirs) &&
      (await mayGiveWay(db, twin))
    )
      return { kind: 'displaces', receipt: twin };
    return { kind: 'copy', of: twin, because, lifts: false };
  }
  // Only the same mail settles across waiting and placed, and only by itself: a waiting document never asks it.
  const namesakes = (await sameMailNamesakes(db, row)).filter((n) => !refused.has(n.id));
  if (namesakes.length === 0) return NONE;
  const mine = await copySide(db, row, options.documentIds);
  const matched: { row: DossierRow; side: CopySide }[] = [];
  for (const candidate of namesakes) {
    const theirs = await copySide(db, candidate);
    // The waiting one is the copy side: the same business is asked of a placed copy only.
    if (row.adminId === null ? sameMailCopy(mine, theirs) : sameMailCopy(theirs, mine))
      matched.push({ row: candidate, side: theirs });
  }
  const [first] = matched;
  if (!first) return NONE;
  if (row.adminId === null) {
    if (matched.length === 1 && takesReceiptsPlace(mine, first.side) && (await mayGiveWay(db, first.row)))
      return { kind: 'displaces', receipt: first.row };
    return { kind: 'copy', of: first.row, because: 'same_mail', lifts: false };
  }
  // Placed, with documents from its mail still waiting: the invoice is kept, and the others become its copies.
  if (matched.length === 1 && takesReceiptsPlace(first.side, mine) && (await nobodysYet(db, row)))
    return { kind: 'copy', of: first.row, because: 'same_mail', lifts: true };
  const gathers: DossierRow[] = [];
  for (const m of matched) if (await mayGiveWay(db, m.row)) gathers.push(m.row);
  return { kind: 'none', gathers };
}

/** The business a dossier takes: a copy follows its original's, an invoice takes its receipt's. */
export interface Placement {
  adminId: string | null;
  routing: FinanceRouting | null;
}

/** The business `to` is in, for a dossier that should be there, or null when it is there already. */
export function placementOf(
  row: Pick<DossierRow, 'adminId'>,
  to: Pick<DossierRow, 'adminId' | 'routing'>,
): Placement | null {
  return row.adminId === to.adminId ? null : { adminId: to.adminId, routing: to.routing };
}

/** What a copy Finance settled does now: where it points, whether it asks, and the business it follows. */
export type Following =
  /** It is no longer anyone's copy (its original became its copy): it is planned from today's facts. */
  { kind: 'free' } | { kind: 'copy'; of: string; because: CopyReason | null; place: Placement | null };

/**
 * A copy Finance settled (`because`), or one that asks since its original changed, follows its original: through an
 * original that became a copy to that one's original, into its business; quiet while the original is set aside or still
 * says the same, asking once it doesn't. It never goes live by itself.
 */
export async function followOriginal(
  db: Reader,
  row: DossierRow,
  because: CopyReason,
  open: boolean,
  documentIds?: readonly string[],
): Promise<Following> {
  const load = async (id: string) =>
    (await db.select().from(financeDossiers).where(eq(financeDossiers.id, id)))[0] ?? null;
  const direct = row.duplicateOf as string;
  let original = await load(direct);
  const seen = new Set<string>([row.id]);
  while (
    original?.status === 'duplicate' &&
    original.duplicateOf &&
    !seen.has(original.id) &&
    seen.size < 10
  ) {
    seen.add(original.id);
    if (original.duplicateOf === row.id) return { kind: 'free' };
    original = await load(original.duplicateOf);
  }
  // Gone, or a ring of copies: it keeps pointing where it did and asks.
  if (!original || original.status === 'duplicate')
    return { kind: 'copy', of: direct, because: null, place: null };
  const place = placementOf(row, original);
  if (original.status === 'not_invoice')
    return { kind: 'copy', of: original.id, because: open ? null : because, place };
  const [mine, theirs] = await Promise.all([copySide(db, row, documentIds), copySide(db, original)]);
  return {
    kind: 'copy',
    of: original.id,
    because: stillCopyOf(mine, theirs, because) ? because : null,
    place,
  };
}

/** A dossier's copy questions, newest last. */
async function copyQuestions(db: Reader, dossierId: string): Promise<QuestionRow[]> {
  const rows = await db
    .select()
    .from(financeQuestions)
    .where(and(eq(financeQuestions.dossierId, dossierId), eq(financeQuestions.reason, 'possible_duplicate')));
  const when = (q: QuestionRow) => (q.answeredAt ?? q.createdAt).getTime();
  return rows.sort((a, b) => when(a) - when(b) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** Whether a closed copy question is Finance's own answer (settled by itself), not a person's. */
export function isOwnAnswer(q: Pick<QuestionRow, 'status' | 'answer'>): boolean {
  return q.status === 'withdrawn' && typeof q.answer?.automatic === 'string';
}

/**
 * Where a copy stands, by its copy questions:
 * - `person`: a person said it is a copy (they answered, or marked it on its page): it stays as they left it;
 * - `settled`: Finance's latest own answer, of what and why, kept also while its question is open again (it asks since
 *   its original changed) — such a copy follows its original;
 * - `open`: the question is open. Open without `settled` is Finance's open guess, planned from today's facts.
 */
export interface CopyState {
  person: boolean;
  open: boolean;
  settled: { of: string | null; because: CopyReason } | null;
}

export async function copyState(db: Reader, dossierId: string): Promise<CopyState> {
  const questions = await copyQuestions(db, dossierId);
  const open = questions.some((q) => q.status === 'open');
  const latest = questions.filter((q) => q.status !== 'open').at(-1);
  const settled =
    latest && isOwnAnswer(latest)
      ? {
          of: typeof latest.answer?.of === 'string' ? latest.answer.of : null,
          because: asCopyReason(latest.answer?.automatic),
        }
      : null;
  return { person: !open && !settled, open, settled };
}

/** The SQL twin of a Finance copy that is settled (quiet): no open copy question, and its latest closed one is own. */
export function settledCopySql() {
  return sql`(
    not exists (
      select 1 from finance_questions o
      where o.dossier_id = ${financeDossiers.id} and o.reason = 'possible_duplicate' and o.status = 'open'
    )
    and (
      select q.status = 'withdrawn' and q.answer->>'automatic' is not null
      from finance_questions q
      where q.dossier_id = ${financeDossiers.id} and q.reason = 'possible_duplicate'
      order by coalesce(q.answered_at, q.created_at) desc, q.id desc
      limit 1
    ) is true
  )`;
}

/** The SQL twin of a copy whose question is open (Finance's guess, or a settled copy that asks again). */
export function askingCopySql() {
  return sql`exists (
    select 1 from finance_questions o
    where o.dossier_id = ${financeDossiers.id} and o.reason = 'possible_duplicate' and o.status = 'open'
  )`;
}

/**
 * The dossiers a person said `dossierId` is not a copy of, or that they said are not copies of it (*Not a duplicate*
 * or *Reopen* on a copy): Finance never settles those two as one by itself.
 */
export async function notCopiesOf(db: Reader, dossierId: string): Promise<Set<string>> {
  const rows = await db
    .select({ dossierId: financeQuestions.dossierId, answer: financeQuestions.answer })
    .from(financeQuestions)
    .where(
      and(
        eq(financeQuestions.reason, 'possible_duplicate'),
        eq(financeQuestions.status, 'answered'),
        isNotNull(financeQuestions.answeredBy),
        sql`${financeQuestions.answer}->>'duplicate' = 'false'`,
        or(eq(financeQuestions.dossierId, dossierId), sql`${financeQuestions.answer}->>'of' = ${dossierId}`),
      ),
    );
  const ids = new Set<string>();
  for (const r of rows) {
    const of = typeof r.answer?.of === 'string' ? r.answer.of : null;
    const other = r.dossierId === dossierId ? of : r.dossierId;
    if (other && other !== dossierId) ids.add(other);
  }
  return ids;
}

/**
 * Keeps Finance's own decision that `row` is a copy (of `row.duplicateOf`, for `because`): an open copy question is
 * closed with it, else it is kept as a closed question of its own, once per decision. Returns the questions it closed.
 */
export async function recordOwnCopy(
  tx: Tx,
  ctx: Pick<ApplyContext, 'burrow' | 'now' | 'emit'>,
  row: DossierRow,
  because: CopyReason,
): Promise<QuestionRow[]> {
  const answer: JsonObject = { duplicate: true, automatic: because, of: row.duplicateOf };
  const questions = await copyQuestions(tx, row.id);
  const open = questions.filter((q) => q.status === 'open');
  if (open.length > 0) return closeQuestions(tx, ctx, open, { by: null, answer });
  const latest = questions.at(-1);
  if (
    latest &&
    isOwnAnswer(latest) &&
    latest.answer?.automatic === because &&
    latest.answer?.of === row.duplicateOf
  )
    return [];
  await keepClosed(tx, ctx, row, 'withdrawn', answer, null);
  return [];
}

/**
 * Keeps that a person said `row` is a copy of `of` when no copy question was open to answer (they marked it on its
 * page): an answered question of its own, so the copy stays theirs.
 */
export async function recordPersonsCopy(
  tx: Tx,
  ctx: Pick<ApplyContext, 'burrow' | 'now' | 'emit'>,
  row: DossierRow,
  of: string,
  by: string,
): Promise<void> {
  await keepClosed(tx, ctx, row, 'answered', { duplicate: true, of }, by);
}

/**
 * Keeps that a person said `row` is not a copy of `of` when no copy question was open to answer (*Not a duplicate* or
 * *Reopen* on a copy Finance settled): Finance never settles the two as one again.
 */
export async function recordPersonsNotCopy(
  tx: Tx,
  ctx: Pick<ApplyContext, 'burrow' | 'now' | 'emit'>,
  row: DossierRow,
  of: string,
  by: string,
): Promise<void> {
  await keepClosed(tx, ctx, row, 'answered', { duplicate: false, of }, by);
}

/** Whether the box refuses *Not a duplicate* for `row`, a copy of `original`: one supplier, kind and number. */
export function oneNumberPair(
  row: Pick<DossierRow, 'kind' | 'invoiceNumberNorm' | 'counterpartyId'>,
  original: Pick<DossierRow, 'kind' | 'invoiceNumberNorm' | 'counterpartyId' | 'status'>,
): boolean {
  return (
    !NOT_LIVE_DOSSIER_STATUSES.includes(original.status as DossierStatus) &&
    row.counterpartyId !== null &&
    row.counterpartyId === original.counterpartyId &&
    isSameKindNumberedTwin(row, original)
  );
}

async function keepClosed(
  tx: Tx,
  ctx: Pick<ApplyContext, 'burrow' | 'now' | 'emit'>,
  row: DossierRow,
  status: 'answered' | 'withdrawn',
  answer: JsonObject,
  by: string | null,
): Promise<void> {
  const id = newId('financeQuestion');
  await tx.insert(financeQuestions).values({
    id,
    burrowId: ctx.burrow.id,
    dossierId: row.id,
    adminId: row.adminId,
    reason: 'possible_duplicate',
    status,
    dossierVersion: row.version,
    answer,
    createdAt: ctx.now,
    answeredAt: ctx.now,
    answeredBy: by,
  });
  await ctx.emit({
    type: 'finance.question_answered',
    kind: 'System',
    text: null,
    where: null,
    payload: { questionId: id, dossierId: row.id, reason: 'possible_duplicate', status },
  });
}
