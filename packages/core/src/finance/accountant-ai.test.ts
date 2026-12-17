import { describe, expect, it } from 'vitest';
import type { FinanceAccountantReportInput } from '../domain/finance-accountant-ai.js';
import {
  accountantPeriodKey,
  applyAccountantAiReport,
  keptExplanation,
  quoteDates,
  quoteNamesAmount,
  quoteOnPage,
} from './accountant-ai.js';
import { accountantVatBoxes } from './accountant-findings.js';
import { accountantVersions } from './accountant-groups.js';

const PAGE_1 = 'Aangifte omzetbelasting\nVoorbeeld B.V.\nTijdvak: 1 juli 2026 t/m 30 september 2026';
const PAGE_2 = [
  '1a  Leveringen/diensten belast met hoog tarief   12.345   2.592',
  '5g  Totaal te betalen    2.110',
].join('\n');
const MINUTES =
  'Notulen van de algemene vergadering van Voorbeeld B.V., gehouden op 12 maart 2026.\nDe jaarrekening 2025 wordt vastgesteld. Er wordt een dividend van € 10.000,00 uitgekeerd.';

const apply = (report: FinanceAccountantReportInput, pages = [PAGE_1, PAGE_2], known: string[] = []) =>
  applyAccountantAiReport({
    report,
    pages,
    baseCurrency: 'EUR',
    vatPeriodOn: () => 'quarter',
    knownKeys: new Set(known),
    otherFacts: known.length,
  });

describe('the quote check', () => {
  it('finds a quote on its page whatever its case, accents and spacing', () => {
    expect(quoteOnPage('LEVERINGEN/diensten  belast met hoog tarief', PAGE_2)).toBe(true);
    expect(quoteOnPage('café “Één”', 'Rekening van Cafe "Een" te Utrecht')).toBe(true);
    expect(quoteOnPage('totaal\nte betalen', PAGE_2)).toBe(true);
    expect(quoteOnPage('Totaal terug te vragen', PAGE_2)).toBe(false);
    // Too short to stand for anything.
    expect(quoteOnPage('1a', PAGE_2)).toBe(false);
  });

  it('reads amounts in either notation, whole or with cents, without their sign', () => {
    expect(quoteNamesAmount('hoog tarief 12.345 2.592', 259_200)).toBe(true);
    expect(quoteNamesAmount('dividend van € 10.000,00', 1_000_000)).toBe(true);
    expect(quoteNamesAmount('dividend of €10,000.00', 1_000_000)).toBe(true);
    expect(quoteNamesAmount('terug te vragen 1 234', -123_400)).toBe(true);
    // An amount in euros where cents were asked is a different number.
    expect(quoteNamesAmount('hoog tarief 12.345 2.592', 2592)).toBe(false);
    expect(quoteNamesAmount('Totaal te betalen', 211_000)).toBe(false);
  });

  it('reads days written as numbers or with a month’s name', () => {
    expect([...quoteDates('gehouden op 12 maart 2026')]).toContain('2026-03-12');
    expect([...quoteDates('goedgekeurd op 12-03-2026 om 14:22')]).toContain('2026-03-12');
    expect([...quoteDates('approved on March 12, 2026')]).toContain('2026-03-12');
    expect([...quoteDates('2026-03-12T14:22')]).toContain('2026-03-12');
    expect(quoteDates('in maart').size).toBe(0);
  });

  it('names a VAT period only when the period is exactly one of the business’s own', () => {
    expect(accountantPeriodKey({ from: '2026-07-01', to: '2026-09-30' }, 'quarter')).toBe('2026-Q3');
    expect(accountantPeriodKey({ from: '2026-07-01', to: '2026-09-30' }, 'month')).toBeNull();
    expect(accountantPeriodKey({ from: '2026-07-01', to: '2026-07-31' }, 'month')).toBe('2026-07');
  });
});

