/**
 * Unit tests for `dossierNeedsAutoAiRead` (auto AI reading trigger alignment with `requiredMissing` and consent guards).
 */
import type { FinanceAiReadState, InvoiceFields } from '@whombat/core';
import { emptyInvoiceFields } from '@whombat/core/finance';
import { describe, expect, it } from 'vitest';
import type { DossierRow } from '../documents/views';
import { dossierNeedsAutoAiRead } from './consent';

function completeFields(over: Partial<InvoiceFields> = {}): InvoiceFields {
  const empty = emptyInvoiceFields();
  return {
    ...empty,
    documentType: 'invoice',
    invoiceNumber: 'INV-2026-001',
    issueDate: '2026-04-01',
    currency: 'EUR',
    totalGross: 12100,
    supplier: { ...empty.supplier, name: 'Voorbeeld Leverancier B.V.' },
    ...over,
  };
}

function dossier(over: Partial<DossierRow> = {}): DossierRow {
  const now = new Date('2026-04-02T10:00:00Z');
  return {
    id: 'fds_00000000000000000000000001',
    burrowId: 'burrow-hq',
    adminId: 'fad_00000000000000000000000001',
    kind: 'purchase_invoice',
    status: 'needs_review',
    version: 1,
    fields: completeFields(),
    evidence: {},
    checks: [],
    counterpartyId: null,
    invoiceNumberNorm: 'INV2026001',
    routing: null,
    relatedDossierId: null,
    duplicateOf: null,
    extractorVersion: 'pdf-text-8',
    problem: null,
    setAsideAt: null,
    privateAt: null,
    beforeStartAt: null,
    arrivedOn: null,
    receipt: null,
    aiRead: null,
    createdAt: now,
    updatedAt: now,
    ...over,
  };
}

