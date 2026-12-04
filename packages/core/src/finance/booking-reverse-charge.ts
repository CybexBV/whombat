/**
 * Self-charged (reverse-charge) VAT line pairing, misfit checks and editing helpers shared by booking drafting,
 * proposal checks and the web draft editor. Pure.
 */

import type { AccountRole, AccountType, ProposalLine, VatCode } from '../domain/finance.js';
import {
  convertMinor,
  isFxRate,
  knownCurrencyExponent,
  MoneyRangeError,
  percentOf,
  sameFxRate,
} from './money.js';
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
 * Whether the lines book reverse-charge VAT without input VAT: a VAT due line under a reverse-charge code and no input
 * VAT beside it. A draft of a purchase credit note follows how the invoice it credits was booked, so on a standard day
 * it still books no input VAT when that invoice had none; editing it keeps that way.
 */
export function booksReverseChargeWithoutInput(
  lines: readonly ProposalLine[],
  accounts: readonly ReverseChargeAccount[],
): boolean {
  const role = new Map(accounts.map((a) => [a.code, a.role]));
  const rc = lines.filter((l) => isReverseCharge(l.vatCode));
  return (
    rc.some((l) => DUE_ROLES.includes(role.get(l.accountCode) ?? null)) &&
    !rc.some((l) => role.get(l.accountCode) === 'vat_receivable')
  );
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
    const source = Math.sign(signed) * l.sourceAmount;
    return inRange(() => convertMinor(source, purchase.fxRate as string, { from, to })) === signed;
  });
}

/** A sum that may pass what a number holds exactly, or null when it does: a line like that fits nothing. */
export function inRange(sum: () => number): number | null {
  try {
    return sum();
  } catch (err) {
    if (err instanceof MoneyRangeError) return null;
    throw err;
  }
}

/**
 * The VAT a reverse-charge pair of a purchase kept in another currency carries, as `withReverseChargeVat` makes it: on
 * its foreign amount (`amount`), and that at the purchase's rate in the books' currency (`booked`). Null for a purchase
 * in the books' currency, or one whose currencies' decimals aren't known: its VAT is on what it books.
 */
function foreignReverseChargeVat(
  line: ProposalLine,
  rate: string,
  baseCurrency: string | null | undefined,
): { amount: number; booked: number } | null {
  const from = knownCurrencyExponent(line.sourceCurrency);
  const to = baseCurrency ? knownCurrencyExponent(baseCurrency) : null;
  if (line.sourceAmount === null || line.fxRate === null || line.fxSource === null) return null;
  if (line.sourceCurrency === baseCurrency || from === null || to === null) return null;
  // A rate that isn't one (zero, say), or amounts past what a number holds: `fxMisfits` says the line doesn't fit.
  if (!isFxRate(line.fxRate) || line.sourceAmount < 0) return null;
  const sourceAmount = line.sourceAmount;
  const fxRate = line.fxRate;
  const amount = inRange(() => percentOf(sourceAmount, rate));
  const booked = amount === null ? null : inRange(() => convertMinor(amount, fxRate, { from, to }));
  return amount === null || booked === null ? null : { amount, booked: Math.abs(booked) };
}

