/**
 * A mailbox's test run as the dialog groups it (Whombat finance.md): the groups in the order the owner checks them,
 * only those with something, counts over the whole run, progress, and what each row is called and why. Facts, not
 * sentences.
 */
import { describe, expect, it } from 'vitest';
import { fixtureMailTrial } from '../../app/financeFixtureMailTrial';
import { trialDocuments, trialGroups, trialProgress, trialReasonKey, trialRowName } from './mailTrialModel';

const done = fixtureMailTrial('fmt_test', Date.UTC(2026, 11, 2));

describe('a mailbox’s test run in the dialog', () => {
  it('groups what comes in first, then what asks, then what Finance leaves out, only those with something', () => {
    const groups = trialGroups(done);
    expect(groups.map((g) => g.outcome)).toEqual(['in', 'ask', 'left_alone', 'known']);
    expect(groups.map((g) => g.count)).toEqual([4, 1, 3, 1]);
    expect(groups[0]?.items.every((i) => i.outcome === 'in')).toBe(true);
    expect(trialDocuments(done)).toBe(9);
  });

  it('counts a group past the documents listed', () => {
    const capped = { ...done, counts: { ...done.counts, leftAlone: 40 }, more: 37 };
    expect(trialGroups(capped).find((g) => g.outcome === 'left_alone')).toMatchObject({ count: 40 });
  });

  it('says how far it is, and that a run without mail is done', () => {
    expect(trialProgress({ ...done, status: 'reading', mails: 100, read: 25 })).toBe(0.25);
    expect(trialProgress({ ...done, status: 'reading', mails: null, read: 0 })).toBe(0);
    expect(trialProgress({ ...done, mails: 0, read: 0 })).toBe(1);
  });

  it('names a row by its supplier, else its sender, else its file, and says why only with a reason', () => {
    const [first] = done.items;
    if (!first) throw new Error('no item');
    expect(trialRowName(first)).toBe('Hostwerk B.V.');
    expect(trialRowName({ ...first, party: null })).toBe('billing@example.com');
    expect(trialRowName({ ...first, party: null, sender: null })).toBe('invoice-1142.pdf');
    expect(trialReasonKey(first)).toBeNull();
    expect(trialReasonKey({ ...first, outcome: 'left_alone', reason: 'private' })).toBe(
      'fin.trial.why.private',
    );
  });
});
