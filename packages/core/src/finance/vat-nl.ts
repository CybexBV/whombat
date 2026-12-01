/**
 * The Dutch VAT return (aangifte omzetbelasting) from booked lines. Which boxes (rubrics) a line counts in follows
 * from its VAT code and whether it is a sale or a purchase; `VAT_NL_MATRIX` is that coverage as data, one entry per
 * code and side. A line Whombat can't place (the `review` code, no code, VAT where its code says there is none) is
 * listed for the owner and never guessed: the return isn't complete while any stay.
 *
 * Figures are counted in cents and shown in whole euros the way the return takes them: turnover and VAT due rounded
 * down, input VAT rounded up, both in the filer's favour. The accountant's own return is compared beside it, so a
 * different rounding shows up as a difference to explain.
 */

import type { AccountRole, AccountType, VatCode, VatRubric, VatRubricRow } from '../domain/finance.js';
import { addMinor, sumMinor, wholeUnits } from './money.js';

export type VatSide = 'sale' | 'purchase';

/** Where one code on one side counts. */
export interface VatTreatment {
  /** The rubric its base (turnover) counts in, if any. */
  base: VatRubric | null;
  /** The rubric its VAT due counts in, if any. For reverse charge this is VAT the buyer owes in place of the seller. */
  vatDue: VatRubric | null;
  /** Whether the VAT on it is input VAT (5b). */
  inputVat: boolean;
  /** Whether Whombat leaves it to the owner. */
  review: boolean;
}

const none: VatTreatment = { base: null, vatDue: null, inputVat: false, review: false };
const review: VatTreatment = { base: null, vatDue: null, inputVat: false, review: true };

/**
 * Every VAT code on each side. Where the Dutch rule depends on facts Whombat doesn't have, the entry is `review`
 * and its comment says why.
 */
export const VAT_NL_MATRIX: Readonly<Record<VatCode, Readonly<Record<VatSide, VatTreatment>>>> = {
  // 21%: turnover and VAT in 1a; on a purchase only the VAT counts, as input VAT.
  nl_high: {
    sale: { base: '1a', vatDue: '1a', inputVat: false, review: false },
    purchase: { base: null, vatDue: null, inputVat: true, review: false },
  },
  // 9%: 1b.
  nl_low: {
    sale: { base: '1b', vatDue: '1b', inputVat: false, review: false },
    purchase: { base: null, vatDue: null, inputVat: true, review: false },
  },
  // Any other Dutch rate above 0%: 1c.
  nl_other: {
    sale: { base: '1c', vatDue: '1c', inputVat: false, review: false },
    purchase: { base: null, vatDue: null, inputVat: true, review: false },
  },
  // 0%: the turnover goes in 1e; a purchase at 0% has nothing to report.
  nl_zero: {
    sale: { base: '1e', vatDue: null, inputVat: false, review: false },
    purchase: none,
  },
  // Exempt supplies are not reported on the return, and an exempt purchase carries no VAT to deduct.
  nl_exempt: { sale: none, purchase: none },
  // Domestic reverse charge: the seller reports the turnover in 1e ("not taxed with you"); the buyer reports base and
  // VAT in 2a and deducts the same VAT as input VAT.
  nl_reverse_charge: {
    sale: { base: '1e', vatDue: null, inputVat: false, review: false },
    purchase: { base: '2a', vatDue: '2a', inputVat: true, review: false },
  },
  // Private use is a correction on the sales side (1d). On a purchase it means nothing Whombat can place.
  nl_private_use: {
    sale: { base: '1d', vatDue: '1d', inputVat: false, review: false },
    purchase: review,
  },
  // Goods to and from other EU countries: supplies in 3b, acquisitions in 4b with the VAT due deducted again.
  eu_goods: {
    sale: { base: '3b', vatDue: null, inputVat: false, review: false },
    purchase: { base: '4b', vatDue: '4b', inputVat: true, review: false },
  },
  // Services to and from other EU businesses: the same rubrics as goods.
  eu_services: {
    sale: { base: '3b', vatDue: null, inputVat: false, review: false },
    purchase: { base: '4b', vatDue: '4b', inputVat: true, review: false },
  },
  // Export of goods outside the EU: 3a. Import: 4a with the VAT due deducted again, which assumes the import VAT is
  // shifted to the return (an article 23 licence); import VAT paid at customs is booked by hand as input VAT.
  non_eu_goods: {
    sale: { base: '3a', vatDue: null, inputVat: false, review: false },
    purchase: { base: '4a', vatDue: '4a', inputVat: true, review: false },
  },
  // Services from outside the EU: 4a, deducted again. Services to customers outside the EU: whether and where they
  // are reported depends on the kind of service and customer, so the owner decides.
  non_eu_services: {
    sale: review,
    purchase: { base: '4a', vatDue: '4a', inputVat: true, review: false },
  },
  // Outside VAT (wages, transfers, bank costs): no rubric.
  none: { sale: none, purchase: none },
  review: { sale: review, purchase: review },
};

