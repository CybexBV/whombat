/**
 * Pure rules for reading receipt photos and unreadable PDFs with AI (Whombat finance.md):
 * - Shares the PDF reader's European VAT-rate verification (`rateOf`) so AI-extracted totals are checked the exact
 *   same way as PDF-extracted totals.
 * - Normalizes and merges `finance_document_report` output onto a dossier without overwriting fields confirmed by the
 *   owner or read from UBL, marking every AI-filled field with `evidence.source = 'ai'`.
 * - Tracks unconfirmed AI fields so planning and booking never draft from an unconfirmed AI field.
 */
import type {
  DossierKind,
  FieldEvidence,
  FinanceAiReceiptSuggestion,
  FinanceAiTotalsCheck,
  FinanceDocumentReportInput,
  FinanceReceiptTyped,
  InvoiceFields,
  InvoiceLineItem,
  InvoiceParty,
  InvoiceVatAmount,
  ReceiptRate,
  ReceiptVat,
} from '../domain/finance.js';
import {
  CurrencyCode,
  FinanceDate,
  Iban,
  InvoiceLineItem as InvoiceLineItemSchema,
  InvoiceVatAmount as InvoiceVatAmountSchema,
  VatRate,
} from '../domain/finance.js';
import { emptyInvoiceFields, normalizeIban, normalizeRegistrationId, normalizeVatId } from './fields.js';
import { isKnownCurrency, percentOf, sumMinor } from './money.js';
import { isCalendarDate } from './periods.js';
import { receiptParts } from './receipts.js';

/** Rates of VAT invoices in Europe use, in percent (shared with the PDF reader's totals check). */
export const EUROPEAN_VAT_RATES: readonly number[] = [
  21, 9, 19, 7, 20, 10, 5.5, 5, 6, 12, 13, 14, 15, 16, 17, 22, 23, 24, 25, 27, 2.1, 3, 4, 8, 8.1, 2.6, 3.8,
  7.7,
];

/** The European VAT rate that `vat` on `net` comes to, allowing for per-line rounding; null when none does. */
export function rateOf(net: number, vat: number): number | null {
  if (net <= 0 || vat <= 0) return null;
  // Rounding per line or per rate can move the VAT a little: a cent for each 10 of them, at least two.
  const slack = Math.max(2, Math.ceil(net / 100_000));
  return EUROPEAN_VAT_RATES.find((r) => Math.abs((net * r) / 100 - vat) <= slack) ?? null;
}

/** Every evidence path currently marked as read by AI and awaiting owner confirmation. */
export function unconfirmedAiPaths(evidence: Readonly<Record<string, FieldEvidence>>): string[] {
  return Object.entries(evidence)
    .filter(([, ev]) => ev.source === 'ai')
    .map(([path]) => path)
    .sort();
}

/** Whether a dossier still carries any unconfirmed AI-read field (or an unconfirmed AI receipt suggestion). */
export function hasUnconfirmedAiFields(dossier: {
  evidence: Readonly<Record<string, FieldEvidence>>;
  aiRead?: {
    unconfirmedFields?: readonly string[] | null;
    receipt?: FinanceAiReceiptSuggestion | null;
  } | null;
  receipt?: unknown;
}): boolean {
  if (Object.values(dossier.evidence).some((ev) => ev.source === 'ai')) return true;
  if ((dossier.aiRead?.unconfirmedFields?.length ?? 0) > 0) return true;
  // A receipt photo with an AI receipt suggestion that the owner hasn't saved as a typed receipt yet.
  if (dossier.aiRead?.receipt && dossier.aiRead.receipt.fields.length > 0 && !dossier.receipt) return true;
  return false;
}

/**
 * Converts AI-marked evidence entries to `person` once the owner confirms them. When `paths` is omitted, confirms
 * every remaining AI field on the dossier.
 */
