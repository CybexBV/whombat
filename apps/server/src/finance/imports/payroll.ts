/**
 * A payroll run as a booking proposal (docs/architecture/finance.md, Imports): the provider's journal names its own
 * accounts, so each line is placed by what it is (gross wages, employer charges, pension, net wages to pay, wage tax to
 * pay) on the administration's own accounts: the account with that part's role when the chart has one, else the
 * template's code for it (a chart made before the roles), and anything Whombat can't place on the suspense account for
 * the owner to look at. Lines on the same account are added up, so the journal holds one line per account per run,
 * whatever the file says per employee. Pure.
 */
import type { AccountRole, FinanceDate, PeriodKey, ProposalLine } from '@whombat/core';
import { periodRange, proposalLine, sumMinor } from '@whombat/core/finance';
import { compareBytes } from './ranges';

/** What a payroll line is for. */
export type PayrollPart =
  | 'net_wages'
  | 'wage_tax'
  | 'pension_cost'
  | 'pension_payable'
  | 'employer_charges'
  | 'gross_wages'
  | 'unknown';

/** Words a provider writes for each part, Dutch and English, checked in this order ("loonheffing" before "loon"). */
const WORDS: readonly [RegExp, (debit: boolean) => PayrollPart][] = [
  [/netto|\bnett?\b/, () => 'net_wages'],
  [/loonheffing|loonbelasting|wage tax|payroll tax|income tax|withholding/, () => 'wage_tax'],
  [/pensioen|pension/, (debit) => (debit ? 'pension_cost' : 'pension_payable')],
  [
    /werkgever|sociale|social|employer|premie|premium|zvw|awf|whk|aof|wko/,
    (debit) => (debit ? 'employer_charges' : 'wage_tax'),
  ],
  [/bruto|gross|salari|\bloon\b|lonen|wage|vakantiegeld|holiday|bonus/, () => 'gross_wages'],
];

/** What a line of the provider's journal is, by its words and side. */
export function payrollPart(description: string, debit: boolean): PayrollPart {
  const text = description.toLowerCase();
  for (const [pattern, part] of WORDS) if (pattern.test(text)) return part(debit);
  return debit ? 'gross_wages' : 'unknown';
}

/**
 * Where each part goes, in order of preference: the account with its role, else the template's code for it; a part
 * that may share an account (employer charges, pension costs) then tries the wider one's role and code. The first that
 * the administration has (and that is open on the day) wins; the suspense account takes what none fits.
 */
const PLACES: Record<PayrollPart, readonly ({ role: AccountRole } | { code: string })[]> = {
  net_wages: [{ role: 'payroll_payable' }],
  wage_tax: [{ role: 'wage_tax_payable' }, { code: '1760' }],
  pension_payable: [{ role: 'pension_payable' }, { code: '1770' }],
  gross_wages: [{ role: 'wages' }, { code: '4000' }],
  employer_charges: [{ role: 'employer_charges' }, { code: '4010' }, { role: 'wages' }, { code: '4000' }],
  pension_cost: [
    { role: 'pension_costs' },
    { code: '4020' },
    { role: 'employer_charges' },
    { code: '4010' },
    { role: 'wages' },
    { code: '4000' },
  ],
  unknown: [],
};

export interface PayrollAccount {
  code: string;
  name: string;
  role: string | null;
  activeFrom: string | null;
  activeUntil: string | null;
}

export interface PayrollLineIn {
  description: string;
  debit: number;
  credit: number;
}

export interface PayrollProposal {
  entryDate: FinanceDate;
  description: string;
  lines: ProposalLine[];
  /** Lines that went to the suspense account because Whombat couldn't tell where they belong. */
  unplaced: number;
}

/** The account a part goes to on a day, or null when the administration has none (not even a suspense account). */
export function payrollAccount(
  part: PayrollPart,
  accounts: readonly PayrollAccount[],
  day: FinanceDate,
): { account: PayrollAccount; placed: boolean } | null {
  const open = (a: PayrollAccount) =>
    (a.activeFrom === null || a.activeFrom <= day) && (a.activeUntil === null || a.activeUntil >= day);
  for (const place of PLACES[part]) {
    const found = accounts.find(
      (a) => ('role' in place ? a.role === place.role : a.code === place.code) && open(a),
    );
    if (found) return { account: found, placed: true };
  }
  const suspense = accounts.find((a) => a.role === 'suspense' && open(a));
  return suspense ? { account: suspense, placed: false } : null;
}

/**
 * One run as a draft booking on the period's last day: per account, the sum of what was placed there. Null when an
 * amount has nowhere to go (no account for its part and no suspense account).
 */
export function payrollProposal(
  run: { runRef: string; period: PeriodKey; lines: readonly PayrollLineIn[] },
  accounts: readonly PayrollAccount[],
  documentId: string | null,
): PayrollProposal | null {
  const entryDate = periodRange(run.period).to;
  const byAccount = new Map<string, { account: PayrollAccount; amount: number }>();
  let unplaced = 0;
  for (const l of run.lines) {
    const amount = l.debit - l.credit;
    if (amount === 0) continue;
    const found = payrollAccount(payrollPart(l.description, amount > 0), accounts, entryDate);
    if (!found) return null;
    if (!found.placed) unplaced++;
    const known = byAccount.get(found.account.code);
    if (known) known.amount = sumMinor([known.amount, amount]);
    else byAccount.set(found.account.code, { account: found.account, amount });
  }
  const lines = [...byAccount.values()]
    .filter((a) => a.amount !== 0)
    .sort((a, b) => compareBytes(a.account.code, b.account.code))
    // The account's own name: the journal says what the money is, not who it was for. What went to suspense is
    // Whombat's guess, held back until the owner chooses where it belongs.
    .map((a) =>
      proposalLine(a.account.code, a.amount, {
        description: a.account.name.slice(0, 200),
        documentId,
        ...(a.account.role === 'suspense' ? { placeholder: true } : {}),
      }),
    );
  return {
    entryDate,
    // Words from the file only (its run and period), so no sentence needs translating.
    description: `${run.runRef} · ${run.period}`.slice(0, 200),
    lines,
    unplaced,
  };
}
