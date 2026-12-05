/**
 * What keeps a booking from being posted (`ProposalProblem`), checked before anything is written: the same rules the
 * database holds the journal to (balanced, at least two lines, one side per line, nothing in a closed month), plus the
 * ones only Whombat knows (accounts that exist and are open on the day, the books' first day, VAT still to review, a
 * line Whombat put on the suspense account that still waits for an account). In a booking of a bank line, a line on a
 * VAT account without a VAT code is VAT to review too: money between the bank and a VAT account is mostly a return paid
 * or refunded (`none`, outside the return), sometimes input VAT paid at customs, and only the owner knows which. What
 * makes it a bank line's booking is the proposal itself (its bank line, its kind), not its lines: those are whatever the
 * owner or the assistant wrote.
 * The check itself is pure; `problemFacts` reads what it needs inside the command's transaction.
 */
import type {
  AccountRole,
  AccountType,
  ProposalLine,
  ProposalProblem,
  VatCode,
  VatFiling,
} from '@whombat/core';
import {
  creditNoteTakesNoInputVat,
  dutchVatMisfits,
  fxMisfits,
  isNoVatScheme,
  reverseChargeMisfits,
  vatLineMisfits,
  vatSchemeOn,
} from '@whombat/core/finance';
import { and, eq, gte, inArray, lte } from 'drizzle-orm';
import type { Tx } from '../../db/client';
import { financeAccounts, financeDossiers, financePeriods } from '../../db/schema/index';
import { creditedInvoiceBooking, loadAdminVatSchemes } from '../vat-schemes';
import { bankLedgerAccountIds, checkedRole } from './bank-accounts';
import { dossierInvoiceLines } from './invoice-lines';

export interface ProblemAccount {
  id: string;
  code: string;
  type: AccountType;
  role: string | null;
  activeFrom: string | null;
  activeUntil: string | null;
}

export interface ProblemFacts {
  entryDate: string;
  /** The first day of the books. */
  startDate: string;
  /** The administration's accounts by code (at least those the lines name). */
  accounts: ReadonlyMap<string, ProblemAccount>;
  /** Whether the entry's day falls in a closed month. */
  closed: boolean;
  /** The books' currency: each line's foreign amount must be its amount here at its rate. */
  baseCurrency: string;
  /**
   * How many lines the invoice the booking is drafted from has at each Dutch rate (`invoice-lines.ts`), each of whose
   * VAT may be rounded on its own. None when it books no invoice.
   */
  invoiceLines?: (code: VatCode) => number;
  /** True when the entry date falls in a KOR/exempt period (or credits a no-input RC invoice): accepts due-only RC VAT. */
  noInputVat?: boolean;
  /**
   * The invoice date of the document the booking is drafted from, if any: a document from before the books' first day
   * is never booked in them, whatever day its draft has.
   */
  documentDate?: string | null;
}

type CheckedLine = Pick<ProposalLine, 'accountCode' | 'debit' | 'credit' | 'vatCode' | 'placeholder'> &
  Partial<ProposalLine>;

/** What a booking is of, as its proposal says: a bank line's booking by its link or its kind. */
export interface ProblemSource {
  kind?: string | null;
  bankLineId?: string | null;
}

const VAT_ROLES: ReadonlySet<string> = new Set(['vat_receivable', 'vat_payable', 'vat_reverse_charge']);

/**
 * Whether a booking is a bank line's: its proposal links a bank line or is of kind `bank`, or one of its lines names a
 * bank line. Every check that treats a payment differently asks this, so a draft saved under another kind still counts.
 */
export function isBankBooking(
  source: ProblemSource,
  lines: readonly { bankLineId?: string | null | undefined }[],
): boolean {
  return source.kind === 'bank' || !!source.bankLineId || lines.some((l) => l.bankLineId);
}

