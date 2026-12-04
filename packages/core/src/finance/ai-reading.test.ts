import { FieldEvidence, FinanceAdministration, FinanceDossier, type InvoiceFields } from '@whombat/core';
import {
  applyAiSuggestions,
  applyFinanceAiReport,
  checkAiTotals,
  emptyInvoiceFields,
  hasUnconfirmedAiFields,
  knownVatRate,
  rateOf,
  receiptSuggestionInCurrency,
  receiptSuggestionKept,
  sumVatRowsByRate,
} from '@whombat/core/finance';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

const DOC = 'fdc_testdoc00001';

function must<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error('expected a value');
  return value;
}

const INVOICE_REPORT = {
  kind: 'purchase_invoice' as const,
  fields: {
    documentType: 'invoice' as const,
    invoiceNumber: 'INV-2027-042',
    issueDate: '2027-03-14',
    dueDate: '2027-04-13',
    currency: 'EUR',
    supplier: {
      name: 'Voorbeeld Drukkerij B.V.',
      vatId: 'nl 0000.99.998.b.57',
      iban: 'NL91 ABNA 0417 1643 00',
      registrationId: '12345678',
    },
    buyer: { name: 'Voorbeeld Holding B.V.' },
    totalNet: 10000,
    totalVat: 2100,
    totalGross: 12100,
    amountDue: 12100,
    creditedInvoiceNumber: 'INV-2027-001',
    lines: [{ description: 'Drukwerk', quantity: '1', net: 10000, rate: '21' }],
  },
  fieldPages: { 'supplier.name': 1, totalGross: 1 },
  fieldTexts: { 'supplier.name': 'Voorbeeld Drukkerij B.V.' },
};

