/**
 * What the accountant's documents say on the screens (Whombat finance.md, “The accountant's documents”): which words a
 * finding, a figure, its evidence and a file are shown with. Facts (keys, values, kinds), not sentences.
 */
import type { AccountantFactEvidence } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import {
  type AccountantWordFormat,
  evidenceWords,
  factCode,
  factName,
  factValue,
  fileLine,
  findingAgainstBank,
  findingFigures,
  findingOursColumn,
  findingTitle,
  groupTitle,
  periodWords,
  readStateTone,
  vatBoxOf,
} from './accountantWords';

const fmt: AccountantWordFormat = {
  t: (key, values) => (values ? `${key} ${JSON.stringify(values)}` : key),
  tp: (key, count) => `${key}#${count}`,
  money: (cents, currency) => `${currency ?? ''}${cents}`,
  period: (key) => `P(${key})`,
  day: (d) => `D(${d})`,
  dayShort: (d) => `d(${d})`,
};

const undated = { periodKey: null, fiscalYear: null, period: null };

describe('periods', () => {
  it('names a VAT period by its key, then a fiscal year, then its days', () => {
    expect(periodWords({ ...undated, periodKey: '2026-Q1', fiscalYear: 2026 }, fmt)).toBe('P(2026-Q1)');
    expect(periodWords({ ...undated, fiscalYear: 2025 }, fmt)).toBe('2025');
    expect(periodWords({ ...undated, period: { from: '2026-06-30', to: '2026-06-30' } }, fmt)).toBe(
      'D(2026-06-30)',
    );
    expect(periodWords({ ...undated, period: { from: '2026-01-01', to: '2026-03-31' } }, fmt)).toContain(
      'd(2026-01-01)',
    );
    expect(periodWords(undated, fmt)).toBe('');
  });
});

describe('findings', () => {
  it('titles a finding by its kind and period', () => {
    const title = findingTitle({ kind: 'vat_differs', ...undated, periodKey: '2026-Q1' }, fmt);
    expect(title).toContain('fin.acd.find.vat_differs');
    expect(title).toContain('P(2026-Q1)');
  });

  it('shows only the figures a finding has', () => {
    const all = findingFigures({ ours: 100, theirs: 145, difference: -45, currency: 'EUR' }, fmt);
    expect(all).toContain('fin.acd.ours');
    expect(all).toContain('fin.acd.theirs');
    expect(all).toContain('EUR-45');
    expect(findingFigures({ ours: null, theirs: 1500, difference: null, currency: null }, fmt)).not.toContain(
      'fin.acd.ours',
    );
    expect(findingFigures({ ours: null, theirs: null, difference: null, currency: null }, fmt)).toBe('');
  });

  it('names the figures kept to compare with, not the books, for a return not used yet', () => {
    const kept = findingFigures(
      { kind: 'vat_reference_missing', ours: 100, theirs: 145, difference: -45, currency: 'EUR' },
      fmt,
    );
    expect(kept).toContain('fin.acd.kept');
    expect(kept).not.toContain('fin.acd.ours');
  });

  it('sets dividend tax beside what was paid from the bank, named by the dividend’s month', () => {
    const day = { from: '2026-01-15', to: '2026-01-15' };
    for (const kind of ['dividend_tax_unpaid', 'dividend_tax_paid_differs'] as const) {
      expect(findingAgainstBank({ kind })).toBe(true);
      const title = findingTitle({ kind, ...undated, fiscalYear: 2026, period: day }, fmt);
      expect(title).toContain(`fin.acd.find.${kind}`);
      expect(title).toContain('P(2026-01)');
      expect(findingOursColumn({ kind })).toBe('fin.acd.col.paid');
    }
    // Without its day the title falls back to the year, as the other findings do.
    expect(findingTitle({ kind: 'dividend_tax_unpaid', ...undated, fiscalYear: 2026 }, fmt)).toContain(
      '2026',
    );
    const paid = findingFigures(
      {
        kind: 'dividend_tax_paid_differs',
        ours: 120000,
        theirs: 150000,
        difference: -30000,
        currency: 'EUR',
      },
      fmt,
    );
    expect(paid).toContain('fin.acd.paid');
    expect(paid).toContain('EUR-30000');
    expect(paid).not.toContain('fin.acd.ours');
    // The year-end answer's dividend findings stay with the books and the year.
    expect(findingAgainstBank({ kind: 'dividend_differs' })).toBe(false);
    expect(findingOursColumn({ kind: 'dividend_differs' })).toBe('fin.cmp.col.ours');
    expect(
      findingTitle(
        {
          kind: 'dividend_differs',
          ...undated,
          fiscalYear: 2026,
          period: { from: '2026-01-15', to: '2026-01-15' },
        },
        fmt,
      ),
    ).toContain('2026');
  });
});