/** Every problem of a booking, each once, in `ProposalProblem`'s order. None: it can be posted. */
export function proposalProblems(
  lines: readonly CheckedLine[],
  facts: ProblemFacts,
  source: ProblemSource = {},
): ProposalProblem[] {
  const found = new Set<ProposalProblem>();
  if (lines.length < 2) found.add('too_few_lines');
  const bank = isBankBooking(source, lines);
  let debit = 0;
  let credit = 0;
  for (const line of lines) {
    if (line.debit < 0 || line.credit < 0 || (line.debit !== 0 && line.credit !== 0)) found.add('both_sides');
    else if (line.debit === 0 && line.credit === 0) found.add('zero_line');
    debit += line.debit;
    credit += line.credit;
    const account = facts.accounts.get(line.accountCode);
    if (!account) found.add('unknown_account');
    else if (
      (account.activeFrom !== null && facts.entryDate < account.activeFrom) ||
      (account.activeUntil !== null && facts.entryDate > account.activeUntil)
    )
      found.add('inactive_account');
    // Whombat's own guess, still where it put it: a person chooses the account (suspense too) first.
    if (line.placeholder && account?.role === 'suspense') found.add('choose_account');
    if (line.vatCode === 'review') found.add('vat_review');
    if (bank && line.vatCode === null && account?.role && VAT_ROLES.has(account.role))
      found.add('vat_review');
  }
  // A purchase under reverse charge whose VAT pair no longer fits its amount and rate would reach the return wrong, and
  // so would a VAT code where the return can't count it (the return lists these same lines for review). That is judged
  // once the accounts are a person's: Whombat's guess still on suspense says "choose an account" already.
  if (
    reverseChargeMisfits(
      lines.map(fullLine),
      [...facts.accounts.values()].map(chartAccount),
      facts.baseCurrency,
      { allowNoInputVat: facts.noInputVat === true },
    ).length > 0
  )
    found.add('vat_review');
  // A sale at 21% or 9% whose VAT isn't that share of its turnover would reach 1a or 1b wrong; a purchase's VAT is what
  // its supplier charged, so the return lists one that doesn't fit and posting lets it through.
  const accountOf = (l: CheckedLine) => facts.accounts.get(l.accountCode) as AccountFacts | undefined;
  if (
    !found.has('choose_account') &&
    (vatLineMisfits(lines, accountOf).length > 0 ||
      dutchVatMisfits(lines, accountOf, 'sale', facts.invoiceLines).length > 0)
  )
    found.add('vat_review');
  // A sum past what a number holds exactly can't be checked, so it can't be posted either; nor can a line whose euros
  // aren't its foreign amount at its rate, which doesn't balance with what its documents say.
  if (
    debit !== credit ||
    !Number.isSafeInteger(debit) ||
    !Number.isSafeInteger(credit) ||
    fxMisfits(lines.map(fullLine), facts.baseCurrency).length > 0
  )
    found.add('unbalanced');
  if (facts.closed) found.add('closed_period');
  if (
    facts.entryDate < facts.startDate ||
    (facts.documentDate != null && facts.documentDate < facts.startDate)
  )
    found.add('before_start');
  const order: readonly ProposalProblem[] = [
    'unbalanced',
    'too_few_lines',
    'unknown_account',
    'inactive_account',
    'choose_account',
    'closed_period',
    'before_start',
    'vat_review',
    'both_sides',
    'zero_line',
  ];
  return order.filter((p) => found.has(p));
}

const fullLine = (l: CheckedLine): ProposalLine => ({
  description: '',
  vatRate: null,
  vatBase: null,
  sourceCurrency: null,
  sourceAmount: null,
  fxRate: null,
  fxSource: null,
  counterpartyId: null,
  itemRef: null,
  documentId: null,
  bankLineId: null,
  ...l,
});

type AccountFacts = { type: AccountType; role: AccountRole | null };

const chartAccount = (a: ProblemAccount) => ({
  code: a.code,
  type: a.type,
  role: a.role as AccountRole | null,
});

/** Whether a day falls in a closed month of an administration. */
export async function inClosedPeriod(tx: Tx, adminId: string, day: string): Promise<boolean> {
  const [row] = await tx
    .select({ status: financePeriods.status })
    .from(financePeriods)
    .where(
      and(
        eq(financePeriods.adminId, adminId),
        eq(financePeriods.status, 'closed'),
        lte(financePeriods.startsOn, day),
        gte(financePeriods.endsOn, day),
      ),
    )
    .limit(1);
  return Boolean(row);
}

/**
 * The facts `proposalProblems` needs for a booking of an administration on a day. An account a bank account books on
 * is the bank here, whatever role the chart gives it. A booking drafted from a dossier gets the lines of its invoice.
 */
export async function problemFacts(
  tx: Tx,
  administration: { id: string; startDate: string; baseCurrency: string; vatFiling?: string | null },
  entryDate: string,
  codes: readonly string[],
  dossierId: string | null = null,
): Promise<ProblemFacts> {
  const unique = [...new Set(codes)];
  const [rows, bank, closed, schemes, dossierLines, dossierRow] = await Promise.all([
    unique.length === 0
      ? []
      : tx
          .select({
            id: financeAccounts.id,
            code: financeAccounts.code,
            type: financeAccounts.type,
            role: financeAccounts.role,
            activeFrom: financeAccounts.activeFrom,
            activeUntil: financeAccounts.activeUntil,
          })
          .from(financeAccounts)
          .where(and(eq(financeAccounts.adminId, administration.id), inArray(financeAccounts.code, unique))),
    bankLedgerAccountIds(tx, [administration.id]),
    inClosedPeriod(tx, administration.id, entryDate),
    loadAdminVatSchemes(tx, administration),
    dossierId
      ? dossierInvoiceLines(tx, [dossierId])
      : Promise.resolve(new Map<string, (c: VatCode) => number>()),
    dossierId
      ? tx
          .select({
            id: financeDossiers.id,
            burrowId: financeDossiers.burrowId,
            adminId: financeDossiers.adminId,
            kind: financeDossiers.kind,
            counterpartyId: financeDossiers.counterpartyId,
            relatedDossierId: financeDossiers.relatedDossierId,
            fields: financeDossiers.fields,
          })
          .from(financeDossiers)
          .where(eq(financeDossiers.id, dossierId))
          .limit(1)
      : Promise.resolve([]),
  ]);
  let noInputVat = isNoVatScheme(
    vatSchemeOn(schemes, entryDate, (administration.vatFiling as VatFiling | null) ?? null),
  );
  if (!noInputVat && dossierRow[0]?.kind === 'purchase_credit_note') {
    noInputVat = creditNoteTakesNoInputVat(await creditedInvoiceBooking(tx, dossierRow[0]));
  }
  return {
    entryDate,
    startDate: administration.startDate,
    accounts: new Map(rows.map((r) => [r.code, { ...r, role: checkedRole(r, bank) }])),
    closed,
    baseCurrency: administration.baseCurrency,
    invoiceLines: dossierId ? dossierLines.get(dossierId) : undefined,
    noInputVat,
    documentDate: dossierRow[0]?.fields.issueDate ?? null,
  };
}
