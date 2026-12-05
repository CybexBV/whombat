/**
 * Saving waiting documents again so a sure hint names their supplier (docs/architecture/finance.md, “Who it is from”):
 * after bank lines are stored, for their businesses (statements often come after the invoices), and every hour, first
 * soon after a start, for every box, so what already waits is named after an update without the owner doing anything.
 * Oldest first, so the oldest copy of one invoice is named first and the later ones meet it as twins. The round also
 * plans again the waiting documents that are the same whole text as an earlier one in staging or without a supplier,
 * which then become its copy. Each change is one `finance_fill_supplier` command signed by Finance's signer; a round
 * where nothing changed only reads.
 */
import { type DossierStatus, FinanceDossierId } from '@whombat/core';
import { and, asc, eq, inArray, isNotNull, isNull, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Db, Tx } from '../../db/client';
import { financeBankLines, financeDossiers, financeModule } from '../../db/schema/index';
import type { Services } from '../../services';
import { onFinanceHook } from '../hooks';
import { loggedError } from '../log';
import { financeCommand, financeEnabled } from '../module';
import { financePrincipal } from '../principal';
import { lockDossier } from './commands';
import { copyOutcome } from './copies';
import { planAgain, saveDossier } from './save';
import { HINT_KINDS, supplierHintsFor, WAITING_FOR_SUPPLIER } from './supplier-hint';
import type { DossierRow } from './views';

type Reader = Pick<Db | Tx, 'select'>;

/** The most documents one round looks at, oldest first. */
export const SUPPLIER_FILL_ROUND_MAX = 500;

/**
 * Whether saving a waiting dossier again changes it now: a sure hint names its supplier, or it is the same whole text
 * as an earlier document in staging or without a supplier and becomes its copy. Reads only.
 */
async function wouldChange(db: Reader, row: DossierRow, hinted: boolean): Promise<boolean> {
  if (hinted) return true;
  if (row.status === 'duplicate' || !row.invoiceNumberNorm) return false;
  if (row.adminId !== null && row.counterpartyId !== null) return false;
  const copy = await copyOutcome(db, row, { settles: true });
  return copy.kind === 'copy' && copy.because === 'same_text';
}

export const financeFillSupplier = financeCommand({
  name: 'finance_fill_supplier',
  schema: z.object({ dossierId: FinanceDossierId }),
  async apply(tx, ctx, input, { ownerId }): Promise<{ changed: boolean }> {
    const row = await lockDossier(tx, ctx, input.dossierId);
    if (!WAITING_FOR_SUPPLIER.includes(row.status as DossierStatus) || row.setAsideAt || row.privateAt)
      return { changed: false };
    const hint = (await supplierHintsFor(tx, ctx.burrow.id, [row])).get(row.id);
    if (!(await wouldChange(tx, row, hint?.certainty === 'sure'))) return { changed: false };
    // Saved as any change is: the save fills the name, finds the supplier and plans twins and copies with it.
    await saveDossier(
      tx,
      ctx,
      { ...row, version: row.version + 1 },
      {
        ownerId,
        plan: planAgain(ctx),
        settled: { by: null },
        from: row.adminId,
      },
    );
    return { changed: true };
  },
});

/**
 * The waiting documents a round looks at, oldest first: those without a supplier's name a hint may name, and those in
 * staging or without a supplier whose number an earlier live document of the same kind has (it may be their copy).
 */