/** Where a code counts on a side; a missing code is left to the owner. */
export function vatTreatment(code: VatCode | null | undefined, side: VatSide): VatTreatment {
  return code ? VAT_NL_MATRIX[code][side] : review;
}

/** The codes whose VAT the buyer owes in place of the seller, booked as VAT due and input VAT at once. */
export const REVERSE_CHARGE_CODES: readonly VatCode[] = [
  'nl_reverse_charge',
  'eu_goods',
  'eu_services',
  'non_eu_goods',
  'non_eu_services',
];

export function isReverseCharge(code: VatCode | null | undefined): boolean {
  return !!code && REVERSE_CHARGE_CODES.includes(code);
}

/** The rubric a code's VAT due counts in, whichever side booked it (the codes never share one between sides). */
export function vatDueRubric(code: VatCode | null | undefined): { rubric: VatRubric; side: VatSide } | null {
  if (!code) return null;
  for (const side of ['sale', 'purchase'] as const) {
    const rubric = VAT_NL_MATRIX[code][side].vatDue;
    if (rubric) return { rubric, side };
  }
  return null;
}

/** EU member states by ISO code (Greece as `GR`; its VAT ids start with `EL`). */
export const EU_COUNTRIES: ReadonlySet<string> = new Set([
  'AT',
  'BE',
  'BG',
  'CY',
  'CZ',
  'DE',
  'DK',
  'EE',
  'ES',
  'FI',
  'FR',
  'GR',
  'HR',
  'HU',
  'IE',
  'IT',
  'LT',
  'LU',
  'LV',
  'MT',
  'NL',
  'PL',
  'PT',
  'RO',
  'SE',
  'SI',
  'SK',
]);

export function isEuCountry(country: string | null | undefined): boolean {
  if (!country) return false;
  const c = country.toUpperCase();
  return EU_COUNTRIES.has(c === 'EL' ? 'GR' : c);
}

/** The country a VAT id is from: its prefix (Greece's `EL` as `GR`), Dutch for a bare Dutch number; null otherwise. */
export function vatIdCountry(vatId: string | null | undefined): string | null {
  const id = vatId?.replace(/[\s.]/g, '').toUpperCase();
  if (!id) return null;
  if (/^\d{9}B\d{2}$/.test(id)) return 'NL';
  const prefix = id.slice(0, 2);
  if (!/^[A-Z]{2}$/.test(prefix)) return null;
  return prefix === 'EL' ? 'GR' : prefix;
}

/**
 * The country a party is from as far as what is known of it says: its VAT id first, since that says whose VAT it
 * charges (a Belgian business can have a Dutch postal address), then the country of its address; null when neither
 * says.
 */
export function partyCountry(party: { vatId?: string | null; country?: string | null }): string | null {
  const byId = vatIdCountry(party.vatId);
  if (byId) return byId;
  const country = party.country?.toUpperCase() ?? null;
  if (!country || !/^[A-Z]{2}$/.test(country)) return null;
  return country === 'EL' ? 'GR' : country;
}

