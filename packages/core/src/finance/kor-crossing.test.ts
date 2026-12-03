import { describe, expect, it } from 'vitest';
import type { VatSchemePeriod } from '../domain/finance.js';
import { type AdminSettingChange, settingOn, settingOnSince } from './dated-settings.js';
import {
  classifyKorDrafts,
  classifyKorEndedNoVat,
  findThresholdCrossing,
  type KorDraftCandidate,
  korEndedBefore,
  korReasonBlocksBook,
  type ThresholdTimelineItem,
} from './kor-crossing.js';

const posted = (n: number, entryDate: string, amount: number, taxed = false): ThresholdTimelineItem => ({
  id: `e${n}`,
  posted: true,
  entryNumber: n,
  entryDate,
  seq: 0,
  amount,
  taxed,
});

const draft = (id: string, entryDate: string, amount: number, seq = 0, taxed = false): KorDraftCandidate => ({
  id,
  posted: false,
  entryNumber: null,
  entryDate,
  seq,
  amount,
  taxed,
  onKorDay: true,
});

describe('one KOR crossing over booked sales and drafts, in date order', () => {
  it('makes a draft the crossing only when the total before it is at or under €20,000 and after it over', () => {
    const reasons = classifyKorDrafts({
      posted: [posted(1, '2026-03-01', 1_975_000)],
      drafts: [draft('d1', '2026-09-16', 50_000)],
    });
    expect(reasons.get('d1')).toMatchObject({
      crossing: 'this',
      turnoverBefore: 1_975_000,
      effectiveFrom: '2026-09-16',
      taxed: false,
    });
  });

  it('points a draft after a booked crossing to that crossing’s day', () => {
    const reasons = classifyKorDrafts({
      posted: [posted(1, '2026-03-01', 1_975_000), posted(2, '2026-04-01', 50_000, true)],
      drafts: [draft('d1', '2026-09-16', 10_000)],
    });
    expect(reasons.get('d1')).toMatchObject({
      crossing: 'after',
      effectiveFrom: '2026-04-01',
      crossingEntryNumber: 2,
    });
  });

  it('names the later booked sale a back-dated draft makes the crossing', () => {
    const reasons = classifyKorDrafts({
      posted: [posted(1, '2026-03-01', 1_900_000), posted(2, '2026-06-01', 80_000)],
      drafts: [draft('d1', '2026-02-01', 50_000)],
    });
    expect(reasons.get('d1')).toMatchObject({
      crossing: 'later',
      effectiveFrom: '2026-06-01',
      crossingEntryNumber: 2,
    });
    expect(korReasonBlocksBook(reasons.get('d1') as { code: string })).toBe(false);
  });

  it('orders same-day drafts by when they were made, after booked entries', () => {
    const reasons = classifyKorDrafts({
      posted: [posted(1, '2026-03-01', 1_990_000)],
      drafts: [draft('second', '2026-03-01', 20_000, 2), draft('first', '2026-03-01', 20_000, 1)],
    });
    expect(reasons.get('first')?.crossing).toBe('this');
    expect(reasons.get('second')).toMatchObject({ crossing: 'after', effectiveFrom: '2026-03-01' });
  });

  it('finds no crossing when the year stays at or under the limit after a credit note', () => {
    expect(
      findThresholdCrossing(
        [posted(1, '2026-03-01', 2_100_000), posted(2, '2026-04-01', -200_000)],
        2_000_000,
      ),
    ).toBeNull();
  });

  it('holds an untaxed crossing or later sale from Book; a taxed one is not held', () => {
    expect(korReasonBlocksBook({ code: 'kor_threshold_crossed', taxed: false, crossing: 'this' })).toBe(true);
    expect(korReasonBlocksBook({ code: 'kor_threshold_crossed', taxed: false, crossing: 'after' })).toBe(
      true,
    );
    expect(korReasonBlocksBook({ code: 'kor_threshold_crossed', taxed: true, crossing: 'this' })).toBe(false);
    expect(korReasonBlocksBook({ code: 'kor_ended_no_vat' })).toBe(true);
  });
});

describe('after KOR ended', () => {
  const ended: VatSchemePeriod[] = [
    { scheme: 'kor', startsOn: '2025-01-01', endsOn: '2026-09-15' },
    { scheme: 'standard', startsOn: '2026-09-16', endsOn: null },
  ];

  it('knows the first day without KOR, in that year and the next', () => {
    expect(korEndedBefore(ended, '2026-09-16', 'standard')).toBe('2026-09-16');
    expect(korEndedBefore(ended, '2027-12-31', 'standard')).toBe('2026-09-16');
    expect(korEndedBefore(ended, '2028-01-01', 'standard')).toBeNull();
    expect(korEndedBefore(ended, '2026-09-10', 'kor')).toBeNull();
  });

  it('holds a sales draft without VAT, not one with VAT or a purchase', () => {
    const base = { isSale: true, korEndedOn: '2026-09-16', noVatRevenue: 50_000, taxed: false };
    expect(classifyKorEndedNoVat(base)).toEqual({ code: 'kor_ended_no_vat', endedOn: '2026-09-16' });
    expect(classifyKorEndedNoVat({ ...base, taxed: true })).toBeNull();
    expect(classifyKorEndedNoVat({ ...base, isSale: false })).toBeNull();
    expect(classifyKorEndedNoVat({ ...base, korEndedOn: null })).toBeNull();
  });
});

describe('settings as they stood on a day', () => {
  const changes: AdminSettingChange[] = [
    { version: 3, effectiveFrom: '2026-07-01', changed: { icpPeriod: { from: 'quarter', to: 'month' } } },
    { version: 5, effectiveFrom: '2027-01-01', changed: { icpPeriod: { from: 'month', to: 'quarter' } } },
    { version: 4, effectiveFrom: '2026-03-01', changed: { euKor: { from: false, to: true } } },
  ];

  it('reads the value before the first change, then each change from its day', () => {
    expect(settingOn(changes, 'icpPeriod', '2026-06-30', 'quarter')).toBe('quarter');
    expect(settingOn(changes, 'icpPeriod', '2026-07-01', 'quarter')).toBe('month');
    expect(settingOn(changes, 'icpPeriod', '2027-02-01', 'quarter')).toBe('quarter');
    expect(settingOn(changes, 'vatPeriod', '2026-01-01', 'year')).toBe('year');
  });

  it('knows since when a setting is on', () => {
    expect(settingOnSince(changes, 'euKor', '2026-05-01')).toBe('2026-03-01');
    expect(settingOnSince(changes, 'euKor', '2026-02-01')).toBeNull();
  });
});
