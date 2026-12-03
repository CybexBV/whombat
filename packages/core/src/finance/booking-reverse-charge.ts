/**
 * Self-charged (reverse-charge) VAT line pairing, misfit checks and editing helpers shared by booking drafting,
 * proposal checks and the web draft editor. Pure.
 */

import type { AccountRole, AccountType, ProposalLine, VatCode } from '../domain/finance.js';
import { convertMinor, knownCurrencyExponent, percentOf, sameFxRate } from './money.js';
import { ALL_NON_PURCHASE_ROLES, dutchRateCode, isPurchaseBaseAccount, isReverseCharge } from './vat-nl.js';

export interface ReverseChargeAccount {
  code: string;
  type: AccountType;
  role: AccountRole | (string & {}) | null;
}

/** Why the VAT under reverse charge couldn't be added: no rate above 0%, or an account the chart lacks. */
export type ReverseChargeMissing = 'rate' | 'role:vat_receivable' | 'role:vat_reverse_charge';

export const VAT_ROLES: readonly (string | null)[] = ['vat_receivable', 'vat_payable', 'vat_reverse_charge'];
/** Where the VAT a buyer owes under reverse charge is booked: its own account, else the VAT payable. */
const DUE_ROLES: readonly (string | null)[] = ['vat_reverse_charge', 'vat_payable'];
/** Accounts whose lines are never the purchase itself, even on the asset side. */
const NOT_A_PURCHASE: readonly (string | null)[] = [
  ...VAT_ROLES,
  'bank',
  'receivables',
  'payables',
  ...ALL_NON_PURCHASE_ROLES,
];

const signedAmt = (line: Pick<ProposalLine, 'debit' | 'credit'>): number => line.debit - line.credit;

const positiveRate = (rate: string | null | undefined): rate is string =>
  !!rate && /^\d{1,2}(\.\d{1,2})?$/.test(rate) && Number(rate) > 0;

const dutchRate = (rate: string | null | undefined): rate is string =>
  positiveRate(rate) && dutchRateCode(rate) !== null;

function makeLine(
  accountCode: string,
  amount: number,
  extra: Partial<Omit<ProposalLine, 'accountCode' | 'debit' | 'credit'>> = {},
): ProposalLine {
  return {
    accountCode,
    debit: amount > 0 ? amount : 0,
    credit: amount < 0 ? -amount : 0,
    description: '',
    vatCode: null,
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
    ...extra,
  };
}

/**
 * Whether an account is left out of reverse-charge purchase drafting and pairing: the non-purchase roles on every
 * account type, and `current_account` on any account that isn't an expense.
 */
function notAPurchase(account: Pick<ReverseChargeAccount, 'type' | 'role'> | undefined): boolean {
  const role = account?.role ?? null;
  return NOT_A_PURCHASE.includes(role) || (role === 'current_account' && account?.type !== 'expense');
}

/** A line's base: the one it keeps, else its own amount. */
const baseOf = (line: ProposalLine): number => Math.abs(line.vatBase ?? signedAmt(line));

/**
 * The self-charged VAT pairs of the lines with one reverse-charge code and base: an input VAT line and a VAT due line
 * of that code and base, for the same amount the other way round, plus any remaining due-only lines (used in KOR and
 * exempt periods where input VAT is not deducted). The purchase lines with that code and base (`mains`) share them in
 * order, so a second such line never counts the first one's pair as its own.
 */
function reverseChargePairs(
  lines: readonly ProposalLine[],
  code: VatCode | null,
  base: number,
  accounts: ReadonlyMap<string, Pick<ReverseChargeAccount, 'type' | 'role'>>,
): { mains: number[]; pairs: { input: number; due: number }[]; dueOnly: number[] } {
  const accountOf = (l: ProposalLine) => accounts.get(l.accountCode);
  const roleOf = (l: ProposalLine) => accountOf(l)?.role ?? null;
  const vatOf = (l: ProposalLine) => l.vatCode === code && l.vatBase !== null && Math.abs(l.vatBase) === base;
  const at = (keep: (l: ProposalLine) => boolean) => lines.flatMap((l, i) => (keep(l) ? [i] : []));
  const mains = at((l) => !notAPurchase(accountOf(l)) && l.vatCode === code && baseOf(l) === base);
  const dues = at((l) => DUE_ROLES.includes(roleOf(l)) && vatOf(l));
  const pairs: { input: number; due: number }[] = [];
  for (const input of at((l) => roleOf(l) === 'vat_receivable' && vatOf(l))) {
    const amount = signedAmt(lines[input] as ProposalLine);
    const due = dues.findIndex((d) => signedAmt(lines[d] as ProposalLine) === -amount);
    if (amount === 0 || due < 0) continue;
    pairs.push({ input, due: dues[due] as number });
    dues.splice(due, 1);
  }
  return { mains, pairs, dueOnly: dues };
}

