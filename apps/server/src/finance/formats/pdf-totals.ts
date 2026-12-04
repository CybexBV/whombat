/**
 * An invoice's totals made to add up, for the PDF reader (`pdf-fields.ts`). Labels alone are ambiguous: `Totaal` is the
 * amount without VAT on one invoice and the amount to pay on the next, `Totaalbedrag` too, and a table's header
 * (`Omschrijving Aantal Btw Totaal`) looks like a total with the first line item under it. So the amounts on the lines
 * that sum an invoice up are tried together: the amount without VAT plus the VAT is the total, at a rate of VAT that
 * exists. Pure.
 */

import { rateOf } from '@whombat/core/finance';

export { rateOf };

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
  /\b(sub\s?tota(?:al|l)|tota(?:al|l)|totaalbedrag|totaalprijs|factuurbedrag|factuurtotaal|eindtotaal|(?:factuur)?eindbedrag|te\s*betalen|te\s*voldoen|amount\s*due|balance|btw|vat|omzetbelasting|tax(?:es)?|netto|bruto|excl(?:\.|usief|uding)?|incl(?:\.|usief|uding)?|orderprijs|base\s*amount|basisbedrag|nl-(?:21|9|0|hoog|laag))\b/i;
/** Strip included/excluded VAT qualifiers (`(incl. 9% BTW: -10,54)`, `incl. btw`) before checking if a line states VAT. */
const QUALIFIED_VAT =
  /\(\s*(?:incl|excl)(?:\.|usief|uding)?\b[^)]*\b(?:btw|vat|omzetbelasting|tax)\b[^)]*\)|\b(?:incl|excl)(?:\.|usief|uding)?\.?\s+(?:btw|vat|omzetbelasting|tax)\b/gi;
