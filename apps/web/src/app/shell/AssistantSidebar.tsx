import { replaceEqualDeep } from '@tanstack/react-query';
import { Link, useRouter, useRouterState } from '@tanstack/react-router';
import type { ThemeChoice } from '@whombat/client';
import { channelLabel, membersErrorText, THEME_CHOICES, teamReportWords } from '@whombat/client';
import { useChannels, useTeamReportsEntry, useUpdateChannel } from '@whombat/client/react';
import {
  ChevronRight,
  Folder,
  Inbox,
  LayoutGrid,
  Lock,
  LogOut,
  type LucideIcon,
  MessageCircle,
  MessageSquare,
  Monitor,
  Moon,
  Plug,
  Plus,
  ReceiptEuro,
  Server,
  Settings2,
  Smartphone,
  Sun,
  Zap,
} from 'lucide-react';
import { Fragment, type KeyboardEvent, type MouseEvent, memo, useId, useState } from 'react';
import { cx, variantClass } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { isApplePlatform, Kbd } from '../../components/Kbd';
import { SegmentedControl } from '../../components/SegmentedControl';
import { StatusMark } from '../../components/StatusMark';
import { useToast } from '../../components/Toast';
import {
  ChannelSettingsDialog,
  channelRefusal,
  NewChannelDialog,
} from '../../features/channels/ChannelDialogs';
import { useInboxSplit } from '../../features/chats/inboxNav';
import { useClearChat } from '../../features/chats/useClearChat';
import { useSettleFinishedThreads } from '../../features/chats/useSettle';
import { SidebarProjects } from '../../features/codeProjects/SidebarProjects';
import { AppLink } from '../../features/files/AppLink';
import { PersonAvatar } from '../../features/messaging/PersonAvatar';
import { useWhombatVersions } from '../../features/settings/version';
import { useWebI18n } from '../../i18n/provider';
import { useLocaleWords, useSettingsHomeText, useThemeWords } from '../../i18n/words';
import { useNavigateHref } from '../routing/navigation';
import { preloadAddress } from '../routing/prefetch';
import { useTheme } from '../theme';
import { AccountMenuVersion } from './AccountMenuVersion';
import styles from './AssistantSidebar.module.css';
import {
  type AssistantNavId,
  type AssistantNavRow,
  type AssistantSidebarModel,
  navMenu,
} from './assistantSidebarModel';
import { type ContextMenuItem, type RowMenu, useRowMenu } from './ContextMenu';
import type { ChannelsSidebarSection } from './channelsSidebar';
import { WhombatSwitcher } from './WhombatSwitcher';

const NAV_ICONS: Record<AssistantNavId, LucideIcon> = {
  chat: MessageCircle,
  // The person's software projects in T3 Code (Whombat projects-place.md).
  projects: LayoutGrid,
  // What needs the person: what comes in for them to decide (needs-you-list.md NYL-05).
  needsYou: Inbox,
  // Servers and Connections, places of their own (servers-connections-places.md).
  servers: Server,
  connections: Plug,
  automations: Zap,
  finance: ReceiptEuro,
  screens: Monitor,
  files: Folder,
  vault: Lock,
};

export interface AssistantSidebarProps {
  model: AssistantSidebarModel;
  onSignOut: () => void;
}

/**
 * The sidebar (final-shell-web.md; mock 1; one-whombat.md ONE-04): the burrow alone, with room under it (with other
 * Whombats it opens them, whombat-switcher.md), the places in one order — Chat, Inbox, Servers,
 * Connections, Automations, Files, Vault (Search is ⌘K / Ctrl K; Settings is in the account menu and ⌘, / Ctrl ,;
 * Servers and Connections carry the worst mark of what they hold, servers-connections-places.md) — then the
 * person, whose row opens the account menu. Rows are links; the selected one has the
 * `sel` background, weight 600 and `aria-current="page"`; a badge's number is said once, in the row's name. The lists
 * scroll between the burrow and the person. Below 1024 px the same sidebar is the Places drawer (ShellLayout).
 * Memoized: the shell renders on every realtime event, the sidebar only when what it shows changes.
 */
