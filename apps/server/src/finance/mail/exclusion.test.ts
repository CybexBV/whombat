/**
 * Which inbox mail Looks ahead leaves to Finance: all of a Finance label or folder; with the inbox or all received mail
 * as a source, what Finance's record of each message says (no invoice, or every document put aside: Looks ahead's;
 * stored, waiting, lost or not
 * taken: Finance's; not read yet: held back, unless it came before the source's day).
 */
import { describe, expect, it } from 'vitest';
import { type FinanceMailExclusion, type FinanceMailRecords, takenByFinance } from './exclusion';

const DAY_MS = Date.parse('2027-01-10T00:00:00Z');

const narrow: FinanceMailExclusion = {
  folders: new Map([['con_1', new Set(['label_2', 'invoices'])]]),
  broad: new Map(),
};

const broad: FinanceMailExclusion = {
  folders: new Map(),
  broad: new Map([['con_1', [{ id: 'fml_inbox', fromMs: DAY_MS }]]]),
};

const records: FinanceMailRecords = new Map([
  [
    'fml_inbox',
    new Map([
      ['m-plain', 'no_documents'],
      ['m-aside', 'set_aside'],
      ['m-stored', 'stored'],
      ['m-retry', 'retry'],
      ['m-gone', 'gone'],
      ['m-skipped', 'skipped'],
    ] as const),
  ],
]);

const mail = (id: string, date = '2027-01-12T09:00:00.000Z', labels = ['INBOX']) => ({ id, labels, date });

describe('mail Finance takes from Looks ahead', () => {
  it('is all mail in a Finance label or folder', () => {
    const none: FinanceMailRecords = new Map();
    expect(takenByFinance(narrow, none, 'con_1', mail('m1', undefined, ['INBOX', 'Invoices']))).toBe(true);
    expect(takenByFinance(narrow, none, 'con_1', mail('m2'))).toBe(false);
    expect(takenByFinance(narrow, none, 'con_2', mail('m3', undefined, ['Invoices']))).toBe(false);
  });

  it('gives Looks ahead inbox mail Finance found no invoice in, or put every document of aside', () => {
    expect(takenByFinance(broad, records, 'con_1', mail('m-plain'))).toBe(false);
    expect(takenByFinance(broad, records, 'con_1', mail('m-aside'))).toBe(false);
  });

  it('keeps inbox mail Finance stored, will try again, lost or couldn’t take', () => {
    for (const id of ['m-stored', 'm-retry', 'm-gone', 'm-skipped'])
      expect(takenByFinance(broad, records, 'con_1', mail(id)), id).toBe(true);
  });

  it('holds back inbox mail Finance hasn’t read yet from the source’s day on', () => {
    expect(takenByFinance(broad, records, 'con_1', mail('m-new'))).toBe(true);
    expect(takenByFinance(broad, records, 'con_1', mail('m-odd', 'not a date'))).toBe(true);
  });

  it('gives Looks ahead inbox mail from before the source’s day, which Finance never reads', () => {
    expect(takenByFinance(broad, records, 'con_1', mail('m-old', '2027-01-09T09:00:00.000Z'))).toBe(false);
    expect(takenByFinance(broad, records, 'con_1', mail('m-stored', '2027-01-09T09:00:00.000Z'))).toBe(true);
  });

  it('leaves other mailboxes alone', () => {
    expect(takenByFinance(broad, records, 'con_2', mail('m-new'))).toBe(false);
  });
});
