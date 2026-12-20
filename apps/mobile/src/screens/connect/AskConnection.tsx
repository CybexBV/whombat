import { useConnectionChat } from '@whombat/client/react';
import { View } from 'react-native';
import { useBurrowBase } from '../../data/BurrowProvider';
import { startedChatRoute } from '../../data/chatRoom';
import { useI18n } from '../../i18n';
import { navigateTo, useAppNavigation } from '../../navigation/hooks';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { Button } from '../../ui/primitives';

export function AskConnection({ back, fromVault = false }: { back: string; fromVault?: boolean }) {
  const { rawLocale } = useI18n();
  const { slug, people } = useBurrowBase();
  const navigation = useAppNavigation();
  const theme = useTheme();
  const chat = useConnectionChat(
    slug,
    people.agent?.name,
    rawLocale,
    (started) => navigateTo(navigation, startedChatRoute(started, back)),
    fromVault,
  );
  return (
    <View style={{ gap: 8, paddingHorizontal: 16, paddingVertical: 8 }}>
      {!fromVault && (
        <View style={{ gap: 3 }}>
          <Text size={15} weight={600}>
            {chat.title}
          </Text>
          <Text size={13.5} color={theme.colors.mut}>
            {chat.hint}
          </Text>
        </View>
      )}
      <Button label={chat.label} variant="secondary" busy={chat.busy} onPress={chat.ask} wrap />
      {chat.error && (
        <Text size={13} color={theme.colors.bad} accessibilityLiveRegion="polite">
          {chat.error}
        </Text>
      )}
    </View>
  );
}
