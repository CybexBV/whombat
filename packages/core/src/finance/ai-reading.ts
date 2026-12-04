/**
 * Pure rules for reading receipt photos and unreadable PDFs with AI (Whombat docs/decisions/finance.md):
 * - The PDF reader's European VAT-rate check (`rateOf`), shared so AI-read totals are checked the same way.
 * - A model's `finance_document_report` becomes suggestions kept apart from the dossier's own fields and evidence
 *   (`aiRead.suggested`, `aiRead.suggestedVat`, `aiRead.receipt`): only for fields that are empty, only for fields the
 *   page shows and labels. Nothing plans, drafts or matches from a suggestion until the owner confirms it.
 * - Confirming takes the suggestions the owner saw into the fields, as theirs (`applyAiSuggestions`).
 */
import type {
  FieldEvidence,
  FinanceAiFieldSuggestion,
  FinanceAiReadState,
  FinanceAiReceiptSuggestion,
  FinanceAiSuggestedPath,
  FinanceAiTotalsCheck,
  FinanceAiVatSuggestion,
  FinanceDocumentReportInput,
  FinanceReceiptTyped,
  InvoiceFields,
  ReceiptRate,
  ReceiptVat,
} from '../domain/finance.js';
import { AI_SUGGESTED_PATHS, CurrencyCode, FinanceDate, Iban, VatRate } from '../domain/finance.js';
import { emptyInvoiceFields, normalizeIban, normalizeVatId } from './fields.js';
import { isKnownCurrency, percentOf, sumMinor } from './money.js';
import { isCalendarDate } from './periods.js';
import { receiptParts, receiptShopCountry } from './receipts.js';

/** Rates of VAT invoices in Europe use, in percent (shared with the PDF reader's totals check). */
export const EUROPEAN_VAT_RATES: readonly number[] = [
  21, 9, 19, 7, 20, 10, 5.5, 5, 6, 12, 13, 14, 15, 16, 17, 22, 23, 24, 25, 27, 2.1, 3, 4, 8, 8.1, 2.6, 3.8,
  7.7,
];

/** The Dutch rates a receipt prints, lowest and highest: VAT between them without a breakdown can be a split. */
const SPLIT_LOW = 9;
const SPLIT_HIGH = 21;

/** How far VAT may be from its rate on `net`: rounding per line or per rate, a cent for each 10 of them, at least two. */
function vatSlack(net: number): number {
  return Math.max(2, Math.ceil(Math.abs(net) / 100_000));
}

/** The European VAT rate that `vat` on `net` comes to, allowing for per-line rounding; null when none does. */
export function rateOf(net: number, vat: number): number | null {
  if (net <= 0 || vat <= 0) return null;
  const slack = vatSlack(net);
  return EUROPEAN_VAT_RATES.find((r) => Math.abs((net * r) / 100 - vat) <= slack) ?? null;
}

/** Whether a rate as written (`21`, `5.5`) is zero or a European VAT rate. */
export function knownVatRate(rate: string): boolean {
  const n = Number(rate);
  return Number.isFinite(n) && (n === 0 || EUROPEAN_VAT_RATES.includes(n));
}

type ReadState = Pick<FinanceAiReadState, 'unconfirmedFields' | 'receipt'> &
  Partial<Pick<FinanceAiReadState, 'suggested' | 'suggestedVat'>>;

/** Whether a dossier still has AI suggestions the owner hasn't confirmed (fields, VAT rows, or an untyped receipt's). */
export function hasUnconfirmedAiFields(dossier: { aiRead?: ReadState | null; receipt?: unknown }): boolean {
  const ai = dossier.aiRead;
  if (!ai) return false;
  if ((ai.suggested?.length ?? 0) > 0 || (ai.suggestedVat?.length ?? 0) > 0) return true;
  // A receipt photo with an AI suggestion the owner hasn't typed as a receipt yet.
  return !!ai.receipt && ai.receipt.fields.length > 0 && !dossier.receipt;
}

