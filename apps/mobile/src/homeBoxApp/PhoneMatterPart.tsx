/**
 * “New device?” on the Matter page: the phone sets it up over Bluetooth and the Home box adds it. Above the code
 * field, which stays for a device another app already has. Draws nothing on a phone that can't do it.
 */
import { homePhoneMatterWords } from '@whombat/client/home-box-app';
import { View } from 'react-native';
import { WaitMark } from '../screens/homeBox/controls';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { Bluetooth } from '../ui/icons';
import { Button } from '../ui/primitives';
import type { PhoneMatter } from './phoneMatter';

export function PhoneMatterPart({
  phone,
  locale,
  onStart,
}: {
  phone: PhoneMatter;
  locale?: string | null | undefined;
  onStart: () => void;
}) {
  const theme = useTheme();
  const w = homePhoneMatterWords(locale);
  if (phone.status === 'unavailable') return null;
  if (phone.status === 'update')
    return (
      <Text size={13.5} lh={1.45} color={theme.colors.mut}>
        {w.update}
      </Text>
    );
  if (phone.busy)
    return (
      <View
        accessibilityLiveRegion="polite"
        style={{ flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 44 }}
      >
        <WaitMark />
        <Text size={14} style={{ flex: 1 }}>
          {w.busy}
        </Text>
      </View>
    );
  return (
    <View style={{ gap: 10 }}>
      <Text size={15} weight={600} accessibilityRole="header">
        {w.title}
      </Text>
      <Text size={14} lh={1.45} color={theme.colors.ink2}>
        {w.lead}
      </Text>
      <Text size={13} lh={1.45} color={theme.colors.mut}>
        {w.before}
      </Text>
      {phone.stop ? (
        <Text size={13.5} lh={1.45} color={theme.colors.warnText} accessibilityLiveRegion="polite">
          {w.stops[phone.stop]}
        </Text>
      ) : null}
      <Button
        variant="primary"
        size="md"
        icon={Bluetooth}
        label={phone.stop ? w.again : w.start}
        onPress={onStart}
      />
      <View style={{ gap: 2, paddingTop: 12, borderTopWidth: 1, borderTopColor: theme.colors.line }}>
        <Text size={15} weight={600} accessibilityRole="header">
          {w.already}
        </Text>
        <Text size={13} lh={1.45} color={theme.colors.mut}>
          {w.alreadyLead}
        </Text>
      </View>
    </View>
  );
}
