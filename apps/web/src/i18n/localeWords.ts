/**
 * Locale helper hooks shared across Whombat Work and Whombat Home screens without pulling
 * the root `@whombat/client` or `@whombat/client/hosts` barrels.
 */
import { clientTranslator } from '@whombat/client/i18n';
import { useMemo } from 'react';
import { useWebI18n } from './provider';

/** Any `…Words(locale)` of the shared packages in the page's language, built again only when it changes. */
export function useLocaleWords<T>(make: (tag?: string) => T): T {
  const { tag } = useWebI18n();
  // biome-ignore lint/correctness/useExhaustiveDependencies: each caller passes a module-level function.
  return useMemo(() => make(tag), [tag]);
}

/** The theme's three choices, matching `@whombat/client`'s `THEME_CHOICES`. */
export const THEME_CHOICES = ['light', 'dark', 'system'] as const;
export type ThemeChoice = (typeof THEME_CHOICES)[number];

export function themeWords(locale?: string | null) {
  const tr = clientTranslator(locale);
  return {
    title: tr.t('settings.theme.title'),
    choices: {
      light: tr.t('settings.theme.light'),
      dark: tr.t('settings.theme.dark'),
      system: tr.t('settings.theme.system'),
    } satisfies Record<ThemeChoice, string>,
  };
}

export const useThemeWords = () => useLocaleWords(themeWords);
