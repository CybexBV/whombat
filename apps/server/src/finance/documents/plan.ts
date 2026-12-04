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
import { checkFields, hasUnconfirmedAiFields, normalizeInvoiceNumber, ourParty } from '@whombat/core/finance';
import { and, eq, isNotNull, isNull, ne, notInArray, sql } from 'drizzle-orm';
import type { ApplyContext } from '../../commit/types';
import type { Db, Tx } from '../../db/client';
import { financeDossiers, financeQuestions } from '../../db/schema/index';
import { creditedInvoiceCandidates, creditedKindsOf, creditItem } from '../booking/facts';
import { findCounterparty, findOrCreateCounterparty } from '../counterparties';
import { untypedReceiptUpload } from '../receipts/untyped';
import {
  type CopyReason,
  copyOutcome,
  copyState,
  followGuess,
  followOriginal,
  ownBusiness,
  type Placement,
  placedIn,
  placementOf,
} from './copies';
import { DOCUMENT_REASONS, type DocumentReason, openQuestionsOf } from './questions';
import { type LiveTwinInput, liveTwin, liveTwins, NOT_LIVE_DOSSIER_STATUSES } from './twins';
import type { DossierRow } from './views';

export { type LiveTwinInput, liveTwin, liveTwins };

/** Statuses that stand aside: not a live invoice for duplicates, nothing for booking. */
const NOT_LIVE: DossierStatus[] = NOT_LIVE_DOSSIER_STATUSES;

type Reader = Db | Tx;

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

/**
 * The document a credit note corrects, by the number it refers to: the same supplier (or customer), a matching
 * document kind (`purchase_invoice` or `receipt` for a purchase credit note; `sales_invoice` for a sales credit note),
 * in the credit note's administration (or staging). Null unless exactly one fits.
 */
export async function creditedInvoice(
  tx: Pick<Tx, 'select'>,
  row: Pick<DossierRow, 'id' | 'burrowId' | 'adminId' | 'counterpartyId' | 'kind' | 'fields'>,
): Promise<string | null> {
  const found = await creditedInvoiceCandidates(tx, row);
  return found.length === 1 ? (found[0] ?? null) : null;
}

/**
 * Whether a credit note may point to this dossier: an invoice (or receipt for a purchase credit note) of its own side,
 * in its business when both are in one. Who it is from may differ: a link the owner chose stays theirs.
 */
