/**
 * Copies Finance settles by itself, and whose word a copy is (docs/architecture/finance.md, “Dossiers, routing and
 * questions”). A twin (`twins.ts`) normally asks the owner. Finance settles it without asking only when it can tell for
 * sure: the two came in the same mail and say the same invoice (a supplier that bills through Stripe sends the invoice
 * and its payment receipt together), or one is the other sent again, page for page the same text. Of an invoice and
 * its payment receipt from one mail the invoice is the one kept, so the books and the accountant get the invoice.
 *
 * A copy is the person's when they said so (they answered “Yes, a copy”, or marked it a copy on its page): it stays as
 * they left it. Every other copy is Finance's own. One Finance settled follows its original: it moves with it, points
 * past it when the original becomes a copy that doesn't ask, and asks when the original no longer says the same; it
 * never goes live by itself. One that only asks (Finance's open guess) follows its original too while the two say the
 * same as twins compare them (or a person corrected only the original), so a purchase is never booked twice; it moves
 * with it only where nothing of its own decided its business. Once they don't say the same, it is planned again from
 * today's facts and goes live when nothing is its twin. A copy that follows keeps its own routing, so its business
 * never looks chosen and, live again, it goes where its own routing puts it. One mail's invoice and payment receipt
 * never stand in two businesses: the receipt waits with its waiting invoice, or the later one asks. Finance's decision
 * is kept as its own answer to the copy question (withdrawn, with `automatic` and why), so the two can't be confused
 * later; a person's is an answered question, kept after every decision before it.
 */
