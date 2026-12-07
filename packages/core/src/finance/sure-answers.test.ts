import { describe, expect, it } from 'vitest';
import { FinanceSureAnswer } from '../domain/finance-same-way.js';
import { DUTCH_TAX_OFFICE_IBANS } from './answers.js';
import {
  booksByItself,
  DUTCH_DIVIDEND_TAX_IBANS,
  isSavingsProductName,
  type OwnAccountBusiness,
  readBankLineTax,
  readDividendTaxMonth,
  readOwnAccountOutside,
  readSalaryMonth,
  readVatRefundQuarter,
  type SureAnswerCan,
  type SureAnswerLine,
  sameParty,
  sameWayAnswerOf,
  sameWayBody,
  sameWayParty,
  sureAnswerBody,
  sureAnswerFor,
  sureAnswerOfBooking,
  sureAnswerReading,
  suspenseTaxDescription,
} from './sure-answers.js';
import { betalingskenmerkCheckDigit } from './vat-filing.js';

const TAX = DUTCH_TAX_OFFICE_IBANS[0] as string;
const DIVIDEND = DUTCH_DIVIDEND_TAX_IBANS[0] as string;
const quarters = (period: string) => /^\d{4}-Q[1-4]$/.test(period);
const months = (period: string) => /^\d{4}-\d{2}$/.test(period);

/** A payment reference with a fitting check digit: `body` is fifteen digits (position 10 the tax). */
function reference(body: string): string {
  return `${betalingskenmerkCheckDigit(body)}${body}`;
}

/** VAT return (1), year digit, sub number, period code, sequence. */
const vatRef = (yearDigit: number, period: string) => reference(`12345678${'1'}${yearDigit}00${period}0`);
/** Payroll tax return (6). */
const payrollRef = (yearDigit: number, month: string) => reference(`12345678${'6'}${yearDigit}01${month}0`);

const line = (over: Partial<SureAnswerLine>): SureAnswerLine => ({
  amount: -10_000,
  bookingDate: '2026-08-07',
  description: '',
  endToEndId: null,
  counterpartyName: 'Belastingdienst',
  counterpartyIban: TAX,
  ...over,
});

const CAN: SureAnswerCan = {
  vat: true,
  vpb: true,
  payrollTax: true,
  netSalary: true,
  payrollInWhombat: true,
  ownTransfer: true,
  suspense: true,
  officialFiler: 'accountant',
  fiscalYearStartMonth: 1,
};

/** The business `Voorbeeld` (a BV) with one account in Finance, and another business's account on the box. */
const OWN: OwnAccountBusiness = {
  name: 'Voorbeeld',
  legalName: 'Voorbeeld B.V.',
  formKind: 'bv',
  ownIbans: new Set(['NL91ABNA0417164300']),
  otherBusinessIbans: new Set(['NL02RABO0123456789']),
};

/** A payment between `OWN` and someone, not the tax office's. */
const ownLine = (over: Partial<SureAnswerLine>): SureAnswerLine =>
  line({ amount: 4_000_000, counterpartyName: 'Voorbeeld B.V.', counterpartyIban: null, ...over });

