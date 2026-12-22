/** Each section keeps the Home box's role and version checks. Only the open section mounts its controls. */
import { Link } from '@tanstack/react-router';
import { WhombatLogo } from '@whombat/brand/logo';
import {
  type HomeBoxSettingsRowsView,
  homeBoxChannelChoice,
  homeBoxSettingsRows,
  homeBoxWords,
  homeMaintenanceSpoken,
  homeRulesSpoken,
  homeUpdateChannelSpoken,
} from '@whombat/client/home-box';
import { useHomeBoxSettings } from '@whombat/client/home-box/react';
import {
  fillWords,
  homeBoxAppWords,
  homeBoxName,
  homeCamerasSpoken,
  homeDashboardWords,
  homeDiscoverySpoken,
  homeMayAsk,
  homeMoveSpoken,
  homeNotifySpoken,
  homePowers,
  homePresenceSpoken,
  homeRemoteHelpApi,
  homeRemoteHelpSpoken,
  homeRoleView,
  homeSafetySpoken,
  householdSpoken,
  type OwnLinkView,
} from '@whombat/client/home-box-app';
import {
  useHomeDirectUpdatesOn,
  useHomeInternetUpdates,
  useHomePlace,
  useHomeUpdatesChannelSet,
} from '@whombat/client/home-box-app/react';
import { accountPageWords } from '@whombat/client/managed';
import { useId, useMemo } from 'react';
import { cx } from '../../components/cx';
import { SegmentedControl } from '../../components/SegmentedControl';
import { useToast } from '../../components/Toast';
import { Toggle } from '../../components/Toggle';
import { useLocaleWords } from '../../i18n/localeWords';
import { useWebI18n } from '../../i18n/provider';
import { PASSKEYS, webAuthnExists } from '../../managed/passkeyEnv';
import { AccessSetupHere } from '../homeAccess/AccessSetup';
import { HomeAlarmSetupHere } from '../homeBox/HomeAlarmSetup';
import hb from '../homeBox/HomeBox.module.css';
import { BackupsRow, ControlRow } from '../homeBox/HomeBoxSetup';
import { PlaceSettingsRow } from '../homeBox/HomeManage';
import { HomeSafetySetupHere } from '../homeBox/HomeSafetySetup';
import { HouseholdCameraAccessHere } from '../homeBox/HouseholdCameraAccess';
import { HouseholdSettings } from '../homeBox/HouseholdSettings';
import { LivePeople } from '../homeDashboards/DashboardPeople';
import { RemoteHelpPanel } from '../settings/RemoteHelpSection';
import { type HomeBoxHere, useHomeBoxEntries, useHomeBoxHere, useHomeFrameSwitch } from './context';
import { openAccountPage, useHomeFrameAccount } from './frameAccount';
import { HomeAppSensorsCard, homeAppSensorsShown } from './HomeAppSensors';
import { HomeAssistantSettingsRow } from './HomeAssistantRow';
import { HomeBackupsRow } from './HomeBackupsRow';
import { BrowserStart, PhoneSettings } from './HomeDeviceSettings';
import { HomeMigrateSettingsRows } from './HomeMigrateParts';
import { HomeNotifySection } from './HomeNotifyParts';
import { HomeOnlineAccountsCard, homeOnlineAccountsShown } from './HomeOnlineAccounts';
import s from './HomePeoplePage.module.css';
import { HomePresenceInputsCard, homePresenceInputsShown } from './HomePresenceInputs';
import { canRenameHome, HomeRenameButton } from './HomeRename';
import { HomeSettingsDirectory } from './HomeSettingsDirectory';
import { HomeVoiceCard, homeVoiceShown } from './HomeVoice';
import { HomeWeatherPage, homeWeatherShown, useWeatherHere } from './HomeWeatherPage';
import { HomeWhatsNewRow } from './HomeWhatsNewRow';
import { PendingCode, useOwnLinkSwitch } from './OwnLinkParts';
import { pageHomePasskeyRpId } from './passkey';

