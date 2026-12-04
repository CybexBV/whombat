/**
 * UBL 2.1 invoices and credit notes (and their Dutch SI-UBL and Peppol BIS forms, which are UBL with rules on top) as
 * the fields of a dossier, with the path each value came from and the files the invoice carries inside it (most often
 * the PDF a person reads). Nothing in the file is followed: no schema, no link, no external reference.
 *
 * Amounts are read in the document's currency only, to its own decimals: an amount saying another currency, a currency
 * whose decimals Whombat doesn't know, or more decimals than the currency has leave the amounts unread, so the dossier
 * waits for a person instead of booking a figure in the wrong unit. The VAT is the tax total in the document's
 * currency (a second one in the accounting currency is left alone).
 */

import {
  FINANCE_DOCUMENT_MAX_BYTES,
  type FieldEvidence,
  type InvoiceFields,
  type InvoiceParty,
  type InvoiceVatAmount,
  type PostalAddress,
  type VatCode,
} from '@whombat/core';
import {
  decimalToMinor,
  dutchRateCode,
  emptyInvoiceFields,
  isCalendarDate,
  isEuCountry,
  isValidIban,
  knownCurrencyExponent,
  normalizeIban,
  normalizeVatId,
  partyCountry,
} from '@whombat/core/finance';
import { attr, kid, kids, kidsAt, parseXml, pathOf, textOf, type XmlElement, XmlError } from './xml';

export class UblError extends Error {
  constructor(readonly code: 'not_ubl' | XmlError['code']) {
    super(`ubl ${code}`);
    this.name = 'UblError';
  }
}

export interface UblAttachment {
  /** A file name of its own, without folders. */
  name: string;
  mediaType: string;
  bytes: Uint8Array;
  /** The id the invoice gives it, if any. */
  reference: string | null;
  /** Where it sits in the invoice. */
  path: string;
}

export interface UblDocument {
  fields: InvoiceFields;
  /** Keyed by field path (`buyer.vatId`, `vat.0.base`). */
  evidence: Record<string, FieldEvidence>;
  attachments: UblAttachment[];
  /** The rules the invoice says it follows (SI-UBL, Peppol BIS), as written. */
  customizationId: string | null;
  profileId: string | null;
  /** More lines than a dossier keeps (200) were left out. */
  linesCut: boolean;
  /** Embedded files beyond the size limit were left out. */
  attachmentsCut: boolean;
}

const LINES_MAX = 200;
const VAT_MAX = 10;

const clip = (value: string | null, max: number): string | null =>
  value === null ? null : value.length > max ? value.slice(0, max) : value;

