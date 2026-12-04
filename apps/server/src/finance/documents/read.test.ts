import { readFileSync } from 'node:fs';
import { emptyInvoiceFields } from '@whombat/core/finance';
import { describe, expect, it } from 'vitest';
import { minimalPdfPages } from '../../test/pdf';
import { changedPaths } from './commands';
import {
  cleanFields,
  documentFormat,
  readDocumentBytes,
  readPdfDocument,
  readUbl,
  withEvidenceDocumentId,
} from './read';

const fixture = (name: string) =>
  new Uint8Array(readFileSync(new URL(`../formats/fixtures/${name}`, import.meta.url)));
const DOC = 'fdc_readtest0001';

/** A synthetic Dutch invoice as a two-page PDF (made-up companies and numbers). */
const INVOICE_PDF_PAGES = [
  [
    'Acme Supplies B.V.',
    'Voorbeeldstraat 1',
    '1234 AB Utrecht',
    'Factuur aan:',
    'Voorbeeld Holding B.V.',
    'Voorbeeldlaan 10',
    '1011 AA Amsterdam',
    'Uw btw-nummer: NL000099998B57',
    'Factuur',
    'Factuurnummer: INV-2026-0042',
    'Factuurdatum: 01-12-2026',
  ],
  [
    'Subtotaal EUR 1.200,00',
    'Btw 21% over EUR 1.000,00 EUR 210,00',
    'Btw 9% over EUR 200,00 EUR 18,00',
    'Totaal te betalen EUR 1.428,00',
    'Gelieve te betalen op NL91 ABNA 0417 1643 00 t.n.v. Acme Supplies B.V.',
  ],
];

describe('reading a UBL file', () => {
  it('reads an invoice with the element each field came from', () => {
    const read = readUbl(fixture('ubl-invoice.xml'), DOC);
    expect(read.problem).toBeNull();
    expect(read.fields).toMatchObject({
      documentType: 'invoice',
      invoiceNumber: 'INV-2026-0042',
      totalGross: 142800,
      buyer: { vatId: 'NL000099998B57' },
    });
    expect(read.evidence.invoiceNumber).toMatchObject({ source: 'ubl', documentId: DOC });
    expect(read.evidence.invoiceNumber?.path).toBeTruthy();
  });

  it('reads the invoice a credit note credits', () => {
    const read = readUbl(fixture('ubl-credit-note.xml'), DOC);
    expect(read.fields).toMatchObject({
      documentType: 'credit_note',
      creditedInvoiceNumber: 'INV-2026-0042',
    });
  });

  it('gives a fixed reason for XML that is broken, unsafe or something else', () => {
    const bytes = (s: string) => new TextEncoder().encode(s);
    expect(readUbl(bytes('<Invoice><cbc:ID>1</Invoice'), DOC)).toMatchObject({
      fields: null,
      problem: 'xml_malformed',
    });
    expect(
      readUbl(bytes('<?xml version="1.0"?><!DOCTYPE x [<!ENTITY a "b">]><Invoice>&a;</Invoice>'), DOC)
        .problem,
    ).toBe('xml_malformed');
    expect(readUbl(fixture('camt053-two-statements.xml'), DOC).problem).toBe('not_ubl');
    expect(readUbl(bytes(''), DOC).problem).toBe('xml_malformed');
  });
});

