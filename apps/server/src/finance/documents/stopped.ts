/**
 * Whether a document sits untouched in a business that stopped before its day, so stopping that business routes it
 * again (`route-again.ts`), and approval refuses its draft meanwhile (`../ledger/approve.ts`) as every page that offers
 * it knows (`../booking/look.ts`). Reads only.
 */
import type { FinanceDate } from '@whombat/core';
import { administrationActiveOn } from '@whombat/core/finance';
import { and, eq, inArray, isNotNull, isNull, notInArray, type SQL, sql } from 'drizzle-orm';
import type { Db, Tx } from '../../db/client';
import {
  financeAdministrations,
  financeDossiers,
  financeProposals,
  financeQuestions,
} from '../../db/schema/index';
import type { DossierRow } from './views';

/** Statuses that never wait for a business: booked, a copy of another, or no invoice. */
export const SETTLED = ['booked', 'duplicate', 'not_invoice'];

type Reader = Pick<Db | Tx, 'select'>;

/**
 * Whether a dossier is an untouched rule-routed document sitting in a stopped business on a day after its `endedOn`
 * (or without an issue date), so stopping that business routes it again. Anything answered, edited, typed, booked,
 * set aside or carrying an owner/assistant/edited draft stays as the owner left it.
 */
export async function untouchedInStoppedBusiness(
  tx: Reader,
  row: DossierRow,
  admins: readonly { id: string; endedOn?: FinanceDate | null }[],
): Promise<{ ok: true; ruleDraftIds: string[] } | { ok: false }> {
  if (row.adminId === null) return { ok: false };
  const admin = admins.find((a) => a.id === row.adminId);
  if (!admin?.endedOn || administrationActiveOn(admin, row.fields.issueDate)) return { ok: false };
  if (
    SETTLED.includes(row.status) ||
    row.setAsideAt !== null ||
    row.privateAt !== null ||
    row.receipt !== null ||
    row.arrivedOn !== null ||
    row.routing?.decision !== 'assigned' ||
    row.routing.rule === null ||
    row.routing.rule === 'person' ||
    row.routing.rule === 'assistant' ||
    Object.values(row.evidence).some((e) => e.source === 'person' || e.source === 'assistant')
  ) {
    return { ok: false };
  }
  const [answered, proposals] = await Promise.all([
    tx
      .select({ id: financeQuestions.id })
      .from(financeQuestions)
      .where(and(eq(financeQuestions.dossierId, row.id), eq(financeQuestions.status, 'answered')))
      .limit(1),
    tx
      .select({
        id: financeProposals.id,
        status: financeProposals.status,
        madeBy: financeProposals.madeBy,
        edited: financeProposals.edited,
        version: financeProposals.version,
      })
      .from(financeProposals)
      .where(
        and(
          eq(financeProposals.dossierId, row.id),
          inArray(financeProposals.status, ['draft', 'approved', 'posted', 'rejected']),
        ),
      ),
  ]);
  if (answered.length > 0) return { ok: false };
  if (proposals.some((p) => p.status !== 'draft' || p.madeBy !== 'rule' || p.edited || p.version > 1)) {
    return { ok: false };
  }
  return { ok: true, ruleDraftIds: proposals.map((p) => p.id) };
}

/**
 * The same test as `untouchedInStoppedBusiness`, as one SQL condition over `finance_dossiers` joined to its own business
 * (`finance_administrations` on the dossier's `admin_id`), so a list reads only the documents that can move. The two
 * are kept equal by `business-stop.int.test.ts`.
 */
export function untouchedInStoppedBusinessSql(): SQL {
  return and(
    isNotNull(financeAdministrations.endedOn),
    eq(financeAdministrations.id, financeDossiers.adminId),
    notInArray(financeDossiers.status, SETTLED),
    isNull(financeDossiers.setAsideAt),
    isNull(financeDossiers.privateAt),
    isNull(financeDossiers.receipt),
    isNull(financeDossiers.arrivedOn),
    sql`${financeDossiers.routing}->>'decision' = 'assigned'`,
    sql`${financeDossiers.routing}->>'rule' not in ('person', 'assistant')`,
    sql`(${financeDossiers.fields}->>'issueDate' is null or ${financeDossiers.fields}->>'issueDate' > ${financeAdministrations.endedOn}::text)`,
    sql`not exists (select 1 from jsonb_each(${financeDossiers.evidence}) e where e.value->>'source' in ('person', 'assistant'))`,
    sql`not exists (select 1 from ${financeQuestions} where ${financeQuestions.dossierId} = ${financeDossiers.id} and ${financeQuestions.status} = 'answered')`,
    // Only Whombat's own first drafts, not yet approved: anything else is the owner's work, or already booked.
    sql`not exists (select 1 from ${financeProposals} where ${financeProposals.dossierId} = ${financeDossiers.id} and ${financeProposals.status} in ('draft', 'approved', 'posted', 'rejected') and (${financeProposals.status} <> 'draft' or ${financeProposals.madeBy} <> 'rule' or ${financeProposals.edited} or ${financeProposals.version} > 1))`,
  ) as SQL;
}

/**
 * Of these dossiers, the ones sitting untouched in a stopped business on a day after its `endedOn` (or undated): their
 * drafts wait until routing moves them, as approval refuses them meanwhile.
 */
export async function untouchedInStoppedBusinesses(
  tx: Reader,
  burrowId: string,
  dossierIds: readonly string[],
): Promise<Set<string>> {
  if (dossierIds.length === 0) return new Set();
  const rows = await tx
    .select({ id: financeDossiers.id })
    .from(financeDossiers)
    .innerJoin(financeAdministrations, eq(financeAdministrations.id, financeDossiers.adminId))
    .where(
      and(
        eq(financeDossiers.burrowId, burrowId),
        inArray(financeDossiers.id, [...dossierIds]),
        untouchedInStoppedBusinessSql(),
      ),
    );
  return new Set(rows.map((r) => r.id));
}
