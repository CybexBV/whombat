/**
 * Where a Finance link opens on the phone: To do's links open the phone's questions while the phone shows Finance,
 * every other Finance page the web.
 */
import { afterEach, describe, expect, it } from 'vitest';
import {
  financeAppUrl,
  financeQuestionsOf,
  phoneFinanceUrl,
  reviewWebPath,
  setPhoneFinance,
} from './financeLinks';

afterEach(() => setPhoneFinance(false));

describe('Finance links on the phone', () => {
  it('reads what an Inbox item asks for: the business, the reason, payments only', () => {
    expect(financeQuestionsOf('/finance/todo?admin=fad_demoholding&reason=choose_administration')).toEqual({
      admin: 'fad_demoholding',
      reason: 'choose_administration',
    });
    expect(financeQuestionsOf('/finance/questions?admin=staging')).toEqual({ admin: 'staging' });
    expect(financeQuestionsOf('/finance/todo?only=bank')).toEqual({ only: 'bank' });
    expect(financeQuestionsOf('/finance/todo')).toEqual({});
    // An old-form path's Whombat is the open one's.
    expect(financeQuestionsOf('/burrow-hq/finance/todo?admin=staging')).toEqual({ admin: 'staging' });
  });

  it('keeps the business and return together, including on the way into the app', () => {
    const path = '/finance/todo?admin=fad_demoholding&needs=2026-Q1';
    expect(financeQuestionsOf(path)).toEqual({ admin: 'fad_demoholding', needs: '2026-Q1' });
    expect(financeAppUrl(path)).toContain('needs=2026-Q1');
    const doc = reviewWebPath('/finance/documents/fds_bill?payment=fbn_bill', 'fad_demoholding', '2026-Q1');
    expect(doc).toContain('/finance/documents/fds_bill?');
    expect(doc).toContain('payment=fbn_bill');
    expect(doc).toContain('admin=fad_demoholding');
    expect(doc).toContain('needs=2026-Q1');
    expect(financeQuestionsOf('/finance/todo?needs=2026-Q1')).toBeNull();
    expect(financeQuestionsOf('/finance/todo?admin=fad_demoholding&needs=2026-Q9')).toBeNull();
  });

  it('leaves out what it can’t trust, and keeps the rest of Finance on the web', () => {
    expect(financeQuestionsOf('/finance/todo?admin=../settings&reason=nonsense')).toEqual({});
    expect(financeQuestionsOf('/finance/todo?only=overdue')).toBeNull();
    expect(financeQuestionsOf('/finance/todo?only=deadlines')).toBeNull();
    expect(financeQuestionsOf('/finance')).toBeNull();
    expect(financeQuestionsOf('/finance/bank')).toBeNull();
    expect(financeQuestionsOf('/finance/dossiers/fds_1')).toBeNull();
    expect(financeQuestionsOf('/inbox')).toBeNull();
  });

  it('opens the phone’s questions only while the phone shows Finance', () => {
    const href = '/finance/todo?admin=staging&reason=choose_administration';
    expect(financeAppUrl(href)).toBe(
      'whombat://finance/questions?admin=staging&reason=choose_administration',
    );
    expect(financeAppUrl('/finance/todo')).toBe('whombat://finance/questions');
    expect(phoneFinanceUrl(href)).toBeNull();
    setPhoneFinance(true);
    expect(phoneFinanceUrl(href)).toBe(financeAppUrl(href));
    expect(phoneFinanceUrl('/finance/bank')).toBeNull();
  });
});
