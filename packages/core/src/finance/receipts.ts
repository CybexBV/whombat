/**
 * Receipts the owner types, and the question an open receipt or invoice asks when the bank shows no payment (stage 1c,
 * docs/decisions/finance.md “Receipts with their payment, and own money”). Pure: the server, the web form and the
 * tests share it.
 *
 * Dutch tax facts, read on belastingdienst.nl on 2026-12-03:
 * - a simplified invoice (a till receipt) is enough up to €100 including VAT when it shows the date, the seller's name
 *   and address, what was supplied and the VAT or what it can be worked out from (…/factuureisen/aangepaste_regels_
 *   facturen/vereenvoudigde_factuur); over €100 a full invoice is needed, fuel paid traceably and public-transport or
 *   taxi tickets being the exceptions (…/bijzondere_situaties/bijzondere_facturen);
 * - VAT on food and drink in a restaurant, café or hotel is never deductible (…/welke_btw_mag_u_niet_aftrekken,
 *   …/bijzondere_situaties/uitgaven_in_de_horeca);
 * - gifts, business gifts and staff provisions: no deduction once they pass €227 excluding VAT per person per year
 *   (…/drempelbedrag_personeelsvoorzieningen_giften_en_relatiegeschenken), which only the accountant can judge;
 * - a hotel room is taxed at 21% from 1 January 2026, 9% before; breakfast sold apart stays at 9% (berichten/nieuws/
 *   btw-logies);
 * - foreign VAT is not deducted in the Dutch return (…/btw_aftrekken_als_u_zakendoet_met_het_buitenland), and under the
 *   KOR no VAT is deducted at all (…/kleineondernemersregeling).
 */
import type {
  FinanceDate,
  FinanceReceiptTyped,
  InvoiceFields,
  InvoiceVatAmount,
  ReceiptBought,
  ReceiptCheck,
  ReceiptRate,
  VatFiling,
  VatSchemePeriod,
} from '../domain/finance.js';
import { DOCUMENT_FIT_BEFORE_DAYS } from './answers.js';
import { evidencedCountry } from './booking.js';
import { addDays, addMonths, daysInMonth } from './periods.js';
import { vatFilingForScheme, vatSchemeOn } from './vat-scheme.js';

/** The most a simplified invoice may come to, VAT included, for its VAT to be deductible (€100). */
export const RECEIPT_SIMPLE_MAX = 10_000;

/** The day hotel rooms moved from 9% to 21% VAT. */
export const HOTEL_ROOM_HIGH_FROM: FinanceDate = '2026-01-01';

/** The chart template's account each choice of *What was bought* books on (`other`: the shop's learned account). */
export const RECEIPT_ACCOUNTS = {
  fuel: { code: '4310', name: 'Brandstof' },
  food_drink: { code: '4410', name: 'Representatiekosten' },
  hotel: { code: '4400', name: 'Reis- en verblijfkosten' },
  travel: { code: '4400', name: 'Reis- en verblijfkosten' },
  gift_relation: { code: '4420', name: 'Relatiegeschenken' },
  gift_staff: { code: '4030', name: 'Overige personeelskosten' },
  office: { code: '4200', name: 'Kantoorbenodigdheden' },
} as const satisfies Record<string, { code: string; name: string }>;

/** The template account a typed receipt books on, or null for *Other* (the shop's own account decides). */
export function receiptAccount(
  typed: Pick<FinanceReceiptTyped, 'bought' | 'giftFor'>,
): { code: string; name: string } | null {
  const key = receiptAccountKey(typed.bought, typed.giftFor);
  return key ? RECEIPT_ACCOUNTS[key] : null;
}

function receiptAccountKey(
  bought: ReceiptBought,
  giftFor: FinanceReceiptTyped['giftFor'],
): keyof typeof RECEIPT_ACCOUNTS | null {
  if (bought === 'other') return null;
  if (bought === 'gift') return giftFor === 'staff' ? 'gift_staff' : 'gift_relation';
  return bought;
}

/** The rate the form starts at for a hotel room on `date` when only a rate is printed. */
export function hotelRoomRate(date: FinanceDate): ReceiptRate {
  return date >= HOTEL_ROOM_HIGH_FROM ? '21' : '9';
}

