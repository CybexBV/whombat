/** Home settings by scope. Only the selected, permitted page mounts its controls. */
import { homeMaintenanceSpoken, homeRulesSpoken } from '@whombat/client/home-box';
import {
  fillWords,
  homeBoxAppWords,
  homeBoxName,
  homeCamerasSpoken,
  homeMayAsk,
  homeNotifySpoken,
  homeRemoteHelpApi,
  homeRemoteHelpSpoken,
  homeRoleView,
  homeSafetySpoken,
  householdSpoken,
  type KnxButtonStart,
} from '@whombat/client/home-box-app';
import { HOSTED_APP_RP_ID } from '@whombat/protocol/session';
import { useMemo, useState } from 'react';
import { Platform, View } from 'react-native';
import { useI18n, useMobileT } from '../i18n';
import { homeWidgetWritable } from '../live/homeWidget';
import { RemoteHelpSection } from '../managed/RemoteHelpSection';
import { Card, LinkRow, Row } from '../managed/ui';
import { homeBoxMe } from '../managed/useHomeBox';
import type { RemoteHelpHere } from '../managed/useRemoteHelpHere';
import { useAppNavigation } from '../navigation/appNavigation';
import type { HomeSettingsSection } from '../navigation/homeBoxPlaces';
import { PlaceSettingsCard } from '../screens/homeBox/HomeManageModals';
import { HouseholdSettingsPart } from '../screens/homeBox/HouseholdSettings';
import { ControlPart } from '../settings/HomeControlPart';
import { useSettingsScroll } from '../settings/settingsScroll';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { House, LayoutGrid } from '../ui/icons';
import { Touchable } from '../ui/Touchable';
import { HomeAccessSetupPart } from './AccessSetupPart';
import { HomeAppSensorsPart, homeAppSensorsPartShown } from './AppSensorsPart';
import { HomeAssistantSettingsCard } from './AssistantPage';
import { homeVersionOf } from './appSensorsHere';
import { BackupsPart } from './BackupsPart';
import { HomeCameraAccessPart } from './CameraAccessPart';
import { useHomeDevice } from './device';
import { HomeAlarmSetupPart } from './HomeAlarmSetupPart';
import { HomeConnectorDirectory } from './HomeConnectorDirectory';
import { HomeSafetySetupPart } from './HomeSafetySetupPart';
import { HomeWeatherPart, homeWeatherPartShown, useWeatherHere } from './HomeWeatherPart';
import { type HomeBoxHere, useHomeBoxScope } from './here';
import { HomeMoveSettingsRow } from './moveOutside';
import { HomeNotifyPart } from './NotifyPart';
import { HomeOnlineAccountsPart, homeOnlineAccountsPartShown } from './OnlineAccountsPart';
import { OwnLinkPart } from './OwnLinkPart';
import { HomePresenceInputsPart, homePresenceInputsPartShown } from './PresenceInputsPart';
import { HomeSettingsDirectory } from './SettingsDirectory';
import { UpdatesPart } from './UpdatesPart';
import { useKeepHomeName } from './useKeepHomeName';
import { HomeVoicePart, homeVoiceShown } from './VoicePart';
import { HomeYouPart } from './YouPart';

// The native version and installer belong only to the standalone Home app.
const HomeAppAboutPart =
  process.env.EXPO_PUBLIC_WHOMBAT_PRODUCT === 'home'
    ? (require('./HomeAppAboutPart') as typeof import('./HomeAppAboutPart')).HomeAppAboutPart
    : null;

