/** Whombat can open Home, but never holds a Home session or transfers a suggestion to the other app. */
import { type HomeThread, homeQuestionWords, homeSuggestionNote } from '@whombat/client/home-box-app';
import { useHomeConnectorCard } from '@whombat/client/home-box-app/react';
import { View } from 'react-native';
import { useI18n } from '../i18n';
import { openHomeProduct } from '../managed/homeProductLink';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { Button } from './primitives';

export function HomeSuggestion({ thread }: { thread: HomeThread }) {
  const { rawLocale } = useI18n();
  const theme = useTheme();
  const answer = useHomeConnectorCard(thread, undefined, rawLocale);
  const request = thread.root.card?.kind === 'pill' && thread.root.card.homeConnectorRequest;
  const w = homeQuestionWords(rawLocale).connector;
  const connector =
    answer ?? (request && !thread.root.deletedAt && { title: request.family, note: w.manual, open: w.open });
  if (connector)
    return (
      <View
        style={{
          gap: 10,
          padding: 16,
          borderRadius: theme.radii.card,
          borderWidth: 1,
          borderColor: theme.colors.line,
          backgroundColor: theme.colors.sf,
        }}
      >
        <Text size={16} weight={600}>
          {connector.title}
        </Text>
        <Text size={14} lh={1.45} color={theme.colors.mut}>
          {connector.note}
        </Text>
        <Button label={connector.open} onPress={() => openHomeProduct()} variant="secondary" wrap />
      </View>
    );
  const note = homeSuggestionNote(thread, rawLocale);
  return note ? (
    <Text size={14} color={theme.colors.mut}>
      {note}
    </Text>
  ) : null;
}
