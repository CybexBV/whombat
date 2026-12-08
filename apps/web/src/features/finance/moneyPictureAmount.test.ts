import { formatLocaleNumber } from '@whombat/core/i18n';
import { describe, expect, it } from 'vitest';
import { type FinanceFormat, money, wholeEuros } from './format';
import { heroAmount, wholeAmount } from './MoneyPicture';

const makeFmt = (locale: string): FinanceFormat =>
  ({
    money: (cents: number, currency?: string | null) => money(cents, currency, locale),
    whole: (units: number) => wholeEuros(units, locale),
    count: (n: number) => formatLocaleNumber(n, locale),
  }) as FinanceFormat;

describe('MoneyPicture currency exponent formatting', () => {
  it('formats zero-decimal currencies like JPY without dividing by 100 or stripping thousands groups', () => {
    const en = makeFmt('en-GB');
    expect(wholeAmount(1500, 'JPY', en)).toBe('JPY\u00a01,500');
    expect(heroAmount(1500, 'JPY', en, false)).toBe('JPY\u00a01,500');
    expect(heroAmount(1500, 'JPY', en, true)).toBe('JPY\u00a01,500');

    const nl = makeFmt('nl-NL');
    expect(wholeAmount(1500, 'JPY', nl)).toBe('JPY\u00a01.500');
  });

  it('formats 2-decimal and 3-decimal currencies using their currency exponent', () => {
    const en = makeFmt('en-GB');
    expect(wholeAmount(150_000, 'EUR', en)).toBe('€1,500');
    expect(wholeAmount(150_000, 'USD', en)).toBe('$1,500');
    expect(wholeAmount(150_000, 'GBP', en)).toBe('GBP\u00a01,500');
    expect(wholeAmount(1_500_000, 'KWD', en)).toBe('KWD\u00a01,500');
    expect(heroAmount(150_050, 'EUR', en, true)).toBe('€1,500');
    expect(heroAmount(150_050, 'USD', en, true)).toBe('$1,500');
    expect(heroAmount(1_500_999, 'KWD', en, true)).toBe('KWD\u00a01,500');
  });
});
