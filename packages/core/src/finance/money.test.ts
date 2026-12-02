import { describe, expect, it } from 'vitest';
import {
  addMinor,
  convertMinor,
  currencyExponent,
  decimalToMinor,
  impliedFxRate,
  isKnownCurrency,
  knownCurrencyExponent,
  MoneyRangeError,
  minorToDecimal,
  parseAmount,
  parseDecimalText,
  percentOf,
  sameFxRate,
  searchedAmount,
  splitEvenly,
  splitMinor,
  sumMinor,
  wholeUnits,
} from './money.js';

describe('reading amounts', () => {
  it.each([
    ['1.234,56', 123456],
    ['1,234.56', 123456],
    ['-12,50', -1250],
    ['€ 12', 1200],
    ['€12,-', 1200],
    ['€ 1.234,-', 123400],
    ['12,50 EUR', 1250],
    ['EUR -12,50', -1250],
    ['-€ 12,50', -1250],
    ['12,50-', -1250],
    ['(12,50)', -1250],
    ['−7,25', -725],
    ['1 234,56', 123456],
    ['1 234,56', 123456],
    ["1'234.56", 123456],
    ['1.234.567,89', 123456789],
    ['1,234,567.89', 123456789],
    ['0,5', 50],
    ['12.5', 1250],
    ['+3,00', 300],
    ['0', 0],
    ['-0,00', 0],
  ])('%s is %i cents', (text, cents) => {
    expect(parseAmount(text)).toBe(cents);
  });

  it('reads a lone separator before three digits as thousands, unless the notation says otherwise', () => {
    expect(parseAmount('1.234')).toBe(123400);
    expect(parseAmount('1,234')).toBe(123400);
    expect(parseAmount('1.234', { notation: 'nl' })).toBe(123400);
    expect(parseAmount('1,234', { notation: 'en' })).toBe(123400);
    // In Dutch a comma is always the decimal sign, so three decimals don't fit cents.
    expect(parseAmount('1,234', { notation: 'nl' })).toBeNull();
    expect(parseAmount('1.234', { notation: 'en' })).toBeNull();
    expect(parseAmount('1,234', { notation: 'nl', exponent: 3 })).toBe(1234);
    expect(parseAmount('0,125', { exponent: 3 })).toBe(125);
  });

  it('refuses what is not one amount', () => {
    for (const text of ['', 'abc', '12,34,5', '1.23.4', '12 ,50', '1.234,56.7', '€', '--', '12a']) {
      expect(parseAmount(text), text).toBeNull();
    }
  });

  it('refuses more decimals than the currency has unless asked to round', () => {
    expect(parseAmount('1,005')).toBe(100500);
    expect(parseAmount('0,005')).toBeNull();
    expect(parseAmount('0,005', { round: true })).toBe(1);
    expect(parseAmount('-0,005', { round: true })).toBe(-1);
    expect(parseAmount('12,3449', { round: true })).toBe(1234);
  });

  it('keeps the currency’s own decimals', () => {
    expect(currencyExponent('JPY')).toBe(0);
    expect(currencyExponent('eur')).toBe(2);
    expect(currencyExponent('KWD')).toBe(3);
    expect(currencyExponent('XYZ')).toBe(2);
    expect(currencyExponent(null)).toBe(2);
    expect(isKnownCurrency('XYZ')).toBe(false);
    expect(parseAmount('¥ 1.500', { exponent: currencyExponent('JPY') })).toBe(1500);
    expect(decimalToMinor('1.5', 0)).toBeNull();
    expect(decimalToMinor('12.345', 3)).toBe(12345);
  });

  it('reads zeros past a currency’s decimals, and knows which currencies it has decimals for', () => {
    expect(decimalToMinor('12.500', 2)).toBe(1250);
    expect(decimalToMinor('1500.00', 0)).toBe(1500);
    expect(decimalToMinor('12.501', 2)).toBeNull();
    expect(knownCurrencyExponent('jpy')).toBe(0);
    expect(knownCurrencyExponent('KWD')).toBe(3);
    // Chile's unit of account has four decimals: a code without known decimals has none to guess.
    expect(knownCurrencyExponent('CLF')).toBeNull();
    expect(knownCurrencyExponent(null)).toBeNull();
  });

  it('gives the plain decimal it read', () => {
    expect(parseDecimalText('€ 1.234,5')).toBe('1234.5');
    expect(parseDecimalText('(0,10)')).toBe('-0.10');
  });

  it('writes minor units back as a decimal', () => {
    expect(minorToDecimal(123456)).toBe('1234.56');
    expect(minorToDecimal(-5)).toBe('-0.05');
    expect(minorToDecimal(1500, 0)).toBe('1500');
    expect(minorToDecimal(7, 3)).toBe('0.007');
  });
});

describe('sums', () => {
  it('adds amounts', () => {
    expect(sumMinor([100, -30, 5])).toBe(75);
    expect(addMinor(1, 2, 3)).toBe(6);
    expect(sumMinor([])).toBe(0);
  });

  it('throws once a sum leaves the safe range', () => {
    expect(() => sumMinor([Number.MAX_SAFE_INTEGER, 1])).toThrow(MoneyRangeError);
    expect(() => sumMinor([0.5])).toThrow(MoneyRangeError);
    expect(() => sumMinor([Number.MIN_SAFE_INTEGER, -1])).toThrow(MoneyRangeError);
  });
});

