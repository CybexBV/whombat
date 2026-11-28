/**
 * “More options” at the bottom of a Settings page: the expert things of that
 * page's topic, folded until asked for, so the page shows the everyday ones first and nothing lives on an Advanced page.
 */
import { settingsListWords } from '@whombat/client';
import type { ReactNode } from 'react';
import { View } from 'react-native';
import { useI18n } from '../i18n';
import { MoreFold } from '../ui/fold';

export function MoreOptions({ children }: { children: ReactNode }) {
  const { rawLocale } = useI18n();
  return (
    <MoreFold label={settingsListWords(rawLocale).more} inset={6} flush>
      <View style={{ gap: 14, paddingTop: 4 }}>{children}</View>
    </MoreFold>
  );
}
