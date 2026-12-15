import { Outlet, useRouterState } from '@tanstack/react-router';
import {
  chatRoomsOf,
  codeSidebarSection,
  needsYouBadge,
  needsYouStatusLevel,
  needsYouWorst,
} from '@whombat/client';
import { useDeskScreens } from '@whombat/client/desk/react';
import { useFinanceStatus } from '@whombat/client/finance/status';
import { useHostsStatus } from '@whombat/client/hosts/status';
import { WHATS_NEW_PATH } from '@whombat/client/managed';
import {
  useBootstrap,
  useChannels,
  useChats,
  useCodeProjects,
  useHomeOverview,
  useMyRole,
  useTheAgent,
} from '@whombat/client/react';
import { softwareOn } from '@whombat/core';
import { topics } from '@whombat/core/contracts';
import { lazy, Suspense, useCallback, useMemo } from 'react';
import { BurrowAgentLook } from '../../features/agent/look';
import { useInboxSplit } from '../../features/chats/inboxNav';
import { DeskUnlockNotice } from '../../features/desk/DeskUnlock';
import { useDeskHere } from '../../features/desk/useDeskHere';
import { MessageFilesProvider } from '../../features/messaging/messageFiles';
import { useOpenTask, useRunningTasks } from '../../features/things/tasks/taskTracker';
import { withCatalogParts } from '../../i18n/parts';
import { useOwnerLocaleSync, useWebI18n } from '../../i18n/provider';
import { appPlaceWords } from '../../i18n/shared';
import { LinkBanner } from '../../managed/LinkBanner';
import { MovedBanner } from '../../managed/MovedBanner';
import { PasskeyNotices } from '../../managed/PasskeyNotices';
import { WhatsNewNotice } from '../../managed/WhatsNewNotice';
import { useWebPushOnLoad } from '../../push/useWebPush';
import { useOpenBurrow } from '../routing/openBurrow';
import { isRememberedMember } from '../services';
import { AgentsBlockedNotice } from './AgentsBlockedNotice';
import { AssistantSidebar } from './AssistantSidebar';
import {
  type AssistantNavRow,
  assistantConversationPaths,
  buildAssistantSidebarModel,
} from './assistantSidebarModel';
import { type ChannelsSidebarSection, channelsSidebar } from './channelsSidebar';
import { DemoNotice } from './DemoNotice';
import {
  useBurrowRealtime,
  useNeedsYouToast,
  useServiceWorkerRegistration,
  useShellKeyboard,
  useShellThemeSync,
  useSignOut,
} from './hooks';
import { ModalHost, PaneHost } from './hosts';
import { parseShellLocation, type ShellLocation } from './location';
import { NeedsYouBarLink } from './NeedsYouBarLink';
import { ShellError, ShellLayout, ShellPending } from './ShellLayout';
import { modalFor, paneFor } from './shellState';
import { useThreadOrigin } from './threadOrigin';
import { useReportScreenView } from './useReportScreenView';
import { useUnreadIndicator } from './useUnreadIndicator';

/** The servers' task tracker (PX-05): outcome toasts and the task dialog, wherever the person goes meanwhile. */
const HostTasks = lazy(
  withCatalogParts(['servers'], () =>
    import('../../features/things/tasks/HostTasks').then((m) => ({ default: m.HostTasks })),
  ),
);

/** Mounts the lazy HostTasks tracker and servers word catalog only once a server task is active or opened. */
function LazyHostTasks() {
  const open = useOpenTask();
  const running = useRunningTasks();
  if (!open && running.length === 0) return null;
  return (
    <Suspense fallback={null}>
      <HostTasks />
    </Suspense>
  );
}

/**
 * Layout of every burrow route: sidebar (live from the bootstrap + realtime), the screen, the
 * right pane and the modals, plus the burrow's socket, the per-user theme and global shortcuts. A member of the
 * Whombat gets the member's shell (members-channels.md): the channels and their own settings, nothing that asks
 * for the owner's things.
 */
export function BurrowShell() {
  const burrow = useOpenBurrow();
  const role = useMyRole(burrow);
  const member = role.known ? role.role === 'member' : isRememberedMember(burrow);
  // What is on screen, so the Whombat keeps back a push for what the person is reading already.
  useReportScreenView(burrow, !member);
  return (
    // Every picture of the agent in this Whombat shows its own look (Dusty or one of his friends).
    <BurrowAgentLook burrow={burrow}>
      {member ? <MemberShell burrow={burrow} /> : <OwnerShell burrow={burrow} />}
    </BurrowAgentLook>
  );
}