async function waitingRows(
  db: Reader,
  burrowId: string,
  adminIds: readonly string[] | null,
): Promise<DossierRow[]> {
  const inBusinesses = adminIds ? [inArray(financeDossiers.adminId, [...adminIds])] : [];
  const [nameless, namesakes] = await Promise.all([
    db
      .select()
      .from(financeDossiers)
      .where(
        and(
          eq(financeDossiers.burrowId, burrowId),
          ...inBusinesses,
          inArray(financeDossiers.kind, HINT_KINDS),
          inArray(financeDossiers.status, WAITING_FOR_SUPPLIER),
          isNull(financeDossiers.setAsideAt),
          isNull(financeDossiers.privateAt),
          isNull(financeDossiers.beforeStartAt),
          isNull(financeDossiers.receipt),
          isNull(financeDossiers.problem),
          sql`coalesce(${financeDossiers.fields}->'supplier'->>'name', '') = ''`,
          sql`coalesce(${financeDossiers.evidence}->'supplier.name'->>'source', '') not in ('person', 'assistant', 'ai')`,
        ),
      )
      .orderBy(asc(financeDossiers.createdAt), asc(financeDossiers.id))
      .limit(SUPPLIER_FILL_ROUND_MAX),
    adminIds
      ? []
      : db
          .select()
          .from(financeDossiers)
          .where(
            and(
              eq(financeDossiers.burrowId, burrowId),
              inArray(financeDossiers.status, ['new', 'needs_review']),
              isNotNull(financeDossiers.invoiceNumberNorm),
              or(isNull(financeDossiers.adminId), isNull(financeDossiers.counterpartyId)),
              sql`exists (
                select 1 from finance_dossiers e
                where e.burrow_id = ${financeDossiers.burrowId}
                  and e.id <> ${financeDossiers.id}
                  and e.kind = ${financeDossiers.kind}
                  and e.invoice_number_norm = ${financeDossiers.invoiceNumberNorm}
                  and e.status not in ('duplicate', 'not_invoice')
                  and e.admin_id is not distinct from ${financeDossiers.adminId}
                  and e.counterparty_id is not distinct from ${financeDossiers.counterpartyId}
                  and (e.created_at, e.id) < (${financeDossiers.createdAt}, ${financeDossiers.id})
              )`,
            ),
          )
          .orderBy(asc(financeDossiers.createdAt), asc(financeDossiers.id))
          .limit(SUPPLIER_FILL_ROUND_MAX),
  ]);
  const byId = new Map([...nameless, ...namesakes].map((r) => [r.id, r]));
  return [...byId.values()].sort(
    (a, b) => a.createdAt.getTime() - b.createdAt.getTime() || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
}

/**
 * Names the waiting documents a sure hint names, oldest first, and makes the same whole text a copy of the earlier one,
 * each by its own command signed by Finance's signer (`adminIds`: only those businesses', after their bank lines came).
 * A round where nothing changed only reads; one that fails is logged and waits for the next.
 */
export async function fillSuppliers(
  services: Services,
  burrowId: string,
  adminIds: readonly string[] | null = null,
): Promise<{ looked: number; changed: number }> {
  const done = { looked: 0, changed: 0 };
  if (!(await financeEnabled(services.db, burrowId))) return done;
  const rows = await waitingRows(services.db, burrowId, adminIds);
  done.looked = rows.length;
  if (rows.length === 0) return done;
  const hints = await supplierHintsFor(services.db, burrowId, rows);
  let actorId: string | null = null;
  for (const row of rows) {
    try {
      // Read first, so a round where nothing changed writes nothing; the command reads it again under its lock.
      if (!(await wouldChange(services.db, row, hints.get(row.id)?.certainty === 'sure'))) continue;
      actorId ??= await financePrincipal.ensure(services, burrowId);
      const res = await services.pipeline.commit(
        financeFillSupplier,
        { dossierId: row.id },
        { burrowId, actorId },
      );
      if (res.status === 'ok' && res.result.changed) done.changed++;
    } catch (err) {
      services.log.warn(
        { err: loggedError(err), dossierId: row.id },
        'finance: a waiting document’s supplier wasn’t filled in',
      );
    }
  }
  if (done.changed > 0) services.log.info(done, 'finance: suppliers filled in from payments and mail');
  return done;
}

/** The hourly round for every box with Finance on, first soon after a start. */
export async function fillSuppliersEverywhere(services: Services, signal?: AbortSignal): Promise<number> {
  const boxes = await services.db
    .select({ burrowId: financeModule.burrowId })
    .from(financeModule)
    .where(eq(financeModule.enabled, true));
  let changed = 0;
  for (const { burrowId } of boxes) {
    if (signal?.aborted) break;
    changed += (await fillSuppliers(services, burrowId)).changed;
  }
  return changed;
}

/** After bank lines are stored, their businesses' waiting documents without a supplier are looked at again. */
export function listenForSupplierPayments(): () => void {
  return onFinanceHook('bankLinesStored', async (services, event) => {
    if (event.bankLineIds.length === 0) return;
    const rows = await services.db
      .selectDistinct({ adminId: financeBankLines.adminId })
      .from(financeBankLines)
      .where(
        and(eq(financeBankLines.burrowId, event.burrowId), inArray(financeBankLines.id, event.bankLineIds)),
      );
    if (rows.length > 0)
      await fillSuppliers(
        services,
        event.burrowId,
        rows.map((r) => r.adminId),
      );
  });
}
