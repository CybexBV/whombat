import { describe, expect, it } from 'vitest';
import type { Db } from '../../db/client';
import { postedBalances, postedItems } from './posted';

/** A database that answers every query with `rows`: what Postgres gives for a sum, as text. */
function answering(rows: object[]): Db {
  const query: Record<string, unknown> = {};
  for (const step of ['select', 'from', 'innerJoin', 'where']) query[step] = () => query;
  // Both reads end with their grouping; the opening entries' own select is only a subquery inside them.
  query.groupBy = async () => rows;
  return query as unknown as Db;
}

const tooLarge = { extra: { details: { code: 'too_large' } } };
// One past the largest number that holds every cent exactly.
const past = '9007199254740993';

describe('what opening imports posted', () => {
  it('reads sums to the cent', async () => {
    const db = answering([{ code: '1100', itemRef: 'cp_x:A1', counterpartyId: 'cp_x', amount: '-1234567' }]);
    expect(await postedBalances(db, 'adm', '2027-01-01', null, { lo: null, hi: null })).toEqual(
      new Map([['1100', -1234567]]),
    );
    expect([...(await postedItems(db, 'adm', '2027-01-01', { lo: null, hi: null })).values()]).toEqual([
      { accountCode: '1100', itemRef: 'cp_x:A1', counterpartyId: 'cp_x', amount: -1234567 },
    ]);
  });

  it('refuses a sum past what a number holds to the cent, rather than round it', async () => {
    const db = answering([{ code: '1100', itemRef: 'cp_x:A1', counterpartyId: 'cp_x', amount: past }]);
    await expect(postedBalances(db, 'adm', '2027-01-01', null, { lo: null, hi: null })).rejects.toMatchObject(
      tooLarge,
    );
    await expect(postedItems(db, 'adm', '2027-01-01', { lo: null, hi: null })).rejects.toMatchObject(
      tooLarge,
    );
  });
});