describe('figures', () => {
  it('reads a VAT box from its key', () => {
    expect(vatBoxOf('vat.5b.vat')).toEqual({ box: '5b', column: 'vat' });
    expect(vatBoxOf('annual.equity')).toBeNull();
    expect(factCode('vat.1a.base')).toBe('1a');
    expect(factCode('vpb.tax')).toBe('');
  });

  it('names a box with both columns by its column, a known figure by its own words, anything else by its key', () => {
    expect(factName('vat.1a.vat', fmt)).toContain('fin.rep.col.vat');
    expect(factName('vat.5b.vat', fmt)).toBe('fin.rub.5b');
    expect(factName('vpb.tax', fmt)).toBe('fin.acd.fact.vpb.tax');
    expect(factName('custom.thing', fmt)).toBe('custom.thing');
  });

  it('names a figure of the year before by its own name and the previous year, and a receipt’s answer', () => {
    const prev = factName('annual.prev.equity', fmt);
    expect(prev).toContain('fin.acd.factPrev');
    expect(prev).toContain('fin.acd.fact.annual.equity');
    expect(factName('annual.prev.made_up', fmt)).toBe('annual.prev.made_up');
    expect(factName('submission.answers', fmt)).toBe('fin.acd.fact.submission.answers');
    expect(factName('toString', fmt)).toBe('toString');
  });

  it('shows an amount, a day or the text as written', () => {
    expect(factValue({ type: 'amount', amount: 4500, currency: 'EUR' }, fmt)).toBe('EUR4500');
    expect(factValue({ type: 'date', date: '2026-04-16' }, fmt)).toBe('D(2026-04-16)');
    expect(factValue({ type: 'text', text: 'Accepted' }, fmt)).toBe('Accepted');
  });

  it('says where each source puts a figure', () => {
    const of = (e: AccountantFactEvidence) => evidenceWords(e, fmt);
    expect(of({ source: 'xbrl', concept: 'bd-i:X', context: 'Msg' })).toEqual({
      kind: 'concept',
      concept: 'bd-i:X',
      context: 'Msg',
    });
    expect(of({ source: 'digipoort', element: 'kenmerk' })).toEqual({ kind: 'element', element: 'kenmerk' });
    expect(of({ source: 'ai', page: 2, quote: 'Totaal' })).toMatchObject({
      kind: 'quote',
      ai: true,
      quote: 'Totaal',
    });
    expect(of({ source: 'text', page: null, quote: 'Totaal' })).toMatchObject({
      kind: 'quote',
      ai: false,
      page: null,
    });
    expect(of({ source: 'owner' }).kind).toBe('owner');
  });
});

describe('files', () => {
  it('marks only what needs the owner in amber', () => {
    expect(readStateTone('read')).toBe('ok');
    expect(readStateTone('waits_for_ai')).toBe('warn');
    expect(readStateTone('refused')).toBe('warn');
    expect(readStateTone('reading')).toBe('off');
  });

  it('titles a filing by its main file, else its topic, with its period', () => {
    const group = { topic: 'vat' as const, ...undated, periodKey: '2026-Q2' };
    expect(groupTitle(group, { kind: 'vat_return' }, fmt)).toBe('fin.acd.kind.vat_return · P(2026-Q2)');
    expect(groupTitle({ ...group, periodKey: null }, null, fmt)).toBe('fin.acd.topicName.vat');
  });

  it('puts the first problem on a file’s line', () => {
    const line = fileLine(
      {
        kind: 'other',
        ...undated,
        problems: [
          { code: 'ambiguous_period', at: null },
          { code: 'too_many_facts', at: null },
        ],
      },
      fmt,
    );
    expect(line).toContain('fin.acd.problem.ambiguous_period');
    expect(line).not.toContain('too_many_facts');
  });
});