/** Read a UBL invoice or credit note. Throws `UblError` for a file that isn't one. */
export function parseUbl(
  input: string | Uint8Array,
  options: { maxAttachmentBytes?: number } = {},
): UblDocument {
  let root: XmlElement;
  try {
    root = parseXml(input);
  } catch (error) {
    if (error instanceof XmlError) throw new UblError(error.code);
    throw error;
  }
  if (root.local !== 'Invoice' && root.local !== 'CreditNote') throw new UblError('not_ubl');
  const credit = root.local === 'CreditNote';
  const evidence: Record<string, FieldEvidence> = {};
  const note = (field: string, element: XmlElement | null, text?: string | null) => {
    if (!element) return;
    evidence[field] = {
      source: 'ubl',
      documentId: null,
      page: null,
      path: pathOf(element),
      text: clip(text ?? textOf(element), 300),
    };
  };
  const read = (field: string, element: XmlElement | null, max: number): string | null => {
    const value = clip(textOf(element), max);
    if (value !== null) note(field, element, value);
    return value;
  };

  const fields = emptyInvoiceFields();
  const typeCode = kid(root, credit ? 'CreditNoteTypeCode' : 'InvoiceTypeCode');
  fields.documentType = credit || textOf(typeCode) === '381' ? 'credit_note' : 'invoice';
  note('documentType', typeCode ?? root, root.local);
  fields.invoiceNumber = read('invoiceNumber', kid(root, 'ID'), 80);
  fields.issueDate = readDate('issueDate', kid(root, 'IssueDate'), note);
  const due = kid(root, 'DueDate') ?? kidsAt(root, 'PaymentMeans', 'PaymentDueDate')[0] ?? null;
  fields.dueDate = readDate('dueDate', due, note);
  // When the goods were delivered, else the end of the period the services cover: the ICP listing dates a supply by it.
  const supplied = kid(root, 'Delivery', 'ActualDeliveryDate') ?? kid(root, 'InvoicePeriod', 'EndDate');
  if (supplied) fields.supplyDate = readDate('supplyDate', supplied, note);
  const currencyElement = kid(root, 'DocumentCurrencyCode');
  const currency = (
    textOf(currencyElement) ?? attr(kid(root, 'LegalMonetaryTotal', 'PayableAmount'), 'currencyID')
  )
    ?.trim()
    .toUpperCase();
  fields.currency = currency && /^[A-Z]{3}$/.test(currency) ? currency : null;
  if (fields.currency)
    note('currency', currencyElement ?? kid(root, 'LegalMonetaryTotal', 'PayableAmount'), currency);
  const exponent = knownCurrencyExponent(fields.currency);
  // Set when an amount says another currency than the document: then none of its amounts can be trusted.
  let otherCurrency = false;
  const amount = (field: string, element: XmlElement | null): number | null => {
    if (!element) return null;
    const unit = attr(element, 'currencyID')?.trim().toUpperCase();
    if (unit && unit !== fields.currency) {
      otherCurrency = true;
      return null;
    }
    const value = exponent === null ? null : ublAmount(textOf(element), exponent);
    if (value !== null) note(field, element);
    return value;
  };

  const supplierParty = kid(root, 'AccountingSupplierParty', 'Party');
  const buyerParty = kid(root, 'AccountingCustomerParty', 'Party');
  fields.supplier = party('supplier', supplierParty, note);
  fields.buyer = party('buyer', buyerParty, note);
  const payee = kidsAt(root, 'PaymentMeans', 'PayeeFinancialAccount', 'ID').find((e) =>
    isValidIban(textOf(e)),
  );
  if (payee) {
    fields.supplier.iban = normalizeIban(textOf(payee));
    note('supplier.iban', payee);
  }
  const payer = kidsAt(root, 'PaymentMeans', 'PaymentMandate', 'PayerFinancialAccount', 'ID').find((e) =>
    isValidIban(textOf(e)),
  );
  if (payer) {
    fields.buyer.iban = normalizeIban(textOf(payer));
    note('buyer.iban', payer);
  }

  const totals = kid(root, 'LegalMonetaryTotal');
  fields.totalNet = amount('totalNet', kid(totals, 'TaxExclusiveAmount'));
  fields.totalGross = amount('totalGross', kid(totals, 'TaxInclusiveAmount'));
  fields.amountDue = amount('amountDue', kid(totals, 'PayableAmount'));
  // Two tax totals when the VAT is also given in the accounting currency: the document currency's counts. One without
  // a currency counts only when it is the only one; a total in another currency is never taken for it.
  const taxTotals = kids(root, 'TaxTotal');
  const unitOf = (t: XmlElement) => attr(kid(t, 'TaxAmount'), 'currencyID')?.trim().toUpperCase() ?? null;
  const taxTotal =
    taxTotals.find((t) => fields.currency !== null && unitOf(t) === fields.currency) ??
    (taxTotals.length === 1 && taxTotals[0] && unitOf(taxTotals[0]) === null ? taxTotals[0] : null);
  fields.totalVat = amount('totalVat', kid(taxTotal, 'TaxAmount'));
  const countries = { supplier: countryOf(fields.supplier), buyer: countryOf(fields.buyer) };
  fields.vat = kids(taxTotal, 'TaxSubtotal')
    .slice(0, VAT_MAX)
    .flatMap((subtotal, i): InvoiceVatAmount[] => {
      const base = amount(`vat.${i}.base`, kid(subtotal, 'TaxableAmount'));
      const vat = amount(`vat.${i}.vat`, kid(subtotal, 'TaxAmount'));
      if (base === null || vat === null) return [];
      const category = kid(subtotal, 'TaxCategory');
      const percent = kid(category, 'Percent') ?? kid(subtotal, 'Percent');
      const rate = vatRate(textOf(percent));
      if (rate !== null) note(`vat.${i}.rate`, percent);
      const vatCode = vatCodeFor(textOf(kid(category, 'ID')), rate, countries);
      if (vatCode) note(`vat.${i}.vatCode`, kid(category, 'ID'));
      return [{ vatCode, rate, base, vat }];
    });

  const allLines = kids(root, credit ? 'CreditNoteLine' : 'InvoiceLine');
  fields.lines = allLines.slice(0, LINES_MAX).flatMap((line, i) => {
    const net = amount(`lines.${i}.net`, kid(line, 'LineExtensionAmount'));
    if (net === null) return [];
    const item = kid(line, 'Item');
    const description = clip(textOf(kid(item, 'Name')) ?? textOf(kid(item, 'Description')) ?? '', 300) ?? '';
    const quantity = clip(textOf(kid(line, credit ? 'CreditedQuantity' : 'InvoicedQuantity')), 20);
    return [
      { description, quantity, net, rate: vatRate(textOf(kid(item, 'ClassifiedTaxCategory', 'Percent'))) },
    ];
  });
  if (otherCurrency) leaveAmountsUnread(fields, evidence);
  // An `<Invoice>` typed as a credit note (381) may write the amount credited with a minus sign. A credit note's
  // amounts are the amount credited, positive, as a `<CreditNote>` writes them; booking turns them round itself.
  const total = fields.totalGross ?? fields.amountDue ?? fields.totalNet;
  if (!credit && fields.documentType === 'credit_note' && total !== null && total < 0) negateAmounts(fields);
  fields.paymentReference = read(
    'paymentReference',
    kidsAt(root, 'PaymentMeans', 'PaymentID')[0] ?? null,
    140,
  );
  fields.creditedInvoiceNumber = read(
    'creditedInvoiceNumber',
    kid(root, 'BillingReference', 'InvoiceDocumentReference', 'ID'),
    80,
  );

  const { attachments, cut } = embedded(root, options.maxAttachmentBytes ?? FINANCE_DOCUMENT_MAX_BYTES);
  return {
    fields,
    evidence,
    attachments,
    customizationId: clip(textOf(kid(root, 'CustomizationID')), 200),
    profileId: clip(textOf(kid(root, 'ProfileID')), 200),
    linesCut: allLines.length > LINES_MAX,
    attachmentsCut: cut,
  };
}