/** The AI read state with every suggestion gone: confirmed, dropped or replaced. */
export function withoutAiSuggestions<T extends ReadState>(ai: T): T {
  return { ...ai, unconfirmedFields: [], receipt: null, suggested: [], suggestedVat: [] };
}

/** Sources AI reading never writes over: the owner's, the PDF reader's, the assistant's, UBL and imports. */
function isProtectedSource(ev: FieldEvidence | undefined): boolean {
  return ev !== undefined && ev.source !== 'ai';
}

/** The value at a suggested path, as the fields hold it. */
function valueAt(fields: InvoiceFields, path: FinanceAiSuggestedPath): string | number | null {
  switch (path) {
    case 'supplier.name':
      return fields.supplier.name;
    case 'supplier.vatId':
      return fields.supplier.vatId;
    case 'supplier.iban':
      return fields.supplier.iban;
    case 'buyer.name':
      return fields.buyer.name;
    default:
      return fields[path];
  }
}

/** `fields` with `value` at `path` (a copy; the parties copied too). */
function withValue(
  fields: InvoiceFields,
  path: FinanceAiSuggestedPath,
  value: string | number,
): InvoiceFields {
  const next: InvoiceFields = { ...fields, supplier: { ...fields.supplier }, buyer: { ...fields.buyer } };
  const text = typeof value === 'string' ? value : null;
  const amount = typeof value === 'number' ? value : null;
  switch (path) {
    case 'supplier.name':
      next.supplier.name = text;
      break;
    case 'supplier.vatId':
      next.supplier.vatId = text;
      break;
    case 'supplier.iban':
      next.supplier.iban = text;
      break;
    case 'buyer.name':
      next.buyer.name = text;
      break;
    case 'totalNet':
    case 'totalVat':
    case 'totalGross':
      next[path] = amount;
      break;
    default:
      next[path] = text;
  }
  return next;
}

const isEmpty = (v: string | number | null): boolean => v === null || v === '';

/**
 * The dossier's fields with the AI suggestions that still fit laid over them: a suggestion only fills a field that is
 * still empty and that nobody else filled since; suggested VAT rows only while the dossier has none. `as` is the
 * evidence source the suggested paths get: `ai` to show them as AI's, `person` when the owner confirms what they saw.
 */
export function applyAiSuggestions(
  fields: InvoiceFields,
  evidence: Readonly<Record<string, FieldEvidence>>,
  ai: Partial<Pick<FinanceAiReadState, 'suggested' | 'suggestedVat'>> | null | undefined,
  as: 'ai' | 'person',
  documentId: string | null,
): { fields: InvoiceFields; evidence: Record<string, FieldEvidence>; paths: string[] } {
  let next = fields;
  const nextEvidence: Record<string, FieldEvidence> = { ...evidence };
  const paths: string[] = [];
  const mark = (path: string, s: { page: number | null; text: string | null }) => {
    nextEvidence[path] = { source: as, documentId, page: s.page, path: null, text: s.text };
    paths.push(path);
  };
  for (const s of ai?.suggested ?? []) {
    if (!isEmpty(valueAt(next, s.path)) || isProtectedSource(evidence[s.path])) continue;
    next = withValue(next, s.path, s.value);
    mark(s.path, s);
  }
  const rows = ai?.suggestedVat ?? [];
  if (rows.length > 0 && next.vat.length === 0) {
    next = { ...next, vat: rows.map((r) => ({ rate: r.rate, base: r.base, vat: r.vat, vatCode: null })) };
    rows.forEach((r, i) => {
      mark(`vat.${i}.base`, { page: null, text: null });
      mark(`vat.${i}.vat`, { page: null, text: null });
      if (r.rate) mark(`vat.${i}.rate`, { page: null, text: null });
    });
  }
  return { fields: next, evidence: nextEvidence, paths };
}