describe('readings of a payment’s own words', () => {
  it('reads a VAT refund’s quarter from its text, and nothing without one', () => {
    expect(readVatRefundQuarter('TERUGGAAF NR. 123456789O016240 OB.2EKWART26 (VOORBEELD )')).toBe('2026-Q2');
    expect(readVatRefundQuarter('Teruggaaf OB 3e kwartaal 2026')).toBe('2026-Q3');
    expect(readVatRefundQuarter('OB.2EKWART26')).toBeNull();
    expect(readVatRefundQuarter('TERUGGAAF OB.1EKWART26 OB.2EKWART26')).toBeNull();
  });

  it('reads a dividend tax return’s month in its digital and paper forms', () => {
    expect(readDividendTaxMonth('123456789DIB26011001', '2026-01-29')).toBe('2026-01');
    expect(readDividendTaxMonth('123456789DIB20260501', '2026-06-01')).toBe('2026-05');
    expect(readDividendTaxMonth('123456789DIB2026050102', '2026-06-01')).toBeNull();
    expect(readDividendTaxMonth('12345678DIB26011001', '2026-01-29')).toBeNull();
    // A month after the payment reads as nothing.
    expect(readDividendTaxMonth('123456789DIB26091001', '2026-05-04')).toBeNull();
    expect(readDividendTaxMonth('Dividend uitkering', '2026-05-04')).toBeNull();
  });

  it('reads a salary’s month from its words, never without a salary word', () => {
    expect(readSalaryMonth('Salaris Mei 2026', '2026-06-09')).toBe('2026-05');
    expect(readSalaryMonth('Salary 05-2026', '2026-06-09')).toBe('2026-05');
    expect(readSalaryMonth('salaris december', '2027-01-03')).toBe('2026-12');
    expect(readSalaryMonth('salaris januari', '2026-12-28')).toBe('2027-01');
    expect(readSalaryMonth('Dividend uitkering mei deel 1/2', '2026-05-05')).toBeNull();
    expect(readSalaryMonth('Salarisadministratie mei 2026', '2026-06-01')).toBeNull();
    expect(readSalaryMonth('Salaris mei en juni 2026', '2026-06-30')).toBeNull();
    expect(readSalaryMonth('Loonheffing mei 2026', '2026-06-30')).toBeNull();
  });

  it('never reads a salary word that is a word of the party’s own name', () => {
    // A supplier called Van Loon: its invoice's words hold its name, not a salary.
    expect(readSalaryMonth('Factuur 2610 Van Loon juni 2026', '2026-06-30', 'Van Loon B.V.')).toBeNull();
    expect(readSalaryMonth('Factuur 2610 Van Loon juni 2026', '2026-06-30')).toBe('2026-06');
    // An employee of that name still has a salary.
    expect(readSalaryMonth('Salaris juni 2026 Van Loon', '2026-06-30', 'S. van Loon')).toBe('2026-06');
  });

  it('knows a bank’s savings and investment products by their own words only', () => {
    expect(isSavingsProductName('Zakelijke Oranje Spaarrekening')).toBe(true);
    expect(isSavingsProductName('Private Banking Spaarrekening')).toBe(true);
    expect(isSavingsProductName('Rabo BedrijfsSpaarRekening')).toBe(true);
    expect(isSavingsProductName('Beleggingsrekening')).toBe(true);
    expect(isSavingsProductName('Savings account')).toBe(true);
    expect(isSavingsProductName('Spaarrekeningenwinkel B.V.')).toBe(false);
    expect(isSavingsProductName('Sam Jansen')).toBe(false);
    expect(isSavingsProductName(null)).toBe(false);
  });
});

