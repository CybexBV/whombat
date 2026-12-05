/**
 * Settings' This Whombat pages (docs/decisions/settings-pages.md), each setting on one of them:
 * - **How it’s doing**: NEEDS YOU (what is wrong, each with its button; first the desk screen asking to unlock), how it
 *   is doing (the tiles, the charts, the power line), AT A GLANCE (one line per thing, a link to its page), and the
 *   row to Running where the host runs the assistant's services.
 * - **Network and access**: the cable and Wi‑Fi, how it is reached (Whombat Link), its own address, Tailscale, and the
 *   person's own mail server on a community box.
 * - **Backups**: the backups, their options and the list, the places, the recovery kit, What's protected and the
 *   backup file.
 * - **Updates**: which version runs and whether it is up to date, Ask before updating, where updates come from, the
 *   agents' updates on your servers, and when it may restart.
 * - **Screens**, where the box has a screen (or one paired) or the runtime has screens of widgets.
 * - **Voice and devices**: voice typing, Bluetooth and the machine's parts.
 * - **Help and about**: remote help, Report a problem, the diagnostics file, the version with What's new, and what
 *   this Whombat doesn't do here.
 * A Whombat is one person's: every section is theirs to change.
 */
import { Link } from '@tanstack/react-router';
import type { SettingsPageId } from '@whombat/client';
import { useDesk, useDeskScreens } from '@whombat/client/desk/react';
import {
  updateView,
  type WhombatAction,
  type WhombatItem,
  type WhombatOverview,
  whombatOverview,
} from '@whombat/client/managed';
import { useBootstrap, useProtectedSupported, useTheAgent, useVaultNetworks } from '@whombat/client/react';
import { type ApplianceStatus, sessionOps } from '@whombat/client/session';
import { agentsReachLanOn, protectedPageWords } from '@whombat/core';
import { ChevronRight } from 'lucide-react';
import { type ReactNode, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useAppServices, useCommunity } from '../../app/providers';
import { Button } from '../../components/Button';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { SectionLabel } from '../../components/SectionLabel';
import { StatusDot } from '../../components/StatusDot';
import { HERMES_WORDS, THIS_WHOMBAT_TEXT } from '../../i18n/clientWords';
import { currentLocale, useWebI18n } from '../../i18n/provider';
import { useBackupPasskeyTap } from '../../managed/backupPasskey';
import { QuietHoursSection } from '../care/QuietHoursSection';
import { DeskUnlockRow } from '../desk/DeskSection';
import { ScreenTab } from '../desk/ScreenTab';
import { type ScreenPart, screenTabShown } from '../desk/screenTab';
import { useDeskHere, useDeskUnlockHere } from '../desk/useDeskHere';
import { useDeskNameSync } from '../desk/useDeskNameSync';
import { AppLink } from '../files/AppLink';
import { HostStatusSection } from '../host';
import { BluetoothSection, HardwareSection, MailSection, NetworkSection, TailscaleSection } from '../machine';
import { OwnAddressSection } from '../machine/OwnAddressSection';
import { ReachSection } from '../machine/ReachSection';
import { useReach } from '../machine/useReach';
import { ScreensTab } from '../screens/ScreensTab';
import { TeamReportsAbout } from '../teamReports/TeamReportsAbout';
import { VoiceSection } from '../voice/VoiceSection';
import { AgentUpdatesSection } from './AgentUpdatesSwitch';
import { BackupFileSection } from './BackupFileSection';
import { BackupOffsiteSection } from './BackupOffsite';
import { BackupOverview, useBackupOptionsShown } from './BackupOverview';
import { BackupPlacesSection } from './BackupPlaces';
import {
  ApplianceLoadError,
  DiagnosticsSection,
  ManagedAbout,
  ManagedBackups,
  ManagedPolicy,
  useApplianceStatus,
  WhatsNewRow,
} from './ManagedTabs';
import { DetailCard, DetailRow, useGoToPage } from './PageParts';
import { RemoteHelpSection } from './RemoteHelpSection';
import { whombatPartPage } from './SettingsList';
import styles from './SettingsScreen.module.css';
import tw from './ThisWhombat.module.css';
import { useWhombatVersions } from './version';
import { WhombatNameSection } from './WhombatNameSection';
import { WhombatPurposeSection } from './WhombatPurposeSection';