/** `NHZRP 4ZBFM 2NR2L`: the part of a key's fingerprint people compare. */
function shortKey(fingerprint: string): string {
  return fingerprint.split('-').slice(0, 3).join(' ');
}

export function HomeBoxSettingsPage() {
  const here = useHomeBoxHere();
  if (!here) return null;
  return (
    <div className={s.scroll}>
      <Settings key={here.box} here={here} />
    </div>
  );
}

function Settings({ here }: { here: HomeBoxHere }) {
  const { tag, t, locale } = useWebI18n();
  const words = useMemo(() => homeBoxAppWords(tag), [tag]);
  const b = useLocaleWords(homeBoxWords).box;
  const w = words.settings;
  const role = here.role;
  const powers = role ? homePowers(role) : { setUp: false, decide: false };
  // The Home box's own rows are an admin's: a member never asks for them.
  const settings = useHomeBoxSettings(here.api, powers.setUp && here.state.phase === 'open');
  // From 2.23 the move says what Home does with the devices: it switches them, or only reads them until Take over.
  const rows = settings.data
    ? homeBoxSettingsRows(settings.data, { locale: tag }, homeMoveSpoken(here.version))
    : null;
  const version = settings.data?.homeBox.version ?? null;
  const key = shortKey(here.entry.fingerprint);
  const titleId = useId();
  const roleView = role ? homeRoleView(role, tag) : null;
  const household = householdSpoken(here.version?.major === 2 ? here.version.minor : null);

  const { state } = here;
  const online = state.phase === 'open';
  const notify = online && homeNotifySpoken(state.api);
  const name = homeBoxName(here.entry);
  const details = (
    <section className={hb.card} aria-labelledby={titleId} data-home-box-about="">
      <div className={hb.head}>
        <span className={hb.tile} aria-hidden="true">
          <WhombatLogo product="home" height={17} />
        </span>
        <span className={hb.headText}>
          <h2 id={titleId} className={hb.headTitle}>
            {homeBoxName(here.entry)}
          </h2>
          <small className={hb.headMeta}>
            {version ? fillWords(w.aboutLine, { version, key }) : fillWords(w.aboutNoVersion, { key })}
          </small>
        </span>
        {/* Owners and admins rename the home here; the name menu shows the new name at once. */}
        {canRenameHome(here) ? <HomeRenameButton here={here} name={homeBoxName(here.entry)} /> : null}
      </div>
      <dl className={hb.rows}>
        {role && roleView ? (
          <div className={hb.row} data-home-box-row="you">
            <dt className={hb.rowLabel}>{words.people.you}</dt>
            <dd className={hb.rowText}>
              {fillWords(w.you, { role: words.roles.asWord[role] })}
              <small className={hb.rowSmall}>{roleView.line}</small>
            </dd>
          </div>
        ) : null}

        {powers.setUp && rows ? <PlaceSettingsRow here={here} /> : null}
        {!household ? <YourPasskeyRow here={here} /> : null}
      </dl>
    </section>
  );
  const connections =
    powers.setUp && online ? (
      <>
        <div className={hb.card}>
          <dl className={hb.rows}>
            {powers.decide ? <OwnLinkRows here={here} /> : null}
            <HomeMigrateSettingsRows here={here} />
          </dl>
        </div>
        {homeOnlineAccountsShown(here) ? <HomeOnlineAccountsCard key={here.box} here={here} /> : null}
        {homeVoiceShown(here) ? <HomeVoiceCardWithZone here={here} locale={tag} /> : null}
      </>
    ) : null;
  const maintenance = (
    <div className={hb.card}>
      <dl className={hb.rows}>
        {powers.setUp && rows && settings.data ? (
          <>
            {/* The owner chooses the channel (2.2); everyone else reads which it is. */}
            {powers.decide && here.state.phase === 'open' && homeUpdateChannelSpoken(here.state.api) ? (
              <UpdatesChannelRow here={here} rows={rows} label={b.updates} />
            ) : (
              <div className={hb.row} data-home-box-row="updates">
                <dt className={hb.rowLabel}>{b.updates}</dt>
                <dd className={hb.rowText}>{rows.updates}</dd>
              </div>
            )}
            {powers.decide && here.state.phase === 'open' && homeMaintenanceSpoken(here.state.api) ? (
              <InternetUpdatesRow here={here} />
            ) : null}
            {/* The recovery code and restoring a backup are the owner's. */}
            {powers.decide && here.state.phase === 'open' ? (
              homeMaintenanceSpoken(here.state.api) ? (
                <HomeBackupsRow key={here.box} here={here} settings={settings.data} last={rows.backupLast} />
              ) : (
                <BackupsRow settings={settings.data} text={rows.backups} last={rows.backupLast} />
              )
            ) : null}
          </>
        ) : null}
        <HomeWhatsNewRow />
      </dl>
    </div>
  );
  const rooms = (
    <>
      <div className={hb.card}>
        <dl className={hb.rows}>
          {household ? (
            <div className={hb.row}>
              <dt className={hb.rowLabel}>
                <Link to={`${here.base}/rooms` as never} className={hb.rowAction}>
                  {t('homeSettings.openRooms')}
                </Link>
              </dt>
              <dd className={hb.rowText}>
                <Link to={`${here.base}/devices` as never} className={hb.rowAction}>
                  {t('homeSettings.openDevices')}
                </Link>
              </dd>
            </div>
          ) : null}
        </dl>
      </div>
      {household ? <HouseholdSettings here={here} part="setup" /> : null}
    </>
  );
  const last = settings.data?.backups.last;
  const summary =
    settings.data?.updates.state === 'up_to_date'
      ? [
          t('homeSettings.ok'),
          powers.decide && last
            ? t('homeSettings.backup', {
                when: new Date(last.at).toLocaleString(locale, {
                  day: 'numeric',
                  month: 'short',
                  hour: '2-digit',
                  minute: '2-digit',
                }),
              })
            : null,
        ]
          .filter(Boolean)
          .join(' · ')
      : rows?.updatesState;
  const account = useHomeFrameAccount();
  const weather = useWeatherHere(here);
  const panels = {
    details,
    weather: homeWeatherShown(here, weather) ? <HomeWeatherPage here={here} /> : null,
    rooms: household ? rooms : null,
    security:
      (powers.decide && homeCamerasSpoken(here.version)) ||
      (powers.setUp && homeSafetySpoken(here.version)) ? (
        <>
          {/* The detectors first: they work for every home, before any alarm does. */}
          {powers.setUp && homeSafetySpoken(here.version) ? <HomeSafetySetupHere /> : null}
          {powers.decide && homeCamerasSpoken(here.version) ? (
            <>
              <HouseholdCameraAccessHere />
              <AccessSetupHere />
              <HomeAlarmSetupHere />
            </>
          ) : null}
        </>
      ) : null,
    control:
      powers.decide && online ? (
        <div className={hb.card}>
          <dl className={hb.rows}>
            <ControlRow api={here.api} me={state.you.name} rules={homeRulesSpoken(state.api)} />
          </dl>
        </div>
      ) : null,
    connections,
    updates: maintenance,
    help:
      powers.decide && online && homeRemoteHelpSpoken(state.api) ? (
        <>
          <HomeRemoteHelp here={here} />
          <Link to="." search={{ section: 'connections' } as never} className={hb.rowAction}>
            {t('homeSettings.connections')}
          </Link>
        </>
      ) : null,
    alerts: notify ? <HomeNotifySection here={here} home={name} /> : null,
    sharing: homePresenceSpoken(here.version) ? (
      <LivePeople
        settings
        title={t('homeSettings.sharing')}
        ctx={{ app: here.app, w: homeDashboardWords(tag), o: { locale: tag } }}
      />
    ) : null,
    privacy: household ? (
      <>
        <HouseholdSettings here={here} part="privacy" />
        {homePresenceInputsShown(here) ? <HomePresenceInputsCard here={here} /> : null}
        {account ? (
          <div className={hb.card}>
            <dl className={hb.rows}>
              <YourPasskeyRow here={here} />
            </dl>
          </div>
        ) : null}
      </>
    ) : null,
    assistant:
      online && homeMayAsk(role) ? (
        <div className={hb.card}>
          <dl className={hb.rows}>
            <HomeAssistantSettingsRow here={here} />
          </dl>
        </div>
      ) : null,
    web:
      notify || household ? (
        <>
          {household ? <BrowserStart here={here} /> : null}
          {notify ? <HomeNotifySection here={here} home={name} scope="web" /> : null}
        </>
      ) : null,
    android: notify ? (
      <PhoneSettings here={here} platform="android">
        {homeAppSensorsShown(here) ? <HomeAppSensorsCard here={here} /> : null}
        {household ? <HouseholdSettings here={here} part="widgets" /> : null}
      </PhoneSettings>
    ) : null,
    ios: notify ? <PhoneSettings here={here} platform="ios" /> : null,
  };
  return (
    <div className={cx(s.page, s.pageWide)} data-home-box-settings="">
      <HomeSettingsDirectory here={here} panels={panels} updateHint={powers.setUp ? summary : undefined} />
    </div>
  );
}

