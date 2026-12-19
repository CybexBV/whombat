/**
 * A Home box's own settings on the phone (docs/decisions/home.md): how the phone reaches it now, from Home API 2.13 the
 * person's own privacy and, for whoever Home lets set it up, Set up this home and this phone's widgets, from 2.27 their
 * own phone battery sharing (`AppSensorsPart.tsx`), from 2.31 the owner's camera access (`CameraAccessPart.tsx`), and the
 * owner's
 * Control handover where the app has a rehearsal (`HouseholdSettings.tsx`), for its owner the
 * Control switch that pauses all control at once and the switch for its own Link, its updates (the owner chooses
 * Production or Beta; an admin reads which), for owners and admins where Migrate from Home Assistant stands
 * (`moveOutside.tsx`), People (who may come in, and how), for owners and admins their assistant for the home
 * (`AssistantPage.tsx`), from Home API 2.8 the person's own phone
 * messages (this phone, their phones and browsers, what they hear about), for the owner of a Home box at Home API 2.7
 * remote help (Whombat support let in for a while, once its own Link is on), from 2.8 voice assistants, this Home box (its version and its key,
 * the whole key a tap away), the person's role here and, in the Home app, the app's own version and What’s new.
 */
import { homeMaintenanceSpoken, homeRulesSpoken } from '@whombat/client/home-box';
import {
  fillWords,
  homeBoxAppWords,
  homeBoxName,
  homeNotifySpoken,
  homeRemoteHelpApi,
  homeRemoteHelpSpoken,
  homeRoleView,
} from '@whombat/client/home-box-app';
import { HOSTED_APP_RP_ID } from '@whombat/protocol/session';
import { useMemo, useState } from 'react';
import { View } from 'react-native';
import { useI18n, useMobileT } from '../i18n';
import { RemoteHelpSection } from '../managed/RemoteHelpSection';
import { Card, LinkRow, Row } from '../managed/ui';
import { homeBoxMe } from '../managed/useHomeBox';
import type { RemoteHelpHere } from '../managed/useRemoteHelpHere';
import { useAppNavigation } from '../navigation/appNavigation';
import { PlaceSettingsCard } from '../screens/homeBox/HomeManageModals';
import { HomeLearningSettings } from '../screens/homeBox/HomeTeaching';
import { HouseholdSettingsPart } from '../screens/homeBox/HouseholdSettings';
import { ControlPart } from '../settings/HomeControlPart';
import { SettingsPage } from '../settings/SettingsPageFrame';
import { useSettingsScroll } from '../settings/settingsScroll';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { Users } from '../ui/icons';
import { Touchable } from '../ui/Touchable';
import { HomeAppSensorsPart, homeAppSensorsPartShown } from './AppSensorsPart';
import { HomeAssistantSettingsCard } from './AssistantPage';
import { BackupsPart } from './BackupsPart';
import { HomeCameraAccessPart } from './CameraAccessPart';
import { HomeConnectionLine } from './ConnectionLine';
import { useHomeDevice } from './device';
import { HomeAlarmSetupPart } from './HomeAlarmSetupPart';
import { type HomeBoxHere, useHomeBoxScope } from './here';
import { HomeMoveSettingsRow } from './moveOutside';
import { HomeNotifyPart } from './NotifyPart';
import { HomeOnlineAccountsPart, homeOnlineAccountsPartShown } from './OnlineAccountsPart';
import { OwnLinkPart } from './OwnLinkPart';
import { HomePresenceInputsPart, homePresenceInputsPartShown } from './PresenceInputsPart';
import { UpdatesPart } from './UpdatesPart';
import { useKeepHomeName } from './useKeepHomeName';
import { HomeVoicePart, homeVoiceShown } from './VoicePart';
import { HomeYouPart } from './YouPart';

// The native version and installer belong only to the standalone Home app.
const HomeAppAboutPart =
  process.env.EXPO_PUBLIC_WHOMBAT_PRODUCT === 'home'
    ? (require('./HomeAppAboutPart') as typeof import('./HomeAppAboutPart')).HomeAppAboutPart
    : null;