const T = THIS_WHOMBAT_TEXT;

type Appliance = ReturnType<typeof useApplianceStatus>;
type Go = (page: SettingsPageId, hash?: string) => void;

/** Where an AT A GLANCE row goes: the plan and the version are Help and about's, the rest by their part. */
function glancePage(item: WhombatItem): SettingsPageId {
  if (item.key === 'plan' || item.key === 'version') return 'help';
  return whombatPartPage(item.part);
}

/* How it's doing ---------------------------------------------------------------------------------------------- */

export function StatusPage({
  burrow,
  running,
}: {
  burrow: string;
  running: { title: string; line: string } | null;
}) {
  const appliance = useApplianceStatus();
  const assistant = useTheAgent(burrow).words.name;
  const overview = useOverview(burrow, appliance.status, assistant);
  // The desk screen asking to unlock is one more thing that needs you.
  const desk = useDeskUnlockHere(burrow);
  // Opening This Whombat's pages gives its screen the Whombat's name when it has another.
  useDeskNameSync(burrow);
  const go = useGoToPage('status');
  const passkey = useBackupPasskeyTap();
  return (
    <PartBody>
      <ApplianceSections appliance={appliance} />
      {overview.needsYou.length > 0 || desk.request ? (
        <section className={styles.section} aria-labelledby="this-whombat-needs">
          <SectionLabel as="h2" id="this-whombat-needs">
            {T.needsYou}
          </SectionLabel>
          <div className={cx(styles.card, tw.needsCard)} data-needs-you="">
            {desk.request ? <DeskUnlockRow here={desk.here} request={desk.request} /> : null}
            {overview.needsYou.map((item, i) => (
              <div key={item.key} className={styles.row}>
                <StatusDot tone={item.dot} size={8} label={T.dotLabels[item.dot]} />
                <span className={styles.rowMain}>
                  <span className={styles.rowTitle}>{item.title}</span>
                  {item.meta ? <span className={styles.rowMeta}>{item.meta}</span> : null}
                  {item.action === 'setUpPasskey' && passkey?.note ? (
                    <span className={styles.rowMeta} role="status">
                      {passkey.note}
                    </span>
                  ) : null}
                </span>
                {item.action ? (
                  <NeedsButton action={item.action} primary={i === 0 && !desk.request} go={go} />
                ) : null}
              </div>
            ))}
          </div>
        </section>
      ) : null}
      <HostStatusSection burrow={burrow} />
      {overview.glance.length > 0 ? (
        <section className={styles.section} aria-labelledby="this-whombat-glance">
          <SectionLabel as="h2" id="this-whombat-glance">
            {T.glance}
          </SectionLabel>
          <div className={styles.card} data-glance="">
            {overview.glance.map((item) => (
              <Link
                key={item.key}
                to="/settings"
                search={{ tab: glancePage(item) } as never}
                className={cx(styles.row, tw.glanceRow, tw.linkRow)}
                data-part={glancePage(item)}
              >
                {/* A row is a link named by its words; its dot adds nothing to the name. */}
                <StatusDot tone={item.dot} size={8} label={null} />
                <span className={styles.rowMain}>
                  <span className={styles.rowTitle}>{item.title}</span>
                  {item.meta ? <span className={styles.rowMeta}>{item.meta}</span> : null}
                </span>
                <span className={tw.chevron} aria-hidden="true">
                  <Icon icon={ChevronRight} size={16} />
                </span>
              </Link>
            ))}
          </div>
        </section>
      ) : null}
      {running ? (
        <DetailCard label={running.title}>
          <DetailRow page="status" part="running" title={running.title} line={running.line} />
        </DetailCard>
      ) : null}
    </PartBody>
  );
}