describe('Finance AI reading pure rules', () => {
  it('checks European VAT rates the same way as the PDF reader', () => {
    expect(rateOf(10000, 2100)).toBe(21);
    expect(rateOf(10000, 900)).toBe(9);
    expect(rateOf(10000, 1900)).toBe(19);
    expect(rateOf(10000, 3700)).toBeNull();
    expect(rateOf(0, 2100)).toBeNull();
    expect(knownVatRate('21')).toBe(true);
    expect(knownVatRate('5.5')).toBe(true);
    expect(knownVatRate('37')).toBe(false);
  });

  it('keeps a report as suggestions for the fields the page shows, apart from the fields and evidence', () => {
    const fields = emptyInvoiceFields();
    const out = applyFinanceAiReport({
      existingFields: fields,
      existingEvidence: {},
      isReceipt: false,
      baseCurrency: 'EUR',
      report: INVOICE_REPORT,
    });

    expect(out.unreadable).toBe(false);
    expect(out.totalsCheck).toBe('ok');
    const byPath = Object.fromEntries(out.suggested.map((s) => [s.path, s.value]));
    expect(byPath['supplier.name']).toBe('Voorbeeld Drukkerij B.V.');
    expect(byPath['supplier.vatId']).toBe('NL000099998B57');
    expect(byPath['supplier.iban']).toBe('NL91ABNA0417164300');
    expect(byPath.totalGross).toBe(12100);
    // What the page doesn't show or label is never suggested.
    expect(Object.keys(byPath)).not.toContain('amountDue');
    expect(Object.keys(byPath)).not.toContain('creditedInvoiceNumber');
    expect(Object.keys(byPath).some((p) => p.includes('registrationId'))).toBe(false);
    expect(out.suggested.find((s) => s.path === 'supplier.name')?.page).toBe(1);
    // Nothing of the dossier itself changed.
    expect(fields).toEqual(emptyInvoiceFields());
    expect(out.unconfirmedFields).toContain('totalGross');
    expect(hasUnconfirmedAiFields({ aiRead: { ...out, receipt: null } })).toBe(true);
  });

  it('suggests only for empty fields nobody read, and VAT rows only while the dossier has none', () => {
    const existing: InvoiceFields = {
      ...emptyInvoiceFields(),
      supplier: { ...emptyInvoiceFields().supplier, name: 'Read By PDF B.V.' },
      totalNet: 10000,
      totalVat: 2100,
      vat: [{ rate: '21', base: 10000, vat: 2100, vatCode: null }],
    };
    const out = applyFinanceAiReport({
      existingFields: existing,
      existingEvidence: {
        'supplier.name': { source: 'pdf_text', documentId: DOC, page: 1, path: null, text: null },
        issueDate: { source: 'person', documentId: DOC, page: null, path: null, text: null },
        'vat.0.base': { source: 'pdf_text', documentId: DOC, page: 1, path: null, text: null },
      },
      isReceipt: false,
      baseCurrency: 'EUR',
      report: {
        fields: {
          supplier: { name: 'AI Name' },
          issueDate: '2027-03-20',
          totalGross: 12100,
          vat: [{ rate: '9', base: 10000, vat: 900 }],
        },
      },
    });
    expect(out.suggested.map((s) => s.path)).toEqual(['currency', 'totalGross']);
    expect(out.suggestedVat).toEqual([]);
  });

  it('confirming takes the suggestions the owner saw as theirs, never over another value', () => {
    const out = applyFinanceAiReport({
      existingFields: emptyInvoiceFields(),
      existingEvidence: {},
      isReceipt: false,
      baseCurrency: 'EUR',
      report: INVOICE_REPORT,
    });
    // The owner typed an invoice number meanwhile: theirs stays.
    const typed: InvoiceFields = { ...emptyInvoiceFields(), invoiceNumber: 'MINE-1' };
    const confirmed = applyAiSuggestions(
      typed,
      { invoiceNumber: { source: 'person', documentId: DOC, page: null, path: null, text: null } },
      out,
      'person',
      DOC,
    );
    expect(confirmed.fields.invoiceNumber).toBe('MINE-1');
    expect(confirmed.fields.supplier.name).toBe('Voorbeeld Drukkerij B.V.');
    expect(confirmed.evidence['supplier.name']?.source).toBe('person');
    expect(confirmed.paths).not.toContain('invoiceNumber');
  });

  it('catches totals that do not add up and rates Europe doesn’t use, and leaves a split alone', () => {
    const sums = applyFinanceAiReport({
      existingFields: emptyInvoiceFields(),
      existingEvidence: {},
      isReceipt: false,
      baseCurrency: 'EUR',
      report: { fields: { totalNet: 10000, totalVat: 2100, totalGross: 15000 } },
    });
    expect(sums.totalsCheck).toBe('sums_mismatch');

    // An explicit rate is checked against Europe's rates too.
    expect(
      checkAiTotals({
        fields: {
          ...emptyInvoiceFields(),
          totalNet: 10000,
          totalVat: 3700,
          vat: [{ rate: '37', base: 10000, vat: 3700, vatCode: null }],
        },
        receipt: null,
      }),
    ).toBe('vat_rate_unknown');

    // 21% on 60 and 9% on 40 without a breakdown: 16.2% overall, a split, not flagged.
    expect(
      checkAiTotals({
        fields: { ...emptyInvoiceFields(), totalNet: 10000, totalVat: 1620, totalGross: 11620 },
        receipt: null,
      }),
    ).toBe('ok');
    // 37% overall without a breakdown is no rate and no split.
    expect(
      checkAiTotals({
        fields: { ...emptyInvoiceFields(), totalNet: 10000, totalVat: 3700, totalGross: 13700 },
        receipt: null,
      }),
    ).toBe('vat_rate_unknown');
  });

  it('sums rate rows the document lists twice', () => {
    expect(
      sumVatRowsByRate([
        { rate: '21', base: 1000, vat: 210 },
        { rate: '9', base: 500, vat: 45 },
        { rate: '21.0', base: 2000, vat: 420 },
      ]),
    ).toEqual([
      { rate: '21', base: 3000, vat: 630 },
      { rate: '9', base: 500, vat: 45 },
    ]);
    const out = applyFinanceAiReport({
      existingFields: emptyInvoiceFields(),
      existingEvidence: {},
      isReceipt: true,
      baseCurrency: 'EUR',
      report: {
        fields: {
          supplier: { name: 'Winkel' },
          currency: 'EUR',
          totalGross: 3630,
          vat: [
            { rate: '21', base: 1000, vat: 210 },
            { rate: '21', base: 2000, vat: 420 },
          ],
        },
      },
    });
    expect(out.receipt?.vat).toEqual({ kind: 'amounts', parts: [{ rate: '21', vat: 630 }] });
  });

  it('gives a receipt only its form’s suggestion, which only Type receipt confirms', () => {
    const okReceipt = applyFinanceAiReport({
      existingFields: { ...emptyInvoiceFields(), documentType: 'receipt' },
      existingEvidence: {},
      isReceipt: true,
      baseCurrency: 'EUR',
      report: {
        fields: { currency: 'EUR' },
        receipt: {
          shop: 'Tankstation Voorbeeld',
          date: '2027-03-18',
          total: 6050,
          vat: { kind: 'amounts', parts: [{ rate: '21', vat: 1050 }] },
          bought: 'fuel',
          shopAddress: true,
          abroad: false,
        },
      },
    });

    expect(okReceipt.unreadable).toBe(false);
    expect(okReceipt.totalsCheck).toBe('ok');
    expect(okReceipt.receipt?.shop).toBe('Tankstation Voorbeeld');
    expect(okReceipt.receipt?.fields).toEqual(
      expect.arrayContaining(['shop', 'date', 'total', 'vat', 'bought', 'shopAddress', 'abroad']),
    );
    expect(okReceipt.suggested).toEqual([]);
    expect(hasUnconfirmedAiFields({ aiRead: okReceipt, receipt: null })).toBe(true);
    expect(hasUnconfirmedAiFields({ aiRead: okReceipt, receipt: { typed: true } })).toBe(false);

    const badReceipt = applyFinanceAiReport({
      existingFields: { ...emptyInvoiceFields(), documentType: 'receipt' },
      existingEvidence: {},
      isReceipt: true,
      baseCurrency: 'EUR',
      report: {
        receipt: {
          shop: 'Tankstation Voorbeeld',
          date: '2027-03-18',
          total: 1000,
          vat: { kind: 'amounts', parts: [{ rate: '21', vat: 500 }] },
          bought: 'fuel',
        },
      },
    });
    expect(badReceipt.totalsCheck).toBe('vat_over_total');
  });

  it('infers no receipt VAT from a total a person typed', () => {
    const out = applyFinanceAiReport({
      existingFields: { ...emptyInvoiceFields(), totalGross: 12100, totalVat: 2100 },
      existingEvidence: {
        totalGross: { source: 'person', documentId: DOC, page: null, path: null, text: null },
      },
      isReceipt: false,
      baseCurrency: 'EUR',
      report: { fields: { supplier: { name: 'Winkel' } } },
    });
    expect(out.suggestedVat).toEqual([]);
  });

  it('checks a receipt’s figures as the model reported them, and each VAT amount against its rate', () => {
    const receipt = (report: Parameters<typeof applyFinanceAiReport>[0]['report']) =>
      applyFinanceAiReport({
        existingFields: { ...emptyInvoiceFields(), documentType: 'receipt' },
        existingEvidence: {},
        isReceipt: true,
        baseCurrency: 'EUR',
        report,
      });
    // €100 net and €21 VAT printed as €130: off by €9, though the form alone would take the €9 as untaxed.
    const off = receipt({
      fields: {
        supplier: { name: 'Winkel' },
        currency: 'EUR',
        totalNet: 10000,
        totalVat: 2100,
        totalGross: 13000,
        vat: [{ rate: '21', base: 10000, vat: 2100 }],
      },
    });
    expect(off.totalsCheck).toBe('sums_mismatch');
    expect(off.receipt?.vat).toEqual({ kind: 'amounts', parts: [{ rate: '21', vat: 2100 }] });

    // €1 VAT at 21% on €60.50 is no rate's VAT…
    const amounts = { kind: 'amounts' as const, parts: [{ rate: '21' as const, vat: 100 }] };
    expect(receipt({ receipt: { shop: 'Winkel', total: 6050, vat: amounts } }).totalsCheck).toBe(
      'sums_mismatch',
    );
    // …unless the receipt prints the rest without VAT (a gift card).
    const printed = receipt({
      receipt: { shop: 'Winkel', total: 6050, vat: amounts },
      fields: {
        vat: [
          { rate: '21', base: 476, vat: 100 },
          { rate: '0', base: 5474, vat: 0 },
        ],
      },
    });
    expect(printed.totalsCheck).toBe('ok');

    // VAT at a rate the form doesn't have isn't suggested in part.
    const abroad = receipt({
      fields: {
        supplier: { name: 'Laden' },
        totalGross: 11900,
        vat: [{ rate: '19', base: 10000, vat: 1900 }],
      },
    });
    expect(abroad.receipt?.vat).toBeNull();
    expect(abroad.receipt?.fields).not.toContain('vat');
  });

  it('keeps what the PDF reader read on a receipt, and suggests only the rest', () => {
    const pdf = (path: string) =>
      ({ source: 'pdf_text', documentId: DOC, page: 1, path, text: null }) satisfies FieldEvidence;
    const out = applyFinanceAiReport({
      existingFields: {
        ...emptyInvoiceFields(),
        documentType: 'receipt',
        issueDate: '2027-03-18',
        currency: 'EUR',
        totalGross: 6050,
      },
      existingEvidence: { issueDate: pdf('issueDate'), totalGross: pdf('totalGross') },
      isReceipt: true,
      baseCurrency: 'EUR',
      report: {
        fields: { currency: 'EUR' },
        receipt: {
          shop: 'Tankstation Voorbeeld',
          date: '2027-03-19',
          total: 6500,
          vat: { kind: 'amounts', parts: [{ rate: '21', vat: 1050 }] },
        },
      },
    });
    expect(out.receipt).toMatchObject({ shop: 'Tankstation Voorbeeld', date: null, total: null });
    expect(out.receipt?.fields.sort()).toEqual(['shop', 'vat']);
    // The model's own figures don't add up: €10.50 is 21% VAT on €60.50, not on €65.
    expect(out.totalsCheck).toBe('sums_mismatch');
    const known = receiptSuggestionKept(
      { ...(out.receipt as NonNullable<typeof out.receipt>), fields: ['date'] },
      { ...emptyInvoiceFields(), issueDate: '2027-03-18' },
      {},
    );
    expect(known).toBeNull();
  });

  it('suggests no amounts read in another currency than the document’s, and no VAT row it can’t name', () => {
    const report = {
      fields: {
        supplier: { name: 'Voorbeeld KK' },
        currency: 'JPY',
        totalGross: 16450,
        vat: [
          { rate: '10', base: 10000, vat: 1000 },
          { base: 5000, vat: 400 },
        ],
      },
    };
    const inEuros = applyFinanceAiReport({
      existingFields: { ...emptyInvoiceFields(), currency: 'EUR' },
      existingEvidence: {},
      isReceipt: false,
      baseCurrency: 'EUR',
      report,
    });
    expect(inEuros.suggested.map((s) => s.path)).toEqual(['supplier.name']);
    expect(inEuros.suggestedVat).toEqual([]);
    const inYen = applyFinanceAiReport({
      existingFields: emptyInvoiceFields(),
      existingEvidence: {},
      isReceipt: false,
      baseCurrency: 'EUR',
      report,
    });
    expect(inYen.suggested.find((s) => s.path === 'currency')?.value).toBe('JPY');
    expect(inYen.suggested.find((s) => s.path === 'totalGross')?.value).toBe(16450);
    expect(inYen.suggestedVat).toEqual([{ rate: '10', base: 10000, vat: 1000 }]);
  });

  it('keeps a receipt’s amounts with the currency they were read in, and the dossier’s own currency wins', () => {
    const report = (currency?: string) => ({
      fields: currency ? { currency } : {},
      receipt: {
        shop: 'Voorbeeld Shokudo',
        total: 12100,
        vat: { kind: 'amounts' as const, parts: [{ rate: '9' as const, vat: 1000 }] },
        hotelFood: 0,
        bought: 'food_drink' as const,
      },
    });
    const receipt = (currency: string | null, read?: string) =>
      applyFinanceAiReport({
        existingFields: { ...emptyInvoiceFields(), documentType: 'receipt', currency },
        existingEvidence: {},
        isReceipt: true,
        baseCurrency: 'EUR',
        report: report(read),
      }).receipt;
    // Yen read on a photo the dossier has no currency for: the amounts come with it.
    expect(receipt(null, 'jpy')).toMatchObject({ currency: 'JPY', total: 12100 });
    expect(receipt(null, 'JPY')?.fields).toEqual(expect.arrayContaining(['currency', 'total', 'vat']));
    // The currency the PDF reader found wins: yen amounts aren't laid over euros, and the euros' own are kept.
    const euros = receipt('EUR', 'JPY');
    expect(euros).toMatchObject({ currency: null, total: null, vat: null, hotelFood: null });
    expect(euros?.fields).toEqual(['shop', 'bought']);
    expect(receipt('EUR', 'EUR')).toMatchObject({ currency: 'EUR', total: 12100 });
    expect(receipt('EUR', 'EUR')?.fields).not.toContain('currency');
    // Amounts without a currency mean nothing: they go, the rest stays.
    const unbound = receipt(null);
    expect(unbound).toMatchObject({ currency: null, total: null, vat: null });
    expect(unbound?.fields).toEqual(['shop', 'bought']);
    // A rate or no VAT isn't an amount: it stays without a currency.
    const rateOnly = applyFinanceAiReport({
      existingFields: { ...emptyInvoiceFields(), documentType: 'receipt' },
      existingEvidence: {},
      isReceipt: true,
      baseCurrency: 'EUR',
      report: { receipt: { shop: 'Winkel', vat: { kind: 'rate', rate: '9' } } },
    }).receipt;
    expect(rateOnly?.vat).toEqual({ kind: 'rate', rate: '9' });
    // The web's form keeps the same rule for a currency picked meanwhile.
    const read = must(receipt(null, 'JPY'));
    expect(receiptSuggestionInCurrency(read, 'EUR')).toMatchObject({ currency: null, total: null });
    expect(receiptSuggestionInCurrency(read, 'JPY')).toMatchObject({ currency: 'JPY', total: 12100 });
    expect(receiptSuggestionInCurrency(read, '')).toMatchObject({ currency: 'JPY', total: 12100 });
  });

  it('checks a receipt’s rate or no VAT against the VAT it prints', () => {
    const receipt = (report: Parameters<typeof applyFinanceAiReport>[0]['report']) =>
      applyFinanceAiReport({
        existingFields: { ...emptyInvoiceFields(), documentType: 'receipt' },
        existingEvidence: {},
        isReceipt: true,
        baseCurrency: 'EUR',
        report,
      });
    const printed = { currency: 'EUR', totalNet: 5000, totalVat: 1050, totalGross: 6050 };
    // €50 + €10.50 = €60.50 is 21%: a 9% suggestion would book €5.00 of VAT.
    const nine = receipt({
      fields: printed,
      receipt: { shop: 'Winkel', total: 6050, vat: { kind: 'rate', rate: '9' } },
    });
    expect(nine.receipt?.vat).toEqual({ kind: 'rate', rate: '9' });
    expect(nine.totalsCheck).toBe('sums_mismatch');
    // No VAT where VAT is printed.
    expect(
      receipt({ fields: printed, receipt: { shop: 'Winkel', total: 6050, vat: { kind: 'none' } } })
        .totalsCheck,
    ).toBe('sums_mismatch');
    expect(
      receipt({
        fields: { currency: 'EUR', vat: [{ rate: '21', base: 5000, vat: 1050 }] },
        receipt: { shop: 'Winkel', total: 6050, vat: { kind: 'none' } },
      }).totalsCheck,
    ).toBe('sums_mismatch');
    // The rate the figures come to, and no VAT where none is printed, are fine.
    expect(
      receipt({
        fields: printed,
        receipt: { shop: 'Winkel', total: 6050, vat: { kind: 'rate', rate: '21' } },
      }).totalsCheck,
    ).toBe('ok');
    expect(
      receipt({
        fields: { currency: 'EUR', totalVat: 0, totalGross: 6050 },
        receipt: { shop: 'Winkel', total: 6050, vat: { kind: 'none' } },
      }).totalsCheck,
    ).toBe('ok');
  });

  it('checks a receipt’s VAT amounts against the VAT it prints, in all and at each rate', () => {
    const receipt = (report: Parameters<typeof applyFinanceAiReport>[0]['report']) =>
      applyFinanceAiReport({
        existingFields: { ...emptyInvoiceFields(), documentType: 'receipt' },
        existingEvidence: {},
        isReceipt: true,
        baseCurrency: 'EUR',
        report,
      });
    const printed = { currency: 'EUR', totalNet: 5000, totalVat: 1050, totalGross: 6050 };
    const amounts = (rate: '21' | '9', vat: number) => ({ kind: 'amounts' as const, parts: [{ rate, vat }] });
    // €50 + €10.50 = €60.50: €5.00 at 9% fits the total on its own, not the €10.50 printed.
    expect(
      receipt({ fields: printed, receipt: { shop: 'Winkel', total: 6050, vat: amounts('9', 500) } })
        .totalsCheck,
    ).toBe('sums_mismatch');
    // €10.90: €0.90 at 9% against a printed 21% row of €1.89, or against no VAT printed at all.
    for (const fields of [
      {
        currency: 'EUR',
        totalNet: 901,
        totalVat: 189,
        totalGross: 1090,
        vat: [{ rate: '21', base: 901, vat: 189 }],
      },
      { currency: 'EUR', totalNet: 1090, totalVat: 0, totalGross: 1090 },
    ])
      expect(
        receipt({ fields, receipt: { shop: 'Winkel', total: 1090, vat: amounts('9', 90) } }).totalsCheck,
      ).toBe('sums_mismatch');
    // The amount printed is fine.
    expect(
      receipt({ fields: printed, receipt: { shop: 'Winkel', total: 6050, vat: amounts('21', 1050) } })
        .totalsCheck,
    ).toBe('ok');
  });

  it('takes no VAT on a receipt from abroad, or printed only at rates the Netherlands doesn’t have', () => {
    const receipt = (report: Parameters<typeof applyFinanceAiReport>[0]['report']) =>
      applyFinanceAiReport({
        existingFields: { ...emptyInvoiceFields(), documentType: 'receipt' },
        existingEvidence: {},
        isReceipt: true,
        baseCurrency: 'EUR',
        report,
      });
    // A German bill: €20.00 + 19% MwSt €3.80 = €23.80.
    const german = {
      currency: 'EUR',
      totalNet: 2000,
      totalVat: 380,
      totalGross: 2380,
      vat: [{ rate: '19', base: 2000, vat: 380 }],
    };
    const none = { kind: 'none' as const };
    expect(
      receipt({
        fields: german,
        receipt: { shop: 'Gasthaus Beispiel', total: 2380, vat: none, abroad: true },
      }).totalsCheck,
    ).toBe('ok');
    expect(
      receipt({ fields: german, receipt: { shop: 'Gasthaus Beispiel', total: 2380, vat: none } }).totalsCheck,
    ).toBe('ok');
    // A Dutch shop printing 21% is still a contradiction.
    expect(
      receipt({
        fields: { currency: 'EUR', totalNet: 2000, totalVat: 420, totalGross: 2420 },
        receipt: { shop: 'Winkel', total: 2420, vat: none, abroad: false },
      }).totalsCheck,
    ).toBe('sums_mismatch');
  });

  it('checks receipts with hotel food over total', () => {
    expect(
      checkAiTotals({
        fields: emptyInvoiceFields(),
        receipt: {
          shop: 'Hotel Voorbeeld',
          date: '2027-03-18',
          total: 10000,
          vat: { kind: 'rate', rate: '9' },
          bought: 'hotel',
          hotelFood: 12000,
          fields: ['shop', 'date', 'total', 'vat', 'bought', 'hotelFood'],
        },
      }),
    ).toBe('food_over_total');
  });

  it('keeps older minor schemas decoding payloads that omit new minor fields', () => {
    const PrevEvidence = z.object({
      source: z.enum(['ubl', 'pdf_text', 'person', 'assistant', 'import']),
      documentId: FieldEvidence.shape.documentId,
      page: FieldEvidence.shape.page,
      path: FieldEvidence.shape.path,
      text: FieldEvidence.shape.text,
    });
    const PrevAdmin = FinanceAdministration.omit({ aiReading: true }).strict();
    const PrevDossier = FinanceDossier.omit({ aiRead: true })
      .extend({ evidence: z.record(z.string(), PrevEvidence) })
      .strict();

    const oldAdminPayload = {
      id: 'fad_123456789012',
      name: 'Holding',
      legalName: 'Voorbeeld Holding B.V.',
      legalForm: 'BV',
      country: 'NL',
      registrationId: '12345678',
      vatId: 'NL000099998B57',
      vatTaxNumber: null,
      tradeNames: [],
      addresses: [],
      formerNames: [],
      baseCurrency: 'EUR',
      fiscalYearStartMonth: 1,
      startDate: '2027-01-01',
      vatPeriod: 'quarter',
      ledgerOfRecord: { kind: 'whombat' },
      officialFiler: 'accountant',
      officialFilerNote: null,
      version: 1,
      createdAt: '2027-01-01T00:00:00.000Z',
      updatedAt: '2027-01-01T00:00:00.000Z',
    };
    expect(PrevAdmin.safeParse(oldAdminPayload).success).toBe(true);
    expect(FinanceAdministration.safeParse(oldAdminPayload).success).toBe(true);

    const oldDossierPayload = {
      id: 'fds_123456789012',
      administrationId: 'fad_123456789012',
      kind: 'purchase_invoice',
      status: 'needs_review',
      version: 1,
      fields: emptyInvoiceFields(),
      evidence: {
        'supplier.name': { source: 'assistant', documentId: DOC, page: 1, path: null, text: null },
      },
      checks: [],
      counterpartyId: null,
      routing: null,
      relatedDossierId: null,
      duplicateOf: null,
      documents: [],
      questions: [],
      proposalId: null,
      problem: null,
      createdAt: '2027-01-01T00:00:00.000Z',
      updatedAt: '2027-01-01T00:00:00.000Z',
    };
    expect(PrevDossier.safeParse(oldDossierPayload).success).toBe(true);
    expect(FinanceDossier.safeParse(oldDossierPayload).success).toBe(true);
  });
});
