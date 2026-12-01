import { describe, expect, it } from 'vitest';
import { type ComparedFigures, comparisonView } from './comparison';

const figures = (ours: number, theirs: number | null): ComparedFigures => ({
  rows: [{ scope: 'account', key: '1100', name: 'Bank', ours, theirs }],
  hasReference: { balances: true, vat: false },
  waiting: null,
});

describe('the comparison’s difference', () => {
  it('is ours less the accountant’s, to the cent', () => {
    expect(comparisonView('fad_holding', '2027-Q1', figures(1210, 1000), []).rows[0]).toMatchObject({
      difference: 210,
      status: 'open',
    });
  });

  it('is refused as too large past what a number holds to the cent', () => {
    expect(() => comparisonView('fad_holding', '2027-Q1', figures(Number.MAX_SAFE_INTEGER, -1), [])).toThrow(
      expect.objectContaining({ extra: expect.objectContaining({ details: { code: 'too_large' } }) }),
    );
  });
});