/**
 * What How it's doing needs to know beyond `appliance.status`: the devices and your passkeys on a managed Whombat;
 * what the agent may reach and the versions everywhere. Asked when the page opens, so what was done elsewhere (a
 * passkey added) shows on the way back.
 */
function useOverview(burrow: string, status: ApplianceStatus | null, assistant: string): WhombatOverview {
  const { session, managed } = useAppServices();
  const versions = useWhombatVersions();
  const access = useAccessSummary(burrow);
  const passkey = useBackupPasskeyTap();
  const refresh = passkey?.refresh;
  useEffect(() => {
    void refresh?.();
  }, [refresh]);
  const [box, setBox] = useState<{ devices: number | null } | null>(null);
  useEffect(() => {
    if (!managed) return;
    let live = true;
    void sessionOps
      .endpointsList(session)
      .catch(() => null)
      .then((result) => {
        const endpoints = result?.endpoints;
        if (!live) return;
        setBox({ devices: endpoints ? endpoints.filter((d) => d.revocation === 'none').length : null });
      });
    return () => {
      live = false;
    };
  }, [session, managed]);
  return useMemo(
    () =>
      whombatOverview({
        status,
        devices: box?.devices ?? null,
        passkeys: passkey?.view ?? null,
        access,
        versions: { app: versions.app, runtime: versions.runtime },
        agent: assistant,
        locale: currentLocale(),
      }),
    [status, box, passkey?.view, access, versions.app, versions.runtime, assistant],
  );
}

/**
 * What the agent may reach, for AT A GLANCE: the local network. Its commands run on the Whombat itself, so the switch
 * is always there.
 */
function useAccessSummary(burrow: string): { lan: 'open' | number | null } {
  const networks = useVaultNetworks({});
  const { data: bootstrap } = useBootstrap({ params: { burrow } });
  const lan = bootstrap
    ? agentsReachLanOn(bootstrap.burrow)
      ? 'open'
      : (networks.data?.networks.length ?? 0)
    : null;
  return useMemo(() => ({ lan }), [lan]);
}

/**
 * A NEEDS YOU row's button: the first row's is primary. Saving a kit starts at once; the rest open the page that fixes
 * it, at the place when there is one.
 */
function NeedsButton({ action, primary, go }: { action: WhombatAction; primary: boolean; go: Go }) {
  const { managed } = useAppServices();
  // Start setup from the person's click so the browser can open its passkey prompt.
  const tap = useBackupPasskeyTap();
  const variant = primary ? 'primary' : 'secondary';
  const label = action === 'setUpPasskey' && tap ? tap.label : T.actions[action];
  const step: Record<WhombatAction, () => void> = {
    setUpBackups: () => go('backups', 'set-up'),
    openBackups: () => go('backups'),
    saveKit: () => (managed?.onKit ? managed.onKit() : go('backups')),
    openDevices: () => go('security'),
    setUpPasskey: () => {
      if (!tap) return go('security', 'passkeys');
      void tap();
    },
  };
  return (
    <Button
      variant={variant}
      size="sm"
      disabled={action === 'setUpPasskey' && !!tap && (tap.busy || (!tap.view && !tap.loadError))}
      onClick={step[action]}
    >
      {label}
    </Button>
  );
}

/* Network and access ------------------------------------------------------------------------------------------ */

export function NetworkPage({ burrow }: { burrow: string }) {
  const { managed } = useAppServices();
  const community = useCommunity();
  const { data: bootstrap } = useBootstrap({ params: { burrow } });
  const go = useGoToPage('network');
  return (
    <PartBody>
      {/* The cable and Wi‑Fi. */}
      <NetworkSection burrow={burrow} onHardware={() => go('hardware', 'hardware')} />
      {/* How it is reached: Whombat Link, its address and Tailscale, which is right below. */}
      {managed ? <ReachSection onTailscale={() => go('network', 'tailscale')} /> : null}
      {/* The box's own address, its switch and its certificate watch (it shows nothing without one). */}
      {managed ? <OwnAddressSection /> : null}
      {/* Reach this Whombat over Tailscale: a box's session only. */}
      {managed ? <TailscaleSection /> : null}
      {/* The person's own mail server on a community box. */}
      {managed && community ? <MailSection email={bootstrap?.me.email ?? ''} /> : null}
    </PartBody>
  );
}

