/**
 * A managed Whombat's parts of Settings' This Whombat pages (docs/decisions/settings-pages.md), what the Overview and
 * About held before, each on the page of its topic: **How it's doing** — the desk screen's unlock request, NEEDS YOU
 * (what is wrong, each with the one button that fixes it), HOW IT’S DOING (the tiles and the charts) and AT A GLANCE (a
 * row each opening its page); **Network and access** — NETWORK, REACH (this phone's connection, Whombat Link, the
 * address), the box's own ADDRESS, TAILSCALE once, and a community box's mail server under More options; **Updates** —
 * the updates (waiting, failed, the last one with what it brought), Install and Check, Ask before updating, Updates from
 * and the oldest app builds let in, and under More options Keep server agents up to date; **Voice and devices** —
 * VOICE TYPING, BLUETOOTH and a row to the machine's hardware; **Help and about** — REMOTE HELP, a report to the
 * Whombat Team, DIAGNOSTICS, the VERSION (with What's new and the licence), what this Whombat turns off and this phone's
 * fingerprint. Coming back to How it's doing reads everything again (a destination set up, a passkey added).
 */

import { useIsFocused } from '@react-navigation/native';
import { useQueryClient } from '@tanstack/react-query';
import { settingsPageWords, teamReportWords } from '@whombat/client';
import { DESK_QUERY_KEY, useDesk } from '@whombat/client/desk/react';
import {
  hasUpdateCheck,
  linkRowView,
  thisWhombatText,
  UPDATE_EXPECT_MS,
  updateCheckNotice,
  updateText,
  updateView,
  whombatOverview,
} from '@whombat/client/managed';
import { useSessionProtocol, useTeamReportsEntry } from '@whombat/client/react';
import { type ApplianceStatus, OperationError, sessionOps } from '@whombat/client/session';
import Constants from 'expo-constants';
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { Alert, View } from 'react-native';
import { useBurrowBase } from '../data/BurrowProvider';
import { useAgentWords } from '../data/useAgent';
import { mobileTranslator, useI18n, useMobileT } from '../i18n';
import { useAppNavigation } from '../navigation/hooks';
import { showFailure, showNotice } from '../screens/feedback';
import { AgentUpdatesSwitchRow, useAgentUpdatesShown } from '../settings/AgentUpdatesSwitch';
import { MoreOptions } from '../settings/MoreOptions';
import { useDeskNameSync } from '../settings/useDeskName';
import { VersionCard } from '../settings/VersionCard';
import { versionText } from '../settings/version';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { ChevronDown, ChevronUp, Globe } from '../ui/icons';
import { PlaceCard } from '../ui/place';
import { Button, ErrorState, Loading } from '../ui/primitives';
import { Touchable } from '../ui/Touchable';
import { useVoiceApi } from '../voice/useVoiceApi';
import { AskFirstRow } from './AskFirstRow';
import { BatterySection } from './BatterySection';
import { BluetoothSection } from './BluetoothSection';
import { useBackupPasskeyTap } from './backupPasskey';
import { useManagedOrThrow } from './context';
import { managedText } from './copy';
import { DeskUnlockCard } from './DeskUnlockCard';
import { DiagnosticsCard } from './DiagnosticsCard';
import { HardwareSummary } from './HardwareSection';
import { HostStatusSection } from './HostStatus';
import { MailSection, useMailHere } from './MailSection';
import { NetworkSection } from './NetworkSection';
import { openSignInPage } from './openSignInPage';
import { ChannelRow, ReachCard } from './ReachCard';
import { RemoteHelpSummary } from './RemoteHelpSection';
import { TailscaleSection } from './TailscaleSection';
import {
  glanceRows,
  type NeedsRow,
  needsRows,
  type OverviewFacts,
  overviewInput,
  type WhombatStep,
} from './thisWhombat';
import { UpdateProgressRow, useUpdateFollow } from './UpdateProgress';
import { UpdateWindowRow } from './UpdateWindowRow';
import { Card, dotColor, LinkRow, Row } from './ui';
import { useApplianceStatus, useReleaseSummary } from './useApplianceStatus';
import { useDeskApi } from './useDesk';
import { useMachineHere } from './useMachine';
import { OFFER_LINK, usePhoneReach } from './useReach';
import { useRemoteHelpHere } from './useRemoteHelpHere';
import { useTailscaleHere } from './useTailscale';
import { VoiceSection } from './VoiceSection';
import { WhombatNameCard } from './WhombatNameCard';
import { WHATS_NEW_URL, whatsNewRow } from './whatsNew';