/**
 * The input VAT and VAT due lines that carry line `index`'s self-charged VAT under its reverse-charge code, when both
 * are there; null otherwise.
 */
export function reverseChargePair(
  lines: readonly ProposalLine[],
  index: number,
  accounts: readonly ReverseChargeAccount[],
): { input: number; due: number } | null {
  const target = lines[index];
  if (!target || !isReverseCharge(target.vatCode)) return null;
  const byCode = new Map(accounts.map((a) => [a.code, a]));
  const { mains, pairs } = reverseChargePairs(lines, target.vatCode, baseOf(target), byCode);
  return pairs[mains.indexOf(index)] ?? null;
}

/**
 * Companion lines carrying line `index`'s reverse-charge VAT: `[input, due]` for a standard pair, or `[costVat, due]` /
 * `[due]` for a KOR/exempt reverse-charge booking with no input VAT.
 */
export function reverseChargeRelatedLines(
  lines: readonly ProposalLine[],
  index: number,
  accounts: readonly ReverseChargeAccount[],
): number[] {
  const target = lines[index];
  if (!target || !isReverseCharge(target.vatCode)) return [];
  const byCode = new Map(accounts.map((a) => [a.code, a]));
  const { mains, pairs, dueOnly } = reverseChargePairs(lines, target.vatCode, baseOf(target), byCode);
  const slot = mains.indexOf(index);
  if (slot < 0) return [];
  const pair = pairs[slot];
  if (pair) return [pair.input, pair.due];
  const due = dueOnly[slot - pairs.length];
  if (due === undefined) return [];
  const dueAmt = signedAmt(lines[due] as ProposalLine);
  const costVat = lines.findIndex(
    (l, i) =>
      i !== index &&
      i !== due &&
      l.accountCode === target.accountCode &&
      l.vatCode === 'none' &&
      signedAmt(l) === -dueAmt,
  );
  return costVat >= 0 ? [costVat, due] : [due];
}

/**
 * Whether line `index` is a purchase, as `withReverseChargeVat` tells one: what reverse charge self-charges VAT on. Money
 * back from a purchase (a credit on the expense or asset, without a receivable) is one too, its VAT the other way round.
 */
function isPurchaseLine(
  lines: readonly ProposalLine[],
  index: number,
  accounts: readonly ReverseChargeAccount[],
): boolean {
  const target = lines[index];
  const account = accounts.find((a) => a.code === target?.accountCode);
  if (!target || !account || notAPurchase(account)) return false;
  const role = new Map(accounts.map((a) => [a.code, a.role]));
  const has = (r: AccountRole) => lines.some((l) => role.get(l.accountCode) === r);
  return (
    signedAmt(target) !== 0 &&
    (account.type === 'expense' ||
      ((account.type === 'asset' || account.role === 'suspense') && (has('payables') || !has('receivables'))))
  );
}

/**
 * Whether a foreign purchase's VAT pair (or due-only line) is in the purchase's currency at the purchase's own rate,
 * each line's amount in the books' currency being its foreign amount at that rate when the books' currency is known.
 */
function pairAtRateOf(
  purchase: ProposalLine,
  pair: readonly ProposalLine[],
  baseCurrency: string | null | undefined,
): boolean {
  const from = knownCurrencyExponent(purchase.sourceCurrency);
  const to = baseCurrency ? knownCurrencyExponent(baseCurrency) : null;
  return pair.every((l) => {
    if (l.sourceCurrency !== purchase.sourceCurrency || l.sourceAmount === null) return false;
    if (!sameFxRate(l.fxRate, purchase.fxRate)) return false;
    if (!baseCurrency) return true;
    if (from === null || to === null) return false;
    const signed = signedAmt(l);
    return (
      convertMinor(Math.sign(signed) * l.sourceAmount, purchase.fxRate as string, { from, to }) === signed
    );
  });
}

