/**
 * This Whombat's pages on the phone, and Sign-in and security in the demo world (docs/decisions/settings-pages.md),
 * each a page under “‹ Settings”: **How it's doing** — the screen's unlock request, what needs you, the tiles and charts,
 * what is at a glance and a row to Running; **Network and access** — the network, how the Whombat is reached, its address
 * and Tailscale; **Updates** — its updates and their settings; **Voice and devices** — voice typing, Bluetooth and the
 * hardware; **Help and about** — remote help, a report, diagnostics and the versions. On a Whombat each page's body is
 * the managed one (`WhombatPageParts`); in the demo world it is what the demo shows of it. The older addresses of the
 * Overview (`Whombat`, `settings/whombat`) open How it's doing, About's (`WhombatAbout`) the page that holds its part now.
 * The demo's links set its worlds through the pages' params (`desk`, `machine`, `help`, `voice`).
 */

import { type RouteProp, StackActions, useRoute } from '@react-navigation/native';
import { type HostMetricsLoader, type HostSpend, settingsDetailWords } from '@whombat/client';
import { useHostInfo } from '@whombat/client/react';
import type { HostMetrics } from '@whombat/protocol/session';
import { useCallback, useEffect, useRef } from 'react';
import { View } from 'react-native';
import { useBurrow, useBurrowBase } from '../data/BurrowProvider';
import { useAgentWords } from '../data/useAgent';
import { demoDesk, isDeskDemoState } from '../fixtures/desk';
import { hostMetricsFixture } from '../fixtures/host';
import { demoMachine, isMachineDemoState } from '../fixtures/machine';
import { demoRemoteHelp, isRemoteHelpDemoState } from '../fixtures/remoteHelp';
import { demoVoice, isVoiceDemoWorld } from '../fixtures/voice';
import { useI18n, useMobileT } from '../i18n';
import { BluetoothSection } from '../managed/BluetoothSection';
import { useManaged } from '../managed/context';
import { DeskUnlockCard } from '../managed/DeskUnlockCard';
import { DevicesScreen } from '../managed/DevicesScreen';
import { HardwareSection } from '../managed/HardwareSection';
import { HostStatusView } from '../managed/HostStatus';
import { NetworkSection } from '../managed/NetworkSection';
import { MobilePurposeSection } from '../managed/PurposePicker';
import { RemoteHelpSection } from '../managed/RemoteHelpSection';
import { TailscaleSection } from '../managed/TailscaleSection';
import { Card, LinkRow } from '../managed/ui';
import { useDeskApi } from '../managed/useDesk';
import { useHostPoller } from '../managed/useHostStatus';
import { useMachineHere } from '../managed/useMachine';
import { useRemoteHelpHere } from '../managed/useRemoteHelpHere';
import { useTailscaleHere } from '../managed/useTailscale';
import { VoiceSection } from '../managed/VoiceSection';
import {
  ManagedHardware,
  ManagedHelp,
  ManagedNetwork,
  ManagedStatus,
  ManagedUpdates,
} from '../managed/WhombatPageParts';
import { useAppNavigation } from '../navigation/hooks';
import type { DemoStates, RootStackParamList } from '../navigation/routes';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { Screen } from '../ui/headers';
import { SectionLabel } from '../ui/primitives';
import { useVoiceApi } from '../voice/useVoiceApi';
import { AgentUpdatesSwitchCard, useAgentUpdatesShown } from './AgentUpdatesSwitch';
import { MoreOptions } from './MoreOptions';
import { SettingsPage, usePageWords } from './SettingsPages';
import { SubPages } from './SubPages';
import { VersionCard } from './VersionCard';

/**
 * The demo world's states a link sets (`?desk=unlock`, `?machine=…`, `?help=…`, `?voice=…`), on whichever of these pages
 * it opens, so the screenshots and checks that used This Whombat's address still find their state.
 */