/** While the status is read, or when it can't be, the page says so in its place. */
function StatusGate({
  status,
  error,
  reload,
  children,
}: {
  status: ApplianceStatus | null;
  error: boolean;
  reload: () => void;
  children: (status: ApplianceStatus) => ReactNode;
}) {
  const { rawLocale } = useI18n();
  if (error) return <ErrorState text={managedText(rawLocale).loadError} onRetry={reload} />;
  if (!status) return <Loading />;
  return <>{children(status)}</>;
}

type Lists = Pick<OverviewFacts, 'endpoints'>;

/**
 * What NEEDS YOU and AT A GLANCE are made of besides the status: your devices. Null until it answered, so the
 * page shows at once rather than rows (and buttons) moving in under a finger; one that can't be read is left out
 * rather than guessed, and a later read that fails keeps what was shown.
 */
function useOverviewLists() {
  const { session } = useManagedOrThrow();
  const [lists, setLists] = useState<Lists | null>(null);
  const load = useCallback(() => {
    const read = <R,>(work: Promise<R>) => work.catch(() => null);
    void read(sessionOps.endpointsList(session)).then((endpoints) =>
      setLists((prev) => ({ endpoints: endpoints?.endpoints ?? prev?.endpoints ?? null })),
    );
  }, [session]);
  useEffect(load, [load]);
  return { lists, reload: load };
}

/** How it's doing on a Whombat; `after` is the page's own rows under it (Running). */
export function ManagedStatus({ after }: { after?: ReactNode }) {
  const { rawLocale } = useI18n();
  const T = thisWhombatText(rawLocale);
  const navigation = useAppNavigation();
  const managed = useManagedOrThrow();
  const { status, error, reload } = useApplianceStatus();
  const { lists, reload: reloadLists } = useOverviewLists();
  const { timeZone } = useBurrowBase();
  const agent = useAgentWords().name;
  // The box's own screen: its unlock request on top.
  const desk = useDeskApi();
  // The screen's top bar gets the Whombat's name when this opens.
  useDeskNameSync(desk, useDesk(desk).data);
  const qc = useQueryClient();

  // Back from a page: read again, quietly, so what was fixed leaves NEEDS YOU.
  const focused = useIsFocused();
  const seen = useRef(false);
  useEffect(() => {
    if (!focused) return;
    if (!seen.current) {
      seen.current = true;
      return;
    }
    reload();
    reloadLists();
    void qc.invalidateQueries({ queryKey: DESK_QUERY_KEY });
  }, [focused, reload, reloadLists, qc]);

  // Offer the same setup here; Backups explains where to finish when this phone cannot use passkeys.
  const tap = useBackupPasskeyTap();
  const refreshPasskey = tap?.refresh;
  useEffect(() => {
    if (focused) void refreshPasskey?.();
  }, [focused, refreshPasskey]);
  // While the passkey is asked the button says so, and what came of it stays under it (the strip's note passes).
  const touching = tap?.busy ?? false;
  const touchSaid = tap?.note ?? null;
  const open = (name: string, params?: object) =>
    (navigation.navigate as (name: string, params?: object) => void)(name, params);
  const go = (step: WhombatStep) => {
    if (step.to === 'kit') return managed.onKit ? managed.onKit() : open('WhombatBackups');
    if (step.to === 'passkey') {
      if (!tap) return open('WhombatBackups');
      if (touching) return;
      void tap().then(() => {
        reload();
        reloadLists();
      });
      return;
    }
    open(step.to, step.params);
  };

  if (error) return <ErrorState text={managedText(rawLocale).loadError} onRetry={reload} />;
  if (!status || !lists) return <Loading />;
  const overview = whombatOverview(
    overviewInput({
      status,
      ...lists,
      passkeys: tap?.view ?? null,
      app: Constants.expoConfig?.version ?? null,
      timeZone,
      agent,
      locale: rawLocale,
    }),
  );
  const needs = needsRows(overview, rawLocale);
  const glance = glanceRows(overview, rawLocale);
  return (
    <>
      <DeskUnlockCard api={desk} />
      {needs.length > 0 ? (
        <Card label={T.needsYou}>
          {needs.map((row, i) => (
            <NeedsYouRow
              key={row.key}
              row={row}
              first={i === 0}
              onPress={() => go(row.step)}
              {...(row.step.to === 'passkey' && {
                busy: touching,
                buttonLabel: tap?.label,
                said: touchSaid,
              })}
            />
          ))}
        </Card>
      ) : null}
      {/* How it's doing: live while this page is in front; the charts folded. */}
      <HostStatusSection />
      {glance.length > 0 ? (
        <Card label={T.glance}>
          {glance.map((row, i) => (
            <LinkRow
              key={row.key}
              first={i === 0}
              dot={row.dot}
              title={row.title}
              meta={row.meta}
              label={row.label}
              onPress={() => go(row.step)}
            />
          ))}
        </Card>
      ) : null}
      {after}
    </>
  );
}

