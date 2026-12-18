/**
 * Under a reply that suggests a change to a home, in Whombat: where the person reviews it.
 * Kept apart from `HomeAsk` (`homeBoxApp/HomeQuestion.tsx`) so Whombat's thread screen loads no Home handoff sheet or
 * Home box scope.
 */
import { type HomeThread, homeSuggestionNote } from '@whombat/client/home-box-app';
import type { ApplianceSession } from '@whombat/client/session';
import { useI18n } from '../i18n';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';

export function HomeSuggestion({ thread }: { thread: HomeThread; session?: ApplianceSession }) {
  const { rawLocale } = useI18n();
  const theme = useTheme();
  const note = homeSuggestionNote(thread, rawLocale);
  return note ? (
    <Text size={14} color={theme.colors.mut}>
      {note}
    </Text>
  ) : null;
}
