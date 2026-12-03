/**
 * Open-item keys (`itemRefFor`, `isDossierItemRef`, `invoiceNumberOfRef`), document drafting and receipt bank-matching
 * rules for documents without a number and accepted cross-kind pairs. Pure unit tests.
 */
import { describe, expect, it } from 'vitest';
import type { InvoiceFields } from '../domain/finance.js';
import {
  type BankLineFacts,
  type BookingAccount,
  type BookingCounterparty,
  bestBankMatch,
  buildInvoiceProposal,
  invoiceNumberOfRef,
  isDossierItemRef,
  itemRefFor,
  type OpenItemFacts,
  scoreBankMatch,
} from './booking.js';
import { emptyInvoiceFields } from './fields.js';

const ACCOUNTS: BookingAccount[] = [
  { code: '1100', type: 'asset', role: 'bank', activeFrom: null, activeUntil: null },
  { code: '1300', type: 'asset', role: 'receivables', activeFrom: null, activeUntil: null },
  { code: '1520', type: 'asset', role: 'vat_receivable', activeFrom: null, activeUntil: null },
  { code: '1530', type: 'liability', role: 'vat_payable', activeFrom: null, activeUntil: null },
  { code: '1600', type: 'liability', role: 'payables', activeFrom: null, activeUntil: null },
  { code: '2000', type: 'asset', role: 'suspense', activeFrom: null, activeUntil: null },
  { code: '4200', type: 'expense', role: null, activeFrom: null, activeUntil: null },
];

const SUPPLIER: BookingCounterparty = {
  id: 'fcp_coffeeshop1',
  name: 'Coffee Corner',
  defaultAccountCode: '4200',
  defaultVatCode: 'nl_high',
  vatId: 'NL000099998B57',
  country: 'NL',
};

const receiptFields = (over: Partial<InvoiceFields> = {}): InvoiceFields => ({
  ...emptyInvoiceFields(),
  documentType: 'receipt',
  supplier: { ...emptyInvoiceFields().supplier, name: 'Coffee Corner', vatId: 'NL000099998B57' },
  issueDate: '2027-03-10',
  currency: 'EUR',
  totalNet: 1000,
  totalVat: 210,
  totalGross: 1210,
  amountDue: 1210,
  vat: [{ rate: '21', base: 1000, vat: 210, vatCode: 'nl_high' }],
  ...over,
});

describe('itemRefFor, isDossierItemRef and invoiceNumberOfRef', () => {
  it('builds ordinary and dossier-based ~ keys and caps length at 140 characters', () => {
    expect(itemRefFor(null, 'INV-1', { dossierId: 'fds_1' })).toBeNull();
    expect(itemRefFor('fcp_1', 'INV-1')).toBe('fcp_1:INV1');
    expect(itemRefFor('fcp_1', null)).toBeNull();
    expect(itemRefFor('fcp_1', null, { dossierId: 'fds_1' })).toBe('fcp_1:~fds_1');
    expect(itemRefFor('fcp_1', 'INV-1', { dossierId: 'fds_1', useDossierKey: true })).toBe('fcp_1:~fds_1');
    expect(itemRefFor('fcp_1', 'INV-1', { dossierId: 'fds_1', keptTildeKey: 'fcp_1:~fds_1' })).toBe(
      'fcp_1:~fds_1',
    );
    // A kept ~ key from another counterparty is never carried over.
    expect(itemRefFor('fcp_2', 'INV-1', { dossierId: 'fds_1', keptTildeKey: 'fcp_1:~fds_1' })).toBe(
      'fcp_2:INV1',
    );
    expect(itemRefFor('fcp_2', null, { dossierId: 'fds_1', keptTildeKey: 'fcp_1:~fds_1' })).toBe(
      'fcp_2:~fds_1',
    );
    // Length bound: keys longer than 140 characters return null.
    const longId = 'x'.repeat(136);
    expect(itemRefFor('fcp_1', null, { dossierId: longId })).toBeNull();
  });

  it('reads no invoice number from ~ keys while identifying them as dossier keys', () => {
    expect(isDossierItemRef('fcp_1:~fds_1')).toBe(true);
    expect(isDossierItemRef('fcp_1:INV1')).toBe(false);
    expect(isDossierItemRef(null)).toBe(false);
    expect(invoiceNumberOfRef('fcp_1:~fds_1')).toBeNull();
    expect(invoiceNumberOfRef('fcp_1:INV1')).toBe('INV1');
    expect(invoiceNumberOfRef('fcp_1:')).toBeNull();
    expect(invoiceNumberOfRef(null)).toBeNull();
  });
});

