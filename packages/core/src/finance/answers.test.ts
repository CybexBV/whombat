import { describe, expect, it } from 'vitest';
import {
  BANK_ANSWER_SPECS,
  currentAccountLimitForYear,
  currentAccountLimitTriggerCents,
  defaultPayrollPeriod,
  documentFitsBankLine,
  extractTaxPaymentReference,
  formatFiscalYearLabel,
  isTaxOfficeIban,
  lastEndedVatPeriod,
  maskPaymentReference,
  orderBankAnswers,
  payrollMonthChoices,
  payrollMonthRange,
  suspenseAnswerFor,
  vatAnswerPeriodChoices,
  vpbFiscalYearChoices,
} from './answers.js';

describe('Dutch tax office IBANs', () => {
  it('recognizes the Rabobank and earlier ING Belastingdienst IBANs and excludes dividend tax', () => {
    expect(isTaxOfficeIban('NL04 RABO 0200 1122 44')).toBe(true);
    expect(isTaxOfficeIban('nl86ingb0002445588')).toBe(true);
    expect(isTaxOfficeIban('NL36INGB0003445588')).toBe(true);
    // Dividend tax IBANs are explicitly excluded.
    expect(isTaxOfficeIban('NL04RABO0200181890')).toBe(false);
    expect(isTaxOfficeIban('NL26INGB0000441290')).toBe(false);
    expect(isTaxOfficeIban(null)).toBe(false);
  });
});

describe('BV current-account limit table', () => {
  it('returns €500,000 for 2026 and later years, and 90% (€450,000) as the look trigger', () => {
    expect(currentAccountLimitForYear(2026)).toBe(50_000_000);
    expect(currentAccountLimitForYear(2028)).toBe(50_000_000);
    expect(currentAccountLimitTriggerCents(2026)).toBe(45_000_000);
  });
});

describe('payment reference extraction and masking', () => {
  it('extracts a 16-digit betalingskenmerk from description or endToEndId and masks to last 4 digits', () => {
    expect(
      extractTaxPaymentReference({
        description: 'OMZETBELASTING 1234 5678 9012 3456 Q1 2026',
        endToEndId: null,
      }),
    ).toBe('1234 5678 9012 3456');
    expect(
      extractTaxPaymentReference({
        description: 'Belastingdienst',
        endToEndId: '8011223344556677',
      }),
    ).toBe('8011 2233 4455 6677');
    expect(
      extractTaxPaymentReference({
        description: 'Betalingskenmerk: 9988.7766.5544.3322',
      }),
    ).toBe('9988 7766 5544 3322');
    expect(maskPaymentReference('1234 5678 9012 3456')).toBe('•••• 3456');
    expect(maskPaymentReference(null)).toBeNull();
  });
});

describe('documentFitsBankLine (both ways)', () => {
  const baseLine = {
    id: 'fbl_1',
    administrationId: 'fad_1',
    bankAccountId: 'fba_1',
    bookingDate: '2026-04-10',
    amount: -12_100,
    currency: 'EUR',
    counterpartyName: 'Acme BV',
    counterpartyIban: 'NL91ABNA0417164300',
    description: 'Monthly hosting',
    endToEndId: null,
  };
  const baseDoc = {
    id: 'fds_1',
    administrationId: 'fad_1',
    kind: 'purchase_invoice' as const,
    status: 'ready' as const,
    setAside: false,
    invoiceNumber: 'INV-2026-041',
    counterpartyName: 'Acme BV',
    counterpartyIbans: ['NL91ABNA0417164300'],
    totalGross: 12_100,
    currency: 'EUR',
    issueDate: '2026-04-01',
    paymentReference: null,
  };

  it('matches within -14 to +60 days on party + exact amount, and rejects outside the window', () => {
    expect(documentFitsBankLine(baseLine, baseDoc)).toBe(true);
    expect(documentFitsBankLine({ ...baseLine, bookingDate: '2026-03-18' }, baseDoc)).toBe(true);
    expect(documentFitsBankLine({ ...baseLine, bookingDate: '2026-03-17' }, baseDoc)).toBe(false);
    expect(documentFitsBankLine({ ...baseLine, bookingDate: '2026-05-31' }, baseDoc)).toBe(true);
    // Monthly fixed bill from 3 months later must not match without a reference.
    expect(documentFitsBankLine({ ...baseLine, bookingDate: '2026-07-10' }, baseDoc)).toBe(false);
  });

  it('matches outside the date window when a strong invoice reference is present', () => {
    expect(
      documentFitsBankLine(
        { ...baseLine, bookingDate: '2026-09-10', description: 'Payment INV-2026-041' },
        baseDoc,
      ),
    ).toBe(true);
  });

  it('never matches a receipt on party and amount alone', () => {
    expect(documentFitsBankLine(baseLine, { ...baseDoc, kind: 'receipt', invoiceNumber: null })).toBe(false);
  });

  it('never matches a line naming another of the business’s own accounts', () => {
    const ownIbans = new Map([
      ['fba_1', 'NL02ABNA0123456789'],
      ['fba_2', 'NL91ABNA0417164300'],
    ]);
    expect(documentFitsBankLine(baseLine, baseDoc, { ownIbans })).toBe(false);
  });

  it('respects allowBooked for booked documents', () => {
    const bookedDoc = { ...baseDoc, status: 'booked' as const };
    expect(documentFitsBankLine(baseLine, bookedDoc)).toBe(false);
    expect(documentFitsBankLine(baseLine, bookedDoc, { allowBooked: true })).toBe(true);
  });
});