function useDemoStates() {
  const params = useRoute<RouteProp<Record<string, DemoStates | undefined>, string>>().params;
  const { bootstrap, mode } = useBurrow();
  const demo = mode === 'fixtures';
  const desk = params?.desk;
  useEffect(() => {
    if (demo && isDeskDemoState(desk)) demoDesk({ me: bootstrap.me }).reset(desk);
  }, [demo, desk, bootstrap.me]);
  const voice = params?.voice;
  useEffect(() => {
    if (demo && isVoiceDemoWorld(voice)) demoVoice().reset(voice);
  }, [demo, voice]);
  const machine = params?.machine;
  useEffect(() => {
    if (demo && isMachineDemoState(machine)) demoMachine().reset(machine);
  }, [demo, machine]);
  const help = params?.help;
  useEffect(() => {
    if (demo && isRemoteHelpDemoState(help)) demoRemoteHelp({ me: bootstrap.me }).reset(help);
  }, [demo, help, bootstrap.me]);
}

/** How it's doing: on a Whombat its overview; in the demo the screen's request and the demo box's tiles. */
export function SettingsStatusScreen() {
  useDemoStates();
  const managed = useManaged();
  return (
    <SettingsPage title={usePageWords().status.title}>
      {managed ? <ManagedStatus after={<RunningRow />} /> : <DemoStatus />}
    </SettingsPage>
  );
}

/** A row to what the assistant runs on this Whombat, once the Whombat said it runs some. */
function RunningRow() {
  const { rawLocale } = useI18n();
  const navigation = useAppNavigation();
  const { slug } = useBurrowBase();
  const words = useAgentWords();
  const host = useHostInfo({ params: { burrow: slug } }, { retry: false });
  if (!host.data) return null;
  const running = settingsDetailWords(words.name, rawLocale).running;
  return (
    <Card>
      <LinkRow
        first
        title={running.title}
        body={running.line}
        label={`${running.title}. ${running.line}`}
        onPress={() => navigation.navigate('SettingsAdvancedPart', { part: 'running' })}
      />
    </Card>
  );
}

function DemoStatus() {
  const desk = useDeskApi();
  return (
    <>
      <DeskUnlockCard api={desk} />
      <DemoHostStatus />
      <RunningRow />
    </>
  );
}

/**
 * HOW IT’S DOING in the demo world: the box-status fixture (21:40 on 11 October,
 * `fixtures/host.ts`) with the demo box's power, polled as a real box is.
 */
function DemoHostStatus() {
  const { me } = useBurrowBase();
  const loadMetrics = useCallback<HostMetricsLoader>(
    async (input) => {
      const metrics = hostMetricsFixture(input.range);
      const power = demoDesk({ me }).power();
      return {
        metrics: power ? ({ ...metrics, now: { ...metrics.now, power } } as HostMetrics) : metrics,
        reason: null,
      };
    },
    [me],
  );
  // Usage is a place of its own: How it’s doing shows the machine.
  const loadSpend = useCallback(async (): Promise<HostSpend> => ({ daily: null, overview: null }), []);
  const { state, setRange } = useHostPoller(loadMetrics, loadSpend);
  return <HostStatusView state={state} onRange={setRange} />;
}

/** Network and access: on a Whombat the network, how it is reached, its address and Tailscale; the demo's network. */
export function SettingsNetworkScreen() {
  useDemoStates();
  const managed = useManaged();
  return (
    <SettingsPage title={usePageWords().network.title}>
      {managed ? <ManagedNetwork /> : <DemoNetwork />}
      {/* Voice and devices, the screens, News and weather, Finance and Connections: pages of their own inside this one. */}
      <SubPages parent="network" />
    </SettingsPage>
  );
}

function DemoNetwork() {
  const navigation = useAppNavigation();
  const machine = useMachineHere();
  const tailscale = useTailscaleHere();
  return (
    <>
      <NetworkSection machine={machine} onRepoint={() => navigation.navigate('RepointServers')} />
      <TailscaleSection here={tailscale} />
    </>
  );
}

/** Updates: on a Whombat its updates and their settings; in the demo the servers' agents, where there are servers. */
export function SettingsUpdatesScreen() {
  const managed = useManaged();
  return (
    <SettingsPage title={usePageWords().updates.title}>
      {managed ? <ManagedUpdates /> : <DemoUpdates />}
    </SettingsPage>
  );
}