/** Takes every amount of a document out, with where it came from: its totals, its VAT per rate and its lines. */
function leaveAmountsUnread(fields: InvoiceFields, evidence: Record<string, FieldEvidence>): void {
  fields.totalNet = null;
  fields.totalVat = null;
  fields.totalGross = null;
  fields.amountDue = null;
  fields.vat = [];
  fields.lines = [];
  for (const key of Object.keys(evidence))
    if (/^(totalNet|totalVat|totalGross|amountDue|vat\.|lines\.)/.test(key)) delete evidence[key];
}

/** Every amount of a document the other way round: its totals, its VAT per rate and its lines. */
function negateAmounts(fields: InvoiceFields): void {
  const minus = (value: number | null) => (value === null || value === 0 ? value : -value);
  fields.totalNet = minus(fields.totalNet);
  fields.totalVat = minus(fields.totalVat);
  fields.totalGross = minus(fields.totalGross);
  fields.amountDue = minus(fields.amountDue);
  fields.vat = fields.vat.map((g) => ({ ...g, base: minus(g.base) as number, vat: minus(g.vat) as number }));
  fields.lines = fields.lines.map((l) => ({ ...l, net: minus(l.net) as number }));
}

type Note = (field: string, element: XmlElement | null, text?: string | null) => void;

function readDate(field: string, element: XmlElement | null, note: Note) {
  const day = ublDay(textOf(element));
  if (day === null) return null;
  note(field, element);
  return day;
}

/**
 * A UBL date (`2027-01-05`, a time zone after it at most, ±14:00 at most) or a date-time on that day. The whole value
 * is read: a day followed by anything else (`2027-01-05GARBAGE`) isn't one, so the field stays empty for a person to
 * fill rather than hold a day the invoice never gave (its issue date picks the month it is booked in).
 */