describe('exchange rates', () => {
  it('converts with a decimal rate, half away from zero', () => {
    expect(convertMinor(10000, '0.9215')).toBe(9215);
    expect(convertMinor(1, '0.5')).toBe(1);
    expect(convertMinor(-1, '0.5')).toBe(-1);
    expect(convertMinor(3, '0.5')).toBe(2);
    expect(convertMinor(12345, '1.0825')).toBe(13363);
    expect(convertMinor(0, '1.2')).toBe(0);
  });

  it('takes each currency’s decimals into account', () => {
    // ¥1,000 at €0.0061 per yen is €6.10.
    expect(convertMinor(1000, '0.0061', { from: 0, to: 2 })).toBe(610);
    // €10.00 at ¥163.5 per euro is ¥1,635.
    expect(convertMinor(1000, '163.5', { from: 2, to: 0 })).toBe(1635);
  });

  it('refuses a rate that isn’t one', () => {
    expect(() => convertMinor(100, '0')).toThrow(RangeError);
    expect(() => convertMinor(100, '-1.2')).toThrow(RangeError);
    expect(() => convertMinor(100, '1,2')).toThrow(RangeError);
    expect(() => convertMinor(100, '1.12345678901')).toThrow(RangeError);
  });

  it('throws when the result leaves the safe range', () => {
    expect(() => convertMinor(Number.MAX_SAFE_INTEGER, '2')).toThrow(MoneyRangeError);
  });

  it('works out the rate two amounts imply', () => {
    expect(impliedFxRate(10000, 9215)).toBe('0.9215');
    expect(impliedFxRate(-300, -100)).toBe('0.3333333333');
    expect(impliedFxRate(1000, 610, { from: 0, to: 2 })).toBe('0.0061');
    expect(impliedFxRate(100, 0)).toBeNull();
    expect(impliedFxRate(100, -50)).toBeNull();
  });

  it('tells the same rate however it is written', () => {
    expect(sameFxRate('0.9', '0.90')).toBe(true);
    expect(sameFxRate('1', '1.0000')).toBe(true);
    expect(sameFxRate('0.9', '0.91')).toBe(false);
    expect(sameFxRate('0', '0.0')).toBe(false);
    expect(sameFxRate(null, '0.9')).toBe(false);
  });
});

describe('percentages and whole euros', () => {
  it('computes VAT over a base, half away from zero', () => {
    expect(percentOf(10000, '21')).toBe(2100);
    expect(percentOf(1050, '21')).toBe(221);
    expect(percentOf(-1050, '21')).toBe(-221);
    expect(percentOf(999, '9')).toBe(90);
    expect(percentOf(1000, '5.5')).toBe(55);
  });

  it('rounds to whole units in the filer’s favour', () => {
    expect(wholeUnits(123499, 'down')).toBe(1234);
    expect(wholeUnits(123401, 'up')).toBe(1235);
    expect(wholeUnits(123400, 'up')).toBe(1234);
    expect(wholeUnits(-1050, 'down')).toBe(-11);
    expect(wholeUnits(-1050, 'up')).toBe(-10);
  });
});

describe('splitting', () => {
  it('never loses a cent', () => {
    const parts = splitMinor(10000, [1, 1, 1]);
    expect(parts).toEqual([3334, 3333, 3333]);
    expect(parts.reduce((a, b) => a + b, 0)).toBe(10000);
  });

  it('splits in proportion and gives the leftover cents to the largest remainders', () => {
    expect(splitMinor(100, [2, 1])).toEqual([67, 33]);
    expect(splitMinor(1001, [500, 300, 200])).toEqual([501, 300, 200]);
    expect(splitMinor(-100, [1, 1, 1])).toEqual([-34, -33, -33]);
    expect(splitMinor(5, [0, 1, 0])).toEqual([0, 5, 0]);
    expect(splitMinor(10, [0, 0])).toEqual([5, 5]);
  });

  it('splits evenly', () => {
    expect(splitEvenly(1001, 4)).toEqual([251, 250, 250, 250]);
    expect(splitEvenly(0, 2)).toEqual([0, 0]);
  });

  it('refuses nothing to split over and odd weights', () => {
    expect(() => splitMinor(100, [])).toThrow(RangeError);
    expect(() => splitMinor(100, [-1, 2])).toThrow(RangeError);
    expect(() => splitEvenly(100, 0)).toThrow(RangeError);
  });

  it('adds up for any amount and weights', () => {
    for (let total = -250; total <= 250; total += 17) {
      for (const weights of [[1], [3, 7], [1, 2, 3, 4], [123, 0, 456]]) {
        const parts = splitMinor(total, weights);
        expect(parts.reduce((a, b) => a + b, 0)).toBe(total);
      }
    }
  });
});

describe('an amount typed to find an invoice', () => {
  it('reads either language’s way, in the currency’s decimals', () => {
    expect(searchedAmount('1391,50')).toBe(139150);
    expect(searchedAmount('1,391.50')).toBe(139150);
    expect(searchedAmount('1.391,50')).toBe(139150);
    expect(searchedAmount('€ 3,025.00')).toBe(302500);
    expect(searchedAmount('1.391')).toBe(139100);
    expect(searchedAmount('12')).toBe(1200);
    expect(searchedAmount('acme')).toBeNull();
    expect(searchedAmount('')).toBeNull();
  });

  it('fits the amount to currencies with no or three decimals, or says it isn’t one of theirs', () => {
    expect(searchedAmount('1391', 0)).toBe(1391);
    expect(searchedAmount('1391,00', 0)).toBe(1391);
    expect(searchedAmount('1391,50', 0)).toBeNull();
    expect(searchedAmount('12,5', 3)).toBe(12500);
    // A three-decimal currency's amount as the list shows it; a separator that repeats still separates thousands.
    expect(searchedAmount('12,345', 3)).toBe(12345);
    expect(searchedAmount('1.391,500', 3)).toBe(1391500);
    expect(searchedAmount('1,391,500', 3)).toBe(1391500000);
    expect(searchedAmount('12,345', 2)).toBe(1234500);
    expect(searchedAmount('99999999999999999999')).toBeNull();
  });
});