describe('a payment between the business and its own account outside Finance', () => {
  it('reads the business’s own name with its legal form, with or without an account number', () => {
    expect(readOwnAccountOutside(ownLine({}), OWN)).toBe(true);
    expect(readOwnAccountOutside(ownLine({ counterpartyName: 'VOORBEELD BV' }), OWN)).toBe(true);
    expect(readOwnAccountOutside(ownLine({ counterpartyIban: 'NL20INGB0001234567' }), OWN)).toBe(true);
    // Its legal name read as its trade name: the bank writes the legal one.
    expect(
      readOwnAccountOutside(ownLine({ counterpartyName: 'Voorbeeld Holding B.V.' }), {
        ...OWN,
        legalName: 'Voorbeeld Holding B.V.',
      }),
    ).toBe(true);
  });

  it('never without a legal form, under another form or name, or for an eenmanszaak', () => {
    expect(readOwnAccountOutside(ownLine({ counterpartyName: 'Voorbeeld' }), OWN)).toBe(false);
    expect(readOwnAccountOutside(ownLine({ counterpartyName: 'Voorbeeld C.V.' }), OWN)).toBe(false);
    expect(readOwnAccountOutside(ownLine({ counterpartyName: 'Voorbeeld Holding B.V.' }), OWN)).toBe(false);
    expect(readOwnAccountOutside(ownLine({}), { ...OWN, formKind: 'eenmanszaak' })).toBe(false);
    expect(
      readOwnAccountOutside(ownLine({ counterpartyName: 'Zakelijke Oranje Spaarrekening' }), {
        ...OWN,
        formKind: 'eenmanszaak',
      }),
    ).toBe(false);
  });

  it('reads a bank’s savings product only without an account number', () => {
    const savings = ownLine({ counterpartyName: 'Zakelijke Oranje Spaarrekening' });
    expect(readOwnAccountOutside(savings, OWN)).toBe(true);
    expect(readOwnAccountOutside({ ...savings, counterpartyIban: 'NL20INGB0001234567' }, OWN)).toBe(false);
  });

  it('leaves an account in Finance to its own handling: the business’s own, or another business’s', () => {
    expect(readOwnAccountOutside(ownLine({ counterpartyIban: 'NL91 ABNA 0417 1643 00' }), OWN)).toBe(false);
    expect(readOwnAccountOutside(ownLine({ counterpartyIban: 'NL02RABO0123456789' }), OWN)).toBe(false);
    // Nor the tax office or a payment provider under any name.
    expect(readOwnAccountOutside(ownLine({ counterpartyIban: TAX }), OWN)).toBe(false);
    expect(readOwnAccountOutside(ownLine({ counterpartyName: 'Voorbeeld B.V. via Mollie' }), OWN)).toBe(
      false,
    );
  });

  it('is an own transfer, as a dividend’s words don’t change, when the transit account is set', () => {
    const setup = { isVatPeriod: quarters, formKind: 'bv' as const, ownAccount: OWN };
    const deposit = ownLine({ description: 'Dividend' });
    expect(sureAnswerReading(deposit, setup)).toEqual({ answer: 'own_transfer' });
    expect(sureAnswerFor(sureAnswerReading(deposit, setup), CAN)).toEqual({ answer: 'own_transfer' });
    expect(sureAnswerFor(sureAnswerReading(deposit, setup), { ...CAN, ownTransfer: false })).toBeNull();
    // Money out to it too; without the business's facts nothing is read.
    expect(sureAnswerReading(ownLine({ amount: -50_000 }), setup)).toEqual({ answer: 'own_transfer' });
    expect(sureAnswerReading(deposit, { isVatPeriod: quarters, formKind: 'bv' })).toBeNull();
    expect(sureAnswerBody({ answer: 'own_transfer' })).toEqual({
      answer: 'own_transfer',
      expectedDraft: null,
    });
    expect(FinanceSureAnswer.safeParse({ answer: 'own_transfer' }).success).toBe(true);
  });
});

describe('readBankLineTax', () => {
  it('reads VAT with one of the business’s own periods that ended before the payment', () => {
    const paid = line({ description: vatRef(6, '24'), bookingDate: '2026-07-20' });
    expect(readBankLineTax(paid, quarters)).toEqual({ tax: 'vat', period: '2026-Q2', refund: false });
    // Not the business's cadence: the tax reads, its period doesn't.
    expect(readBankLineTax(paid, months)).toEqual({ tax: 'vat', period: null, refund: false });
  });

  it('reads payroll tax of a month ended before the payment', () => {
    const paid = line({ description: payrollRef(6, '10'), bookingDate: '2026-11-28' });
    expect(readBankLineTax(paid, quarters)).toEqual({ tax: 'payroll_tax', period: '2026-10', refund: false });
  });

  it('reads payroll tax paid during its own month, never of a month that starts after the payment', () => {
    // Paid with the salaries, before the month ends.
    const june = line({ description: payrollRef(6, '06'), bookingDate: '2026-06-22' });
    expect(readBankLineTax(june, quarters)).toEqual({ tax: 'payroll_tax', period: '2026-06', refund: false });
    expect(readBankLineTax({ ...june, bookingDate: '2026-06-01' }, quarters)?.period).toBe('2026-06');
    // July's reference paid in June names a month that hasn't started: the tax reads, its period doesn't.
    const early = line({ description: payrollRef(6, '07'), bookingDate: '2026-06-30' });
    expect(readBankLineTax(early, quarters)).toEqual({ tax: 'payroll_tax', period: null, refund: false });
  });

  it('keeps VAT’s own rule: a quarter still running has no period', () => {
    const during = line({ description: vatRef(6, '24'), bookingDate: '2026-06-20' });
    expect(readBankLineTax(during, quarters)).toEqual({ tax: 'vat', period: null, refund: false });
  });

  it('reads a refund only as money in, and dividend tax only as money out', () => {
    const refund = { description: 'TERUGGAAF NR. 1 OB.2EKWART26', bookingDate: '2026-08-07' };
    expect(readBankLineTax(line({ ...refund, amount: 99_600 }), quarters)).toEqual({
      tax: 'vat',
      period: '2026-Q2',
      refund: true,
    });
    expect(readBankLineTax(line({ ...refund, amount: -99_600 }), quarters)).toBeNull();
    const dividend = line({ description: '123456789DIB26011001', bookingDate: '2026-01-29' });
    expect(readBankLineTax({ ...dividend, counterpartyIban: DIVIDEND }, quarters)).toEqual({
      tax: 'dividend_tax',
      period: '2026-01',
      refund: false,
    });
    // By the tax office's name, on an account of its own not listed.
    expect(readBankLineTax({ ...dividend, counterpartyIban: 'NL91ABNA0417164300' }, quarters)?.tax).toBe(
      'dividend_tax',
    );
  });

  it('reads nothing for a line that isn’t the tax office’s, or a reference that doesn’t read', () => {
    expect(
      readBankLineTax(
        line({ counterpartyName: 'Voorbeeld', counterpartyIban: 'NL91ABNA0417164300' }),
        quarters,
      ),
    ).toBeNull();
    expect(readBankLineTax(line({ description: 'not a reference' }), quarters)).toBeNull();
  });
});

