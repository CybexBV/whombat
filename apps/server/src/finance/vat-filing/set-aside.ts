/**
 * *Set aside* on the Overview (docs/architecture/finance.md, “Set aside”): the VAT the books owe the tax office today
 * and the provisional assessments the owner entered, less what was paid on them. It is money that belongs to the tax
 * office, so the Overview never shows it as money that is free to spend. Reads only.
 */
import type {
  FinanceSetAside,
  FinanceTaxAssessment,
  FinanceTaxAssessmentKind,
  FinanceTaxAssessments,
} from '@whombat/core';
import { fiscalYearOf, fiscalYearRange } from '@whombat/core/finance';
import { and, eq, inArray, isNull, lte, sql } from 'drizzle-orm';
import type { Db, Tx } from '../../db/client';
import {
  financeEntries,
  financeLines,
  financePostings,
  financeProposals,
  financeTaxAssessments,
} from '../../db/schema/index';
import { exactCents } from '../reports/balances';
import type { AdministrationRow } from '../views';
import { filingChart, VAT_ACCOUNT_ROLES } from './facts';

type Reader = Db | Tx;

/** The assessment a business can enter: corporate tax for a BV, income tax for an eenmanszaak's owner. */
export function assessmentKindOf(
  admin: Pick<AdministrationRow, 'formKind'>,
): FinanceTaxAssessmentKind | null {
  if (admin.formKind === 'bv') return 'vpb';
  if (admin.formKind === 'eenmanszaak') return 'income_tax';
  return null;
}

/** The years offered: this one, the one before and the one after (fiscal years for corporate tax). */
export function assessmentYears(
  admin: Pick<AdministrationRow, 'fiscalYearStartMonth'>,
  kind: FinanceTaxAssessmentKind,
  today: string,
): { from: string; to: string }[] {
  const startMonth = kind === 'vpb' ? admin.fiscalYearStartMonth : 1;
  const year = fiscalYearOf(today, startMonth);
  return [year - 1, year, year + 1].map((y) => fiscalYearRange(y, startMonth));
}

/** Paid on corporate tax per fiscal year (`from|to`): posted *Corporate tax* answers, net on `vpb_payable`. */
async function vpbPaid(db: Reader, adminId: string): Promise<Map<string, number>> {
  const chart = await filingChart(db, adminId);
  const vpbIds = chart.filter((a) => a.role === 'vpb_payable').map((a) => a.id);
  const out = new Map<string, number>();
  if (vpbIds.length === 0) return out;
  const rows = await db
    .select({
      debit: financeLines.debit,
      credit: financeLines.credit,
      from: sql<string>`${financeProposals.origin}->'fiscalYear'->>'from'`,
      to: sql<string>`${financeProposals.origin}->'fiscalYear'->>'to'`,
    })
    .from(financeLines)
    .innerJoin(financeEntries, eq(financeEntries.id, financeLines.entryId))
    .innerJoin(financePostings, eq(financePostings.id, financeEntries.postingId))
    .innerJoin(financeProposals, eq(financeProposals.id, financePostings.proposalId))
    .where(
      and(
        eq(financeEntries.adminId, adminId),
        inArray(financeLines.accountId, vpbIds),
        isNull(financeEntries.reversesEntryId),
        sql`not exists (select 1 from finance_entries rev where rev.reverses_entry_id = ${financeEntries.id})`,
        sql`${financeProposals.origin}->>'kind' = 'answer' and ${financeProposals.origin}->>'answer' = 'vpb'`,
      ),
    );
  for (const r of rows) {
    const key = `${r.from}|${r.to}`;
    out.set(key, (out.get(key) ?? 0) + r.debit - r.credit);
  }
  return out;
}

/** The owner's provisional assessments with what was paid on each. */
export async function taxAssessmentsOf(
  db: Reader,
  admin: AdministrationRow,
  today: string,
): Promise<FinanceTaxAssessments> {
  const kind = assessmentKindOf(admin);
  const rows = await db
    .select()
    .from(financeTaxAssessments)
    .where(eq(financeTaxAssessments.adminId, admin.id))
    .orderBy(financeTaxAssessments.periodFrom);
  const paidVpb = rows.some((r) => r.kind === 'vpb')
    ? await vpbPaid(db, admin.id)
    : new Map<string, number>();
  const items: FinanceTaxAssessment[] = rows.slice(-40).map((r) => {
    const fromBooks = r.kind === 'vpb';
    return {
      kind: r.kind,
      from: r.periodFrom,
      to: r.periodTo,
      amount: r.amount,
      paid: fromBooks ? (paidVpb.get(`${r.periodFrom}|${r.periodTo}`) ?? 0) : (r.paid ?? 0),
      paidFromBooks: fromBooks,
    };
  });
  return {
    administrationId: admin.id,
    kind,
    years: kind ? assessmentYears(admin, kind, today) : [],
    items,
  };
}

/** VAT owed today: the VAT accounts and `vat_settlement` taken together, credit positive. */
async function vatOwedToday(db: Reader, adminId: string, today: string): Promise<number> {
  const chart = await filingChart(db, adminId);
  const ids = chart
    .filter((a) => a.role !== null && (VAT_ACCOUNT_ROLES.has(a.role) || a.role === 'vat_settlement'))
    .map((a) => a.id);
  if (ids.length === 0) return 0;
  const [row] = await db
    .select({ sum: sql<string>`coalesce(sum(${financeLines.credit} - ${financeLines.debit}), 0)::text` })
    .from(financeLines)
    .innerJoin(financeEntries, eq(financeEntries.id, financeLines.entryId))
    .where(
      and(
        eq(financeLines.adminId, adminId),
        inArray(financeLines.accountId, ids),
        lte(financeEntries.entryDate, today),
      ),
    );
  return exactCents(row?.sum ?? '0');
}

/**
 * What to set aside for one business today, or null when there is nothing it could count: books not kept in euros,
 * a business whose VAT a fiscal unity pays and no assessment it could enter.
 */
export async function setAsideOf(
  db: Reader,
  admin: AdministrationRow,
  today: string,
): Promise<FinanceSetAside | null> {
  const countsVat = admin.baseCurrency === 'EUR' && admin.vatFiling !== 'unity';
  const kind = assessmentKindOf(admin);
  if (!countsVat && kind === null) return null;
  const owed = countsVat ? await vatOwedToday(db, admin.id, today) : 0;
  const assessments = (await taxAssessmentsOf(db, admin, today)).items
    .map((a) => ({
      kind: a.kind,
      from: a.from,
      to: a.to,
      amount: a.amount,
      paid: a.paid,
      open: Math.max(0, a.amount - a.paid),
    }))
    .filter((a) => a.open > 0);
  const vat = countsVat ? Math.max(0, owed) : null;
  return {
    amount: (vat ?? 0) + assessments.reduce((s, a) => s + a.open, 0),
    vat,
    vatRefund: countsVat ? Math.max(0, -owed) : 0,
    assessments,
  };
}