function OwnerShell({ burrow }: { burrow: string }) {
  const { t, tag } = useWebI18n();
  const {
    data: bootstrap,
    error: bootstrapError,
    refetch: refetchBootstrap,
  } = useBootstrap({
    params: { burrow },
  });
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const href = useRouterState({ select: (s) => s.location.href });
  const search = useRouterState({ select: (s) => s.location.search });

  const location = useMemo(
    () => parseShellLocation(pathname, search as Record<string, unknown>),
    [pathname, search],
  );
  const pane = paneFor(location, search as Record<string, unknown>);
  // How it's doing shows the desk's unlock request as a NEEDS YOU row; the notice steps aside there.
  const onWhombatOverview =
    location.kind === 'settings' &&
    (search as Record<string, unknown>).tab === 'status' &&
    !(search as Record<string, unknown>).part;
  const modal = modalFor(search as Record<string, unknown>);
  // The sidebar's reads (AP-1256): your things and the one Needs you count from Home, the chats.
  const { data: home } = useHomeOverview({ params: { burrow } }, { retry: false });
  const things = home?.things;
  const needs = needsYouBadge(home);
  // The badge's colour (Whombat sidebar.md SB-02): the worst item's that needs the person.
  const worst = home ? needsYouWorst(home) : null;
  // The top bar's count turns red only when something that needs the person isn't working.
  const broken = useMemo(
    () =>
      (home?.needsYouList ?? home?.needsYou ?? []).some(
        (i) => (i.group ?? 'you') === 'you' && needsYouStatusLevel(i) === 'notWorking',
      ),
    [home?.needsYouList, home?.needsYou],
  );
  const { data: chats } = useChats({ params: { burrow }, query: {} }, { retry: false });
  // Chat (chat-channel.md AP-2401): Chat and Feedback lead the sidebar, with their unread counts.
  const rooms = useMemo(() => chatRoomsOf(chats?.chats), [chats?.chats]);
  // Servers in the menu and its Add a server (servers-connections-places.md): whether the hosts service runs here.
  const { data: hostsStatus } = useHostsStatus({ params: { burrow } }, { retry: false });
  const hosts = useMemo(() => (hostsStatus ? { present: hostsStatus.present } : undefined), [hostsStatus]);
  // Finance (Whombat finance.md): the owner's place, once it is on; nobody else's sidebar asks.
  const finance = useFinanceStatus(burrow).shown;
  // Screens (Whombat desk-display.md DK-217): its place once *Screens in the app* is on; a box without it never says so.
  const screens = useDeskScreens(useDeskHere(burrow).api).data?.inApp === true;
  // Projects (Whombat projects-place.md): asked only while software development is on; a Whombat without the place
  // answers that it doesn't know it, and then there is no row.
  const codeProjects = useCodeProjects(softwareOn(bootstrap?.burrow) ? burrow : null);
  const projectId = location.kind === 'projects' ? location.id : null;
  const projects = useMemo(
    () =>
      codeProjects.shown && codeProjects.data
        ? codeSidebarSection(codeProjects.data.projects, projectId)
        : null,
    [codeProjects.shown, codeProjects.data, projectId],
  );
  // The rooms under Chat (members-channels.md): Private first, then each channel; none on an older Whombat.
  const { data: channelList } = useChannels(burrow);
  const assistant = useTheAgent(burrow).words.name;
  const channels = useMemo(
    () =>
      channelsSidebar({
        channels: channelList?.channels,
        location,
        viewer: 'owner',
        // Chat's count as its place row had it: Feedback opens from Chat's head, so its new replies count here too.
        privateUnread:
          (rooms.chat?.unread ?? 0) +
          (location.kind === 'room' && location.room === 'feedback' ? 0 : (rooms.feedback?.unread ?? 0)),
        locale: tag,
        assistant,
        unreadWords: (n) => `${n} ${t('sidebar.unread')}`,
        newChannel: t('mc.channels.new'),
      }),
    [channelList?.channels, location, rooms.chat?.unread, rooms.feedback?.unread, tag, t, assistant],
  );
  // The model follows the parts of the bootstrap it reads, so the sidebar isn't drawn again on every bootstrap change
  // (an unread count elsewhere, presence).
  const burrowInfo = bootstrap?.burrow;
  const me = bootstrap?.me;
  const principals = bootstrap?.principals;
  const model = useMemo(
    () =>
      burrowInfo && me
        ? buildAssistantSidebarModel(
            { burrow: burrowInfo, me, principals },
            {
              location,
              things,
              chats: chats?.chats,
              // What needs the person: the one count (needs-you-list.md NYL-04).
              needsYou: needs,
              needsYouWorst: worst,
              needsYouBroken: broken,
              hosts,
              rooms,
              finance,
              screens,
              projects,
            },
          )
        : null,
    [
      burrowInfo,
      me,
      principals,
      location,
      things,
      needs,
      worst,
      broken,
      chats?.chats,
      hosts,
      rooms,
      finance,
      screens,
      projects,
    ],
  );
  // Chat keeps its row; its rooms hang under it.
  const sidebarModel = useMemo(() => (model ? { ...model, channels } : null), [model, channels]);
  const paths = useMemo(() => (model ? assistantConversationPaths(model) : []), [model]);

  // The shell also listens to the burrow's servers (Whombat ONE-DW30, AP-1275): `hosts.alert`, `hosts.enrollment` and
  // `hosts.resync` refetch Home's Needs you and Watch (the Servers card and pages follow `hosts.server` themselves).
  const realtimeTopics = useMemo(
    () => (bootstrap ? [...bootstrap.realtime.topics, topics.hosts(bootstrap.burrow.id)] : undefined),
    [bootstrap],
  );
  useBurrowRealtime(burrow, realtimeTopics);
  useShellThemeSync(burrow, bootstrap?.preferences.theme);
  // The owner's language as the box stores it (absent means English); unknown until the bootstrap arrives.
  useOwnerLocaleSync(bootstrap ? (bootstrap.preferences.locale ?? null) : undefined);
  // Where a room's thread was opened from: its back link and Escape go back there.
  const { words } = useTheAgent(burrow);
  const thingName = useCallback((id: string) => things?.find((t) => t.id === id)?.name ?? null, [things]);
  const origin = useThreadOrigin(
    href,
    pathname,
    pane?.kind === 'thread' && pane.room ? pane.threadId : null,
    useMemo(() => ({ thing: thingName, assistant: words.name }), [thingName, words.name]),
  );
  useShellKeyboard({ burrow, location, href, pathname, pane, modal, conversationPaths: paths, origin });
  // On a wide screen Chat's and Feedback's thread sits beside their list instead of over it.
  const split = useInboxSplit();
  const beside = split && pane?.kind === 'thread' && (!!pane.room || !!pane.channel);
  useServiceWorkerRegistration();
  // Notifications come on by themselves where this browser already allows them.
  useWebPushOnLoad();
  useNeedsYouToast(bootstrap?.me.id);
  useUnreadIndicator(bootstrap?.sidebar);
  const signOut = useSignOut();
  const onSignOut = useCallback(() => void signOut(), [signOut]);

  if (!sidebarModel)
    return bootstrapError ? <ShellError onRetry={() => void refetchBootstrap()} /> : <ShellPending />;

  return (
    // Save to Files on messages' files, in the conversation and its thread pane alike (AP-834).
    <MessageFilesProvider burrow={burrow}>
      <ShellLayout
        sidebar={<AssistantSidebar model={sidebarModel} onSignOut={onSignOut} />}
        pane={
          <Suspense fallback={null}>
            <PaneHost burrow={burrow} pane={pane} origin={origin} beside={beside} />
          </Suspense>
        }
        paneFocus={pane?.kind === 'thread' && pane.focus && !beside}
        paneBeside={beside}
        navKey={href}
        // On the Inbox the page itself is the list.
        barEnd={location.kind === 'needsYou' ? null : <NeedsYouBarLink count={needs} broken={broken} />}
        modals={
          <>
            <Suspense fallback={null}>
              <ModalHost burrow={burrow} modal={modal} />
            </Suspense>
            <LazyHostTasks />
          </>
        }
        notice={
          // Stacked above the screen in this order, each a full-width line (AP-794, AP-795, AP-3008).
          <>
            {/* The hosted app's demo: says so on every screen, with the way back. */}
            <DemoNotice />
            <AgentsBlockedNotice burrow={burrow} onSettings={location.kind === 'settings'} />
            {/* Whombat Link ending or ended: what still works, and Turn on Tailscale. */}
            <LinkBanner />
            {/* At the box's old address after a change: where it moved, and the way there. */}
            <MovedBanner />
            <PasskeyNotices onSettings={location.kind === 'settings'} />
            {/* After an update: once, with the way to What's new. */}
            <WhatsNewNotice onWhatsNew={pathname === WHATS_NEW_PATH || modal?.kind === 'whatsNew'} />
            <DeskUnlockNotice burrow={burrow} hidden={onWhombatOverview} />
          </>
        }
      >
        {/* Another burrow is another world: its screens start afresh (AP-361). */}
        <Outlet key={burrow} />
      </ShellLayout>
    </MessageFilesProvider>
  );
}