export const AssistantSidebar = memo(function AssistantSidebar({ model, onSignOut }: AssistantSidebarProps) {
  const { t, tag: uiLocale } = useWebI18n();
  const ids = useId();
  // A place's right-click menu (chat-clear.md AP-4500…AP-4507); one open at a time.
  const menu = useRowMenu();
  // The list shows beside a page on a wide window, unless Ask took its room.
  const askOpen = useRouterState({ select: (st) => (st.location.search as { ask?: string }).ask === '1' });
  const split = useInboxSplit() && !askOpen;
  const navigate = useNavigateHref();
  const clear = useClearChat(model.burrowSlug);
  const settleFinished = useSettleFinishedThreads(model.burrowSlug);
  // New channel's dialog: opened from the row under Chat and from Chat's right-click menu.
  const [newChannel, setNewChannel] = useState(false);
  const onMenu = (row: Pick<AssistantNavRow, 'id' | 'href' | 'label'>) => {
    const entries = navMenu(row, model, uiLocale);
    // Nothing to offer: no menu, and the sidebar holds back the browser's (AP-4501).
    if (!entries.length) return undefined;
    return (event: MouseEvent<HTMLAnchorElement>) =>
      menu.open(
        event,
        `nav:${row.id}`,
        row.label,
        entries.map(
          (e): ContextMenuItem => ({
            label: e.label,
            ...(e.danger && { danger: true, separated: true }),
            ...(e.separated && !e.danger && { separated: true }),
            onSelect: () => {
              if (e.href) navigate(e.href);
              else if (e.id === 'new-channel') setNewChannel(true);
              else if (e.id === 'settle-finished') settleFinished('chat');
              else clear.ask('chat');
            },
          }),
        ),
      );
  };
  return (
    <aside className={styles.side} aria-label={t('sidebar.label')} onContextMenu={noBrowserMenu}>
      <WhombatSwitcher burrowName={model.burrowName} />

      <div className={styles.lists}>
        <nav className={styles.nav} aria-label="Whombat">
          {model.nav.map((row) => {
            // With rooms under it, Chat shows their sum as a quiet count, and the open room is the current page.
            const rooms = row.id === 'chat' && model.channels?.nested ? model.channels : null;
            const roomOpen = rooms?.rows.some((r) => r.selected) ?? false;
            const total = rooms ? rooms.total : null;
            return (
              <Fragment key={row.id}>
                <AppLink
                  href={row.href}
                  className={cx(
                    styles.navRow,
                    row.selected && styles.on,
                    menu.openKey === `nav:${row.id}` && styles.menuOpen,
                  )}
                  aria-current={row.selected && !roomOpen ? 'page' : undefined}
                  aria-label={
                    rooms
                      ? total
                        ? `${row.label}, ${total} ${t('sidebar.unread')}`
                        : row.label
                      : row.ariaLabel
                  }
                  data-nav={row.id}
                  // A member's Chat has nothing of the owner's to offer on a right-click.
                  onContextMenu={model.member ? undefined : onMenu(row)}
                  onClick={
                    row.pageOpen && split
                      ? (event: MouseEvent<HTMLAnchorElement>) => {
                          // Its list is beside the open page already: nothing to open again.
                          if (!event.metaKey && !event.ctrlKey && !event.shiftKey) event.preventDefault();
                        }
                      : undefined
                  }
                >
                  <Icon icon={NAV_ICONS[row.id]} size={20} />
                  <span className={styles.navLabel}>{row.label}</span>
                  {/* The number is in the row's name already: drawn, not said again. */}
                  {rooms ? (
                    total ? (
                      <span className={styles.count} aria-hidden="true" data-chat-total="">
                        {total}
                      </span>
                    ) : null
                  ) : row.mark ? (
                    <StatusMark
                      className={styles.navMark}
                      level={row.mark === 'bad' ? 'notWorking' : 'needsLook'}
                      label={null}
                    />
                  ) : row.badge !== null ? (
                    <span
                      className={cx(
                        styles.count,
                        styles.badge,
                        row.badgeTone && variantClass(styles, 'badge', row.badgeTone),
                      )}
                      aria-hidden="true"
                    >
                      {row.badge}
                    </span>
                  ) : row.unread !== null ? (
                    <span className={styles.unread} aria-hidden="true">
                      {row.unread}
                    </span>
                  ) : null}
                </AppLink>
                {row.id === 'projects' && model.projects ? (
                  <SidebarProjects section={model.projects} />
                ) : null}
                {rooms ? (
                  <ChatRooms
                    burrow={model.burrowSlug}
                    section={rooms}
                    open={newChannel}
                    onOpenChange={setNewChannel}
                    // Private is Chat: it has Chat's right-click menu.
                    privateMenu={onMenu({ id: 'chat', href: '/chat', label: rooms.rows[0]?.label ?? '' })}
                    menuOpen={menu.openKey === 'nav:chat'}
                    menu={menu}
                    onCreated={(id) => navigate(`/channels/${id}`)}
                  />
                ) : null}
              </Fragment>
            );
          })}
        </nav>

        {/* Without a channel the owner makes the first from Chat's right-click menu: its dialog lives here. */}
        {model.channels && !model.channels.nested && model.channels.create ? (
          <NewChannelDialog
            burrow={model.burrowSlug}
            open={newChannel}
            onOpenChange={setNewChannel}
            first
            onCreated={(c) => {
              setNewChannel(false);
              navigate(`/channels/${c.id}`);
            }}
          />
        ) : null}

        {model.chats.length > 0 && (
          <section aria-labelledby={`${ids}-chats`}>
            <div className={styles.label}>
              <h2 id={`${ids}-chats`} className={styles.labelText}>
                {t('sidebar.conversations')}
              </h2>
            </div>
            {model.chats.map((c) => (
              <Link
                key={c.id}
                to="/chats/$id"
                params={{ id: c.id }}
                className={cx(styles.conv, c.selected && styles.on, c.bold && styles.bold)}
                aria-current={c.selected ? 'page' : undefined}
                title={c.title}
                data-chat={c.id}
              >
                <span className={styles.convTitle}>{c.title}</span>
                {c.unread > 0 && !c.selected ? (
                  <span className={styles.unread}>
                    {c.unread}
                    <span className={styles.srOnly}> {t('sidebar.unread')}</span>
                  </span>
                ) : null}
              </Link>
            ))}
          </section>
        )}
      </div>

      {model.ask && (
        <Link to="/chats/$id" params={{ id: 'new' }} className={styles.ask} data-ask-whombat="">
          <Icon icon={Plus} size={15} />
          {model.ask}
        </Link>
      )}

      <Me model={model} onSignOut={onSignOut} />
      {menu.element}
      {clear.element}
    </aside>
  );
}, sameSidebar);

