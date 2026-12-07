/**
 * The obvious answer to a waiting bank line (docs/architecture/finance.md, “Quick answers”): what the line's own words
 * make sure of (core's `sureAnswerReading`: the tax office's reference, a refund's text, a dividend tax return's number,
 * a salary's month, the business's own account outside Finance), filled in for To do's first button when the business
 * can draft it now: the account its role needs is set, and for payroll the part can be tapped. Payroll tax that no
 * payroll run covers, and a salary where no payroll runs in Whombat, go to the accountant (or *Decide later*) with their
 * period, as dividend tax does. Read for a page of lines at once; only a line that waits as `new` with no draft and
 * takes quick answers gets one. Nothing is drafted here: the owner's press drafts it, and the answers Whombat books by
 * itself (`sure-taxes.ts`).
 */
import type { AccountRole, FinanceDate, FinanceSureAnswer, FormKind, OfficialFiler } from '@whombat/core';
import {
  isSavingsProductName,
  isTaxOfficeLine,
  legalFormOf,
  normalizeIban,
  type OwnAccountBusiness,
  readNetSalaryMonth,
  type SureAnswerLine,
  sureAnswerFor,
  sureAnswerReading,
} from '@whombat/core/finance';
import { inArray } from 'drizzle-orm';
import type { Db, Tx } from '../../db/client';
import { financeAccounts, financeAdministrations, financeBankAccounts } from '../../db/schema/index';
import type { BankLineRow } from '../bank/views';
import { isOwnPeriod, vatCadence } from '../vat-filing/cadence';
import { liveFilings } from '../vat-filing/facts';
import { uniqueOpenRoleAccount } from './answers';
import { hasRecentPayroll, type PayrollChartAccount, readPayrollPartOptions } from './answers-payroll';

type Reader = Db | Tx;

/** A line's words as the readings take them. */
export function sureLine(row: BankLineRow): SureAnswerLine {
  return {
    amount: row.amount,
    bookingDate: row.bookingDate,
    description: row.description,
    endToEndId: row.endToEndId,
    counterpartyName: row.counterpartyName,
    counterpartyIban: row.counterpartyIban,
  };
}

/**
 * Whether a line could have a sure answer at all, before its business is read: the tax office's, a salary's words, or a
 * party that may be the business's own account (a name with a legal form, a bank's savings product).
 */
function mayBeSure(row: BankLineRow): boolean {
  if (isTaxOfficeLine(row) || /\bbelastingdienst\b/i.test(row.counterpartyName ?? '')) return true;
  if (legalFormOf(row.counterpartyName) !== null || isSavingsProductName(row.counterpartyName)) return true;
  return readNetSalaryMonth(sureLine(row)) !== null;
}

/**
 * A business's facts the sure answers need: its form, its own VAT periods, its chart, and its names and the bank
 * accounts on the box (to tell its own accounts outside Finance).
 */
export interface SureAnswerBusiness {
  id: string;
  /** Its own name, legal name and form, and the IBANs of its own and the other businesses' accounts in Finance. */
  ownAccount: OwnAccountBusiness;
  formKind: FormKind | null;
  officialFiler: OfficialFiler;
  fiscalYearStartMonth: number;
  startDate: FinanceDate;
  isVatPeriod: (period: string) => boolean;
  chart: PayrollChartAccount[];
}

/** Reads the facts of the businesses named, once each. */
export async function sureAnswerBusinesses(
  db: Reader,
  adminIds: readonly string[],
): Promise<Map<string, SureAnswerBusiness>> {
  const out = new Map<string, SureAnswerBusiness>();
  if (adminIds.length === 0) return out;
  const [admins, accounts] = await Promise.all([
    db
      .select()
      .from(financeAdministrations)
      .where(inArray(financeAdministrations.id, [...adminIds])),
    db
      .select()
      .from(financeAccounts)
      .where(inArray(financeAccounts.adminId, [...adminIds])),
  ]);
  // Every bank account on the boxes these businesses are on: their own, and the other businesses'.
  const banks =
    admins.length === 0
      ? []
      : await db
          .select({ adminId: financeBankAccounts.adminId, iban: financeBankAccounts.iban })
          .from(financeBankAccounts)
          .where(inArray(financeBankAccounts.burrowId, [...new Set(admins.map((a) => a.burrowId))]));
  for (const admin of admins) {
    const [cadenceOn, filings] = await Promise.all([vatCadence(db, admin), liveFilings(db, admin.id)]);
    const ibans = (own: boolean) =>
      new Set(
        banks.flatMap((b) => {
          const iban = normalizeIban(b.iban);
          return iban && (b.adminId === admin.id) === own ? [iban] : [];
        }),
      );
    const formKind = (admin.formKind as FormKind | null) ?? null;
    out.set(admin.id, {
      id: admin.id,
      ownAccount: {
        name: admin.name,
        legalName: admin.legalName,
        formKind,
        ownIbans: ibans(true),
        otherBusinessIbans: ibans(false),
      },
      formKind,
      officialFiler: admin.officialFiler as OfficialFiler,
      fiscalYearStartMonth: admin.fiscalYearStartMonth,
      startDate: admin.startDate,
      // A period marked filed is the business's own, as is a whole period of the cadence its days had.
      isVatPeriod: (period) => filings.has(period) || isOwnPeriod(period, cadenceOn),
      chart: accounts
        .filter((a) => a.adminId === admin.id)
        .map((a) => ({
          id: a.id,
          code: a.code,
          name: a.name,
          type: a.type,
          role: a.role,
          activeFrom: a.activeFrom,
          activeUntil: a.activeUntil,
        })),
    });
  }
  return out;
}