describe('orderBankAnswers', () => {
  const base = {
    amount: -50_000,
    formKind: 'bv' as const,
    officialFiler: 'accountant' as const,
    isOwnAccount: false,
    isOtherBusiness: false,
    isTaxOffice: false,
    hasPayroll: true,
    vat5gMatched: false,
    payrollRoomMatched: false,
  };

  it('offers only own_transfer and suspense on own-account transfers', () => {
    expect(orderBankAnswers({ ...base, isOwnAccount: true })).toEqual(['own_transfer', 'for_accountant']);
    expect(orderBankAnswers({ ...base, isOwnAccount: true, officialFiler: 'whombat' })).toEqual([
      'own_transfer',
      'decide_later',
    ]);
  });

  it('orders tax answers first (with current_account beside them in a BV) on a tax-office IBAN', () => {
    expect(orderBankAnswers({ ...base, isTaxOffice: true })).toEqual([
      'vat',
      'vpb',
      'payroll',
      'current_account',
      'own_transfer',
      'for_accountant',
    ]);
  });

  it('puts VAT first on a 5g match and Payroll first on a payroll-room match', () => {
    expect(orderBankAnswers({ ...base, vat5gMatched: true })[0]).toBe('vat');
    expect(orderBankAnswers({ ...base, payrollRoomMatched: true })[0]).toBe('payroll');
  });

  it('hides payroll when the business has no recent payroll or for incoming money', () => {
    expect(orderBankAnswers({ ...base, hasPayroll: false })).not.toContain('payroll');
    expect(orderBankAnswers({ ...base, amount: 50_000 })).not.toContain('payroll');
  });

  it('offers only form-neutral answers before formKind is confirmed and omits BV answers on other forms', () => {
    expect(orderBankAnswers({ ...base, formKind: null })).toEqual([
      'own_transfer',
      'vat',
      'payroll',
      'for_accountant',
    ]);
    expect(orderBankAnswers({ ...base, formKind: 'other' })).toEqual([
      'own_transfer',
      'vat',
      'payroll',
      'for_accountant',
    ]);
    expect(suspenseAnswerFor('accountant')).toBe('for_accountant');
    expect(suspenseAnswerFor('whombat')).toBe('decide_later');
    expect(suspenseAnswerFor('other')).toBe('decide_later');
  });

  it('drops own_transfer when the line names another business on the box', () => {
    expect(orderBankAnswers({ ...base, isOtherBusiness: true })).not.toContain('own_transfer');
  });

  it('orders Money to/from you for an eenmanszaak (first on tax-office lines), never on a BV, and omits BV answers', () => {
    const toSpec = BANK_ANSWER_SPECS.find((s) => s.answer === 'money_to_you');
    const fromSpec = BANK_ANSWER_SPECS.find((s) => s.answer === 'money_from_you');
    expect(toSpec).toMatchObject({ direction: 'out', forms: ['eenmanszaak'], role: 'private_withdrawals' });
    expect(fromSpec).toMatchObject({ direction: 'in', forms: ['eenmanszaak'], role: 'private_deposits' });

    // Tax-office outgoing for an eenmanszaak: Money to you comes FIRST (income tax & Zvw), then tax answers.
    expect(
      orderBankAnswers({ ...base, formKind: 'eenmanszaak', isTaxOffice: true, amount: -80_000 }),
    ).toEqual(['money_to_you', 'vat', 'payroll', 'own_transfer', 'for_accountant']);
    // Tax-office incoming for an eenmanszaak: Money from you comes FIRST, then VAT.
    expect(orderBankAnswers({ ...base, formKind: 'eenmanszaak', isTaxOffice: true, amount: 45_000 })).toEqual(
      ['money_from_you', 'vat', 'own_transfer', 'for_accountant'],
    );
    // Exact VAT 5g match still puts VAT ahead of Money to you.
    expect(
      orderBankAnswers({
        ...base,
        formKind: 'eenmanszaak',
        isTaxOffice: true,
        vat5gMatched: true,
        amount: -80_000,
      }).slice(0, 2),
    ).toEqual(['vat', 'money_to_you']);
    // Non-tax-office lines for an eenmanszaak: direction-scoped, no VPB or current_account.
    expect(orderBankAnswers({ ...base, formKind: 'eenmanszaak', amount: -25_000 })).toEqual([
      'own_transfer',
      'vat',
      'payroll',
      'money_to_you',
      'for_accountant',
    ]);
    expect(orderBankAnswers({ ...base, formKind: 'eenmanszaak', amount: 25_000 })).toEqual([
      'own_transfer',
      'vat',
      'money_from_you',
      'for_accountant',
    ]);
    // BV never sees Money to/from you (out or in, tax office or not).
    for (const amount of [-25_000, 25_000]) {
      for (const isTaxOffice of [false, true]) {
        const res = orderBankAnswers({ ...base, formKind: 'bv', amount, isTaxOffice });
        expect(res).not.toContain('money_to_you');
        expect(res).not.toContain('money_from_you');
      }
    }
  });

  it('asks money out to a company as a cost first, the rest in their order after', () => {
    const today = orderBankAnswers({ ...base, costAnswers: true });
    const company = orderBankAnswers({ ...base, costAnswers: true, party: 'company' });
    expect(company.slice(0, 2)).toEqual(['receipt_lost', 'no_receipt_kind']);
    expect(company.slice(2)).toEqual(today.filter((a) => a !== 'receipt_lost' && a !== 'no_receipt_kind'));
    // An exact match on this very payment still comes first; the tax office and money in keep their order.
    expect(orderBankAnswers({ ...base, costAnswers: true, party: 'company', vat5gMatched: true })[0]).toBe(
      'vat',
    );
    expect(orderBankAnswers({ ...base, costAnswers: true, party: 'company', isTaxOffice: true })).toEqual(
      orderBankAnswers({ ...base, costAnswers: true, isTaxOffice: true }),
    );
    expect(orderBankAnswers({ ...base, costAnswers: true, party: 'company', amount: 50_000 })).toEqual(
      orderBankAnswers({ ...base, costAnswers: true, amount: 50_000 }),
    );
    // Without the cost answers nothing moves.
    expect(orderBankAnswers({ ...base, party: 'company' })).toEqual(orderBankAnswers(base));
  });

  it('asks money out to what is usually private as the owner’s own money first', () => {
    expect(orderBankAnswers({ ...base, costAnswers: true, party: 'private' })[0]).toBe('current_account');
    expect(
      orderBankAnswers({ ...base, formKind: 'eenmanszaak', costAnswers: true, party: 'private' })[0],
    ).toBe('money_to_you');
    expect(orderBankAnswers({ ...base, costAnswers: true, party: null })).toEqual(
      orderBankAnswers({ ...base, costAnswers: true }),
    );
  });
});

