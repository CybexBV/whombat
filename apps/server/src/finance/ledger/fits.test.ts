import { describe, expect, it } from 'vitest';
import { checkBankDraftItem } from './fits';

describe('checkBankDraftItem', () => {
  it('refuses any bank-line draft whose item is not in the journal for that business and side', () => {
    expect(checkBankDraftItem({ exists: false, open: 0 }, 1000, false)).toBe('item_not_in_books');
    expect(checkBankDraftItem({ exists: false, open: 0 }, 1000, true)).toBe('item_not_in_books');
    expect(checkBankDraftItem({ exists: false, open: 0 }, 0, true)).toBe('item_not_in_books');
  });

  it('refuses settling past open (including settled items at zero) for every draft', () => {
    expect(checkBankDraftItem({ exists: true, open: 0 }, 1000, false)).toBe('item_not_open');
    expect(checkBankDraftItem({ exists: true, open: 0 }, 1000, true)).toBe('item_not_open');
    expect(checkBankDraftItem({ exists: true, open: 500 }, 1000, false)).toBe('item_not_open');
    expect(checkBankDraftItem({ exists: true, open: 500 }, 1000, true)).toBe('item_not_open');
    expect(checkBankDraftItem({ exists: true, open: -500 }, -1000, false)).toBe('item_not_open');
    expect(checkBankDraftItem({ exists: true, open: -500 }, -1000, true)).toBe('item_not_open');
  });

  it('refuses settling in the opposite direction except for manual hand work', () => {
    // Open is negative (over-credited invoice), payment tries to settle positive -> refused unless manual hand work.
    expect(checkBankDraftItem({ exists: true, open: -500 }, 1000, false)).toBe('item_not_open');
    expect(checkBankDraftItem({ exists: true, open: -500 }, 1000, true)).toBeNull();
    // Open is positive, draft moves it away from zero (money back on open item) -> allowed ONLY for manual hand work.
    expect(checkBankDraftItem({ exists: true, open: 1000 }, -200, false)).toBe('item_not_open');
    expect(checkBankDraftItem({ exists: true, open: 1000 }, -200, true)).toBeNull();
  });

  it('allows partial and full settlement in the open direction', () => {
    expect(checkBankDraftItem({ exists: true, open: 1000 }, 400, false)).toBeNull();
    expect(checkBankDraftItem({ exists: true, open: 1000 }, 1000, false)).toBeNull();
    expect(checkBankDraftItem({ exists: true, open: -1000 }, -400, false)).toBeNull();
    expect(checkBankDraftItem({ exists: true, open: -1000 }, -1000, false)).toBeNull();
  });
});
