import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DraftReadyNote } from '@whombat/core';
import { FINANCE_ANSWERS_MINOR, FINANCE_ECB_RATES_MINOR } from '@whombat/protocol/session';
import { describe, expect, it } from 'vitest';
import { ecbRateNotes } from '../booking/look-fx';
import { filterLookReasonsForMinor, filterReadyNotesForMinor, readsEcbRates } from '../views';
import { ECB_FIRST_DAY, ECB_PAGE_CELLS, ecbPages, ecbRatesUrl, parseEcbCsv } from './ecb';
import { type FxCurrencyRow, takesEcbRate } from './rates';
import { coveredThrough, dueDay, FX_MISSING_RETRY_MS, fxPlan, publicationDay } from './refresh';

/** An answer the ECB gave on 3 December 2026 (data-api.ecb.europa.eu), kept beside this test. */
const recorded = (name: string): string => readFileSync(join(import.meta.dirname, 'fixtures', name), 'utf8');

describe('the ECB’s answers', () => {
  it('asks for the daily reference rates of the currencies, data only, as CSV', () => {
    expect(ecbRatesUrl(['USD'])).toBe(
      'https://data-api.ecb.europa.eu/service/data/EXR/D.USD.EUR.SP00.A?detail=dataonly&format=csvdata',
    );
    expect(ecbRatesUrl(['USD', 'JPY'], '2026-11-24', '2026-12-03')).toBe(
      'https://data-api.ecb.europa.eu/service/data/EXR/D.JPY+USD.EUR.SP00.A?startPeriod=2026-11-24&endPeriod=2026-12-03&detail=dataonly&format=csvdata',
    );
  });

  it('reads each currency’s days and quotes from a recorded answer', () => {
    const rows = parseEcbCsv(recorded('ecb-usd-jpy-2025-12.csv')) ?? [];
    expect(rows).toHaveLength(18);
    expect(rows.filter((r) => r.currency === 'JPY')).toHaveLength(9);
    expect(rows).toContainEqual({ currency: 'USD', day: '2025-12-31', quote: '1.175' });
    // No day without a rate is made up: Christmas, Boxing Day and New Year's Day aren't there.
    expect(rows.map((r) => r.day)).not.toContain('2025-12-25');
    expect(rows.map((r) => r.day)).not.toContain('2026-01-01');
  });

  it('leaves out a day named without a value, and reads nothing from an answer it can’t read', () => {
    const header = 'KEY,FREQ,CURRENCY,CURRENCY_DENOM,EXR_TYPE,EXR_SUFFIX,TIME_PERIOD,OBS_VALUE';
    const row = (day: string, value: string, currency = 'USD') =>
      `EXR.D.${currency}.EUR.SP00.A,D,${currency},EUR,SP00,A,${day},${value}`;
    expect(parseEcbCsv([header, row('2026-12-02', '1.0856'), row('2026-12-03', 'NaN')].join('\r\n'))).toEqual(
      [{ currency: 'USD', day: '2026-12-02', quote: '1.0856' }],
    );
    // A row that isn't one makes the whole answer unreadable: nothing of it is stored.
    for (const bad of [row('2026-13-03', '1.08'), row('2026-12-01', '1.08', 'usd'), row('2026-11-30', '0')])
      expect(parseEcbCsv([header, row('2026-12-02', '1.0856'), bad].join('\n'))).toBeNull();
    // An answer of another kind (a web page, JSON, a header alone) is none.
    expect(parseEcbCsv(recorded('ecb-404.txt'))).toBeNull();
    expect(parseEcbCsv('<html><body>Service unavailable</body></html>')).toBeNull();
    expect(parseEcbCsv(header)).toBeNull();
  });

  it('asks a long stretch in pages, each well under what an open-data answer may be', () => {
    const history = ecbPages(ECB_FIRST_DAY, '2026-12-03', 1);
    // The ECB takes longer the more years one request spans: a page of history is about eight years.
    expect(history).toHaveLength(4);
    expect(history[0]?.from).toBe(ECB_FIRST_DAY);
    expect(history.at(-1)?.to).toBe('2026-12-03');
    const many = ecbPages('2020-01-01', '2026-12-03', 30);
    expect(many.length).toBeGreaterThan(24);
    // Day after day, nothing left out or asked twice, each page at most the cells.
    for (const [i, page] of many.entries()) {
      const days = (Date.parse(page.to) - Date.parse(page.from)) / 86_400_000 + 1;
      expect(days * 30).toBeLessThanOrEqual(ECB_PAGE_CELLS);
      const next = many[i + 1];
      if (next) expect(Date.parse(next.from) - Date.parse(page.to)).toBe(86_400_000);
    }
    expect(ecbPages('2026-12-03', '2026-12-03', 3)).toEqual([{ from: '2026-12-03', to: '2026-12-03' }]);
  });
});