/** The Dutch rate a code stands for, where it stands for one. */
export function dutchRateCode(rate: string | null | undefined): VatCode | null {
  if (rate === null || rate === undefined) return null;
  const n = Number(rate);
  if (!Number.isFinite(n)) return null;
  if (n === 21) return 'nl_high';
  if (n === 9) return 'nl_low';
  return null;
}

// ---------------------------------------------------------------------------------------------------------------
// The return
// ---------------------------------------------------------------------------------------------------------------

/** One amount that counts towards the return. */
export interface VatReturnItem<Ref = string | null> {
  /** What the owner opens when this item needs a look (a line id, a document). */
  ref: Ref;
  vatCode: VatCode | null;
  side: VatSide;
  /** What the amount is: the base (turnover), VAT due on it, or input VAT. */
  part: 'base' | 'vat_due' | 'input_vat';
  /** Signed: positive as on an invoice, negative for a credit note. */
  amount: number;
  /** Set when the line can't count anywhere as it stands (`vatLineMisfits`): it is listed for this reason only. */
  review?: VatReviewReason;
}

export type VatReviewReason = 'review_code' | 'no_code' | 'unexpected_vat' | 'estimate';

export interface VatReturn<Ref = string | null> {
  /** Every rubric in the order of the return. */
  rubrics: VatRubricRow[];
  toReview: { ref: Ref; reason: VatReviewReason }[];
}

export const VAT_RUBRICS_IN_ORDER: readonly VatRubric[] = [
  '1a',
  '1b',
  '1c',
  '1d',
  '1e',
  '2a',
  '3a',
  '3b',
  '3c',
  '4a',
  '4b',
  '5a',
  '5b',
  '5c',
  '5d',
  '5e',
  '5f',
  '5g',
];

export type VatRubricCoverage = NonNullable<VatRubricRow['coverage']>;

/**
 * How much of each rubric the books fill, written from the matrix above: `computed` when every case of the rubric
 * comes from a code Whombat books; `partial` when only the common cases do and the rest arrives as lines to review
 * (1d only from lines the owner books as private use; 3a goods only, services outside the EU are reviewed; 4a assumes
 * import VAT is shifted to the return); `not_covered` when no code fills it (3c, distance and installation sales) or
 * the owner fills it on the return itself (5d–5f).
 */
export const VAT_NL_RUBRIC_COVERAGE: Readonly<Record<VatRubric, VatRubricCoverage>> = {
  '1a': 'computed',
  '1b': 'computed',
  '1c': 'computed',
  '1d': 'partial',
  '1e': 'computed',
  '2a': 'computed',
  '3a': 'partial',
  '3b': 'computed',
  '3c': 'not_covered',
  '4a': 'partial',
  '4b': 'computed',
  '5a': 'computed',
  '5b': 'computed',
  '5c': 'computed',
  '5d': 'not_covered',
  '5e': 'not_covered',
  '5f': 'not_covered',
  '5g': 'computed',
};

/** Rubrics that have a base column; those with a VAT column too are the ones VAT is due in. */
const BASE_ONLY: ReadonlySet<VatRubric> = new Set(['1e', '3a', '3b', '3c']);
const WITH_BOTH: ReadonlySet<VatRubric> = new Set(['1a', '1b', '1c', '1d', '2a', '4a', '4b']);

/**
 * One document-level VAT amount (a base and its VAT, as an invoice's VAT breakdown has them) as the items the return
 * counts: the base where the code reports it, the VAT as VAT due and/or input VAT.
 */
export function vatItemsFromAmount<Ref>(input: {
  ref: Ref;
  vatCode: VatCode | null;
  side: VatSide;
  base: number;
  vat: number;
}): VatReturnItem<Ref>[] {
  const { ref, vatCode, side, base, vat } = input;
  const items: VatReturnItem<Ref>[] = [{ ref, vatCode, side, part: 'base', amount: base }];
  const treatment = vatTreatment(vatCode, side);
  if (treatment.vatDue || (vat !== 0 && !treatment.inputVat)) {
    items.push({ ref, vatCode, side, part: 'vat_due', amount: vat });
  }
  if (treatment.inputVat) items.push({ ref, vatCode, side, part: 'input_vat', amount: vat });
  return items;
}