/** One VAT part of a receipt: a printed rate with its base and VAT, or a part without VAT (`rate` null). */
export interface ReceiptPart {
  rate: ReceiptRate | null;
  base: number;
  vat: number;
}

export type ReceiptPartsResult =
  | { ok: true; parts: ReceiptPart[] }
  /**
   * `vat_over_total`: the VAT is more than the total allows; `food_over_total`: a hotel's food is more than its bill;
   * `food_needed`: a hotel bill whose food and drink wasn't said (zero when there was none); `hotel_one_rate`: a hotel
   * bill with a second VAT rate (its other rate is the meals', which go in its food and drink).
   */
  | { ok: false; reason: 'vat_over_total' | 'food_over_total' | 'food_needed' | 'hotel_one_rate' };

/** `a ÷ b` rounded half up, for non-negative integers. */
function divHalfUp(a: number, b: number): number {
  return Math.floor((2 * a + b) / (2 * b));
}

/**
 * What a receipt prints, split per rate (see the decisions): per rate the VAT typed, its base worked out from it; or
 * only a rate, its VAT worked out from the total; or none. A hotel's food is a part of its own without deduction, and
 * must be said: a bill whose food was left out would count the meals' VAT as the room's. A hotel bill has one rate, the
 * room's: a second would deduct the meals' VAT.
 */
export function receiptParts(
  typed: Pick<FinanceReceiptTyped, 'total' | 'vat' | 'bought' | 'hotelFood'>,
): ReceiptPartsResult {
  if (typed.bought === 'hotel' && typed.hotelFood === undefined) return { ok: false, reason: 'food_needed' };
  if (typed.bought === 'hotel' && typed.vat.kind === 'amounts' && typed.vat.parts.length > 1)
    return { ok: false, reason: 'hotel_one_rate' };
  const food = typed.bought === 'hotel' ? (typed.hotelFood ?? 0) : 0;
  if (food > typed.total) return { ok: false, reason: 'food_over_total' };
  const gross = typed.total - food;
  const foodPart: ReceiptPart[] = food > 0 ? [{ rate: null, base: food, vat: 0 }] : [];
  // A part that comes to nothing (a hotel bill that is all food and drink) isn't booked.
  const kept = (parts: ReceiptPart[]): ReceiptPartsResult => ({
    ok: true,
    parts: parts.filter((p) => p.base !== 0 || p.vat !== 0),
  });
  const vat = typed.vat;
  if (vat.kind === 'none') return kept([{ rate: null, base: gross, vat: 0 }, ...foodPart]);
  if (vat.kind === 'rate') {
    const rate = Number(vat.rate);
    const tax = divHalfUp(gross * rate, 100 + rate);
    return kept([{ rate: vat.rate, base: gross - tax, vat: tax }, ...foodPart]);
  }
  const parts: ReceiptPart[] = vat.parts.map((p) => ({
    rate: p.rate,
    base: divHalfUp(p.vat * 100, Number(p.rate)),
    vat: p.vat,
  }));
  let rest = gross - parts.reduce((sum, p) => sum + p.base + p.vat, 0);
  // Each base is only known to the cent its VAT was rounded to: a rest within that is rounding, spread over the parts
  // largest first; a larger rest is something without VAT (a deposit).
  const tolerances = parts.map((p) => Math.ceil(50 / Number(p.rate)));
  if (Math.abs(rest) <= tolerances.reduce((sum, t) => sum + t, 0)) {
    for (const i of parts.map((_, i) => i).sort((a, b) => (parts[b]?.base ?? 0) - (parts[a]?.base ?? 0))) {
      const part = parts[i] as ReceiptPart;
      const tolerance = tolerances[i] as number;
      const take = Math.max(-tolerance, -part.base, Math.min(tolerance, rest));
      part.base += take;
      rest -= take;
    }
  }
  if (rest < 0) return { ok: false, reason: 'vat_over_total' };
  return kept([...parts, ...(rest > 0 ? [{ rate: null, base: rest, vat: 0 }] : []), ...foodPart]);
}

