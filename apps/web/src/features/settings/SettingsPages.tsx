/**
 * What each of Settings' pages holds (docs/decisions/settings-pages.md), every setting on exactly one of them:
 * - **Profile**: your name, photo, language and theme, and how Chat settles finished threads.
 * - **Notifications**: this device, do not disturb and quiet hours, email.
 * - **Look and language**: the theme and moving faces on this device, and the language.
 * - **Sign-in and security**: your phones and computers and your passkeys (on a box), the Phone app, and under More
 *   options the audit log with the signing keys.
 * - **Personalization**: its name and face, then Memory and Looks ahead (where the Whombat has it).
 * - **AI account**: the AI sign-in, the model and effort, Usage, and under More options the AI on this Whombat.
 * - **Permissions**: every permission, the keys, the local network.
 * - **Skills and prompts**, **Connections**, **Shared links** (a box's) and **News and weather**.
 * - **Finance**: the owner's switch, businesses, accounts, bank accounts, mailboxes and months (Whombat finance.md).
 * - **Whombat Home**: pairing a Home box by its letters, its link and key, and unpairing it (Whombat home.md).
 * - This Whombat's pages (`WhombatPages`).
 * Detail pages (`&part=`) are opened from a row with a chevron and have “Back to” their page. Every page but Profile and
 * Look and language comes in a chunk of its own (`settingsChunks`), drawn once it is here.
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
import { LANGUAGE_NATIVE_NAMES } from '@whombat/core/i18n';
import {
  Activity,
  Globe,
  HardDrive,
  Link as LinkIcon,
  Monitor,
  Newspaper,
  Plug,
  ReceiptEuro,
  Sun,
} from 'lucide-react';
import { type ComponentType, lazy, type ReactNode, useId, useMemo } from 'react';
import { useAppServices } from '../../app/providers';
import { useTheme } from '../../app/theme';
import { ButtonLink } from '../../components/Button';
import { SectionLabel } from '../../components/SectionLabel';
import { SegmentedControl } from '../../components/SegmentedControl';
import { MANAGED_TEXT } from '../../i18n/clientWords';
import { useWebI18n } from '../../i18n/provider';
import { useThemeWords } from '../../i18n/words';
import { type ScreenPart, validateScreenPart } from '../desk/screenTab';
import { LanguageSection } from './LanguageSection';
import { DetailCard, DetailRow, MoreOptions, PartBody, SettingChoice } from './PageParts';
import { ProfileTab, SigningKeyRow } from './ProfileTab';
import l from './SettingsLayout.module.css';
import styles from './SettingsScreen.module.css';
import { settingsChunks } from './settingsChunks';

/** One export of a page's chunk, drawn once the chunk is here (the page pane waits for it). */
function lazyPart<M, K extends keyof M>(load: () => Promise<M>, name: K): M[K] {
  // biome-ignore lint/suspicious/noExplicitAny: React.lazy's own constraint; the result keeps the export's type.
  return lazy(async () => ({ default: (await load())[name] as ComponentType<any> })) as M[K];
}

const NotificationsTab = lazyPart(settingsChunks.notifications, 'NotificationsTab');
const Devices = lazyPart(settingsChunks.devices, 'Devices');
const PeoplePage = lazyPart(settingsChunks.people, 'PeoplePage');
const AssistantProfile = lazyPart(settingsChunks.agent, 'AssistantProfile');
const AiParts = lazyPart(settingsChunks.agent, 'AiParts');
const MayPart = lazyPart(settingsChunks.agent, 'MayPart');
const AgentDetail = lazyPart(settingsChunks.agent, 'AgentDetail');
const SkillsPage = lazyPart(settingsChunks.skills, 'SkillsPage');
const ConnectionsTab = lazyPart(settingsChunks.connections, 'ConnectionsTab');
const SharedLinks = lazyPart(settingsChunks.links, 'SharedLinks');
const StatusPage = lazyPart(settingsChunks.whombat, 'StatusPage');
const NetworkPage = lazyPart(settingsChunks.whombat, 'NetworkPage');
const BackupsPage = lazyPart(settingsChunks.whombat, 'BackupsPage');
const UpdatesPage = lazyPart(settingsChunks.whombat, 'UpdatesPage');
const ScreensPage = lazyPart(settingsChunks.whombat, 'ScreensPage');
const HardwarePage = lazyPart(settingsChunks.whombat, 'HardwarePage');
const HelpPage = lazyPart(settingsChunks.whombat, 'HelpPage');
const NewsWeatherTab = lazyPart(settingsChunks.news, 'NewsWeatherTab');
const FinanceSettingsPage = lazyPart(settingsChunks.finance, 'FinanceSettingsPage');
const PhoneAppPanel = lazyPart(settingsChunks.phone, 'PhoneAppPanel');