/** What the return needs to know of a ledger line's account. */
export interface VatAccountFacts {
  type: AccountType;
  role: AccountRole | null;
}

const VAT_ACCOUNT_ROLES: ReadonlySet<AccountRole> = new Set([
  'vat_receivable',
  'vat_payable',
  'vat_reverse_charge',
]);

/**
 * Whether the return counts a line with a VAT code on this account as a purchase's base: an expense or asset account
 * that isn't a VAT account or the bank, debit or credit alike (money back lowers the base). Posting holds a line under
 * reverse charge to this same rule (`reverseChargeMisfits`), so whatever moves 2a, 4a or 4b carries its own VAT.
 */
export function isPurchaseBaseAccount(account: VatAccountFacts): boolean {
  return (
    (account.type === 'expense' || account.type === 'asset') &&
    account.role !== 'bank' &&
    !(account.role && VAT_ACCOUNT_ROLES.has(account.role))
  );
}

/**
 * A booked line as the item the return counts, by the account it is on: input VAT on the VAT receivable account,
 * VAT due on the VAT payable and reverse-charge accounts, the base on a revenue (sale) or expense or asset (purchase)
 * line with a VAT code. Other lines (receivables, payables, bank) count nowhere: null. Money in the bank is never
 * turnover or a purchase, whatever type the chart gives its account. A line on a VAT account marked `none` moves VAT a
 * return already counted (paying or settling a quarter, a transfer between the VAT accounts), so it counts nowhere
 * either: the next return would otherwise count that VAT a second time.
 */
export function vatItemFromLedgerLine<Ref>(
  line: { ref: Ref; vatCode: VatCode | null; debit: number; credit: number },
  account: VatAccountFacts,
): VatReturnItem<Ref> | null {
  const { ref, vatCode } = line;
  if (account.role === 'bank') return null;
  if (vatCode === 'none' && account.role && VAT_ACCOUNT_ROLES.has(account.role)) return null;
  if (account.role === 'vat_receivable') {
    return { ref, vatCode, side: 'purchase', part: 'input_vat', amount: line.debit - line.credit };
  }
  if (account.role === 'vat_payable' || account.role === 'vat_reverse_charge') {
    const due = vatDueRubric(vatCode);
    const side: VatSide = due?.side ?? (account.role === 'vat_reverse_charge' ? 'purchase' : 'sale');
    return { ref, vatCode, side, part: 'vat_due', amount: line.credit - line.debit };
  }
  // Turnover always has a VAT treatment, so a revenue line without a code is listed; an expense without one (a
  // depreciation, a wage) simply has no VAT.
  if (account.type === 'revenue')
    return { ref, vatCode, side: 'sale', part: 'base', amount: line.credit - line.debit };
  if (vatCode && isPurchaseBaseAccount(account)) {
    return { ref, vatCode, side: 'purchase', part: 'base', amount: line.debit - line.credit };
  }
  return null;
}

/**
 * The lines of one entry whose VAT code doesn't fit where they stand, so neither posting nor the return may count them
 * as they are. Posting holds them back as VAT to review; the return lists them for review and counts them nowhere.
 *
 * - A VAT code (other than `none` or `review`) belongs on a VAT account, on revenue (a sale's base) or on an expense or
 *   an asset of its own (a purchase's base), the suspense account too when the owner keeps a purchase there on purpose.
 *   On the bank (whatever its type), a receivable or payable, the current account, a liability or equity, it would put
 *   a payment or a debt into the return as a purchase. The bank is every account a bank account books on: the caller
 *   gives those the `bank` role.
 * - VAT due on a sale at a Dutch rate (21%, 9%, another) needs the turnover it is due on in the same entry: a revenue
 *   line with that code. Without it the return would show VAT due on no turnover. Private use (1d) is a correction
 *   booked without turnover, and reverse charge is checked by its own pairs (`reverseChargeMisfits`).
 */