/**
 * Where the receipt's own evidence places its shop: the VAT id read or typed on it, else its address's country, as
 * for any supplier (`evidencedCountry`); null when it says nothing. A shop saved under the same name doesn't count: a
 * receipt's shop is found by its name alone, so another shop's record would decide.
 */
export function receiptShopCountry(fields: Pick<InvoiceFields, 'supplier'>): string | null {
  return evidencedCountry(fields.supplier, null);
}

/** The receipt's own evidence places its shop outside the Netherlands. */
export function shopAbroadByEvidence(country: string | null): boolean {
  return country !== null && country !== 'NL';
}

/** What decides whether a receipt's VAT is deducted. */
export interface ReceiptDecision {
  deductible: boolean;
  checks: ReceiptCheck[];
  /** Why the VAT is not deducted, when it isn't (for the form's words). */
  why: 'no_vat' | 'no_returns' | 'abroad' | 'over_100' | 'no_address' | 'horeca' | 'by_choice' | null;
}

/**
 * Whether the receipt's VAT is deducted, and what it leaves to the accountant. `vatFiling` null (not confirmed yet)
 * drafts with VAT, as for any document, and waits for the owner to confirm. `foreign`: the receipt is in another
 * currency than the books', or its own evidence places the shop abroad (`receiptShopCountry`), so its VAT isn't Dutch
 * whatever the owner ticked.
 *
 * The accountant's checks are recorded apart from the deduction: a receipt over €100, a gift and a staff stay are listed
 * whatever the owner chose, since the safe default may leave out VAT the accountant can still claim; none is listed
 * where the VAT can never be deducted (KOR, exempt, abroad, food and drink in horeca), and `mixed_split` only when VAT
 * was deducted.
 */
export function receiptDecision(
  typed: FinanceReceiptTyped,
  vatFiling: VatFiling | null,
  foreign = false,
): ReceiptDecision {
  const abroad = typed.abroad || foreign;
  const noReturns = vatFiling === 'kor' || vatFiling === 'exempt';
  const horeca = typed.bought === 'food_drink' && typed.horeca === true;
  const never = noReturns || abroad || horeca;
  const checks: ReceiptCheck[] = [];
  if (!never && typed.total > RECEIPT_SIMPLE_MAX) checks.push('over_100');
  if (!never && typed.bought === 'hotel' && typed.stay === 'staff') checks.push('staff_stay');
  if (!never && typed.bought === 'gift')
    checks.push(typed.giftFor === 'staff' ? 'staff_provision' : 'gift_threshold');
  const no = (why: Exclude<ReceiptDecision['why'], null>): ReceiptDecision => ({
    deductible: false,
    checks,
    why,
  });
  if (typed.vat.kind === 'none') return no('no_vat');
  if (noReturns) return no('no_returns');
  if (abroad) return no('abroad');
  if (typed.total > RECEIPT_SIMPLE_MAX) return no('over_100');
  if (!typed.shopAddress) return no('no_address');
  if (horeca) return no('horeca');
  if ((typed.bought === 'food_drink' || typed.bought === 'gift') && !typed.deduct) return no('by_choice');
  if (typed.bought === 'food_drink') checks.push('staff_provision');
  if (vatFiling === 'mixed' && deductedVat(typed) > 0) checks.push('mixed_split');
  return { deductible: true, checks, why: null };
}

/**
 * The VAT filing a receipt dated `day` is decided under (`receiptDecision`): its business's dated VAT scheme on that day
 * (`kor`, `exempt`), else its filing for standard VAT (`returns`, `mixed`, `unity`); null while VAT filing isn't
 * confirmed. A receipt follows the scheme of its own day, as a purchase invoice's draft does.
 */
export function receiptVatFiling(
  schemes: readonly VatSchemePeriod[] | null | undefined,
  day: FinanceDate,
  filing: VatFiling | null,
): VatFiling | null {
  const scheme = vatSchemeOn(schemes, day, filing);
  return scheme ? vatFilingForScheme(scheme, filing) : null;
}

