/**
 * All Whombats uses one shell, with each room, thread and action in its own Whombat's providers.
 * Pages outside All (a server, a run, Settings) open on the Whombat the person was acting in.
 */

import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
  useRouterState,
} from '@tanstack/react-router';
import { memberBootstrap, membersWords, myRoleIn } from '@whombat/client';
import { useBootstrap, useChannelPeople, useMe, useTheAgent } from '@whombat/client/react';
import {
  boxMenu,
  channelGroupWords,
  type GroupedChannel,
  type GroupedPrivate,
  type MenuPlace,
  shortCount,
  unifiedWords,
  type WhombatPoolSnapshot,
  waitingTotal,
} from '@whombat/client/unified';
import { agentLookOf } from '@whombat/core';
import { Inbox, MessageCircle, Search, Zap } from 'lucide-react';
import {
  type MouseEvent,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { BoxProviders, Providers } from '../../app/providers';
import { useNavigateHref, useSearchUpdate } from '../../app/routing/navigation';
import { saveReadingPosition } from '../../app/routing/readingPosition';
import type { AppServices } from '../../app/services';
import { Me } from '../../app/shell/AssistantSidebar';
import sidebarStyles from '../../app/shell/AssistantSidebar.module.css';
import { SEARCH_INPUT_SELECTOR, useBurrowRealtime, useSignOut } from '../../app/shell/hooks';
import { ModalHost } from '../../app/shell/hosts';
import { resolveKeyAction } from '../../app/shell/keyboard';
import { ShellFrame } from '../../app/shell/ShellFrame';
import { ShellLayout } from '../../app/shell/ShellLayout';
import { modalFor } from '../../app/shell/shellState';
import { UnifiedSwitcher } from '../../app/shell/WhombatSwitcher';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { isApplePlatform, Kbd } from '../../components/Kbd';
import { SidePane } from '../../components/SidePane/SidePane';
import { liveT } from '../../i18n/live';
import { useWebI18n } from '../../i18n/provider';
import { appPlaceWords, CHAT_WORDS, PLACES_WORDS, SEARCH_WORDS, SETTLE_WORDS } from '../../i18n/shared';
import { NEW_CHAT_KEY } from '../../managed/placeStorage';
import { ChannelRoomScreen } from '../channels/ChannelRoomScreen';
import { ChannelSettledPane } from '../channels/ChannelSettledPane';
import { ChannelThreadPane } from '../channels/ChannelThreadPane';
import { SubjectChip } from '../chats/SubjectChip';
import { AppLink } from '../files/AppLink';
import { RoomStatus } from '../messaging/ConversationRoom';
import { ThreadPane } from '../messaging/ThreadPane';
import { useNow } from '../messaging/useRoom';
import { AllAutomationsScreen } from './AllAutomations';
import { AllChannels, BoxRooms, useAllChannels } from './AllChannels';
import { AllChatContext, AllChatScreen, type BoxChat, BoxChatRows, useMergedChat } from './AllChat';
import { AllInboxScreen } from './AllInbox';
import { AllSearchScreen } from './AllSearch';
import {
  ALL_AUTOMATIONS_PATH,
  ALL_CHAT_PATH,
  ALL_INBOX_PATH,
  ALL_SEARCH_PATH,
  type AllBox,
  AllWhombatsContext,
  type AllWhombatsValue,
  BOX_ATTR,
  boxOfEvent,
  chatDestination,
  isReady,
  OwnerBoxesContext,
  privateChatHref,
  type ReadyBox,
  useAllWhombats,
} from './allContext';
import { useAllHomeInboxCount } from './allHomes';
import { HomeBoxesSection } from './homeSidebar';
import unifiedStyles from './unified.module.css';
import type { UnifiedSwitch } from './unifiedSwitch';
import { useBoxReads } from './useBoxReads';
import { labelWithAgent, markAgentOf, WhombatMark, WhombatTag } from './WhombatMark';

export interface AllWhombatsProps {
  boxes: readonly AllBox[];
  unified: UnifiedSwitch;
  /** The Whombat used last supplies the language and theme, and the default chat if the person owns it. */
  lastUsed: string | null;
}

/** All Whombats as the name menu's open place. */
const ALL_PLACE: MenuPlace = { kind: 'all' };

function readNewChatBox(): string | null {
  try {
    return window.localStorage.getItem(NEW_CHAT_KEY);
  } catch {
    return null;
  }
}

function keepNewChatBox(device: string): void {
  try {
    window.localStorage.setItem(NEW_CHAT_KEY, device);
  } catch {
    // Not kept: the next visit starts on the Whombat used last.
  }
}

export function AllWhombats({ boxes, unified, lastUsed }: AllWhombatsProps) {
  const ready = boxes.filter(isReady);
  // The lead stays while it can be read, so the page doesn't change language or theme under the person.
  const leadRef = useRef<string | null>(null);
  const lead =
    ready.find((b) => b.device === leadRef.current) ??
    ready.find((b) => b.device === lastUsed) ??
    ready[0] ??
    null;
  leadRef.current = lead?.device ?? null;
  const active = useRef<string | null>(null);
  const [newChat, setNewChat] = useState<string | null>(() => readNewChatBox() ?? lastUsed);
  const setNewChatBox = useCallback((device: string, remember = true) => {
    setNewChat(device);
    if (remember) keepNewChatBox(device);
  }, []);
  const value = useMemo(
    (): AllWhombatsValue | null =>
      lead ? { boxes, unified, active, lead, newChatBox: newChat ?? lead.device, setNewChatBox } : null,
    [boxes, unified, lead, newChat, setNewChatBox],
  );
  if (!value || !lead) return <AllConnecting unified={unified} boxes={boxes} />;
  return (
    <AllWhombatsContext.Provider value={value}>
      <Providers services={lead.services}>
        <AllRouter />
      </Providers>
    </AllWhombatsContext.Provider>
  );
}

/** Keep the same Whombats in Places while their sessions are unavailable. */
function AllConnecting({ unified, boxes }: Pick<AllWhombatsProps, 'unified' | 'boxes'>) {
  const { t, tag: uiLocale } = useWebI18n();
  const w = unifiedWords(uiLocale).switcher;
  const rooms = useAllChannels([], boxes);
  const offline = boxes.length && boxes.every((b) => b.status !== 'open' && b.status !== 'connecting');
  return (
    <div className={unifiedStyles.allWaiting} data-all-whombats="" aria-busy={!offline}>
      <ShellFrame
        sidebar={
          <aside className={sidebarStyles.side} aria-label={t('sidebar.label')} data-all-whombats-sidebar="">
            <UnifiedSwitcher unified={unified} place={ALL_PLACE} />
            <div className={sidebarStyles.lists}>
              <div className={sidebarStyles.navRow}>
                <Icon icon={MessageCircle} size={20} />
                <span className={sidebarStyles.navLabel}>{CHAT_WORDS.chat}</span>
              </div>
              <div className={sidebarStyles.rooms} data-channels="">
                <AllChannels rooms={rooms} active={null} />
              </div>
            </div>
          </aside>
        }
      >
        <div className={unifiedStyles.allWaitingMain}>
          <p role="status">{offline ? w.unreachable(boxes.map((b) => b.name)) : w.connecting}</p>
        </div>
      </ShellFrame>
    </div>
  );
}

function createAllRouter() {
  const root = createRootRoute({ component: AllShell, notFoundComponent: OpenElsewhere });
  const chat = createRoute({ getParentRoute: () => root, path: ALL_CHAT_PATH, component: AllChatScreen });
  const inbox = createRoute({ getParentRoute: () => root, path: ALL_INBOX_PATH, component: AllInboxScreen });
  const automations = createRoute({
    getParentRoute: () => root,
    path: ALL_AUTOMATIONS_PATH,
    component: AllAutomationsScreen,
  });
  const searchRoute = createRoute({
    getParentRoute: () => root,
    path: ALL_SEARCH_PATH,
    component: AllSearchScreen,
  });
  const elsewhere = createRoute({ getParentRoute: () => root, path: '$', component: OpenElsewhere });
  return createRouter({ routeTree: root.addChildren([chat, inbox, automations, searchRoute, elsewhere]) });
}

function AllRouter() {
  const [router, setRouter] = useState<ReturnType<typeof createAllRouter> | null>(null);
  useLayoutEffect(() => {
    const active = createAllRouter();
    // The router queues browser writes. Save the list we are leaving, then commit the entry before
    // the next list's layout reads its bookmark. On Back the browser has already changed entries.
    const stop = active.history.subscribe(({ action, location }) => {
      const current = window.history.state?.__TSR_key;
      if (!current || current === location.state.__TSR_key) return;
      if (action.type === 'PUSH') saveReadingPosition();
      active.history.flush();
    });
    setRouter(active);
    return () => {
      stop();
      // Only the visible app can listen to Back or change the browser address.
      active.history.flush();
      active.history.destroy();
      active.update({ history: createMemoryHistory({ initialEntries: [active.history.location.href] }) });
    };
  }, []);
  return router ? <RouterProvider router={router} /> : null;
}

/** A page of one Whombat (a server, a run, Settings): it opens there, in the Whombat the person was acting in. */
function OpenElsewhere() {
  const all = useAllWhombats();
  const href = useRouterState({ select: (s) => s.location.href });
  const { tag } = useWebI18n();
  const done = useRef(false);
  const target = all.boxes.find((box) => box.device === all.active.current);
  useEffect(() => {
    if (done.current || !target) return;
    done.current = true;
    all.unified.open(target.device, href);
  }, [all, target, href]);
  return target ? null : (
    <RoomStatus
      screen="chat"
      title={CHAT_WORDS.chat}
      action={<AppLink href={ALL_CHAT_PATH}>{unifiedWords(tag).switcher.allWhombats}</AppLink>}
    />
  );
}

/** Tells a services object apart from the next one of the same Whombat (a new session is a new scope). */
const servicesIds = new WeakMap<AppServices, number>();
let nextServicesId = 0;
function servicesKey(services: AppServices): number {
  let id = servicesIds.get(services);
  if (id === undefined) {
    id = ++nextServicesId;
    servicesIds.set(services, id);
  }
  return id;
}

/** Hold the person's choice through reconnects and the membership read. Only a confirmed member or
 * a Whombat that has left the list needs a different default. */
function preferredChatBox(
  all: AllWhombatsValue,
  rooms: ReturnType<typeof useAllChannels>,
  snapshots: readonly WhombatPoolSnapshot[],
) {
  const box = all.boxes.find((b) => b.device === all.newChatBox);
  if (!box || box.status === 'revoked' || box.status === 'unenrolled') return;
  if (box.status === 'connecting') return { box, unavailable: false };
  if (box.status === 'open') {
    // On first connection the pool reads membership before it can name the burrow and mount BoxRooms.
    if (box.burrow === null)
      return { box, unavailable: snapshots.some((s) => s.device === box.device && s.error != null) };
    const source = rooms.sources.get(box.device);
    // Both the channel list and the viewer's key wait for a live membership. Until then owner is also false.
    if (source?.member) return;
    // A failed membership read leaves no private Chat to wait for. An owner can still chat without channels.
    return { box, unavailable: source?.failed === 'membership' };
  }
  if (snapshots.some((s) => s.device === box.device && s.viewerRole === 'member')) return;
  return { box, unavailable: true };
}

/** The frame: the sidebar, the page, and the open thread beside Chat's list. */
function AllShell() {
  const all = useAllWhombats();
  const navigate = useNavigateHref();
  const updateSearch = useSearchUpdate();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const href = useRouterState({ select: (s) => s.location.href });
  const search = useRouterState({ select: (s) => s.location.search }) as Record<string, unknown>;
  const place: 'chat' | 'inbox' | 'automations' | 'search' | null =
    pathname === ALL_INBOX_PATH
      ? 'inbox'
      : pathname === ALL_AUTOMATIONS_PATH
        ? 'automations'
        : pathname === ALL_SEARCH_PATH
          ? 'search'
          : pathname === ALL_CHAT_PATH
            ? 'chat'
            : null;
  const ready = useMemo(() => all.boxes.filter(isReady), [all.boxes]);
  const { t, tag } = useWebI18n();
  const rooms = useAllChannels(ready, all.boxes);
  const destination = place === 'chat' ? chatDestination(search) : null;
  const invalid = place === 'chat' && !destination;
  const channelPage = !!destination?.channel;
  const privatePage = !!destination && !channelPage;
  const scope = destination?.scope ?? null;
  const device = destination?.device;
  const source = device ? rooms.sources.get(device) : undefined;
  const group = rooms.groups.find((g) => g.device === device);
  const channel = channelPage
    ? (group?.rows.find((row) => row.channel.id === destination?.channel) ?? null)
    : null;
  const now = useNow(60_000);
  const lastOutsideSearch = useRef<string>(ALL_CHAT_PATH);
  useEffect(() => {
    if (place !== 'search' && pathname.startsWith(ALL_CHAT_PATH)) lastOutsideSearch.current = href;
  }, [place, pathname, href]);

  // All private pages use the same membership check. The pool's last role can name an offline
  // Whombat in a notice, but it never grants access to the next session on that device.
  const owners = useMemo(
    () => ready.filter((b) => rooms.sources.get(b.device)?.owner),
    [ready, rooms.sources],
  );
  const snapshots = useSyncExternalStore(all.unified.subscribe, all.unified.snapshots, all.unified.snapshots);
  const ownerBoxes = useMemo(
    () => ({
      ready: owners,
      offline: all.boxes.filter(
        (b) =>
          (b.status === 'offline' || b.status === 'error' || b.status === 'updating') &&
          snapshots.some((s) => s.device === b.device && s.viewerRole === 'owner'),
      ),
    }),
    [all.boxes, owners, snapshots],
  );
  const chatBoxes = useMemo(
    () => (scope ? owners.filter((b) => b.device === scope) : owners),
    [owners, scope],
  );
  const { reads: parts, onRead: onPart } = useBoxReads<BoxChat>(chatBoxes);
  const threadId = destination?.thread;
  // Even an exact thread id can occur on two Whombats. Never infer its device from list order.
  const direct = privatePage && device ? parts.get(device) : undefined;
  const openBox = channel || direct?.conversationId ? source?.box : undefined;
  const open = threadId && openBox ? { rootId: threadId, device: openBox.device } : null;
  const chat = useMergedChat(
    chatBoxes,
    parts,
    privatePage ? open : null,
    scope ? undefined : preferredChatBox(all, rooms, snapshots),
    destination,
  );
  const settled = !!channel && !!destination?.settled;
  const beside = chat.split && !!open;
  const closePane = useCallback(() => {
    if (channelPage)
      void updateSearch((s) => ({ ...s, thread: undefined, focus: undefined, settled: undefined }));
    else chat.openThread(null);
  }, [channelPage, chat.openThread, updateSearch]);

  // The Whombat the person acts in: a link that leaves All Whombats opens there.
  useEffect(() => {
    const track = (event: Event) => {
      const device = boxOfEvent(event.target);
      if (device) all.active.current = device;
    };
    document.addEventListener('pointerdown', track, true);
    document.addEventListener('click', track, true);
    document.addEventListener('focusin', track, true);
    return () => {
      document.removeEventListener('pointerdown', track, true);
      document.removeEventListener('click', track, true);
      document.removeEventListener('focusin', track, true);
    };
  }, [all.active]);

  // A thread's address takes precedence over focus, including after Back and a reload.
  const modal = modalFor(search);
  const modalSource = place === 'chat' ? source : rooms.sources.get(all.active.current ?? '');
  const modalBox = modal && modalSource?.owner && (place !== 'chat' || openBox) ? modalSource.box : undefined;

  // Global shortcuts in All Whombats: ⌘K / Ctrl+K opens unified search; Esc closes modal → thread → search.
  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      const dialogInDom = !!document.querySelector('[role="dialog"], [role="alertdialog"]');
      const action = resolveKeyAction(event, {
        modalOpen: !!modal,
        dialogInDom,
        paneOpen: !!open || settled,
        searchOpen: place === 'search',
      });
      if (!action) return;
      if (action === 'openSearch') {
        event.preventDefault();
        if (place === 'search') {
          document.querySelector<HTMLInputElement>(SEARCH_INPUT_SELECTOR)?.focus();
        } else {
          navigate(ALL_SEARCH_PATH);
        }
      } else if (action === 'closeModal') {
        event.preventDefault();
        void updateSearch((s) => ({ ...s, approval: undefined, browse: undefined }));
      } else if (action === 'closePane') {
        event.preventDefault();
        closePane();
      } else if (action === 'closeSearch') {
        event.preventDefault();
        navigate(lastOutsideSearch.current);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [modal, open, settled, place, navigate, updateSearch, closePane]);

  let screen = <Outlet />;
  if (channel && openBox) {
    screen = (
      <BoxProviders
        key={`${servicesKey(openBox.services)}:${channel.key}`}
        services={openBox.services}
        look={openBox.look}
        pipe={false}
      >
        <ChannelRoomScreen burrow={openBox.burrow} channelId={channel.channel.id} source={openBox} />
      </BoxProviders>
    );
  } else if (channelPage || invalid || ((threadId || scope) && !openBox)) {
    const target = all.boxes.find((box) => box.device === device);
    const disconnected = target && target.status !== 'open' && target.status !== 'connecting';
    const loading =
      target &&
      !disconnected &&
      !(target.burrow === null && snapshots.some((s) => s.device === device && s.error != null)) &&
      (!source ||
        (channelPage
          ? !source.failed && !source.channels
          : source.owner
            ? !direct || direct.loading
            : !source.failed && !source.member));
    const kind = channelPage ? 'channel' : 'chat';
    const retry = direct?.failed ? direct.retry : source?.failed ? source.retry : null;
    screen = loading ? (
      <RoomStatus screen={kind} />
    ) : (
      <RoomStatus
        screen={kind}
        title={target?.name ?? CHAT_WORDS.chat}
        message={
          (disconnected && unifiedWords(tag).switcher.unreachable([target.name])) ||
          t(
            channelPage
              ? source?.failed
                ? 'mc.channels.couldntLoad'
                : 'mc.channels.gone'
              : threadId
                ? 'messages.threadGone'
                : 'chats.privateUnavailable',
          )
        }
        {...(retry && { onRetry: retry })}
        action={<AppLink href={ALL_CHAT_PATH}>{CHAT_WORDS.chat}</AppLink>}
      />
    );
  } else if (privatePage && !owners.length) {
    // When every Whombat is shared with this person, Chat offers only the channels they can read.
    const unavailable = all.boxes.filter(
      (box) =>
        box.status !== 'connecting' && (box.status !== 'open' || rooms.sources.get(box.device)?.failed),
    );
    const pending = all.boxes.some(
      (box) =>
        box.status === 'connecting' ||
        (box.status === 'open' &&
          !rooms.sources.get(box.device)?.channels &&
          !rooms.sources.get(box.device)?.failed),
    );
    const channels = membersWords(tag).channels;
    screen = rooms.groups.some((g) => g.rows.length) ? (
      <RoomStatus
        screen="chat"
        title={channels}
        action={
          <nav className={unifiedStyles.channelChoices} aria-label={channels}>
            <AllChannels rooms={rooms} active={null} />
          </nav>
        }
      />
    ) : pending ? (
      <RoomStatus screen="chat" />
    ) : (
      <RoomStatus
        screen="chat"
        title={unavailable.length ? CHAT_WORDS.chat : t('mc.channels.none')}
        message={unifiedWords(tag).switcher.unreachable(unavailable.map((box) => box.name)) ?? ''}
      />
    );
  }

  return (
    <AllChatContext.Provider value={chat}>
      {ready.map((b) => (
        <BoxProviders
          key={`${b.device}:${servicesKey(b.services)}`}
          services={b.services}
          look={b.look}
          // The lead's events go into its cache through the page's own providers already.
          pipe={b.device !== all.lead.device}
        >
          <BoxLive box={b} owner={!!rooms.sources.get(b.device)?.owner} />
          {b.status === 'open' && <BoxRooms box={b} onRead={rooms.onRead} />}
          {privatePage && (!scope || scope === b.device) && rooms.sources.get(b.device)?.owner ? (
            <BoxChatRows
              box={b}
              openId={open?.device === b.device ? open.rootId : null}
              now={now}
              onPart={onPart}
            />
          ) : null}
        </BoxProviders>
      ))}
      <ShellLayout
        sidebar={
          <AllSidebar
            place={place}
            rooms={rooms}
            active={channel ?? (scope ? (group?.privateRow ?? null) : null)}
            aggregate={privatePage && !scope}
            filter={chat.filter}
            snapshots={snapshots}
          />
        }
        pane={
          open && openBox ? (
            // A Chat thread is always full width: beside the list on a wide screen, in its place below that.
            <SidePane
              width="full"
              aria-label={liveT('panes.thread')}
              data-pane="thread"
              data-focus
              data-beside={beside || undefined}
              takeFocus={!beside}
              {...{ [BOX_ATTR]: openBox.device }}
            >
              <BoxProviders
                key={servicesKey(openBox.services)}
                services={openBox.services}
                look={openBox.look}
                pipe={false}
              >
                {channel ? (
                  <ChannelThreadPane
                    key={open.rootId}
                    burrow={openBox.burrow}
                    threadId={open.rootId}
                    channel={channel.channel.id}
                    source={openBox}
                    onClose={closePane}
                  />
                ) : direct?.conversationId ? (
                  <AllThread
                    box={openBox}
                    rootId={open.rootId}
                    conversationId={direct.conversationId}
                    listHref={privateChatHref(scope, chat.filter)}
                    scoped={!!scope}
                    close={closePane}
                    onSettled={() => chat.settled(open)}
                  />
                ) : null}
              </BoxProviders>
            </SidePane>
          ) : settled && channel && openBox ? (
            <SidePane width="thread" aria-label={SETTLE_WORDS.settled} data-box={openBox.device}>
              <BoxProviders
                key={servicesKey(openBox.services)}
                services={openBox.services}
                look={openBox.look}
                pipe={false}
              >
                <ChannelSettledPane
                  burrow={openBox.burrow}
                  channel={channel.channel.id}
                  source={openBox}
                  onOpen={(rootId) =>
                    void updateSearch((s) => ({ ...s, settled: undefined, thread: rootId }))
                  }
                  onClose={closePane}
                />
              </BoxProviders>
            </SidePane>
          ) : null
        }
        paneFocus={!!open && !beside}
        paneBeside={beside}
        navKey={href}
        modals={
          modal && modalBox ? (
            <BoxProviders
              key={servicesKey(modalBox.services)}
              services={modalBox.services}
              look={modalBox.look}
              pipe={false}
            >
              <Suspense fallback={null}>
                <ModalHost burrow={modalBox.burrow} modal={modal} />
              </Suspense>
            </BoxProviders>
          ) : null
        }
      >
        <OwnerBoxesContext.Provider value={ownerBoxes}>{screen}</OwnerBoxesContext.Provider>
      </ShellLayout>
    </AllChatContext.Provider>
  );
}

/** The shell needs the viewer and their realtime topics. A member can supply both without probing the owner's bootstrap. */
function useShellBootstrap({ burrow, status }: ReadyBox, owner: boolean) {
  const { data } = useBootstrap(owner ? { params: { burrow } } : null);
  const { data: me, error } = useMe(!owner && status === 'open' ? {} : null);
  const member = !error && myRoleIn(me, burrow).role === 'member' ? me : undefined;
  const { data: people } = useChannelPeople(member ? burrow : null);
  return useMemo(
    () =>
      member && people
        ? memberBootstrap({
            me: member,
            people: people.people,
            burrow,
            timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
          })
        : data,
    [burrow, data, member, people],
  );
}

/** One Whombat's live connection while All Whombats is open: its events keep its rows current. Draws nothing. */
function BoxLive({ box, owner }: { box: ReadyBox; owner: boolean }) {
  const data = useShellBootstrap(box, owner);
  useBurrowRealtime(box.burrow, data?.realtime.topics);
  return null;
}

/** The open thread: the same pane as one Whombat's Chat, its head naming the Whombat, its box saying who answers. */
function AllThread({
  box,
  rootId,
  conversationId,
  listHref,
  scoped,
  close,
  onSettled,
}: {
  box: ReadyBox;
  rootId: string;
  conversationId: string;
  listHref: string;
  scoped: boolean;
  close: () => void;
  onSettled: () => void;
}) {
  const { tag: uiLocale } = useWebI18n();
  const { words, agent } = useTheAgent(box.burrow);
  return (
    <ThreadPane
      key={rootId}
      burrow={box.burrow}
      threadId={rootId}
      focus
      onClose={close}
      onSettled={onSettled}
      expectedConversationId={conversationId}
      onFocusChange={(focus) => {
        if (!focus) close();
      }}
      chatRoom="chat"
      back={{
        label: scoped ? channelGroupWords(uiLocale).private : CHAT_WORDS.chat,
        href: listHref,
        onBack: close,
      }}
      renderSubject={(subject) => <SubjectChip burrow={box.burrow} subject={subject} />}
      destination={unifiedWords(uiLocale).switcher.agentOn(words.name, box.name)}
      whombat={
        <WhombatTag
          device={box.device}
          name={box.name}
          accent={box.accent}
          // Who answers here, with its own look: the thread's agent is that Whombat's.
          agent={agent ? { name: words.name, look: agentLookOf(agent) } : null}
          className={unifiedStyles.threadTag}
        />
      }
    />
  );
}

/** Search's shortcut as the person's keyboard writes it: “⌘ K” on a Mac, “Ctrl K” elsewhere. */
function searchShortcut(): string {
  // i18n-ignore: keyboard shortcut label
  return isApplePlatform() ? '⌘ K' : 'Ctrl K';
}

function AllSidebar({
  place,
  rooms,
  active,
  aggregate,
  filter,
  snapshots,
}: {
  place: 'chat' | 'inbox' | 'automations' | 'search' | null;
  rooms: ReturnType<typeof useAllChannels>;
  active: GroupedChannel | GroupedPrivate | null;
  aggregate: boolean;
  filter: ReturnType<typeof useMergedChat>['filter'];
  snapshots: readonly WhombatPoolSnapshot[];
}) {
  const all = useAllWhombats();
  const { t, tag: uiLocale } = useWebI18n();
  const w = unifiedWords(uiLocale).switcher;
  const menu = useMemo(
    () => boxMenu({ whombats: snapshots, homes: [], place: { kind: 'all' }, app: 'web', locale: uiLocale }),
    [snapshots, uiLocale],
  );
  const unread = snapshots.reduce((sum, b) => sum + b.unreadChatCount, 0);
  // The homes' rows count while the Inbox shows them, so the badge says what Needs you lists.
  const waiting =
    waitingTotal(snapshots.filter((b) => rooms.sources.get(b.device)?.owner)) + useAllHomeInboxCount();
  const places = appPlaceWords('');
  const signOut = useSignOut();
  const onSignOut = useCallback(() => void signOut(), [signOut]);
  const openBox = (device: string) => (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
    event.preventDefault();
    all.unified.open(device);
  };
  return (
    <aside className={sidebarStyles.side} aria-label={t('sidebar.label')} data-all-whombats-sidebar="">
      <UnifiedSwitcher unified={all.unified} place={ALL_PLACE} />
      <div className={sidebarStyles.lists}>
        <nav className={sidebarStyles.nav} aria-label={w.allWhombats}>
          <AppLink
            href={privateChatHref(null, filter)}
            className={cx(sidebarStyles.navRow, place === 'chat' && sidebarStyles.on)}
            aria-label={unread ? `${places.chat.label}, ${unread} ${t('sidebar.unread')}` : places.chat.label}
            data-nav="chat"
          >
            <Icon icon={MessageCircle} size={20} />
            <span className={sidebarStyles.navLabel}>{places.chat.label}</span>
            {unread ? (
              <span className={sidebarStyles.count} aria-hidden="true" data-chat-total="">
                {shortCount(unread)}
              </span>
            ) : null}
          </AppLink>
          <div className={sidebarStyles.rooms} data-channels="">
            <AllChannels rooms={rooms} active={active} aggregate={aggregate} filter={filter} />
          </div>
          <AppLink
            href={ALL_INBOX_PATH}
            className={cx(sidebarStyles.navRow, place === 'inbox' && sidebarStyles.on)}
            aria-current={place === 'inbox' ? 'page' : undefined}
            aria-label={waiting ? PLACES_WORDS.inboxWaiting(waiting, false) : places.inbox.label}
            data-nav="needsYou"
          >
            <Icon icon={Inbox} size={20} />
            <span className={sidebarStyles.navLabel}>{places.inbox.label}</span>
            {waiting ? (
              <span className={cx(sidebarStyles.count, sidebarStyles.badge)} aria-hidden="true">
                {shortCount(waiting)}
              </span>
            ) : null}
          </AppLink>
          <AppLink
            href={ALL_AUTOMATIONS_PATH}
            className={cx(sidebarStyles.navRow, place === 'automations' && sidebarStyles.on)}
            aria-current={place === 'automations' ? 'page' : undefined}
            data-nav="automations"
          >
            <Icon icon={Zap} size={20} />
            <span className={sidebarStyles.navLabel}>{w.allAutomationsTitle}</span>
          </AppLink>
          <AppLink
            href={ALL_SEARCH_PATH}
            className={cx(sidebarStyles.navRow, place === 'search' && sidebarStyles.on)}
            aria-current={place === 'search' ? 'page' : undefined}
            aria-keyshortcuts="Control+K Meta+K"
            data-nav="search"
          >
            <Icon icon={Search} size={20} />
            <span className={sidebarStyles.navLabel}>{SEARCH_WORDS.title}</span>
            <Kbd aria-hidden="true">{searchShortcut()}</Kbd>
          </AppLink>
        </nav>
        <section aria-labelledby="all-whombats-yours">
          <div className={sidebarStyles.label}>
            <h2 id="all-whombats-yours" className={sidebarStyles.labelText}>
              {w.yourWhombats}
            </h2>
          </div>
          {menu.whombats.map((r) => {
            const agent = markAgentOf(snapshots.find((b) => b.device === r.device));
            return (
              <a
                key={r.device}
                href={`/?box=${encodeURIComponent(r.device)}`}
                className={sidebarStyles.navRow}
                aria-label={labelWithAgent(r.label, r.name, agent)}
                onClick={openBox(r.device)}
                data-whombat-row={r.device}
              >
                <WhombatMark
                  device={r.device}
                  name={r.name}
                  accent={r.accent}
                  online={r.online}
                  health={r.health}
                  agent={agent}
                  small
                />
                <span className={cx(sidebarStyles.navLabel, unifiedStyles.boxName)} title={r.name}>
                  {r.name}
                </span>
                {r.waiting ? (
                  <span
                    className={cx(sidebarStyles.count, sidebarStyles.badge, sidebarStyles.badgeNews)}
                    aria-hidden="true"
                  >
                    {shortCount(r.waiting)}
                  </span>
                ) : null}
              </a>
            );
          })}
        </section>
        <HomeBoxesSection />
      </div>
      <AllMe
        key={servicesKey(all.lead.services)}
        owner={!!rooms.sources.get(all.lead.device)?.owner}
        onSignOut={onSignOut}
      />
    </aside>
  );
}

/** The person at the bottom, naming the lead Whombat on Profile and offering explicit Settings per Whombat. */
function AllMe({ owner, onSignOut }: { owner: boolean; onSignOut: () => void }) {
  const all = useAllWhombats();
  const { tag: uiLocale } = useWebI18n();
  const w = unifiedWords(uiLocale).switcher;
  const data = useShellBootstrap(all.lead, owner);
  const me = data?.me;
  if (!me) return null;
  const multi = all.boxes.length > 1;
  return (
    <div {...{ [BOX_ATTR]: all.lead.device }} className={unifiedStyles.allMe}>
      <Me
        model={{
          member: !owner,
          burrowSlug: all.lead.burrow,
          me: {
            id: me.id,
            name: me.name,
            initials: me.initials,
            tone: me.tone,
            title: me.title,
            ...(me.avatarUrl && { avatarUrl: me.avatarUrl }),
          },
        }}
        {...(multi && {
          profileLabel: w.profileOn(all.lead.name),
          settingsChoices: all.boxes.map((b) => ({
            device: b.device,
            label: w.settingsOn(b.name),
            onOpen: () => all.unified.open(b.device, '/settings'),
          })),
        })}
        onSignOut={onSignOut}
      />
    </div>
  );
}