/**
 * A NEEDS YOU row: the dot, the title and its line, and under them the one button that fixes it. The dot is
 * the title's colour only (the title says what is wrong), so TalkBack reads the words and the button.
 */
function NeedsYouRow({
  row,
  first,
  onPress,
  busy = false,
  buttonLabel,
  said = null,
}: {
  row: NeedsRow;
  first: boolean;
  onPress: () => void;
  /** The step is under way (the passkey's touch): the button waits and says so. */
  busy?: boolean;
  buttonLabel?: string;
  /** What the step said when it ended, under the button. */
  said?: string | null;
}) {
  const { rawLocale } = useI18n();
  const theme = useTheme();
  return (
    <View
      style={{
        flexDirection: 'row',
        gap: 12,
        paddingVertical: 14,
        paddingHorizontal: 16,
        borderTopWidth: first ? 0 : 1,
        borderTopColor: theme.colors.line,
      }}
    >
      <View
        accessible
        accessibilityRole="image"
        accessibilityLabel={thisWhombatText(rawLocale).dotLabels[row.dot]}
        style={{
          width: 8,
          height: 8,
          borderRadius: 4,
          marginTop: 7,
          backgroundColor: dotColor(theme, row.dot),
        }}
      />
      <View style={{ flex: 1, gap: 3 }}>
        <Text size={15} weight={500} lh={1.35}>
          {row.title}
        </Text>
        {row.meta ? (
          <Text size={12} mono lh={1.45} color={theme.colors.mut}>
            {row.meta}
          </Text>
        ) : null}
        <Button
          label={buttonLabel ?? row.button}
          variant="secondary"
          busy={busy}
          onPress={onPress}
          style={{ alignSelf: 'flex-start', paddingHorizontal: 16, marginTop: 9 }}
        />
        {said ? (
          <Text size={13} lh={1.45} color={theme.colors.mut} accessibilityLiveRegion="polite">
            {said}
          </Text>
        ) : null}
      </View>
    </View>
  );
}

/**
 * Device and network on a Whombat: NETWORK (cable, Wi‑Fi; See hardware opens the machine), then Remote access, folded
 * until asked for: REACH — this phone's connection with the Whombat's fingerprint and Whombat Link — TAILSCALE once
 * (REACH leaves its row to it where the Whombat answers it), and a community box's mail server.
 */
