/**
 * A payroll run as a booking proposal (docs/architecture/finance.md, Imports): the provider's journal names its own
 * accounts, so each line is placed by what it is (gross wages, employer charges, pension, net wages to pay, wage tax to
 * pay) on the administration's own accounts: the account with that part's role when the chart has one, else the
 * template's code for it when that account is still the template's own (a chart made before the roles), and anything
 * Whombat can't place on the suspense account for the owner to look at, one line per account of the provider's so the
 * owner sees what each was. Lines on the same account are added up, so the journal holds one line per account per run,
 * whatever the file says per employee. Pure.
 */
import { createHash } from 'node:crypto';
import type { AccountRole, AccountType, FinanceDate, PeriodKey, ProposalLine } from '@whombat/core';
import { chartTemplate, normalizeName, periodRange, proposalLine, sumMinor } from '@whombat/core/finance';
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

/**
 * What a line of the provider's journal is, by its words and side. Words that say nothing leave it unknown on either
 * side: a cost nobody named isn't wages because it is a debit.
 */
export function payrollPart(description: string, debit: boolean): PayrollPart {
  const text = description.toLowerCase();
  for (const [pattern, part] of WORDS) if (pattern.test(text)) return part(debit);
  return 'unknown';
}

/** The template's account names by code: a code is the template's only while its account still has that name. */
const TEMPLATE_NAMES = new Map(
  chartTemplate('nl_small_business').map((a) => [a.code, normalizeName(a.name)]),
);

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
  type?: AccountType | undefined;
  role: string | null;
  activeFrom: string | null;
  activeUntil: string | null;
}

export interface PayrollLineIn {
  /** The provider's own account for the line, when the file says. */
  accountCode?: string | null;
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
export function payrollAccount<A extends PayrollAccount>(
  part: PayrollPart,
  accounts: readonly A[],
  day: FinanceDate,
): { account: A; placed: boolean } | null {
  const open = (a: A) =>
    (a.activeFrom === null || a.activeFrom <= day) && (a.activeUntil === null || a.activeUntil >= day);
  // Another chart may use the template's code for something else: the code counts only for the template's account.
  const isTemplates = (a: A, code: string) =>
    a.code === code && normalizeName(a.name) === TEMPLATE_NAMES.get(code);
  for (const place of PLACES[part]) {
    const found = accounts.find(
      (a) => ('role' in place ? a.role === place.role : isTemplates(a, place.code)) && open(a),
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
  const byAccount = new Map<string, { account: PayrollAccount; amount: number; source: string | null }>();
  let unplaced = 0;
  for (const l of run.lines) {
    const amount = l.debit - l.credit;
    if (amount === 0) continue;
    const found = payrollAccount(payrollPart(l.description, amount > 0), accounts, entryDate);
    if (!found) return null;
    if (!found.placed) unplaced++;
    // What Whombat couldn't place stays apart per account of the provider's, so the owner sees what each was.
    const source = found.placed ? null : (l.accountCode ?? null);
    const key = `${found.account.code}\u0000${source ?? ''}`;
    const known = byAccount.get(key);
    if (known) known.amount = sumMinor([known.amount, amount]);
    else byAccount.set(key, { account: found.account, amount, source });
  }
  const lines = [...byAccount.values()]
    .filter((a) => a.amount !== 0)
    .sort(
      (a, b) => compareBytes(a.account.code, b.account.code) || compareBytes(a.source ?? '', b.source ?? ''),
    )
    // The account's own name: the journal says what the money is, not who it was for. What went to suspense is
    // Whombat's guess, held back until the owner chooses where it belongs, named by the provider's account.
    .map((a) =>
      proposalLine(a.account.code, a.amount, {
        description: (a.source ? `${a.source} · ${a.account.name}` : a.account.name).slice(0, 200),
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

/**
 * What a run says, as a fingerprint: its period and its lines (the provider's account, words and amounts), in a fixed
 * order. The same run sent again has the same one; a corrected run under the same reference doesn't.
 */
export function payrollRunHash(run: { period: PeriodKey; lines: readonly PayrollLineIn[] }): string {
  const lines = run.lines
    .map((l) => [l.accountCode ?? '', l.description, l.debit, l.credit] as const)
    .map((l) => JSON.stringify(l))
    .sort(compareBytes);
  return createHash('sha256')
    .update(JSON.stringify([run.period, lines]))
    .digest('hex');
}