function cleanDate(value: string | null | undefined): string | null {
  if (!value) return null;
  const trimmed = value.trim().slice(0, 10);
  if (!FinanceDate.safeParse(trimmed).success) return null;
  return isCalendarDate(trimmed) ? trimmed : null;
}

function cleanCurrency(value: string | null | undefined): string | null {
  if (!value) return null;
  const code = value.trim().toUpperCase();
  if (!CurrencyCode.safeParse(code).success) return null;
  return isKnownCurrency(code) ? code : null;
}

function cleanText(value: string | null | undefined, max: number): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, max) : null;
}

function cleanVatRate(value: string | null | undefined): string | null {
  if (!value) return null;
  const trimmed = value.trim().replace('%', '').replace(',', '.');
  return VatRate.safeParse(trimmed).success ? trimmed : null;
}

function cleanIban(value: string | null | undefined): string | null {
  const norm = normalizeIban(value);
  return norm && Iban.safeParse(norm).success ? norm : null;
}

/** VAT rows with the same rate as one row (a document that lists a rate twice), in the order each rate came first. */
export function sumVatRowsByRate(rows: readonly FinanceAiVatSuggestion[]): FinanceAiVatSuggestion[] {
  const out: FinanceAiVatSuggestion[] = [];
  for (const row of rows) {
    const same =
      row.rate === null ? undefined : out.find((r) => r.rate !== null && Number(r.rate) === Number(row.rate));
    if (same) {
      same.base += row.base;
      same.vat += row.vat;
    } else out.push({ ...row });
  }
  return out;
}

/**
 * A receipt's VAT amounts per Dutch rate, each rate once (two rows of 21% are one part); none when a row with VAT has
 * another rate or none, since the form would show only part of the VAT.
 */
function receiptVatOf(rows: readonly FinanceAiVatSuggestion[]): ReceiptVat | null {
  const parts: { rate: ReceiptRate; vat: number }[] = [];
  for (const row of rows) {
    if (row.vat === 0) continue;
    const rate = row.vat > 0 && row.rate !== null ? receiptRateOf(row.rate) : null;
    if (!rate) return null;
    const same = parts.find((p) => p.rate === rate);
    if (same) same.vat += row.vat;
    else parts.push({ rate, vat: row.vat });
  }
  return parts.length > 0 ? { kind: 'amounts', parts: parts.slice(0, 2) } : null;
}

/** The receipt form's rate for a rate as written (`21`, `9.0`); null for any other. */
function receiptRateOf(rate: string): ReceiptRate | null {
  return Number(rate) === 21 ? '21' : Number(rate) === 9 ? '9' : null;
}

/**
 * Whether the VAT rows a receipt prints account for the part of its total without VAT (a deposit, a gift card): as a
 * row without VAT, or by bases that leave it out. Without printed bases a rest is a misread total or VAT.
 */
function restPrinted(
  rows: readonly InvoiceFields['vat'][number][],
  total: number,
  vat: number,
  rest: number,
): boolean {
  const taxed = rows.filter((r) => r.vat > 0);
  if (taxed.length === 0 || Math.abs(sumMinor(taxed.map((r) => r.vat)) - vat) > 1) return false;
  // A base worked out from its VAT is only known to the half cent of VAT, times 100 over its rate.
  const slack =
    vatSlack(total) + sumMinor(taxed.map((r) => (r.rate ? Math.ceil(100 / Math.max(1, Number(r.rate))) : 0)));
  const untaxed = sumMinor(rows.filter((r) => r.vat === 0).map((r) => r.base));
  const outside = total - sumMinor(taxed.map((r) => r.base + r.vat));
  return Math.abs(untaxed - rest) <= slack || Math.abs(outside - rest) <= slack;
}

/** The VAT a document prints in all: its total VAT, else what its VAT rows add up to; null when it prints none. */
function printedVat(fields: InvoiceFields): number | null {
  if (fields.totalVat !== null) return fields.totalVat;
  return fields.vat.length > 0 ? sumMinor(fields.vat.map((r) => r.vat)) : null;
}

