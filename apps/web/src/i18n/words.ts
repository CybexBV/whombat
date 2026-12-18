/**
 * The shared words of `@whombat/core` and `@whombat/client` in the page's language, for components: each hook is the
 * package's own `…Words(locale)` / `…Text(locale)`, kept until the language changes.
 */
import { agentWords, needsYouWords, overviewWords, settingsHomeText, usageText } from '@whombat/client';
import { agentUpdateWords } from '@whombat/client/hosts';
import { connectAiText } from '@whombat/client/managed';
import { useMemo } from 'react';
import { useLocaleWords, useThemeWords } from './localeWords';
import { useWebI18n } from './provider';

export { useLocaleWords, useThemeWords };

export const useNeedsYouWords = () => useLocaleWords(needsYouWords);
export const useOverviewWords = () => useLocaleWords(overviewWords);
export const useSettingsHomeText = () => useLocaleWords(settingsHomeText);
export const useUsageText = () => useLocaleWords(usageText);
export const useConnectAiText = () => useLocaleWords(connectAiText);
export const useAgentUpdateWords = () => useLocaleWords(agentUpdateWords);

/** The assistant's name forms (`Name`, `name`, `NAME`) with the fallback name in the page's language. */
export function useAgentWords(name: string | null | undefined) {
  const { tag } = useWebI18n();
  return useMemo(() => agentWords(name, tag), [name, tag]);
}
