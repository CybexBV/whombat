/**
 * What each of Settings' pages holds (docs/decisions/settings-pages.md), every setting on exactly one of them:
 * - **Profile**: your name, title and photo, and how Chat settles finished threads.
 * - **Notifications**: this device, do not disturb and quiet hours, email.
 * - **Look and language**: the theme and moving faces on this device, and the language.
 * - **Sign-in and security**: your phones and computers and your passkeys (on a box), the Phone app, and under More
 *   options the audit log with the signing keys.
 * - **{Name}**: its name and face, then Memory, Looks ahead (where the Whombat has it) and the Council.
 * - **AI and model**: the AI sign-in, the model and effort, Usage, and under More options the AI on this Whombat.
 * - **What {Name} may do**: every permission, the keys, the local network.
 * - **Skills and prompts**, **Connections**, **Shared links** (a box's) and **News and weather**.
 * - **Finance**: the owner's switch, businesses, accounts, bank accounts, mailboxes and months (Whombat finance.md).
 * - **Whombat Home**: pairing a Home box by its letters, its link and key, and unpairing it (Whombat home.md).
 * - This Whombat's pages (`WhombatPages`).
 * Detail pages (`&part=`) are opened from a row with a chevron and have “Back to” their page.
 */
import { createLink, useLocation } from '@tanstack/react-router';
import {
  type SettingsDetail,
  type SettingsPageId,
  settingsDetailWords,
  settingsGroupText,
  settingsPageWords,
  settingsUsageWords,
  THEME_CHOICES,
} from '@whombat/client';
import { useBootstrap, useMyRole, useTheAgent } from '@whombat/client/react';
import { type ReactNode, useId, useMemo } from 'react';
import { useAppServices } from '../../app/providers';
import { useTheme } from '../../app/theme';
import { ButtonLink } from '../../components/Button';
import { SectionLabel } from '../../components/SectionLabel';
import { SegmentedControl } from '../../components/SegmentedControl';
import { MANAGED_TEXT } from '../../i18n/clientWords';
import { useWebI18n } from '../../i18n/provider';
import { useThemeWords } from '../../i18n/words';
import { AgentProfilePart, AiSignInPart } from '../agent/settings/AgentTab';
import { CouncilTab } from '../agent/settings/CouncilTab';
import { LooksAheadPart } from '../agent/settings/LooksAheadPart';
import { ModelTab } from '../agent/settings/ModelTab';
import { PermissionsTab } from '../agent/settings/PermissionsTab';
import { ProfileTab as AgentProfileTab } from '../agent/settings/ProfileTab';
import { ServicesTab } from '../agent/settings/ServicesTab';
import { YourAi } from '../ai/YourAi';
import { type ScreenPart, validateScreenPart } from '../desk/screenTab';
import { FinanceSettingsPage } from '../finance/FinanceSettingsPage';
import { HomeBoxPage } from '../homeBox/HomeBoxPage';
import { MemorySection } from '../memory/MemorySection';
import { NotesTab } from '../memory/NotesTab';
import { PhoneAppPanel } from '../mobile';
import { PromptsPart } from '../prompts/PromptsPart';
import { usePrompts } from '../prompts/usePrompts';
import { SkillsLibraryTab } from '../skills';
import { SoftwarePage } from '../software/SoftwarePage';
import { ConnectionsTab } from './ConnectionsTab';
import { LanguageSection } from './LanguageSection';
import { ManagedDevices, useApplianceStatus } from './ManagedTabs';
import { NewsWeatherTab } from './NewsWeatherTab';
import { NotificationsTab } from './NotificationsTab';
import { DetailCard, DetailRow, MoreOptions } from './PageParts';
import { PeoplePage } from './PeoplePage';
import { ProfileTab, SigningKeyRow } from './ProfileTab';
import l from './SettingsLayout.module.css';
import styles from './SettingsScreen.module.css';
import { SharedLinks } from './SharedLinks';
import {
  BackupsPage,
  HardwarePage,
  HelpPage,
  NetworkPage,
  PartBody,
  ScreensPage,
  StatusPage,
  UpdatesPage,
} from './WhombatPages';