export function confirmAiEvidence(
  evidence: Readonly<Record<string, FieldEvidence>>,
  paths?: readonly string[],
): Record<string, FieldEvidence> {
  const only = paths ? new Set(paths) : null;
  const next: Record<string, FieldEvidence> = {};
  for (const [path, ev] of Object.entries(evidence)) {
    if (ev.source === 'ai' && (!only || only.has(path))) {
      next[path] = { ...ev, source: 'person' };
    } else {
      next[path] = ev;
    }
  }
  return next;
}

/** Sources AI reading must never overwrite: owner-confirmed values and structured e-invoices. */
function isProtectedSource(ev: FieldEvidence | undefined): boolean {
  return ev?.source === 'person' || ev?.source === 'ubl';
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

/** Checks whether reported invoice or receipt totals add up at valid European VAT rates. */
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
    const parts = receiptParts(synth);
    if (!parts.ok) return parts.reason;
    if (receipt.vat.kind === 'amounts' && receipt.vat.parts.length > 0) {
      // Every VAT line's implied net + VAT must fit within the receipt's total (within rounding).
      let impliedGross = 0;
      for (const p of receipt.vat.parts) {
        const rateNum = Number(p.rate);
        if (p.vat === 0) continue;
        const base = Math.round((p.vat * 100) / rateNum);
        impliedGross += base + p.vat;
      }
      // If there is only positive VAT (no 0% goods left over), implied gross should not exceed total by more than slack.
      const slack = Math.max(3, Math.ceil(receipt.total / 50_000));
      if (impliedGross > receipt.total + slack) return 'sums_mismatch';
      // For a single-rate receipt where VAT > 0, if net = total - vat, check if net fits that rate or leaves 0% portion.
      if (receipt.vat.parts.length === 1) {
        const only = receipt.vat.parts[0];
        if (only && only.vat > 0) {
          const net = receipt.total - only.vat;
          // If VAT exceeds what the stated rate could produce even on the entire receipt, it can't add up.
          const maxVatForTotal = percentOf(net, only.rate);
          if (only.vat > maxVatForTotal + slack) return 'sums_mismatch';
        }
      }
    }
  }

  // Invoice totals: net + vat === gross, lines sum to net, vat[] sums to net/vat and matches rates.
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
        if (Math.abs(percentOf(v.base, v.rate) - v.vat) > 1) return 'sums_mismatch';
      } else if (v.base > 0 && v.vat > 0 && rateOf(v.base, v.vat) === null) {
        return 'vat_rate_unknown';
      }
    }
  } else if (
    fields.totalNet !== null &&
    fields.totalVat !== null &&
    fields.totalNet > 0 &&
    fields.totalVat > 0
  ) {
    // Single combined total without a multi-rate breakdown: must fit a real European VAT rate (same as PDF reader).
    if (rateOf(fields.totalNet, fields.totalVat) === null) return 'vat_rate_unknown';
  }

  return 'ok';
}

export interface ApplyAiReportInput {
  existingKind: DossierKind;
  existingFields: InvoiceFields;
  existingEvidence: Readonly<Record<string, FieldEvidence>>;
  isReceipt: boolean;
  baseCurrency: string;
  documentId: string;
  report: FinanceDocumentReportInput;
}

export interface ApplyAiReportResult {
  unreadable: boolean;
  kind: DossierKind;
  fields: InvoiceFields;
  evidence: Record<string, FieldEvidence>;
  receipt: FinanceAiReceiptSuggestion | null;
  totalsCheck: FinanceAiTotalsCheck;
  unconfirmedFields: string[];
  changedCount: number;
}

/**
 * Merges a model's `finance_document_report` into a dossier's fields and evidence.
 * - Never overwrites fields already confirmed by the owner (`person`) or read from UBL (`ubl`).
 * - Every field written by AI gets `evidence[path] = { source: 'ai', documentId, page, path: null, text }`.
 * - Verifies totals against the PDF reader's European VAT-rate and sum rules (`checkAiTotals`).
 */