/** The sure answer of one line in its business, when the business can draft it now. */
export async function sureAnswerOf(
  db: Reader,
  burrowId: string,
  row: BankLineRow,
  biz: SureAnswerBusiness,
  today: FinanceDate,
): Promise<FinanceSureAnswer | null> {
  const reading = sureAnswerReading(sureLine(row), sureSetup(biz));
  if (!reading) return null;
  const open = (role: AccountRole, types?: readonly ('asset' | 'liability')[]) =>
    uniqueOpenRoleAccount(biz.chart, role, row.bookingDate, types) !== null;
  let payrollTax = false;
  let netSalary = false;
  let payrollInWhombat = false;
  if (reading.answer === 'payroll') {
    // The answer is offered only after a payroll run, and a part only while what the run left covers the payment;
    // payroll tax it doesn't cover, and a salary where no payroll runs here at all, are the accountant's to book.
    payrollInWhombat = await runsPayroll(db, biz, row, today);
    if (payrollInWhombat) {
      const options = await readPayrollPartOptions(db, burrowId, biz, biz.chart, row);
      const tappable = (part: string) => options.parts.some((p) => p.part === part && p.canTap);
      payrollTax = tappable('payroll_tax');
      netSalary = tappable('net_salary');
    }
  }
  return sureAnswerFor(reading, {
    vat: open('vat_settlement'),
    vpb: biz.formKind === 'bv' && open('vpb_payable'),
    payrollTax,
    netSalary,
    payrollInWhombat,
    ownTransfer: open('transit'),
    suspense: open('suspense', ['asset', 'liability']),
    officialFiler: biz.officialFiler,
    fiscalYearStartMonth: biz.fiscalYearStartMonth,
  });
}

/** What core's reading needs of a business: its VAT periods, its form and its own accounts. */
export function sureSetup(biz: SureAnswerBusiness): Parameters<typeof sureAnswerReading>[1] {
  return { isVatPeriod: biz.isVatPeriod, formKind: biz.formKind, ownAccount: biz.ownAccount };
}

/**
 * Whether a business runs its payroll in Whombat around a payment: a payroll liability credited in the 13 months before
 * the payment, or today when it lies ahead.
 */
export function runsPayroll(
  db: Reader,
  biz: SureAnswerBusiness,
  row: Pick<BankLineRow, 'bookingDate'>,
  today: FinanceDate,
): Promise<boolean> {
  const refDay = row.bookingDate > today ? row.bookingDate : today;
  return hasRecentPayroll(db, biz.id, refDay, biz.chart);
}

/**
 * The sure answers of a page of lines, by line id: only for lines that wait as `new` with no draft and take quick
 * answers (`canAnswer`), in the books' currency.
 */
export async function computeSureAnswers(
  db: Reader,
  burrowId: string,
  rows: readonly BankLineRow[],
  canAnswer: (lineId: string) => boolean,
  today: FinanceDate,
): Promise<Map<string, FinanceSureAnswer>> {
  const out = new Map<string, FinanceSureAnswer>();
  const candidates = rows.filter(
    (r) => r.status === 'new' && r.proposalId === null && r.amount !== 0 && canAnswer(r.id) && mayBeSure(r),
  );
  if (candidates.length === 0) return out;
  const businesses = await sureAnswerBusinesses(db, [...new Set(candidates.map((r) => r.adminId))]);
  for (const row of candidates) {
    const biz = businesses.get(row.adminId);
    if (!biz) continue;
    const sure = await sureAnswerOf(db, burrowId, row, biz, today);
    if (sure) out.set(row.id, sure);
  }
  return out;
}

/** The business a line belongs to, for a single read. */
export async function sureAnswerBusiness(db: Reader, adminId: string): Promise<SureAnswerBusiness | null> {
  return (await sureAnswerBusinesses(db, [adminId])).get(adminId) ?? null;
}
