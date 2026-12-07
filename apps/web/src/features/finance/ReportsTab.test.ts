import { describe, expect, it } from 'vitest';
import { listRange, trialRange } from './ReportsTab';

describe('the trial balance’s days', () => {
  it('keeps a choice inside one fiscal year, as the server asks', () => {
    // A calendar year.
    expect(trialRange('2027', 1)).toEqual({ from: '2027-01-01', to: '2027-12-31' });
    expect(trialRange('2027-Q2', 1)).toEqual({ from: '2027-04-01', to: '2027-06-30' });
    // A year from July: the year choice is that fiscal year, and a quarter starts with it.
    expect(trialRange('2027', 7)).toEqual({ from: '2027-07-01', to: '2028-06-30' });
    expect(trialRange('2027-Q3', 7)).toEqual({ from: '2027-07-01', to: '2027-09-30' });
    // A year from February: the first quarter would cross its start, so it begins there.
    expect(trialRange('2027-Q1', 2)).toEqual({ from: '2027-02-01', to: '2027-03-31' });
    expect(trialRange('2027-01', 2)).toEqual({ from: '2027-01-01', to: '2027-01-31' });
  });

  it('ends a choice that is still going today, and leaves a past or future one whole', () => {
    expect(trialRange('2027', 1, '2027-04-14')).toEqual({ from: '2027-01-01', to: '2027-04-14' });
    expect(trialRange('2027-Q2', 1, '2027-04-14')).toEqual({ from: '2027-04-01', to: '2027-04-14' });
    expect(trialRange('2027-Q1', 1, '2027-04-14')).toEqual({ from: '2027-01-01', to: '2027-03-31' });
    expect(trialRange('2027-Q3', 1, '2027-04-14')).toEqual({ from: '2027-07-01', to: '2027-09-30' });
  });
});

describe('the accountant’s list’s days', () => {
  it('reads a year as the fiscal year, unless it is a yearly VAT return’s', () => {
    expect(listRange('2026', 5)).toEqual({ from: '2026-05-01', to: '2027-04-30' });
    expect(listRange('2026', 5, undefined, true)).toEqual({ from: '2026-01-01', to: '2026-12-31' });
    expect(listRange('2026', 5, '2026-11-16', true)).toEqual({ from: '2026-01-01', to: '2026-11-16' });
    // A quarter keeps its own days either way.
    expect(listRange('2026-Q2', 5)).toEqual({ from: '2026-04-01', to: '2026-06-30' });
  });
});