export function vatLineMisfits<Line extends { vatCode: VatCode | null; debit: number; credit: number }>(
  lines: readonly Line[],
  accountOf: (line: Line) => VatAccountFacts | null | undefined,
): number[] {
  const coded = (code: VatCode | null): code is VatCode => !!code && code !== 'none' && code !== 'review';
  const turnover = new Set(
    lines.flatMap((l) => (coded(l.vatCode) && accountOf(l)?.type === 'revenue' ? [l.vatCode] : [])),
  );
  return lines.flatMap((line, index) => {
    const account = accountOf(line);
    if (!account || !coded(line.vatCode)) return [];
    if (account.role && VAT_ACCOUNT_ROLES.has(account.role)) {
      const due = account.role !== 'vat_receivable' ? vatDueRubric(line.vatCode) : null;
      const saleDue = due?.side === 'sale' && line.vatCode !== 'nl_private_use';
      return saleDue && line.debit !== line.credit && !turnover.has(line.vatCode) ? [index] : [];
    }
    // The bank is never a sale or a purchase, whatever type the chart gives it.
    if (account.role === 'bank') return [index];
    // Suspense is whatever type the chart gives it; a code there is a choice the owner may make on purpose.
    if (account.type === 'revenue' || account.type === 'expense' || account.role === 'suspense') return [];
    return account.type === 'asset' && account.role === null ? [] : [index];
  });
}

/**
 * The return from its items. `given` carries rubrics 5d–5f when the owner fills them (they stay empty otherwise).
 * 5g is 5c less 5d; when an estimate (5e, 5f) is given, how it enters the total is left to the owner, so 5g stays
 * empty and the return lists it for review.
 */
