/**
 * Reading an archived document into fields (docs/architecture/finance.md), outside any transaction: a UBL invoice by
 * its elements, a PDF by its text page by page (the PDF reader's worker, with its own heap and time limits), and
 * nothing else. There is no OCR and no AI: a scan or a picture has no text and waits for the owner. The bytes are
 * untrusted: the size is checked again, nothing is fetched while parsing, and whatever goes wrong becomes a fixed
 * reason (`DossierProblem`), never a crash.
 */
import {
  type DossierProblem,
  FINANCE_DOCUMENT_MAX_BYTES,
  FieldEvidence,
  type InvoiceFields,
  InvoiceFields as InvoiceFieldsSchema,
  InvoiceLineItem,
  InvoiceParty,
  InvoiceVatAmount,
} from '@whombat/core';
import { emptyInvoiceFields } from '@whombat/core/finance';
import type { z } from 'zod';
import { type PdfRead, readPdf } from '../../connectors/pdf-read';
import type { Services } from '../../services';
import { type FinanceDocumentRow, financeArchive } from '../archive';
import { guessPdfFields } from '../formats/pdf-fields';
import type { KnownBusiness } from '../formats/pdf-parties';
import { parseUbl, UblError } from '../formats/ubl';
import { type RoutingAdministration, routingAdministrations } from '../routing/facts';

/** Which reader made a dossier's fields, kept on the dossier so a later, better reader knows what to read again. */
export const EXTRACTORS = { ubl: 'ubl-1', pdf: 'pdf-text-8', none: 'none-1' } as const;

/** The most text kept of one PDF, all pages together. */
export const PDF_TEXT_MAX_CHARS = 400_000;

/** What reading a document gave. */
export interface Extraction {
  format: 'ubl' | 'pdf' | 'image' | 'other';
  /** The fields read, or null when nothing could be (a scan, a broken file). */
  fields: InvoiceFields | null;
  evidence: Record<string, FieldEvidence>;
  /** The text of each page (page 1 first), for a PDF that has text. */
  pages: string[];
  /** How many pages it has, when it could be opened. */
  pageCount: number | null;
  problem: DossierProblem | null;
  extractor: string;
}

export interface ReadDeps {
  readPdf?: (bytes: Uint8Array, maxChars: number) => Promise<PdfRead>;
  /** The owner's businesses, so a PDF that names one is read with it as a party (`formats/pdf-fields.ts`). */
  known?: readonly KnownBusiness[];
}

/**
 * The owner's businesses as the PDF reader knows them: VAT ids (the VAT tax number too), KvK numbers, names and
 * addresses.
 */
export function knownBusinesses(admins: readonly RoutingAdministration[]): KnownBusiness[] {
  return admins.map((a) => ({
    vatIds: [a.vatId, a.vatTaxNumber].filter((v): v is string => !!v),
    registrationIds: a.registrationId ? [a.registrationId] : [],
    names: [a.legalName, ...a.formerNames.map((f) => f.name), ...a.tradeNames],
    addresses: a.addresses,
  }));
}

const XML_TYPES = new Set(['application/xml', 'text/xml']);

/** What kind of file a document is, by its stored media type (worked out from its bytes and name as it arrived). */
export function documentFormat(
  row: Pick<FinanceDocumentRow, 'mediaType' | 'originalName'>,
): Extraction['format'] {
  const type = row.mediaType.toLowerCase();
  if (type === 'application/pdf') return 'pdf';
  if (XML_TYPES.has(type) || /\.xml$/i.test(row.originalName)) return 'ubl';
  if (type.startsWith('image/')) return 'image';
  return 'other';
}

const failed = (format: Extraction['format'], problem: DossierProblem, pageCount: number | null = null) =>
  ({
    format,
    fields: null,
    evidence: {},
    pages: [],
    pageCount,
    problem,
    extractor: EXTRACTORS.none,
  }) satisfies Extraction;