describe('reading a PDF', () => {
  it('reads its text page by page and guesses the fields with the page each came from', async () => {
    const read = await readPdfDocument(new Uint8Array(minimalPdfPages(INVOICE_PDF_PAGES)), DOC);
    expect(read.problem).toBeNull();
    expect(read.pageCount).toBe(2);
    expect(read.pages).toHaveLength(2);
    expect(read.fields).toMatchObject({
      invoiceNumber: 'INV-2026-0042',
      totalGross: 142800,
      buyer: { vatId: 'NL000099998B57' },
      supplier: { name: 'Acme Supplies B.V.' },
    });
    expect(read.evidence.totalGross).toMatchObject({ source: 'pdf_text', documentId: DOC, page: 2 });
  });

  it('keeps evidence before storage with a null document id and attaches the stored id on reuse', async () => {
    const bytes = new Uint8Array(minimalPdfPages(INVOICE_PDF_PAGES));
    const pre = await readDocumentBytes({ mediaType: 'application/pdf', originalName: 'invoice.pdf' }, bytes);
    expect(pre.problem).toBeNull();
    expect(pre.evidence.totalGross).toMatchObject({ source: 'pdf_text', documentId: null, page: 2 });
    const attached = withEvidenceDocumentId(pre, DOC);
    const direct = await readPdfDocument(bytes, DOC);
    expect(attached).toEqual(direct);
  });

  it('says a PDF without text can’t be read, keeping its page count', async () => {
    const read = await readPdfDocument(new Uint8Array(minimalPdfPages([[], []])), DOC);
    expect(read).toMatchObject({ fields: null, problem: 'no_text', pageCount: 2 });
  });

  it('turns every failure into a fixed reason', async () => {
    const broken = await readPdfDocument(new TextEncoder().encode('%PDF-1.4 nothing else'), DOC);
    expect(broken).toMatchObject({ fields: null, problem: 'pdf_broken' });
    const bytes = new Uint8Array(minimalPdfPages(INVOICE_PDF_PAGES));
    const as = (why: 'password' | 'too_slow' | 'broken') => ({
      readPdf: async () => ({ ok: false as const, why }),
    });
    expect((await readPdfDocument(bytes, DOC, as('password'))).problem).toBe('pdf_password');
    expect((await readPdfDocument(bytes, DOC, as('too_slow'))).problem).toBe('pdf_too_slow');
    const throws = { readPdf: async () => Promise.reject(new Error('worker gone')) };
    expect((await readPdfDocument(bytes, DOC, throws)).problem).toBe('pdf_broken');
  });
});

describe('formats and fields', () => {
  it('tells the format by its media type', () => {
    expect(documentFormat({ mediaType: 'application/pdf', originalName: 'a.pdf' })).toBe('pdf');
    expect(documentFormat({ mediaType: 'text/xml', originalName: 'a' })).toBe('ubl');
    expect(documentFormat({ mediaType: 'application/octet-stream', originalName: 'a.XML' })).toBe('ubl');
    expect(documentFormat({ mediaType: 'image/jpeg', originalName: 'a.jpg' })).toBe('image');
    expect(documentFormat({ mediaType: 'application/zip', originalName: 'a.zip' })).toBe('other');
  });

  it('leaves a value that doesn’t fit the contract empty instead of refusing the document', () => {
    const fields = {
      ...emptyInvoiceFields(),
      invoiceNumber: 'INV-1',
      issueDate: 'yesterday',
      supplier: { ...emptyInvoiceFields().supplier, name: 'Acme Supplies B.V.', iban: 'not an iban' },
    };
    const clean = cleanFields(fields as never);
    expect(clean).toMatchObject({ invoiceNumber: 'INV-1', issueDate: null });
    expect(clean.supplier).toMatchObject({ name: 'Acme Supplies B.V.', iban: null });
  });

  it('tells which fields a person changed', () => {
    const before = { ...emptyInvoiceFields(), invoiceNumber: 'INV-1' };
    const after = {
      ...before,
      invoiceNumber: 'INV-2',
      buyer: {
        ...before.buyer,
        address: { street: 'Voorbeeldlaan 10', postcode: '1011 AA', city: 'Amsterdam', country: 'NL' },
      },
    };
    expect(changedPaths(before, after).changed.sort()).toEqual(['buyer.address', 'invoiceNumber']);
    expect(changedPaths(after, after)).toEqual({ changed: [], gone: [] });
    // The same address as the database gives it back, its keys in another order, is unchanged.
    const stored = {
      ...after,
      buyer: {
        ...after.buyer,
        address: { city: 'Amsterdam', street: 'Voorbeeldlaan 10', country: 'NL', postcode: '1011 AA' },
      },
    };
    expect(changedPaths(stored, after)).toEqual({ changed: [], gone: [] });
  });
});