export function ManagedNetwork() {
  const { rawLocale } = useI18n();
  const navigation = useAppNavigation();
  const managed = useManagedOrThrow();
  const { status } = useApplianceStatus();
  const machine = useMachineHere();
  const reach = usePhoneReach(managed.session);
  const tailscale = useTailscaleHere();
  const mail = useMailHere();
  const T = managedText(rawLocale);
  const page = settingsPageWords('', rawLocale).network.title;
  // The address the box reports is what the next connection dials, also when it moved while this phone was connected.
  const seen = managed.ownAddressSeen;
  const own = status?.ownAddress;
  useEffect(() => {
    if (own) seen?.(own);
  }, [seen, own]);
  return (
    <>
      <NetworkSection
        machine={machine}
        onHardware={() => navigation.navigate('WhombatHardware', { back: page })}
        onRepoint={() => navigation.navigate('RepointServers')}
      />
      {/* Remote access, folded: how it is reached (this phone's connection and Whombat Link), Tailscale and a
          community box's mail server. */}
      <RemoteAccess>
        {/* How it is reached: this phone's connection and Whombat Link. The licence shows nothing. */}
        <ReachCard
          session={managed.session}
          reach={reach}
          tailscaleRow={tailscale === null}
          connection={{
            ok: managed.connection.status === 'open',
            title: managed.applianceName ?? mobileTranslator(rawLocale).t('managed2.about.yourWhombat'),
            meta: `${T.connected} · ${T.fingerprint(managed.applianceFingerprint)}`,
          }}
        />
        <TailscaleSection
          here={tailscale}
          second={
            !!reach.reach?.link && linkRowView(reach.reach.link, { offerLink: OFFER_LINK }).keep !== null
          }
        />
        {mail ? <MailSection here={mail} /> : null}
      </RemoteAccess>
    </>
  );
}

/** A row that opens Remote access in place: how the Whombat is reached from elsewhere. */
function RemoteAccess({ children }: { children: ReactNode }) {
  const { t } = useMobileT();
  const theme = useTheme();
  const [open, setOpen] = useState(false);
  const title = t('settings3.network.remote');
  return (
    <View style={{ gap: 14 }}>
      <PlaceCard>
        <Touchable
          onPress={() => setOpen((o) => !o)}
          feedback="wash"
          accessibilityRole="button"
          accessibilityState={{ expanded: open }}
          accessibilityLabel={`${title}, ${t('settings3.network.remoteLine')}`}
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            gap: 14,
            minHeight: 64,
            paddingVertical: 12,
            paddingHorizontal: 16,
          }}
        >
          <Globe size={20} color={theme.colors.ink2} />
          <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
            <Text size={16} weight={600}>
              {title}
            </Text>
            <Text size={13.5} lh={1.4} color={theme.colors.ink2}>
              {t('settings3.network.remoteLine')}
            </Text>
          </View>
          {open ? (
            <ChevronUp size={18} color={theme.colors.mut} />
          ) : (
            <ChevronDown size={18} color={theme.colors.mut} />
          )}
        </Touchable>
      </PlaceCard>
      {open ? children : null}
    </View>
  );
}

/** The platforms with a client security floor. */
function floors(status: ApplianceStatus): { platform: string; minBuild: number }[] {
  return Object.entries(status.clientFloor ?? {})
    .filter(([, n]) => typeof n === 'number' && n > 0)
    .map(([platform, minBuild]) => ({ platform, minBuild: minBuild as number }));
}

/**
 * Updates on a Whombat: how its updates stand (waiting, failed, the last one with what it brought), Install for
 * the one waiting for the owner's yes and Check (check-for-updates.md), Ask before
 * updating, Updates from (Production or Beta) and the oldest app builds let in; under More options Keep server
 * agents up to date.
 */
