import { describe, expect, it } from 'vitest';
import { type StatementRow, toFinanceBankStatement } from './views';

const row = (over: Partial<StatementRow>): StatementRow =>
  ({
    id: 'fbs_test',
    burrowId: 'burrow-hq',
    adminId: 'fad_test',
    bankAccountId: 'fba_test',
    documentId: 'fdc_test',
    statementRef: 'statement 1',
    fromDate: '2027-03-01',
    toDate: '2027-03-31',
    openingBalance: 0,
    closingBalance: 0,
    currency: 'EUR',
    linesInFile: 0,
    linesTotal: 0,
    createdAt: new Date(),
    ...over,
  }) as StatementRow;

describe('a statement as the apps see it', () => {
  it('says how far it starts from the closing before it, to the cent or not at all', () => {
    const before = { toDate: '2027-02-28', closingBalance: 100000 };
    expect(toFinanceBankStatement(row({ openingBalance: 100250 }), { count: 0, sum: 0 }, before).gap).toEqual(
      {
        amount: 250,
        after: '2027-02-28',
      },
    );
    // A gap past what a number holds is refused rather than shown rounded.
    const far = { toDate: '2027-02-28', closingBalance: -Number.MAX_SAFE_INTEGER };
    expect(() =>
      toFinanceBankStatement(row({ openingBalance: Number.MAX_SAFE_INTEGER }), { count: 0, sum: 0 }, far),
    ).toThrow(/past what Whombat counts/);
  });
});
