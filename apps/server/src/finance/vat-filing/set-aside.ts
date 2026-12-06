/**
 * *Set aside* on the Overview (docs/architecture/finance.md, “Set aside”): the VAT owed to the tax office today, each
 * part on its own (`keep-aside.ts`), and the provisional assessments the owner entered, less what was paid on them. It
 * is money that belongs to the tax office, so the Overview never shows it as money that is free to spend; VAT to get
 * back is named apart and never taken off. Reads only.
 */
import type {
  FinanceSetAside,
  FinanceTaxAssessment,
  FinanceTaxAssessmentKind,
  FinanceTaxAssessments,
  FinanceTaxEstimate,
  FormKind,
} from '@whombat/core';
import { estimateTax, fiscalYearOf, fiscalYearRange, MoneyRangeError } from '@whombat/core/finance';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { Db, Tx } from '../../db/client';
import {
  financeEntries,
  financeLines,
  financePostings,
  financeProposals,
  financeTaxAssessments,
} from '../../db/schema/index';
import { ApiError } from '../../lib/errors';
import type { AdministrationRow } from '../views';
import { filingChart } from './facts';
import { vatToKeepAside } from './keep-aside';

type Reader = Db | Tx;

/** The assessment a business can enter: corporate tax for a BV, income tax for an eenmanszaak's owner. */
export function assessmentKindOf(
  admin: Pick<AdministrationRow, 'formKind'>,
): FinanceTaxAssessmentKind | null {
  if (admin.formKind === 'bv') return 'vpb';
  if (admin.formKind === 'eenmanszaak') return 'income_tax';
  return null;
}

/**
 * The years offered: this one, the one before and the one after (fiscal years for corporate tax), and every earlier or
 * later year with a saved assessment, so one that aged out of the three can still be paid or removed. Oldest first.
 */
export function assessmentYears(
  admin: Pick<AdministrationRow, 'fiscalYearStartMonth'>,
  kind: FinanceTaxAssessmentKind,
  today: string,
  saved: readonly { from: string; to: string }[] = [],
): { from: string; to: string }[] {
  const startMonth = kind === 'vpb' ? admin.fiscalYearStartMonth : 1;
  const year = fiscalYearOf(today, startMonth);
  const years = [year - 1, year, year + 1].map((y) => fiscalYearRange(y, startMonth));
  for (const s of saved) if (!years.some((y) => y.from === s.from)) years.push({ from: s.from, to: s.to });
  return years.sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : 0)).slice(-45);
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

/**
 * The owner's provisional assessments of the kind the business's legal form has now, with what was paid on each. One
 * entered under another form (income tax before the business became a BV) stops counting and isn't shown; it is kept,
 * and counts again if the form goes back.
 */
export async function taxAssessmentsOf(
  db: Reader,
  admin: AdministrationRow,
  today: string,
): Promise<FinanceTaxAssessments> {
  const kind = assessmentKindOf(admin);
  const rows = kind
    ? await db
        .select()
        .from(financeTaxAssessments)
        .where(and(eq(financeTaxAssessments.adminId, admin.id), eq(financeTaxAssessments.kind, kind)))
        .orderBy(financeTaxAssessments.periodFrom)
    : [];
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
    years: kind ? assessmentYears(admin, kind, today, items) : [],
    items,
  };
}

export interface SetAsideEstimateOptions {
  /** Result so far this fiscal year, in cents. */
  resultCents: number;
  /** False for a BV once corporate tax (account 9000) is posted in the fiscal year. */
  beforeCorporateTax?: boolean | undefined;
  /** True when the business stopped before its books began. */
  stoppedBeforeBooks?: boolean | undefined;
  /** Whether the caller reads the rough tax estimate (session minor 109+). */
  includeEstimate: boolean;
}

/**
 * What to set aside for one business today, or null when there is nothing it could count: books not kept in euros,
 * a business whose VAT a fiscal unity pays and no assessment it could enter. When the VAT can't be read (a figure past
 * what Whombat counts exactly), the assessments still show and the VAT is left out. When `options.includeEstimate` is
 * set and no provisional tax bill was entered for the current tax year, adds a rough tax estimate from this year's
 * positive result (less any corporate-tax payments already booked this fiscal year).
 */
export async function setAsideOf(
  db: Reader,
  admin: AdministrationRow,
  today: string,
  options?: SetAsideEstimateOptions,
): Promise<FinanceSetAside | null> {
  const countsVat = admin.baseCurrency === 'EUR' && admin.vatFiling !== 'unity';
  const kind = assessmentKindOf(admin);
  if (!countsVat && kind === null) return null;
  let vatParts: { owed: number; refund: number } | null = null;
  if (countsVat) {
    try {
      vatParts = await vatToKeepAside(db, admin, today);
    } catch (error) {
      const tooLarge = error instanceof ApiError && error.code === 'too_large';
      if (!(error instanceof MoneyRangeError) && !tooLarge) throw error;
    }
  }
  const allAssessments = await taxAssessmentsOf(db, admin, today);
  const assessments = allAssessments.items
    .map((a) => ({
      kind: a.kind,
      from: a.from,
      to: a.to,
      amount: a.amount,
      paid: a.paid,
      open: Math.max(0, a.amount - a.paid),
    }))
    .filter((a) => a.open > 0);
  let estimate: FinanceTaxEstimate | null = null;
  if (options?.includeEstimate && kind !== null) {
    const resultEnd = admin.endedOn && admin.endedOn < today ? admin.endedOn : today;
    const startMonth = kind === 'vpb' ? admin.fiscalYearStartMonth : 1;
    const currentYear = fiscalYearRange(fiscalYearOf(resultEnd, startMonth), startMonth);
    const hasAssessmentForCurrentYear = allAssessments.items.some((a) => a.from === currentYear.from);
    if (!hasAssessmentForCurrentYear) {
      const paidThisYear =
        kind === 'vpb'
          ? ((await vpbPaid(db, admin.id)).get(`${currentYear.from}|${currentYear.to}`) ?? 0)
          : 0;
      estimate = estimateTax({
        formKind: (admin.formKind as FormKind | null) ?? null,
        currency: admin.baseCurrency,
        from: currentYear.from,
        to: currentYear.to,
        resultCents: options.resultCents,
        beforeCorporateTax: options.beforeCorporateTax,
        hasAssessmentForCurrentYear: false,
        paidCents: paidThisYear,
        stoppedBeforeBooks: options.stoppedBeforeBooks,
      });
    }
  }
  const vat = vatParts ? vatParts.owed : null;
  return {
    amount: (vat ?? 0) + assessments.reduce((s, a) => s + a.open, 0) + (estimate?.amount ?? 0),
    vat,
    vatRefund: vatParts?.refund ?? 0,
    assessments,
    ...(options?.includeEstimate ? { estimate } : {}),
  };
}