/**
 * A member's shell (members-channels.md): the sidebar with the channels only and the account menu without
 * the owner's parts; the channel's thread and Settled beside it; no Inbox count, no banners about the box, no modals.
 * It reads only what a member's session may: the bootstrap made from `me.get` and the people, and the channels.
 */
function MemberShell({ burrow }: { burrow: string }) {
  const { t, tag } = useWebI18n();
  const { data: bootstrap, error: bootstrapError, refetch } = useBootstrap({ params: { burrow } });
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const href = useRouterState({ select: (s) => s.location.href });
  const search = useRouterState({ select: (s) => s.location.search });
  const location = useMemo(
    () => parseShellLocation(pathname, search as Record<string, unknown>),
    [pathname, search],
  );
  const pane = paneFor(location, search as Record<string, unknown>);
  // An admin is a member with the admin's parts: every channel, New channel (Whombat members-channels.md).
  const role = useMyRole(burrow);
  const viewer = role.role === 'member' && role.admin ? 'admin' : 'member';
  const assistant = useTheAgent(burrow).words.name;
  const { data: channelList } = useChannels(burrow);
  const channels = useMemo(
    () =>
      channelsSidebar({
        channels: channelList?.channels ?? (channelList === undefined ? undefined : []),
        location,
        viewer,
        locale: tag,
        assistant,
        unreadWords: (n) => `${n} ${t('sidebar.unread')}`,
        newChannel: t('mc.channels.new'),
      }),
    [channelList, location, viewer, tag, t, assistant],
  );
  const chatRow = useMemo(() => memberChatRow(location, channels), [location, channels]);
  const nav = useMemo(() => [chatRow], [chatRow]);
  const burrowInfo = bootstrap?.burrow;
  const me = bootstrap?.me;
  const model = useMemo(
    () =>
      burrowInfo && me
        ? {
            burrowName: burrowInfo.name,
            burrowSlug: burrowInfo.slug,
            ask: null,
            nav,
            roomPaths: [],
            servers: null,
            things: [],
            thingsKnown: true,
            chats: [],
            me: {
              id: me.id,
              name: me.name,
              initials: me.initials,
              tone: me.tone,
              title: me.title,
              ...(me.avatarUrl && { avatarUrl: me.avatarUrl }),
            },
            channels,
            member: true,
          }
        : null,
    [burrowInfo, me, channels, nav],
  );
  const paths = useMemo(() => (channels?.rows ?? []).map((r) => r.href), [channels]);
  useBurrowRealtime(burrow, bootstrap?.realtime.topics);
  useShellThemeSync(burrow, bootstrap?.preferences.theme);
  useOwnerLocaleSync(bootstrap ? (bootstrap.preferences.locale ?? null) : undefined);
  useShellKeyboard({
    burrow,
    location,
    href,
    pathname,
    pane,
    modal: null,
    conversationPaths: paths,
    origin: null,
  });
  const split = useInboxSplit();
  const beside = split && pane?.kind === 'thread' && !!pane.channel;
  useServiceWorkerRegistration();
  useWebPushOnLoad();
  const signOut = useSignOut();
  const onSignOut = useCallback(() => void signOut(), [signOut]);

  if (!model) return bootstrapError ? <ShellError onRetry={() => void refetch()} /> : <ShellPending />;

  return (
    <MessageFilesProvider burrow={burrow}>
      <ShellLayout
        sidebar={<AssistantSidebar model={model} onSignOut={onSignOut} />}
        pane={
          <Suspense fallback={null}>
            <PaneHost burrow={burrow} pane={pane} origin={null} beside={beside} />
          </Suspense>
        }
        paneFocus={pane?.kind === 'thread' && pane.focus && !beside}
        paneBeside={beside}
        navKey={href}
        barEnd={null}
        modals={null}
        notice={
          <>
            <DemoNotice />
            {/* On a Whombat's own page: “Use your passkey here too”, the member's own passkey only. */}
            <PasskeyNotices onSettings={location.kind === 'settings'} member />
          </>
        }
      >
        <Outlet key={burrow} />
      </ShellLayout>
    </MessageFilesProvider>
  );
}

/**
 * A member's Chat row: the channels hang under it, so it opens them (`/channels`). It is the selected place only while
 * no room under it is.
 */
function memberChatRow(location: ShellLocation, channels: ChannelsSidebarSection | null): AssistantNavRow {
  const label = appPlaceWords('').chat.label;
  const roomOpen = channels?.rows.some((r) => r.selected) ?? false;
  return {
    id: 'chat',
    label,
    href: '/channels',
    selected: location.kind === 'channel' && !roomOpen,
    badge: null,
    badgeTone: null,
    unread: null,
    mark: null,
    ariaLabel: label,
  };
}
