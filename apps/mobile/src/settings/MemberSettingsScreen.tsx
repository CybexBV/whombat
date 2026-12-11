/**
 * A member's Settings tab (Whombat members-channels.md; app members-channels.md): only their own pages —
 * Profile, Look and language, Notifications and their devices — under a line saying whose Whombat it is, and Sign out.
 * An admin also has People, to invite members and choose their channels. Nothing else of the owner's is listed or read.
 */
import { settingsListWords } from '@whombat/client';
import { ScrollView } from 'react-native';
import { PersonAvatar } from '../avatars/Avatars';
import { useBurrow } from '../data/BurrowProvider';
import { type MemberPageId, memberPages } from '../data/memberApp';
import { useChannelAccess, useOwnerName, useRole } from '../data/role';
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
import { useSignOut } from './useSignOut';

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
  const { admin } = useRole();
  const channelAccess = useChannelAccess();
  const signOut = useSignOut(managed ? () => managed.signOut() : null, rawLocale);
  const row = (id: MemberPageId): { title: string; line: string } =>
    id === 'devices'
      ? { title: t('memberApp.devices'), line: t('memberApp.devicesLine') }
      : id === 'people'
        ? { title: t('people.title'), line: t('memberApp.peopleLine') }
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
          {memberPages(admin && channelAccess).map((page, i) => {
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
            busy={signOut.busy}
            onPress={signOut.ask}
          />
        ) : null}
      </ScrollView>
    </Screen>
  );
}
