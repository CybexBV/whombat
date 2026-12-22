/** Home and box controls first. A stack push keeps the search and scroll position when the person goes back. */
import { StackActions } from '@react-navigation/native';
import {
  connectorDirectoryWords,
  homeBoxAppWords,
  homeEnergyPricesSpoken,
  homeEnergySpoken,
  weatherWords,
} from '@whombat/client/home-box-app';
import { type ReactNode, useState } from 'react';
import { Image, Platform, View } from 'react-native';
import { OfflinePlacesStop } from '../homePresence/PhonePlacesControl';
import { useI18n, useMobileT } from '../i18n';
import { Card, LinkRow } from '../managed/ui';
import { useAppNavigation } from '../navigation/appNavigation';
import type { HomeSettingsSection } from '../navigation/homeBoxPlaces';
import { SettingsPage } from '../settings/SettingsPageFrame';
import type { SettingsScroll } from '../settings/settingsScroll';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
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
  Plug,
  ShieldCheck,
  Smartphone,
  Sun,
  ToggleRight,
  User,
  Users,
  Zap,
} from '../ui/icons';
import { homeVersionOf } from './appSensorsHere';
import { HomeConnectionLine } from './ConnectionLine';
import { HomeNameButton } from './HomeNameButton';
import { HomeSettingsSearch } from './HomeSettingsSearch';
import type { HomeBoxHere } from './here';
import { LiveLocationStop } from './LiveLocationStop';

const groups = {
  home: ['switchHome', 'details', 'rooms', 'connectors', 'energy', 'weather', 'people', 'security'],
  box: ['control', 'connections', 'updates', 'help'],
  personal: ['alerts', 'privacy', 'assistant', 'account'],
  yourDevices: ['phone', 'devices', 'about'],
} as const;
type Page = (typeof groups)[keyof typeof groups][number];
type Panels = Record<HomeSettingsSection, ReactNode>;
const icons: Record<Exclude<Page, 'switchHome'>, LucideIcon> = {
  details: House,
  rooms: LayoutGrid,
  connectors: Plug,
  energy: Zap,
  weather: Sun,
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
  const connectors = connectorDirectoryWords(rawLocale);
  const weather = weatherWords(rawLocale);
  const title = (key: Page) =>
    key === 'connectors'
      ? connectors.title
      : key === 'weather'
        ? weather.title
        : key === 'updates' && !here.powers.decide
          ? t('homeSettings.software')
          : t(`homeSettings.${key}`);
  const active = section && Object.hasOwn(panels, section) && panels[section] ? section : null;
  if (section === 'connectors') return panels.connectors;
  if (active)
    return (
      <SettingsPage title={title(active)} back={back ?? w.settings.title} scroll={scroll}>
        <HomeConnectionLine here={here} />
        {panels[active]}
      </SettingsPage>
    );

  const version = homeVersionOf(here);
  const prices = homeEnergyPricesSpoken(version);
  const hints: Partial<Record<Page, string>> = {
    ...(!prices && { energy: t('homeSettings.energyMeters') }),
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
    ...(prices && { energy: t('homeSettings.energyFind') }),
    connectors: t('homeSettings.connectorsFind'),
    weather: weather.settingsFind,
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
      if (key === 'connectors' && !here.powers.setUp) return [];
      if (key === 'energy') {
        if (!homeEnergySpoken(version)) return [];
      } else if (key !== 'people' && key !== 'switchHome' && !panels[key]) return [];
      const name = title(key);
      const body =
        key === 'connectors'
          ? connectors.subtitle
          : key === 'weather'
            ? weather.settingsHint
            : (hints[key] ?? t(`homeSettings.${key}Hint`));
      const match = [label, name, body, keywords[key]].join(' ').toLocaleLowerCase();
      if (!terms.every((term) => match.includes(term))) return [];
      return [{ key, name, body }];
    });
    if (!rows.length) return null;
    return (
      <Card key={group} label={label}>
        {rows.map(({ key, name, body }, index) =>
          key === 'switchHome' ? (
            <HomeNameButton key={key} box={here.box} first={index === 0} name={name} body={body} />
          ) : (
            <LinkRow
              key={key}
              first={index === 0}
              icon={icons[key]}
              title={name}
              body={body}
              label={name}
              onPress={() => {
                const params = { box: here.box, back: w.settings.title };
                if (key === 'people') navigation.navigate('HomeBoxPeople', params);
                else if (key === 'energy')
                  navigation.dispatch(StackActions.push('HomeBox', { ...params, tab: 'energy' }));
                else
                  navigation.dispatch(StackActions.push('HomeBoxSettings', { box: here.box, section: key }));
              }}
            />
          ),
        )}
      </Card>
    );
  });
  return (
    <SettingsPage title={w.settings.title} titleSize={32} back={back ?? here.name} scroll={scroll}>
      <HomeSettingsSearch query={query} setQuery={setQuery} label={t('homeSettings.search')} />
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
            <LiveLocationStop />
            <OfflinePlacesStop here={here} />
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
