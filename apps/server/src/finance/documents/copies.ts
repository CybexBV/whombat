/**
 * Copies Finance settles by itself, and whose word a copy is (docs/architecture/finance.md, “Dossiers, routing and
 * questions”). A twin (`twins.ts`) normally asks the owner. Finance settles it without asking only when it can tell for
 * sure: the two came in the same mail and say the same invoice (a supplier that bills through Stripe sends the invoice
 * and its payment receipt together), or one is the other sent again, page for page the same text. Of an invoice and
 * its payment receipt from one mail the invoice is the one kept, so the books and the accountant get the invoice.
 *
 * A copy is the person's when they said so (they answered “Yes, a copy”, or marked it a copy on its page): it stays as
 * they left it. Every other copy is Finance's own, either still asking or settled by itself, and is planned again from
 * today's facts whenever it or the invoice it points to changes. Finance's own decision is kept as its own answer to
 * the copy question (withdrawn, with `automatic` and why), so the two can't be confused later; a person's is an
 * answered question.
 */
import { type DossierStatus, type InvoiceFields, type JsonObject, newId } from '@whombat/core';
import { and, asc, eq, inArray, isNotNull, ne, notInArray, sql } from 'drizzle-orm';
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
import {
  currencyOfFields,
  grossOfFields,
  liveTwins,
  NOT_LIVE_DOSSIER_STATUSES,
  twinKindGroup,
  twinKindsFor,
} from './twins';
import type { DossierRow, QuestionRow } from './views';

type Reader = Pick<Db | Tx, 'select'>;

/** Why Finance settled a copy by itself: the same mail says the same invoice, or the same text came again. */
export type CopyReason = 'same_mail' | 'same_text';

/** What the copy rules compare of one dossier. */
export interface CopySide {
  adminId: string | null;
  counterpartyId: string | null;
  kind: string;
  invoiceNumberNorm: string | null;
  fields: Pick<InvoiceFields, 'currency' | 'totalGross' | 'amountDue' | 'issueDate'>;
  /** The mails its documents came in (`connectionId` and `messageId`). */
  mails: readonly string[];
  /** Each document's text, page by page with whitespace made even; documents without text are left out. */
  texts: readonly string[];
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
/** How many lines from the top of page 1 a title may stand. */
const TITLE_LINES = 8;
// Stripe's receipt has both of these (“Date paid”, “Amount paid”); a paid invoice says what is due.
const PAID_PAIRS: readonly [RegExp, RegExp][] = [
  [/\bdate paid\b/i, /\bamount paid\b/i],
  [/\b(?:betaaldatum|datum betaald)\b/i, /\b(?:betaald bedrag|bedrag betaald)\b/i],
];

/** Whether page 1's text reads as a payment receipt: its title says so, or it says when and how much was paid. */
export function readsAsPaymentReceipt(page1: string): boolean {
  const lines = page1
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, TITLE_LINES);
  if (lines.some((line) => RECEIPT_TITLE.test(line))) return true;
  return PAID_PAIRS.some(([when, much]) => when.test(page1) && much.test(page1));
}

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
 * `a` is a copy of `b` from the same mail: the same business (or `a` still waits for one, so it never asks which
 * business a copy is for), supplier, kind group, number, currency and total, and the same day, or one of them is the
 * payment receipt (paid on another day than issued).
 */
export function sameMailCopy(a: CopySide, b: CopySide): boolean {
  return (
    (a.adminId === null || a.adminId === b.adminId) &&
    sharesMail(a, b) &&
    sameParty(a, b) &&
    twinKindGroup(a.kind) === twinKindGroup(b.kind) &&
    sameNumber(a, b) &&
    sameMoney(a, b) &&
    (sameDay(a, b) || a.paymentReceipt || b.paymentReceipt)
  );
}

/** The same invoice sent again: the same business, supplier, kind, number, money and day, and the same text. */
export function sameTextCopy(a: CopySide, b: CopySide): boolean {
  if (a.adminId === null || a.adminId !== b.adminId) return false;
  if (!sameParty(a, b) || a.kind !== b.kind || !sameNumber(a, b) || !sameMoney(a, b) || !sameDay(a, b))
    return false;
  if (a.texts.length === 0 || a.texts.length !== b.texts.length) return false;
  const left = [...a.texts].sort();
  const right = [...b.texts].sort();
  return left.every((text, i) => text === right[i]);
}

