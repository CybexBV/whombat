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

  it('reads a single-row net/VAT/gross triple under a VAT summary table header', () => {
    const settled = settleTotals([
      at('BTW-tarief Base Amount BTW-bedrag Subtotaal'),
      at('21% € 100,00 € 21,00 € 121,00', 10000, 2100, 12100),
    ]);
    expect(settled).toMatchObject({
      net: { value: 10000 },
      vat: { value: 2100 },
      gross: { value: 12100 },
      rate: '21',
    });
  });

  it('settles a gross-priced subtotal with a matching explicit VAT rate right above Totaal', () => {
    const settled = settleTotals([
      at('Subtotaal € 121,00', 12100),
      at('BTW (21% VAT): € 21,00', 2100),
      at('Totaal € 121,00', 12100),
    ]);
    expect(settled).toMatchObject({
      net: { value: 10000 },
      vat: { value: 2100 },
      gross: { value: 12100 },
      rate: '21',
    });
  });

  it('ignores parenthetical included-VAT notes and never matches a 100% VAT ratio on a one-cent line', () => {
    expect(
      settleTotals([
        at('Subtotaal (Inclusief € 0,21 btw) € 2,53', 21, 253),
        at('Totaal € 31,76', 3176),
        at('Te betalen € 34,29', 3429),
      ]),
    ).toBeNull();
    expect(
      settleTotals([
        at('Service Period Total (excl. VAT) Tax Total'),
        at('Project A 01/2026 € 0.01 € 0.00 € 0.01', 1, 0, 1),
        at('Project B 01/2026 € 32.15 € 0.00 € 32.15', 3215, 0, 3215),
        at('Total € 32.16 € 0.00 € 32.16', 3216, 0, 3216),
      ]),
    ).toBeNull();
  });
});
