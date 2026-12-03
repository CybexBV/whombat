import { FieldEvidence, FinanceAdministration, FinanceDossier, type InvoiceFields } from '@whombat/core';
import {
  applyFinanceAiReport,
  checkAiTotals,
  confirmAiEvidence,
  emptyInvoiceFields,
  hasUnconfirmedAiFields,
  rateOf,
  unconfirmedAiPaths,
} from '@whombat/core/finance';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

const DOC = 'fdc_testdoc00001';

describe('Finance AI reading pure rules', () => {
  it('checks European VAT rates the same way as the PDF reader', () => {
    expect(rateOf(10000, 2100)).toBe(21);
    expect(rateOf(10000, 900)).toBe(9);
    expect(rateOf(10000, 1900)).toBe(19);
    expect(rateOf(10000, 3700)).toBeNull();
    expect(rateOf(0, 2100)).toBeNull();
  });

  it('fills document fields from an AI report, marks every field as read by AI and verifies totals', () => {
    const out = applyFinanceAiReport({
      existingKind: 'other',
      existingFields: emptyInvoiceFields(),
      existingEvidence: {},
      isReceipt: false,
      baseCurrency: 'EUR',
      documentId: DOC,
      report: {
        kind: 'purchase_invoice',
        fields: {
          documentType: 'invoice',
          invoiceNumber: 'INV-2027-042',
          issueDate: '2027-03-14',
          dueDate: '2027-04-13',
          currency: 'EUR',
          supplier: {
            name: 'Voorbeeld Drukkerij B.V.',
            vatId: 'nl 0000.99.998.b.57',
            iban: 'NL91 ABNA 0417 1643 00',
          },
          buyer: { name: 'Voorbeeld Holding B.V.' },
          totalNet: 10000,
          totalVat: 2100,
          totalGross: 12100,
          amountDue: 12100,
        },
        fieldPages: { 'supplier.name': 1, totalGross: 1 },
        fieldTexts: { 'supplier.name': 'Voorbeeld Drukkerij B.V.' },
      },
    });

    expect(out.unreadable).toBe(false);
    expect(out.kind).toBe('purchase_invoice');
    expect(out.totalsCheck).toBe('ok');
    expect(out.fields.supplier.name).toBe('Voorbeeld Drukkerij B.V.');
    expect(out.fields.supplier.vatId).toBe('NL000099998B57');
    expect(out.fields.supplier.iban).toBe('NL91ABNA0417164300');
    expect(out.fields.vat).toEqual([{ rate: '21', base: 10000, vat: 2100, vatCode: null }]);
    expect(out.evidence['supplier.name']).toEqual({
      source: 'ai',
      documentId: DOC,
      page: 1,
      path: null,
      text: 'Voorbeeld Drukkerij B.V.',
    });
    expect(out.evidence.totalGross?.source).toBe('ai');
    expect(hasUnconfirmedAiFields({ evidence: out.evidence })).toBe(true);
    expect(out.unconfirmedFields).toContain('totalGross');
  });

  it('catches totals that do not add up and unknown VAT rates', () => {
    const badSum = applyFinanceAiReport({
      existingKind: 'purchase_invoice',
      existingFields: emptyInvoiceFields(),
      existingEvidence: {},
      isReceipt: false,
      baseCurrency: 'EUR',
      documentId: DOC,
      report: {
        fields: {
          supplier: { name: 'Koffiehuis Example' },
          totalNet: 10000,
          totalVat: 2100,
          totalGross: 13000,
        },
      },
    });
    expect(badSum.totalsCheck).toBe('sums_mismatch');

    const badRate = applyFinanceAiReport({
      existingKind: 'purchase_invoice',
      existingFields: emptyInvoiceFields(),
      existingEvidence: {},
      isReceipt: false,
      baseCurrency: 'EUR',
      documentId: DOC,
      report: {
        fields: {
          supplier: { name: 'Koffiehuis Example' },
          totalNet: 10000,
          totalVat: 3700,
          totalGross: 13700,
        },
      },
    });
    expect(badRate.totalsCheck).toBe('vat_rate_unknown');
    // Amount due stays separate from totalGross.
    expect(badRate.fields.amountDue).toBeNull();
  });

  it('fills 1c receipt form fields and checks receipt VAT math', () => {
    const okReceipt = applyFinanceAiReport({
      existingKind: 'receipt',
      existingFields: { ...emptyInvoiceFields(), documentType: 'receipt' },
      existingEvidence: {},
      isReceipt: true,
      baseCurrency: 'EUR',
      documentId: DOC,
      report: {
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
    expect(okReceipt.kind).toBe('receipt');
    expect(okReceipt.totalsCheck).toBe('ok');
    expect(okReceipt.receipt?.shop).toBe('Tankstation Voorbeeld');
    expect(okReceipt.receipt?.bought).toBe('fuel');
    expect(okReceipt.receipt?.fields).toEqual(
      expect.arrayContaining(['shop', 'date', 'total', 'vat', 'bought', 'shopAddress', 'abroad']),
    );
    expect(okReceipt.fields.supplier.name).toBe('Tankstation Voorbeeld');
    expect(okReceipt.fields.totalGross).toBe(6050);
    expect(okReceipt.fields.totalVat).toBe(1050);
    expect(okReceipt.fields.totalNet).toBe(5000);
    expect(okReceipt.evidence['supplier.name']?.source).toBe('ai');

    const badReceipt = applyFinanceAiReport({
      existingKind: 'receipt',
      existingFields: { ...emptyInvoiceFields(), documentType: 'receipt' },
      existingEvidence: {},
      isReceipt: true,
      baseCurrency: 'EUR',
      documentId: DOC,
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

  it('never overwrites owner-confirmed or UBL fields and clears unconfirmed state on confirmation', () => {
    const existing: InvoiceFields = {
      ...emptyInvoiceFields(),
      supplier: { ...emptyInvoiceFields().supplier, name: 'Owner Chosen B.V.' },
    };
    const out = applyFinanceAiReport({
      existingKind: 'purchase_invoice',
      existingFields: existing,
      existingEvidence: {
        'supplier.name': { source: 'person', documentId: DOC, page: null, path: null, text: null },
      },
      isReceipt: false,
      baseCurrency: 'EUR',
      documentId: DOC,
      report: {
        fields: {
          supplier: { name: 'AI Hallucinated Name' },
          issueDate: '2027-03-20',
          totalGross: 12100,
        },
      },
    });
    expect(out.fields.supplier.name).toBe('Owner Chosen B.V.');
    expect(out.evidence['supplier.name']?.source).toBe('person');
    expect(out.evidence.issueDate?.source).toBe('ai');
    expect(unconfirmedAiPaths(out.evidence)).toEqual(['issueDate', 'totalGross']);

    const confirmed = confirmAiEvidence(out.evidence);
    expect(unconfirmedAiPaths(confirmed)).toEqual([]);
    expect(hasUnconfirmedAiFields({ evidence: confirmed })).toBe(false);
    expect(confirmed.issueDate?.source).toBe('person');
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
