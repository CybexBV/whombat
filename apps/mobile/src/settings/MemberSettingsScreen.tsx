/**
 * A member's Settings tab (Whombat members-channels.md MC-30…MC-32; app members-channels.md): only their own pages —
 * Profile, Look and language, Notifications and their devices — under a line saying whose Whombat it is, and Sign out.
 * Nothing of the owner's is listed or read here.
 */
import { settingsListWords } from '@whombat/client';
import { ScrollView } from 'react-native';
import { PersonAvatar } from '../avatars/Avatars';
import { useBurrow } from '../data/BurrowProvider';
import { MEMBER_PAGES, type MemberPageId } from '../data/memberApp';
import { useOwnerName } from '../data/role';
import { useI18n, useMobileT } from '../i18n';
import { useManaged } from '../managed/context';
import { useAppNavigation } from '../navigation/hooks';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { Screen } from '../ui/headers';
import { Smartphone } from '../ui/icons';
import { PLACE_SIDE, PlaceCard, PlaceRow } from '../ui/place';
import { Button } from '../ui/primitives';
import { useBottomRoom } from '../ui/screenBottom';
import { TabTop } from '../ui/topRow';
import { PAGE_ICONS } from './pageIcons';
import { usePageWords } from './SettingsPages';

export function MemberSettingsScreen() {
  const { t } = useMobileT();
  const { rawLocale, tClient } = useI18n();
  const theme = useTheme();
  const navigation = useAppNavigation();
  const { bootstrap } = useBurrow();
  const managed = useManaged();
  const owner = useOwnerName();
  const bottomRoom = useBottomRoom();
  const pages = usePageWords();
  const row = (id: MemberPageId): { title: string; line: string } =>
    id === 'devices'
      ? { title: t('memberApp.devices'), line: t('memberApp.devicesLine') }
      : {
          title: pages[id].title,
          line: t(
            id === 'profile'
              ? 'memberApp.profileLine'
              : id === 'look'
                ? 'memberApp.lookLine'
                : 'memberApp.notificationsLine',
          ),
        };
  return (
    <Screen>
      <TabTop title={settingsListWords(rawLocale).title} />
      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={{
          paddingHorizontal: PLACE_SIDE,
          paddingTop: 14,
          paddingBottom: 24 + bottomRoom,
          gap: 22,
        }}
        showsVerticalScrollIndicator={false}
      >
        <Text size={14} lh={1.5} color={theme.colors.ink2} style={{ paddingHorizontal: 4 }}>
          {t('memberApp.about', { whombat: bootstrap.burrow.name, owner: owner ?? '…' })}
        </Text>
        <PlaceCard>
          {MEMBER_PAGES.map((page, i) => {
            const words = row(page.id);
            return (
              <PlaceRow
                key={page.id}
                first={i === 0}
                icon={
                  page.id === 'profile' ? undefined : page.id === 'devices' ? Smartphone : PAGE_ICONS[page.id]
                }
                mark={page.id === 'profile' ? <PersonAvatar person={bootstrap.me} size={28} /> : undefined}
                title={words.title}
                line={words.line}
                onPress={() => navigation.navigate(page.route)}
              />
            );
          })}
        </PlaceCard>
        {managed ? (
          <Button
            label={tClient('managed.appliances.signOut')}
            variant="secondary"
            size="lg"
            onPress={() => managed.signOut()}
          />
        ) : null}
      </ScrollView>
    </Screen>
  );
}
