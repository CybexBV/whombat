import { describe, expect, it } from 'vitest';
import { orderBankAnswers } from './answers.js';
import {
  type CostBookingAccount,
  costAnswerAccounts,
  costBookingOf,
  isCostAnswer,
  isCostAnswerAccount,
  type PairDocumentFacts,
  type PairLineFacts,
  purchasePairOf,
} from './pairs.js';

const line = (over: Partial<PairLineFacts> = {}): PairLineFacts => ({
  amount: -4235,
  currency: 'EUR',
  bookingDate: '2027-03-10',
  counterpartyName: 'Paperclip Supplies',
  counterpartyIban: 'NL91ABNA0417164300',
  description: 'Card payment',
  endToEndId: null,
  ...over,
});

const doc = (over: Partial<PairDocumentFacts> = {}): PairDocumentFacts => ({
  kind: 'purchase_invoice',
  totalGross: 4235,
  currency: 'EUR',
  date: '2027-03-08',
  counterpartyName: 'Paperclip Supplies B.V.',
  counterpartyIbans: [],
  invoiceNumber: 'PST-2027-0042',
  paymentReference: null,
  ...over,
});

describe('purchasePairOf', () => {
  it('pairs a payment and a document of the same party with exactly the same amount', () => {
    expect(purchasePairOf(line(), doc())).toBe('party');
    expect(
      purchasePairOf(
        line({ counterpartyName: 'Someone Else' }),
        doc({ counterpartyIbans: ['NL91 ABNA 0417 1643 00'] }),
      ),
    ).toBe('party');
    expect(
      purchasePairOf(line({ counterpartyName: null, description: 'Invoice PST-2027-0042' }), doc()),
    ).toBe('party');
  });

  it('is an amount-only pair when the party differs', () => {
    expect(purchasePairOf(line({ counterpartyName: 'Other Shop', counterpartyIban: null }), doc())).toBe(
      'amount',
    );
  });

  it('never joins two suppliers that use the same invoice number', () => {
    const named = { description: 'Invoice INV-2027-001', counterpartyName: 'Supplier A' };
    const theirs = doc({ invoiceNumber: 'INV-2027-001', counterpartyName: 'Supplier B' });
    // Known, different IBANs: the number they share says nothing.
    expect(
      purchasePairOf(line({ ...named, counterpartyIban: 'NL91ABNA0417164300' }), {
        ...theirs,
        counterpartyIbans: ['NL29BANK0101010101'],
      }),
    ).toBe('amount');
    // No IBAN to compare, different names: the same.
    expect(purchasePairOf(line({ ...named, counterpartyIban: null }), theirs)).toBe('amount');
    // The IBAN decides before the name does.
    expect(
      purchasePairOf(
        line({ counterpartyName: 'Paperclip Supplies' }),
        doc({ counterpartyIbans: ['NL29BANK0101010101'] }),
      ),
    ).toBe('amount');
    // Only when neither IBAN nor name tells does the number named in the line count.
    expect(
      purchasePairOf(line({ ...named, counterpartyName: null, counterpartyIban: null }), {
        ...theirs,
        counterpartyIbans: ['NL29BANK0101010101'],
      }),
    ).toBe('party');
  });

  it('pairs an invoice that comes to less than nothing with money coming back', () => {
    expect(purchasePairOf(line({ amount: 4235 }), doc({ totalGross: -4235 }))).toBe('party');
    expect(purchasePairOf(line(), doc({ totalGross: -4235 }))).toBeNull();
    expect(purchasePairOf(line({ amount: 4235 }), doc({ kind: 'receipt', totalGross: -4235 }))).toBe('party');
  });

  it('holds receipts too, and a credit note against money in', () => {
    expect(purchasePairOf(line(), doc({ kind: 'receipt', invoiceNumber: null }))).toBe('party');
    expect(purchasePairOf(line({ amount: 4235 }), doc({ kind: 'purchase_credit_note' }))).toBe('party');
    expect(purchasePairOf(line({ amount: 4235 }), doc())).toBeNull();
    expect(purchasePairOf(line(), doc({ kind: 'sales_invoice' }))).toBeNull();
  });

  it('needs exactly the amount, the currency and the window', () => {
    expect(purchasePairOf(line({ amount: -4236 }), doc())).toBeNull();
    expect(purchasePairOf(line(), doc({ currency: 'USD' }))).toBeNull();
    expect(purchasePairOf(line({ bookingDate: '2027-02-22' }), doc())).toBe('party');
    expect(purchasePairOf(line({ bookingDate: '2027-02-21' }), doc())).toBeNull();
    expect(purchasePairOf(line({ bookingDate: '2027-05-07' }), doc())).toBe('party');
    expect(purchasePairOf(line({ bookingDate: '2027-05-08' }), doc())).toBeNull();
    expect(purchasePairOf(line(), doc({ date: null }))).toBeNull();
  });
});

