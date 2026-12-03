/**
 * An invoice's totals made to add up, for the PDF reader (`pdf-fields.ts`). Labels alone are ambiguous: `Totaal` is the
 * amount without VAT on one invoice and the amount to pay on the next, `Totaalbedrag` too, and a table's header
 * (`Omschrijving Aantal Btw Totaal`) looks like a total with the first line item under it. So the amounts on the lines
 * that sum an invoice up are tried together: the amount without VAT plus the VAT is the total, at a rate of VAT that
 * exists. Pure.
 */

/** A line of text with its amounts (minor units), in reading order. */
export interface AmountLine<L> {
  line: L;
  text: string;
  amounts: number[];
}

/** Totals that add up, each with the line it was read from. */
export interface SettledTotals<L> {
  net: { value: number; line: L | null };
  vat: { value: number; line: L };
  gross: { value: number; line: L };
  /** The rate of VAT the totals come to, in percent as text (`21`, `5.5`). */
  rate: string;
}

/** Lines that sum an invoice up: totals, subtotals, VAT, what to pay. */
const SUMMARY =
  /\b(sub\s?tota(?:al|l)|tota(?:al|l)|totaalbedrag|factuurbedrag|te\s*betalen|amount\s*due|balance|btw|vat|omzetbelasting|tax|netto|bruto|excl(?:\.|usief|uding)?|incl(?:\.|usief|uding)?)\b/i;
/** Lines that state VAT. */
const VAT_WORD = /\b(btw|vat|omzetbelasting|tax|mwst|tva|iva)\b/i;
/** Lines with a total that includes VAT: preferred for the total when amounts tie. */
const GROSS_WORD =
  /\b(incl(?:\.|usief|uding)?|te\s*betalen|factuurbedrag|amount\s*due|total\s*due|eindtotaal|grand\s*total)\b/i;

/** Rates of VAT invoices in Europe use, in percent. */
const RATES = [
  21, 9, 19, 7, 20, 10, 5.5, 5, 6, 12, 13, 14, 15, 16, 17, 22, 23, 24, 25, 27, 2.1, 3, 4, 8, 8.1, 2.6, 3.8,
  7.7,
];

/** The rate VAT of `vat` on `net` comes to, allowing for rounding per line; null when none does. */
export function rateOf(net: number, vat: number): number | null {
  if (net <= 0 || vat <= 0) return null;
  // Rounding per line or per rate can move the VAT a little: a cent for each 10 of them, at least two.
  const slack = Math.max(2, Math.ceil(net / 100_000));
  return RATES.find((r) => Math.abs((net * r) / 100 - vat) <= slack) ?? null;
}

/**
 * The amount without VAT, the VAT and the total that add up, from the lines that sum the invoice up; null when no
 * amounts there do. Three amounts on their lines beat two; then the largest total wins (a subtotal and its VAT add up
 * to it too), and the last lines when totals tie (the summary is below the items). Without the amount without VAT on any
 * line, the total and its VAT are enough when the total says it includes VAT and the VAT is a rate of what is left.
 */
export function settleTotals<L>(lines: readonly AmountLine<L>[]): SettledTotals<L> | null {
  const summary = lines
    .map((l, order) => ({ ...l, order }))
    .filter((l) => l.amounts.length > 0 && SUMMARY.test(l.text) && !/%\s*$/.test(l.text));
  if (summary.length === 0) return null;
  const vats = summary.filter((l) => VAT_WORD.test(l.text));
  type Pick = {
    net: number;
    netAt: (typeof summary)[number] | null;
    vat: number;
    vatAt: (typeof summary)[number];
  };
  let best: (Pick & { gross: number; grossAt: (typeof summary)[number]; rate: number }) | null = null;
  const better = (gross: number, at: (typeof summary)[number], netAt: unknown): boolean => {
    if (!best) return true;
    if (!!netAt !== !!best.netAt) return !!netAt;
    if (gross !== best.gross) return gross > best.gross;
    const says = GROSS_WORD.test(at.text);
    if (says !== GROSS_WORD.test(best.grossAt.text)) return says;
    return at.order > best.grossAt.order;
  };
  for (const grossAt of summary) {
    for (const gross of grossAt.amounts) {
      if (gross <= 0) continue;
      for (const vatAt of vats) {
        // The VAT is the last amount on its line (`21% VAT on 307.09 64,49`): the others are its base.
        const vat = vatAt.amounts.at(-1) as number;
        if (vatAt === grossAt || vat <= 0 || vat >= gross) continue;
        const net = gross - vat;
        const rate = rateOf(net, vat);
        if (rate === null) continue;
        const netAt =
          summary.find((l) => l !== vatAt && l !== grossAt && l.amounts.includes(net)) ??
          (vatAt.amounts.slice(0, -1).includes(net) ? vatAt : null);
        // Without a line for the amount without VAT, only a total that says it includes VAT is trusted.
        if (!netAt && !GROSS_WORD.test(grossAt.text)) continue;
        if (better(gross, grossAt, netAt)) best = { net, netAt, vat, vatAt, gross, grossAt, rate };
      }
    }
  }
  if (!best) return null;
  const { net, netAt, vat, vatAt, gross, grossAt, rate } = best as NonNullable<typeof best>;
  return {
    net: { value: net, line: netAt?.line ?? null },
    vat: { value: vat, line: vatAt.line },
    gross: { value: gross, line: grossAt.line },
    rate: String(rate),
  };
}
