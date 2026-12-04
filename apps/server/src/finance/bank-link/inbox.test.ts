/** The bank link's Inbox item: per business, the most pressing reason, since when it needs the owner. */
import type { FinanceBankLink } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { bankLinkGroups } from './inbox';

const account = (o: Partial<FinanceBankLink['accounts'][number]>): FinanceBankLink['accounts'][number] => ({
  iban: 'NL91ABNA0417164300',
  name: 'Zakelijke rekening',
  subtype: 'checking',
  bankAccountId: 'fbk_one',
  administrationId: 'fad_one',
  status: 'current',
  behind: null,
  behindSince: null,
  consentEndsAt: null,
  consent: 'ok',
  through: '2026-11-25',
  from: null,
  fetchedAt: '2026-11-30T07:31:00.000Z',
  ...o,
});

const link = (accounts: FinanceBankLink['accounts']): FinanceBankLink => ({
  id: 'fbl_one',
  provider: 'ponto',
  clientIdEnd: 'ab12',
  createdAt: '2026-11-01T09:00:00.000Z',
  lastReadAt: '2026-11-30T09:00:00.000Z',
  nextReadAt: null,
  problem: null,
  problemSince: null,
  accounts,
  lastStored: null,
});

describe('the bank link in the Inbox', () => {
  it('says an ended consent needs the owner since the first of its accounts ended', () => {
    const now = new Date('2026-11-30T12:00:00.000Z');
    const [group] = bankLinkGroups(
      [
        link([
          account({ consent: 'ended', consentEndsAt: '2026-11-28T09:00:00.000Z' }),
          account({
            iban: 'NL02RABO0123456789',
            bankAccountId: 'fbk_two',
            consent: 'ended',
            consentEndsAt: '2026-11-20T09:00:00.000Z',
          }),
        ]),
      ],
      new Map([['fad_one', 'Holding']]),
      now,
    );
    expect(group).toMatchObject({ reason: 'ended', adminId: 'fad_one' });
    expect(group?.since.toISOString()).toBe('2026-11-20T09:00:00.000Z');
  });
});