const cleanVatText = (text: string) => text.replace(QUALIFIED_VAT, ' ');
/** Lines that state VAT. */
const VAT_WORD = /\b(btw|vat|omzetbelasting|tax(?:es)?|mwst|tva|iva|nl-(?:21|9|0|hoog|laag))\b/i;
/** Lines with a total that includes VAT: preferred for the total when amounts tie. */
const GROSS_WORD =
  /\b(incl(?:\.|usief|uding)?|te\s*betalen|te\s*voldoen|factuurbedrag|factuurtotaal|(?:factuur)?eindbedrag|amount\s*due|total\s*due|eindtotaal(?!\s*\(?\s*excl)|totaalprijs(?!\s*\(?\s*excl)|grand\s*total)\b/i;
/** Line-item table headers never open a VAT/summary table. */
const ITEM_TABLE_HEADER =
  /\b(omschrijving|beschrijving|product|artikel|aantal|qty|quantity|description|service|period|periode|stuksprijs|eenheidsprijs|prijs\s+per|sku|afbeelding|unit\s*price|item\s*total)\b/i;
/** Column headers of a VAT or summary breakdown table (`BTW-tarief Base Amount BTW-bedrag Subtotaal`). */
const SUMMARY_TABLE_COL =
  /\b(btw[-\s]*(?:tarief|grondslag|bedrag|basisbedrag)|excl(?:\.|usief)?\s*btw|base\s*amount|sub\s?tota(?:al|l)|tota(?:al|l)|btw(?=%|\b)|vat)\b/gi;
/** Unambiguous VAT-table column headers that identify a header even when a right-hand column carries an amount. */
const VAT_TABLE_COL = /\b(btw[-\s]*(?:tarief|grondslag|bedrag|basisbedrag)|base\s*amount)\b/i;
/** Footer/prose cues that end a VAT/summary table. */
const TABLE_STOP = /\b(iban|kvk|bic|swift|www\.|https?:|algemene\s+voorwaarden|terms)\b|@/i;
const TABLE_PROPAGATE_LINES = 4;

function isSummaryTableHeader(text: string, hasAmounts: boolean): boolean {
  if (ITEM_TABLE_HEADER.test(text)) return false;
  const cleaned = cleanVatText(text);
  const cols = [...cleaned.matchAll(SUMMARY_TABLE_COL)].length;
  if (cols < 2) return false;
  return !hasAmounts || VAT_TABLE_COL.test(cleaned);
}

function explicitRateOf(text: string): number | null {
  const m = /(\d{1,2}(?:[.,]\d{1,2})?)\s*%/.exec(text);
  return m?.[1] ? Number(m[1].replace(',', '.')) : null;
}

/**
 * The amount without VAT, the VAT and the total that add up, from the lines that sum the invoice up; null when no
 * amounts there do. Three amounts on their lines beat two; then the largest total wins (a subtotal and its VAT add up
 * to it too), and the last lines when totals tie (the summary is below the items). Without the amount without VAT on any
 * line, the total and its VAT are enough when the total says it includes VAT (or stands under a subtotal with a single
 * matching explicit VAT rate) and the VAT is a rate of what is left. With one rate that charges VAT, the VAT may be a
 * rate of a base its own line names that is less than the amount without VAT: the rest carries none.
 */
export function settleTotals<L>(lines: readonly AmountLine<L>[]): SettledTotals<L> | null {
  // Propagate VAT/summary table headers to the 1–4 data rows immediately below them.
  const inTable = new Array<boolean>(lines.length).fill(false);
  let tableLeft = 0;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i] as AmountLine<L>;
    if (isSummaryTableHeader(l.text, l.amounts.length > 0)) {
      tableLeft = TABLE_PROPAGATE_LINES;
      continue;
    }
    if (tableLeft > 0) {
      if (l.text.length > 120 || TABLE_STOP.test(l.text)) {
        tableLeft = 0;
      } else {
        inTable[i] = true;
        tableLeft--;
      }
    }
  }

  const summary = lines
    .map((l, order) => ({ ...l, order, inTable: inTable[order] as boolean }))
    .filter((l) => l.amounts.length > 0 && (l.inTable || (SUMMARY.test(l.text) && !/%\s*$/.test(l.text))));
  if (summary.length === 0) return null;
  const vats = summary.filter((l) => l.inTable || VAT_WORD.test(cleanVatText(l.text)));
  // Distinct rates that charge VAT (`btw 0% over € 0,13 € 0,00` charges none).
  const chargingRates = new Set(
    vats
      .filter((l) => (l.amounts.at(-1) ?? 0) > 0)
      .map((l) => explicitRateOf(l.text))
      .filter((r): r is number => r !== null),
  );
  const rated = chargingRates.size;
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
  // Single-row `(net, vat, gross)` triples inside a VAT/summary table (`21% € 115,62 € 24,28 € 139,90`).
  for (const row of summary) {
    if (!row.inTable || row.amounts.length < 3) continue;
    const rowRate = explicitRateOf(row.text);
    for (let gi = 0; gi < row.amounts.length; gi++) {
      const gross = row.amounts[gi] as number;
      if (gross <= 0) continue;
      for (let vi = 0; vi < row.amounts.length; vi++) {
        if (vi === gi) continue;
        const vat = row.amounts[vi] as number;
        if (vat <= 0 || vat >= gross) continue;
        const net = gross - vat;
        const hasNet = row.amounts.some((a, ni) => ni !== gi && ni !== vi && a === net);
        if (!hasNet) continue;
        const rate = rateOf(net, vat);
        if (rate === null || (rowRate !== null && rate !== rowRate)) continue;
        if (better(gross, row, row)) best = { net, netAt: row, vat, vatAt: row, gross, grossAt: row, rate };
      }
    }
  }
  for (const grossAt of summary) {
    for (const gross of grossAt.amounts) {
      if (gross <= 0) continue;
      for (const vatAt of vats) {
        // The VAT is the last amount on its line (`21% VAT on 307.09 64,49`): the others are its base.
        const vat = vatAt.amounts.at(-1) as number;
        if (vatAt === grossAt || vat <= 0 || vat >= gross) continue;
        const net = gross - vat;
        // The VAT line's own base (`BTW 21% over 10.783,70`) when part of the invoice carries no VAT (a fee, a deposit);
        // only with one rate that charges VAT, else the other rates' VAT is missing from the total.
        const ownBase =
          rated > 1 ? [] : vatAt.amounts.slice(0, -1).filter((base) => base > vat && base < net);
        const rate =
          rateOf(net, vat) ?? ownBase.map((base) => rateOf(base, vat)).find((r) => r !== null) ?? null;
        if (rate === null) continue;
        const netAt =
          summary.find((l) => l !== vatAt && l !== grossAt && l.amounts.includes(net)) ??
          (vatAt.amounts.slice(0, -1).includes(net) ? vatAt : null);
        // Without a line for the amount without VAT, trust a total that says it includes VAT, or a single-rate `Totaal`
        // right under a `Subtotaal` whose explicit VAT rate matches.
        const subtotalAbove = summary.some(
          (l) =>
            l.order < grossAt.order && grossAt.order - l.order <= 6 && /\bsub\s?tota(?:al|l)\b/i.test(l.text),
        );
        const totalAfterSubtotal =
          subtotalAbove &&
          rated <= 1 &&
          /\btota(?:al|l)\b/i.test(grossAt.text) &&
          !/\b(sub\s?tota(?:al|l)|excl)\b/i.test(grossAt.text) &&
          !/\b(btw|vat|tax)\b/i.test(cleanVatText(grossAt.text)) &&
          explicitRateOf(vatAt.text) === rate;
        if (!netAt && !GROSS_WORD.test(grossAt.text) && !totalAfterSubtotal) continue;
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
