/**
 * The same answer for a supplier's other invoices (docs/architecture/finance.md, “Dossiers, routing and questions”).
 * Once the owner answers “Which business?” for one invoice, the answer names how many other invoices from that supplier
 * still wait for the same question (`sameSupplierOffer`), and the owner's yes gives each of them the same answer in one
 * command (`finance_same_supplier`): exactly what answering each one alone does, oldest first, at most
 * `FINANCE_SAME_SUPPLIER_MAX` at a time. Nothing is remembered as a rule: without the owner's yes nothing happens.
 */
import {
  FINANCE_SAME_SUPPLIER_MAX,
  FinanceDossierId,
  type FinanceSameSupplier,
  FinanceSameSupplierAnswer,
  type FinanceSameSupplierDone,
} from '@whombat/core';
import { FINANCE_SAME_SUPPLIER_MINOR } from '@whombat/protocol/session';
import { and, asc, eq, inArray, isNull, ne, not, notInArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Db, Tx } from '../../db/client';
import { financeCounterparties, financeDossiers, financeQuestions } from '../../db/schema/index';
import { financeCommand } from '../module';
import { financeActOnDossier, financeRouteDossier, lockDossier } from './commands';
import type { DossierRow } from './views';

type Reader = Pick<Db | Tx, 'select'>;

/** What a supplier sells the owner (or a document whose kind wasn't told), and what the owner sells them. */
const BOUGHT = ['purchase_invoice', 'purchase_credit_note', 'receipt', 'other'];
const SOLD = ['sales_invoice', 'sales_credit_note'];

/** An answer to one invoice holds for the same side only: a purchase's answer never moves a sale to that party. */
const sameSide = (kind: string) => (SOLD.includes(kind) ? SOLD : BOUGHT);

/** Statuses that never wait for a business: booked, a copy of another, or no invoice. */
const SETTLED = ['booked', 'duplicate', 'not_invoice'];

/** Whether a session at `minor` hears of the other invoices and may answer them alike. */
export const readsSameSupplier = (minor: number | undefined) =>
  minor === undefined || minor >= FINANCE_SAME_SUPPLIER_MINOR;

/** A dossier whose “Which business?” question is open, or answered: someone already chose for it. */
const businessQuestion = (status: 'open' | 'answered') =>
  sql`exists (select 1 from ${financeQuestions} q where q.dossier_id = ${financeDossiers.id}
    and q.reason = 'choose_administration' and q.status = ${status})`;

/**
 * The supplier's other invoices that wait for “Which business?” as nobody answered it yet: in no business with routing
 * asking, not set aside, private, a copy or booked; no business chosen for them before (an answered question: the
 * owner who brought a private invoice back meant it), and nothing the assistant filled in, which routing never acts on.
 */
function waitingLike(source: Pick<DossierRow, 'id' | 'burrowId' | 'counterpartyId' | 'kind'>) {
  return and(
    eq(financeDossiers.burrowId, source.burrowId),
    eq(financeDossiers.counterpartyId, source.counterpartyId ?? ''),
    ne(financeDossiers.id, source.id),
    inArray(financeDossiers.kind, sameSide(source.kind)),
    isNull(financeDossiers.adminId),
    isNull(financeDossiers.setAsideAt),
    isNull(financeDossiers.privateAt),
    isNull(financeDossiers.duplicateOf),
    notInArray(financeDossiers.status, SETTLED),
    sql`${financeDossiers.routing}->>'decision' = 'ask'`,
    businessQuestion('open'),
    not(businessQuestion('answered')),
    sql`not exists (select 1 from jsonb_each(${financeDossiers.evidence}) e where e.value->>'source' = 'assistant')`,
  );
}

/** Whether a dossier still waits as `waitingLike` chose it, read again under its lock. */
function stillWaits(row: DossierRow, counterpartyId: string): boolean {
  return (
    row.counterpartyId === counterpartyId &&
    row.adminId === null &&
    row.setAsideAt === null &&
    row.privateAt === null &&
    row.duplicateOf === null &&
    !SETTLED.includes(row.status) &&
    row.routing?.decision === 'ask'
  );
}

async function countWaiting(db: Reader, source: DossierRow): Promise<number> {
  if (!source.counterpartyId) return 0;
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(financeDossiers)
    .where(waitingLike(source));
  return row?.n ?? 0;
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

/** After the owner's answer to one invoice: how many others from its supplier wait for the same question, if any. */
export async function sameSupplierOffer(
  db: Reader,
  burrowId: string,
  dossierId: string,
): Promise<FinanceSameSupplier | null> {
  const [source] = await db
    .select()
    .from(financeDossiers)
    .where(and(eq(financeDossiers.burrowId, burrowId), eq(financeDossiers.id, dossierId)));
  if (!source?.counterpartyId) return null;
  const waiting = await countWaiting(db, source);
  if (waiting === 0) return null;
  const [party] = await db
    .select({ name: financeCounterparties.name })
    .from(financeCounterparties)
    .where(eq(financeCounterparties.id, source.counterpartyId));
  return { counterpartyId: source.counterpartyId, name: party?.name || null, waiting };
}

export const financeSameSupplier = financeCommand({
  name: 'finance_same_supplier',
  schema: z.object({
    dossierId: FinanceDossierId,
    answer: FinanceSameSupplierAnswer,
    /** A smaller bound, for tests. */
    max: z.number().int().min(1).max(FINANCE_SAME_SUPPLIER_MAX).optional(),
  }),
  // Only the owner's own yes: the assistant answers one invoice at a time, on its card.
  async apply(tx, ctx, input): Promise<FinanceSameSupplierDone> {
    const source = await lockDossier(tx, ctx, input.dossierId);
    const counterpartyId = source.counterpartyId;
    if (!counterpartyId) return { done: 0, left: 0 };
    // Chosen under the box's write lock: one placed, set aside or booked since the offer is simply not among them.
    const rows = await tx
      .select({ id: financeDossiers.id })
      .from(financeDossiers)
      .where(waitingLike(source))
      .orderBy(asc(financeDossiers.createdAt), asc(financeDossiers.id))
      .limit(input.max ?? FINANCE_SAME_SUPPLIER_MAX);
    let done = 0;
    for (const { id } of rows) {
      const row = await lockDossier(tx, ctx, id);
      // Answering one may change another (a credit note linked to its invoice): only one still waiting is answered.
      if (!stillWaits(row, counterpartyId)) continue;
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
    return { done, left: await countWaiting(tx, source) };
  },
});