describe('sureAnswerReading and sureAnswerFor', () => {
  const setup = { isVatPeriod: quarters, formKind: 'bv' as const };

  it('fills in VAT, a VAT refund and payroll tax', () => {
    const vat = sureAnswerReading(line({ description: vatRef(6, '24'), bookingDate: '2026-07-20' }), setup);
    expect(sureAnswerFor(vat, CAN)).toEqual({ answer: 'vat', vatPeriod: '2026-Q2', refund: false });
    const refund = sureAnswerReading(
      line({ description: 'TERUGGAAF OB.2EKWART26', amount: 99_600, bookingDate: '2026-08-07' }),
      setup,
    );
    expect(sureAnswerFor(refund, CAN)).toEqual({ answer: 'vat', vatPeriod: '2026-Q2', refund: true });
    const payroll = sureAnswerReading(
      line({ description: payrollRef(6, '10'), bookingDate: '2026-11-28' }),
      setup,
    );
    expect(sureAnswerFor(payroll, CAN)).toEqual({
      answer: 'payroll',
      part: 'payroll_tax',
      period: '2026-10',
    });
    expect(sureAnswerFor(payroll, { ...CAN, payrollTax: false, suspense: false })).toBeNull();
  });

  it('gives payroll tax no payroll run covers to the accountant, with its period', () => {
    const june = sureAnswerReading(
      line({ description: payrollRef(6, '06'), bookingDate: '2026-06-22' }),
      setup,
    );
    expect(sureAnswerFor(june, { ...CAN, payrollTax: false })).toEqual({
      answer: 'for_accountant',
      tax: 'payroll_tax',
      period: '2026-06',
    });
    expect(sureAnswerFor(june, { ...CAN, payrollTax: false, officialFiler: 'whombat' })?.answer).toBe(
      'decide_later',
    );
    // Any legal form pays payroll tax for its staff.
    const one = sureAnswerReading(line({ description: payrollRef(6, '05'), bookingDate: '2026-06-09' }), {
      ...setup,
      formKind: 'eenmanszaak',
    });
    expect(sureAnswerFor(one, { ...CAN, payrollTax: false })).toMatchObject({
      tax: 'payroll_tax',
      period: '2026-05',
    });
    // A salary where payroll runs in Whombat waits for its run.
    const salary = sureAnswerReading(
      line({
        counterpartyName: 'Voorbeeld, Jan',
        counterpartyIban: 'NL91ABNA0417164300',
        description: 'Salaris Mei 2026',
        bookingDate: '2026-06-09',
      }),
      setup,
    );
    expect(sureAnswerFor(salary, { ...CAN, netSalary: false })).toBeNull();
  });

  it('reads the accountant’s answer for payroll tax by its tax and period, four weeks too', () => {
    const sure = { answer: 'for_accountant', tax: 'payroll_tax', period: '2026-06' } as const;
    expect(FinanceSureAnswer.safeParse(sure).success).toBe(true);
    expect(FinanceSureAnswer.safeParse({ ...sure, period: '2026-P03' }).success).toBe(true);
    expect(FinanceSureAnswer.safeParse({ ...sure, tax: 'dividend_tax', period: '2026-P03' }).success).toBe(
      false,
    );
    expect(FinanceSureAnswer.safeParse({ ...sure, tax: 'vat' }).success).toBe(false);
  });

  it('names the tax and its period in the draft, never the reference', () => {
    const payroll = line({ description: payrollRef(6, '06'), bookingDate: '2026-06-22' });
    expect(suspenseTaxDescription(payroll)).toBe('Payroll tax · 2026-06');
    const dividend = line({ description: '123456789DIB26011001', bookingDate: '2026-01-29' });
    expect(suspenseTaxDescription({ ...dividend, counterpartyIban: DIVIDEND })).toBe(
      'Dividend tax · 2026-01',
    );
    expect(
      suspenseTaxDescription(line({ description: vatRef(6, '24'), bookingDate: '2026-07-20' })),
    ).toBeNull();
    expect(
      suspenseTaxDescription(line({ counterpartyName: 'Voorbeeld', counterpartyIban: 'NL91ABNA0417164300' })),
    ).toBeNull();
    // A salary by its month, never with its own words.
    const salary = line({
      counterpartyName: 'Sam Jansen',
      counterpartyIban: 'NL91ABNA0417164300',
      description: 'Salaris Juni 2026 S. Jansen',
      bookingDate: '2026-06-25',
    });
    expect(suspenseTaxDescription(salary)).toBe('Net salary · 2026-06');
    expect(suspenseTaxDescription({ ...salary, amount: 10_000 })).toBeNull();
  });

  it('sends dividend tax to the accountant, only for a BV', () => {
    const dividend = line({ description: '123456789DIB26011001', bookingDate: '2026-01-29' });
    expect(sureAnswerFor(sureAnswerReading(dividend, setup), CAN)).toEqual({
      answer: 'for_accountant',
      tax: 'dividend_tax',
      period: '2026-01',
    });
    expect(
      sureAnswerFor(sureAnswerReading(dividend, setup), { ...CAN, officialFiler: 'whombat' })?.answer,
    ).toBe('decide_later');
    expect(sureAnswerReading(dividend, { ...setup, formKind: 'eenmanszaak' })).toBeNull();
  });

  it('gives a salary where no payroll runs in Whombat to the accountant, with its month', () => {
    const salary = sureAnswerReading(
      line({
        counterpartyName: 'Sam Jansen',
        counterpartyIban: 'NL91ABNA0417164300',
        description: 'Salaris Juni 2026',
        bookingDate: '2026-06-25',
      }),
      setup,
    );
    const none = { ...CAN, netSalary: false, payrollInWhombat: false };
    expect(sureAnswerFor(salary, none)).toEqual({
      answer: 'for_accountant',
      tax: 'net_salary',
      period: '2026-06',
    });
    expect(sureAnswerFor(salary, { ...none, officialFiler: 'whombat' })?.answer).toBe('decide_later');
    expect(sureAnswerFor(salary, { ...none, suspense: false })).toBeNull();
    // Where its run can take it, the payroll answer stays first.
    expect(sureAnswerFor(salary, CAN)).toMatchObject({ answer: 'payroll', part: 'net_salary' });
    // A supplier named Van Loon is no salary.
    const supplier = line({
      counterpartyName: 'Van Loon B.V.',
      counterpartyIban: 'NL91ABNA0417164300',
      description: 'Factuur 2610 Van Loon juni 2026',
    });
    expect(sureAnswerReading(supplier, setup)).toBeNull();
  });

  it('reads the accountant’s answer for a net salary by its month, never four weeks', () => {
    const sure = { answer: 'decide_later', tax: 'net_salary', period: '2026-06' } as const;
    expect(FinanceSureAnswer.safeParse(sure).success).toBe(true);
    expect(FinanceSureAnswer.safeParse({ ...sure, period: '2026-P03' }).success).toBe(false);
    expect(sureAnswerBody(sure)).toEqual({ answer: 'decide_later', expectedDraft: null });
  });

  it('names net salary only from a salary word, never from the name alone', () => {
    const person = { counterpartyName: 'Voorbeeld, Jan', counterpartyIban: 'NL91ABNA0417164300' };
    const salary = sureAnswerReading(
      line({ ...person, description: 'Salaris Mei 2026', bookingDate: '2026-06-09' }),
      setup,
    );
    expect(sureAnswerFor(salary, CAN)).toEqual({ answer: 'payroll', part: 'net_salary', period: '2026-05' });
    expect(sureAnswerReading(line({ ...person, description: 'Mei 2026' }), setup)).toBeNull();
    expect(
      sureAnswerReading(
        line({
          counterpartyName: 'Voorbeeld via Stripe',
          counterpartyIban: null,
          description: 'Salaris mei 2026',
        }),
        setup,
      ),
    ).toBeNull();
  });

  it('gives no answer for an unreadable period, income tax, or a role not set', () => {
    expect(
      sureAnswerReading(line({ description: vatRef(6, '24'), bookingDate: '2026-07-20' }), {
        ...setup,
        isVatPeriod: months,
      }),
    ).toBeNull();
    const incomeTax = line({ description: reference('123456787068000') });
    expect(sureAnswerReading(incomeTax, setup)).toBeNull();
    const vat = sureAnswerReading(line({ description: vatRef(6, '24'), bookingDate: '2026-07-20' }), setup);
    expect(sureAnswerFor(vat, { ...CAN, vat: false })).toBeNull();
  });

  it('makes the body the answer op takes', () => {
    expect(sureAnswerBody({ answer: 'vat', vatPeriod: '2026-Q2', refund: true })).toEqual({
      answer: 'vat',
      vatPeriod: '2026-Q2',
      expectedDraft: null,
    });
    expect(sureAnswerBody({ answer: 'for_accountant', tax: 'dividend_tax', period: '2026-01' })).toEqual({
      answer: 'for_accountant',
      expectedDraft: null,
    });
  });
});

