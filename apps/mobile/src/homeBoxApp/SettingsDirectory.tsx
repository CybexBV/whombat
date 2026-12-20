/** Home and box controls first. A stack push keeps the search and scroll position when the person goes back. */
import { StackActions } from '@react-navigation/native';
import { homeBoxAppWords } from '@whombat/client/home-box-app';
import { type ReactNode, useState } from 'react';
import { Image, Platform, View } from 'react-native';
import { useI18n, useMobileT } from '../i18n';
import { Card, LinkRow } from '../managed/ui';
import { useAppNavigation } from '../navigation/appNavigation';
import type { HomeSettingsSection } from '../navigation/homeBoxPlaces';
import { SettingsPage } from '../settings/SettingsPageFrame';
import type { SettingsScroll } from '../settings/settingsScroll';
import { Text } from '../theme/Text';
import { TextInput } from '../theme/TextInput';
import { useTheme } from '../theme/theme';
import { textMetrics } from '../theme/type';
import {
  Bell,
  Download,
  Headphones,
  House,
  Info,
  LayoutGrid,
  Lock,
  type LucideIcon,
  MessageCircle,
  Monitor,
  Network,
  Search,
  ShieldCheck,
  Smartphone,
  ToggleRight,
  User,
  Users,
  X,
} from '../ui/icons';
import { Touchable } from '../ui/Touchable';
import { HomeConnectionLine } from './ConnectionLine';
import type { HomeBoxHere } from './here';

const groups = {
  home: ['details', 'rooms', 'people', 'security'],
  box: ['control', 'connections', 'updates', 'help'],
  personal: ['alerts', 'privacy', 'assistant', 'account'],
  yourDevices: ['phone', 'devices', 'about'],
} as const;
type Page = (typeof groups)[keyof typeof groups][number];
type Panels = Record<HomeSettingsSection, ReactNode>;
const icons: Record<Page, LucideIcon> = {
  details: House,
  rooms: LayoutGrid,
  people: Users,
  security: ShieldCheck,
  control: ToggleRight,
  connections: Network,
  updates: Download,
  help: Headphones,
  alerts: Bell,
  privacy: Lock,
  assistant: MessageCircle,
  account: User,
  phone: Smartphone,
  devices: Monitor,
  about: Info,
};