/** The VAT a receipt's parts deduct when its VAT is deducted (none for a part without a rate). */
function deductedVat(typed: FinanceReceiptTyped): number {
  const parts = receiptParts(typed);
  return parts.ok ? parts.parts.reduce((sum, p) => sum + (p.rate ? p.vat : 0), 0) : 0;
}

/** The VAT groups a receipt books with: per rate when its VAT is deducted, else the whole total without VAT. */
export function receiptVatGroups(parts: readonly ReceiptPart[], deductible: boolean): InvoiceVatAmount[] {
  if (!deductible) {
    const total = parts.reduce((sum, p) => sum + p.base + p.vat, 0);
    return [{ vatCode: 'none', rate: null, base: total, vat: 0 }];
  }
  return parts.map((p) => ({
    vatCode: p.rate === '21' ? 'nl_high' : p.rate === '9' ? 'nl_low' : 'none',
    rate: p.rate,
    base: p.base,
    vat: p.vat,
  }));
}

/** The fields' VAT as a receipt books it: its groups, their VAT, and the rest of its total without VAT. */
export function withReceiptVat(
  fields: InvoiceFields,
  total: number,
  groups: readonly InvoiceVatAmount[],
): InvoiceFields {
  const totalVat = groups.reduce((sum, g) => sum + g.vat, 0);
  return { ...fields, totalNet: total - totalVat, totalVat, vat: groups.map((g) => ({ ...g })) };
}

/** The typed field paths (for the evidence the owner's typing leaves). */
export const RECEIPT_FIELD_PATHS = [
  'documentType',
  'issueDate',
  'currency',
  'supplier.name',
  'totalNet',
  'totalVat',
  'totalGross',
  'amountDue',
  'vat',
] as const;

/**
 * The dossier's fields from a typed receipt: what the receipt prints, booked as decided (VAT groups carry their codes,
 * so the booking takes them as they are). What reading found besides (a number, the shop's VAT id or address) stays.
 */
export function receiptFields(
  before: InvoiceFields,
  typed: FinanceReceiptTyped,
  groups: readonly InvoiceVatAmount[],
  currency: string,
): InvoiceFields {
  const fields: InvoiceFields = {
    ...before,
    documentType: 'receipt',
    issueDate: typed.date,
    dueDate: null,
    currency,
    supplier: { ...before.supplier, name: typed.shop.trim() },
    totalGross: typed.total,
    amountDue: typed.total,
    lines: [],
    creditedInvoiceNumber: null,
  };
  return withReceiptVat(fields, typed.total, groups);
}

/** The first day a receipt dated `date` can be drafted on: its own day, or the first day of the next open month. */
export function openReceiptDay(date: FinanceDate, closedMonths: ReadonlySet<string>): FinanceDate {
  let month = date.slice(0, 7);
  if (!closedMonths.has(month)) return date;
  // A business never has more closed months than this; the bound only keeps a broken list from looping.
  for (let i = 0; i < 1200 && closedMonths.has(month); i++) month = addMonths(month, 1);
  return `${month}-01`;
}

// ---------------------------------------------------------------------------------------------------------------
// The own-money question
// ---------------------------------------------------------------------------------------------------------------

/** Days after a receipt's date the bank gets to show its payment before the owner is asked. */
export const RECEIPT_ASK_AFTER_DAYS = 3;
/** Days after its date an invoice without a due date is due. */
export const INVOICE_DUE_DAYS = 30;
/** Days *Not paid yet* puts an invoice's question off, from the day statements cover now. */
export const INVOICE_LATER_DAYS = 14;

/** A statement's days: from its first to its last. */
export interface StatementRange {
  from: FinanceDate;
  to: FinanceDate;
}

/**
 * The last day statements cover without a gap from `start` (a day no statement covers ends it), or null when no
 * statement covers `start` itself.
 */
export function coveredFrom(ranges: readonly StatementRange[], start: FinanceDate): FinanceDate | null {
  const sorted = [...ranges].sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : 0));
  let end = '';
  for (const r of sorted) {
    const need = end === '' ? start : addDays(end, 1);
    if (r.from > need) break;
    if (r.to >= need && r.to > end) end = r.to;
  }
  return end === '' ? null : end;
}

