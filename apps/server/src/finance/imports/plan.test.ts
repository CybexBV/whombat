import { describe, expect, it } from 'vitest';
import { openingChunks } from './plan';

const balance = (accountCode: string) => ({ accountCode, name: null, amount: 100 });
const item = (ref: string) => ({
  accountCode: '1300',
  itemRef: ref,
  counterpartyId: 'fcp_1',
  invoiceNumber: ref,
  amount: 100,
});

/** Each chunk as its part, its range's end and the parts it says are still due after it. */
const shape = (chunks: ReturnType<typeof openingChunks>) =>
  chunks.map(({ work }) => {
    if (work.type !== 'opening') throw new Error('not an opening chunk');
    const part = work.balances && work.items ? 'both' : work.balances ? 'balances' : 'items';
    const last = (work.balances ?? work.items)?.hi === null;
    return [part, last ? 'last' : 'more', work.due];
  });

describe('an opening balance cut into chunks', () => {
  it('says in every chunk which parts are still due after it, a part not started yet included', () => {
    const chunks = openingChunks(
      '2026-01-01',
      ['0100', '1100', '1300'].map(balance),
      ['a', 'b', 'c'].map(item),
      2,
    );
    expect(shape(chunks)).toEqual([
      ['balances', 'more', ['balances', 'items']],
      ['balances', 'last', ['items']],
      ['items', 'more', ['items']],
      ['items', 'last', []],
    ]);
  });

  it('keeps the open items due after balances that fit one chunk', () => {
    const chunks = openingChunks('2026-01-01', [balance('0100')], ['a', 'b', 'c'].map(item), 2);
    expect(shape(chunks)).toEqual([
      ['balances', 'last', ['items']],
      ['items', 'more', ['items']],
      ['items', 'last', []],
    ]);
  });

  it('owes nothing after one chunk that holds both parts, or after a file of one part', () => {
    expect(shape(openingChunks('2026-01-01', [balance('0100')], [item('a')], 2))).toEqual([
      ['both', 'last', []],
    ]);
    expect(shape(openingChunks('2026-01-01', null, ['a', 'b', 'c'].map(item), 2))).toEqual([
      ['items', 'more', ['items']],
      ['items', 'last', []],
    ]);
  });
});
