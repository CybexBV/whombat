/**
 * How the phone reaches the open Home box, in one line at the top of its pages (docs/decisions/home.md): connecting,
 * through which of the person's Whombats or on the home network, can't reach it (trying again), or why the Home box
 * turned the person away, with Try again where it helps. Said to a screen reader when it changes.
 */
import { homeBoxAppWords } from '@whombat/client/home-box-app';
import { View } from 'react-native';
import { useI18n } from '../i18n';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { Button } from '../ui/primitives';
import type { HomeBoxHere } from './here';

export function HomeConnectionLine({ here }: { here: Pick<HomeBoxHere, 'view' | 'connection'> }) {
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const w = homeBoxAppWords(rawLocale).session;
  const { view } = here;
  if (!view.line) return null;
  const dot =
    view.tone === 'ok'
      ? theme.colors.ok
      : view.tone === 'wait'
        ? theme.colors.mut
        : view.tone === 'warn'
          ? theme.colors.warn
          : theme.colors.bad;
  return (
    <View style={{ gap: 8 }}>
      <View
        accessible
        accessibilityLiveRegion="polite"
        accessibilityLabel={view.line}
        style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}
      >
        <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: dot }} />
        <Text
          size={13.5}
          lh={1.4}
          color={view.tone === 'ok' ? theme.colors.mut : theme.colors.ink2}
          style={{ flex: 1 }}
        >
          {view.line}
        </Text>
      </View>
      {view.detail ? (
        <Text size={13.5} lh={1.4} color={theme.colors.mut}>
          {view.detail}
        </Text>
      ) : null}
      {view.retry ? (
        <Button label={w.retry} variant="secondary" onPress={() => here.connection.retry()} />
      ) : null}
    </View>
  );
}