/** Why `copy` is surely a copy of `original`, or null when the owner is asked. */
export function copyReason(copy: CopySide, original: CopySide): CopyReason | null {
  if (sameMailCopy(copy, original)) return 'same_mail';
  if (sameTextCopy(copy, original)) return 'same_text';
  return null;
}

/** Whether `invoice` takes the place of `receipt`: one mail's invoice and its payment receipt, in one business. */
export function takesReceiptsPlace(invoice: CopySide, receipt: CopySide): boolean {
  return (
    invoice.adminId === receipt.adminId &&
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
      .select({ id: financeDocuments.id, mediaType: financeDocuments.mediaType })
      .from(financeDocuments)
      .where(inArray(financeDocuments.id, ids)),
  ]);
  const mails = sources.flatMap((s) => {
    const key = s.source === 'mail' ? mailKey(s.sourceRef) : null;
    return key ? [key] : [];
  });
  const byDocument = new Map<string, { page: number; text: string }[]>();
  for (const p of pages) {
    const text = evenText(p.text);
    if (!text) continue;
    byDocument.set(p.documentId, [...(byDocument.get(p.documentId) ?? []), { page: p.page, text }]);
  }
  const texts = [...byDocument.values()].map((list) => list.map((p) => `${p.page}:${p.text}`).join('\f'));
  const firstPages = pages.filter((p) => p.page === 1 && p.text.trim());
  const eInvoice = documents.some((d) => d.mediaType.includes('xml'));
  return {
    ...side,
    mails: [...new Set(mails)],
    texts,
    paymentReceipt:
      !eInvoice && firstPages.length > 0 && firstPages.every((p) => readsAsPaymentReceipt(p.text)),
  };
}

/**
 * For a dossier that waits for a business: live dossiers, waiting or placed, that may be the same invoice (the same
 * supplier, kind group and number). Only the same mail settles them; twins are otherwise found only within a business.
 */
async function waitingNamesakes(db: Reader, row: DossierRow): Promise<DossierRow[]> {
  if (row.adminId || !row.counterpartyId || !row.invoiceNumberNorm) return [];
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
      ),
    )
    .orderBy(asc(financeDossiers.createdAt), asc(financeDossiers.id));
}

/** What twins make of a dossier as planned now. */
export type CopyOutcome =
  /** No live twin: it is an invoice of its own. */
  | { kind: 'none' }
  /** A copy of `of`: settled by Finance (`because`), or asking the owner (`because` null). */
  | { kind: 'copy'; of: string; because: CopyReason | null }
  /** An invoice that takes the place of its mail's payment receipt, which becomes its copy. */
  | { kind: 'displaces'; receipt: DossierRow };

/**
 * Whether a live payment receipt may give way to its invoice: nothing about it is anyone's yet. Not booked, no
 * booking but a draft booking's rules made (none approved, posted or rejected), no field a person or the assistant
 * set, not typed by a person and no question a person answered.
 */
export async function mayGiveWay(db: Reader, receipt: DossierRow): Promise<boolean> {
  if (receipt.status === 'booked' || NOT_LIVE_DOSSIER_STATUSES.includes(receipt.status as DossierStatus))
    return false;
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
        ),
      )
      .limit(1),
  ]);
  if (proposals.some((p) => p.status !== 'draft' || p.madeBy !== 'rule')) return false;
  return answered.length === 0;
}

/**
 * Whether `row` is a copy and of what, as twins find it now. `settles`: Finance may settle it by itself (the save path);
 * otherwise a twin always asks. `documentIds`: a new dossier's documents, attached after it is written.
 */