/**
 * Whether a receipt suggestion's VAT contradicts the VAT the document prints: *no VAT* where Dutch VAT is printed (VAT
 * printed abroad, or only at rates the Netherlands doesn't have, is no Dutch VAT); VAT amounts that don't come to the
 * printed VAT, in all or at their rate; a VAT row at another rate than the one named; or the VAT that rate comes to on
 * the total (as the form books it) or on the printed net being another amount than the printed VAT. A hotel's room VAT
 * isn't compared with the whole bill's, which includes its meals'.
 */
function receiptVatContradicts(receipt: FinanceAiReceiptSuggestion, fields: InvoiceFields): boolean {
  const vat = receipt.vat;
  const printed = printedVat(fields);
  if (!vat) return false;
  if (vat.kind === 'none') {
    if (receipt.abroad === true) return false;
    const taxed = fields.vat.filter((r) => r.vat > 0);
    if (taxed.length > 0 && taxed.every((r) => r.rate !== null && receiptRateOf(r.rate) === null))
      return false;
    return (printed ?? 0) > 0 || taxed.length > 0;
  }
  if (vat.kind === 'amounts') {
    if (receipt.bought === 'hotel') return false;
    const slack = vatSlack(receipt.total ?? fields.totalGross ?? 0);
    if (printed !== null && Math.abs(sumMinor(vat.parts.map((p) => p.vat)) - printed) > slack) return true;
    const rated = fields.vat.filter((r) => r.vat > 0 && r.rate !== null);
    if (rated.length === 0) return false;
    return vat.parts.some((part) => {
      const at = rated.filter((r) => Number(r.rate) === Number(part.rate));
      return at.length === 0 || Math.abs(sumMinor(at.map((r) => r.vat)) - part.vat) > slack;
    });
  }
  const rate = Number(vat.rate);
  if (fields.vat.some((r) => r.vat > 0 && r.rate !== null && Number(r.rate) !== rate)) return true;
  if (printed === null || receipt.bought === 'hotel') return false;
  if (
    fields.totalNet !== null &&
    Math.abs(percentOf(fields.totalNet, vat.rate) - printed) > vatSlack(fields.totalNet)
  )
    return true;
  const total = receipt.total ?? fields.totalGross;
  if (total === null || total <= 0) return false;
  const parts = receiptParts({ total, vat, bought: receipt.bought ?? 'other' });
  if (!parts.ok) return false;
  return Math.abs(sumMinor(parts.parts.map((p) => p.vat)) - printed) > vatSlack(total);
}

/**
 * Checks whether reported invoice or receipt totals add up at valid European VAT rates, as the PDF reader checks. For a
 * receipt `fields` are the figures as the model reported them: a part without VAT counts only when they print it.
 */