describe('dossierNeedsAutoAiRead', () => {
  it('stays false for a PDF with all required invoice fields present', () => {
    expect(dossierNeedsAutoAiRead(dossier())).toBe(false);
    expect(
      dossierNeedsAutoAiRead(dossier({ fields: completeFields({ totalGross: null, amountDue: 12100 }) })),
    ).toBe(false);
  });

  it('triggers when a PDF is missing invoice number, currency or has an unknown document type', () => {
    expect(dossierNeedsAutoAiRead(dossier({ fields: completeFields({ invoiceNumber: null }) }))).toBe(true);
    expect(dossierNeedsAutoAiRead(dossier({ fields: completeFields({ currency: null }) }))).toBe(true);
    expect(dossierNeedsAutoAiRead(dossier({ fields: completeFields({ documentType: 'unknown' }) }))).toBe(
      true,
    );
  });

  it('triggers when a PDF is missing supplier name, issue date or total', () => {
    const empty = emptyInvoiceFields();
    expect(
      dossierNeedsAutoAiRead(
        dossier({ fields: completeFields({ supplier: { ...empty.supplier, name: null } }) }),
      ),
    ).toBe(true);
    expect(dossierNeedsAutoAiRead(dossier({ fields: completeFields({ issueDate: null }) }))).toBe(true);
    expect(
      dossierNeedsAutoAiRead(dossier({ fields: completeFields({ totalGross: null, amountDue: null }) })),
    ).toBe(true);
  });

  it('triggers for unreadable scans (`no_text`) and skips other PDF problems or non-PDF extractors', () => {
    expect(dossierNeedsAutoAiRead(dossier({ problem: 'no_text', extractorVersion: 'none-1' }))).toBe(true);
    expect(
      dossierNeedsAutoAiRead(
        dossier({ problem: 'pdf_password', fields: completeFields({ invoiceNumber: null }) }),
      ),
    ).toBe(false);
    expect(
      dossierNeedsAutoAiRead(
        dossier({ extractorVersion: 'ubl-1', fields: completeFields({ invoiceNumber: null }) }),
      ),
    ).toBe(false);
  });

  it('aligns receipt PDFs with required receipt fields without requiring an invoice number', () => {
    const receiptComplete = completeFields({ documentType: 'receipt', invoiceNumber: null });
    expect(dossierNeedsAutoAiRead(dossier({ kind: 'receipt', fields: receiptComplete }))).toBe(false);
    expect(
      dossierNeedsAutoAiRead(
        dossier({ kind: 'receipt', fields: { ...receiptComplete, documentType: 'unknown' } }),
      ),
    ).toBe(false);
    expect(
      dossierNeedsAutoAiRead(dossier({ kind: 'receipt', fields: { ...receiptComplete, currency: null } })),
    ).toBe(true);
    expect(
      dossierNeedsAutoAiRead(dossier({ kind: 'receipt', fields: { ...receiptComplete, issueDate: null } })),
    ).toBe(true);
    expect(
      dossierNeedsAutoAiRead(
        dossier({
          kind: 'receipt',
          problem: 'no_text',
          fields: emptyInvoiceFields(),
          extractorVersion: 'none-1',
        }),
      ),
    ).toBe(true);
    expect(
      dossierNeedsAutoAiRead(
        dossier({ kind: 'receipt', problem: 'too_large', fields: emptyInvoiceFields() }),
      ),
    ).toBe(false);
  });

  it('keeps every skip and consent guard (status, private, set aside, typed receipt, UBL/person evidence, active/done AI read)', () => {
    const missing = completeFields({ invoiceNumber: null });
    for (const status of ['booked', 'proposed', 'not_invoice', 'duplicate'] as const) {
      expect(dossierNeedsAutoAiRead(dossier({ status, fields: missing }))).toBe(false);
    }
    expect(dossierNeedsAutoAiRead(dossier({ privateAt: new Date(), fields: missing }))).toBe(false);
    expect(dossierNeedsAutoAiRead(dossier({ setAsideAt: new Date(), fields: missing }))).toBe(false);
    expect(
      dossierNeedsAutoAiRead(
        dossier({
          kind: 'receipt',
          fields: emptyInvoiceFields(),
          receipt: {
            shop: 'Bakkerij Voorbeeld',
            date: '2026-04-01',
            currency: 'EUR',
            total: 500,
            vat: { kind: 'none' },
            bought: 'food_drink',
            shopAddress: true,
            abroad: false,
            deductible: false,
            checks: [],
            typingSeconds: 10,
          },
        }),
      ),
    ).toBe(false);
    expect(
      dossierNeedsAutoAiRead(
        dossier({
          fields: missing,
          evidence: {
            'supplier.name': { source: 'person', documentId: null, page: null, path: null, text: null },
          },
        }),
      ),
    ).toBe(false);
    expect(
      dossierNeedsAutoAiRead(
        dossier({
          fields: missing,
          evidence: {
            'supplier.name': { source: 'ubl', documentId: null, page: null, path: null, text: null },
          },
        }),
      ),
    ).toBe(false);
    const aiBase: FinanceAiReadState = {
      status: 'reading',
      provider: 'claude',
      model: 'claude-sonnet-4-6',
      modelLabel: 'Claude',
      where: { kind: 'cloud', label: 'Anthropic', host: null },
      startedAt: '2026-04-02T10:00:00Z',
      finishedAt: null,
      problem: null,
      totalsCheck: null,
      unconfirmedFields: [],
      receipt: null,
      suggested: [],
      suggestedVat: [],
    };
    expect(dossierNeedsAutoAiRead(dossier({ fields: missing, aiRead: aiBase }))).toBe(false);
    expect(dossierNeedsAutoAiRead(dossier({ fields: missing, aiRead: { ...aiBase, status: 'done' } }))).toBe(
      false,
    );
    // A failed read (e.g. `not_yet` waiting for update) remains eligible to start when resumed.
    expect(
      dossierNeedsAutoAiRead(
        dossier({ fields: missing, aiRead: { ...aiBase, status: 'failed', problem: 'not_yet' } }),
      ),
    ).toBe(true);
  });
});
