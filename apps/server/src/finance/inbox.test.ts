import { FINANCE_MINOR, FINANCE_TODO_MINOR } from '@whombat/protocol/session';
import { describe, expect, it } from 'vitest';
import { financeInboxItem, financeTodoHref, readsFinance, readsTodo } from './inbox';

const since = new Date('2026-12-01T09:00:00Z');

describe('Finance in the Inbox', () => {
  it('makes one item per business and reason with one way forward', () => {
    const item = financeInboxItem(
      { adminId: 'fad_holding00001', business: 'Holding', reason: 'amounts_mismatch', count: 3, since },
      'en',
    );
    expect(item).toMatchObject({
      id: 'finance:fad_holding00001:amounts_mismatch',
      ref: { kind: 'finance', id: 'fad_holding00001:amounts_mismatch' },
      kind: 'alert',
      at: since.toISOString(),
      href: '/finance/todo?admin=fad_holding00001&reason=amounts_mismatch',
    });
    expect(item.title).toContain('3');
    expect(item.body).toContain('Holding');
    expect(item.actions).toEqual([expect.objectContaining({ id: 'open', kind: 'open', href: item.href })]);
  });

  it('groups what has no business yet under staging, in both languages', () => {
    const group = {
      adminId: null,
      business: null,
      reason: 'choose_administration' as const,
      count: 1,
      since,
    };
    const en = financeInboxItem(group, 'en');
    const nl = financeInboxItem(group, 'nl');
    expect(en.href).toBe(financeTodoHref(null, 'choose_administration'));
    expect(en.href).toContain('admin=staging');
    expect(en.title).not.toBe(nl.title);
    expect(en.body).not.toBe(nl.body);
    expect(en.title).toContain('1');
  });

  it('has words for every reason a question can have', () => {
    for (const reason of [
      'choose_administration',
      'unreadable',
      'amounts_mismatch',
      'possible_duplicate',
      'unknown_vat',
      'check_fields',
      'paid_by_other',
    ] as const) {
      for (const locale of ['en', 'nl']) {
        const item = financeInboxItem({ adminId: null, business: null, reason, count: 2, since }, locale);
        expect(item.title, `${reason} ${locale}`).not.toContain('finance.inbox');
        expect(item.title).toContain('2');
      }
    }
  });

  it('knows which apps have Finance’s pages', () => {
    expect(readsFinance(undefined)).toBe(true);
    expect(readsFinance(FINANCE_MINOR)).toBe(true);
    expect(readsFinance(FINANCE_MINOR - 1)).toBe(false);
    expect(readsTodo(undefined)).toBe(true);
    expect(readsTodo(FINANCE_TODO_MINOR)).toBe(true);
    expect(readsTodo(FINANCE_TODO_MINOR - 1)).toBe(false);
  });
});
