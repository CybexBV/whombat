import { unifiedWords } from '@whombat/client/unified';
import { type BurrowAccent, burrowAccentOf } from '@whombat/core';
import { View } from 'react-native';
import { useI18n } from '../i18n';
import { useManaged } from '../managed/context';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { WhombatMark } from '../ui/WhombatMark';
import { useWhombatName } from '../ui/whombatButton';
import { useAllOn } from './host';

export interface ChatBox {
  device: string;
  name: string;
  accent: BurrowAccent;
}

/** Read the destination from the open session, never from link text or a previously selected row. */
export function useChatBox(notification = false): ChatBox | null {
  const all = useAllOn();
  const managed = useManaged();
  const name = useWhombatName();
  if (!managed || !name || !(all || notification || managed.visit)) return null;
  const device = managed.applianceId;
  return { device, name, accent: burrowAccentOf(managed.whombats.known(device)) };
}

/** A placeholder goes away as soon as the person types. Keep the destination above the box. */
export function ChatDestination({
  box,
  channel,
  assistant,
}: {
  box: ChatBox;
  channel?: string | undefined;
  assistant?: string | undefined;
}) {
  const { rawLocale } = useI18n();
  const { colors } = useTheme();
  const label = assistant ? unifiedWords(rawLocale).switcher.agentOn(assistant, box.name) : box.name;
  return (
    <View
      accessible
      accessibilityLabel={channel ? `${box.name} · #${channel}` : label}
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 7,
        paddingHorizontal: 16,
        paddingVertical: 6,
      }}
    >
      <WhombatMark device={box.device} name={box.name} accent={box.accent} size={22} />
      <Text size={13} weight={500} numberOfLines={1} color={colors.ink2} style={{ flexShrink: 1 }}>
        {label}
      </Text>
      {channel ? (
        <Text size={13} color={colors.mut} numberOfLines={1} style={{ maxWidth: '47%' }}>
          · #{channel}
        </Text>
      ) : null}
    </View>
  );
}