/** Passes the Home box's own time zone to `HomeVoiceCard` so pairing expiry times match the home's clock. */
function HomeVoiceCardWithZone({ here, locale }: { here: HomeBoxHere; locale: string | undefined }) {
  const placeSpoken = here.state.phase === 'open' && homeDiscoverySpoken(here.state.api);
  const timeZone = useHomePlace(here.app, placeSpoken).data?.timeZone;
  return <HomeVoiceCard here={here} o={timeZone ? { locale, timeZone } : { locale }} />;
}

/**
 * Your passkey is the person's, not the home's: one row here, opening it on the account page, where it is set up and
 * removed for every box at once.
 */
function YourPasskeyRow({ here }: { here: HomeBoxHere }) {
  const { tag } = useWebI18n();
  const a = useMemo(() => accountPageWords(tag).passkey, [tag]);
  const account = useHomeFrameAccount();
  const whombats = useHomeFrameSwitch();
  const homes = useHomeBoxEntries(here.hub).length;
  if (!account) return null;
  return (
    <div className={cx(hb.row, hb.rowWithAction)} data-home-box-row="passkey">
      <dt className={hb.rowLabel}>{a.section}</dt>
      <dd className={hb.rowText}>{a.opens({ whombats: whombats?.snapshots().length ?? 0, homes })}</dd>
      <div className={hb.rowActions}>
        <button
          type="button"
          className={hb.rowAction}
          aria-label={a.manageLabel}
          data-home-your-passkey=""
          onClick={() => openAccountPage('passkey')}
        >
          {a.manage}
        </button>
      </div>
    </div>
  );
}

