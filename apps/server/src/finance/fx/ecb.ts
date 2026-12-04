/**
 * The ECB Data Portal's web service, as Finance asks it for euro reference rates (docs/architecture/finance.md, “ECB
 * rates”). Read on 3 December 2026 at data.ecb.europa.eu/help/api/data and …/status-codes:
 * - `https://data-api.ecb.europa.eu/service/data/EXR/<key>`, the key `D.<currency>.EUR.SP00.A` (daily, against the
 *   euro, the foreign exchange reference rate, average), several currencies joined with `+` (`D.USD+JPY.EUR.SP00.A`);
 * - `startPeriod=YYYY-MM-DD` for the days from then on, `detail=dataonly` without the attributes, `format=csvdata`;
 * - `endPeriod=YYYY-MM-DD` for the days up to then: a long stretch is asked in pages (`ecbPages`), so no answer comes
 *   near the most an open-data answer may be;
 * - 200 with the rows, 404 “No results found” for a series the ECB doesn't have (a currency it doesn't quote), 400 for
 *   a bad query, 500 and 503 when the service has a problem (503 answers a web page). Asked on 3 December 2026, a
 *   period without a single rate of a series it has (a weekend, a day still to come) answered 200 with an empty body.
 * The CSV's header names `CURRENCY`, `TIME_PERIOD` (the day) and `OBS_VALUE` (units of the currency per euro, as the ECB
 * published it, its trailing zeros left off: `1.175`). Only the currency codes and the days asked for leave the box,
 * with Whombat's User-Agent, never anything from the books.
 */
import { CurrencyCode, FinanceDate } from '@whombat/core';
import { addDays } from '@whombat/core/finance';
import { openDataGet } from '../../lib/open-data';
import { OutboundError } from '../../lib/outbound';
import type { Services } from '../../services';

export const ECB_DATA_URL = 'https://data-api.ecb.europa.eu/service/data/EXR';

/** The first day the ECB published reference rates. */
export const ECB_FIRST_DAY = '1999-01-04';

/**
 * The most days times currencies one request asks for: about 2,100 rows, some 120 KB. The ECB takes longer the more
 * years a request spans: asked from a Whombat on 4 December 2026, two weeks took 6 s before the first byte, six years
 * 13 s and the whole history 40 s. One currency's whole history is four pages; thirty currencies together a page per
 * 100 days.
 */
export const ECB_PAGE_CELLS = 3000;

/** How long a request waits for the ECB: a minute without a byte, 90 seconds in all. */
export const ECB_TIMEOUT_MS = 60_000;
export const ECB_DEADLINE_MS = 90_000;

/** One row of an answer: a day's quote of a currency. */
export interface EcbRow {
  currency: string;
  day: string;
  quote: string;
}

/**
 * What one request got: rows; nothing for that period (`none`: a 404, or a 200 without a body); or that it failed (any
 * other status, an answer too large, one that can't be read, or no answer at all).
 */
export type EcbAnswer =
  | { kind: 'rows'; rows: EcbRow[] }
  | { kind: 'none'; status: 200 | 404 }
  | { kind: 'failed'; why: string };

/** The request for the daily rates of `currencies` (one or more), from `startPeriod` and up to `endPeriod` when given. */
export function ecbRatesUrl(
  currencies: readonly string[],
  startPeriod?: string | null,
  endPeriod?: string | null,
): string {
  const key = `D.${[...currencies].sort().join('+')}.EUR.SP00.A`;
  const query = new URLSearchParams({
    ...(startPeriod ? { startPeriod } : {}),
    ...(endPeriod ? { endPeriod } : {}),
    detail: 'dataonly',
    format: 'csvdata',
  });
  return `${ECB_DATA_URL}/${key}?${query}`;
}

const QUOTE = /^\d{1,9}(\.\d{1,10})?$/;

/**
 * The rows of a `csvdata` answer, by its header's column names, or null when it isn't one: no header with the three
 * columns, a row whose currency or day isn't one or whose value is something other than a positive decimal, or not a
 * single row. A day the ECB names without a value (empty, `NaN`) is left out. Pure.
 */