/**
 * The lines under reverse charge whose VAT doesn't fit: a purchase line without an input VAT and VAT due pair of its
 * code and base beside it (or, when `allowNoInputVat` is true in a KOR/exempt period, a VAT due line without input
 * VAT), with a pair that isn't its Dutch rate of that base (21% or 9% when it names no rate above 0%), at a foreign
 * rate, or with a base that is no longer its own amount; and VAT under a reverse-charge code that no purchase line
 * holds.
 */
export function reverseChargeMisfits(
  lines: readonly ProposalLine[],
  accounts: readonly ReverseChargeAccount[],
  baseCurrency?: string | null,
  options?: { allowNoInputVat?: boolean },
): number[] {
  const byCode = new Map(accounts.map((a) => [a.code, a]));
  const role = new Map(accounts.map((a) => [a.code, a.role]));
  const allowNoInputVat = options?.allowNoInputVat === true;
  const paired = new Set<number>();
  const misfits = lines.flatMap((line, index) => {
    if (!isReverseCharge(line.vatCode)) return [];
    const account = byCode.get(line.accountCode);
    if (!isPurchaseLine(lines, index, accounts) && !(account && isPurchaseBaseAccount(account))) return [];
    const { mains, pairs, dueOnly } = reverseChargePairs(lines, line.vatCode, baseOf(line), byCode);
    const slot = mains.indexOf(index);
    const pair = slot >= 0 ? (pairs[slot] ?? null) : null;
    const dueOnlyIdx =
      !pair && allowNoInputVat && slot >= pairs.length ? (dueOnly[slot - pairs.length] ?? null) : null;
    if (pair) paired.add(pair.input).add(pair.due);
    else if (dueOnlyIdx !== null) paired.add(dueOnlyIdx);
    const rates = dutchRate(line.vatRate) ? [line.vatRate] : positiveRate(line.vatRate) ? [] : ['21', '9'];
    const foreign = line.sourceCurrency !== null && line.sourceAmount !== null;
    const ownBase = foreign || line.vatBase === null || Math.abs(line.vatBase) === Math.abs(signedAmt(line));
    if (rates.length === 0 || !ownBase) return [index];
    const booked = Math.abs(signedAmt(line));
    const sign = Math.sign(signedAmt(line));
    const namesForeign = (l: ProposalLine) =>
      l.sourceCurrency !== null || l.sourceAmount !== null || l.fxRate !== null;
    if (dueOnlyIdx !== null) {
      const due = lines[dueOnlyIdx] as ProposalLine;
      const inSource = foreign && namesForeign(due);
      if (inSource && !pairAtRateOf(line, [due], baseCurrency)) return [index];
      const fits = rates.some((rate) =>
        inSource
          ? due.sourceAmount === percentOf(line.sourceAmount as number, rate) &&
            Math.sign(signedAmt(due)) === -sign
          : signedAmt(due) === -sign * percentOf(booked, rate),
      );
      return fits ? [] : [index];
    }
    if (!pair) return rates.some((rate) => percentOf(booked, rate) === 0) ? [] : [index];
    const input = lines[pair.input] as ProposalLine;
    const due = lines[pair.due] as ProposalLine;
    const inSource = foreign && (namesForeign(input) || namesForeign(due));
    if (inSource && !pairAtRateOf(line, [input, due], baseCurrency)) return [index];
    const fits = rates.some((rate) =>
      inSource
        ? input.sourceAmount === percentOf(line.sourceAmount as number, rate) &&
          due.sourceAmount === input.sourceAmount &&
          Math.sign(signedAmt(input)) === sign
        : signedAmt(input) === sign * percentOf(booked, rate),
    );
    return fits ? [] : [index];
  });
  const stray = lines.flatMap((l, i) =>
    isReverseCharge(l.vatCode) && VAT_ROLES.includes(role.get(l.accountCode) ?? null) && !paired.has(i)
      ? [i]
      : [],
  );
  return [...misfits, ...stray].sort((a, b) => a - b);
}