export function vatReturn<Ref>(
  items: readonly VatReturnItem<Ref>[],
  given: Partial<Record<'5d' | '5e' | '5f', number>> = {},
): VatReturn<Ref> {
  const base = new Map<VatRubric, number[]>();
  const vat = new Map<VatRubric, number[]>();
  // Lines are told apart by their ref (one invoice amount gives a base and a VAT item); items without one each count.
  const keyOf = (item: VatReturnItem<Ref>, index: number): unknown =>
    item.ref === null || item.ref === undefined ? `#${index}` : item.ref;
  const counted = new Map<VatRubric, Set<unknown>>();
  const vatCounted = new Set<unknown>();
  const toReview: VatReturn<Ref>['toReview'] = [];
  const reviewed = new Set<unknown>();
  const add = (map: Map<VatRubric, number[]>, rubric: VatRubric, amount: number, index: number) => {
    const key = keyOf(items[index] as VatReturnItem<Ref>, index);
    const list = map.get(rubric);
    if (list) list.push(amount);
    else map.set(rubric, [amount]);
    counted.set(rubric, (counted.get(rubric) ?? new Set()).add(key));
    if (map === vat && rubric !== '5b') vatCounted.add(key);
  };
  // One entry per line, even when its base and its VAT both need a look.
  const flag = (item: VatReturnItem<Ref>, reason: VatReviewReason, index: number) => {
    const key = keyOf(item, index);
    if (reviewed.has(key)) return;
    reviewed.add(key);
    toReview.push({ ref: item.ref, reason });
  };

  items.forEach((item, index) => {
    if (item.review) {
      flag(item, item.review, index);
      return;
    }
    // Input VAT on the input VAT account is input VAT, whatever code it was given, unless it says to look.
    if (item.part === 'input_vat' && item.vatCode === null) {
      add(vat, '5b', item.amount, index);
      return;
    }
    if (!item.vatCode || item.vatCode === 'review') {
      if (item.amount !== 0 || item.part === 'base')
        flag(item, item.vatCode ? 'review_code' : 'no_code', index);
      return;
    }
    const treatment = vatTreatment(item.vatCode, item.side);
    if (treatment.review) {
      flag(item, 'review_code', index);
      return;
    }
    if (item.part === 'base') {
      if (treatment.base) add(base, treatment.base, item.amount, index);
    } else if (item.part === 'vat_due') {
      if (treatment.vatDue) add(vat, treatment.vatDue, item.amount, index);
      else if (item.amount !== 0) flag(item, 'unexpected_vat', index);
    } else if (treatment.inputVat) add(vat, '5b', item.amount, index);
    else if (item.amount !== 0) flag(item, 'unexpected_vat', index);
  });

  const total = (map: Map<VatRubric, number[]>, rubric: VatRubric) => sumMinor(map.get(rubric) ?? []);
  const rows = new Map<VatRubric, VatRubricRow>();
  for (const rubric of VAT_RUBRICS_IN_ORDER) {
    if (!rubric.startsWith('5')) {
      const b = total(base, rubric);
      const v = WITH_BOTH.has(rubric) ? total(vat, rubric) : null;
      rows.set(rubric, {
        rubric,
        base: b,
        vat: v,
        baseWhole: wholeUnits(b, 'down'),
        vatWhole: v === null ? null : wholeUnits(v, 'down'),
        lineCount: counted.get(rubric)?.size ?? 0,
      });
    }
  }
  const dueRubrics = VAT_RUBRICS_IN_ORDER.filter((r) => WITH_BOTH.has(r));
  const due = sumMinor(dueRubrics.map((r) => rows.get(r)?.vat ?? 0));
  const dueWhole = sumMinor(dueRubrics.map((r) => rows.get(r)?.vatWhole ?? 0));
  const input = total(vat, '5b');
  const inputWhole = wholeUnits(input, 'up');
  const vatOnly = (
    rubric: VatRubric,
    cents: number | null,
    whole: number | null,
    lineCount = 0,
  ): VatRubricRow => ({
    rubric,
    base: null,
    vat: cents,
    baseWhole: null,
    vatWhole: whole,
    lineCount,
  });
  rows.set('5a', vatOnly('5a', due, dueWhole, vatCounted.size));
  rows.set('5b', vatOnly('5b', input, inputWhole, counted.get('5b')?.size ?? 0));
  // Exact or refused (`MoneyRangeError`), like every sum above: never rounded past what a number holds to the cent.
  const subtotal = addMinor(due, -input);
  const subtotalWhole = addMinor(dueWhole, -inputWhole);
  rows.set('5c', vatOnly('5c', subtotal, subtotalWhole));
  // 5d lowers what is owed, so it rounds up; the estimates round down like the VAT due they stand for.
  for (const rubric of ['5d', '5e', '5f'] as const) {
    const value = given[rubric];
    const whole = value === undefined ? null : wholeUnits(value, rubric === '5d' ? 'up' : 'down');
    rows.set(rubric, vatOnly(rubric, value ?? null, whole));
  }
  const reduction = given['5d'];
  if (given['5e'] !== undefined || given['5f'] !== undefined) {
    rows.set('5g', vatOnly('5g', null, null));
    toReview.push({ ref: null as Ref, reason: 'estimate' });
  } else {
    rows.set(
      '5g',
      vatOnly(
        '5g',
        addMinor(subtotal, -(reduction ?? 0)),
        addMinor(subtotalWhole, -(reduction === undefined ? 0 : wholeUnits(reduction, 'up'))),
      ),
    );
  }
  return {
    rubrics: VAT_RUBRICS_IN_ORDER.map((rubric) => ({
      ...(rows.get(rubric) as VatRubricRow),
      coverage: VAT_NL_RUBRIC_COVERAGE[rubric],
    })),
    toReview,
  };
}

/** Whether a rubric has a base column (`1a`–`4b`), and whether it has a VAT column (`1a`–`1d`, `2a`, `4a`, `4b`, `5*`). */
export function rubricColumns(rubric: VatRubric): { base: boolean; vat: boolean } {
  if (rubric.startsWith('5')) return { base: false, vat: true };
  return { base: true, vat: !BASE_ONLY.has(rubric) };
}