/**
 * The lines under reverse charge whose VAT doesn't fit: a purchase line without an input VAT and VAT due pair of its
 * code and base beside it (or, when `allowNoInputVat` is true in a KOR/exempt period, a VAT due line without input
 * VAT), with a pair that isn't its Dutch rate of that base (21% or 9% when it names no rate above 0%), at a foreign
 * rate, or with a base that is no longer its own amount (a changed amount whose VAT stayed behind); and VAT under a
 * reverse-charge code that no purchase line's pair holds (the supplier's VAT, or a pair left behind). Posting one would
 * put the purchase in the return with the VAT of another amount, or none, or deduct VAT the buyer can't.
 *
 * A purchase kept in another currency is checked in that currency when its pair names its amount there too, so a
 * conversion's cent never counts against it. Such a pair is in the purchase's currency at the purchase's own rate, and
 * its amount in the books' currency (`baseCurrency`, when given) is that foreign amount at that rate: the return counts
 * the books' amounts, and a pair at another rate would put other VAT in it than the purchase's. A pair kept in the
 * books' currency alone is checked there, against the purchase's amount in the books.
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
    // Every line the return counts as a purchase's base under this code is checked, whichever side it is on (an asset
    // credited in a sale too): one the drafts don't pair has no pair, so it waits for the owner.
    const account = byCode.get(line.accountCode);
    if (!isPurchaseLine(lines, index, accounts) && !(account && isPurchaseBaseAccount(account))) return [];
    const { mains, pairs, dueOnly } = reverseChargePairs(lines, line.vatCode, baseOf(line), byCode);
    const slot = mains.indexOf(index);
    const pair = slot >= 0 ? (pairs[slot] ?? null) : null;
    const dueOnlyIdx =
      !pair && allowNoInputVat && slot >= pairs.length ? (dueOnly[slot - pairs.length] ?? null) : null;
    if (pair) paired.add(pair.input).add(pair.due);
    else if (dueOnlyIdx !== null) paired.add(dueOnlyIdx);
    // The line's own rate when it names a Dutch one; a line that names none above 0% (an EU invoice shows 0%) may
    // carry either Dutch rate; a foreign rate is none the buyer charges.
    const rates = dutchRate(line.vatRate) ? [line.vatRate] : positiveRate(line.vatRate) ? [] : ['21', '9'];
    const foreign = line.sourceCurrency !== null && line.sourceAmount !== null;
    const ownBase = foreign || line.vatBase === null || Math.abs(line.vatBase) === Math.abs(signedAmt(line));
    if (rates.length === 0 || !ownBase) return [index];
    // The amount the purchase books, which the return counts as its base: a pair kept in the books' currency is VAT
    // on that, never on a base the lines name (a foreign purchase's named base isn't held to its euros).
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
    // A purchase so small its VAT rounds to nothing has no pair to carry it. Kept in another currency, its VAT is reckoned
    // as its pair would be made: on the foreign amount, at its rate.
    const vatOf = (rate: string) =>
      foreignReverseChargeVat(line, rate, baseCurrency)?.booked ?? percentOf(booked, rate);
    if (!pair) return rates.some((rate) => vatOf(rate) === 0) ? [] : [index];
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
 * VAT, booked as VAT due and as input VAT at once, as `buildInvoiceProposal` books it: without those two lines the
 * return would show the purchase and no VAT. When `noInputVat` is true (a KOR or exempt day, or a credit note on a
 * purchase booked that way) the buyer deducts nothing, so the VAT is cost with code `none` plus VAT due. Unless such
 * lines of the same code and base are beside it already (`reverseChargePair`), they are added at the line's own rate
 * when it is a Dutch one, or `rate` when it isn't (an invoice under reverse charge shows 0%, or the supplier's own
 * country's rate). Input VAT of the same base outside such a pair is VAT the supplier charged, which the buyer can't
 * deduct under reverse charge: it goes to `review` for the owner. Any other code, or a sale, leaves the lines as they
 * are.
 *
 * A purchase is a line on an expense account, or on an asset or the suspense account in a booking with a payable, or,
 * without a receivable or payable, money that goes out to it (a debit). A sale parked on suspense has its receivable.
 *
 * A purchase kept in another currency gets its pair in that currency, as drafting books it: the VAT on its foreign
 * amount, at its rate, given the books' currency (`baseCurrency`). Then a rate changed later converts the pair with it.
 */
export function withReverseChargeVat(
  lines: readonly ProposalLine[],
  index: number,
  options: {
    accounts: readonly ReverseChargeAccount[];
    rate?: string | null;
    /** In a KOR/exempt period, book non-deductible VAT as cost + VAT due with no input VAT line. */
    noInputVat?: boolean;
    baseCurrency?: string | null;
  },
): { ok: true; lines: ProposalLine[] } | { ok: false; missing: ReverseChargeMissing[] } {
  const target = lines[index];
  const byCode = new Map(options.accounts.map((a) => [a.code, a]));
  const signed = target ? signedAmt(target) : 0;
  if (!target || !isReverseCharge(target.vatCode) || !isPurchaseLine(lines, index, options.accounts))
    return { ok: true, lines: [...lines] };
  const base = target.vatBase ?? signed;
  const { mains, pairs, dueOnly } = reverseChargePairs(lines, target.vatCode, Math.abs(base), byCode);
  // Input VAT of this base belongs to a pair of its own code, or to another purchase line of its (domestic) code;
  // anything else is VAT the supplier charged.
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
  // A credit note's line is a credit, and so its VAT goes the other way round. The VAT is on what the line books, as
  // `reverseChargeMisfits` checks it: a foreign line's named base may differ from its euros.
  const sign = signed > 0 ? 1 : -1;
  const foreign = foreignReverseChargeVat(target, rate, options.baseCurrency);
  const vat = foreign ? foreign.booked : percentOf(Math.abs(signed), rate);
  // Kept in another currency, both lines carry the VAT's foreign amount at the purchase's rate, as drafting books them.
  const inCurrency = foreign
    ? {
        sourceCurrency: target.sourceCurrency,
        sourceAmount: foreign.amount,
        fxRate: target.fxRate,
        fxSource: target.fxSource,
      }
    : {};
  const shared = {
    description: target.description,
    vatCode: target.vatCode,
    vatRate: rate,
    vatBase: base,
    counterpartyId: target.counterpartyId,
    documentId: target.documentId,
    ...inCurrency,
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
        ...inCurrency,
      })
    : makeLine((input as Pick<ReverseChargeAccount, 'code'>).code, sign * vat, shared);
  out.splice(index + 1, 0, debitLine, makeLine(due.code, -sign * vat, shared));
  return { ok: true, lines: out };
}
