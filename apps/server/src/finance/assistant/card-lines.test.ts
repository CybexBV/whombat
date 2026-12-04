import { describe, expect, it } from 'vitest';
import { EN, NL, type ServerMessageKey, tServer } from '../../i18n/catalog';
import { cardFactsDigest, cardLines, type FinanceAskContext } from '../module';
import { accountValue, askAddAdministration, shortName } from './cards';

describe('a Finance card’s lines', () => {
  it('goes on over the next line between words, never cutting what a line says', () => {
    const words = Array.from({ length: 120 }, (_, i) => `woord${i}`).join(' ');
    const lines = cardLines(`Uitleg: ${words}`);
    expect(lines.length).toBeGreaterThan(1);
    expect(lines.every((l) => l.length <= 280)).toBe(true);
    expect(lines.join(' ')).toBe(`Uitleg: ${words}`);
    // A word longer than a line is broken, and a character of two halves stays whole.
    const long = `${'x'.repeat(279)}😀${'y'.repeat(10)}`;
    const broken = cardLines(long);
    expect(broken.every((l) => l.length <= 280 && !/^[\udc00-\udfff]/.test(l))).toBe(true);
    expect(broken.join('')).toBe(long);
    expect(cardLines('  kort  ')).toEqual(['kort']);
  });

  it('shortens a name only inside its own line', () => {
    expect(shortName('Kantoor')).toBe('Kantoor');
    const name = 'Kantoorkosten '.repeat(10);
    expect(shortName(name).length).toBeLessThanOrEqual(60);
    expect(shortName(name).endsWith('…')).toBe(true);
  });

  it('binds a yes to the whole facts, in any order of their fields', () => {
    const facts = { accounts: [{ code: '4500', name: 'Reclame', defaultVatCode: 'nl_high' }], version: 3 };
    const same = { version: 3, accounts: [{ defaultVatCode: 'nl_high', name: 'Reclame', code: '4500' }] };
    expect(cardFactsDigest({ act: 'upsert_accounts', facts })).toBe(
      cardFactsDigest({ act: 'upsert_accounts', facts: same }),
    );
    const changed = { ...facts, accounts: [{ ...facts.accounts[0], defaultVatCode: 'nl_low' }] };
    expect(cardFactsDigest({ act: 'upsert_accounts', facts: changed })).not.toBe(
      cardFactsDigest({ act: 'upsert_accounts', facts }),
    );
    expect(cardFactsDigest({ act: 'post', facts })).not.toBe(
      cardFactsDigest({ act: 'upsert_accounts', facts }),
    );
  });

  it('hashes an add_administration card without chart the same as with nl_small_business for rollback', async () => {
    const ask = { locale: 'en-GB', agent: 'Whombat' } as FinanceAskContext;
    const base = {
      name: 'Studio Dusty',
      legalName: 'Studio Dusty',
      legalForm: 'Eenmanszaak',
      formKind: 'eenmanszaak' as const,
      country: 'NL',
      baseCurrency: 'EUR',
      fiscalYearStartMonth: 1,
      startDate: '2026-01-01',
      vatPeriod: 'quarter',
      vatFiling: 'returns',
      officialFiler: 'accountant',
    };
    const withoutChart = await askAddAdministration(base, ask);
    const withBvChart = await askAddAdministration({ ...base, chart: 'nl_small_business' }, ask);
    const withEmpty = await askAddAdministration({ ...base, chart: 'empty' }, ask);
    if (!withoutChart || !withBvChart || !withEmpty) throw new Error('expected FinanceCard');
    expect(cardFactsDigest(withoutChart)).toBe(cardFactsDigest(withBvChart));
    expect(cardFactsDigest(withoutChart)).not.toBe(cardFactsDigest(withEmpty));
  });
  it('falls back cleanly for an account role this runtime doesn’t know', () => {
    for (const locale of ['en-GB', 'nl-NL'] as const) {
      const t = (key: ServerMessageKey, vars?: Record<string, string | number>) => tServer(locale, key, vars);
      expect(accountValue('role', 'private_withdrawals', t)).toBe(t('finance.card.role.private_withdrawals'));
      expect(accountValue('role', 'private_deposits', t)).toBe(t('finance.card.role.private_deposits'));
      expect(accountValue('role', 'future_role', t)).toBe(t('finance.card.role.other'));
      expect(accountValue('role', null, t)).toBe(t('finance.card.role.none'));
      expect(accountValue('role', 'bank', t)).toBe(t('finance.card.role.bank'));
      expect(accountValue('role', 'transit', t)).toBe(t('finance.card.role.transit'));
    }
  });
});

describe('a Finance card’s question', () => {
  it('is a fixed sentence in both languages, never one a name, month or amount is put in', () => {
    const keys = Object.keys(EN).filter((k) => /^finance\.card\.[^.]+\.question$/.test(k));
    // One for every act a card asks: booking, documents, bank lines, differences and settings.
    expect(keys.length).toBeGreaterThanOrEqual(20);
    for (const key of keys) {
      for (const words of [EN[key as keyof typeof EN], NL[key as keyof typeof NL]]) {
        expect(typeof words, key).toBe('string');
        expect(String(words), key).not.toMatch(/[{}]/);
        expect(String(words).endsWith('?'), key).toBe(true);
      }
    }
  });
});
