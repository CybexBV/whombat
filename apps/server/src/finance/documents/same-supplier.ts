/**
 * The same answer for a supplier's other invoices (docs/architecture/finance.md, “Dossiers, routing and questions”).
 * Once the owner answers “Which business?” for one invoice, the answer lists the other invoices from that supplier that
 * still wait for the same question and may take that answer (`sameSupplierOffer`). The owner's yes sends that offer
 * back (`finance_same_supplier`): while the answered invoice still carries the answer and supplier offered, each listed
 * one that still waits gets exactly what answering it alone does, oldest first. Nothing the offer didn't list, and
 * nothing remembered as a rule: without the owner's yes nothing happens.
 */
import {
  FINANCE_SAME_SUPPLIER_MAX,
  FinanceCounterpartyId,
  FinanceDossierId,
  type FinanceRouting,
  type FinanceSameSupplier,
  FinanceSameSupplierAnswer,
  type FinanceSameSupplierDone,
  FinanceSameSupplierSide,
} from '@whombat/core';
import { FINANCE_SAME_SUPPLIER_MINOR } from '@whombat/protocol/session';
import { and, asc, eq, inArray, isNull, ne, not, notInArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Db, Tx } from '../../db/client';
import { financeCounterparties, financeDossiers, financeQuestions } from '../../db/schema/index';
import { financeCommand, financeError } from '../module';
import { financeActOnDossier, financeRouteDossier, lockDossier } from './commands';
import type { DossierRow } from './views';

type Reader = Pick<Db | Tx, 'select'>;

/** What a supplier sells the owner (or a document whose kind wasn't told), and what the owner sells them. */
const BOUGHT = ['purchase_invoice', 'purchase_credit_note', 'receipt', 'other'];
const SOLD = ['sales_invoice', 'sales_credit_note'];

/** An answer to one invoice holds for the same side only: a purchase's answer never moves a sale to that party. */
const sideOf = (kind: string): FinanceSameSupplierSide => (SOLD.includes(kind) ? 'sold' : 'bought');

/** Statuses that never wait for a business: booked, a copy of another, or no invoice. */
const SETTLED = ['booked', 'duplicate', 'not_invoice'];

/** Routing reasons where nothing on the invoice points to any business, as on a private supplier's bills. */
const NAMES_NONE = ['no_evidence', 'not_ours'];

/** Whose invoices an offer is about: the answered one's supplier and side, and the answer it got. */
interface Offered {
  burrowId: string;
  sourceId: string;
  counterpartyId: string;
  side: FinanceSameSupplierSide;
  answer: FinanceSameSupplierAnswer;
}

/** Whether a session at `minor` hears of the other invoices and may answer them alike. */
export const readsSameSupplier = (minor: number | undefined) =>
  minor === undefined || minor >= FINANCE_SAME_SUPPLIER_MINOR;

/** A dossier whose “Which business?” question is open, or answered: someone already chose for it. */
const businessQuestion = (status: 'open' | 'answered') =>
  sql`exists (select 1 from ${financeQuestions} q where q.dossier_id = ${financeDossiers.id}
    and q.reason = 'choose_administration' and q.status = ${status})`;

/**
 * Whether an invoice's own evidence lets it take the answer: a business only when its routing names none, or names
 * that one among others; private only when it names no business at all (one that names a business, even weakly, is
 * the businesses' to sort out, as for a private supplier's next invoices).
 */
function fitsAnswer(routing: FinanceRouting | null, answer: FinanceSameSupplierAnswer): boolean {
  if (answer.to === 'private') return NAMES_NONE.includes(routing?.reason ?? '');
  const candidates = routing?.candidates ?? [];
  return candidates.length === 0 || candidates.includes(answer.administrationId);
}

/** `fitsAnswer` in the query. */
function fitsAnswerWhere(answer: FinanceSameSupplierAnswer) {
  const routing = financeDossiers.routing;
  if (answer.to === 'private') return sql`${routing}->>'reason' in ('no_evidence', 'not_ours')`;
  return sql`(jsonb_array_length(coalesce(${routing}->'candidates', '[]'::jsonb)) = 0
    or ${routing}->'candidates' @> jsonb_build_array(${answer.administrationId}::text))`;
}

/**
 * The supplier's other invoices that wait for “Which business?” as nobody answered it yet: in no business with routing
 * asking, not set aside, private, a copy or booked; no business chosen for them before (an answered question: the
 * owner who brought a private invoice back meant it), nothing the assistant filled in, which routing never acts on, and
 * nothing on them that points elsewhere than the answer.
 */
function waitingLike(o: Offered) {
  return and(
    eq(financeDossiers.burrowId, o.burrowId),
    eq(financeDossiers.counterpartyId, o.counterpartyId),
    ne(financeDossiers.id, o.sourceId),
    inArray(financeDossiers.kind, o.side === 'sold' ? SOLD : BOUGHT),
    isNull(financeDossiers.adminId),
    isNull(financeDossiers.setAsideAt),
    isNull(financeDossiers.privateAt),
    isNull(financeDossiers.duplicateOf),
    notInArray(financeDossiers.status, SETTLED),
    sql`${financeDossiers.routing}->>'decision' = 'ask'`,
    fitsAnswerWhere(o.answer),
    businessQuestion('open'),
    not(businessQuestion('answered')),
    sql`not exists (select 1 from jsonb_each(${financeDossiers.evidence}) e where e.value->>'source' = 'assistant')`,
  );
}