const RouterButtonLink = createLink(ButtonLink);

export interface SettingsPageBodyProps {
  burrow: string;
  page: SettingsPageId;
  /** The open detail page (`&part=`), checked to be one this page has here. */
  detail?: SettingsDetail | undefined;
  /** The details this page has here (Looks ahead where the Whombat has it, Running where the host runs services). */
  details: readonly SettingsDetail[];
  /** Screens: screens of widgets, else the box's own screen. */
  screens: boolean;
  agentKey?: string | undefined;
  screenPart?: string | undefined;
  screen?: string | undefined;
  onScreenPartChange?: ((part: ScreenPart) => void) | undefined;
  onScreenChange?: ((screen: string | undefined) => void) | undefined;
  onEditLayout?: ((screen: string) => void) | undefined;
}

/** A page's sections, or its detail page's. */
export function SettingsPageBody(props: SettingsPageBodyProps): ReactNode {
  const { burrow, page, detail, details } = props;
  const { tag } = useWebI18n();
  const { words } = useTheAgent(burrow);
  const detailWords = useMemo(() => settingsDetailWords(words.name, tag), [words.name, tag]);
  const pageWords = useMemo(() => settingsPageWords(words.name, tag), [words.name, tag]);
  const hash = useLocation({ select: (loc) => loc.hash.replace(/^#/, '') });
  const member = useMyRole(burrow).role === 'member';
  const row = (d: SettingsDetail) =>
    details.includes(d) ? (
      <DetailRow key={d} page={page} part={d} title={detailWords[d].title} line={detailWords[d].line} />
    ) : null;
  if (detail) return <DetailBody burrow={burrow} detail={detail} label={detailWords[detail].title} />;
  switch (page) {
    case 'profile':
      return (
        <PartBody>
          <ProfileTab burrow={burrow} />
        </PartBody>
      );
    case 'notifications':
      return (
        <PartBody>
          <NotificationsTab burrow={burrow} />
        </PartBody>
      );
    case 'look':
      return <LookPage burrow={burrow} />;
    case 'security':
      // A member's: only their own phones and computers and adding another one; the rest is the owner's.
      if (member)
        return (
          <PartBody>
            <Devices member />
          </PartBody>
        );
      return (
        <PartBody>
          <Devices member={false} />
          <DetailCard label={detailWords.phone.title}>{row('phone')}</DetailCard>
          <MoreOptions>
            <DetailCard label={detailWords.audit.title}>{row('audit')}</DetailCard>
          </MoreOptions>
        </PartBody>
      );
    case 'people':
      return <PeoplePage burrow={burrow} />;
    case 'assistant':
      return (
        <PartBody>
          <AgentProfilePart
            burrow={burrow}
            part="profile"
            label={settingsGroupText(tag).agent(words.name).profile}
          >
            {(p) => <AgentProfileTab {...p} />}
          </AgentProfilePart>
          <DetailCard label={words.Name}>
            {row('memory')}
            {row('ahead')}
            {row('council')}
          </DetailCard>
        </PartBody>
      );
    case 'ai':
      return <AiPage burrow={burrow} title={pageWords.ai.title} machine={row('machine')} />;
    case 'software':
      return <SoftwarePage burrow={burrow} />;
    case 'may':
      return (
        <PartBody>
          <AgentProfilePart burrow={burrow} part="may" label={pageWords.may.title}>
            {(p) => <PermissionsTab {...p} showKey={props.agentKey} />}
          </AgentProfilePart>
        </PartBody>
      );
    case 'skills':
      return <SkillsPage burrow={burrow} />;
    case 'connections':
      return <ConnectionsTab burrow={burrow} />;
    case 'links':
      return (
        <PartBody>
          <SharedLinks burrow={burrow} />
        </PartBody>
      );
    case 'status':
      return (
        <StatusPage burrow={burrow} running={details.includes('running') ? detailWords.running : null} />
      );
    case 'network':
      return <NetworkPage burrow={burrow} />;
    case 'backups':
      return <BackupsPage burrow={burrow} setUp={hash === 'set-up'} />;
    case 'updates':
      return <UpdatesPage burrow={burrow} />;
    case 'screens':
      return (
        <ScreensPage
          burrow={burrow}
          screens={props.screens}
          part={validateScreenPart(props.screenPart)}
          onPartChange={props.onScreenPartChange}
          screen={props.screen}
          onScreenChange={props.onScreenChange}
          onEditLayout={props.onEditLayout}
        />
      );
    case 'hardware':
      return <HardwarePage burrow={burrow} />;
    case 'homebox':
      return <HomeBoxPage burrow={burrow} />;
    case 'news':
      return <NewsWeatherTab burrow={burrow} />;
    case 'finance':
      return <FinanceSettingsPage burrow={burrow} />;
    case 'help':
      return <HelpPage burrow={burrow} />;
  }
}

/** A detail page: the editor that was a page of its own, under its page's “Back to”. */
function DetailBody({ burrow, detail, label }: { burrow: string; detail: SettingsDetail; label: string }) {
  switch (detail) {
    case 'phone':
      return <PhoneAppPanel />;
    case 'audit':
      return (
        <PartBody>
          <AuditPage burrow={burrow} />
        </PartBody>
      );
    case 'memory':
      return (
        <AgentProfilePart burrow={burrow} part="memory" label={label}>
          {(p) => (
            <>
              {/* What it remembers about you, then the notes it reads in every chat: one place for what it knows. */}
              <MemorySection burrow={p.burrow} />
              <NotesTab {...p} />
            </>
          )}
        </AgentProfilePart>
      );
    case 'ahead':
      return <LooksAheadPart burrow={burrow} />;
    case 'council':
      return (
        <AgentProfilePart burrow={burrow} part="council" label={label}>
          {(p) => <CouncilTab {...p} />}
        </AgentProfilePart>
      );
    case 'machine':
      return <YourAi burrow={burrow} only="machine" />;
    case 'running':
      return (
        <AgentProfilePart burrow={burrow} part="running" label={label}>
          {(p) => <ServicesTab {...p} />}
        </AgentProfilePart>
      );
  }
}

/** Your phones and computers and your passkeys: a box's, read with its state. */
function Devices({ member }: { member: boolean }) {
  const { managed } = useAppServices();
  // A member's devices without the box's status (theirs to see is only their own list).
  const appliance = useApplianceStatus(!member);
  if (!managed) return null;
  return <ManagedDevices status={appliance.status} onChanged={appliance.reload} member={member} />;
}

/**
 * Look and language: ON THIS DEVICE — the theme (Light, Dark or Auto, kept on this device and in your account like the
 * account menu's) — then the language.
 */
function LookPage({ burrow }: { burrow: string }) {
  const { t } = useWebI18n();
  const THEME_WORDS = useThemeWords();
  const { choice, setChoice } = useTheme();
  const ids = useId();
  return (
    <PartBody>
      <section className={styles.section} aria-labelledby={`${ids}-label`} data-section="this-device">
        <SectionLabel as="h2" id={`${ids}-label`}>
          {t('settings.look.device')}
        </SectionLabel>
        <div className={styles.card}>
          <div className={styles.row} data-settings-row="theme">
            <span className={styles.rowMain}>
              <span className={styles.rowTitle} id={`${ids}-theme`}>
                {THEME_WORDS.title}
              </span>
              <span className={styles.rowMeta} id={`${ids}-theme-hint`}>
                {t('settings.look.themeLine')}
              </span>
            </span>
            <SegmentedControl
              className={l.choice}
              size="sm"
              label={THEME_WORDS.title}
              describedBy={`${ids}-theme-hint`}
              value={choice}
              onChange={setChoice}
              options={THEME_CHOICES.map((value) => ({ value, label: THEME_WORDS.choices[value] }))}
            />
          </div>
        </div>
      </section>
      <LanguageSection burrow={burrow} />
    </PartBody>
  );
}

/**
 * AI and model: the sign-in the assistant runs on and your Claude and ChatGPT sign-ins, which model and how hard it
 * thinks (`#model`), Usage (a place of its own), and under More options the AI programs on this Whombat, the AI
 * gateway and a model on your network.
 */
function AiPage({ burrow, title, machine }: { burrow: string; title: string; machine: ReactNode }) {
  const { tag } = useWebI18n();
  const { words } = useTheAgent(burrow);
  const usage = settingsUsageWords(words.name, tag);
  const pageTitle = title;
  return (
    <PartBody>
      <AgentProfilePart burrow={burrow} part="ai" label={pageTitle}>
        {(p) => <AiSignInPart {...p} />}
      </AgentProfilePart>
      <AgentProfilePart burrow={burrow} part="model" label={pageTitle}>
        {(p) => <ModelTab {...p} />}
      </AgentProfilePart>
      <DetailCard label={usage.title}>
        <DetailRow
          title={usage.title}
          line={usage.line}
          href={{ search: { tab: 'advanced', part: 'spend' } }}
        />
      </DetailCard>
      {machine ? (
        <MoreOptions>
          <DetailCard label={pageTitle}>{machine}</DetailCard>
        </MoreOptions>
      ) : null}
    </PartBody>
  );
}

/** Skills and prompts: the skills library, then your prompts where the Whombat has them (`#prompts`). */
function SkillsPage({ burrow }: { burrow: string }) {
  const { words } = useTheAgent(burrow);
  const prompts = usePrompts(burrow);
  // Prompts show while the list is still being asked, so nothing jumps on a Whombat that has them.
  const without = prompts.known && !prompts.available;
  return (
    <PartBody>
      <SkillsLibraryTab burrow={burrow} agent={{ name: words.name }} />
      {without ? null : <PromptsPart burrow={burrow} />}
    </PartBody>
  );
}

/**
 * Audit log and signing keys: the way to the log — “Everything signed in {burrow}” — then the keys things are signed
 * with: yours, and this Whombat's fingerprint on a box.
 */
function AuditPage({ burrow }: { burrow: string }) {
  const ids = useId();
  const { t } = useWebI18n();
  const { managed } = useAppServices();
  const { data: bootstrap } = useBootstrap({ params: { burrow } });
  return (
    <>
      <section className={styles.section} aria-labelledby={`${ids}-log`}>
        <SectionLabel as="h2" id={`${ids}-log`}>
          {t('settings.audit.logLabel')}
        </SectionLabel>
        <div className={styles.card}>
          <div className={styles.row}>
            <span className={styles.rowMain}>
              <span className={styles.rowTitle}>{t('settings.audit.log')}</span>
              <span className={styles.rowMeta}>
                {t('settings.audit.everything', { name: bootstrap?.burrow.name ?? burrow })}
              </span>
            </span>
            <RouterButtonLink
              variant="secondary"
              size="lg"
              to="/log"
              aria-label={t('settings.audit.openLabel')}
            >
              {t('settings.audit.open')}
            </RouterButtonLink>
          </div>
        </div>
      </section>
      <section className={styles.section} aria-labelledby={`${ids}-keys`}>
        <SectionLabel as="h2" id={`${ids}-keys`}>
          {t('settings.audit.keysLabel')}
        </SectionLabel>
        <div className={styles.card}>
          <SigningKeyRow burrow={burrow} />
          {managed ? (
            <div className={styles.row} data-row="whombat-fingerprint">
              <span className={styles.rowMain}>
                <span className={styles.rowTitle}>
                  {managed.applianceName ?? t('settings.audit.yourWhombat')}
                </span>
                <span className={styles.rowMeta}>
                  {MANAGED_TEXT.connected} · {MANAGED_TEXT.fingerprint(managed.applianceFingerprint)}
                </span>
              </span>
            </div>
          ) : null}
        </div>
      </section>
    </>
  );
}