/**
 * The rooms under Chat (members-channels.md), one step in on a quiet rail: Private with its lock, each `# name` with
 * its signs (a pulsing dot while the assistant works there, a lock on a channel only the people picked see, `@n` or the
 * count), and for the owner and admins New channel, which opens its dialog here. For them a channel's right-click
 * menu has Channel settings and Archive channel, which archives at once and leaves the channel if it is open; a
 * member's channels have no menu.
 */
function ChatRooms({
  burrow,
  section,
  open,
  onOpenChange: setOpen,
  privateMenu,
  menuOpen,
  menu,
  onCreated,
}: {
  burrow: string;
  section: ChannelsSidebarSection;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  privateMenu: ((event: MouseEvent<HTMLAnchorElement>) => void) | undefined;
  menuOpen: boolean;
  menu: RowMenu;
  onCreated: (id: string) => void;
}) {
  const { t, tag } = useWebI18n();
  const firstChannel = !section.rows.some((r) => r.kind === 'channel');
  // New channel is the owner's and admins', and so is setting up and archiving one.
  const manages = section.create !== null;
  const { data: listed } = useChannels(manages ? burrow : null);
  const update = useUpdateChannel(burrow);
  const toast = useToast();
  const navigate = useNavigateHref();
  const [settingUpId, setSettingUp] = useState<string | null>(null);
  const settingUp = listed?.channels.find((c) => c.id === settingUpId && !c.archived) ?? null;
  // An archived channel that is open leaves for the channels' page, as its own settings do.
  const leave = (id: string) => {
    if (section.rows.some((r) => r.id === id && r.selected)) navigate('/channels', { replace: true });
  };
  const archive = async (id: string) => {
    try {
      const why = channelRefusal(await update.mutateAsync({ conversationId: id, archived: true }), tag);
      if (why) toast.show(why);
      else leave(id);
    } catch (err) {
      toast.show(membersErrorText(err, tag));
    }
  };
  const channelMenu = (r: ChannelsSidebarSection['rows'][number]) =>
    manages && r.kind === 'channel'
      ? (event: MouseEvent<HTMLAnchorElement>) =>
          menu.open(event, `channel:${r.id}`, channelLabel(r.label, tag), [
            { label: t('mc.channels.settings'), onSelect: () => setSettingUp(r.id) },
            {
              label: t('mc.channels.archive'),
              danger: true,
              separated: true,
              onSelect: () => void archive(r.id),
            },
          ])
      : undefined;
  return (
    <div className={styles.rooms} data-channels="">
      {section.rows.map((r) => (
        <AppLink
          key={r.id}
          href={r.href}
          className={cx(
            styles.channelRow,
            r.selected && styles.channelOn,
            r.fresh && styles.channelNew,
            r.kind === 'private' && menuOpen && styles.menuOpen,
            menu.openKey === `channel:${r.id}` && styles.menuOpen,
          )}
          aria-current={r.selected ? 'page' : undefined}
          aria-label={r.ariaLabel}
          data-channel={r.id}
          onContextMenu={r.kind === 'private' ? privateMenu : channelMenu(r)}
        >
          <span className={styles.channelGlyph} aria-hidden="true">
            {r.kind === 'private' ? <Icon icon={Lock} size={14} /> : '#'}
          </span>
          <span className={styles.channelName}>{r.label}</span>
          {r.picked ? (
            <span className={styles.channelLock} aria-hidden="true" data-channel-picked="">
              <Icon icon={Lock} size={14} />
            </span>
          ) : null}
          {r.working || r.mentions !== null || r.unread !== null ? (
            <span className={styles.channelTail} aria-hidden="true">
              {r.working ? <span className={styles.working} data-channel-working="" /> : null}
              {r.mentions !== null ? (
                <span className={cx(styles.unread, styles.mention)} data-channel-mentions="">
                  @{r.mentions}
                </span>
              ) : r.unread !== null ? (
                <span className={styles.unread}>{r.unread}</span>
              ) : null}
            </span>
          ) : null}
        </AppLink>
      ))}
      {section.create ? (
        <>
          <button
            type="button"
            className={cx(styles.channelRow, styles.channelAdd)}
            onClick={() => setOpen(true)}
            data-new-channel-row=""
          >
            <span className={styles.channelGlyph} aria-hidden="true">
              <Icon icon={Plus} size={14} />
            </span>
            <span className={styles.channelName}>{section.create}</span>
          </button>
          <NewChannelDialog
            burrow={burrow}
            open={open}
            onOpenChange={setOpen}
            first={firstChannel}
            onCreated={(c) => {
              setOpen(false);
              onCreated(c.id);
            }}
          />
          <ChannelSettingsDialog
            burrow={burrow}
            channel={settingUp}
            onClose={() => setSettingUp(null)}
            onArchived={() => {
              setSettingUp(null);
              if (settingUpId) leave(settingUpId);
            }}
          />
        </>
      ) : null}
    </div>
  );
}

