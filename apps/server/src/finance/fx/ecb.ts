/**
 * The ECB Data Portal's web service, as Finance asks it for euro reference rates (docs/architecture/finance.md, “ECB
 * rates”). Read on 3 December 2026 at data.ecb.europa.eu/help/api/data and …/status-codes:
 * - `https://data-api.ecb.europa.eu/service/data/EXR/<key>`, the key `D.<currency>.EUR.SP00.A` (daily, against the
 *   euro, the foreign exchange reference rate, average), several currencies joined with `+` (`D.USD+JPY.EUR.SP00.A`);
 * - `startPeriod=YYYY-MM-DD` for the days from then on, `detail=dataonly` without the attributes, `format=csvdata`;
 * - 200 with the rows, 404 “No results found” when no series or day matches (a currency the ECB doesn't quote answers
 *   404), 400 for a bad query, 500 and 503 when the service has a problem (503 answers a web page).
 * The CSV's header names `CURRENCY`, `TIME_PERIOD` (the day) and `OBS_VALUE` (units of the currency per euro, as the ECB
 * published it, its trailing zeros left off: `1.175`). Only the currency codes and a start day leave the box, with
 * Whombat's User-Agent, never anything from the books.
 */
import { CurrencyCode, FinanceDate } from '@whombat/core';
import { openDataGet } from '../../lib/open-data';
import type { Services } from '../../services';

export const ECB_DATA_URL = 'https://data-api.ecb.europa.eu/service/data/EXR';

/** One row of an answer: a day's quote of a currency. */
export interface EcbRow {
  currency: string;
  day: string;
  quote: string;
}

/** What one request got: rows (none for a 404), or that the ECB couldn't be asked now. */
export type EcbAnswer = { kind: 'rows'; rows: EcbRow[]; found: boolean } | { kind: 'failed'; why: string };

/** The request for the daily rates of `currencies` (one or more), from `startPeriod` on when given. */
export function ecbRatesUrl(currencies: readonly string[], startPeriod?: string | null): string {
  const key = `D.${[...currencies].sort().join('+')}.EUR.SP00.A`;
  const query = new URLSearchParams({
    ...(startPeriod ? { startPeriod } : {}),
    detail: 'dataonly',
    format: 'csvdata',
  });
  return `${ECB_DATA_URL}/${key}?${query}`;
}

/**
 * The rows of a `csvdata` answer, by its header's column names; a row whose currency, day or quote isn't one is left
 * out (a quote must be a positive decimal). Pure.
 */
export function parseEcbCsv(text: string): EcbRow[] {
  const lines = text.split(/\r?\n/).filter((l) => l.trim() !== '');
  const header = lines[0]?.split(',').map((h) => h.trim()) ?? [];
  const at = (name: string) => header.indexOf(name);
  const [currency, day, value] = [at('CURRENCY'), at('TIME_PERIOD'), at('OBS_VALUE')];
  if (currency < 0 || day < 0 || value < 0) return [];
  const rows: EcbRow[] = [];
  for (const line of lines.slice(1)) {
    const cells = line.split(',').map((c) => c.trim());
    const row = { currency: cells[currency] ?? '', day: cells[day] ?? '', quote: cells[value] ?? '' };
    if (!CurrencyCode.safeParse(row.currency).success || !FinanceDate.safeParse(row.day).success) continue;
    if (!/^\d{1,9}(\.\d{1,10})?$/.test(row.quote) || !/[1-9]/.test(row.quote)) continue;
    rows.push(row);
  }
  return rows;
}

/** Asks the ECB for the daily rates of `currencies` from `startPeriod` on (all it has without one). */
export async function askEcb(
  services: Services,
  currencies: readonly string[],
  startPeriod?: string | null,
): Promise<EcbAnswer> {
  try {
    const res = await openDataGet(services, ecbRatesUrl(currencies, startPeriod), { accept: 'text/csv' });
    if (res.status === 404) return { kind: 'rows', rows: [], found: false };
    if (res.status !== 200) return { kind: 'failed', why: `status ${res.status}` };
    if (res.truncated) return { kind: 'failed', why: 'answer too large' };
    return { kind: 'rows', rows: parseEcbCsv(res.body.toString('utf8')), found: true };
  } catch (err) {
    return { kind: 'failed', why: err instanceof Error ? err.name : 'error' };
  }
}