describe('which documents take the ECB’s rate', () => {
  const books = { booksCurrency: 'EUR' };
  it('is an invoice or credit note in euro books, in a currency whose decimals Whombat knows', () => {
    expect(takesEcbRate({ ...books, kind: 'purchase_invoice', currency: 'USD' })).toBe(true);
    expect(takesEcbRate({ ...books, kind: 'sales_credit_note', currency: 'MYR' })).toBe(true);
    // A receipt keeps the owner's question.
    expect(takesEcbRate({ ...books, kind: 'receipt', currency: 'USD' })).toBe(false);
    expect(takesEcbRate({ ...books, kind: 'purchase_invoice', currency: 'EUR' })).toBe(false);
    expect(takesEcbRate({ ...books, kind: 'purchase_invoice', currency: 'XYZ' })).toBe(false);
    expect(takesEcbRate({ booksCurrency: 'GBP', kind: 'purchase_invoice', currency: 'USD' })).toBe(false);
  });
});

describe('when the ECB’s rates are out', () => {
  it('counts a day as out from 17:00 in Frankfurt, winter and summer', () => {
    expect(publicationDay(new Date('2026-12-03T15:59:00Z'))).toBe('2026-12-02');
    expect(publicationDay(new Date('2026-12-03T16:00:00Z'))).toBe('2026-12-03');
    expect(publicationDay(new Date('2026-07-01T14:59:00Z'))).toBe('2026-06-30');
    expect(publicationDay(new Date('2026-07-01T15:00:00Z'))).toBe('2026-07-01');
    // Just after midnight in Frankfurt the day before is out.
    expect(publicationDay(new Date('2026-12-03T23:30:00Z'))).toBe('2026-12-03');
  });
});

