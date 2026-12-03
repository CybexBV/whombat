import { describe, expect, it } from 'vitest';
import { rateOf, settleTotals } from './pdf-totals';

const at = (text: string, ...amounts: number[]) => ({ line: text, text, amounts });

describe('totals that add up', () => {
  it('knows the rates of VAT, allowing a little rounding', () => {
    expect(rateOf(2849, 598)).toBe(21);
    expect(rateOf(1039, 94)).toBe(9);
    expect(rateOf(1000, 300)).toBeNull();
    expect(rateOf(0, 0)).toBeNull();
  });

  it('settles the amount without VAT, the VAT and the total, each from its line', () => {
    expect(
      settleTotals([
        at('Omschrijving Aantal Btw Totaal'),
        at('Subtotaal (excl. btw) EUR 28,49', 2849),
        at('Btw 21,00% EUR 5,98', 598),
        at('Totaal (incl. btw) EUR 34,47', 3447),
      ]),
    ).toEqual({
      net: { value: 2849, line: 'Subtotaal (excl. btw) EUR 28,49' },
      vat: { value: 598, line: 'Btw 21,00% EUR 5,98' },
      gross: { value: 3447, line: 'Totaal (incl. btw) EUR 34,47' },
      rate: '21',
    });
  });

  it('reads the VAT as the last amount on its line, its base before it', () => {
    const settled = settleTotals([
      at('21% VAT on 307.09 64,49EUR', 30709, 6449),
      at('Totaal factuurbedrag 371,58EUR', 37158),
    ]);
    expect(settled).toMatchObject({ net: { value: 30709 }, vat: { value: 6449 }, gross: { value: 37158 } });
  });

  it('trusts a total and its VAT alone only when the total says it includes VAT', () => {
    expect(settleTotals([at('Btw 21% 21,00', 2100), at('Totaal incl. btw 121,00', 12100)])?.net.value).toBe(
      10000,
    );
    expect(settleTotals([at('Btw 21% 21,00', 2100), at('Totaal 121,00', 12100)])).toBeNull();
  });

  it('prefers three amounts that agree over a larger total', () => {
    const settled = settleTotals([
      at('Totaalbedrag: 307,09 EUR', 30709),
      at('21% btw over EUR 307,09: 64,49 EUR', 30709, 6449),
      at('Totaal factuurbedrag incl. btw: 371,58 EUR 371,63 EUR', 37158, 37163),
    ]);
    expect(settled?.gross.value).toBe(37158);
  });
});