export function ManagedUpdates() {
  const { rawLocale } = useI18n();
  const { t: tMobile } = useMobileT();
  const updateTextHere = updateText(rawLocale);
  const managed = useManagedOrThrow();
  // An update the owner just started shows up a moment later: asked every few seconds until it does.
  const [expectUntil, setExpectUntil] = useState(0);
  const { status, error, reload } = useApplianceStatus({ expectUntil });
  const follow = useUpdateFollow(status?.update, managed.session);
  const { timeZone } = useBurrowBase();
  const updates = status
    ? updateView(status, { timeZone, locale: rawLocale })
    : { rows: [], summaryOf: null, pollMs: null };
  const summary = useReleaseSummary(updates.summaryOf);
  const agents = useAgentUpdatesShown();
  const [installing, setInstalling] = useState<string | null>(null);
  const install = (release: string) => {
    setInstalling(release);
    sessionOps.applianceUpdateInstall(managed.session, release).then(
      () => {
        showNotice(updateTextHere.installing);
        setExpectUntil(Date.now() + UPDATE_EXPECT_MS);
        reload();
      },
      (e) => {
        setInstalling(null);
        Alert.alert(
          tMobile('managed.that-didnt-go-through'),
          e instanceof OperationError ? e.message : updateTextHere.failed,
        );
        reload();
      },
    );
  };
  // “Check for updates”: the box looks now instead of at its next hourly look.
  const [checking, setChecking] = useState(false);
  const canCheck = hasUpdateCheck(useSessionProtocol());
  const check = () => {
    setChecking(true);
    sessionOps
      .applianceUpdateCheck(managed.session)
      .then(
        ({ outcome }) => {
          const text = updateCheckNotice(outcome, status?.update?.askFirst, rawLocale);
          // The box said no: that is a failure the person taps away, not a note that goes by itself.
          if (outcome === 'refused') showFailure(text, rawLocale);
          else showNotice(text);
          if (outcome === 'found') setExpectUntil(Date.now() + UPDATE_EXPECT_MS);
        },
        (e) => showFailure(e instanceof OperationError ? e.message : updateTextHere.failed, rawLocale),
      )
      .finally(() => {
        setChecking(false);
        reload();
      });
  };
  const T = managedText(rawLocale);
  return (
    <StatusGate status={status} error={error} reload={reload}>
      {(s) => {
        const floor = floors(s);
        return (
          <>
            {/* Kept while an update is followed: a box just back from its restart says how it went a moment later. */}
            {s.update || follow ? (
              <Card label={T.updates}>
                {follow ? <UpdateProgressRow follow={follow} /> : null}
                {updates.rows.map((row, i) =>
                  // While it moves the progress says what the first row would, step by step; once done “Up to date” is back.
                  follow && follow.step !== 'done' && i === 0 ? null : (
                    <Row
                      key={row.title}
                      first={i === 0}
                      {...(row.dot ? { dot: row.dot } : {})}
                      title={row.title}
                      meta={
                        row.lastUpdate && summary ? [row.meta, summary].filter(Boolean).join(' · ') : row.meta
                      }
                      action={
                        row.action === 'install' && row.release ? (
                          <Button
                            label={updateTextHere.install}
                            busy={installing === row.release}
                            onPress={() => row.release && install(row.release)}
                          />
                        ) : i === 0 && canCheck ? (
                          <Button
                            label={versionText(rawLocale).check}
                            accessibilityLabel={updateTextHere.check}
                            variant="secondary"
                            // Not `busy`: a spinner for the label would narrow the button under the finger.
                            disabled={checking}
                            onPress={check}
                          />
                        ) : undefined
                      }
                    />
                  ),
                )}
                {/* “Ask before updating”. */}
                <AskFirstRow status={s} onChanged={reload} />
                {/* “When to update”: any time, or the hours. */}
                <UpdateWindowRow status={s} onChanged={reload} />
                {/* “Updates from”: Production or Beta. */}
                <ChannelRow session={managed.session} />
                {floor.length > 0 ? (
                  <Row dot="mut" title={T.clientFloor} meta={T.clientFloorMeta(floor)} />
                ) : null}
              </Card>
            ) : null}
            {agents ? (
              <MoreOptions>
                <Card>
                  <AgentUpdatesSwitchRow first />
                </Card>
              </MoreOptions>
            ) : null}
          </>
        );
      }}
    </StatusGate>
  );
}