describe('what Whombat books by itself', () => {
  it('books a tax’s sure answer, a salary for the accountant and an own transfer, never Decide later or a salary a run pays', () => {
    const year = { from: '2025-01-01', to: '2025-12-31' };
    expect(booksByItself({ answer: 'vat', vatPeriod: '2026-Q3', refund: true })).toBe(true);
    expect(booksByItself({ answer: 'vpb', fiscalYear: year })).toBe(true);
    expect(booksByItself({ answer: 'payroll', part: 'payroll_tax', period: '2026-06' })).toBe(true);
    expect(booksByItself({ answer: 'for_accountant', tax: 'dividend_tax', period: '2026-05' })).toBe(true);
    expect(booksByItself({ answer: 'for_accountant', tax: 'payroll_tax', period: '2026-06' })).toBe(true);
    expect(booksByItself({ answer: 'payroll', part: 'net_salary', period: '2026-06' })).toBe(false);
    expect(booksByItself({ answer: 'decide_later', tax: 'payroll_tax', period: '2026-06' })).toBe(false);
    expect(booksByItself({ answer: 'for_accountant', tax: 'net_salary', period: '2026-06' })).toBe(true);
    expect(booksByItself({ answer: 'decide_later', tax: 'net_salary', period: '2026-06' })).toBe(false);
    expect(booksByItself({ answer: 'own_transfer' })).toBe(true);
  });

  it('reads back what a booking was booked as, from its origin and the payment’s own words', () => {
    const refund = line({ amount: 8_000, description: 'TERUGGAAF NR. 000000000 OB.3EKWART26' });
    expect(sureAnswerOfBooking({ kind: 'answer', answer: 'vat', vatPeriod: '2026-Q3' }, refund)).toEqual({
      answer: 'vat',
      vatPeriod: '2026-Q3',
      refund: true,
    });
    const payroll = line({ description: payrollRef(6, '06'), bookingDate: '2026-06-22' });
    expect(sureAnswerOfBooking({ kind: 'answer', answer: 'for_accountant' }, payroll)).toEqual({
      answer: 'for_accountant',
      tax: 'payroll_tax',
      period: '2026-06',
    });
    expect(
      sureAnswerOfBooking(
        { kind: 'answer', answer: 'payroll', payroll: { part: 'payroll_tax', period: '2026-06' } },
        payroll,
      ),
    ).toEqual({ answer: 'payroll', part: 'payroll_tax', period: '2026-06' });
    const salary = line({
      counterpartyName: 'Sam Jansen',
      counterpartyIban: 'NL91ABNA0417164300',
      description: 'Salaris Juni 2026',
      bookingDate: '2026-06-25',
    });
    expect(sureAnswerOfBooking({ kind: 'answer', answer: 'for_accountant' }, salary)).toEqual({
      answer: 'for_accountant',
      tax: 'net_salary',
      period: '2026-06',
    });
    expect(sureAnswerOfBooking({ kind: 'answer', answer: 'own_transfer' }, ownLine({}))).toEqual({
      answer: 'own_transfer',
    });
    // Words that name no tax, or another kind of draft, read as nothing.
    expect(sureAnswerOfBooking({ kind: 'answer', answer: 'for_accountant' }, line({}))).toBeNull();
    expect(sureAnswerOfBooking({ kind: 'match' }, payroll)).toBeNull();
  });
});