export function checkAiTotals(input: {
  fields: InvoiceFields;
  receipt: FinanceAiReceiptSuggestion | null;
}): FinanceAiTotalsCheck {
  const { fields, receipt } = input;
  if (receipt && receipt.total !== null && receipt.total !== undefined && receipt.total > 0 && receipt.vat) {
    const synth: Pick<FinanceReceiptTyped, 'total' | 'vat' | 'bought' | 'hotelFood'> = {
      total: receipt.total,
      vat: receipt.vat,
      bought: receipt.bought ?? 'other',
      ...(receipt.hotelFood !== null && receipt.hotelFood !== undefined
        ? { hotelFood: receipt.hotelFood }
        : {}),
    };
    // The receipt form's own rules: VAT within the total, hotel food within the total. A hotel bill's food amount
    // the owner still types is no mismatch, nor is its meals' second rate: the form keeps the room's and the owner
    // puts the meals in food and drink.
    const parts = receiptParts(synth);
    if (!parts.ok && parts.reason !== 'food_needed' && parts.reason !== 'hotel_one_rate') return parts.reason;
    // Each VAT amount against its rate: what the amounts leave of the total, beyond rounding, is a part without VAT
    // only when the receipt prints it so.
    if (parts.ok && receipt.vat.kind === 'amounts') {
      const food = receipt.bought === 'hotel' ? (receipt.hotelFood ?? 0) : 0;
      const rest = sumMinor(parts.parts.filter((p) => p.rate === null).map((p) => p.base)) - food;
      const vat = sumMinor(receipt.vat.parts.map((p) => p.vat));
      if (rest > 0 && !restPrinted(fields.vat, receipt.total - food, vat, rest)) return 'sums_mismatch';
    }
  }
  // The receipt's VAT (amounts, a rate or none) is checked against the VAT the document prints.
  if (receipt && receiptVatContradicts(receipt, fields)) return 'sums_mismatch';

  // Invoice totals: net + vat === gross, lines sum to net, VAT rows sum to net and VAT at known rates.
  if (fields.lines.length > 0 && fields.totalNet !== null) {
    if (Math.abs(sumMinor(fields.lines.map((l) => l.net)) - fields.totalNet) > 1) return 'sums_mismatch';
  }
  if (fields.totalNet !== null && fields.totalVat !== null && fields.totalGross !== null) {
    if (fields.totalNet + fields.totalVat !== fields.totalGross) return 'sums_mismatch';
  }
  if (fields.vat.length > 0) {
    if (fields.totalNet !== null && sumMinor(fields.vat.map((v) => v.base)) !== fields.totalNet)
      return 'sums_mismatch';
    if (fields.totalVat !== null && sumMinor(fields.vat.map((v) => v.vat)) !== fields.totalVat)
      return 'sums_mismatch';
    for (const v of fields.vat) {
      if (v.rate !== null && /^\d{1,2}(\.\d{1,2})?$/.test(v.rate)) {
        // A rate the document names is checked as the PDF reader checks one it finds: a rate Europe uses, and the
        // VAT it comes to on its base.
        if (!knownVatRate(v.rate)) return 'vat_rate_unknown';
        if (Math.abs(percentOf(v.base, v.rate) - v.vat) > vatSlack(v.base)) return 'sums_mismatch';
      } else if (v.base > 0 && v.vat > 0 && rateOf(v.base, v.vat) === null) {
        return 'vat_rate_unknown';
      }
    }
  } else if (
    fields.totalNet !== null &&
    fields.totalVat !== null &&
    fields.totalNet > 0 &&
    fields.totalVat > 0 &&
    rateOf(fields.totalNet, fields.totalVat) === null
  ) {
    // One total without a breakdown: a rate Europe uses, or a split of the Dutch rates (21% and 9% together come to
    // something between them), which only a breakdown can check.
    const receiptSplit = receipt?.vat?.kind === 'amounts' && receipt.vat.parts.length > 1;
    const effective = (fields.totalVat * 100) / fields.totalNet;
    if (!receiptSplit && !(effective > SPLIT_LOW && effective < SPLIT_HIGH)) return 'vat_rate_unknown';
  }

  return 'ok';
}

export interface ApplyAiReportInput {
  existingFields: InvoiceFields;
  existingEvidence: Readonly<Record<string, FieldEvidence>>;
  isReceipt: boolean;
  baseCurrency: string;
  report: FinanceDocumentReportInput;
}

export interface ApplyAiReportResult {
  unreadable: boolean;
  /** Values for empty fields the page shows (never for a receipt: its typed form confirms it). */
  suggested: FinanceAiFieldSuggestion[];
  suggestedVat: FinanceAiVatSuggestion[];
  /** The receipt form's suggestion, for a receipt. */
  receipt: FinanceAiReceiptSuggestion | null;
  totalsCheck: FinanceAiTotalsCheck;
  /** The suggested paths (`vat.N.*` for VAT rows). */
  unconfirmedFields: string[];
  changedCount: number;
}