export function linkFits(
  note: Pick<DossierRow, 'kind' | 'adminId'>,
  invoice: Pick<DossierRow, 'kind' | 'adminId'>,
): boolean {
  const kinds = creditedKindsOf(note.kind);
  return (
    Boolean(kinds?.includes(invoice.kind as DossierKind)) &&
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
    invoice.kind === 'purchase_invoice' || invoice.kind === 'receipt'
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
 * What a change does with a dossier that is `duplicate`: `keep` it so (Finance's own copy is planned again when Finance
 * settles copies), `confirmed` (the person said so: no question), or `recheck` (the person corrected its fields: a copy
 * that asks is planned from today's facts once it no longer says what its original says, so correcting its own number
 * makes it live; the person's own copy stays one, and a copy Finance settled follows its original).
 */
export type DuplicateRule = 'keep' | 'confirmed' | 'recheck';

export interface PlanOptions {
  today: FinanceDate;
  /** Whether a dossier that has everything becomes `ready` by itself (after a reopen it waits for the person). */
  promote: boolean;
  duplicates: DuplicateRule;
  /** The rate the owner gives in this same change, books' currency per unit: a credit note's link is measured at it. */
  fxRate?: string | undefined;
  /** A receipt the owner added, planned before its document is attached (intake): it waits to be typed. */
  receiptUpload?: boolean;
  /**
   * Whether Finance settles copies here (every save does, `save.ts`): its own copies are planned again, a copy it can
   * tell for sure is settled without asking, and an invoice takes its mail's payment receipt's place (`copies.ts`).
   * Without it a twin always asks, as before.
   */
  settlesCopies?: boolean;
  /** The documents a new dossier will hold: they are attached only after it is written. */
  documentIds?: readonly string[];
  /**
   * Finance makes it a copy of this dossier by itself (its invoice took its place, or it came in that invoice's mail),
   * in the business `place` names when it moves there.
   */
  copyOf?: { of: string; because: CopyReason; place?: Placement | null };
}

/** Where the dossier stands: what to write on its row, and the questions it needs. */
export interface DossierPlan {
  checks: FieldCheck[];
  status: DossierStatus;
  duplicateOf: string | null;
  wanted: Set<DocumentReason>;
  /** Finance settled the copy by itself, and why: kept as its own answer to the copy question. */
  copiedBecause: CopyReason | null;
  /** The live payment receipt this invoice takes the place of: it becomes the invoice's copy in the same change. */
  displaces: DossierRow | null;
  /** The business it takes (a copy follows its original's, an invoice its receipt's); null: it stays where it is. */
  place: Placement | null;
  /** Waiting documents from its mail that become its copies once it is written. */
  gathers: DossierRow[];
  /** The waiting invoice from its mail whose copy it becomes, and which takes its business once it is written. */
  lifts: DossierRow | null;
}

/**
 * Plans a dossier as it is about to be written (`next`: its row with the command's changes): reads only. Booked and
 * not-an-invoice dossiers keep their status; a dossier whose document couldn't be read waits for the person's fields.
 */
export async function planDossier(tx: Reader, next: DossierRow, options: PlanOptions): Promise<DossierPlan> {
  const checks = checkFields(next.fields, { today: options.today });
  const plan = (
    status: DossierStatus,
    wanted: DocumentReason[] = [],
    duplicateOf: string | null = null,
    copiedBecause: CopyReason | null = null,
    more: Partial<Pick<DossierPlan, 'place' | 'lifts'>> = {},
  ): DossierPlan => ({
    checks,
    status,
    duplicateOf,
    wanted: new Set(wanted),
    copiedBecause,
    displaces: null,
    place: more.place ?? null,
    gathers: [],
    lifts: more.lifts ?? null,
  });
  const current = next.status as DossierStatus;
  if (current === 'booked' || current === 'not_invoice') return plan(current);
  // Finance makes it a copy: a copy waits for nothing, whatever its own document's problem, and its invoice is written
  // live beside it only once it is one.
  if (options.copyOf)
    return plan('duplicate', [], options.copyOf.of, options.copyOf.because, {
      place: options.copyOf.place ?? null,
    });

  const open = await openQuestionsOf(tx, next.id);
  // A copy keeps with its original before its own document's problem counts: one that can't be read stays a copy.
  if (current === 'duplicate' && next.duplicateOf) {
    const asking = open.some((q) => q.reason === 'possible_duplicate');
    if (options.duplicates === 'confirmed') return plan('duplicate', [], next.duplicateOf);
    if (options.settlesCopies !== true) {
      if (options.duplicates === 'keep')
        return plan('duplicate', asking ? ['possible_duplicate'] : [], next.duplicateOf);
    } else {
      const state = await copyState(tx, next.id);
      // A copy the person called one stays theirs, also when they edit its fields.
      if (state.person) return plan('duplicate', [], next.duplicateOf);
      // One Finance settled follows its original and never goes live by itself; its open guess follows it too, while
      // the two still say the same.
      const follows = state.settled
        ? await followOriginal(tx, next, state.settled, asking, options.documentIds)
        : await followGuess(tx, next);
      if (follows.kind === 'copy')
        return plan('duplicate', follows.because ? [] : ['possible_duplicate'], follows.of, follows.because, {
          place: follows.place,
        });
      // No longer a copy of it: planned below from what twins say now.
    }
  }
  if (next.problem)
    return plan(next.problem === 'no_text' ? 'needs_review' : 'error', ['unreadable'], null, null, {
      place: current === 'duplicate' ? placedIn(next, ownBusiness(next)) : null,
    });

  const settles = { settles: options.settlesCopies === true, documentIds: options.documentIds };
  let base = next;
  let copy = await copyOutcome(tx, next, settles);
  // A copy that is an invoice of its own again goes where its own routing puts it: the business it followed its
  // original into was nobody's choice for it. Its twins there are found again. Only its former original, still its
  // twin beside it, keeps it where it is; another invoice there that happens to have its number doesn't.
  const besideOriginal = copy.kind === 'copy' && copy.of.id === next.duplicateOf;
  if (current === 'duplicate' && !besideOriginal && ownBusiness(next) !== next.adminId) {
    base = { ...next, adminId: ownBusiness(next) };
    copy = await copyOutcome(tx, base, settles);
  }
  if (copy.kind === 'copy')
    return plan('duplicate', copy.because ? [] : ['possible_duplicate'], copy.of.id, copy.because, {
      // A copy is in its original's business; one that lifts its waiting invoice stays to hand it on, and one that asks
      // about another business's stays in its own.
      place: copy.lifts || copy.stays ? placedIn(next, base.adminId) : placementOf(next, copy.of),
      lifts: copy.lifts ? copy.of : null,
    });
  const displaces = copy.kind === 'displaces' ? copy.receipt : null;
  // An invoice that waits for a business takes its payment receipt's; one that keeps asking which keeps waiting, its
  // receipt with it.
  const place =
    displaces && copy.kind === 'displaces' && copy.takesPlace && displaces.adminId !== base.adminId
      ? { adminId: displaces.adminId, routing: displaces.routing }
      : placedIn(next, base.adminId);
  const placed: DossierRow = place ? { ...next, adminId: place.adminId, routing: place.routing } : next;

  const wanted = new Set<DocumentReason>();
  const accepted = await acceptedReasons(tx, placed);
  // In a business but asking (the assistant's fields pointed to another one): the owner says which.
  if (!placed.adminId || placed.routing?.decision === 'ask') wanted.add('choose_administration');
  // No supplier (or customer) yet, so it can't be ready: the person is asked to fill in whom it is from or to.
  if (!placed.counterpartyId) wanted.add('check_fields');
  const failing = checks.filter((c) => !c.ok);
  if (failing.some((c) => AMOUNT_CHECKS.has(c.id)) && !accepted.has('amounts_mismatch'))
    wanted.add('amounts_mismatch');
  if (failing.some((c) => !AMOUNT_CHECKS.has(c.id)) && !accepted.has('check_fields'))
    wanted.add('check_fields');
  // Unconfirmed AI-read fields always require owner review and never let a dossier become ready or draft.
  const unconfirmedAi = hasUnconfirmedAiFields(placed);
  if (unconfirmedAi) {
    wanted.add('check_fields');
    if (
      placed.aiRead?.totalsCheck &&
      placed.aiRead.totalsCheck !== 'ok' &&
      !accepted.has('amounts_mismatch')
    ) {
      wanted.add('amounts_mismatch');
    }
  }
  // A credit note in a business, linked to an invoice it can't settle safely, waits for the owner to link the right
  // one (or say to book it on a paid one anyway): booking never falls back to the number it names. At the rate the
  // owner gives with this change, when they give one.
  const atRate = options.fxRate ? { atRate: options.fxRate } : {};
  if (placed.adminId && (await creditItem(tx, placed, atRate)).link === 'ask') wanted.add('credit_link');
  // A receipt the owner added waits to be typed: what reading found never books it alone, even when confirmed.
  const untyped =
    options.receiptUpload === true
      ? placed.kind === 'receipt' && placed.receipt === null
      : await untypedReceiptUpload(tx, placed);
  if (untyped) wanted.add('check_fields');

  // Booking's own questions (paid by another business, which VAT) hold the dossier too, until booking settles them.
  const others = open.filter((q) => !(DOCUMENT_REASONS as readonly string[]).includes(q.reason));
  const settled =
    !unconfirmedAi && wanted.size === 0 && others.length === 0 && !!placed.adminId && !!placed.counterpartyId;
  const mayBeReady = options.promote || current === 'ready' || current === 'proposed';
  return {
    checks,
    status: settled && mayBeReady ? 'ready' : 'needs_review',
    duplicateOf: null,
    wanted,
    copiedBecause: null,
    displaces,
    place,
    gathers: copy.kind === 'none' ? copy.gathers : [],
    lifts: null,
  };
}

/**
 * Whether planning Finance's own copy again changes anything: it stops being a copy, points to another, moves, takes
 * its receipt's place, gathers or lifts another, or its question opens or settles. Reads only, so a round where nothing
 * changes writes nothing.
 */
export async function copyPlanChanges(db: Reader, row: DossierRow, options: PlanOptions): Promise<boolean> {
  const plan = await planDossier(db, row, options);
  if (plan.status !== 'duplicate' || plan.duplicateOf !== row.duplicateOf) return true;
  if (plan.displaces || plan.place || plan.lifts || plan.gathers.length > 0) return true;
  const state = await copyState(db, row.id);
  if (plan.copiedBecause)
    return !(
      state.settled?.of === row.duplicateOf &&
      state.settled.because === plan.copiedBecause &&
      !state.open
    );
  return !state.open;
}

/** The check questions a person answered with “these are right” for the fields as they are now. */
async function acceptedReasons(tx: Reader, row: DossierRow): Promise<Set<string>> {
  const answered = await tx
    .select({ reason: financeQuestions.reason, answer: financeQuestions.answer })
    .from(financeQuestions)
    .where(and(eq(financeQuestions.dossierId, row.id), eq(financeQuestions.status, 'answered')));
  const key = fieldsKey(row.fields);
  return new Set(
    answered.filter((q) => q.answer?.accepted === true && q.answer.fieldsKey === key).map((q) => q.reason),
  );
}