export function parseEcbCsv(text: string): EcbRow[] | null {
  const lines = text.split(/\r?\n/).filter((l) => l.trim() !== '');
  const header = lines[0]?.split(',').map((h) => h.trim()) ?? [];
  const at = (name: string) => header.indexOf(name);
  const [currency, day, value] = [at('CURRENCY'), at('TIME_PERIOD'), at('OBS_VALUE')];
  if (currency < 0 || day < 0 || value < 0) return null;
  const rows: EcbRow[] = [];
  for (const line of lines.slice(1)) {
    const cells = line.split(',').map((c) => c.trim());
    const row = { currency: cells[currency] ?? '', day: cells[day] ?? '', quote: cells[value] ?? '' };
    if (!CurrencyCode.safeParse(row.currency).success || !FinanceDate.safeParse(row.day).success) return null;
    if (row.quote === '' || row.quote === 'NaN') continue;
    if (!QUOTE.test(row.quote) || !/[1-9]/.test(row.quote)) return null;
    rows.push(row);
  }
  return rows.length > 0 ? rows : null;
}

/** Asks the ECB for the daily rates of `currencies` from `startPeriod` and up to `endPeriod` (all it has without). */
export async function askEcb(
  services: Services,
  currencies: readonly string[],
  startPeriod?: string | null,
  endPeriod?: string | null,
): Promise<EcbAnswer> {
  try {
    const res = await openDataGet(
      services,
      ecbRatesUrl(currencies, startPeriod, endPeriod),
      { accept: 'text/csv' },
      { timeoutMs: ECB_TIMEOUT_MS, deadlineMs: ECB_DEADLINE_MS },
    );
    if (res.status === 404) return { kind: 'none', status: 404 };
    if (res.status !== 200) return { kind: 'failed', why: `status ${res.status}` };
    if (res.truncated) return { kind: 'failed', why: 'answer too large' };
    const text = res.body.toString('utf8');
    if (text.trim() === '') return { kind: 'none', status: 200 };
    const asked = new Set(currencies);
    const rows = parseEcbCsv(text)?.filter((r) => asked.has(r.currency));
    return rows && rows.length > 0 ? { kind: 'rows', rows } : { kind: 'failed', why: 'unreadable answer' };
  } catch (err) {
    return {
      kind: 'failed',
      why: err instanceof OutboundError ? err.reason : err instanceof Error ? err.name : 'error',
    };
  }
}

/** The periods a stretch from `from` to `to` is asked in for `count` currencies: at most `ECB_PAGE_CELLS` each. */
export function ecbPages(from: string, to: string, count: number): { from: string; to: string }[] {
  const span = Math.max(1, Math.floor(ECB_PAGE_CELLS / Math.max(1, count)));
  const pages: { from: string; to: string }[] = [];
  for (let start = from; start <= to; start = addDays(start, span)) {
    const end = addDays(start, span - 1);
    pages.push({ from: start, to: end < to ? end : to });
  }
  return pages;
}

/**
 * What a stretch got, asked page by page: the rows, and whether the ECB has the series at all (`found`: false when its
 * first page answered 404); that a page failed (nothing of it counts); or that `go` said to stop before a page.
 */
export type EcbStretch =
  | { kind: 'rows'; rows: EcbRow[]; found: boolean }
  | { kind: 'failed'; why: string }
  | { kind: 'stopped' };

/** Asks the ECB for `currencies` from `from` to `to` in pages, checking `go` before each request. */
export async function askEcbStretch(
  services: Services,
  currencies: readonly string[],
  stretch: { from: string; to: string },
  go: () => Promise<boolean>,
): Promise<EcbStretch> {
  const rows: EcbRow[] = [];
  let found = false;
  for (const page of ecbPages(stretch.from, stretch.to, currencies.length)) {
    if (!(await go())) return { kind: 'stopped' };
    const answer = await askEcb(services, currencies, page.from, page.to);
    if (answer.kind === 'failed') return answer;
    // A 404 before anything came is a series the ECB doesn't have: no use asking its other pages.
    if (answer.kind === 'none' && answer.status === 404 && !found) return { kind: 'rows', rows, found };
    if (answer.kind === 'rows') rows.push(...answer.rows);
    found ||= answer.kind === 'rows' || answer.status === 200;
  }
  return { kind: 'rows', rows, found };
}