/* Backups ----------------------------------------------------------------------------------------------------- */

export function BackupsPage({ burrow, setUp }: { burrow: string; setUp: boolean }) {
  const { managed } = useAppServices();
  const appliance = useApplianceStatus();
  const assistant = useTheAgent(burrow).words.name;
  return (
    // Empty only on a server that offers the backup file and then answers that it has none.
    <PartBody empty={T.nothingHere}>
      {managed ? <ApplianceSections appliance={appliance} /> : null}
      {!managed ? (
        // Outside a managed Whombat (fixture mode) the backups and the places, where a box answers them.
        <>
          <BackupOverview agentName={assistant} burrow={burrow} />
          <BackupPlacesSection />
          <BackupOffsiteSection />
        </>
      ) : appliance.status ? (
        <ManagedBackups
          status={appliance.status}
          reload={appliance.reload}
          setUp={setUp}
          agentName={assistant}
          burrow={burrow}
        />
      ) : null}
      <ProtectedLinkSection withBackups={managed ? !!appliance.status : null} />
      <BackupFileSection burrow={burrow} />
    </PartBody>
  );
}

/**
 * Under this Whombat's backups: What's protected, for everything else that holds data. Only beside backups of its own,
 * so a Whombat without them still says there is nothing to set here. `withBackups` is a managed Whombat's answer;
 * `null` asks the backup service, as the backups above do.
 */
function ProtectedLinkSection({ withBackups }: { withBackups: boolean | null }) {
  const supported = useProtectedSupported();
  const shown = useBackupOptionsShown();
  if (!supported || !(withBackups ?? (shown === 'yes' || shown === 'down'))) return null;
  const words = protectedPageWords(currentLocale());
  return (
    <section className={styles.section} aria-label={words.link}>
      <div className={styles.card}>
        <AppLink
          href="/protected"
          className={cx(styles.row, tw.glanceRow, tw.linkRow)}
          data-protected-link=""
        >
          <span className={styles.rowMain}>
            <span className={styles.rowTitle}>{words.link}</span>
            <span className={styles.rowMeta}>{words.linkHint}</span>
          </span>
          <span className={tw.chevron} aria-hidden="true">
            <Icon icon={ChevronRight} size={16} />
          </span>
        </AppLink>
      </div>
    </section>
  );
}

/* Updates ----------------------------------------------------------------------------------------------------- */

export function UpdatesPage({ burrow }: { burrow: string }) {
  const { managed } = useAppServices();
  const appliance = useApplianceStatus();
  const go = useGoToPage('updates');
  return (
    <PartBody>
      {managed ? <ApplianceSections appliance={appliance} /> : null}
      {managed ? (
        appliance.status ? (
          <ManagedAbout
            burrow={burrow}
            status={appliance.status}
            onSetUpBackups={() => go('backups', 'set-up')}
            onChanged={appliance.reload}
            onUpdateStarted={appliance.expect}
            connection={false}
          />
        ) : null
      ) : (
        // A self-hosted Whombat's updates hold only the agents' switch.
        <AgentUpdatesSection burrow={burrow} />
      )}
      {/* When the assistant may install updates and restart things. */}
      <QuietHoursSection burrow={burrow} />
    </PartBody>
  );
}

/* Screens ----------------------------------------------------------------------------------------------------- */