/** Whether a dossier still waits as `waitingLike` chose it, read again under its lock. */
function stillWaits(row: DossierRow, o: Offered): boolean {
  return (
    row.counterpartyId === o.counterpartyId &&
    sideOf(row.kind) === o.side &&
    row.adminId === null &&
    row.setAsideAt === null &&
    row.privateAt === null &&
    row.duplicateOf === null &&
    !SETTLED.includes(row.status) &&
    row.routing?.decision === 'ask' &&
    fitsAnswer(row.routing, o.answer)
  );
}

/** Whether the answered invoice still carries the supplier, side and answer the offer named. */
function carries(source: DossierRow, o: Omit<Offered, 'burrowId' | 'sourceId'>): boolean {
  if (source.counterpartyId !== o.counterpartyId || sideOf(source.kind) !== o.side) return false;
  return o.answer.to === 'private'
    ? source.privateAt !== null
    : source.privateAt === null && source.adminId === o.answer.administrationId;
}

/** The offer for what waits like `o`: how many in all, and the oldest `max` of them. */
async function offerFor(db: Reader, o: Offered, max: number): Promise<FinanceSameSupplier | null> {
  const [count] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(financeDossiers)
    .where(waitingLike(o));
  if (!count?.n) return null;
  const rows = await db
    .select({ id: financeDossiers.id })
    .from(financeDossiers)
    .where(waitingLike(o))
    .orderBy(asc(financeDossiers.createdAt), asc(financeDossiers.id))
    .limit(max);
  if (rows.length === 0) return null;
  const [party] = await db
    .select({ name: financeCounterparties.name })
    .from(financeCounterparties)
    .where(eq(financeCounterparties.id, o.counterpartyId));
  return {
    counterpartyId: o.counterpartyId,
    name: party?.name || null,
    side: o.side,
    answer: o.answer,
    dossierIds: rows.map((r) => r.id),
    waiting: Math.max(count.n, rows.length),
  };
}

/** Whether the dossier waits for “Which business?” now: read before an answer, so only that answer offers more. */
export async function waitsForBusiness(db: Reader, burrowId: string, dossierId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: financeDossiers.id })
    .from(financeDossiers)
    .where(
      and(
        eq(financeDossiers.burrowId, burrowId),
        eq(financeDossiers.id, dossierId),
        businessQuestion('open'),
      ),
    );
  return !!row;
}

/** After the owner's `answer` to one invoice: the others from its supplier that wait for the same question, if any. */
export async function sameSupplierOffer(
  db: Reader,
  burrowId: string,
  dossierId: string,
  answer: FinanceSameSupplierAnswer,
  max = FINANCE_SAME_SUPPLIER_MAX,
): Promise<FinanceSameSupplier | null> {
  const [source] = await db
    .select()
    .from(financeDossiers)
    .where(and(eq(financeDossiers.burrowId, burrowId), eq(financeDossiers.id, dossierId)));
  if (!source?.counterpartyId) return null;
  const offered = {
    burrowId,
    sourceId: source.id,
    counterpartyId: source.counterpartyId,
    side: sideOf(source.kind),
    answer,
  };
  return offerFor(db, offered, max);
}

export const financeSameSupplier = financeCommand({
  name: 'finance_same_supplier',
  schema: z.object({
    dossierId: FinanceDossierId,
    counterpartyId: FinanceCounterpartyId,
    side: FinanceSameSupplierSide,
    answer: FinanceSameSupplierAnswer,
    dossierIds: z.array(FinanceDossierId).min(1).max(FINANCE_SAME_SUPPLIER_MAX),
    /** A smaller bound for the next offer, for tests. */
    max: z.number().int().min(1).max(FINANCE_SAME_SUPPLIER_MAX).optional(),
  }),
  // Only the owner's own yes: the assistant answers one invoice at a time, on its card.
  async apply(tx, ctx, input): Promise<FinanceSameSupplierDone> {
    const source = await lockDossier(tx, ctx, input.dossierId);
    // An offer left on screen after the answer or the supplier changed elsewhere would give the wrong invoices the wrong
    // answer: the owner answers again and gets a fresh offer.
    if (!carries(source, input))
      throw financeError('not_ready', 'This invoice changed since you answered it. Answer it again first.', {
        reason: 'same_supplier_changed',
      });
    const offered: Offered = {
      burrowId: ctx.burrow.id,
      sourceId: source.id,
      counterpartyId: input.counterpartyId,
      side: input.side,
      answer: input.answer,
    };
    // Chosen under the box's write lock, among those the offer listed: one placed, set aside or booked since is simply
    // not among them, and one that arrived since waits for its own yes.
    const rows = await tx
      .select({ id: financeDossiers.id })
      .from(financeDossiers)
      .where(and(inArray(financeDossiers.id, input.dossierIds), waitingLike(offered)))
      .orderBy(asc(financeDossiers.createdAt), asc(financeDossiers.id));
    let done = 0;
    for (const { id } of rows) {
      const row = await lockDossier(tx, ctx, id);
      // Answering one may change another (a credit note linked to its invoice): only one still waiting is answered.
      if (!stillWaits(row, offered)) continue;
      // Each exactly as the owner's own answer to it alone: the same command, with what it settles and starts.
      if (input.answer.to === 'business')
        await financeRouteDossier.apply(tx, ctx, {
          dossierId: id,
          expectedVersion: row.version,
          administrationId: input.answer.administrationId,
        });
      else
        await financeActOnDossier.apply(tx, ctx, {
          dossierId: id,
          act: { action: 'private', expectedVersion: row.version },
        });
      done++;
    }
    const next = await offerFor(tx, offered, input.max ?? FINANCE_SAME_SUPPLIER_MAX);
    return next ? { done, left: next.waiting, next } : { done, left: 0 };
  },
});