/**
 * A draft's lines once the owner gave line `index` a VAT code. Under reverse charge on a purchase the buyer owes the
 * VAT, booked as VAT due and input VAT at once (or, when `noInputVat` is true in a KOR/exempt period, as non-deductible
 * cost with code `none` plus VAT due). Any other code, or a sale, leaves the lines as they are.
 */
export function withReverseChargeVat(
  lines: readonly ProposalLine[],
  index: number,
  options: {
    accounts: readonly ReverseChargeAccount[];
    rate?: string | null;
    /** In a KOR/exempt period, book non-deductible VAT as cost + VAT due with no input VAT line. */
    noInputVat?: boolean;
  },
): { ok: true; lines: ProposalLine[] } | { ok: false; missing: ReverseChargeMissing[] } {
  const target = lines[index];
  const byCode = new Map(options.accounts.map((a) => [a.code, a]));
  const signed = target ? signedAmt(target) : 0;
  if (!target || !isReverseCharge(target.vatCode) || !isPurchaseLine(lines, index, options.accounts))
    return { ok: true, lines: [...lines] };
  const base = target.vatBase ?? signed;
  const { mains, pairs, dueOnly } = reverseChargePairs(lines, target.vatCode, Math.abs(base), byCode);
  const accounted = (l: ProposalLine, i: number) =>
    isReverseCharge(l.vatCode)
      ? reverseChargePairs(lines, l.vatCode, Math.abs(base), byCode).pairs.some((p) => p.input === i)
      : l.vatCode !== null &&
        lines.some(
          (m, j) =>
            j !== index &&
            !notAPurchase(byCode.get(m.accountCode)) &&
            m.vatCode === l.vatCode &&
            baseOf(m) === Math.abs(base),
        );
  const checked = lines.map((l, i) =>
    i !== index &&
    byCode.get(l.accountCode)?.role === 'vat_receivable' &&
    l.vatBase !== null &&
    Math.abs(l.vatBase) === Math.abs(base) &&
    l.vatCode !== 'none' &&
    l.vatCode !== 'review' &&
    !accounted(l, i)
      ? { ...l, vatCode: 'review' as const }
      : l,
  );
  const slot = mains.indexOf(index);
  if (slot >= 0 && (pairs[slot] || (options.noInputVat && dueOnly[slot - pairs.length] !== undefined)))
    return { ok: true, lines: checked };
  const rate = dutchRate(target.vatRate) ? target.vatRate : dutchRate(options.rate) ? options.rate : null;
  const input = options.accounts.find((a) => a.role === 'vat_receivable');
  const due =
    options.accounts.find((a) => a.role === 'vat_reverse_charge') ??
    options.accounts.find((a) => a.role === 'vat_payable');
  const missing: ReverseChargeMissing[] = [];
  if (!rate) missing.push('rate');
  if (!options.noInputVat && !input) missing.push('role:vat_receivable');
  if (!due) missing.push('role:vat_reverse_charge');
  if (!rate || (!options.noInputVat && !input) || !due) return { ok: false, missing };
  const sign = signed > 0 ? 1 : -1;
  const vat = percentOf(Math.abs(signed), rate);
  const shared = {
    description: target.description,
    vatCode: target.vatCode,
    vatRate: rate,
    vatBase: base,
    counterpartyId: target.counterpartyId,
    documentId: target.documentId,
  };
  const out = checked.map((l, i) => (i === index ? { ...l, vatRate: rate, vatBase: base } : l));
  if (vat === 0) return { ok: true, lines: out };
  const debitLine = options.noInputVat
    ? makeLine(target.accountCode, sign * vat, {
        description: target.description,
        vatCode: 'none',
        vatRate: null,
        vatBase: null,
        counterpartyId: target.counterpartyId,
        documentId: target.documentId,
      })
    : makeLine((input as Pick<ReverseChargeAccount, 'code'>).code, sign * vat, shared);
  out.splice(index + 1, 0, debitLine, makeLine(due.code, -sign * vat, shared));
  return { ok: true, lines: out };
}