export function HomeBoxSettingsPage({ back }: { back?: string }) {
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
  if (!here) return null;
  const fingerprint = here.entry?.fingerprint ?? null;
  // The short form, as the name menu says a Home box nobody has named yet.
  const short = fingerprint ? homeBoxName({ name: null, fingerprint }) : '';
  const role = here.role ? homeRoleView(here.role, rawLocale) : null;
  return (
    <SettingsPage title={w.title} back={back ?? here.name} scroll={scroll}>
      <HomeConnectionLine here={here} />
      {/* From 2.13 the person's own privacy comes first, then the setup Home lets them do, then this phone's widgets. */}
      <HouseholdSettingsPart
        here={here}
        onDevices={() =>
          navigation.navigate({ name: 'HomeBox', params: { box: here.box, tab: 'devices' }, merge: true })
        }
        onHandover={() => navigation.navigate('HomeBoxHandover', { box: here.box, back: w.title })}
      />
      {/* From 2.27 the person's own phone battery sharing: theirs to start on this phone and stop anywhere. */}
      {homeAppSensorsPartShown(here) ? (
        <HomeAppSensorsPart key={`app-sensors-${here.box}`} here={here} />
      ) : null}
      {/* From 2.30 the person's own yes or no to the presence inputs bound to them. */}
      {homePresenceInputsPartShown(here) ? (
        <HomePresenceInputsPart key={`presence-${here.box}`} here={here} />
      ) : null}
      {/* From 2.31, for the owner: who may see pictures of which camera, and for how long. */}
      <HomeCameraAccessPart key={`cameras-${here.box}`} here={here} />
      {/* From 2.35, for the owner: the Home box's online accounts, what each may read, and switching them off. */}
      {homeOnlineAccountsPartShown(here) ? (
        <HomeOnlineAccountsPart key={`online-${here.box}`} here={here} />
      ) : null}
      {/* From 2.34, for the owner: the alarm rehearsal's setup, saved switched off and never connected. */}
      <HomeAlarmSetupPart key={`alarm-${here.box}`} here={here} scroll={scroll} />
      {here.powers.decide && here.state.phase === 'open' ? (
        <Card>
          <ControlPart
            api={here.api}
            reachable
            me={homeBoxMe(here)}
            first
            rules={homeRulesSpoken(here.state.api)}
          />
          {/* Migrate from Home Assistant, after Control: where it stands. */}
          <HomeMoveSettingsRow here={here} back={w.title} />
          <OwnLinkPart here={here} />
        </Card>
      ) : here.powers.setUp && here.state.phase === 'open' ? (
        <HomeMoveSettingsRow here={here} back={w.title} card={(row) => <Card>{row}</Card>} />
      ) : null}
      <UpdatesPart here={here} />
      {here.powers.decide && here.state.phase === 'open' && homeMaintenanceSpoken(here.state.api) ? (
        <BackupsPart key={`backups-${here.box}`} here={here} />
      ) : null}
      <HomeLearningSettings key={`learning-${here.box}`} here={here} />
      <PlaceSettingsCard here={here} />
      <Card>
        <LinkRow
          icon={Users}
          title={words.people.title}
          body={fillWords(words.people.lead, { home: here.name })}
          label={words.people.title}
          first
          onPress={() => navigation.navigate('HomeBoxPeople', { box: here.box, back: w.title })}
        />
      </Card>
      {/* The person's assistant for this home: which of their Whombats answers, set up in the browser. */}
      <HomeAssistantSettingsCard back={w.title} />
      {/* Phone messages are everyone's own, from 2.8: this phone, their phones and browsers, what they hear about. */}
      {here.state.phase === 'open' && homeNotifySpoken(here.state.api) ? (
        <HomeNotifyPart here={here} />
      ) : null}
      {/* Voice assistants, from 2.8: the owner switches them; admins read what is shared. */}
      {homeVoiceShown(here) ? <HomeVoicePart here={here} /> : null}
      {/* Remote help is the owner's, from 2.7: support reaches the Home box through its own Link. */}
      {here.powers.decide && here.state.phase === 'open' && homeRemoteHelpSpoken(here.state.api) ? (
        <HomeRemoteHelpPart here={here} />
      ) : null}
      <HomeYouPart />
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
      {/* The Home app's own version, What’s new in Whombat Home and privacy: the Whombat app has its own About. */}
      {HomeAppAboutPart ? <HomeAppAboutPart /> : null}
    </SettingsPage>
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