/** The figures a report gives, as fields, for checking them as reported (a receipt's included). */
function reportedFigures(report: FinanceDocumentReportInput): InvoiceFields {
  const rf = report.fields;
  const whole = (n: number | null | undefined) => (Number.isSafeInteger(n) ? (n as number) : null);
  return {
    ...emptyInvoiceFields(),
    totalNet: whole(rf?.totalNet),
    totalVat: whole(rf?.totalVat),
    totalGross: whole(rf?.totalGross) ?? whole(report.receipt?.total),
    vat: (rf?.vat ?? [])
      .filter((v) => Number.isSafeInteger(v.base) && Number.isSafeInteger(v.vat))
      .map((v) => ({ vatCode: null, rate: cleanVatRate(v.rate), base: v.base, vat: v.vat })),
  };
}

/** The first of some checks that isn't `ok`. */
function worstOf(...checks: FinanceAiTotalsCheck[]): FinanceAiTotalsCheck {
  return checks.find((c) => c !== 'ok') ?? 'ok';
}

/**
 * A receipt suggestion as it may fill a form in `currency`: its amounts (the total, VAT amounts, a hotel's food) only
 * when they were read in that currency; else they would be other amounts written in its decimals. It fills the form's
 * currency only when the form has none (`currency` empty).
 */
export function receiptSuggestionInCurrency(
  suggestion: FinanceAiReceiptSuggestion,
  currency: string | null | undefined,
): FinanceAiReceiptSuggestion {
  const read = suggestion.currency ?? null;
  const fits = read !== null && (!currency || currency === read);
  const vat = fits || suggestion.vat?.kind !== 'amounts' ? (suggestion.vat ?? null) : null;
  const dropped = new Set<string>([
    ...(fits ? [] : ['total', 'hotelFood']),
    ...(vat ? [] : ['vat']),
    ...(currency ? ['currency'] : []),
  ]);
  return {
    ...suggestion,
    total: fits ? (suggestion.total ?? null) : null,
    hotelFood: fits ? (suggestion.hotelFood ?? null) : null,
    vat,
    currency: fits ? read : null,
    fields: suggestion.fields.filter((k) => !dropped.has(k)),
  };
}

/**
 * A receipt suggestion without what the dossier has read already (the PDF reader's, the owner's, an e-invoice's): those
 * stay the form's values, its currency included, and amounts read in another currency than the dossier's go. Null when
 * nothing is left.
 */
export function receiptSuggestionKept(
  suggestion: FinanceAiReceiptSuggestion,
  fields: InvoiceFields,
  evidence: Readonly<Record<string, FieldEvidence>>,
): FinanceAiReceiptSuggestion | null {
  const has = (value: string | number | null, ...paths: string[]) =>
    !isEmpty(value) || paths.some((p) => isProtectedSource(evidence[p]));
  const known: Record<string, boolean> = {
    shop: has(fields.supplier.name, 'supplier.name'),
    date: has(fields.issueDate, 'issueDate'),
    total: has(fields.totalGross, 'totalGross'),
    vat:
      fields.vat.length > 0 ||
      has(fields.totalVat, 'totalVat') ||
      Object.keys(evidence).some((k) => k.startsWith('vat.') && isProtectedSource(evidence[k])),
    abroad: receiptShopCountry(fields) !== null,
  };
  const inCurrency = receiptSuggestionInCurrency(suggestion, fields.currency);
  const keys = inCurrency.fields.filter((k) => !known[k]);
  if (keys.length === 0) return null;
  return {
    ...inCurrency,
    shop: known.shop ? null : inCurrency.shop,
    date: known.date ? null : inCurrency.date,
    total: known.total ? null : inCurrency.total,
    vat: known.vat ? null : inCurrency.vat,
    abroad: known.abroad ? null : inCurrency.abroad,
    fields: keys,
  };
}