/** Remote help on this Whombat Home: the card of a Whombat's Settings, over the Home box's own calls. */
function HomeRemoteHelp({ here }: { here: HomeBoxHere }) {
  const api = useMemo(
    () => homeRemoteHelpApi(here.app, { boxPeerId: here.box, rpId: pageHomePasskeyRpId() }),
    [here.app, here.box],
  );
  return (
    <RemoteHelpPanel
      api={api}
      platform={webAuthnExists() ? PASSKEYS : null}
      endpoint={api.endpoint}
      box="home"
    />
  );
}

/**
 * The owner's switch for the Home box's own Link: on, the Home box connects to Whombat's relay itself and gets its own
 * address, where the person's apps and their Whombats elsewhere reach it. While the Link waits to be added to the
 * owner's Whombat account, its code shows under it with a way to the account's Link page, which adds it there.
 */
function OwnLinkRows({ here }: { here: HomeBoxHere }) {
  const { tag } = useWebI18n();
  const words = useMemo(() => homeBoxAppWords(tag), [tag]);
  const toast = useToast();
  const labelId = useId();
  const { hub, box } = here;
  const directUpdates = useHomeDirectUpdatesOn(here.app);
  const { read, set, view, lines, on } = useOwnLinkSwitch({
    app: here.app,
    hub,
    box,
    carried: false,
  });
  return (
    <>
      <OwnLinkSwitch
        labelId={labelId}
        view={view}
        on={on}
        getUpdates={directUpdates ? null : lines.getUpdates}
        disabled={!read.data || set.isPending}
        onChange={(next) =>
          set.mutate({ on: next }, { onError: () => toast.show(words.settings.ownLinkFailed) })
        }
      />
      {lines.pending ? <PendingCode box={box} pending={lines.pending} words={words} /> : null}
    </>
  );
}

