/**
 * A shared Home box's Settings page (docs/decisions/home.md): the Home box itself (the home's name, its version when it
 * says it, its key), the person's role there, and for those who set the home up the Home box's own rows, as Settings →
 * This Whombat → Whombat Home showed them: what it reads (with Change), its updates, and for the owner its backups and
 * recovery code, and for the owner first the Control switch that pauses all control, then the switch for the Home box's
 * own Link, with the code that adds it to their Whombat account while that waits; then, for owners and admins, the Home
 * Assistant the home moves from and where that move stands (HomeMigrateParts.tsx). For the owner of a Home box at
 * Home API 2.7, remote help follows: Whombat support let in for a while, as on a Whombat's Settings, once its own Link
 * is on. From Home API 2.8 everyone has Phone messages: this browser, their phones and browsers on the Home box and what
 * they hear about. From Home API 2.13 the household's part leads: the person's privacy, the setup Home lets them do
 * and this device (HouseholdSettings.tsx). Everything goes through the person's own sealed session (`useHomeApi`).
 */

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
  homeDiscoverySpoken,
  homeNotifySpoken,
  homePowers,
  homeRemoteHelpApi,
  homeRemoteHelpSpoken,
  homeRoleView,
  householdSpoken,
  type OwnLinkView,
} from '@whombat/client/home-box-app';
import {
  useHomeDirectUpdatesOn,
  useHomeInternetUpdates,
  useHomePlace,
  useHomeTeaching,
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
import { HomeAlarmSetupHere } from '../homeBox/HomeAlarmSetup';
import hb from '../homeBox/HomeBox.module.css';
import { BackupsRow, ControlRow, SourcesRow } from '../homeBox/HomeBoxSetup';
import { PlaceSettingsRow } from '../homeBox/HomeManage';
import { LearningRow, TeachingStage } from '../homeBox/HomeTeaching';
import { HouseholdCameraAccessHere } from '../homeBox/HouseholdCameraAccess';
import { HouseholdSettings } from '../homeBox/HouseholdSettings';
import { RemoteHelpPanel } from '../settings/RemoteHelpSection';
import { type HomeBoxHere, useHomeBoxEntries, useHomeBoxHere, useHomeFrameSwitch } from './context';
import { openAccountPage, useHomeFrameAccount } from './frameAccount';
import { HomeAppSensorsCard, homeAppSensorsShown } from './HomeAppSensors';
import { HomeAssistantSettingsRow } from './HomeAssistantRow';
import { HomeBackupsRow } from './HomeBackupsRow';
import { HomeMigrateSettingsRows, useHomeMoveSourcesNote } from './HomeMigrateParts';
import { HomeNotifySection } from './HomeNotifyParts';
import { HomeOnlineAccountsCard, homeOnlineAccountsShown } from './HomeOnlineAccounts';
import s from './HomePeoplePage.module.css';
import { HomePresenceInputsCard, homePresenceInputsShown } from './HomePresenceInputs';
import { canRenameHome, HomeRenameButton } from './HomeRename';
import { HomeVoiceCard, homeVoiceShown } from './HomeVoice';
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
  const { tag } = useWebI18n();
  const words = useMemo(() => homeBoxAppWords(tag), [tag]);
  const b = useLocaleWords(homeBoxWords).box;
  const w = words.settings;
  const role = here.role;
  const powers = role ? homePowers(role) : { setUp: false, decide: false };
  // The Home box's own rows are an admin's: a member never asks for them.
  const settings = useHomeBoxSettings(here.api, powers.setUp && here.state.phase === 'open');
  const teaching = useHomeTeaching(here.app, here.state, tag, powers.setUp);
  // From 2.23 the move says what Home does with the devices: it switches them, or only reads them until Take over.
  const move = useHomeMoveSourcesNote(here);
  const rows = settings.data ? homeBoxSettingsRows(settings.data, { locale: tag }, move.spoken) : null;
  const version = settings.data?.homeBox.version ?? null;
  const key = shortKey(here.entry.fingerprint);
  const titleId = useId();
  const roleView = role ? homeRoleView(role, tag) : null;
  const household = householdSpoken(here.version?.major === 2 ? here.version.minor : null);

  return (
    <div className={cx(s.page, household && s.pageWide)} data-home-box-settings="">
      <TeachingStage teaching={teaching}>
        <header>
          <h1 className={s.title}>{w.title}</h1>
        </header>
        {household ? <HouseholdSettings here={here} /> : null}
        {/* A person's own phone battery sharing, from 2.27: started on the phone, shown and stopped here too. */}
        {household && homeAppSensorsShown(here) ? <HomeAppSensorsCard here={here} /> : null}
        {/* The person's own yes or no to the presence inputs bound to them, from 2.30. */}
        {household && homePresenceInputsShown(here) ? <HomePresenceInputsCard here={here} /> : null}
        {/* The owner's camera access, from 2.31: who may see pictures of which camera, and for how long. */}
        {household ? <HouseholdCameraAccessHere /> : null}
        {/* The owner's online accounts, from 2.35: what each may read, its consent, and switching it off. */}
        {household && homeOnlineAccountsShown(here) ? (
          <HomeOnlineAccountsCard key={here.box} here={here} />
        ) : null}
        {household ? <HomeAlarmSetupHere /> : null}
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
            {/* The owner's Control switch pauses all control on the Home box at once, first as on a Whombat's own. */}
            {powers.decide && here.state.phase === 'open' ? (
              <ControlRow
                api={here.api}
                me={here.state.you?.name ?? null}
                rules={homeRulesSpoken(here.state.api)}
              />
            ) : null}
            {/* Migrate from Home Assistant, for owners and admins: where it stands, and the way back into it. */}
            {powers.setUp && here.state.phase === 'open' ? <HomeMigrateSettingsRows here={here} /> : null}
            {role && roleView ? (
              <div className={hb.row} data-home-box-row="you">
                <dt className={hb.rowLabel}>{words.people.you}</dt>
                <dd className={hb.rowText}>
                  {fillWords(w.you, { role: words.roles.asWord[role] })}
                  <small className={hb.rowSmall}>{roleView.line}</small>
                </dd>
              </div>
            ) : null}
            {/* The person's assistant for this home, on this browser: the page to pick or change it. */}
            <HomeAssistantSettingsRow here={here} />
            <YourPasskeyRow here={here} />
            {/* Its own Link is the owner's: on, the Home box is reached from anywhere at its own address. */}
            {powers.decide && here.state.phase === 'open' ? <OwnLinkRows here={here} /> : null}
            {powers.setUp && rows && settings.data ? (
              <>
                <PlaceSettingsRow here={here} />
                <SourcesRow reads={rows.reads} readsNote={move.note ?? rows.readsNote} />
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
                    <HomeBackupsRow
                      key={here.box}
                      here={here}
                      settings={settings.data}
                      last={rows.backupLast}
                    />
                  ) : (
                    <BackupsRow settings={settings.data} text={rows.backups} last={rows.backupLast} />
                  )
                ) : null}
              </>
            ) : null}
            {/* What changed in Whombat Home lately: everyone's, whatever their role. */}
            <HomeWhatsNewRow />
          </dl>
        </section>
        {teaching ? <LearningRow teaching={teaching} /> : null}
        {/* Phone messages are everyone's own, from 2.8: this browser, their phones and browsers, what they hear about. */}
        {here.state.phase === 'open' && homeNotifySpoken(here.state.api) ? (
          <HomeNotifySection here={here} home={homeBoxName(here.entry)} />
        ) : null}
        {/* Voice assistants, from 2.8: owners and admins see them, the owner switches them and pairs. */}
        {homeVoiceShown(here) ? <HomeVoiceCardWithZone here={here} locale={tag} /> : null}
        {/* Remote help is the owner's, from 2.7: support reaches the Home box through its own Link. */}
        {powers.decide && here.state.phase === 'open' && homeRemoteHelpSpoken(here.state.api) ? (
          <HomeRemoteHelp here={here} />
        ) : null}
      </TeachingStage>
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
