/**
 * The language of a home's pages on the phone (docs/decisions/multi-box.md): a home keeps no language of the person's,
 * so the phone does, in the per-place language store it keeps for each Whombat, under a place of its own. Until the
 * person picks one, the pages speak the language around them (the Whombat's, or the phone's).
 */

import { I18nProvider } from '@whombat/client/i18n/react';
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { useI18n } from '../i18n';
import { readBoxLocale, saveBoxLocale } from '../i18n/locale';
import type { KeyValueStore } from '../lib/kv';

const HOME_PAGES = 'home-pages';

/** The phone's secure store, loaded only when the pages ask (the tests have none). */
function store(): KeyValueStore {
  return (require('../lib/storage') as typeof import('../lib/storage')).secureStore;
}

export interface HomeLanguage {
  locale: string;
  set(tag: string): void;
}

const HomeLanguageContext = createContext<HomeLanguage | null>(null);

export function HomeLanguageProvider({ children }: { children: ReactNode }) {
  const { rawLocale } = useI18n();
  const [chosen, setChosen] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    void readBoxLocale(store(), HOME_PAGES)
      .then((tag) => {
        if (live && tag) setChosen(tag);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);
  const set = useCallback((tag: string) => {
    setChosen(tag);
    void saveBoxLocale(store(), HOME_PAGES, tag);
  }, []);
  const locale = chosen ?? rawLocale;
  const value = useMemo(() => ({ locale, set }), [locale, set]);
  return (
    <HomeLanguageContext.Provider value={value}>
      <I18nProvider locale={locale}>{children}</I18nProvider>
    </HomeLanguageContext.Provider>
  );
}

/** The home pages' language and the way to change it; null outside them. */
export function useHomeLanguage(): HomeLanguage | null {
  return useContext(HomeLanguageContext);
}
