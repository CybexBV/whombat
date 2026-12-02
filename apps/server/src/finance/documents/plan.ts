/**
 * Where a dossier stands after a change (docs/architecture/finance.md): its checks, whether it duplicates another
 * invoice in its administration, the questions it needs and its status. Everything a command changes goes through
 * `planDossier` before the row is written, so the database's one-live-invoice index never sees two live copies: a
 * second copy is written as `duplicate` in the same statement.
 *
 * The flow: `new` → `needs_review` while questions are open → `ready` once the administration, the supplier (or
 * customer) and the checks are settled. Booking takes `ready` to `proposed` and `booked`. `not_invoice`, `duplicate`
 * and `error` stand aside until the person reopens or corrects them.
 */
import {
  canonicalJson,
  type DossierKind,
  type DossierStatus,
  type FieldCheck,
  type FinanceDate,
  type InvoiceFields,
  type InvoiceParty,
  sha256Hex,
} from '@whombat/core';
import { checkFields, normalizeInvoiceNumber, ourParty } from '@whombat/core/finance';
import { and, asc, eq, isNotNull, isNull, ne, notInArray, or, sql } from 'drizzle-orm';
import type { ApplyContext } from '../../commit/types';
import type { Tx } from '../../db/client';
import { financeDossiers, financeQuestions } from '../../db/schema/index';
import { creditItem } from '../booking/facts';
import { findCounterparty, findOrCreateCounterparty } from '../counterparties';
import { DOCUMENT_REASONS, type DocumentReason, openQuestionsOf } from './questions';
import type { DossierRow } from './views';

/** Statuses that stand aside: not a live invoice for duplicates, nothing for booking. */
const NOT_LIVE: DossierStatus[] = ['duplicate', 'not_invoice'];

/** Checks whose failure means the amounts don't add up; any other failing check asks the person to check fields. */
const AMOUNT_CHECKS = new Set<FieldCheck['id']>(['sums', 'vat_per_rate']);

/** A key for a set of fields, so a person's “these are right” holds until the fields change. */
export function fieldsKey(fields: InvoiceFields): string {
  return sha256Hex(canonicalJson(fields)).slice(0, 32);
}

/** The block that names the other business: the supplier on a purchase, the customer on a sale. */
export function theirParty(kind: DossierKind, fields: InvoiceFields): InvoiceParty {
  return ourParty(kind) === 'supplier' ? fields.buyer : fields.supplier;
}

/**
 * The counterparty a dossier's fields name: found or made from their block. Nothing to go on (no name and no
 * identifier) is none; without a name an existing one can still be found by its identifiers.
 */
export async function counterpartyFor(
  tx: Tx,
  ctx: Pick<ApplyContext, 'burrow' | 'now'>,
  kind: DossierKind,
  fields: InvoiceFields,
): Promise<string | null> {
  const p = theirParty(kind, fields);
  const facts = {
    name: p.name?.trim() ?? '',
    vatId: p.vatId,
    registrationId: p.registrationId,
    iban: p.iban,
    country: p.address?.country ?? null,
  };
  if (facts.name) return (await findOrCreateCounterparty(tx, ctx, facts)).counterparty.id;
  if (!facts.vatId && !facts.registrationId && !facts.iban) return null;
  return (await findCounterparty(tx, ctx.burrow.id, facts))?.id ?? null;
}

/** The live dossier in the same administration with the same supplier (or customer), kind and number, if any. */
export async function liveTwin(
  tx: Pick<Tx, 'select'>,
  row: Pick<DossierRow, 'id' | 'burrowId' | 'adminId' | 'counterpartyId' | 'kind' | 'invoiceNumberNorm'>,
): Promise<DossierRow | null> {
  if (!row.adminId || !row.counterpartyId || !row.invoiceNumberNorm) return null;
  const [twin] = await tx
    .select()
    .from(financeDossiers)
    .where(
      and(
        eq(financeDossiers.burrowId, row.burrowId),
        eq(financeDossiers.adminId, row.adminId),
        eq(financeDossiers.counterpartyId, row.counterpartyId),
        eq(financeDossiers.kind, row.kind),
        eq(financeDossiers.invoiceNumberNorm, row.invoiceNumberNorm),
        notInArray(financeDossiers.status, NOT_LIVE),
        ne(financeDossiers.id, row.id),
      ),
    )
    .orderBy(asc(financeDossiers.createdAt), asc(financeDossiers.id))
    .limit(1);
  return twin ?? null;
}

/** The invoice kind a credit note corrects. */
function invoiceKindOf(kind: DossierKind): DossierKind | null {
  if (kind === 'purchase_credit_note') return 'purchase_invoice';
  if (kind === 'sales_credit_note') return 'sales_invoice';
  return null;
}

/**
 * The invoice a credit note corrects, by the number it refers to: the same supplier (or customer), the matching invoice
 * kind, in the credit note's administration when it has one. Null unless exactly one fits.
 */