/**
 * The shell builds a new model whenever the chats or Home change; the sidebar draws again only when the model says
 * something else (an unread count on the chat that is open shows nowhere).
 */
function sameSidebar(a: AssistantSidebarProps, b: AssistantSidebarProps): boolean {
  return a.onSignOut === b.onSignOut && replaceEqualDeep(a.model, b.model) === a.model;
}

/**
 * Right-clicking the sidebar shows its own menu or nothing (AP-4501): the browser's stays only in a field, where it
 * pastes and spells.
 */
function noBrowserMenu(event: MouseEvent<HTMLElement>) {
  if (!(event.target as Element).closest('input, textarea, [contenteditable="true"]')) event.preventDefault();
}

/** The account menu's words (the mock's “Account menu” section); the theme's and the update's are shared. */
const THEME_ICONS: Record<ThemeChoice, LucideIcon> = { light: Sun, dark: Moon, system: Monitor };

/** Settings' shortcut as the person's keyboard writes it: “⌘ ,” on a Mac, “Ctrl ,” elsewhere. */
function settingsShortcut(): string {
  return isApplePlatform() ? '⌘ ,' : 'Ctrl ,';
}

/**
 * The person at the bottom: their face and name, a button that opens the account menu above it — their face and name
 * again as the way to their profile, the theme (Light · Dark · Auto), Settings with its shortcut, then the phone app,
 * Report a problem or idea (where the person may send one or has some) and signing out, and last the version with
 * whether an update waits. Their other settings (notifications, devices, shared links, prompts) are in Settings → You.
 */