/** The archived bytes, or null when the file is missing; at most the archive's limit. */
async function archivedBytes(services: Services, row: FinanceDocumentRow): Promise<Uint8Array | null> {
  const stream = await financeArchive(services).open(row.path);
  if (!stream) return null;
  const chunks: Buffer[] = [];
  let size = 0;
  try {
    for await (const chunk of stream) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
      size += buf.byteLength;
      if (size > FINANCE_DOCUMENT_MAX_BYTES) throw new RangeError('too large');
      chunks.push(buf);
    }
  } finally {
    stream.destroy();
  }
  return new Uint8Array(Buffer.concat(chunks));
}

/** Reads one archived document. Never throws for what the file holds; a missing original is `missing_file`. */
export async function readFinanceDocument(
  services: Services,
  row: FinanceDocumentRow,
  deps: ReadDeps = {},
): Promise<Extraction> {
  const format = documentFormat(row);
  if (row.size > FINANCE_DOCUMENT_MAX_BYTES) return failed(format, 'too_large');
  if (format === 'image') return failed(format, 'no_text');
  if (format === 'other') return failed(format, 'unsupported_type');
  let bytes: Uint8Array | null;
  try {
    bytes = await archivedBytes(services, row);
  } catch (err) {
    return failed(format, err instanceof RangeError ? 'too_large' : 'missing_file');
  }
  if (!bytes) return failed(format, 'missing_file');
  if (format === 'ubl') return readUbl(bytes, row.id);
  const known = deps.known ?? knownBusinesses(await routingAdministrations(services.db, row.burrowId));
  return readPdfDocument(bytes, row.id, { ...deps, known });
}

/**
 * Reads a document's bytes before they are stored (the mail intake asks what it is before it keeps it). The same reading
 * as an archived document's; its evidence names no document, since there is none yet.
 */
export async function readDocumentBytes(
  file: Pick<FinanceDocumentRow, 'mediaType' | 'originalName'>,
  bytes: Uint8Array,
  deps: ReadDeps = {},
): Promise<Extraction> {
  const format = documentFormat(file);
  if (bytes.byteLength > FINANCE_DOCUMENT_MAX_BYTES) return failed(format, 'too_large');
  if (format === 'image') return failed(format, 'no_text');
  if (format === 'other') return failed(format, 'unsupported_type');
  return format === 'ubl' ? readUbl(bytes, null) : readPdfDocument(bytes, null, deps);
}

/** A UBL invoice or credit note: its fields with the element each came from. Embedded files are left inside it. */
export function readUbl(bytes: Uint8Array, documentId: string | null): Extraction {
  try {
    const ubl = parseUbl(bytes, { maxAttachmentBytes: 0 });
    const fields = cleanFields(ubl.fields);
    return {
      format: 'ubl',
      fields,
      evidence: cleanEvidence(ubl.evidence, documentId),
      pages: [],
      pageCount: 0,
      problem: null,
      extractor: EXTRACTORS.ubl,
    };
  } catch (err) {
    if (err instanceof UblError) {
      if (err.code === 'not_ubl') return failed('ubl', 'not_ubl', 0);
      if (err.code === 'too_large') return failed('ubl', 'too_large');
    }
    return failed('ubl', 'xml_malformed');
  }
}