describe('a report becomes what the file keeps', () => {
  it('keeps facts whose quote is on their page, and leaves out the rest one by one', () => {
    const out = apply({
      kind: 'vat_return',
      period: { from: '2026-07-01', to: '2026-09-30' },
      explanation: 'A printed VAT return for the third quarter of 2026.',
      facts: [
        { key: 'vat.1a.vat', value: 259_200, page: 2, quote: 'belast met hoog tarief 12.345 2.592' },
        {
          key: 'vat.1a.base',
          value: 1_234_500,
          page: 2,
          quote: 'Leveringen/diensten belast met hoog tarief 12.345',
        },
        // Made up: the words aren't on page 2.
        { key: 'vat.5b.vat', value: 48_200, page: 2, quote: 'Voorbelasting 482' },
        // On its page, but the amount isn't the one written there.
        { key: 'vat.5g.vat', value: 999_900, page: 2, quote: 'Totaal te betalen 2.110' },
        // A key Finance doesn't compare, a value of the wrong type, a page the file hasn't got.
        { key: 'vat.9z.vat', value: 100, page: 2, quote: 'Totaal te betalen 2.110' },
        { key: 'annual.adopted_on', value: 5, page: 1, quote: 'Aangifte omzetbelasting' },
        { key: 'vat.4a.vat', value: 100, page: 7, quote: 'Totaal te betalen' },
      ],
    });
    expect(out.unreadable).toBe(false);
    expect(out).toMatchObject({ kind: 'vat_return', role: 'copy', topic: 'vat', periodKey: '2026-Q3' });
    expect(out.facts.map((f) => f.key)).toEqual(['vat.1a.vat', 'vat.1a.base']);
    expect(out.facts[0]).toEqual({
      key: 'vat.1a.vat',
      value: { type: 'amount', amount: 259_200, currency: 'EUR' },
      evidence: { source: 'ai', page: 2, quote: 'belast met hoog tarief 12.345 2.592' },
    });
    expect(Object.fromEntries(out.dropped.map((d) => [d.key, d.why]))).toEqual({
      'vat.5b.vat': 'not_on_page',
      'vat.5g.vat': 'value_not_in_quote',
      'vat.9z.vat': 'unknown_key',
      'annual.adopted_on': 'wrong_type',
      'vat.4a.vat': 'no_page',
    });
    // Only the facts whose quote didn't hold are told, by key and page.
    expect(out.problems).toEqual([
      { code: 'unchecked_fact', at: 'vat.5b.vat p.2' },
      { code: 'unchecked_fact', at: 'vat.5g.vat p.2' },
      { code: 'unchecked_fact', at: 'vat.4a.vat p.7' },
    ]);
  });

  it('checks a date fact against its quote', () => {
    const out = apply(
      {
        kind: 'minutes',
        fiscalYear: 2025,
        facts: [
          { key: 'minutes.held_on', value: '2026-03-12', page: 1, quote: 'gehouden op 12 maart 2026' },
          { key: 'minutes.dividend_on', value: '2026-03-13', page: 1, quote: 'gehouden op 12 maart 2026' },
          {
            key: 'minutes.dividend',
            value: 1_000_000,
            page: 1,
            quote: 'een dividend van € 10.000,00 uitgekeerd',
          },
        ],
      },
      [MINUTES],
    );
    expect(out).toMatchObject({ kind: 'minutes', topic: 'minutes', role: 'main', fiscalYear: 2025 });
    expect(out.facts.map((f) => f.key)).toEqual(['minutes.held_on', 'minutes.dividend']);
    expect(out.dropped).toEqual([{ key: 'minutes.dividend_on', page: 1, why: 'value_not_in_quote' }]);
  });

  it('never replaces what the file knows from elsewhere, and keeps one fact per key', () => {
    const out = apply(
      {
        kind: 'vat_return',
        facts: [
          { key: 'vat.1a.vat', value: 259_200, page: 2, quote: 'hoog tarief 12.345 2.592' },
          { key: 'vat.1a.base', value: 1_234_500, page: 2, quote: 'hoog tarief 12.345' },
          { key: 'vat.1a.base', value: 1_234_500, page: 2, quote: 'tarief 12.345' },
        ],
      },
      [PAGE_1, PAGE_2],
      ['vat.1a.vat'],
    );
    expect(out.facts.map((f) => f.key)).toEqual(['vat.1a.base']);
    expect(out.dropped.map((d) => d.why)).toEqual(['known_already', 'twice']);
    expect(out.problems).toEqual([]);
  });

  it('keeps nothing of a person’s own income tax', () => {
    for (const report of [
      { kind: 'income_tax_return', explanation: 'An income tax return.' },
      { kind: 'tax_assessment', topic: 'income_tax', explanation: 'An assessment.' },
    ] as const) {
      const out = apply({
        ...report,
        facts: [{ key: 'vat.1a.vat', value: 259_200, page: 2, quote: 'hoog tarief 12.345 2.592' }],
      });
      expect(out).toMatchObject({
        privatePerson: true,
        kind: 'income_tax_return',
        explanation: null,
        facts: [],
      });
    }
  });

  it('says when AI couldn’t tell, and a VAT return of a period the business doesn’t file waits', () => {
    expect(apply({ unreadable: true }).unreadable).toBe(true);
    expect(apply({ explanation: 'No idea.' }).unreadable).toBe(true);
    const odd = apply({ kind: 'vat_return', period: { from: '2026-07-01', to: '2026-08-31' } });
    expect(odd.periodKey).toBeNull();
    expect(odd.problems).toEqual([{ code: 'ambiguous_period', at: null }]);
    expect(apply({ kind: 'vat_return', period: { from: '2026-09-30', to: '2026-07-01' } }).period).toBeNull();
  });

  it('keeps a text copied from the file only when it stands in its quote', () => {
    const page = 'Ontvangstbevestiging\nKenmerk: AB-1234.5678\nTijdstip: 20 oktober 2026 09:00';
    const out = apply(
      {
        kind: 'submission_receipt',
        facts: [
          { key: 'submission.reference', value: 'AB12345678', page: 1, quote: 'Kenmerk: AB-1234.5678' },
          { key: 'message.reference', value: 'XY-999', page: 1, quote: 'Kenmerk: AB-1234.5678' },
          {
            key: 'submission.at',
            value: '2026-10-20T09:00:00Z',
            page: 1,
            quote: 'Tijdstip: 20 oktober 2026',
          },
          { key: 'submission.status', value: 'accepted', page: 1, quote: 'Ontvangstbevestiging' },
        ],
      },
      [page],
    );
    expect(out.facts.map((f) => f.key)).toEqual([
      'submission.reference',
      'submission.at',
      'submission.status',
    ]);
    expect(out.dropped).toEqual([{ key: 'message.reference', page: 1, why: 'value_not_in_quote' }]);
  });

  it('keeps what the rules read where AI says nothing, and a print of a filing stays a copy', () => {
    const current = {
      kind: 'vat_return' as const,
      role: 'copy' as const,
      period: { from: '2026-07-01', to: '2026-09-30' },
      fiscalYear: 2026,
    };
    const read = (report: FinanceAccountantReportInput) =>
      applyAccountantAiReport({
        report,
        pages: [PAGE_1, PAGE_2],
        baseCurrency: 'EUR',
        vatPeriodOn: () => 'quarter',
        knownKeys: new Set(),
        otherFacts: 0,
        current,
      });
    expect(read({ kind: 'vat_return' })).toMatchObject({
      role: 'copy',
      period: current.period,
      periodKey: '2026-Q3',
      fiscalYear: 2026,
    });
    expect(read({ kind: 'vat_return', role: 'main' }).role).toBe('copy');
    // AI says it is something else: that thing's own part.
    expect(read({ kind: 'client_approval' }).role).toBe('approval');
    // AI reads only prints: a return, a correction or the accounts it reads is a copy whatever it says, minutes are
    // the filing itself.
    expect(apply({ kind: 'vat_return' }).role).toBe('copy');
    expect(apply({ kind: 'corporate_tax_return', role: 'main' }).role).toBe('copy');
    expect(apply({ kind: 'annual_accounts_public' }).role).toBe('copy');
    expect(apply({ kind: 'vat_correction', role: 'attachment' }).role).toBe('copy');
    expect(apply({ kind: 'minutes' }, [MINUTES]).role).toBe('main');
    expect(apply({ kind: 'correspondence' }).role).toBe('attachment');
  });

  it('lets a print AI read stand in for its filing only where no filed version is there', () => {
    const read = apply({
      kind: 'vat_return',
      period: { from: '2026-07-01', to: '2026-09-30' },
      facts: [{ key: 'vat.1a.vat', value: 259_200, page: 2, quote: 'belast met hoog tarief 12.345 2.592' }],
    });
    const print = {
      id: 'print',
      kind: read.kind ?? 'other',
      role: read.role ?? 'attachment',
      readSource: 'ai' as const,
      reference: null,
      stampedAt: null,
      addedAt: '2026-11-05T00:00:00.000Z',
    };
    // A PDF-only return: AI's print is the filing compared with the books.
    const alone = accountantVersions('vat', [print]);
    expect(alone.mainFileId).toBe('print');
    const facts = new Map(read.facts.map((f) => [f.key, f.value]));
    const group = {
      id: 'fag_q3',
      groupKey: 'vat:2026-Q3',
      topic: 'vat' as const,
      period: { from: '2026-07-01', to: '2026-09-30' },
      periodKey: '2026-Q3',
      fiscalYear: 2026,
      mainFileId: alone.mainFileId,
      files: [{ ...print, supersededBy: null, facts }],
    };
    expect(accountantVatBoxes(group, 'EUR').boxes.get('1a')?.vat).toBe(259_200);
    // Beside the filed XBRL it stays a copy beside it, never a version the filing replaced.
    const filed = { ...print, id: 'filed', role: 'main' as const, readSource: 'xbrl' as const };
    const beside = accountantVersions('vat', [filed, print]);
    expect(beside.mainFileId).toBe('filed');
    expect(beside.outcomes.get('print')).toEqual({ supersededBy: null, problem: null });
  });

  it('keeps AI’s explanation as plain text of at most its length', () => {
    expect(keptExplanation('  Minutes\u0007 of the\n\nmeeting. ')).toBe('Minutes of the meeting.');
    const long = keptExplanation('word '.repeat(300)) ?? '';
    expect(long.length).toBeLessThanOrEqual(600);
    expect(long.endsWith('…')).toBe(true);
    expect(keptExplanation('   ')).toBeNull();
  });
});