export function ublDay(text: string | null): string | null {
  const m =
    text === null
      ? null
      : /^(\d{4}-\d{2}-\d{2})(?:T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?)?(?:Z|[+-](?:(?:0\d|1[0-3]):[0-5]\d|14:00))?$/.exec(
          text,
        );
  const day = m?.[1] ?? null;
  return isCalendarDate(day) ? day : null;
}

/**
 * A UBL amount (`1234.56`, a dot, an optional minus) in minor units. More decimals than the currency's are refused
 * rather than rounded (zeros past them are fine): an invoice's amounts are stated to the cent.
 */
export function ublAmount(text: string | null, exponent: number): number | null {
  if (!text || !/^[-+]?\d+(\.\d+)?$/.test(text)) return null;
  return decimalToMinor(text.replace(/^\+/, ''), exponent);
}

/** A percentage as the shapes write it: `21.00` → `21`, `5.50` → `5.5`; null when it isn't one. */
function vatRate(text: string | null): string | null {
  if (!text || !/^\d{1,3}(\.\d+)?$/.test(text)) return null;
  const [whole = '', fraction = ''] = text.split('.');
  const trimmed = fraction.replace(/0+$/, '');
  if (trimmed.length > 2 || Number(whole) > 99) return null;
  const rate = `${Number(whole)}${trimmed ? `.${trimmed}` : ''}`;
  return rate;
}

function party(prefix: 'supplier' | 'buyer', element: XmlElement | null, note: Note): InvoiceParty {
  const result: InvoiceParty = {
    name: null,
    vatId: null,
    registrationId: null,
    address: null,
    iban: null,
    email: null,
  };
  if (!element) return result;
  const legal = kid(element, 'PartyLegalEntity');
  const nameElement = kid(legal, 'RegistrationName') ?? kid(element, 'PartyName', 'Name');
  result.name = clip(textOf(nameElement), 200);
  if (result.name) note(`${prefix}.name`, nameElement);

  const schemes = kids(element, 'PartyTaxScheme');
  const vatScheme =
    schemes.find((s) => textOf(kid(s, 'TaxScheme', 'ID'))?.toUpperCase() === 'VAT') ??
    (schemes.length === 1 ? schemes[0] : undefined);
  const vatElement = kid(vatScheme, 'CompanyID');
  const vatId = normalizeVatId(textOf(vatElement));
  if (vatId && vatId.length <= 20) {
    result.vatId = vatId;
    note(`${prefix}.vatId`, vatElement);
  }

  // The KVK number: the legal entity's company id, or an identification or endpoint in the KVK scheme (0106). A
  // company id without a scheme counts only when it has a KVK number's shape, as it may be another country's number.
  const kvk = (e: XmlElement | null) =>
    !!e &&
    (attr(e, 'schemeID') === '0106' || (attr(e, 'schemeID') === null && /^\d{8}$/.test(textOf(e) ?? '')));
  const registration =
    [kid(legal, 'CompanyID')].find((e) => e && kvk(e)) ??
    kidsAt(element, 'PartyIdentification', 'ID').find((e) => attr(e, 'schemeID') === '0106') ??
    [kid(element, 'EndpointID')].find((e) => attr(e, 'schemeID') === '0106') ??
    null;
  result.registrationId = clip(textOf(registration), 40);
  if (result.registrationId) note(`${prefix}.registrationId`, registration);

  const postal = kid(element, 'PostalAddress');
  if (postal) {
    const street = [textOf(kid(postal, 'StreetName')), textOf(kid(postal, 'BuildingNumber'))]
      .filter(Boolean)
      .join(' ');
    const country = textOf(kid(postal, 'Country', 'IdentificationCode'))?.toUpperCase() ?? null;
    const address: PostalAddress = {
      street: clip(street || null, 200),
      postcode: clip(textOf(kid(postal, 'PostalZone')), 20),
      city: clip(textOf(kid(postal, 'CityName')), 100),
      country: country && /^[A-Z]{2}$/.test(country) ? country : null,
    };
    if (address.street || address.postcode || address.city || address.country) {
      result.address = address;
      note(
        `${prefix}.address`,
        postal,
        [address.street, address.postcode, address.city].filter(Boolean).join(', '),
      );
    }
  }

  const mail =
    kid(element, 'Contact', 'ElectronicMail') ??
    [kid(element, 'EndpointID')].find((e) => attr(e, 'schemeID') === 'EM') ??
    null;
  result.email = clip(textOf(mail), 200);
  if (result.email) note(`${prefix}.email`, mail);
  return result;
}