/** A PDF: its text page by page, and a first guess at the fields from it with the page each came from. */
export async function readPdfDocument(
  bytes: Uint8Array,
  documentId: string | null,
  deps: ReadDeps = {},
): Promise<Extraction> {
  let reply: PdfRead;
  try {
    reply = await (deps.readPdf ?? readPdf)(bytes, PDF_TEXT_MAX_CHARS);
  } catch {
    reply = { ok: false, why: 'broken' };
  }
  if (!reply.ok)
    return failed(
      'pdf',
      reply.why === 'password' ? 'pdf_password' : reply.why === 'too_slow' ? 'pdf_too_slow' : 'pdf_broken',
    );
  const pages = (reply.pageTexts ?? []).map((t) => t ?? '');
  if (!pages.some((t) => t.trim())) return failed('pdf', 'no_text', reply.pages);
  let fields: InvoiceFields;
  let evidence: Record<string, FieldEvidence> = {};
  try {
    const guess = guessPdfFields(pages, reply.pageRows ?? [], deps.known ?? []);
    fields = cleanFields(guess.fields);
    evidence = cleanEvidence(guess.evidence, documentId);
  } catch {
    fields = emptyInvoiceFields();
  }
  return {
    format: 'pdf',
    fields,
    evidence,
    pages,
    pageCount: reply.pages,
    problem: null,
    extractor: EXTRACTORS.pdf,
  };
}

function keep<T extends z.ZodType>(schema: T, value: unknown, fallback: z.output<T>): z.output<T> {
  const parsed = schema.safeParse(value);
  return parsed.success ? parsed.data : fallback;
}

/**
 * Fields as the contract allows them: a value a reader produced that doesn't fit (an IBAN of the wrong shape, a rate
 * written oddly) is left empty rather than refusing the whole document.
 */
export function cleanFields(fields: InvoiceFields): InvoiceFields {
  const whole = InvoiceFieldsSchema.safeParse(fields);
  if (whole.success) return whole.data;
  const empty = emptyInvoiceFields();
  const shape = InvoiceFieldsSchema.shape;
  const party = (p: unknown) => {
    const blank = empty.supplier;
    const src = (p && typeof p === 'object' ? p : {}) as Record<string, unknown>;
    const out = { ...blank };
    for (const key of Object.keys(blank) as (keyof typeof blank)[])
      (out as Record<string, unknown>)[key] = keep(InvoiceParty.shape[key], src[key], blank[key] as never);
    return out;
  };
  return {
    documentType: keep(shape.documentType, fields.documentType, empty.documentType),
    invoiceNumber: keep(shape.invoiceNumber, fields.invoiceNumber, null),
    issueDate: keep(shape.issueDate, fields.issueDate, null),
    dueDate: keep(shape.dueDate, fields.dueDate, null),
    currency: keep(shape.currency, fields.currency, null),
    supplier: party(fields.supplier),
    buyer: party(fields.buyer),
    totalNet: keep(shape.totalNet, fields.totalNet, null),
    totalVat: keep(shape.totalVat, fields.totalVat, null),
    totalGross: keep(shape.totalGross, fields.totalGross, null),
    amountDue: keep(shape.amountDue, fields.amountDue, null),
    vat: (Array.isArray(fields.vat) ? fields.vat : [])
      .filter((v) => InvoiceVatAmount.safeParse(v).success)
      .slice(0, 10),
    lines: (Array.isArray(fields.lines) ? fields.lines : [])
      .filter((l) => InvoiceLineItem.safeParse(l).success)
      .slice(0, 200),
    paymentReference: keep(shape.paymentReference, fields.paymentReference, null),
    creditedInvoiceNumber: keep(shape.creditedInvoiceNumber, fields.creditedInvoiceNumber, null),
  };
}

/** Evidence pointing into this document, without entries that don't fit the contract. */
export function cleanEvidence(
  evidence: Record<string, FieldEvidence>,
  documentId: string | null,
): Record<string, FieldEvidence> {
  const out: Record<string, FieldEvidence> = {};
  for (const [field, value] of Object.entries(evidence)) {
    if (field.length > 60) continue;
    const parsed = FieldEvidence.safeParse({ ...value, documentId });
    if (parsed.success) out[field] = parsed.data;
  }
  return out;
}

/** Attaches the stored document's id to every evidence entry of an extraction read before storage. */
export function withEvidenceDocumentId(extraction: Extraction, documentId: string): Extraction {
  return { ...extraction, evidence: cleanEvidence(extraction.evidence, documentId) };
}