export async function copyOutcome(
  db: Reader,
  row: DossierRow,
  options: { settles: boolean; documentIds?: readonly string[] | undefined },
): Promise<CopyOutcome> {
  if (!options.settles) {
    const [twin] = await liveTwins(db, row);
    return twin ? { kind: 'copy', of: twin.id, because: null } : { kind: 'none' };
  }
  const twins = await liveTwins(db, row);
  // Waiting for a business, only the same mail decides, and only by itself: a waiting document never asks it.
  const waiting = twins.length === 0 ? await waitingNamesakes(db, row) : [];
  if (twins.length === 0 && waiting.length === 0) return { kind: 'none' };
  const mine = await copySide(db, row, options.documentIds);
  for (const candidate of waiting) {
    const theirs = await copySide(db, candidate);
    if (!sameMailCopy(mine, theirs)) continue;
    if (takesReceiptsPlace(mine, theirs) && waiting.length === 1 && (await mayGiveWay(db, candidate)))
      return { kind: 'displaces', receipt: candidate };
    return { kind: 'copy', of: candidate.id, because: 'same_mail' };
  }
  const [twin] = twins;
  if (!twin) return { kind: 'none' };
  const theirs = await copySide(db, twin);
  const because = copyReason(mine, theirs);
  if (
    because === 'same_mail' &&
    twins.length === 1 &&
    twin.adminId === row.adminId &&
    takesReceiptsPlace(mine, theirs) &&
    (await mayGiveWay(db, twin))
  )
    return { kind: 'displaces', receipt: twin };
  return { kind: 'copy', of: twin.id, because };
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
 * Whose word a dossier being a copy is: Finance's while its copy question is open or Finance settled it by itself;
 * else the person's (they answered it, or marked it a copy on its page).
 */
export async function copyDecidedBy(db: Reader, dossierId: string): Promise<'finance' | 'person'> {
  const questions = await copyQuestions(db, dossierId);
  if (questions.some((q) => q.status === 'open')) return 'finance';
  const latest = questions.at(-1);
  return latest && isOwnAnswer(latest) ? 'finance' : 'person';
}

/** Where a dossier's copy question stands: open, settled by Finance (of what, why), or neither. */
export async function copyQuestionState(
  db: Reader,
  dossierId: string,
): Promise<{ open: boolean; settled: { of: string | null; because: string } | null }> {
  const questions = await copyQuestions(db, dossierId);
  if (questions.some((q) => q.status === 'open')) return { open: true, settled: null };
  const latest = questions.at(-1);
  if (!latest || !isOwnAnswer(latest)) return { open: false, settled: null };
  const of = typeof latest.answer?.of === 'string' ? latest.answer.of : null;
  return { open: false, settled: { of, because: latest.answer?.automatic as string } };
}

/** The same check in SQL, for the round that finds Finance's own copies: the newest copy question decides. */
export function ownCopySql() {
  return sql`(
    select q.status = 'open' or (q.status = 'withdrawn' and q.answer->>'automatic' is not null)
    from finance_questions q
    where q.dossier_id = ${financeDossiers.id} and q.reason = 'possible_duplicate'
    order by (q.status = 'open') desc, coalesce(q.answered_at, q.created_at) desc, q.id desc
    limit 1
  ) is true`;
}

/**
 * Keeps Finance's own decision that `row` is a copy (of `row.duplicateOf`, for `because`): an open copy question is
 * closed with it, else it is kept as a closed question of its own, once per decision.
 */
export async function recordOwnCopy(
  tx: Tx,
  ctx: Pick<ApplyContext, 'burrow' | 'now' | 'emit'>,
  row: DossierRow,
  because: CopyReason,
): Promise<void> {
  const answer: JsonObject = { duplicate: true, automatic: because, of: row.duplicateOf };
  const questions = await copyQuestions(tx, row.id);
  const open = questions.filter((q) => q.status === 'open');
  if (open.length > 0) {
    await closeQuestions(tx, ctx, open, { by: null, answer });
    return;
  }
  const latest = questions.at(-1);
  if (
    latest &&
    isOwnAnswer(latest) &&
    latest.answer?.automatic === because &&
    latest.answer?.of === row.duplicateOf
  )
    return;
  await keepClosed(tx, ctx, row, 'withdrawn', answer, null);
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