export function HomeSettingsDirectory({
  here,
  section,
  back,
  panels,
  scroll,
  widgets,
  sensors,
}: {
  here: HomeBoxHere;
  section?: HomeSettingsSection | undefined;
  back?: string | undefined;
  panels: Panels;
  scroll: SettingsScroll;
  widgets: boolean;
  sensors: boolean;
}) {
  const { rawLocale } = useI18n();
  const { t } = useMobileT();
  const navigation = useAppNavigation();
  const theme = useTheme();
  const w = homeBoxAppWords(rawLocale);
  const [query, setQuery] = useState('');
  const title = (key: Page) =>
    key === 'updates' && !here.powers.decide ? t('homeSettings.software') : t(`homeSettings.${key}`);
  const active = section && Object.hasOwn(panels, section) && panels[section] ? section : null;
  if (active)
    return (
      <SettingsPage title={title(active)} back={back ?? w.settings.title} scroll={scroll}>
        <HomeConnectionLine here={here} />
        {panels[active]}
      </SettingsPage>
    );

  const hints: Partial<Record<Page, string>> = {
    ...(!here.powers.setUp && { details: t('homeSettings.aboutHome'), rooms: t('homeSettings.roomsBasic') }),
    ...(!here.powers.decide && {
      updates: t('homeSettings.softwareHint'),
      connections: t('homeSettings.adminConnections'),
    }),
    phone: t(
      widgets ? 'homeSettings.phoneWidgets' : sensors ? 'homeSettings.phoneHint' : 'homeSettings.phoneAlerts',
    ),
  };
  const keywords: Partial<Record<Page, string>> = {
    details: t('homeSettings.detailsFind'),
    rooms: t('homeSettings.roomsFind'),
    connections: t('homeSettings.connectionsFind'),
    updates: t('homeSettings.updatesFind'),
    alerts: t('homeSettings.alertsFind'),
    privacy: t('homeSettings.privacyFind'),
    account: t('homeSettings.accountFind'),
    devices: t('homeSettings.devicesFind'),
    phone: t(Platform.OS === 'ios' ? 'homeSettings.iphoneFind' : 'homeSettings.phoneFind'),
  };
  const terms = query.trim().toLocaleLowerCase().split(/\s+/);
  const parts = Object.entries(groups).map(([group, pages]) => {
    const label = t(`homeSettings.${group as keyof typeof groups}`);
    const rows = pages.flatMap((key) => {
      if (key !== 'people' && !panels[key]) return [];
      const name = title(key);
      const body = hints[key] ?? t(`homeSettings.${key}Hint`);
      const match = [label, name, body, keywords[key]].join(' ').toLocaleLowerCase();
      if (!terms.every((term) => match.includes(term))) return [];
      return [{ key, name, body }];
    });
    if (!rows.length) return null;
    return (
      <Card key={group} label={label}>
        {rows.map(({ key, name, body }, index) => (
          <LinkRow
            key={key}
            first={index === 0}
            icon={icons[key]}
            title={name}
            body={body}
            label={name}
            onPress={() =>
              key === 'people'
                ? navigation.navigate('HomeBoxPeople', { box: here.box, back: w.settings.title })
                : navigation.dispatch(StackActions.push('HomeBoxSettings', { box: here.box, section: key }))
            }
          />
        ))}
      </Card>
    );
  });
  const field = textMetrics({ size: 16, family: 'sans', lineHeight: 1.3 });
  return (
    <SettingsPage title={w.settings.title} titleSize={32} back={back ?? here.name} scroll={scroll}>
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: 10,
          paddingLeft: 14,
          paddingRight: 4,
          borderRadius: 14,
          borderWidth: 1,
          borderColor: theme.colors.line2,
          backgroundColor: theme.colors.sf,
        }}
      >
        <Search size={19} color={theme.colors.mut} />
        <TextInput
          value={query}
          onChangeText={setQuery}
          accessibilityLabel={t('homeSettings.search')}
          placeholder={t('homeSettings.search')}
          placeholderTextColor={theme.colors.placeholder}
          autoCapitalize="none"
          autoCorrect={false}
          returnKeyType="search"
          style={{
            flex: 1,
            minHeight: 48,
            paddingVertical: 10,
            color: theme.colors.ink,
            fontFamily: field.fontFamily,
            fontSize: field.fontSize,
            includeFontPadding: false,
          }}
        />
        {query ? (
          <Touchable
            accessibilityRole="button"
            accessibilityLabel={t('search.searchCopy.clear')}
            onPress={() => setQuery('')}
            feedback="wash"
            style={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}
          >
            <X size={18} color={theme.colors.mut} />
          </Touchable>
        ) : null}
      </View>
      {!query.trim() ? (
        <Card>
          <Image
            accessible={false}
            source={require('../../assets/home-settings.png')}
            style={{ width: '100%', aspectRatio: 3.5, maxHeight: 148 }}
            resizeMode="cover"
          />
          <View style={{ padding: 14, gap: 5 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
              <Text weight={700} size={19} style={{ flex: 1 }}>
                {here.name}
              </Text>
              {here.role ? (
                <Text size={13} weight={500} color={theme.colors.mut}>
                  {w.roles[here.role]}
                </Text>
              ) : null}
            </View>
            <HomeConnectionLine here={here} />
          </View>
        </Card>
      ) : null}
      {parts.some(Boolean) ? (
        parts
      ) : (
        <Text size={15} accessibilityLiveRegion="polite" color={theme.colors.mut}>
          {t('homeSettings.none')}
        </Text>
      )}
    </SettingsPage>
  );
}