describe('costBookingOf', () => {
  const accounts = new Map<string, CostBookingAccount>([
    ['1010', { code: '1010', type: 'asset', role: 'bank' }],
    ['1020', { code: '1020', type: 'asset', role: null }],
    ['0200', { code: '0200', type: 'asset', role: null }],
    ['1510', { code: '1510', type: 'asset', role: 'vat_receivable' }],
    ['1600', { code: '1600', type: 'liability', role: 'payables' }],
    ['4500', { code: '4500', type: 'expense', role: null }],
    ['4510', { code: '4510', type: 'expense', role: null }],
  ]);
  const banks = new Set(['1010', '1020']);
  const l = (accountCode: string, over: Record<string, unknown> = {}) => ({
    accountCode,
    itemRef: null,
    placeholder: false,
    sourceCurrency: null,
    ...over,
  });

  it('tells a simple cost booking from a split one', () => {
    const simple = { simple: true, snag: null };
    expect(costBookingOf([l('1010'), l('4500')], '1010', accounts, banks)).toEqual(simple);
    expect(costBookingOf([l('1010'), l('4500'), l('1510')], '1010', accounts, banks)).toEqual(simple);
    expect(costBookingOf([l('1010'), l('0200')], '1010', accounts, banks)).toEqual(simple);
  });

  it('says what keeps a cost booking from being simple', () => {
    const of = (lines: ReturnType<typeof l>[]) => costBookingOf(lines, '1010', accounts, banks);
    expect(of([l('1010'), l('4500'), l('4510')])).toEqual({ simple: false, snag: 'costs' });
    expect(of([l('1010'), l('4500'), l('1510'), l('1510')])).toEqual({ simple: false, snag: 'vat' });
    expect(of([l('1010'), l('4500', { sourceCurrency: 'USD' })])).toEqual({
      simple: false,
      snag: 'currency',
    });
  });

  it('is no cost booking with an item, a placeholder, another bank account or none of its own', () => {
    expect(costBookingOf([l('1010'), l('1600', { itemRef: 'cp:1' })], '1010', accounts, banks)).toBeNull();
    expect(costBookingOf([l('1010'), l('4500', { placeholder: true })], '1010', accounts, banks)).toBeNull();
    expect(costBookingOf([l('1010'), l('1020')], '1010', accounts, banks)).toBeNull();
    expect(costBookingOf([l('4500'), l('4510')], '1010', accounts, banks)).toBeNull();
    expect(costBookingOf([l('1010'), l('1510')], '1010', accounts, banks)).toBeNull();
  });

  it('knows the cost answers', () => {
    expect(isCostAnswer('receipt_lost')).toBe(true);
    expect(isCostAnswer('no_receipt_kind')).toBe(true);
    expect(isCostAnswer('for_accountant')).toBe(false);
  });
});

describe('the cost answers', () => {
  const account = (code: string, type: 'expense' | 'asset' | 'liability', role: string | null = null) => ({
    code,
    name: code,
    type,
    role,
    activeFrom: null as string | null,
    activeUntil: null as string | null,
  });
  const bankCodes = new Set(['1100']);

  it('book only on an open expense account (no role, or bank costs) or a role-less asset that holds no bank', () => {
    expect(isCostAnswerAccount(account('4200', 'expense'), '2026-09-01', bankCodes)).toBe(true);
    expect(isCostAnswerAccount(account('4600', 'expense', 'bank_costs'), '2026-09-01', bankCodes)).toBe(true);
    expect(isCostAnswerAccount(account('4000', 'expense', 'wages'), '2026-09-01', bankCodes)).toBe(false);
    expect(isCostAnswerAccount(account('0300', 'asset'), '2026-09-01', bankCodes)).toBe(true);
    expect(isCostAnswerAccount(account('1100', 'asset'), '2026-09-01', bankCodes)).toBe(false);
    expect(isCostAnswerAccount(account('2000', 'asset', 'suspense'), '2026-09-01', bankCodes)).toBe(false);
    expect(isCostAnswerAccount(account('1600', 'liability'), '2026-09-01', bankCodes)).toBe(false);
    const closed = { ...account('4210', 'expense'), activeUntil: '2026-08-31' };
    expect(isCostAnswerAccount(closed, '2026-09-01', bankCodes)).toBe(false);
    expect(
      costAnswerAccounts(
        [account('4200', 'expense'), account('0300', 'asset'), closed],
        '2026-09-01',
        bankCodes,
      ).map((a) => a.code),
    ).toEqual(['0300', '4200']);
  });

  it('come before the suspense answer on money out only, never to the tax office or without the switch', () => {
    const base = {
      amount: -1899,
      formKind: 'bv' as const,
      officialFiler: 'accountant' as const,
      isOwnAccount: false,
      isOtherBusiness: false,
      isTaxOffice: false,
      hasPayroll: false,
      vat5gMatched: false,
      payrollRoomMatched: false,
    };
    const on = orderBankAnswers({ ...base, costAnswers: true });
    expect(on.slice(-3)).toEqual(['receipt_lost', 'no_receipt_kind', 'for_accountant']);
    expect(orderBankAnswers(base)).not.toContain('receipt_lost');
    expect(orderBankAnswers({ ...base, costAnswers: true, amount: 1899 })).not.toContain('receipt_lost');
    expect(orderBankAnswers({ ...base, costAnswers: true, isTaxOffice: true })).not.toContain(
      'no_receipt_kind',
    );
    expect(orderBankAnswers({ ...base, costAnswers: true, isOwnAccount: true })).not.toContain(
      'receipt_lost',
    );
    expect(orderBankAnswers({ ...base, costAnswers: true, isOtherBusiness: true })).not.toContain(
      'receipt_lost',
    );
  });
});
