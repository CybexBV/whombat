/**
 * The right page while nothing is open there (docs/app/decisions/iphone-duo.md): a new private chat, or a quiet
 * line saying what to pick in the list. Servers and Connections open on a row by themselves, so the line
 * waits until the person closes that page.
 */
import { chatWords, type ThingPlace } from '@whombat/client';
import { channelGroupWords } from '@whombat/client/unified';
import { useContext } from 'react';
import { View } from 'react-native';
import { useAllData } from '../all/dataContext';
import { placePick } from '../data/places';
import { useIsOwner } from '../data/role';
import { PRIVATE_ROOM } from '../data/rooms';
import type { Tab } from '../data/shell';
import { mobileTranslator, useI18n, useMobileT } from '../i18n';
import { NewChatPage } from '../screens/ChatRoomScreen';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { LARGE_TITLE_LEFT, LinedHeader, ListToggleButton, ROOM_HEADER_HEIGHT, Screen } from '../ui/headers';
import { Button } from '../ui/primitives';
import { ListToggleContext } from './panes';
import type { TabParamList } from './routes';

export function emptyPageWords(locale?: string): Record<Exclude<Tab, 'ChatRoom'>, string> {
  const { t } = mobileTranslator(locale);
  return {
    NeedsYou: t('data.emptyPage.needsYou'),
    Automations: t('data.emptyPage.automations'),
    Settings: t('data.emptyPage.settings'),
  };
}

export function EmptyPage({
  tab,
  allChat,
  place = null,
  waiting = false,
}: {
  tab: Tab;
  /** The active Chat tab in All Whombats, including a room that is still loading or has gone. */
  allChat?: TabParamList['ChatRoom'];
  place?: ThingPlace | null;
  /** A place that hasn't opened its first page yet: blank, as it is about to fill. */
  waiting?: boolean;
}) {
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const owner = useIsOwner();
  if (!place && tab === 'ChatRoom') {
    const room = allChat?.room;
    const channel = room && room !== PRIVATE_ROOM ? room : null;
    if (allChat && (channel || !owner)) return <PickThread channel={channel} />;
    return <NewChatPage />;
  }
  if (place && waiting) return <Screen>{null}</Screen>;
  return (
    <Screen>
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 32 }}>
        <Text size={15} color={theme.colors.mut} style={{ textAlign: 'center' }}>
          {place ? placePick(rawLocale)[place] : emptyPageWords(rawLocale)[tab as Exclude<Tab, 'ChatRoom'>]}
        </Text>
      </View>
    </Screen>
  );
}

/** Only the list's New thread action opens a shared composer. A private draft stays in Private. */
function PickThread({ channel }: { channel: string | null }) {
  const { colors } = useTheme();
  const { rawLocale } = useI18n();
  const { t } = useMobileT();
  const toggle = useContext(ListToggleContext);
  const data = useAllData();
  const words = channelGroupWords(rawLocale);
  const group = data?.groups.groups.find((g) => g.device === data.mounted);
  const shared = group?.rows.find((row) => row.channel.id === channel)?.channel;
  const box = data?.boxes.find((b) => b.device === data.mounted);
  // A member here might still own another Whombat. A missing channel never falls back to its Private.
  const aggregate = !channel && data?.groups.groups.some((g) => g.privateRow);
  const title =
    shared && box
      ? words.channelOn(shared.name, box.name)
      : aggregate
        ? words.allPrivateChats
        : words.channels;
  const hint = shared
    ? t('rooms.pickThread', { action: chatWords(rawLocale).newThread })
    : aggregate
      ? t('rooms.pickChat')
      : t('rooms.pickChannel');
  return (
    <Screen>
      <LinedHeader
        minHeight={ROOM_HEADER_HEIGHT}
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: 6,
          paddingVertical: 6,
          paddingLeft: 10,
          paddingRight: LARGE_TITLE_LEFT,
        }}
      >
        <ListToggleButton />
        <Text size={16} weight={600} numberOfLines={1} accessibilityRole="header" style={{ flex: 1 }}>
          {title}
        </Text>
      </LinedHeader>
      <View
        style={{ flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 32, gap: 12 }}
      >
        <Text size={15} lh={1.45} color={colors.mut} style={{ maxWidth: 320, textAlign: 'center' }}>
          {hint}
        </Text>
        {toggle?.hidden ? (
          <Button label={t('navigation.showList')} variant="secondary" onPress={toggle.toggle} />
        ) : null}
      </View>
    </Screen>
  );
}