/**
 * A bank account the payment could have come from: its statements, its first open day when known (null: open since
 * before any day asked about) and its last (null: still open).
 */
export interface CoverAccount {
  ranges: readonly StatementRange[];
  openedFrom: FinanceDate | null;
  closedAfter: FinanceDate | null;
}

/** How far the statements cover from a document's day. */
export interface StatementsCoverage {
  /**
   * A real day: the last one the statements of every account that could have paid cover without a gap; when every such
   * account closed with statements to its last day, the last day any of the business's statements reach.
   */
  through: FinanceDate;
  /** Every account that could have paid closed with statements to its last day: every later day counts as covered. */
  unbounded: boolean;
}

/**
 * How far the business's statements cover from `start`, for every bank account the payment could have come from: one
 * with statements, open on a day from `start` on, counted only from its own first day. Null when an account open on
 * `start` doesn't cover it, or none has statements. A closed account whose statements reach its last day holds nothing
 * after it; an account opened later whose statements don't reach its first day ends the cover the day before.
 */
export function statementsCover(
  accounts: readonly CoverAccount[],
  start: FinanceDate,
): StatementsCoverage | null {
  let latest = '';
  for (const a of accounts) for (const r of a.ranges) if (r.to > latest) latest = r.to;
  let bound: FinanceDate | null = null;
  let any = false;
  const hold = (day: FinanceDate) => {
    if (bound === null || day < bound) bound = day;
  };
  for (const a of accounts) {
    if (a.ranges.length === 0 || (a.closedAfter !== null && a.closedAfter < start)) continue;
    const from = a.openedFrom !== null && a.openedFrom > start ? a.openedFrom : start;
    if (a.closedAfter !== null && a.closedAfter < from) continue;
    any = true;
    const end = coveredFrom(a.ranges, from);
    if (end === null) {
      if (from === start) return null;
      hold(addDays(from, -1));
    } else if (a.closedAfter === null || end < a.closedAfter) hold(end);
  }
  if (!any) return null;
  return bound === null ? { through: latest, unbounded: true } : { through: bound, unbounded: false };
}

/** The day statements must cover before an open item asks how it was paid. */
export function itemAskDay(item: {
  documentKind: 'receipt' | 'purchase_invoice';
  documentDate: FinanceDate;
  dueDate: FinanceDate | null;
}): FinanceDate {
  if (item.documentKind === 'receipt') return addDays(item.documentDate, RECEIPT_ASK_AFTER_DAYS);
  return item.dueDate ?? addDays(item.documentDate, INVOICE_DUE_DAYS);
}

/** A card paid monthly: the last day of the month after `day`'s, plus three days. */
function cardDay(day: FinanceDate): FinanceDate {
  const next = addMonths(day.slice(0, 7), 1);
  const [year, month] = next.split('-').map(Number) as [number, number];
  return addDays(`${next}-${String(daysInMonth(year, month)).padStart(2, '0')}`, RECEIPT_ASK_AFTER_DAYS);
}

/**
 * Until when *Later* puts the question off: a receipt (a card paid monthly) until the last day of the month after its
 * date plus three days; an invoice until fourteen days after the day statements cover now. Always past what statements
 * cover now (`covered`, a real day: `StatementsCoverage.through`), so the question goes until a later statement comes in.
 * When every account closed (`unbounded`) no statement comes and the day itself brings the question back, so a day
 * already past `today` (the business's) counts from today instead: the end of the month after it plus three days for a
 * receipt, fourteen days for an invoice.
 */
export function itemLaterUntil(item: {
  documentKind: 'receipt' | 'purchase_invoice';
  documentDate: FinanceDate;
  covered: FinanceDate;
  unbounded: boolean;
  today: FinanceDate;
}): FinanceDate {
  const invoice = item.documentKind === 'purchase_invoice';
  const past = addDays(item.covered, 1);
  const card = cardDay(item.documentDate);
  const until = invoice ? addDays(item.covered, INVOICE_LATER_DAYS) : card > past ? card : past;
  if (!item.unbounded || until > item.today) return until;
  return invoice ? addDays(item.today, INVOICE_LATER_DAYS) : cardDay(item.today);
}

