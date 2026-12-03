import { describe, expect, it } from 'vitest';
import { dayBlockedReason, draftDayCanPost, otherCounterpartyForIban } from '../booking/facts';
import { isOwnAccountLine, type OwnBankAccount, otherOwnAccount, ownAccountIbansMap } from './own-accounts';

describe('own-account lines, posting bounds and counterparty IBAN helpers', () => {
  const checking: OwnBankAccount = {
    id: 'fba_checking',
    administrationId: 'fad_a',
    iban: 'NL01BANK0000000001',
    name: 'Checking',
    accountId: 'fac_1100',
    hasStatements: true,
  };
  const savings: OwnBankAccount = {
    id: 'fba_savings',
    administrationId: 'fad_a',
    iban: 'NL02BANK0000000002',
    name: 'Savings',
    accountId: 'fac_1110',
    hasStatements: false,
  };
  const byAdmin = new Map([['fad_a', [checking, savings]]]);

  it('identifies lines naming another of the business’s own bank accounts', () => {
    const transfer = {
      administrationId: 'fad_a',
      bankAccountId: 'fba_checking',
      counterpartyIban: 'NL02 BANK 0000 0000 02',
    };
    expect(otherOwnAccount(transfer, byAdmin)).toEqual(savings);
    expect(isOwnAccountLine(transfer, byAdmin)).toBe(true);
    expect(isOwnAccountLine(transfer, [checking, savings])).toBe(true);
    // Naming the line's own bank account is not "another" account.
    expect(
      otherOwnAccount(
        { administrationId: 'fad_a', bankAccountId: 'fba_checking', counterpartyIban: checking.iban },
        byAdmin,
      ),
    ).toBeNull();
    // Third-party IBAN or missing IBAN returns null.
    expect(
      isOwnAccountLine(
        { administrationId: 'fad_a', bankAccountId: 'fba_checking', counterpartyIban: 'NL91ABNA0417164300' },
        byAdmin,
      ),
    ).toBe(false);
    expect(ownAccountIbansMap(byAdmin, 'fad_a')).toEqual(
      new Map([
        ['fba_checking', checking.iban],
        ['fba_savings', savings.iban],
      ]),
    );
  });

  it('classifies dates before first day and in closed months', () => {
    const bounds = { startDate: '2027-01-01', closedMonths: new Set(['2027-01']) };
    expect(dayBlockedReason('2026-12-31', bounds)).toBe('before_start');
    expect(draftDayCanPost('2026-12-31', bounds)).toBe(false);
    expect(dayBlockedReason('2027-01-15', bounds)).toBe('closed_period');
    expect(draftDayCanPost('2027-01-15', bounds)).toBe(false);
    expect(dayBlockedReason('2027-02-01', bounds)).toBeNull();
    expect(draftDayCanPost('2027-02-01', bounds)).toBe(true);
  });

  it('checks whether an IBAN belongs only to another counterparty', () => {
    const holders = new Map([
      ['NL02RABO0111111111', [{ id: 'fcp_b', name: 'Supplier B' }]],
      [
        'NL02RABO0222222222',
        [
          { id: 'fcp_a', name: 'Supplier A' },
          { id: 'fcp_b', name: 'Supplier B' },
        ],
      ],
    ]);
    expect(otherCounterpartyForIban('NL02 RABO 0111 1111 11', 'fcp_a', holders)).toEqual({
      id: 'fcp_b',
      name: 'Supplier B',
    });
    expect(otherCounterpartyForIban('NL02RABO0222222222', 'fcp_a', holders)).toBeNull();
    expect(otherCounterpartyForIban('NL02RABO0111111111', 'fcp_b', holders)).toBeNull();
  });
});