/** The receipt form's suggestion from a report. */
function receiptSuggestionOf(report: FinanceDocumentReportInput): FinanceAiReceiptSuggestion | null {
  const rf = report.fields;
  const rr = report.receipt;
  const shop = cleanText(rr?.shop ?? rf?.supplier?.name, 200);
  const date = cleanDate(rr?.date ?? rf?.issueDate);
  const total = rr?.total ?? rf?.totalGross ?? null;
  let vat: ReceiptVat | null = rr?.vat
    ? rr.vat.kind === 'amounts'
      ? receiptVatOf(rr.vat.parts.map((p) => ({ rate: p.rate, base: 0, vat: p.vat })))
      : rr.vat
    : null;
  if (!vat && rf?.vat && rf.vat.length > 0) {
    vat = receiptVatOf(rf.vat.map((v) => ({ rate: cleanVatRate(v.rate), base: v.base, vat: v.vat })));
  } else if (!vat && total !== null && rf?.totalVat !== null && rf?.totalVat !== undefined) {
    if (rf.totalVat === 0) vat = { kind: 'none' };
    else if (total > rf.totalVat) {
      const inferred = rateOf(total - rf.totalVat, rf.totalVat);
      if (inferred === 21 || inferred === 9)
        vat = { kind: 'amounts', parts: [{ rate: String(inferred) as ReceiptRate, vat: rf.totalVat }] };
    }
  }
  const keys: string[] = [];
  if (shop) keys.push('shop');
  if (date) keys.push('date');
  if (total !== null && total > 0) keys.push('total');
  if (vat) keys.push('vat');
  if (rr?.bought) keys.push('bought');
  if (typeof rr?.horeca === 'boolean') keys.push('horeca');
  if (rr?.giftFor) keys.push('giftFor');
  if (typeof rr?.hotelFood === 'number') keys.push('hotelFood');
  if (rr?.stay) keys.push('stay');
  if (typeof rr?.shopAddress === 'boolean') keys.push('shopAddress');
  if (typeof rr?.abroad === 'boolean') keys.push('abroad');
  const currency = cleanCurrency(rf?.currency);
  if (currency) keys.push('currency');
  if (keys.length === 0) return null;
  return {
    shop: shop ?? null,
    date: date ?? null,
    total: total !== null && total > 0 ? total : null,
    vat: vat ?? null,
    bought: rr?.bought ?? null,
    horeca: typeof rr?.horeca === 'boolean' ? rr.horeca : null,
    giftFor: rr?.giftFor ?? null,
    hotelFood: typeof rr?.hotelFood === 'number' ? rr.hotelFood : null,
    stay: rr?.stay ?? null,
    shopAddress: typeof rr?.shopAddress === 'boolean' ? rr.shopAddress : null,
    abroad: typeof rr?.abroad === 'boolean' ? rr.abroad : null,
    currency,
    fields: keys,
  };
}

/**
 * Turns a model's `finance_document_report` into suggestions for a dossier, never touching its fields or evidence:
 * - a receipt gets the receipt form's suggestion only (its typed form is where the owner confirms it);
 * - another document gets values for its empty fields that the page shows and labels, and VAT rows while it has none;
 * - the figures are checked as the PDF reader checks them, on the fields as they would be with the suggestions.
 */
