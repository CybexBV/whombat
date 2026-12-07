/**
 * Accounts on the owner's screens (Whombat finance.md, “Plain words”): a category by its plain name, never its number
 * unless this browser shows numbers, a role's plain name for an account that plays one, and the switch kept per
 * browser, also when the browser keeps nothing.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EN_FINANCE } from '../../i18n/en-finance';
import { NL_FINANCE } from '../../i18n/nl-finance';
import {
  ACCOUNT_NUMBERS_STORAGE_KEY,
  accountLabel,
  accountNumbersShown,
  PLAIN_STANDARD_CODES,
  plainAccountKey,
  setAccountNumbersShown,
} from './accountNames';

const en = (key: string) => (EN_FINANCE as Record<string, unknown>)[key] as string;

afterEach(() => {
  setAccountNumbersShown(false);
  vi.restoreAllMocks();
});

describe('an account’s name on the owner’s screens', () => {
  it('says a standard account in plain words, without its number', () => {
    expect(accountLabel({ code: '4210', name: 'Telefoon en internet' }, false, en)).toBe(
      'Phone and internet',
    );
    expect(accountLabel({ code: '1990', name: 'Vraagposten' }, false, en)).toBe(
      'To sort out with your accountant',
    );
  });

  it('keeps a name the owner or the accountant gave, and a code that isn’t the standard one’s', () => {
    expect(accountLabel({ code: '4210', name: 'Mobiel abonnement' }, false, en)).toBe('Mobiel abonnement');
    expect(accountLabel({ code: '4400', name: 'Telephone and internet' }, false, en)).toBe(
      'Telephone and internet',
    );
  });

  it('names an account by its role, whatever it is called, but keeps a bank’s or a current account’s own name', () => {
    expect(plainAccountKey({ code: '1600', name: 'Crediteuren NL', role: 'payables' })).toBe(
      'fin.cat.role.payables',
    );
    expect(plainAccountKey({ code: '1100', name: 'ING zakelijk', role: 'bank' })).toBeNull();
    expect(
      plainAccountKey({ code: '1800', name: 'Current account Example Trading', role: 'current_account' }),
    ).toBeNull();
    expect(plainAccountKey({ code: '0700', name: 'Rekening-courant directie' })).toBe(
      'fin.cat.role.current_account',
    );
  });

  it('shows the code and the chart’s own name when this browser shows numbers', () => {
    expect(accountLabel({ code: '4210', name: 'Telefoon en internet' }, true, en)).toBe(
      '4210 Telefoon en internet',
    );
  });

  it('has a plain name in English and Dutch for every standard account', () => {
    const keys = [
      ...PLAIN_STANDARD_CODES.map((code) => `fin.cat.${code}`),
      ...['payables', 'receivables', 'suspense', 'vat_receivable', 'current_account'].map(
        (r) => `fin.cat.role.${r}`,
      ),
    ];
    for (const key of keys) {
      expect(key in EN_FINANCE, key).toBe(true);
      expect(key in NL_FINANCE, key).toBe(true);
    }
  });
});

describe('Show account numbers', () => {
  it('is off until turned on, and is kept in this browser', () => {
    window.localStorage.removeItem(ACCOUNT_NUMBERS_STORAGE_KEY);
    expect(accountNumbersShown()).toBe(false);
    setAccountNumbersShown(true);
    expect(accountNumbersShown()).toBe(true);
    expect(window.localStorage.getItem(ACCOUNT_NUMBERS_STORAGE_KEY)).toBe('1');
    setAccountNumbersShown(false);
    expect(window.localStorage.getItem(ACCOUNT_NUMBERS_STORAGE_KEY)).toBeNull();
  });

  it('still switches for this visit when the browser keeps nothing', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    expect(() => setAccountNumbersShown(true)).not.toThrow();
    expect(accountNumbersShown()).toBe(true);
  });
});
