import type { InvoiceFields } from '@whombat/core';
import { emptyInvoiceFields } from '@whombat/core/finance';
import { describe, expect, it } from 'vitest';
import { amountsInCurrency, currencyAlone, rescaledMinor } from './currency';

const euros: InvoiceFields = {
  ...emptyInvoiceFields(),
  currency: 'EUR',
  totalNet: 123900,
  totalVat: 26100,
  totalGross: 150000,
  amountDue: null,
  vat: [{ vatCode: null, rate: null, base: 123900, vat: 26100 }],
  lines: [{ description: 'Stoelen', quantity: null, net: 123900, rate: null }],
};

describe('an invoice in another currency', () => {
  it('keeps each amount at the same value in the new currency’s decimals, or says which it can’t hold', () => {
    expect(rescaledMinor(150000, 2, 0)).toBe(1500);
    expect(rescaledMinor(1500, 0, 2)).toBe(150000);
    expect(rescaledMinor(150050, 2, 0)).toBeNull();
    expect(rescaledMinor(-1234, 2, 3)).toBe(-12340);
    const yen = amountsInCurrency(euros, 'EUR', 'JPY', () => false);
    expect(yen).toMatchObject({
      fields: {
        totalNet: 1239,
        totalVat: 261,
        totalGross: 1500,
        vat: [{ base: 1239, vat: 261 }],
        lines: [{ net: 1239 }],
      },
      moved: ['totalNet', 'totalVat', 'totalGross', 'vat.0.base', 'vat.0.vat', 'lines.0.net'],
    });
    // Given again in the new currency, an amount is left as given.
    const given = amountsInCurrency(euros, 'EUR', 'JPY', (path) => path === 'totalGross');
    expect(given).toMatchObject({ fields: { totalGross: 150000, totalNet: 1239 } });
    expect(amountsInCurrency({ ...euros, totalNet: 123950 }, 'EUR', 'JPY', () => false)).toEqual({
      cannot: 'totalNet',
    });
    expect(amountsInCurrency(euros, 'EUR', 'USD', () => false)).toEqual({ fields: euros, moved: [] });
  });

  it('knows a save that changes the decimals and none of the amounts', () => {
    expect(currencyAlone(euros, { ...euros, currency: 'JPY' })).toBe(true);
    expect(currencyAlone(euros, { ...euros, currency: 'USD' })).toBe(false);
    const moved = amountsInCurrency(euros, 'EUR', 'JPY', () => false);
    if (!('fields' in moved)) throw new Error('not moved');
    expect(currencyAlone(euros, { ...moved.fields, currency: 'JPY' })).toBe(false);
    // Nothing to read anew.
    const empty = { ...emptyInvoiceFields(), currency: 'EUR' };
    expect(currencyAlone(empty, { ...empty, currency: 'JPY' })).toBe(false);
  });
});
