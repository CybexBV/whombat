import { describe, expect, it } from 'vitest';
import { FinanceBankAccountUpsertBody } from '../contracts/finance.js';
import { FinanceAdministrationInput, KnownCurrencyCode } from './finance.js';

describe('currencies a person may set', () => {
  it('takes only a currency whose decimals Whombat knows', () => {
    expect(KnownCurrencyCode.safeParse('JPY').success).toBe(true);
    // A real code with four decimals that the table doesn't have would be read with two.
    expect(KnownCurrencyCode.safeParse('CLF').success).toBe(false);
    const bank = { iban: 'NL91ABNA0417164300', name: 'Main', accountCode: '1100' };
    expect(FinanceBankAccountUpsertBody.safeParse({ ...bank, currency: 'CLF' }).success).toBe(false);
    expect(FinanceBankAccountUpsertBody.parse(bank).currency).toBe('EUR');
    expect(FinanceAdministrationInput.shape.baseCurrency.safeParse('CLF').success).toBe(false);
    expect(FinanceAdministrationInput.partial().safeParse({ baseCurrency: 'USD' }).success).toBe(true);
  });
});