export function ScreensPage({
  burrow,
  screens,
  part,
  onPartChange,
  screen,
  onScreenChange,
  onEditLayout,
}: {
  burrow: string;
  /** Screens of widgets (the runtime answers them); else the box's own screen as a desk display. */
  screens: boolean;
  part?: ScreenPart | undefined;
  onPartChange?: ((part: ScreenPart) => void) | undefined;
  screen?: string | undefined;
  onScreenChange?: ((screen: string | undefined) => void) | undefined;
  onEditLayout?: ((screen: string) => void) | undefined;
}) {
  useDeskNameSync(burrow);
  return screens ? (
    <ScreensTab
      burrow={burrow}
      {...(screen ? { screen } : {})}
      onScreenChange={(next) => onScreenChange?.(next)}
      onEditLayout={(id) => onEditLayout?.(id)}
      {...(part ? { part } : {})}
      {...(onPartChange ? { onPartChange } : {})}
    />
  ) : (
    <ScreenTab burrow={burrow} part={part} onPartChange={onPartChange} />
  );
}

/**
 * Whether this Whombat has Screens, and of which kind: where the box has a screen (or one paired), or the runtime
 * answers `desk.screens` (screens of widgets: a tablet can be one). While the screen is still being asked, an address
 * that opens it keeps it.
 */
export function useScreenPart(
  burrow: string,
  asked: boolean,
  /** False: ask nothing (a member, whose session has no screens). */
  enabled = true,
): { shown: boolean; screens: boolean } {
  const { desk: service } = useAppServices();
  const here = useDeskHere(burrow);
  const desk = useDesk(here.api, enabled);
  const screens = useDeskScreens(here.api, enabled);
  // No desk to ask is an answer; a desk not asked yet (the bootstrap still on its way) isn't.
  const known =
    service === null ||
    ((desk.isError || desk.data !== undefined) && (screens.isError || screens.data !== undefined));
  return {
    shown: screenTabShown(desk.data) || screens.data !== undefined || (asked && !known),
    screens: screens.data !== undefined,
  };
}

/* Voice and devices ------------------------------------------------------------------------------------------- */

export function HardwarePage({ burrow }: { burrow: string }) {
  const go = useGoToPage('hardware');
  return (
    <PartBody>
      {/* Voice typing, heard by this Whombat. */}
      <VoiceSection />
      {/* Keyboards, mice, speakers and headphones. */}
      <BluetoothSection burrow={burrow} onHardware={() => go('hardware', 'hardware')} />
      {/* The machine's parts, every part folded. */}
      <HardwareSection burrow={burrow} />
    </PartBody>
  );
}

/* Help and about ---------------------------------------------------------------------------------------------- */

export function HelpPage({ burrow }: { burrow: string }) {
  const { managed } = useAppServices();
  const community = useCommunity();
  const appliance = useApplianceStatus();
  return (
    <PartBody>
      {managed ? <ApplianceSections appliance={appliance} /> : null}
      {/* The Whombat's own name, with Rename. */}
      {managed ? <WhombatNameSection burrow={burrow} /> : null}
      {/* The Whombat's purpose and colour for multi-Whombat views. */}
      {managed ? <WhombatPurposeSection burrow={burrow} /> : null}
      {/* Letting Whombat support in for a while: a Whombat Link feature. */}
      {managed ? <LinkedRemoteHelp community={community} /> : null}
      {/* Telling the Whombat Team about a problem or an idea, where that is open. */}
      <TeamReportsAbout burrow={burrow} />
      {/* A file for support, on a box. */}
      {managed ? <DiagnosticsSection /> : null}
      <AboutHead status={appliance.status} />
      {/* What this Whombat doesn't do here, with why (a community box: website feedback, remote help…). */}
      {managed && appliance.status ? <ManagedPolicy status={appliance.status} /> : null}
    </PartBody>
  );
}

/**
 * Remote help is a Whombat Link feature: shown while Link is on or ending. A box before Link keeps the old rule (none
 * on a community box).
 */
function LinkedRemoteHelp({ community }: { community: boolean }) {
  const { session } = useAppServices();
  const { reach } = useReach(session);
  if (reach === undefined) return null;
  const state = reach?.link?.state;
  const shown = reach?.link ? state === 'on' || state === 'grace' : !community;
  return shown ? <RemoteHelpSection /> : null;
}

/**
 * VERSION: which Whombat this is in one line — “Whombat 0.2.0 · Up to date” where the update says so — every version
 * (the app's build, the Whombat's, Hermes Agent's, the contracts') under Technical details, and What's new.
 */