export function applyFinanceAiReport(input: ApplyAiReportInput): ApplyAiReportResult {
  const { existingKind, existingFields, existingEvidence, isReceipt, baseCurrency, documentId, report } =
    input;
  const evidence: Record<string, FieldEvidence> = { ...existingEvidence };
  if (report.unreadable) {
    return {
      unreadable: true,
      kind: existingKind,
      fields: existingFields,
      evidence,
      receipt: null,
      totalsCheck: 'ok',
      unconfirmedFields: unconfirmedAiPaths(evidence),
      changedCount: 0,
    };
  }

  const pages = report.fieldPages ?? {};
  const texts = report.fieldTexts ?? {};
  const fields: InvoiceFields = {
    ...emptyInvoiceFields(),
    ...existingFields,
    supplier: { ...existingFields.supplier },
    buyer: { ...existingFields.buyer },
    vat: [...existingFields.vat],
    lines: [...existingFields.lines],
  };

  let changedCount = 0;
  const markAi = (path: string) => {
    if (path.length > 60) return;
    evidence[path] = {
      source: 'ai',
      documentId,
      page: pages[path] ?? null,
      path: null,
      text: cleanText(texts[path], 300),
    };
    changedCount += 1;
  };
  const canWrite = (path: string) => !isProtectedSource(evidence[path]);

  // 1. Normalize receipt suggestion (if receipt document or report supplied receipt fields).
  const rf = report.fields;
  const rr = report.receipt;
  let receiptSuggestion: FinanceAiReceiptSuggestion | null = null;
  if (isReceipt || rr) {
    const recFields: string[] = [];
    const shop = cleanText(rr?.shop ?? rf?.supplier?.name, 200);
    const date = cleanDate(rr?.date ?? rf?.issueDate);
    const total = rr?.total ?? rf?.totalGross ?? null;
    let vat: ReceiptVat | null = rr?.vat ?? null;
    if (!vat && rf?.vat && rf.vat.length > 0) {
      const nlParts = rf.vat
        .filter((v) => (v.rate === '21' || v.rate === '9') && v.vat >= 0)
        .slice(0, 2)
        .map((v) => ({ rate: v.rate as ReceiptRate, vat: v.vat }));
      if (nlParts.length > 0) vat = { kind: 'amounts', parts: nlParts };
    } else if (!vat && total !== null && rf?.totalVat !== null && rf?.totalVat !== undefined) {
      if (rf.totalVat === 0) {
        vat = { kind: 'none' };
      } else if (total > rf.totalVat) {
        const inferred = rateOf(total - rf.totalVat, rf.totalVat);
        if (inferred === 21 || inferred === 9) {
          vat = { kind: 'amounts', parts: [{ rate: String(inferred) as ReceiptRate, vat: rf.totalVat }] };
        }
      }
    }

    if (shop) recFields.push('shop');
    if (date) recFields.push('date');
    if (total !== null && total > 0) recFields.push('total');
    if (vat) recFields.push('vat');
    if (rr?.bought) recFields.push('bought');
    if (typeof rr?.horeca === 'boolean') recFields.push('horeca');
    if (rr?.giftFor) recFields.push('giftFor');
    if (typeof rr?.hotelFood === 'number') recFields.push('hotelFood');
    if (rr?.stay) recFields.push('stay');
    if (typeof rr?.shopAddress === 'boolean') recFields.push('shopAddress');
    if (typeof rr?.abroad === 'boolean') recFields.push('abroad');

    if (recFields.length > 0) {
      receiptSuggestion = {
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
        fields: recFields,
      };
    }
  }

  // 2. Apply document fields (from `report.fields`, falling back to `receiptSuggestion` for receipts).
  const docType =
    rf?.documentType ??
    (isReceipt
      ? 'receipt'
      : report.kind === 'purchase_credit_note' || report.kind === 'sales_credit_note'
        ? 'credit_note'
        : report.kind === 'purchase_invoice' || report.kind === 'sales_invoice'
          ? 'invoice'
          : undefined);
  if (docType && docType !== 'unknown' && canWrite('documentType')) {
    fields.documentType = docType;
    markAi('documentType');
  }

  const invoiceNumber = cleanText(rf?.invoiceNumber, 80);
  if (invoiceNumber && canWrite('invoiceNumber')) {
    fields.invoiceNumber = invoiceNumber;
    markAi('invoiceNumber');
  }

  const issueDate = cleanDate(rf?.issueDate ?? receiptSuggestion?.date);
  if (issueDate && canWrite('issueDate')) {
    fields.issueDate = issueDate;
    markAi('issueDate');
  }

  const dueDate = cleanDate(rf?.dueDate);
  if (dueDate && canWrite('dueDate')) {
    fields.dueDate = dueDate;
    markAi('dueDate');
  }

  const currency =
    cleanCurrency(rf?.currency) ??
    (receiptSuggestion?.total !== null && receiptSuggestion?.total !== undefined
      ? cleanCurrency(baseCurrency)
      : null);
  if (currency && canWrite('currency')) {
    fields.currency = currency;
    markAi('currency');
  }

  const applyParty = (side: 'supplier' | 'buyer', src: NonNullable<typeof rf>['supplier']) => {
    const fallbackName = side === 'supplier' ? receiptSuggestion?.shop : null;
    const target: InvoiceParty = fields[side];
    const name = cleanText(src?.name ?? fallbackName, 200);
    if (name && canWrite(`${side}.name`)) {
      target.name = name;
      markAi(`${side}.name`);
    }
    const vatId = normalizeVatId(src?.vatId);
    if (vatId && vatId.length <= 20 && canWrite(`${side}.vatId`)) {
      target.vatId = vatId;
      markAi(`${side}.vatId`);
    }
    const regId = normalizeRegistrationId(src?.registrationId);
    if (regId && regId.length <= 40 && canWrite(`${side}.registrationId`)) {
      target.registrationId = regId;
      markAi(`${side}.registrationId`);
    }
    const iban = cleanIban(src?.iban);
    if (iban && canWrite(`${side}.iban`)) {
      target.iban = iban;
      markAi(`${side}.iban`);
    }
    const email = cleanText(src?.email, 200);
    if (email && canWrite(`${side}.email`)) {
      target.email = email;
      markAi(`${side}.email`);
    }
    if (src?.address && canWrite(`${side}.address`)) {
      const addr = {
        street: cleanText(src.address.street, 200),
        postcode: cleanText(src.address.postcode, 20),
        city: cleanText(src.address.city, 100),
        country: src.address.country ? src.address.country.trim().toUpperCase().slice(0, 2) : null,
      };
      if (addr.street || addr.postcode || addr.city || addr.country) {
        target.address = {
          ...addr,
          country: addr.country && /^[A-Z]{2}$/.test(addr.country) ? addr.country : null,
        };
        markAi(`${side}.address`);
      }
    }
  };
  applyParty('supplier', rf?.supplier);
  applyParty('buyer', rf?.buyer);

  // Amounts: keep amountDue apart from totalGross (as the PDF reader does).
  let net = rf?.totalNet ?? null;
  let vatTotal = rf?.totalVat ?? null;
  const gross = rf?.totalGross ?? receiptSuggestion?.total ?? null;
  const amountDue = rf?.amountDue ?? null;

  // Derive receipt vatTotal/net when receipt reported explicit VAT amounts and fields omitted them.
  if (vatTotal === null && receiptSuggestion?.vat) {
    if (receiptSuggestion.vat.kind === 'none') {
      vatTotal = 0;
    } else if (receiptSuggestion.vat.kind === 'amounts') {
      vatTotal = sumMinor(receiptSuggestion.vat.parts.map((p) => p.vat));
    }
  }
  // Derive net from gross - vat ONLY when gross & vat are positive and net was omitted (checked against rates below).
  if (net === null && gross !== null && vatTotal !== null && gross >= vatTotal && vatTotal >= 0) {
    const candidateNet = gross - vatTotal;
    if (vatTotal === 0 || rateOf(candidateNet, vatTotal) !== null || (rf?.vat && rf.vat.length > 0)) {
      net = candidateNet;
    }
  }

  if (net !== null && canWrite('totalNet')) {
    fields.totalNet = net;
    markAi('totalNet');
  }
  if (vatTotal !== null && canWrite('totalVat')) {
    fields.totalVat = vatTotal;
    markAi('totalVat');
  }
  if (gross !== null && canWrite('totalGross')) {
    fields.totalGross = gross;
    markAi('totalGross');
  }
  if (amountDue !== null && canWrite('amountDue')) {
    fields.amountDue = amountDue;
    markAi('amountDue');
  }

  // VAT breakdown rows.
  if (
    rf?.vat &&
    rf.vat.length > 0 &&
    !Object.keys(evidence).some((k) => k.startsWith('vat.') && isProtectedSource(evidence[k]))
  ) {
    const cleanedVat: InvoiceVatAmount[] = [];
    for (const v of rf.vat.slice(0, 10)) {
      const rate = cleanVatRate(v.rate);
      const parsed = InvoiceVatAmountSchema.safeParse({ rate, base: v.base, vat: v.vat, vatCode: null });
      if (parsed.success) cleanedVat.push(parsed.data);
    }
    if (cleanedVat.length > 0) {
      fields.vat = cleanedVat;
      cleanedVat.forEach((_, i) => {
        markAi(`vat.${i}.base`);
        markAi(`vat.${i}.vat`);
        if (cleanedVat[i]?.rate) markAi(`vat.${i}.rate`);
      });
    }
  } else if (
    fields.vat.length === 0 &&
    fields.totalNet !== null &&
    fields.totalVat !== null &&
    fields.totalNet > 0 &&
    fields.totalVat > 0
  ) {
    const matched = rateOf(fields.totalNet, fields.totalVat);
    if (matched !== null) {
      fields.vat = [{ rate: String(matched), base: fields.totalNet, vat: fields.totalVat, vatCode: null }];
      markAi('vat.0.base');
      markAi('vat.0.vat');
      markAi('vat.0.rate');
    }
  }

  // Line items.
  if (
    rf?.lines &&
    rf.lines.length > 0 &&
    !Object.keys(evidence).some((k) => k.startsWith('lines.') && isProtectedSource(evidence[k]))
  ) {
    const cleanedLines: InvoiceLineItem[] = [];
    for (const l of rf.lines.slice(0, 200)) {
      const desc = cleanText(l.description, 300);
      if (!desc) continue;
      const parsed = InvoiceLineItemSchema.safeParse({
        description: desc,
        quantity: cleanText(l.quantity, 20),
        net: l.net,
        rate: cleanVatRate(l.rate),
      });
      if (parsed.success) cleanedLines.push(parsed.data);
    }
    if (cleanedLines.length > 0) {
      fields.lines = cleanedLines;
      markAi('lines.0.description');
    }
  }

  const paymentReference = cleanText(rf?.paymentReference, 140);
  if (paymentReference && canWrite('paymentReference')) {
    fields.paymentReference = paymentReference;
    markAi('paymentReference');
  }

  const credited = cleanText(rf?.creditedInvoiceNumber, 80);
  if (credited && canWrite('creditedInvoiceNumber')) {
    fields.creditedInvoiceNumber = credited;
    markAi('creditedInvoiceNumber');
  }

  // Keep receipt kind for receipts; otherwise allow AI to refine `other` to a specific kind.
  const kind: DossierKind = isReceipt
    ? 'receipt'
    : existingKind === 'other' && report.kind
      ? report.kind
      : existingKind;

  const totalsCheck = checkAiTotals({ fields, receipt: receiptSuggestion });
  const unconfirmedFields = unconfirmedAiPaths(evidence);

  return {
    unreadable: changedCount === 0 && receiptSuggestion === null,
    kind,
    fields,
    evidence,
    receipt: receiptSuggestion,
    totalsCheck,
    unconfirmedFields,
    changedCount,
  };
}