import {
  type DossierKind,
  type DossierStatus,
  type FieldEvidence,
  type FinanceRouting,
  type InvoiceFields,
  type JsonObject,
  newId,
} from '@whombat/core';
import { ourParty, routedAdministration } from '@whombat/core/finance';
import { and, asc, eq, inArray, isNotNull, isNull, ne, notInArray, or, type SQL, sql } from 'drizzle-orm';
import type { ApplyContext } from '../../commit/types';
import type { Db, Tx } from '../../db/client';
import {
  financeAcceptedTwinPairs,
  financeDocumentPages,
  financeDocumentSources,
  financeDocuments,
  financeDossierDocuments,
  financeDossiers,
  financeProposals,
  financeQuestions,
} from '../../db/schema/index';
import { closeQuestions, type Settled } from './questions';
import { PDF_TEXT_MAX_CHARS } from './read';
import {
  currencyOfFields,
  grossOfFields,
  isCrossKindNumberedTwin,
  isNumberlessTwin,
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
// An invoice's heading word at the start of a line, and what follows it on that line.
const INVOICE_WORD =
  /^(?:tax\s+|vat\s+|btw[-\s]?)?(?:invoice|factuur|rechnung|facture|fattura|factura)(?![\p{L}\d])\s*(.*)$/iu;
// The invoice's own number after the word (“Invoice #INV-0012”, “Factuur nr. 2026-001”).
const OWN_NUMBER = /^(?:#|(?:no|nr)\.?)?\s*(?=[\w\-/.]*\d)[\w\-/.]+\s*:?$/i;
// A label a receipt prints too: “Invoice number …”, “Invoice date”, “Invoice: 12”, “Invoice paid”.
const INVOICE_LABEL =
  /^(?::\s*\S|[-_.\s]*(?:number|nummer|numero|numéro|num|nr|no|id|ref|reference|referentie|date|datum|period|periode|due|total|totaal|amount|bedrag|paid|betaald|details|address|adres)(?!\p{L}))/iu;

/**
 * Whether a line is an invoice's title: the word alone, with its own number, or with other words after it (a number
 * with a space in it, the supplier's name), but never a label such as “Invoice number” or “Invoice date”.
 */
export function invoiceTitle(line: string): boolean {
  const rest = INVOICE_WORD.exec(line)?.[1];
  if (rest === undefined) return false;
  if (rest === '' || rest === ':' || OWN_NUMBER.test(rest)) return true;
  return !INVOICE_LABEL.test(rest);
}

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
    if (invoiceTitle(line)) return false;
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

/**
 * The same invoice sent again: the same business (or both still wait for one), supplier (or both have none yet), kind,
 * number, money and day, and the same whole text.
 */
export function sameTextCopy(a: CopySide, b: CopySide): boolean {
  if (a.adminId !== b.adminId || a.counterpartyId !== b.counterpartyId) return false;
  if (a.kind !== b.kind || !sameNumber(a, b) || !sameMoney(a, b) || !sameDay(a, b)) return false;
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
 * the same purchase (supplier, kind group, number, money, and day or paid after it), for the same text the same kind,
 * number, money and day, and the same supplier or none on the copy (an original named after it settled is still the
 * one it copies). Its mail and text don't change; what a reader or a person corrects does.
 */
export function stillCopyOf(copy: CopySide, original: CopySide, because: CopyReason): boolean {
  if (because === 'same_text')
    return (
      copy.kind === original.kind &&
      (copy.counterpartyId === null || copy.counterpartyId === original.counterpartyId) &&
      sameNumber(copy, original) &&
      sameMoney(copy, original) &&
      sameDay(copy, original)
    );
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
 * Finance's copies (status `duplicate`) whose documents came in one of `mails` (keys from `mailKey`), other than `row`,
 * or, with `which`, the dossiers of those mails it names: the hourly rounds take a mail's invoice before its payment
 * receipt (planning copies again, and reading again those `which` says are read again).
 */
export async function mailCopies(
  db: Reader,
  row: Pick<DossierRow, 'id' | 'burrowId'>,
  mails: readonly string[],
  options: { which?: SQL | undefined } = {},
) {
  const messageIds = [...new Set(mails.map((m) => m.slice(m.indexOf('\u0000') + 1)))];
  if (messageIds.length === 0) return [];
  const rows = await db
    .select({ dossier: financeDossiers, ref: financeDocumentSources.sourceRef })
    .from(financeDocumentSources)
    .innerJoin(
      financeDossierDocuments,
      eq(financeDossierDocuments.documentId, financeDocumentSources.documentId),
    )
    .innerJoin(financeDossiers, eq(financeDossiers.id, financeDossierDocuments.dossierId))
    .where(
      and(
        eq(financeDossiers.burrowId, row.burrowId),
        options.which ?? eq(financeDossiers.status, 'duplicate'),
        ne(financeDossiers.id, row.id),
        eq(financeDocumentSources.source, 'mail'),
        inArray(sql`${financeDocumentSources.sourceRef}->>'messageId'`, messageIds),
      ),
    )
    .orderBy(asc(financeDossiers.createdAt), asc(financeDossiers.id));
  const found = new Map<string, DossierRow>();
  for (const r of rows) {
    const key = mailKey(r.ref);
    if (key && mails.includes(key)) found.set(r.dossier.id, r.dossier);
  }
  return [...found.values()];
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
 * for a dossier that waits for a business, those waiting or placed; for a placed one, those that wait or are in
 * another business. Twins in one business are found by `liveTwins`.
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
        ...(row.adminId
          ? [or(isNull(financeDossiers.adminId), ne(financeDossiers.adminId, row.adminId))]
          : []),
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
   * business and takes this one's (an invoice taking its payment receipt's place). `stays`: it asks about one in
   * another business and stays in its own.
   */
  | { kind: 'copy'; of: DossierRow; because: CopyReason | null; lifts: boolean; stays?: boolean }
  /**
   * An invoice that takes the place of its mail's payment receipt, which becomes its copy; `takesPlace`: the invoice
   * takes the receipt's business too, else the receipt waits with it for one.
   */
  | { kind: 'displaces'; receipt: DossierRow; takesPlace: boolean };

const NONE: CopyOutcome = { kind: 'none', gathers: [] };

/**
 * Whether nothing about a dossier is anyone's yet, so Finance may make it a copy or move it by itself: live and not
 * booked, no booking but a draft booking's rules made (none approved, posted or rejected), no field a person or the
 * assistant set, not typed, no question a person answered, and no pair the owner kept apart. A person's “Which
 * business?” doesn't count: where it is a copy, its invoice is in that same business.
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
  const [proposals, answered, paired] = await Promise.all([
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
    // The owner said it and another one are both invoices: its place is theirs to change.
    db
      .select({ id: financeAcceptedTwinPairs.dossierAId })
      .from(financeAcceptedTwinPairs)
      .where(
        or(
          eq(financeAcceptedTwinPairs.dossierAId, receipt.id),
          eq(financeAcceptedTwinPairs.dossierBId, receipt.id),
        ),
      )
      .limit(1),
  ]);
  if (proposals.some((p) => p.status !== 'draft' || p.madeBy !== 'rule')) return false;
  return answered.length === 0 && paired.length === 0;
}

/**
 * Whether a waiting dossier may take `adminId` from another document of its mail: its own routing names no business of
 * the owner's, or names that one among others. One that points elsewhere keeps asking “Which business?”.
 */
export function mayTakeBusiness(routing: FinanceRouting | null, adminId: string): boolean {
  if (!routing || routing.reason === 'no_evidence' || routing.reason === 'not_ours') return true;
  return routing.candidates.length === 0 || routing.candidates.includes(adminId);
}

/** Whether a person or the assistant chose a dossier's business. */
export const chosenBusiness = (routing: FinanceRouting | null): boolean =>
  routing?.rule === 'person' || routing?.rule === 'assistant';

/** What `ownBusiness` reads of a dossier. */
type OwnRouting = Pick<DossierRow, 'adminId' | 'routing' | 'kind' | 'evidence'>;

/**
 * Whether the assistant set what routing reads of a dossier: its own side (the buyer on a purchase), its kind or its
 * day. Its fields pointing away from the business it was in keep it there while the owner is asked (`conflict`).
 */
function assistantRouted(row: Pick<DossierRow, 'kind' | 'evidence'>): boolean {
  const side = ourParty(row.kind as DossierKind);
  return Object.entries(row.evidence).some(
    ([path, e]) =>
      e.source === 'assistant' &&
      ((side !== null && path.startsWith(`${side}.`)) || path === 'documentType' || path === 'issueDate'),
  );
}

/**
 * The business a dossier's own routing gives it: the one it names (or a person or the assistant chose), the one it is
 * in while it asks between that one and others because the assistant's fields pointed elsewhere, else none (it waits
 * for the owner). One that came asking between businesses has none of its own, wherever it followed another. A copy
 * that followed its original elsewhere goes back there once it is an invoice of its own.
 */
export function ownBusiness(row: OwnRouting): string | null {
  const routing = row.routing;
  if (!routing) return row.adminId;
  if (routing.decision === 'assigned') return routedAdministration(routing) ?? row.adminId;
  return routing.reason === 'conflict' &&
    row.adminId !== null &&
    routing.candidates.includes(row.adminId) &&
    assistantRouted(row)
    ? row.adminId
    : null;
}

/**
 * Whether something of a copy's own decided its business, so it doesn't follow its original to `to`: a person's or the
 * assistant's choice, or its own evidence, which doesn't allow `to` (or, for `to` none, names a business itself).
 */
export function decidedOwnBusiness(row: OwnRouting, to: string | null): boolean {
  if (chosenBusiness(row.routing)) return true;
  return to === null ? ownBusiness(row) !== null : !mayTakeBusiness(row.routing, to);
}

/**
 * Whether a payment receipt may wait with its invoice that waits for a business, as its copy: it may give way, and
 * nobody chose its business.
 */
async function waitsWith(db: Reader, receipt: DossierRow, planned = false): Promise<boolean> {
  if (chosenBusiness(receipt.routing)) return false;
  return planned ? nobodysYet(db, receipt) : mayGiveWay(db, receipt);
}

/** The live twins `row` would have in `adminId` besides `except`: where it would be written live, they come first. */
async function twinsThere(
  db: Reader,
  row: DossierRow,
  adminId: string,
  except: string,
): Promise<DossierRow[]> {
  return (await liveTwins(db, { ...row, adminId })).filter((t) => t.id !== except);
}

/**
 * A document that waits for a business or has no supplier yet, where twins can't tell: the oldest earlier live one in
 * the same place (both waiting, or the same business) with the same supplier or both none, the same kind, number,
 * money and day, and the same whole text makes it that one's copy, so an invoice sent twice asks “Which business?” or
 * waits for its supplier once. Never one the person said it isn't a copy of.
 */
async function sameTextAgain(
  db: Reader,
  row: DossierRow,
  refused: ReadonlySet<string>,
  documentIds: readonly string[] | undefined,
): Promise<CopyOutcome> {
  if (!row.invoiceNumberNorm || (row.adminId !== null && row.counterpartyId !== null)) return NONE;
  const earlier = (
    await db
      .select()
      .from(financeDossiers)
      .where(
        and(
          eq(financeDossiers.burrowId, row.burrowId),
          eq(financeDossiers.kind, row.kind),
          eq(financeDossiers.invoiceNumberNorm, row.invoiceNumberNorm),
          row.adminId ? eq(financeDossiers.adminId, row.adminId) : isNull(financeDossiers.adminId),
          row.counterpartyId
            ? eq(financeDossiers.counterpartyId, row.counterpartyId)
            : isNull(financeDossiers.counterpartyId),
          notInArray(financeDossiers.status, NOT_LIVE_DOSSIER_STATUSES),
          ne(financeDossiers.id, row.id),
          sql`(${financeDossiers.createdAt}, ${financeDossiers.id}) < (${row.createdAt.toISOString()}::timestamptz, ${row.id})`,
        ),
      )
      .orderBy(asc(financeDossiers.createdAt), asc(financeDossiers.id))
      .limit(20)
  ).filter((e) => !refused.has(e.id));
  if (earlier.length === 0) return NONE;
  const mine = await copySide(db, row, documentIds);
  for (const candidate of earlier) {
    if (sameTextCopy(mine, await copySide(db, candidate)))
      return { kind: 'copy', of: candidate, because: 'same_text', lifts: false };
  }
  return NONE;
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
      return { kind: 'displaces', receipt: twin, takesPlace: true };
    return { kind: 'copy', of: twin, because, lifts: false };
  }
  // Only the same mail settles across waiting and placed, and only by itself: a waiting document never asks it.
  const namesakes = (await sameMailNamesakes(db, row)).filter((n) => !refused.has(n.id));
  if (namesakes.length === 0) return sameTextAgain(db, row, refused, options.documentIds);
  const mine = await copySide(db, row, options.documentIds);
  const matched: { row: DossierRow; side: CopySide }[] = [];
  for (const candidate of namesakes) {
    const theirs = await copySide(db, candidate);
    // Placed in two businesses, one mail's purchase would be booked twice: this one asks about the other.
    if (row.adminId !== null && candidate.adminId !== null) {
      if (sharesMail(mine, theirs) && samePurchase(mine, theirs))
        return { kind: 'copy', of: candidate, because: null, lifts: false, stays: true };
      continue;
    }
    // The waiting one is the copy side: the same business is asked of a placed copy only.
    if (row.adminId === null ? sameMailCopy(mine, theirs) : sameMailCopy(theirs, mine))
      matched.push({ row: candidate, side: theirs });
  }
  const [first] = matched;
  if (!first) return sameTextAgain(db, row, refused, options.documentIds);
  if (row.adminId === null) {
    // The invoice of a payment receipt from its mail takes the receipt's business only where its own evidence allows
    // that one; else it keeps asking which business, as its own, and its receipt, while nobody's, waits with it as its
    // copy, so one answer places both.
    const invoiceOfIt = takesReceiptsPlace(mine, first.side);
    const there = first.row.adminId;
    if (invoiceOfIt && there && !mayTakeBusiness(row.routing, there))
      return matched.length === 1 && (await waitsWith(db, first.row))
        ? { kind: 'displaces', receipt: first.row, takesPlace: false }
        : NONE;
    if (matched.length === 1 && invoiceOfIt && (await mayGiveWay(db, first.row))) {
      // Written live in the receipt's business, it would stand beside its twins there: it is planned against them.
      const [other] = there ? await twinsThere(db, row, there, first.row.id) : [];
      if (!other) return { kind: 'displaces', receipt: first.row, takesPlace: true };
      const theirs = await copySide(db, other);
      const because = refused.has(other.id) ? null : copyReason({ ...mine, adminId: there }, theirs);
      return { kind: 'copy', of: other, because, lifts: false };
    }
    return { kind: 'copy', of: first.row, because: 'same_mail', lifts: false };
  }
  // Placed, with documents from its mail still waiting: the invoice is kept, and the others become its copies. A
  // waiting invoice of this receipt takes its business only where its own evidence allows, and never beside its twins;
  // where it may not, this receipt, while nobody's, waits with it as its copy.
  const placedIn = row.adminId;
  const invoiceWaits = (m: { side: CopySide }) => takesReceiptsPlace(m.side, mine);
  if (matched.length === 1 && invoiceWaits(first)) {
    if (!mayTakeBusiness(first.row.routing, placedIn))
      return (await waitsWith(db, row, true))
        ? { kind: 'copy', of: first.row, because: 'same_mail', lifts: false }
        : NONE;
    if ((await nobodysYet(db, row)) && (await twinsThere(db, first.row, placedIn, row.id)).length === 0)
      return { kind: 'copy', of: first.row, because: 'same_mail', lifts: true };
  }
  const gathers: DossierRow[] = [];
  for (const m of matched) {
    if (invoiceWaits(m) && !mayTakeBusiness(m.row.routing, placedIn)) continue;
    if (await mayGiveWay(db, m.row)) gathers.push(m.row);
  }
  return { kind: 'none', gathers };
}

/** The business a dossier takes: a copy follows its original's, an invoice takes its receipt's. */
export interface Placement {
  adminId: string | null;
  routing: FinanceRouting | null;
}

/**
 * The business `adminId`, for a dossier that should be there, or null when it is there already. It keeps its own
 * routing: following another document never makes that business anyone's choice for it, so read-again still reads it
 * and, as an invoice of its own again, it goes where its own routing puts it (`ownBusiness`).
 */
export function placedIn(
  row: Pick<DossierRow, 'adminId' | 'routing'>,
  adminId: string | null,
): Placement | null {
  return row.adminId === adminId ? null : { adminId, routing: row.routing };
}

/** The business `to` is in, for a copy that should be there with it, or null when it is there already. */
export function placementOf(
  row: Pick<DossierRow, 'adminId' | 'routing'>,
  to: Pick<DossierRow, 'adminId'>,
): Placement | null {
  return placedIn(row, to.adminId);
}

/** What one of Finance's own copies does now: where it points, whether it asks, and the business it follows. */
export type Following =
  /** It is no longer anyone's copy: it is planned from today's facts. */
  { kind: 'free' } | { kind: 'copy'; of: string; because: CopyReason | null; place: Placement | null };

const FREE: Following = { kind: 'free' };

const loadDossier = async (db: Reader, id: string): Promise<DossierRow | null> =>
  (await db.select().from(financeDossiers).where(eq(financeDossiers.id, id)))[0] ?? null;

/** Whether a copy's question is open: whose copy it is isn't sure yet. */
async function asks(db: Reader, dossierId: string): Promise<boolean> {
  const [open] = await db
    .select({ id: financeQuestions.id })
    .from(financeQuestions)
    .where(
      and(
        eq(financeQuestions.dossierId, dossierId),
        eq(financeQuestions.reason, 'possible_duplicate'),
        eq(financeQuestions.status, 'open'),
      ),
    )
    .limit(1);
  return open !== undefined;
}

/**
 * Whether two dossiers still say the same as twins compare them, wherever each is: the same supplier and kind group,
 * and the same number, or (one of them without a number) the same currency, total and day.
 */
export function sameTwinFacts(
  a: Pick<DossierRow, 'counterpartyId' | 'kind' | 'invoiceNumberNorm' | 'fields'>,
  b: Pick<DossierRow, 'counterpartyId' | 'kind' | 'invoiceNumberNorm' | 'fields'>,
): boolean {
  if (!a.counterpartyId || a.counterpartyId !== b.counterpartyId) return false;
  if (twinKindGroup(a.kind) !== twinKindGroup(b.kind)) return false;
  return isSameKindNumberedTwin(a, b) || isCrossKindNumberedTwin(a, b) || isNumberlessTwin(a, b);
}

/**
 * Past an original that became a copy itself, to the one it points to, as long as `next` allows the step: never past a
 * copy that still asks (whose copy it is isn't sure). Null when the chain is gone or runs in a ring; `free` when it
 * comes back to `row` (its original became its copy).
 */
async function pastCopies(
  db: Reader,
  row: DossierRow,
  first: DossierRow | null,
  next: (to: DossierRow) => boolean = () => true,
): Promise<DossierRow | null | 'free'> {
  let original = first;
  const seen = new Set<string>([row.id]);
  while (original?.status === 'duplicate') {
    if (!original.duplicateOf || seen.has(original.id) || seen.size >= 10) return null;
    if (await asks(db, original.id)) return original;
    seen.add(original.id);
    if (original.duplicateOf === row.id) return 'free';
    const after = await loadDossier(db, original.duplicateOf);
    if (after && !next(after)) return original;
    original = after;
  }
  return original;
}

/**
 * A copy Finance settled (`settled`: of what and why), also one that asks since its original changed, follows its
 * original: past an original that became a copy that doesn't ask, into its business; quiet while the original is set
 * aside or still says the same, asking once it doesn't. Of an original it wasn't settled of (one it reached past
 * another), it is settled only when it is surely a copy by the rules on arrival (the same mail, or the same text);
 * else it asks. It never goes live by itself.
 */
export async function followOriginal(
  db: Reader,
  row: DossierRow,
  settled: { of: string | null; because: CopyReason },
  open: boolean,
  documentIds?: readonly string[],
): Promise<Following> {
  const direct = row.duplicateOf as string;
  const original = await pastCopies(db, row, await loadDossier(db, direct));
  if (original === 'free') return FREE;
  // Gone, or a ring of copies: it keeps pointing where it did and asks.
  if (!original) return { kind: 'copy', of: direct, because: null, place: null };
  const place = placementOf(row, original);
  const [mine, theirs] = await Promise.all([copySide(db, row, documentIds), copySide(db, original)]);
  if (original.id !== settled.of) {
    const refused = await notCopiesOf(db, row.id);
    const sure = refused.has(original.id) ? null : copyReason({ ...mine, adminId: original.adminId }, theirs);
    return { kind: 'copy', of: original.id, because: sure, place };
  }
  if (original.status === 'not_invoice')
    return { kind: 'copy', of: original.id, because: open ? null : settled.because, place };
  const still = stillCopyOf(mine, theirs, settled.because);
  return { kind: 'copy', of: original.id, because: still ? settled.because : null, place };
}

/**
 * Finance's open guess (a copy that asks and was never settled) follows its original while the two still say the same
 * as twins compare them, or while what differs is only what a person corrected on the original (that says nothing
 * about this one): past an original that became a copy that doesn't ask while that one's original says the same too,
 * asking all along. It moves into the original's business only where nothing of its own decided its own; else it stays
 * there and asks across businesses. It is planned from today's facts (`free`) once the two no longer say the same (a
 * number read again, or corrected on this one), or while the original is live beside it, where twins find it again.
 * So a guess never goes live because its original moved, was set aside, made private or called no invoice.
 */
export async function followGuess(db: Reader, row: DossierRow): Promise<Following> {
  const direct = row.duplicateOf ? await loadDossier(db, row.duplicateOf) : null;
  if (!direct) return FREE;
  const same = sameTwinFacts(row, direct);
  if (!same && !correctedOnOriginal(row, direct)) return FREE;
  const original = same ? await pastCopies(db, row, direct, (to) => sameTwinFacts(row, to)) : direct;
  if (original === 'free') return FREE;
  const target = original ?? direct;
  const live = !NOT_LIVE_DOSSIER_STATUSES.includes(target.status as DossierStatus);
  const home = decidedOwnBusiness(row, target.adminId) ? ownBusiness(row) : target.adminId;
  if (same && live && target.adminId !== null && target.adminId === row.adminId && home === row.adminId)
    return FREE;
  return { kind: 'copy', of: target.id, because: null, place: placedIn(row, home) };
}

/** Whether a person or the assistant set a dossier's field at `path` (a leaf, or any under a block like `supplier.`). */
const setByPerson = (evidence: Record<string, FieldEvidence>, path: string): boolean =>
  Object.entries(evidence).some(
    ([at, e]) =>
      (e.source === 'person' || e.source === 'assistant') &&
      (path.endsWith('.') ? at.startsWith(path) : at === path),
  );

/**
 * Whether everything twins compare that differs between a guess and its original was set by a person (or the
 * assistant) on the original and not on the guess: they corrected that one, which doesn't answer whether this is its
 * copy. What a reader changed (a number read again) or what they corrected on the guess itself does. The kind counts
 * as the document type it is read from.
 */
export function correctedOnOriginal(
  row: Pick<DossierRow, 'kind' | 'counterpartyId' | 'invoiceNumberNorm' | 'fields' | 'evidence'>,
  original: Pick<DossierRow, 'kind' | 'counterpartyId' | 'invoiceNumberNorm' | 'fields' | 'evidence'>,
): boolean {
  const differs: string[][] = [];
  if (twinKindGroup(row.kind) !== twinKindGroup(original.kind)) differs.push(['documentType']);
  if (row.counterpartyId !== original.counterpartyId) {
    const side = ourParty(original.kind as DossierKind);
    // A kind on the other side reads whom it is from out of the other block: changing the kind changed that too.
    const flipped = side !== ourParty(row.kind as DossierKind);
    differs.push([side === 'supplier' ? 'buyer.' : 'supplier.', ...(flipped ? ['documentType'] : [])]);
  }
  if (row.invoiceNumberNorm !== original.invoiceNumberNorm) differs.push(['invoiceNumber']);
  if (row.invoiceNumberNorm === null || original.invoiceNumberNorm === null) {
    if (currencyOfFields(row.fields) !== currencyOfFields(original.fields)) differs.push(['currency']);
    if (grossOfFields(row.fields) !== grossOfFields(original.fields))
      differs.push(['totalGross', 'amountDue']);
    if ((row.fields.issueDate ?? null) !== (original.fields.issueDate ?? null)) differs.push(['issueDate']);
  }
  const by = (evidence: Record<string, FieldEvidence>, paths: string[]) =>
    paths.some((path) => setByPerson(evidence, path));
  return (
    differs.length > 0 && differs.every((paths) => by(original.evidence, paths) && !by(row.evidence, paths))
  );
}

/** A dossier's copy questions, in the order they were decided, the latest last. */
async function copyQuestions(db: Reader, dossierId: string): Promise<QuestionRow[]> {
  const rows = await db
    .select()
    .from(financeQuestions)
    .where(and(eq(financeQuestions.dossierId, dossierId), eq(financeQuestions.reason, 'possible_duplicate')));
  return inDecidedOrder(rows);
}

const decidedAt = (q: Pick<QuestionRow, 'answeredAt' | 'createdAt'>) =>
  (q.answeredAt ?? q.createdAt).getTime();

/**
 * Copy questions in the order they were decided, the latest last. At one instant a person's answer comes before
 * Finance's own: in one change the person's word is kept first and Finance settles from it. Each record is also kept a
 * moment after the one before it (`decidedAfter`), so two of Finance's own answers in one change keep their order.
 */
export function inDecidedOrder<
  Q extends Pick<QuestionRow, 'id' | 'status' | 'answer' | 'answeredAt' | 'createdAt'>,
>(rows: readonly Q[]): Q[] {
  const own = (q: Q) => (isOwnAnswer(q) ? 1 : 0);
  return [...rows].sort(
    (a, b) => decidedAt(a) - decidedAt(b) || own(a) - own(b) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
}

/** When a new decision on a copy is kept: now, or just after the latest one already kept, so it is the latest. */
export function decidedAfter(
  rows: readonly Pick<QuestionRow, 'status' | 'answeredAt' | 'createdAt'>[],
  now: Date,
): Date {
  const latest = Math.max(0, ...rows.filter((q) => q.status !== 'open').map(decidedAt));
  return latest >= now.getTime() ? new Date(latest + 1) : now;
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
      order by coalesce(q.answered_at, q.created_at) desc,
        (q.status = 'withdrawn' and q.answer->>'automatic' is not null) desc, q.id desc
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
  if (open.length > 0) return closeCopyQuestions(tx, ctx, row.id, open, { by: null, answer });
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
 * Closes a dossier's open copy questions (others in `open` are left) as decided after every decision already kept on
 * it, a person's answer as much as Finance's own: the latest decision is always the one that counts.
 */
export async function closeCopyQuestions(
  tx: Tx,
  ctx: Pick<ApplyContext, 'now' | 'emit'>,
  dossierId: string,
  open: readonly QuestionRow[],
  settled: Settled,
): Promise<QuestionRow[]> {
  const asking = open.filter((q) => q.reason === 'possible_duplicate' && q.status === 'open');
  if (asking.length === 0) return [];
  const at = decidedAfter(await copyQuestions(tx, dossierId), ctx.now);
  return closeQuestions(tx, { ...ctx, now: at }, asking, settled);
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

/**
 * Whether the box refuses *Not a duplicate* for `row`, a copy of `original`: one supplier, kind and number, while the
 * other is live in the same business or one of them still waits for one. In two businesses both can be invoices.
 */
export function oneNumberPair(
  row: Pick<DossierRow, 'kind' | 'invoiceNumberNorm' | 'counterpartyId' | 'adminId'>,
  original: Pick<DossierRow, 'kind' | 'invoiceNumberNorm' | 'counterpartyId' | 'adminId' | 'status'>,
): boolean {
  return (
    !NOT_LIVE_DOSSIER_STATUSES.includes(original.status as DossierStatus) &&
    (row.adminId === null || original.adminId === null || row.adminId === original.adminId) &&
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
  const at = decidedAfter(await copyQuestions(tx, row.id), ctx.now);
  await tx.insert(financeQuestions).values({
    id,
    burrowId: ctx.burrow.id,
    dossierId: row.id,
    adminId: row.adminId,
    reason: 'possible_duplicate',
    status,
    dossierVersion: row.version,
    answer,
    createdAt: at,
    answeredAt: at,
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
