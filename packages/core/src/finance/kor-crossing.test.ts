import { describe, expect, it } from 'vitest';
import type { VatCode, VatSchemePeriod } from '../domain/finance.js';
import { type AdminSettingChange, settingOn, settingOnSince } from './dated-settings.js';
import {
  classifyKorDrafts,
  classifyKorEndedNoVat,
  findThresholdCrossing,
  type KorDraftCandidate,
  korDraftSaleStats,
  korEndedBefore,
  korLineTreatment,
  korReasonBlocksBook,
  type ThresholdTimelineItem,
  timelineFromLines,
} from './kor-crossing.js';
import { revenueAccountKind } from './revenue-accounts.js';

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

  it('knows the first day without KOR, in that year and the next, on standard VAT days only', () => {
    expect(korEndedBefore(ended, '2026-09-16', 'standard')).toBe('2026-09-16');
    expect(korEndedBefore(ended, '2027-12-31', 'standard')).toBe('2026-09-16');
    expect(korEndedBefore(ended, '2028-01-01', 'standard')).toBeNull();
    expect(korEndedBefore(ended, '2026-09-10', 'kor')).toBeNull();
    // An exempt business sells without VAT: no sale on an exempt day needs VAT because KOR ended before it.
    expect(korEndedBefore(ended, '2026-10-01', 'exempt')).toBeNull();
    expect(korEndedBefore(ended, '2026-10-01', null)).toBeNull();
  });

  it('holds a sales draft with sales revenue without its VAT, not a purchase', () => {
    const base = { isSale: true, korEndedOn: '2026-09-16', noVatRevenue: 50_000 };
    expect(classifyKorEndedNoVat(base)).toEqual({ code: 'kor_ended_no_vat', endedOn: '2026-09-16' });
    expect(classifyKorEndedNoVat({ ...base, noVatRevenue: 0 })).toBeNull();
    expect(classifyKorEndedNoVat({ ...base, isSale: false })).toBeNull();
    expect(classifyKorEndedNoVat({ ...base, korEndedOn: null })).toBeNull();
  });
});

describe('each sales line’s VAT treatment', () => {
  type Line = { vatCode: VatCode | null; debit: number; credit: number; account: string };
  const accounts: Record<string, { type: 'revenue' | 'liability'; role: string | null; rgs: string | null }> =
    {
      '8000': { type: 'revenue', role: null, rgs: null },
      '8100': { type: 'revenue', role: null, rgs: null },
      '1500': { type: 'liability', role: 'vat_payable', rgs: null },
    };
  const names: Record<string, string> = { '8000': 'Omzet hoog tarief', '8100': 'Rentebaten', '1500': 'Btw' };
  const accountOf = (l: Line) => {
    const a = accounts[l.account];
    if (!a) return undefined;
    return {
      type: a.type,
      role: a.role,
      kind: revenueAccountKind({ code: l.account, name: names[l.account] ?? '', rgsCode: a.rgs }),
    };
  };
  const day = { day: '2026-10-01', schemeOnDay: 'standard' as const, korEndedOn: '2026-09-16' };
  const sale = (vatCode: VatCode | null, credit: number, account = '8000'): Line => ({
    vatCode,
    debit: 0,
    credit,
    account,
  });

  it('holds €400 without VAT even when €100 of the same sale carries 21%', () => {
    const stats = korDraftSaleStats(
      [sale('nl_high', 10_000), sale('nl_high', 2_100, '1500'), sale('none', 40_000)],
      accountOf,
      day,
    );
    expect(stats).toMatchObject({ taxed: false, noVatRevenue: 40_000, saleAmount: 50_000 });
  });

  it('holds a revenue line without a VAT code', () => {
    expect(korDraftSaleStats([sale(null, 40_000)], accountOf, day)).toMatchObject({
      taxed: false,
      noVatRevenue: 40_000,
    });
  });

  it('counts a revenue line without a VAT code on a KOR day, as one coded without VAT', () => {
    const onKorDay = { ...day, schemeOnDay: 'kor' as const, korEndedOn: null };
    expect(korDraftSaleStats([sale(null, 40_000)], accountOf, onKorDay)).toMatchObject({
      saleAmount: 40_000,
      taxed: false,
    });
    // Before KOR ever applied it is listed to review, never counted.
    expect(
      korLineTreatment({ ...onKorDay, schemeOnDay: 'standard', vatCode: null, placedAbroad: false }),
    ).toBe('review');
  });

  it('takes reverse charge, 0%, EU goods and export as the normal VAT rules', () => {
    for (const code of ['nl_reverse_charge', 'nl_zero', 'eu_goods', 'non_eu_goods'] as const) {
      const stats = korDraftSaleStats([sale(code, 50_000)], accountOf, { ...day, schemeOnDay: 'kor' });
      expect(stats, code).toMatchObject({ taxed: true, noVatRevenue: 0, saleAmount: 50_000 });
      const reasons = classifyKorDrafts({
        posted: [posted(1, '2026-03-01', 1_990_000)],
        drafts: [draft('d1', '2026-09-16', stats.saleAmount, 0, stats.taxed)],
      });
      expect(korReasonBlocksBook(reasons.get('d1') as { code: string }), code).toBe(false);
    }
  });

  it('neither counts nor holds interest on the template’s interest account', () => {
    expect(korDraftSaleStats([sale('none', 5_000, '8100')], accountOf, day)).toMatchObject({
      saleAmount: 0,
      noVatRevenue: 0,
      taxed: true,
    });
    expect(korDraftSaleStats([sale(null, 5_000, '8100')], accountOf, day)).toMatchObject({
      saleAmount: 0,
      noVatRevenue: 0,
    });
    expect(
      korLineTreatment({
        vatCode: 'none',
        day: '2026-03-01',
        schemeOnDay: 'kor',
        korEndedOn: null,
        placedAbroad: false,
        account: revenueAccountKind({ code: '8100', name: 'Rentebaten', rgsCode: null }),
      }),
    ).toBe('not_sale');
  });

  it('counts exempt rent, and lists an exemption the books can’t tell apart', () => {
    const at = { day: '2026-03-01', schemeOnDay: 'kor' as const, korEndedOn: null, placedAbroad: false };
    const rent = revenueAccountKind({ code: '8200', name: 'Huur', rgsCode: 'WOvbHuoHuo' });
    const care = revenueAccountKind({ code: '8030', name: 'Omzet vrijgesteld', rgsCode: null });
    expect(korLineTreatment({ ...at, vatCode: 'nl_exempt', account: rent })).toBe('exempt');
    expect(korLineTreatment({ ...at, vatCode: 'nl_exempt', account: care })).toBe('exempt_check');
  });

  it('marks a booked sale taxed only when every line has its treatment', () => {
    const items = timelineFromLines([
      {
        entryId: 'e1',
        entryNumber: 1,
        entryDate: '2026-03-01',
        reversesEntryId: null,
        amount: 100,
        taxed: true,
      },
      {
        entryId: 'e1',
        entryNumber: 1,
        entryDate: '2026-03-01',
        reversesEntryId: null,
        amount: 400,
        taxed: false,
      },
    ]);
    expect(items[0]?.taxed).toBe(false);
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