function AboutHead({ status }: { status: ApplianceStatus | null }) {
  const { t } = useWebI18n();
  const v = useWhombatVersions();
  const [open, setOpen] = useState(false);
  const ids = useId();
  const update = status ? updateView(status).rows[0] : undefined;
  return (
    <section className={styles.section} aria-labelledby={`${ids}-label`} data-version="">
      <SectionLabel as="h2" id={`${ids}-label`}>
        VERSION
      </SectionLabel>
      <div className={styles.card}>
        <div className={styles.row}>
          {update ? <StatusDot tone={update.dot} size={8} label={null} /> : null}
          <span className={styles.rowMain}>
            <span className={styles.rowTitle}>Whombat {v.runtime ?? v.app}</span>
            {update ? <span className={styles.rowMeta}>{update.title}</span> : null}
          </span>
          <Button
            variant="link"
            size="sm"
            aria-expanded={open}
            aria-controls={`${ids}-details`}
            onClick={() => setOpen((was) => !was)}
          >
            {open ? t('settings.google.hideDetails') : t('common.technicalDetails')}
          </Button>
        </div>
        {open ? (
          <div id={`${ids}-details`}>
            <VersionRow
              title="App"
              meta={
                v.build ? (
                  <>
                    Build <span className={styles.buildId}>{v.build}</span>
                  </>
                ) : (
                  'This web app'
                )
              }
              value={v.app}
            />
            {v.runtime ? (
              <VersionRow title="Whombat" meta={t('settings.versionWhombatMeta')} value={v.runtime} />
            ) : null}
            {/* What the assistant runs on: a box says it. */}
            {v.hermes !== undefined ? (
              <VersionRow
                title={HERMES_WORDS.title}
                meta={HERMES_WORDS.meta}
                value={v.hermes ?? HERMES_WORDS.unknown}
                known={v.hermes !== null}
              />
            ) : null}
            {v.contracts ? (
              <VersionRow
                title={t('settings.versionContracts')}
                meta={t('settings.versionContractsMeta')}
                value={v.contracts}
              />
            ) : null}
          </div>
        ) : null}
        {/* What changed, in plain words (the plain-language changelog, `/settings/whats-new`). */}
        <WhatsNewRow />
      </div>
    </section>
  );
}

function VersionRow({
  title,
  meta,
  value,
  known = true,
}: {
  title: string;
  meta: ReactNode;
  value: string;
  /** False: the value is words (“Not known yet”), not a version in mono. */
  known?: boolean;
}) {
  return (
    <div className={styles.row}>
      <span className={styles.rowMain}>
        <span className={styles.rowTitle}>{title}</span>
        <span className={styles.rowMeta}>{meta}</span>
      </span>
      <span className={known ? styles.fingerprint : styles.rowMeta}>{value}</span>
    </div>
  );
}

/* Shared ------------------------------------------------------------------------------------------------------ */

/** Where a managed Whombat's own state couldn't be read, its line and Try again. */
function ApplianceSections({ appliance }: { appliance: Appliance }) {
  return appliance.error ? <ApplianceLoadError reload={appliance.reload} /> : null;
}

/**
 * A page's sections, spaced like the panel. With `empty`, a page whose sections all have nothing to show says so —
 * after a moment, so sections still loading don't flash it.
 */
export function PartBody({ children, empty }: { children: ReactNode; empty?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [nothing, setNothing] = useState(false);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !empty) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const check = () => {
      clearTimeout(timer);
      if (el.childElementCount > 0) setNothing(false);
      else timer = setTimeout(() => setNothing(el.childElementCount === 0), 1_000);
    };
    check();
    const observer = new MutationObserver(check);
    observer.observe(el, { childList: true });
    return () => {
      observer.disconnect();
      clearTimeout(timer);
    };
  }, [empty]);
  return (
    <>
      <div ref={ref} className={tw.partBody}>
        {children}
      </div>
      {empty && nothing ? <p className={tw.nothing}>{empty}</p> : null}
    </>
  );
}