describe('buildInvoiceProposal for numberless documents, cross-kind pairs and credit notes', () => {
  const payableRef = (result: ReturnType<typeof buildInvoiceProposal>) => {
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('expected ok');
    return result.lines.find((l) => l.accountCode === '1600')?.itemRef ?? null;
  };

  it('opens a ~ item for a numberless receipt or invoice with a counterparty', () => {
    const built = buildInvoiceProposal({
      kind: 'receipt',
      fields: receiptFields({ invoiceNumber: null }),
      accounts: ACCOUNTS,
      baseCurrency: 'EUR',
      counterparty: SUPPLIER,
      dossierId: 'fds_rcpt1',
    });
    expect(payableRef(built)).toBe('fcp_coffeeshop1:~fds_rcpt1');
    if (built.ok) expect(built.notes).not.toContain('no_item_ref');
  });

  it('opens no item when the counterparty is missing', () => {
    const built = buildInvoiceProposal({
      kind: 'receipt',
      fields: receiptFields({ invoiceNumber: null }),
      accounts: ACCOUNTS,
      baseCurrency: 'EUR',
      counterparty: null,
      dossierId: 'fds_rcpt1',
    });
    expect(payableRef(built)).toBeNull();
    if (built.ok) expect(built.notes).toContain('no_item_ref');
  });

  it('uses ~ key for the secondary side of an accepted cross-kind pair and preserves keptTildeKey on rebook', () => {
    const secondary = buildInvoiceProposal({
      kind: 'receipt',
      fields: receiptFields({ invoiceNumber: 'BON-100' }),
      accounts: ACCOUNTS,
      baseCurrency: 'EUR',
      counterparty: SUPPLIER,
      dossierId: 'fds_rcpt2',
      useDossierKey: true,
    });
    expect(payableRef(secondary)).toBe('fcp_coffeeshop1:~fds_rcpt2');

    const rebooked = buildInvoiceProposal({
      kind: 'receipt',
      fields: receiptFields({ invoiceNumber: 'BON-100' }),
      accounts: ACCOUNTS,
      baseCurrency: 'EUR',
      counterparty: SUPPLIER,
      dossierId: 'fds_rcpt3',
      keptTildeKey: 'fcp_coffeeshop1:~fds_rcpt3',
    });
    expect(payableRef(rebooked)).toBe('fcp_coffeeshop1:~fds_rcpt3');
  });

  it('books credit notes on creditedItemRef, else creditedInvoiceNumber, else own number or ~ key', () => {
    const linked = buildInvoiceProposal({
      kind: 'purchase_credit_note',
      fields: receiptFields({
        documentType: 'credit_note',
        invoiceNumber: 'CN-1',
        creditedInvoiceNumber: 'INV-999',
      }),
      accounts: ACCOUNTS,
      baseCurrency: 'EUR',
      counterparty: SUPPLIER,
      dossierId: 'fds_cn1',
      creditedItemRef: 'fcp_coffeeshop1:~fds_rcpt1',
    });
    expect(payableRef(linked)).toBe('fcp_coffeeshop1:~fds_rcpt1');

    const namingNumber = buildInvoiceProposal({
      kind: 'purchase_credit_note',
      fields: receiptFields({
        documentType: 'credit_note',
        invoiceNumber: 'CN-2',
        creditedInvoiceNumber: 'INV-500',
      }),
      accounts: ACCOUNTS,
      baseCurrency: 'EUR',
      counterparty: SUPPLIER,
      dossierId: 'fds_cn2',
    });
    expect(payableRef(namingNumber)).toBe('fcp_coffeeshop1:INV500');

    const namingNothingWithOwn = buildInvoiceProposal({
      kind: 'purchase_credit_note',
      fields: receiptFields({
        documentType: 'credit_note',
        invoiceNumber: 'CN-3',
        creditedInvoiceNumber: null,
      }),
      accounts: ACCOUNTS,
      baseCurrency: 'EUR',
      counterparty: SUPPLIER,
      dossierId: 'fds_cn3',
    });
    expect(payableRef(namingNothingWithOwn)).toBe('fcp_coffeeshop1:CN3');

    const namingNothingNumberless = buildInvoiceProposal({
      kind: 'purchase_credit_note',
      fields: receiptFields({
        documentType: 'credit_note',
        invoiceNumber: null,
        creditedInvoiceNumber: null,
      }),
      accounts: ACCOUNTS,
      baseCurrency: 'EUR',
      counterparty: SUPPLIER,
      dossierId: 'fds_cn4',
    });
    expect(payableRef(namingNothingNumberless)).toBe('fcp_coffeeshop1:~fds_cn4');
  });
});

describe('numberless receipt bank matching', () => {
  const receiptItem: OpenItemFacts = {
    itemRef: 'fcp_coffeeshop1:~fds_rcpt1',
    side: 'payable',
    counterpartyId: 'fcp_coffeeshop1',
    counterpartyName: 'Coffee Corner',
    invoiceNumber: null,
    open: 1210,
    currency: 'EUR',
    paymentReference: '9988776655',
    counterpartyIbans: ['NL91ABNA0417164300'],
    documentKind: 'receipt',
    documentDate: '2027-03-10',
  };

  const bankLine = (over: Partial<BankLineFacts> = {}): BankLineFacts => ({
    id: 'fbl_1',
    amount: -1210,
    currency: 'EUR',
    bookingDate: '2027-03-10',
    counterpartyName: 'Coffee Corner',
    counterpartyIban: 'NL91ABNA0417164300',
    description: 'PIN betaling Coffee Corner',
    endToEndId: null,
    ...over,
  });

  it('never matches a numberless receipt on IBAN and exact amount alone, only on a strong reference', () => {
    const ibanOnly = scoreBankMatch(bankLine(), receiptItem);
    expect(ibanOnly.strength).toBe('weak');
    expect(bestBankMatch(bankLine(), [receiptItem]).match).toBeNull();

    // The ~ key string itself is never matched as an invoice number.
    const tildeInDesc = scoreBankMatch(bankLine({ description: 'fds_rcpt1 ~fds_rcpt1' }), receiptItem);
    expect(tildeInDesc.signals).not.toContain('invoice_number');
    expect(bestBankMatch(bankLine({ description: 'fds_rcpt1 ~fds_rcpt1' }), [receiptItem]).match).toBeNull();

    // A strong payment reference matches strongly.
    const withRef = bestBankMatch(bankLine({ description: 'Ref 9988776655' }), [receiptItem]);
    expect(withRef.match?.strength).toBe('strong');
    expect(withRef.item?.itemRef).toBe(receiptItem.itemRef);
  });
});
