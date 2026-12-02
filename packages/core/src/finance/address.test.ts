import { describe, expect, it } from 'vitest';
import { dutchPostcode, houseNumberParts, houseNumberText, streetParts } from './address';

describe('a Dutch address’s parts', () => {
  it('writes a postcode the Dutch way, or says it isn’t one', () => {
    expect(dutchPostcode('1234ab')).toBe('1234 AB');
    expect(dutchPostcode(' 1234  AB ')).toBe('1234 AB');
    for (const no of ['0123 AB', '123 AB', '1234 A', '1234-AB', 'AB 1234', '', null])
      expect(dutchPostcode(no)).toBeNull();
  });

  it('takes a house number with a letter or an addition, typed any common way', () => {
    expect(houseNumberText(' 12 ')).toBe('12');
    expect(houseNumberText('12a')).toBe('12A');
    expect(houseNumberText('12  a')).toBe('12 a');
    expect(houseNumberText('12-2')).toBe('12-2');
    expect(houseNumberText('12 bis')).toBe('12 bis');
    for (const no of ['A12', '0', '12 /3', 'twelve', '1234567890123456789', ''])
      expect(houseNumberText(no)).toBeNull();
    expect(houseNumberParts('12 a-2')).toEqual({ number: 12, rest: 'A2' });
    expect(houseNumberParts('7')).toEqual({ number: 7, rest: '' });
  });

  it('splits a street line at its house number', () => {
    expect(streetParts('Voorbeeldstraat 12')).toEqual({ street: 'Voorbeeldstraat', number: '12' });
    expect(streetParts('Voorbeeldstraat 12 B')).toEqual({ street: 'Voorbeeldstraat', number: '12 B' });
    expect(streetParts('Lange  Voorbeeldlaan 3-2')).toEqual({ street: 'Lange Voorbeeldlaan', number: '3-2' });
    expect(streetParts('1e Voorbeeldstraat 3')).toEqual({ street: '1e Voorbeeldstraat', number: '3' });
    expect(streetParts('Voorbeeldstraat')).toBeNull();
    expect(streetParts('12')).toBeNull();
    expect(streetParts(null)).toBeNull();
  });
});