describe('how far the quotes are complete', () => {
  /** The working days from `from` to `to`, as an answer holding every quote has them. */
  const workingDays = (from: string, to: string): string[] => {
    const days: string[] = [];
    for (let d = from; d <= to; d = new Date(Date.parse(d) + 86_400_000).toISOString().slice(0, 10))
      if (dueDay(d) === d) days.push(d);
    return days;
  };

  it('only as far as the answer holds a quote, then through days the ECB publishes nothing on', () => {
    // 17:30 in Frankfurt on Friday 4 December: Friday is due, but the answer stops at Thursday. Friday stays open.
    expect(coveredThrough('2026-12-02', ['2026-12-03'], '2026-12-04')).toBe('2026-12-03');
    // With Friday's quote, and on Monday before 17:00, the weekend counts too.
    expect(coveredThrough('2026-12-03', ['2026-12-04'], '2026-12-06')).toBe('2026-12-06');
    // Christmas and Boxing Day publish nothing; Monday 28 December does.
    expect(coveredThrough(null, ['2026-12-24'], '2026-12-28')).toBe('2026-12-27');
    // What the box knew stays; an answer without the currency moves nothing on a working day.
    expect(coveredThrough('2026-12-03', [], '2026-12-04')).toBe('2026-12-03');
    expect(coveredThrough(null, [], '2026-12-04')).toBeNull();
    // Never past the day that is due: a quote of today before 17:00 is stored, and today asked again after.
    expect(coveredThrough('2026-12-02', ['2026-12-03'], '2026-12-02')).toBe('2026-12-02');
  });

  it('stops at a working day an answer skipped between two quotes, so it is asked again', () => {
    // Tuesday and Thursday came back, Wednesday didn't: complete through Tuesday only.
    expect(coveredThrough('2026-11-30', ['2026-12-01', '2026-12-03'], '2026-12-03')).toBe('2026-12-01');
    // The same in a currency's first answer, its history.
    const history = workingDays('2026-11-02', '2026-12-03').filter((d) => d !== '2026-12-02');
    expect(coveredThrough(null, history, '2026-12-03')).toBe('2026-12-01');
  });

  it('passes over a working day only once the ECB went on more than a week without it', () => {
    const answered = workingDays('2026-11-13', '2026-12-03');
    // 24 November is more than a week before the newest quote: the ECB published none that day.
    expect(
      coveredThrough(
        '2026-11-20',
        answered.filter((d) => d !== '2026-11-24'),
        '2026-12-03',
      ),
    ).toBe('2026-12-03');
    // 27 November isn't yet: it is asked again.
    expect(
      coveredThrough(
        '2026-11-20',
        answered.filter((d) => d !== '2026-11-27'),
        '2026-12-03',
      ),
    ).toBe('2026-11-26');
  });

  it('looks at every working day of the last week in a first history too, from the last quote before it', () => {
    // Thursday 26 November is exactly a week before the newest quote: the round keeps asking for it, whether the answer
    // is the currency's first or not.
    const answered = workingDays('2026-11-02', '2026-12-03').filter((d) => d !== '2026-11-26');
    expect(coveredThrough(null, answered, '2026-12-03')).toBe('2026-11-25');
    expect(
      coveredThrough(
        '2026-11-20',
        answered.filter((d) => d > '2026-11-20'),
        '2026-12-03',
      ),
    ).toBe('2026-11-25');
    // A quote of today before 17:00 counts for nothing, so the week is measured from yesterday's: 25 November is
    // still in it, and asked again.
    const early = workingDays('2026-11-02', '2026-12-03').filter((d) => d !== '2026-11-25');
    expect(coveredThrough(null, early, '2026-12-02')).toBe('2026-11-24');
  });
});

describe('what a round asks', () => {
  const now = new Date('2026-12-03T17:00:00Z');
  const state = (over: Partial<FxCurrencyRow>): FxCurrencyRow => ({
    burrowId: 'burrow-hq',
    currency: 'USD',
    state: 'known',
    coveredThrough: '2026-12-02',
    checkedAt: new Date('2026-12-02T17:00:00Z'),
    ...over,
  });

  it('asks nothing without a document in another currency', () => {
    expect(fxPlan([], new Map([['USD', state({})]]), now)).toEqual({ history: [], daily: [] });
  });

  it('asks a new currency’s history once, and the known ones together once a day is due', () => {
    const states = new Map([
      ['USD', state({})],
      ['GBP', state({ currency: 'GBP', coveredThrough: '2026-11-20' })],
    ]);
    expect(fxPlan(['CHF', 'GBP', 'USD'], states, now)).toEqual({
      history: ['CHF'],
      daily: [{ currencies: ['GBP', 'USD'], since: '2026-11-13' }],
    });
    // An answer that held today's rate: nothing more today.
    const done = new Map([['USD', state({ coveredThrough: '2026-12-03' })]]);
    expect(fxPlan(['USD'], done, now)).toEqual({ history: [], daily: [] });
  });

  it('asks nothing on a weekend or TARGET holiday once the working day before is in', () => {
    const friday = new Map([['USD', state({ coveredThrough: '2026-12-04' })]]);
    // Saturday morning, Saturday evening and Sunday evening in Frankfurt: nothing is due after Friday.
    for (const at of ['2026-12-05T09:00:00Z', '2026-12-05T17:00:00Z', '2026-12-06T18:00:00Z'])
      expect(fxPlan(['USD'], friday, new Date(at)), at).toEqual({ history: [], daily: [] });
    // Christmas Day evening, with Christmas Eve's quote in.
    const eve = new Map([['USD', state({ coveredThrough: '2026-12-24' })]]);
    expect(fxPlan(['USD'], eve, new Date('2026-12-25T17:00:00Z')).daily).toEqual([]);
    // Monday evening Monday is due.
    expect(fxPlan(['USD'], friday, new Date('2026-12-07T17:00:00Z')).daily).toEqual([
      { currencies: ['USD'], since: '2026-11-27' },
    ]);
  });

  it('asks again every round while the day’s quote hasn’t come', () => {
    // Asked at 18:30, the answer stopped at Wednesday: Thursday is still open.
    const asked = new Map([['USD', state({ checkedAt: new Date('2026-12-03T17:30:00Z') })]]);
    const later = new Date('2026-12-03T18:30:00Z');
    expect(fxPlan(['USD'], asked, later).daily).toEqual([{ currencies: ['USD'], since: '2026-11-25' }]);
  });

  it('asks a currency far behind on its own, and one the ECB stopped quoting once a day', () => {
    const states = new Map([
      ['USD', state({})],
      ['NOK', state({ currency: 'NOK', coveredThrough: '2025-06-30' })],
    ]);
    expect(fxPlan(['NOK', 'USD'], states, now).daily).toEqual([
      { currencies: ['USD'], since: '2026-11-25' },
      { currencies: ['NOK'], since: '2025-06-23' },
    ]);
    const askedToday = new Map([
      [
        'NOK',
        state({ currency: 'NOK', coveredThrough: '2025-06-30', checkedAt: new Date('2026-12-03T16:30:00Z') }),
      ],
    ]);
    expect(fxPlan(['NOK'], askedToday, now).daily).toEqual([]);
  });

  it('asks again for a currency the ECB doesn’t quote only after a week', () => {
    const missing = (ago: number) =>
      new Map([
        [
          'AED',
          state({
            currency: 'AED',
            state: 'missing',
            coveredThrough: null,
            checkedAt: new Date(now.getTime() - ago),
          }),
        ],
      ]);
    expect(fxPlan(['AED'], missing(FX_MISSING_RETRY_MS - 1), now).history).toEqual([]);
    expect(fxPlan(['AED'], missing(FX_MISSING_RETRY_MS), now).history).toEqual(['AED']);
  });
});