const RouterButtonLink = createLink(ButtonLink);

export interface SettingsPageBodyProps {
  burrow: string;
  page: SettingsPageId;
  pages: readonly SettingsPageId[];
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
  const destination = (id: SettingsPageId, icon: typeof Monitor) =>
    props.pages.includes(id) ? (
      <DetailRow page={id} title={pageWords[id].title} line={pageWords[id].line} icon={icon} />
    ) : null;
  const row = (d: SettingsDetail) =>
    details.includes(d) ? (
      <DetailRow key={d} page={page} part={d} title={detailWords[d].title} line={detailWords[d].line} />
    ) : null;
  if (detail) return <DetailBody burrow={burrow} detail={detail} label={detailWords[detail].title} />;
  switch (page) {
    case 'profile':
      return (
        <PartBody>
          <ProfileTab burrow={burrow}>
            <Preferences burrow={burrow} />
          </ProfileTab>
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
          <DetailCard label={pageWords.security.title}>
            {row('phone')}
            {destination('links', LinkIcon)}
          </DetailCard>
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
          <AssistantProfile burrow={burrow} label={settingsGroupText(tag).agent(words.name).profile} />
        </PartBody>
      );
    case 'ai':
      return <AiPage burrow={burrow} title={pageWords.ai.title} machine={row('machine')} />;
    case 'may':
      return (
        <PartBody>
          <MayPart burrow={burrow} label={pageWords.may.title} showKey={props.agentKey} />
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
      return (
        <NetworkPage burrow={burrow}>
          <DetailCard label={pageWords.network.title}>
            {destination('hardware', HardDrive)}
            {destination('screens', Monitor)}
            {destination('news', Newspaper)}
          </DetailCard>
          <MoreOptions>
            <DetailCard label={pageWords.connections.title}>
              {destination('connections', Plug)}
              {destination('finance', ReceiptEuro)}
            </DetailCard>
          </MoreOptions>
        </NetworkPage>
      );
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
    case 'news':
      return <NewsWeatherTab burrow={burrow} />;
    case 'finance':
      return <FinanceSettingsPage burrow={burrow} />;
    case 'help':
      return (
        <HelpPage burrow={burrow}>
          <DetailCard label={pageWords.status.title}>{destination('status', Activity)}</DetailCard>
        </HelpPage>
      );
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
    default:
      return <AgentDetail burrow={burrow} detail={detail} label={label} />;
  }
}

/**
 * Look and language: ON THIS DEVICE — the theme (Light, Dark or Auto, kept on this device and in your account like the
 * account menu's) — then the language.
 */
function Preferences({ burrow }: { burrow: string }) {
  const { t, language } = useWebI18n();
  const theme = useThemeWords();
  const { choice } = useTheme();
  return (
    <section className={styles.section}>
      <SectionLabel as="h2">{t('settings.preferences').toUpperCase()}</SectionLabel>
      <div className={styles.card}>
        <SettingChoice
          title={t('settings.language.title')}
          line={LANGUAGE_NATIVE_NAMES[language]}
          icon={Globe}
        >
          <LanguageSection burrow={burrow} />
        </SettingChoice>
        <SettingChoice title={theme.title} line={theme.choices[choice]} icon={Sun}>
          <ThemeSection />
        </SettingChoice>
      </div>
    </section>
  );
}

function LookPage({ burrow }: { burrow: string }) {
  return (
    <PartBody>
      <ThemeSection />
      <LanguageSection burrow={burrow} />
    </PartBody>
  );
}

function ThemeSection() {
  const { t } = useWebI18n();
  const THEME_WORDS = useThemeWords();
  const { choice, setChoice } = useTheme();
  const ids = useId();
  return (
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
  );
}

/**
 * AI account: the sign-in the assistant runs on and your Claude and ChatGPT sign-ins, which model and how hard it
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
      <AiParts burrow={burrow} label={pageTitle} />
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