export function HomeBoxSettingsPage({
  addHomeDevice,
  addHomeMedia,
  addKnxButton,
  cameraAccess,
  back,
  section,
}: {
  back?: string | undefined;
  section?: HomeSettingsSection | undefined;
  addHomeDevice?: boolean | undefined;
  addHomeMedia?: boolean | undefined;
  addKnxButton?: KnxButtonStart | undefined;
  cameraAccess?: string | undefined;
}) {
  const here = useHomeBoxScope();
  useKeepHomeName(here);
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const { t } = useMobileT();
  const navigation = useAppNavigation();
  const words = homeBoxAppWords(rawLocale);
  const w = words.settings;
  const [wholeKey, setWholeKey] = useState(false);
  // The alarm setup opens its forms in place: they show from their heading, wherever the page was scrolled.
  const scroll = useSettingsScroll();
  const weather = useWeatherHere(here);
  if (!here) return null;
  const fingerprint = here.entry?.fingerprint ?? null;
  // The short form, as the name menu says a Home box nobody has named yet.
  const short = fingerprint ? homeBoxName({ name: null, fingerprint }) : '';
  const role = here.role ? homeRoleView(here.role, rawLocale) : null;
  const version = homeVersionOf(here);
  const online = here.state.phase === 'open';
  const household = householdSpoken(version?.major === 2 ? version.minor : null);
  const notify = online && homeNotifySpoken(version);
  const widgets = household && homeWidgetWritable(Platform.OS);
  const sensors = homeAppSensorsPartShown(here);
  const owner = here.powers.decide;
  const setup = here.powers.setUp;
  const openTab = (tab: 'rooms' | 'devices') =>
    navigation.navigate({ name: 'HomeBox', params: { box: here.box, tab }, merge: true });
  const householdPart = (part: 'setup' | 'privacy' | 'widgets') => (
    <HouseholdSettingsPart
      here={here}
      part={part}
      onDevices={() => openTab('devices')}
      onHandover={() =>
        navigation.navigate('HomeBoxHandover', { box: here.box, back: t('homeSettings.rooms') })
      }
    />
  );
  const panels = {
    details: (
      <>
        <PlaceSettingsCard here={here} />
        <Card label={w.about}>
          <Row first title={here.name} meta={null} />
          {fingerprint ? (
            <Touchable
              onPress={() => setWholeKey((v) => !v)}
              feedback="wash"
              accessibilityRole="button"
              accessibilityState={{ expanded: wholeKey }}
              accessibilityLabel={`${t('homeBoxApp.key')}: ${wholeKey ? fingerprint : short}`}
              style={{
                minHeight: 56,
                paddingVertical: 12,
                paddingHorizontal: 16,
                gap: 3,
                borderTopWidth: 1,
                borderTopColor: theme.colors.line,
              }}
            >
              <Text size={15} weight={500}>
                {t('homeBoxApp.key')}
              </Text>
              <Text size={12.5} mono lh={1.45} color={theme.colors.mut}>
                {wholeKey ? fingerprint : short}
              </Text>
            </Touchable>
          ) : null}
        </Card>
        {role && here.role ? (
          <Card label={t('homeBoxApp.role')}>
            <View style={{ padding: 16, gap: 2 }}>
              <Text size={15} weight={500}>
                {fillWords(w.you, { role: words.roles.asWord[here.role] })}
              </Text>
              <Text size={13} lh={1.4} color={theme.colors.mut}>
                {role.line}
              </Text>
            </View>
          </Card>
        ) : null}
      </>
    ),
    rooms:
      household || setup ? (
        <>
          <Card>
            <LinkRow
              icon={House}
              first
              title={t('homeSettings.openRooms')}
              label={t('homeSettings.openRooms')}
              onPress={() => openTab('rooms')}
            />
            {!setup || !household ? (
              <LinkRow
                icon={LayoutGrid}
                title={t('homeSettings.openDevices')}
                label={t('homeSettings.openDevices')}
                onPress={() => openTab('devices')}
              />
            ) : null}
          </Card>
          {household && setup ? householdPart('setup') : null}
        </>
      ) : null,
    connectors: (
      <HomeConnectorDirectory
        addHomeDevice={addHomeDevice}
        addHomeMedia={addHomeMedia}
        addKnxButton={addKnxButton}
        here={here}
        back={back ?? w.title}
      />
    ),
    weather: homeWeatherPartShown(here, weather) ? <HomeWeatherPart here={here} locale={rawLocale} /> : null,
    security:
      (owner && homeCamerasSpoken(version)) || (setup && homeSafetySpoken(version)) ? (
        <>
          {/* The detectors first: they work for every home, before any alarm does. */}
          {setup && homeSafetySpoken(version) ? <HomeSafetySetupPart here={here} /> : null}
          {owner && homeCamerasSpoken(version) ? (
            <>
              <HomeCameraAccessPart here={here} camera={cameraAccess ?? null} />
              <HomeAccessSetupPart here={here} />
              <HomeAlarmSetupPart here={here} scroll={scroll} />
            </>
          ) : null}
        </>
      ) : null,
    control:
      owner && here.state.phase === 'open' ? (
        <Card>
          <ControlPart
            api={here.api}
            reachable
            me={homeBoxMe(here)}
            first
            rules={homeRulesSpoken(here.state.api)}
          />
        </Card>
      ) : null,
    connections:
      setup && online ? (
        <>
          {owner ? (
            <Card>
              <OwnLinkPart here={here} first />
            </Card>
          ) : null}
          <HomeMoveSettingsRow
            here={here}
            back={t('homeSettings.connections')}
            card={(row) => <Card>{row}</Card>}
          />
          {homeOnlineAccountsPartShown(here) ? <HomeOnlineAccountsPart here={here} /> : null}
          {homeVoiceShown(here) ? <HomeVoicePart here={here} /> : null}
        </>
      ) : null,
    updates:
      setup && online ? (
        <>
          <UpdatesPart here={here} />
          {owner && here.state.phase === 'open' && homeMaintenanceSpoken(here.state.api) ? (
            <BackupsPart here={here} />
          ) : null}
        </>
      ) : null,
    help:
      owner && here.state.phase === 'open' && homeRemoteHelpSpoken(here.state.api) ? (
        <HomeRemoteHelpPart here={here} />
      ) : null,
    alerts: notify ? <HomeNotifyPart here={here} part="alerts" /> : null,
    privacy: household ? (
      <>
        {householdPart('privacy')}
        {homePresenceInputsPartShown(here) ? <HomePresenceInputsPart here={here} /> : null}
      </>
    ) : null,
    assistant:
      online && homeMayAsk(here.role) ? (
        <HomeAssistantSettingsCard back={t('homeSettings.assistant')} />
      ) : null,
    account: <HomeYouPart />,
    phone:
      notify || sensors || widgets ? (
        <>
          {notify ? <HomeNotifyPart here={here} part="phone" /> : null}
          {sensors ? <HomeAppSensorsPart here={here} /> : null}
          {widgets ? householdPart('widgets') : null}
        </>
      ) : null,
    devices: notify ? <HomeNotifyPart here={here} part="devices" /> : null,
    about: HomeAppAboutPart ? <HomeAppAboutPart /> : null,
  };
  return (
    <HomeSettingsDirectory
      key={here.box}
      here={here}
      back={back}
      section={section}
      panels={panels}
      widgets={widgets}
      sensors={sensors}
      scroll={scroll}
    />
  );
}

/** Remote help on this Whombat Home: the card of a Whombat's, over the Home box's own calls, with this phone's passkeys. */
function HomeRemoteHelpPart({ here }: { here: HomeBoxHere }) {
  const device = useHomeDevice();
  const platform = device?.passkeys?.platform ?? null;
  const remoteHelp = useMemo<RemoteHelpHere>(() => {
    const api = homeRemoteHelpApi(here.app, { boxPeerId: here.box, rpId: HOSTED_APP_RP_ID });
    return { shown: true, api, platform, endpoint: api.endpoint, box: 'home' };
  }, [here.app, here.box, platform]);
  return <RemoteHelpSection here={remoteHelp} />;
}