export function applyFinanceAiReport(input: ApplyAiReportInput): ApplyAiReportResult {
  const { existingFields, existingEvidence, isReceipt, baseCurrency, report } = input;
  const none: ApplyAiReportResult = {
    unreadable: true,
    suggested: [],
    suggestedVat: [],
    receipt: null,
    totalsCheck: 'ok',
    unconfirmedFields: [],
    changedCount: 0,
  };
  if (report.unreadable) return none;

  if (isReceipt) {
    const read = receiptSuggestionOf(report);
    // Amounts are only suggested with the currency they were read in: without one they mean nothing.
    const bound = read ? receiptSuggestionInCurrency(read, null) : null;
    const receipt = bound ? receiptSuggestionKept(bound, existingFields, existingEvidence) : null;
    if (!read || !receipt) return none;
    // The figures as the model reported them, then as the form will show them: what the dossier read, the rest AI's.
    const reported = reportedFigures(report);
    const rr = report.receipt;
    const twoTotals =
      rr?.total != null && report.fields?.totalGross != null && rr.total !== report.fields.totalGross;
    const shown = { ...receipt, total: receipt.total ?? existingFields.totalGross, vat: receipt.vat ?? null };
    return {
      unreadable: false,
      suggested: [],
      suggestedVat: [],
      receipt,
      totalsCheck: worstOf(
        twoTotals ? 'sums_mismatch' : 'ok',
        checkAiTotals({ fields: reported, receipt: read }),
        checkAiTotals({ fields: reported, receipt: shown }),
      ),
      unconfirmedFields: [],
      changedCount: receipt.fields.length,
    };
  }

  const rf = report.fields;
  const pages = report.fieldPages ?? {};
  const texts = report.fieldTexts ?? {};
  // Amounts read in another currency than the one the document's own reading found are in that currency's decimals:
  // laid over these fields they would be other amounts, so none of them is suggested.
  const readCurrency = cleanCurrency(rf?.currency);
  const amountsFit = !readCurrency || !existingFields.currency || readCurrency === existingFields.currency;
  const money = (v: number | null | undefined) => (amountsFit ? (v ?? null) : null);
  const candidates: Partial<Record<FinanceAiSuggestedPath, string | number | null>> = {
    'supplier.name': cleanText(rf?.supplier?.name, 200),
    'supplier.vatId': (() => {
      const id = normalizeVatId(rf?.supplier?.vatId);
      return id && id.length <= 20 ? id : null;
    })(),
    'supplier.iban': cleanIban(rf?.supplier?.iban),
    'buyer.name': cleanText(rf?.buyer?.name, 200),
    invoiceNumber: cleanText(rf?.invoiceNumber, 80),
    issueDate: cleanDate(rf?.issueDate),
    dueDate: cleanDate(rf?.dueDate),
    currency:
      cleanCurrency(rf?.currency) ?? (rf?.totalGross !== undefined ? cleanCurrency(baseCurrency) : null),
    totalNet: money(rf?.totalNet),
    totalVat: money(rf?.totalVat),
    totalGross: money(rf?.totalGross),
    paymentReference: cleanText(rf?.paymentReference, 140),
  };
  const suggested: FinanceAiFieldSuggestion[] = [];
  for (const path of AI_SUGGESTED_PATHS) {
    const value = candidates[path];
    if (value === null || value === undefined) continue;
    // Only a field nobody read: what the PDF reader, the owner or an e-invoice says stays as it is.
    if (!isEmpty(valueAt(existingFields, path)) || isProtectedSource(existingEvidence[path])) continue;
    suggested.push({
      path,
      value,
      page: pages[path] ?? null,
      text: cleanText(texts[path], 300),
    });
  }

  // VAT rows only with their rate: the page shows each by it, and a row it can't name isn't confirmed unseen.
  const vatRows: FinanceAiVatSuggestion[] = [];
  if (
    amountsFit &&
    existingFields.vat.length === 0 &&
    !Object.keys(existingEvidence).some((k) => k.startsWith('vat.'))
  )
    for (const v of rf?.vat ?? []) {
      const rate = cleanVatRate(v.rate);
      if (rate !== null && Number.isSafeInteger(v.base) && Number.isSafeInteger(v.vat))
        vatRows.push({ rate, base: v.base, vat: v.vat });
    }
  const suggestedVat = sumVatRowsByRate(vatRows).slice(0, 10);

  const over = applyAiSuggestions(existingFields, existingEvidence, { suggested, suggestedVat }, 'ai', null);
  const changedCount = suggested.length + suggestedVat.length;
  return {
    unreadable: changedCount === 0,
    suggested,
    suggestedVat,
    receipt: null,
    totalsCheck: checkAiTotals({ fields: over.fields, receipt: null }),
    unconfirmedFields: over.paths.sort(),
    changedCount,
  };
}
