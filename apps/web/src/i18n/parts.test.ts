import { describe, expect, it } from 'vitest';
import { EN_FINANCE } from './en-finance';
import { EN_SERVERS } from './en-servers';
import { englishWords, partOfKey, withCatalogParts } from './parts';
import { type WebMessageKey, webTranslator } from './provider';

describe('the words in parts', () => {
  it('finds a key’s part by its prefix', () => {
    expect(partOfKey('fin.place')).toBe('finance');
    expect(partOfKey('srv.console')).toBe('servers');
    expect(partOfKey('settings.language.title')).toBeNull();
  });

  it('has every part in tests', () => {
    const words = englishWords();
    for (const key of [...Object.keys(EN_FINANCE), ...Object.keys(EN_SERVERS)])
      expect(words).toHaveProperty([key]);
    expect(webTranslator('en-GB').t('srv.console')).toBe(EN_SERVERS['srv.console']);
  });

  it('brings a screen with its words', async () => {
    const load = withCatalogParts(['finance', 'servers'], async () => ({ Screen: 'screen' }));
    await expect(load()).resolves.toEqual({ Screen: 'screen' });
  });

  it('reads a key no part has as empty instead of failing', () => {
    expect(webTranslator('en-GB').t('srv.noSuchWord' as WebMessageKey)).toBe('');
    expect(webTranslator('nl-NL').tp('nothing.here' as WebMessageKey, 2)).toBe('');
  });
});