describe('the same way for the rest', () => {
  it('takes the party by account, by name only without one, never a provider’s', () => {
    expect(sameWayParty({ counterpartyIban: 'nl91 abna 0417 1643 00', counterpartyName: 'X' })).toEqual({
      iban: 'NL91ABNA0417164300',
    });
    expect(
      sameWayParty({ counterpartyIban: null, counterpartyName: 'Voorbeeld Spaarrekening B.V.' }),
    ).toEqual({
      name: 'voorbeeld spaarrekening',
    });
    expect(
      sameWayParty({ counterpartyIban: 'NL91ABNA0417164300', counterpartyName: 'Shop via Mollie' }),
    ).toBeNull();
    expect(
      sameParty(
        { counterpartyIban: null, counterpartyName: 'Voorbeeld B.V.' },
        { counterpartyIban: 'NL91ABNA0417164300', counterpartyName: 'Voorbeeld B.V.' },
      ),
    ).toBe(false);
  });

  it('strips the period off the answer the others take', () => {
    expect(sameWayAnswerOf({ answer: 'vat', vatPeriod: '2026-Q2', expectedDraft: null })).toEqual({
      answer: 'vat',
    });
    expect(
      sameWayAnswerOf({ answer: 'payroll', part: 'pension', period: '2026-05', expectedDraft: null }),
    ).toBeNull();
    expect(sameWayAnswerOf({ answer: 'receipt_lost', expectedDraft: null })).toBeNull();
  });

  it('gives each tax office line its own period, only for the same tax', () => {
    const ctx = { sourceTax: 'vat' as const, isVatPeriod: quarters, fiscalYearStartMonth: 1 };
    const q1 = line({ description: 'TERUGGAAF OB.1EKWART26', amount: 151_800, bookingDate: '2026-07-24' });
    expect(sameWayBody({ answer: 'vat' }, q1, ctx)).toEqual({
      answer: 'vat',
      vatPeriod: '2026-Q1',
      expectedDraft: null,
    });
    // Payroll tax isn't VAT, and a line whose period doesn't read is left out.
    expect(
      sameWayBody(
        { answer: 'vat' },
        line({ description: payrollRef(6, '10'), bookingDate: '2026-11-28' }),
        ctx,
      ),
    ).toBeNull();
    expect(sameWayBody({ answer: 'vat' }, line({ description: 'TERUGGAAF', amount: 100 }), ctx)).toBeNull();
    // Another answer for the tax office still needs the same tax.
    expect(sameWayBody({ answer: 'for_accountant' }, q1, ctx)).toEqual({
      answer: 'for_accountant',
      expectedDraft: null,
    });
  });

  it('gives each salary its own month, and other answers as they are', () => {
    const ctx = { sourceTax: null, isVatPeriod: quarters, fiscalYearStartMonth: 1 };
    const person = { counterpartyName: 'Voorbeeld, Jan', counterpartyIban: 'NL91ABNA0417164300' };
    expect(
      sameWayBody(
        { answer: 'payroll', part: 'net_salary' },
        line({ ...person, description: 'Salaris Juni 2026', bookingDate: '2026-06-22' }),
        ctx,
      ),
    ).toEqual({ answer: 'payroll', part: 'net_salary', period: '2026-06', expectedDraft: null });
    expect(
      sameWayBody({ answer: 'payroll', part: 'net_salary' }, line({ ...person, description: 'Bonus' }), ctx),
    ).toBeNull();
    expect(sameWayBody({ answer: 'current_account' }, line(person), ctx)).toEqual({
      answer: 'current_account',
      expectedDraft: null,
    });
    // A tax office line never takes a non-tax answer's offer.
    expect(
      sameWayBody({ answer: 'current_account' }, line({ description: payrollRef(6, '10') }), ctx),
    ).toBeNull();
  });
});