function OwnLinkSwitch({
  labelId,
  view,
  on,
  getUpdates,
  disabled,
  onChange,
}: {
  labelId: string;
  view: OwnLinkView;
  on: boolean;
  getUpdates: string | null;
  disabled: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <div className={cx(hb.row, hb.switchRow)} data-home-box-row="own-link">
      <dt id={labelId} className={hb.rowLabel}>
        {view.label}
      </dt>
      <dd className={hb.rowText} aria-live="polite">
        <b className={hb.rowLead}>{view.lead}</b> {view.text}
        {view.note ? (
          <small className={hb.rowSmall} data-home-own-link-state="">
            {view.note}
          </small>
        ) : null}
        {view.finish ? <small className={hb.rowSmall}>{view.finish}</small> : null}
        {getUpdates ? (
          <small className={cx(hb.rowSmall, s.getUpdates)} data-home-own-link-updates="">
            {getUpdates}
          </small>
        ) : null}
      </dd>
      <Toggle
        checked={on}
        disabled={disabled}
        aria-labelledby={labelId}
        onCheckedChange={onChange}
        data-home-own-link=""
      />
    </div>
  );
}

/**
 * The owner's Updates row (HOM-109): how the updates stand, and the choice of channel, Production or Beta, as This
 * Whombat's own “Updates from” row offers it. Moving to Production never installs an older version.
 */
function UpdatesChannelRow({
  here,
  rows,
  label,
}: {
  here: HomeBoxHere;
  rows: HomeBoxSettingsRowsView;
  label: string;
}) {
  const { tag } = useWebI18n();
  const choice = useMemo(() => homeBoxChannelChoice({ locale: tag }), [tag]);
  const toast = useToast();
  const ids = useId();
  const set = useHomeUpdatesChannelSet(here.app);
  // While the change goes, the choice stands where it was put.
  const channel = set.isPending && set.variables ? set.variables.channel : rows.channel;
  return (
    <div className={cx(hb.row, hb.switchRow)} data-home-box-row="updates">
      <dt id={`${ids}-label`} className={hb.rowLabel}>
        {label}
      </dt>
      <dd className={hb.rowText} aria-live="polite">
        {rows.updatesState}
        <small id={`${ids}-note`} className={hb.rowSmall} data-home-channel-note="">
          {choice.note}
        </small>
      </dd>
      <SegmentedControl
        size="sm"
        role="radiogroup"
        label={choice.label}
        describedBy={`${ids}-note`}
        disabled={set.isPending}
        value={channel}
        onChange={(next) => {
          if (next === rows.channel) return;
          set.mutate(
            { channel: next },
            {
              onSuccess: (u) => toast.show(choice.switched(u.channel)),
              onError: () => toast.show(choice.failed),
            },
          );
        }}
        options={choice.options}
      />
    </div>
  );
}

function InternetUpdatesRow({ here }: { here: HomeBoxHere }) {
  const label = useId();
  const b = useLocaleWords(homeBoxWords).box;
  const { read, set } = useHomeInternetUpdates(here.app, true);
  if (!read.data?.available && !read.isError) return null;
  return (
    <div className={cx(hb.row, hb.switchRow)} data-home-box-row="internet-updates">
      <dt id={label} className={hb.rowLabel}>
        {b.internetUpdates}
      </dt>
      <dd className={hb.rowText} aria-live="polite">
        {b.internetNote}
        {set.isError || read.isError ? (
          <small role="alert" className={hb.problem}>
            {b.channelFailed}
          </small>
        ) : null}
      </dd>
      <Toggle
        checked={read.data?.on ?? false}
        disabled={!read.data?.available || set.isPending || read.isFetching}
        aria-labelledby={label}
        onCheckedChange={(on) => set.mutate({ on })}
      />
    </div>
  );
}