describe('what an older app reads', () => {
  const notes: DraftReadyNote[] = [
    { code: 'incoming_not_counted_vat' },
    { code: 'ecb_rate', currency: 'USD', rate: '0.9236168837', date: '2026-12-03' },
  ];

  it('gives the ECB rate note and the draft’s rate day only from the ECB rates minor', () => {
    expect(readsEcbRates(undefined)).toBe(true);
    expect(readsEcbRates(FINANCE_ECB_RATES_MINOR)).toBe(true);
    expect(readsEcbRates(FINANCE_ECB_RATES_MINOR - 1)).toBe(false);
    expect(filterReadyNotesForMinor(notes, FINANCE_ECB_RATES_MINOR)).toEqual(notes);
    expect(filterReadyNotesForMinor(notes, FINANCE_ANSWERS_MINOR).map((n) => n.code)).toEqual([
      'incoming_not_counted_vat',
    ]);
  });

  it('tells a credit note waits for its invoice only from the ECB rates minor', () => {
    const waits = [{ code: 'invoice_not_booked' as const, dossierId: 'fds_usd00000001' }];
    expect(filterLookReasonsForMinor(waits, FINANCE_ECB_RATES_MINOR)).toEqual(waits);
    expect(filterLookReasonsForMinor(waits, FINANCE_ECB_RATES_MINOR - 1)).toEqual([]);
  });

  it('reads the note from the draft itself: its lines’ ECB rate and the day it keeps', () => {
    const line = {
      sourceCurrency: 'USD',
      fxRate: '0.9236168837',
      fxSource: 'ecb' as const,
    } as Parameters<typeof ecbRateNotes>[0]['lines'][number];
    const draft = { dossierId: 'fds_usd00000001', lines: [line], fxDate: '2026-12-03' };
    expect(ecbRateNotes(draft)).toEqual([notes[1]]);
    expect(ecbRateNotes({ ...draft, fxDate: null })).toEqual([]);
    expect(ecbRateNotes({ ...draft, lines: [{ ...line, fxSource: 'manual' }] })).toEqual([]);
    expect(ecbRateNotes({ ...draft, dossierId: null })).toEqual([]);
  });
});