/**
 * Whether an open item asks now (`today` in the business's days): statements cover its day, and reach past any put-off
 * day. With every account closed no statement comes any more, so the put-off day itself brings the question back.
 */
export function itemAsksNow(
  item: {
    documentKind: 'receipt' | 'purchase_invoice';
    documentDate: FinanceDate;
    dueDate: FinanceDate | null;
  },
  coverage: StatementsCoverage | null,
  putOffUntil: FinanceDate | null,
  today: FinanceDate,
): boolean {
  if (!coverage) return false;
  if (!coverage.unbounded && coverage.through < itemAskDay(item)) return false;
  if (!putOffUntil) return true;
  return coverage.through >= putOffUntil || (coverage.unbounded && today >= putOffUntil);
}

/** Days before its date an invoice may have been paid already: a purchase paid in advance (C1's document window). */
export const INVOICE_PAID_BEFORE_DAYS = DOCUMENT_FIT_BEFORE_DAYS;

/**
 * The days a bank line may show an open item's payment, by the day the money went (a card payment by the card's own
 * day): a receipt's own day to three days after; an invoice's from fourteen days before its date, as one paid in advance
 * is, to the last day the statements cover (`covered`), so a payment made after the due date counts too.
 */
export function itemPaymentWindow(item: {
  documentKind: 'receipt' | 'purchase_invoice';
  documentDate: FinanceDate;
  dueDate: FinanceDate | null;
  covered: FinanceDate;
}): { from: FinanceDate; to: FinanceDate } {
  if (item.documentKind === 'receipt') return { from: item.documentDate, to: itemAskDay(item) };
  return { from: addDays(item.documentDate, -INVOICE_PAID_BEFORE_DAYS), to: item.covered };
}

/** A bank line that could be an open item's payment, and how well: whether it names the item's party, how far apart. */
export interface ItemPaymentFit {
  item: string;
  line: string;
  /** The line names the item's party (its account, its name or a card's shop as `pairParties` reads them). */
  agrees: boolean;
  /** Days between the payment and the document's date. */
  days: number;
}

/**
 * Which line each open item points to as its payment, each line to one item at most: the best fits first (a line naming
 * the item's party before one that doesn't, then the fewest days apart). Where an item or a line has two fits equally
 * good, neither is guessed: all of them stay without a payment, also for worse fits after. Pure.
 */
export function itemPayments(fits: readonly ItemPaymentFit[]): Map<string, string> {
  const rank = (f: ItemPaymentFit) => `${f.agrees ? 0 : 1}|${String(f.days).padStart(6, '0')}`;
  const sorted = [...fits].sort((a, b) => (rank(a) < rank(b) ? -1 : rank(a) > rank(b) ? 1 : 0));
  const out = new Map<string, string>();
  const takenLines = new Set<string>();
  const blockedItems = new Set<string>();
  const blockedLines = new Set<string>();
  const free = (f: ItemPaymentFit) =>
    !out.has(f.item) && !blockedItems.has(f.item) && !takenLines.has(f.line) && !blockedLines.has(f.line);
  for (let i = 0; i < sorted.length; ) {
    const level = rank(sorted[i] as ItemPaymentFit);
    let j = i;
    while (j < sorted.length && rank(sorted[j] as ItemPaymentFit) === level) j += 1;
    const open = sorted.slice(i, j).filter(free);
    const byItem = new Map<string, number>();
    const byLine = new Map<string, number>();
    for (const f of open) {
      byItem.set(f.item, (byItem.get(f.item) ?? 0) + 1);
      byLine.set(f.line, (byLine.get(f.line) ?? 0) + 1);
    }
    for (const f of open) {
      if ((byItem.get(f.item) ?? 0) > 1 || (byLine.get(f.line) ?? 0) > 1) {
        blockedItems.add(f.item);
        blockedLines.add(f.line);
      }
    }
    for (const f of open) {
      if (!free(f)) continue;
      out.set(f.item, f.line);
      takenLines.add(f.line);
    }
    i = j;
  }
  return out;
}