/** Voice and devices on a Whombat: voice typing, Bluetooth and a row to the machine's every part. */
export function ManagedHardware() {
  const navigation = useAppNavigation();
  const { rawLocale } = useI18n();
  const voice = useVoiceApi();
  const machine = useMachineHere();
  const page = settingsPageWords('', rawLocale).hardware.title;
  const hardware = () => navigation.navigate('WhombatHardware', { back: page });
  return (
    <>
      <VoiceSection api={voice} />
      <BluetoothSection machine={machine} onHardware={hardware} />
      {/* Where the machine has a battery: the level it stops charging at while plugged in. */}
      <BatterySection />
      <HardwareSummary machine={machine} onOpen={hardware} />
    </>
  );
}

/**
 * Help and about on a Whombat: REMOTE HELP (a Whombat Link feature; a box before Link keeps the old rule), a report to the Whombat Team, DIAGNOSTICS, then the VERSION with What's new and the licence, what this
 * Whombat turns off and this phone's fingerprint.
 */
export function ManagedHelp() {
  const { rawLocale } = useI18n();
  const theme = useTheme();
  const navigation = useAppNavigation();
  const managed = useManagedOrThrow();
  const { status, error, reload } = useApplianceStatus();
  const { timeZone, slug } = useBurrowBase();
  const agent = useAgentWords().name;
  const reports = useTeamReportsEntry(slug);
  const remoteHelp = useRemoteHelpHere();
  const reach = usePhoneReach(managed.session);
  const linkState = reach.reach?.link?.state;
  const remoteHelpShown =
    reach.reach === undefined
      ? false
      : reach.reach?.link
        ? linkState === 'on' || linkState === 'grace'
        : !managed.community;
  const page = settingsPageWords('', rawLocale).help.title;
  const reportWords = teamReportWords(rawLocale);
  const T = managedText(rawLocale);
  return (
    <StatusGate status={status} error={error} reload={reload}>
      {(s) => {
        const policy = Object.entries(s.policy).filter(([, p]) => !p.available);
        // The licence's line (“Whombat plan · Active”), the shared Overview's.
        const plan = whombatOverview(
          overviewInput({
            status: s,
            endpoints: null,
            passkeys: null,
            app: null,
            timeZone,
            agent,
            locale: rawLocale,
          }),
        ).glance.find((g) => g.key === 'plan');
        return (
          <>
            <WhombatNameCard />
            {remoteHelpShown ? (
              <RemoteHelpSummary here={remoteHelp} onOpen={() => navigation.navigate('WhombatRemoteHelp')} />
            ) : null}
            {reports ? (
              <Card>
                <LinkRow
                  first
                  title={reportWords.entry}
                  body={reportWords.intro}
                  label={`${reportWords.entry}. ${reportWords.intro}`}
                  onPress={() => navigation.navigate('TeamReports', { back: page })}
                />
              </Card>
            ) : null}
            <DiagnosticsCard />
            <VersionCard runtime={s.appliance.runtimeVersion} hermes={s.appliance.hermes}>
              {s.update ? (
                // What changed lately, on the web app's page (public, so the browser opens it).
                <LinkRow
                  title={whatsNewRow(rawLocale).title}
                  body={whatsNewRow(rawLocale).body}
                  label={whatsNewRow(rawLocale).label}
                  onPress={() => void openSignInPage(WHATS_NEW_URL)}
                />
              ) : null}
              {plan ? <Row dot={plan.dot} title={plan.title} meta={plan.meta ?? null} /> : null}
            </VersionCard>
            {policy.length > 0 ? (
              <Card label={thisWhombatText(rawLocale).turnedOff}>
                {policy.map(([key, p], i) => (
                  <Row key={key} first={i === 0} dot="mut" title={p.reason ?? key} />
                ))}
              </Card>
            ) : null}
            <Text size={12} mono color={theme.colors.mut} style={{ paddingHorizontal: 6 }}>
              {mobileTranslator(rawLocale).t('managed2.about.thisPhone', {
                fingerprint: T.fingerprint(managed.deviceFingerprint),
              })}
            </Text>
          </>
        );
      }}
    </StatusGate>
  );
}