export async function creditedInvoice(
  tx: Pick<Tx, 'select'>,
  row: Pick<DossierRow, 'id' | 'burrowId' | 'adminId' | 'counterpartyId' | 'kind' | 'fields'>,
): Promise<string | null> {
  const invoiceKind = invoiceKindOf(row.kind as DossierKind);
  const number = normalizeInvoiceNumber(row.fields.creditedInvoiceNumber);
  if (!invoiceKind || !number || !row.counterpartyId) return null;
  const found = await tx
    .select({ id: financeDossiers.id })
    .from(financeDossiers)
    .where(
      and(
        eq(financeDossiers.burrowId, row.burrowId),
        eq(financeDossiers.counterpartyId, row.counterpartyId),
        eq(financeDossiers.kind, invoiceKind),
        eq(financeDossiers.invoiceNumberNorm, number),
        notInArray(financeDossiers.status, [...NOT_LIVE, 'error']),
        ne(financeDossiers.id, row.id),
        ...(row.adminId
          ? [or(eq(financeDossiers.adminId, row.adminId), isNull(financeDossiers.adminId))]
          : []),
      ),
    )
    .limit(2);
  return found.length === 1 ? (found[0]?.id ?? null) : null;
}

/**
 * Whether a credit note may point to this dossier: an invoice of its own side (a purchase credit note to a purchase
 * invoice), in its business when both are in one. Who it is from may differ: a link the owner chose stays theirs.
 */
export function linkFits(
  note: Pick<DossierRow, 'kind' | 'adminId'>,
  invoice: Pick<DossierRow, 'kind' | 'adminId'>,
): boolean {
  const kind = invoiceKindOf(note.kind as DossierKind);
  return (
    kind !== null &&
    invoice.kind === kind &&
    !(note.adminId && invoice.adminId && note.adminId !== invoice.adminId)
  );
}

/** A dossier's link once it moved to another business: kept while it still fits, else what its number names there. */
export async function relatedThatFits(
  tx: Pick<Tx, 'select'>,
  row: Pick<
    DossierRow,
    'id' | 'burrowId' | 'adminId' | 'counterpartyId' | 'kind' | 'fields' | 'relatedDossierId'
  >,
): Promise<string | null> {
  if (row.relatedDossierId) {
    const [related] = await tx
      .select({ kind: financeDossiers.kind, adminId: financeDossiers.adminId })
      .from(financeDossiers)
      .where(eq(financeDossiers.id, row.relatedDossierId));
    if (related && linkFits(row, related)) return row.relatedDossierId;
  }
  return creditedInvoice(tx, row);
}

/** Credit notes in another business than this invoice, which moved, no longer point to it. */
export async function unlinkElsewhere(
  tx: Tx,
  ctx: Pick<ApplyContext, 'now'>,
  invoice: Pick<DossierRow, 'id' | 'adminId'>,
): Promise<string[]> {
  if (!invoice.adminId) return [];
  const rows = await tx
    .update(financeDossiers)
    .set({ relatedDossierId: null, version: sql`${financeDossiers.version} + 1`, updatedAt: ctx.now })
    .where(
      and(
        eq(financeDossiers.relatedDossierId, invoice.id),
        isNotNull(financeDossiers.adminId),
        ne(financeDossiers.adminId, invoice.adminId),
      ),
    )
    .returning({ id: financeDossiers.id });
  return rows.map((r) => r.id);
}

/**
 * Credit notes that wait for this invoice (they name its number, same supplier, not linked yet) are linked to it. A
 * person's own link stays: only unlinked credit notes are touched.
 */
export async function linkWaitingCreditNotes(
  tx: Tx,
  ctx: Pick<ApplyContext, 'now'>,
  invoice: DossierRow,
): Promise<string[]> {
  const creditKind: DossierKind | null =
    invoice.kind === 'purchase_invoice'
      ? 'purchase_credit_note'
      : invoice.kind === 'sales_invoice'
        ? 'sales_credit_note'
        : null;
  if (!creditKind || !invoice.counterpartyId || !invoice.invoiceNumberNorm) return [];
  if (NOT_LIVE.includes(invoice.status as DossierStatus) || invoice.status === 'error') return [];
  const waiting = await tx
    .select()
    .from(financeDossiers)
    .where(
      and(
        eq(financeDossiers.burrowId, invoice.burrowId),
        eq(financeDossiers.counterpartyId, invoice.counterpartyId),
        eq(financeDossiers.kind, creditKind),
        isNull(financeDossiers.relatedDossierId),
        notInArray(financeDossiers.status, NOT_LIVE),
      ),
    );
  const linked: string[] = [];
  for (const note of waiting) {
    if (normalizeInvoiceNumber(note.fields.creditedInvoiceNumber) !== invoice.invoiceNumberNorm) continue;
    if (note.adminId && invoice.adminId && note.adminId !== invoice.adminId) continue;
    // Only when this invoice is the one it names: another live invoice with the same number leaves it to the person.
    if ((await creditedInvoice(tx, note)) !== invoice.id) continue;
    await tx
      .update(financeDossiers)
      .set({ relatedDossierId: invoice.id, version: note.version + 1, updatedAt: ctx.now })
      .where(eq(financeDossiers.id, note.id));
    linked.push(note.id);
  }
  return linked;
}