export function Me({
  model,
  onSignOut,
  profileLabel,
  settingsChoices,
}: {
  model: Pick<AssistantSidebarModel, 'me' | 'member' | 'burrowSlug'>;
  onSignOut: () => void;
  /** Optional explicit profile subtitle (e.g. “Profile · Home” in All Whombats so it names the box). */
  profileLabel?: string;
  /** When set in All Whombats, replaces the single Settings link with an explicit choice per Whombat. */
  settingsChoices?: readonly { device: string; label: string; onOpen: () => void }[];
}) {
  const { t } = useWebI18n();
  const reports = useLocaleWords(teamReportWords);
  const SETTINGS_HOME_TEXT = useSettingsHomeText();
  const [open, setOpen] = useState(false);
  const menuId = useId();
  const { me } = model;
  // Asked with the sidebar, not when the menu opens, so the line is there at once (and nothing moves under the
  // pointer).
  // A member's menu has only what is theirs (members-channels.md): no phone pairing, reports or versions of the box.
  const member = model.member === true;
  const teamReports = useTeamReportsEntry(member ? null : model.burrowSlug);
  // The versions are read once the pointer or the focus comes to the person's row, so opening a Whombat asks one
  // thing less and the footer is usually there when the menu opens. Settings' code is fetched then too: its menu is
  // where Settings opens from.
  const [near, setNear] = useState(false);
  const versions = useWhombatVersions(!member && (near || open));
  const router = useRouter();
  const oneSettings = !settingsChoices?.length;
  const comeNear = () => {
    if (!near && oneSettings) preloadAddress(router, '/settings');
    setNear(true);
  };
  const close = () => setOpen(false);
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape' && open) {
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
    }
  };
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: closes the account menu on Esc from inside it
    <div
      className={styles.me}
      onKeyDown={onKeyDown}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOpen(false);
      }}
    >
      {open && (
        <div id={menuId} className={styles.menu} data-account-menu="">
          <Link
            to="/settings"
            search={{ tab: 'profile' } as never}
            className={styles.who}
            onClick={close}
            data-account-profile=""
          >
            <PersonAvatar avatarUrl={me.avatarUrl} initials={me.initials} tone={me.tone} size={36} />
            <span className={styles.whoText}>
              <b>{me.name}</b>
              <span>{profileLabel ?? t('account.profile')}</span>
            </span>
            <Icon icon={ChevronRight} size={16} className={styles.whoChevron} />
          </Link>
          <ThemeChoices />
          <hr className={styles.menuDivider} />
          {settingsChoices && settingsChoices.length > 0 ? (
            settingsChoices.map((choice) => (
              <button
                key={choice.device}
                type="button"
                className={styles.menuItem}
                data-account-settings={choice.device}
                onClick={() => {
                  close();
                  choice.onOpen();
                }}
              >
                <Icon icon={Settings2} size={16} className={styles.menuIcon} />
                {choice.label}
              </button>
            ))
          ) : (
            <Link
              to="/settings"
              className={styles.menuItem}
              onClick={close}
              aria-keyshortcuts="Control+, Meta+,"
              data-account-settings=""
            >
              <Icon icon={Settings2} size={16} className={styles.menuIcon} />
              {SETTINGS_HOME_TEXT.title}
              <Kbd className={styles.menuKbd} aria-hidden="true">
                {settingsShortcut()}
              </Kbd>
            </Link>
          )}
          <hr className={styles.menuDivider} />
          {/* Pairing the phone app is the owner's; a member joins on a phone by their own invitation. */}
          {member ? null : (
            <Link
              to="/settings"
              search={{ tab: 'security', part: 'phone' } as never}
              className={styles.menuItem}
              onClick={close}
            >
              <Icon icon={Smartphone} size={16} className={styles.menuIcon} />
              {t('account.phoneApp')}
            </Link>
          )}
          {/* Reports to the Whombat Team: only where one can be sent or some exist. */}
          {teamReports ? (
            <Link to="/reports" className={styles.menuItem} onClick={close} data-account-reports="">
              <Icon icon={MessageSquare} size={16} className={styles.menuIcon} />
              {reports.entry}
            </Link>
          ) : null}
          <button type="button" className={styles.menuItem} onClick={onSignOut}>
            <Icon icon={LogOut} size={16} className={styles.menuIcon} />
            {t('account.signOut')}
          </button>
          {member ? null : (
            <>
              <hr className={styles.menuDivider} />
              <AccountMenuVersion versions={versions} onNavigate={close} />
            </>
          )}
        </div>
      )}
      <button
        type="button"
        className={styles.user}
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={`${t('account.label')}, ${me.name}`}
        title={t('account.label')}
        data-me=""
        onPointerEnter={comeNear}
        onFocus={comeNear}
        onClick={() => setOpen((v) => !v)}
      >
        <PersonAvatar avatarUrl={me.avatarUrl} initials={me.initials} tone={me.tone} size={32} />
        <span className={styles.userText}>
          <b>{me.name}</b>
        </span>
      </button>
    </div>
  );
}

/**
 * Light · Dark · Auto, the same words and order as the phone's. The menu stays open, so the change is seen; Auto
 * follows the computer's own setting. Each choice is kept on this device and in the person's account.
 */
function ThemeChoices() {
  const THEME_WORDS = useThemeWords();
  const { choice, setChoice } = useTheme();
  return (
    <SegmentedControl
      label={THEME_WORDS.title}
      value={choice}
      onChange={setChoice}
      variant="soft"
      className={styles.theme}
      options={THEME_CHOICES.map((value) => ({
        value,
        label: (
          <>
            <Icon icon={THEME_ICONS[value]} size={14} />
            {THEME_WORDS.choices[value]}
          </>
        ),
      }))}
    />
  );
}