/** A party's country: its VAT id's prefix, which says whose VAT it charges, else its address. */
function countryOf(p: InvoiceParty): string | null {
  return partyCountry({ vatId: p.vatId, country: p.address?.country });
}

/**
 * The VAT code a UBL tax category stands for, as far as the parties' countries make it clear; null otherwise, so the
 * booking falls back on the counterparty's default or leaves it for review. Reverse charge (AE) that the countries
 * don't place stays `review`, as the PDF reader keeps reverse-charge words: the buyer owes VAT on it, so a VAT-free
 * code the counterparty taught never books it, and only a reverse-charge code it taught does. Categories (UNCL 5305):
 * S standard, Z zero, E exempt, AE reverse charge, K intra-EU supply of goods, G export outside the EU, O outside the
 * scope.
 */
export function vatCodeFor(
  category: string | null,
  rate: string | null,
  countries: { supplier: string | null; buyer: string | null },
): VatCode | null {
  const supplierNl = countries.supplier === 'NL';
  // One side must be Dutch for a Dutch code to mean anything; the other side decides EU or not.
  const ours = supplierNl || countries.buyer === 'NL';
  const other = supplierNl ? countries.buyer : countries.supplier;
  const otherInEu = isEuCountry(other) && other !== 'NL';
  const otherOutsideEu = !!other && !isEuCountry(other);
  switch (category?.toUpperCase()) {
    case 'S':
      return supplierNl ? dutchRateCode(rate) : null;
    case 'Z':
      return supplierNl ? 'nl_zero' : null;
    case 'E':
      return supplierNl ? 'nl_exempt' : null;
    case 'AE':
      if (supplierNl && countries.buyer === 'NL') return 'nl_reverse_charge';
      if (!ours) return 'review';
      return otherInEu ? 'eu_services' : otherOutsideEu ? 'non_eu_services' : 'review';
    case 'K':
      return ours && otherInEu ? 'eu_goods' : null;
    case 'G':
      return ours && otherOutsideEu ? 'non_eu_goods' : null;
    default:
      return null;
  }
}

/** The files an invoice carries inside it, base64 in `EmbeddedDocumentBinaryObject`, up to a total size. */
function embedded(root: XmlElement, maxBytes: number): { attachments: UblAttachment[]; cut: boolean } {
  const attachments: UblAttachment[] = [];
  let total = 0;
  let cut = false;
  for (const reference of kids(root, 'AdditionalDocumentReference')) {
    const object = kid(reference, 'Attachment', 'EmbeddedDocumentBinaryObject');
    if (!object) continue;
    const base64 = object.text.replace(/\s+/g, '');
    if (!base64 || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) continue;
    if (total + Math.floor((base64.length * 3) / 4) > maxBytes) {
      cut = true;
      continue;
    }
    const bytes = new Uint8Array(Buffer.from(base64, 'base64'));
    total += bytes.byteLength;
    const mediaType = (attr(object, 'mimeCode') ?? 'application/octet-stream').toLowerCase().slice(0, 100);
    attachments.push({
      name: fileName(attr(object, 'filename'), mediaType, attachments.length + 1),
      mediaType,
      bytes,
      reference: clip(textOf(kid(reference, 'ID')), 200),
      path: pathOf(object),
    });
  }
  return { attachments, cut };
}

const EXTENSIONS: Readonly<Record<string, string>> = {
  'application/pdf': 'pdf',
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'text/csv': 'csv',
  'application/xml': 'xml',
  'text/xml': 'xml',
};

/** The file's own name without any folder in it, or one made from its type. */
function fileName(given: string | null, mediaType: string, n: number): string {
  // Control characters are dropped one by one: a file name shows them nowhere.
  const base = Array.from(given?.split(/[\\/]/).pop() ?? '')
    .filter((c) => c.charCodeAt(0) > 0x1f && c.charCodeAt(0) !== 0x7f)
    .join('')
    .trim();
  if (base && base !== '.' && base !== '..') return base.slice(0, 255);
  return `attachment-${n}.${EXTENSIONS[mediaType] ?? 'bin'}`;
}