/**
 * What a change does with a dossier that is `duplicate`: `keep` it so (its question stays as it is: open until the
 * person confirms), `confirmed` (the person said so: no question), or `recheck` (the person corrected its fields: it
 * stays a duplicate only while another live invoice has the same supplier, kind and number).
 */
export type DuplicateRule = 'keep' | 'confirmed' | 'recheck';

export interface PlanOptions {
  today: FinanceDate;
  /** Whether a dossier that has everything becomes `ready` by itself (after a reopen it waits for the person). */
  promote: boolean;
  duplicates: DuplicateRule;
}

/** Where the dossier stands: what to write on its row, and the questions it needs. */
export interface DossierPlan {
  checks: FieldCheck[];
  status: DossierStatus;
  duplicateOf: string | null;
  wanted: Set<DocumentReason>;
}

/**
 * Plans a dossier as it is about to be written (`next`: its row with the command's changes): reads only. Booked and
 * not-an-invoice dossiers keep their status; a dossier whose document couldn't be read waits for the person's fields.
 */
export async function planDossier(tx: Tx, next: DossierRow, options: PlanOptions): Promise<DossierPlan> {
  const checks = checkFields(next.fields, { today: options.today });
  const plan = (status: DossierStatus, wanted: DocumentReason[] = [], duplicateOf: string | null = null) => ({
    checks,
    status,
    duplicateOf,
    wanted: new Set(wanted),
  });
  const current = next.status as DossierStatus;
  if (current === 'booked' || current === 'not_invoice') return plan(current);
  if (next.problem) return plan(next.problem === 'no_text' ? 'needs_review' : 'error', ['unreadable']);

  const open = await openQuestionsOf(tx, next.id);
  if (current === 'duplicate' && next.duplicateOf && options.duplicates !== 'recheck') {
    const asking = options.duplicates === 'keep' && open.some((q) => q.reason === 'possible_duplicate');
    return plan('duplicate', asking ? ['possible_duplicate'] : [], next.duplicateOf);
  }
  const twin = await liveTwin(tx, next);
  if (twin) return plan('duplicate', ['possible_duplicate'], twin.id);

  const wanted = new Set<DocumentReason>();
  const accepted = await acceptedReasons(tx, next);
  // In a business but asking (the assistant's fields pointed to another one): the owner says which.
  if (!next.adminId || next.routing?.decision === 'ask') wanted.add('choose_administration');
  // No supplier (or customer) yet, so it can't be ready: the person is asked to fill in whom it is from or to.
  if (!next.counterpartyId) wanted.add('check_fields');
  const failing = checks.filter((c) => !c.ok);
  if (failing.some((c) => AMOUNT_CHECKS.has(c.id)) && !accepted.has('amounts_mismatch'))
    wanted.add('amounts_mismatch');
  if (failing.some((c) => !AMOUNT_CHECKS.has(c.id)) && !accepted.has('check_fields'))
    wanted.add('check_fields');
  // A credit note in a business, linked to an invoice it can't settle safely, waits for the owner to link the right
  // one (or say to book it on a paid one anyway): booking never falls back to the number it names.
  if (next.adminId && (await creditItem(tx, next)).link === 'ask') wanted.add('credit_link');

  // Booking's own questions (paid by another business, which VAT) hold the dossier too, until booking settles them.
  const others = open.filter((q) => !(DOCUMENT_REASONS as readonly string[]).includes(q.reason));
  const settled = wanted.size === 0 && others.length === 0 && !!next.adminId && !!next.counterpartyId;
  const mayBeReady = options.promote || current === 'ready' || current === 'proposed';
  return { checks, status: settled && mayBeReady ? 'ready' : 'needs_review', duplicateOf: null, wanted };
}

/** The check questions a person answered with “these are right” for the fields as they are now. */
async function acceptedReasons(tx: Pick<Tx, 'select'>, row: DossierRow): Promise<Set<string>> {
  const answered = await tx
    .select({ reason: financeQuestions.reason, answer: financeQuestions.answer })
    .from(financeQuestions)
    .where(and(eq(financeQuestions.dossierId, row.id), eq(financeQuestions.status, 'answered')));
  const key = fieldsKey(row.fields);
  return new Set(
    answered.filter((q) => q.answer?.accepted === true && q.answer.fieldsKey === key).map((q) => q.reason),
  );
}
