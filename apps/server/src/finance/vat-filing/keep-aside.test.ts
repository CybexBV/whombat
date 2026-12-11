import { describe, expect, it } from 'vitest';
import { proratedCashVat, vatShares } from './keep-aside';

const row = (entryId: string, itemRef: string, moved: string, vat: string | null) => ({
  entryId,
  itemRef,
  moved,
  vat,
});

describe('an entry’s VAT shared over the items it bills (cash scheme)', () => {
  it('adds up to the entry’s VAT to the cent, the leftover cents to the largest remainders', () => {
    // €1.00 of VAT (in cents, as the books' sums give it) over three equal items: 34 + 33 + 33, not 33 three times.
    const shares = vatShares([
      row('e1', 'a', '100', '100'),
      row('e1', 'b', '100', '100'),
      row('e1', 'c', '100', '100'),
    ]);
    expect([shares.get('e1\0a'), shares.get('e1\0b'), shares.get('e1\0c')]).toEqual([34, 33, 33]);
  });

  it('keeps the sign of a credit note’s VAT and shares each entry apart', () => {
    const shares = vatShares([
      row('e1', 'a', '-200', '-5'),
      row('e1', 'b', '-100', '-5'),
      row('e2', 'a', '1000', '210'),
    ]);
    expect(shares.get('e1\0a')).toBe(-3);
    expect(shares.get('e1\0b')).toBe(-2);
    expect(shares.get('e2\0a')).toBe(210);
  });

  it('gives nothing when the entry billed nothing in total', () => {
    const shares = vatShares([row('e1', 'a', '500', '100'), row('e1', 'b', '-500', '100')]);
    expect([shares.get('e1\0a'), shares.get('e1\0b')]).toEqual([0, 0]);
  });
});

describe('proratedCashVat', () => {
  it('rounds half-cents away from zero symmetrically for invoices and credit notes', () => {
    expect(proratedCashVat(5, 50, 100)).toBe(3);
    expect(proratedCashVat(-5, 50, 100)).toBe(-3);
    expect(Object.is(proratedCashVat(-5, 0, 100), 0)).toBe(true);
    expect(proratedCashVat(-5, 100, 0)).toBe(0);
  });
});
