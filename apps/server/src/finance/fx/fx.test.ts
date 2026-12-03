import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DraftReadyNote } from '@whombat/core';
import { FINANCE_ANSWERS_MINOR, FINANCE_ECB_RATES_MINOR } from '@whombat/protocol/session';
import { describe, expect, it } from 'vitest';
import { ecbRateNotes } from '../booking/look-fx';
import { filterReadyNotesForMinor, readsEcbRates } from '../views';
import { ecbRatesUrl, parseEcbCsv } from './ecb';
import type { FxCurrencyRow } from './rates';
import { FX_MISSING_RETRY_MS, fxPlan, publicationDay } from './refresh';

/** An answer the ECB gave on 3 December 2026 (data-api.ecb.europa.eu), kept beside this test. */
const recorded = (name: string): string => readFileSync(join(import.meta.dirname, 'fixtures', name), 'utf8');

describe('the ECB’s answers', () => {
  it('asks for the daily reference rates of the currencies, data only, as CSV', () => {
    expect(ecbRatesUrl(['USD'])).toBe(
      'https://data-api.ecb.europa.eu/service/data/EXR/D.USD.EUR.SP00.A?detail=dataonly&format=csvdata',
    );
    expect(ecbRatesUrl(['USD', 'JPY'], '2026-11-24')).toBe(
      'https://data-api.ecb.europa.eu/service/data/EXR/D.JPY+USD.EUR.SP00.A?startPeriod=2026-11-24&detail=dataonly&format=csvdata',
    );
  });

  it('reads each currency’s days and quotes from a recorded answer', () => {
    const rows = parseEcbCsv(recorded('ecb-usd-jpy-2025-12.csv'));
    expect(rows).toHaveLength(18);
    expect(rows.filter((r) => r.currency === 'JPY')).toHaveLength(9);
    expect(rows).toContainEqual({ currency: 'USD', day: '2025-12-31', quote: '1.175' });
    // No day without a rate is made up: Christmas, Boxing Day and New Year's Day aren't there.
    expect(rows.map((r) => r.day)).not.toContain('2025-12-25');
    expect(rows.map((r) => r.day)).not.toContain('2026-01-01');
  });

  it('leaves out what isn’t a quote and reads nothing from an answer without the columns', () => {
    const text = [
      'KEY,FREQ,CURRENCY,CURRENCY_DENOM,EXR_TYPE,EXR_SUFFIX,TIME_PERIOD,OBS_VALUE',
      'EXR.D.USD.EUR.SP00.A,D,USD,EUR,SP00,A,2026-12-02,1.0856',
      'EXR.D.USD.EUR.SP00.A,D,USD,EUR,SP00,A,2026-12-03,NaN',
      'EXR.D.USD.EUR.SP00.A,D,USD,EUR,SP00,A,2026-13-03,1.08',
      'EXR.D.usd.EUR.SP00.A,D,usd,EUR,SP00,A,2026-12-01,1.08',
      'EXR.D.USD.EUR.SP00.A,D,USD,EUR,SP00,A,2026-11-30,0',
    ].join('\r\n');
    expect(parseEcbCsv(text)).toEqual([{ currency: 'USD', day: '2026-12-02', quote: '1.0856' }]);
    expect(parseEcbCsv(recorded('ecb-404.txt'))).toEqual([]);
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
    expect(fxPlan([], new Map([['USD', state({})]]), now)).toEqual({ history: [], daily: null });
  });

  it('asks a new currency’s history once, and the known ones together once the day’s rates are out', () => {
    const states = new Map([
      ['USD', state({})],
      ['GBP', state({ currency: 'GBP', coveredThrough: '2026-11-20' })],
    ]);
    expect(fxPlan(['CHF', 'GBP', 'USD'], states, now)).toEqual({
      history: ['CHF'],
      daily: { currencies: ['GBP', 'USD'], since: '2026-11-13' },
    });
    // Asked after today's rates were out: nothing more today.
    const asked = new Map([['USD', state({ checkedAt: new Date('2026-12-03T16:30:00Z') })]]);
    expect(fxPlan(['USD'], asked, now)).toEqual({ history: [], daily: null });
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