function DemoUpdates() {
  const { t: tMobile } = useMobileT();
  const theme = useTheme();
  const agents = useAgentUpdatesShown();
  return agents ? (
    <AgentUpdatesSwitchCard />
  ) : (
    <Text size={15} lh={1.5} color={theme.colors.ink2} style={{ paddingHorizontal: 6 }}>
      {tMobile('settings.demo-world-on-this-phone-nothing-leaves-the')}
    </Text>
  );
}

/** Voice and devices: voice typing, Bluetooth and the machine (in the demo its every part on the page). */
export function SettingsHardwareScreen() {
  useDemoStates();
  const managed = useManaged();
  return (
    <SettingsPage title={usePageWords().hardware.title}>
      {managed ? <ManagedHardware /> : <DemoHardware />}
    </SettingsPage>
  );
}

function DemoHardware() {
  const voice = useVoiceApi();
  const machine = useMachineHere();
  return (
    <>
      <VoiceSection api={voice} />
      <BluetoothSection machine={machine} />
      <HardwareSection machine={machine} />
    </>
  );
}

/** Help and about: on a Whombat help, diagnostics and the versions; in the demo which world this is and remote help. */
export function SettingsHelpScreen() {
  useDemoStates();
  const managed = useManaged();
  return (
    <SettingsPage title={usePageWords().help.title}>
      {/* How it's doing first, a page of its own inside this one. */}
      <SubPages parent="help" />
      {managed ? (
        <>
          <ManagedHelp />
          <MoreOptions>
            <MobilePurposeSection />
          </MoreOptions>
        </>
      ) : (
        <DemoHelp />
      )}
    </SettingsPage>
  );
}

function DemoHelp() {
  const { t: tMobile } = useMobileT();
  const theme = useTheme();
  const { bootstrap } = useBurrow();
  const remoteHelp = useRemoteHelpHere();
  return (
    <>
      <View style={{ gap: 2 }}>
        <SectionLabel>{tMobile('settings2.pages.burrow')}</SectionLabel>
        <Text size={15} color={theme.colors.ink2} style={{ paddingHorizontal: 6 }}>
          {`${bootstrap.burrow.name} · ${bootstrap.burrow.slug}`}
        </Text>
      </View>
      <View style={{ gap: 2 }}>
        <SectionLabel>{tMobile('settings.server')}</SectionLabel>
        <Text size={15} color={theme.colors.ink2} style={{ paddingHorizontal: 6 }}>
          {tMobile('settings.demo-world-on-this-phone-nothing-leaves-the')}
        </Text>
      </View>
      <RemoteHelpSection here={remoteHelp} />
      <VersionCard />
    </>
  );
}

/** Sign-in and security: on a Whombat your devices and passkeys (the Devices page), in the demo world the audit log. */
export function SettingsSecurityScreen() {
  return useManaged() ? <DevicesScreen /> : <DemoSecurityScreen />;
}

/** The demo world keeps no devices or passkeys: its page is the audit log. */
function DemoSecurityScreen() {
  const { rawLocale } = useI18n();
  const navigation = useAppNavigation();
  const audit = settingsDetailWords('', rawLocale).audit;
  return (
    <SettingsPage title={usePageWords().security.title}>
      <Card>
        <LinkRow
          first
          title={audit.title}
          body={audit.line}
          label={`${audit.title}. ${audit.line}`}
          onPress={() => navigation.navigate('AuditLog')}
        />
      </Card>
      <SubPages parent="security" />
    </SettingsPage>
  );
}

/** About's old address: the page that holds its part now — the hardware, how it is reached, or the updates. */
export function WhombatAboutAlias() {
  const navigation = useAppNavigation();
  const at = useRoute<RouteProp<RootStackParamList, 'WhombatAbout'>>().params?.at;
  const moved = useRef(false);
  useEffect(() => {
    if (moved.current) return;
    moved.current = true;
    const to =
      at === 'hardware' ? 'SettingsHardware' : at === 'reach' ? 'SettingsNetwork' : 'SettingsUpdates';
    navigation.dispatch(StackActions.replace(to));
  }, [at, navigation]);
  return <Screen>{null}</Screen>;
}