describe('period pickers', () => {
  it('computes VAT periods, VPB fiscal years and payroll months cleanly', () => {
    expect(lastEndedVatPeriod('2026-04-15', 'quarter')).toBe('2026-Q1');
    expect(vatAnswerPeriodChoices('2026-04-15', 'quarter', '2026-01-01')).toContain('2025-Q4');

    const fys = vpbFiscalYearChoices('2026-04-15', 1, '2026-01-01');
    expect(fys[0]).toEqual({ from: '2026-01-01', to: '2026-12-31' });
    expect(formatFiscalYearLabel({ from: '2026-01-01', to: '2026-12-31' })).toBe('2026');
    expect(formatFiscalYearLabel({ from: '2025-10-01', to: '2026-12-31' })).toBe('2025-10-01 – 2026-12-31');

    expect(defaultPayrollPeriod('2026-02-24', 'net_salary')).toBe('2026-02');
    expect(defaultPayrollPeriod('2026-02-20', 'payroll_tax')).toBe('2026-01');
    expect(defaultPayrollPeriod('2026-02-20', 'pension')).toBe('2026-01');
    expect(payrollMonthChoices('2026-02-20')[0]).toBe('2026-03');
    expect(payrollMonthRange('2026-02')).toEqual({ from: '2026-02-01', to: '2026-02-28' });
    expect(payrollMonthRange('2026-P01')).toBeNull();
  });
});
