/**
 * All Whombats on app.whombat.com (unified-app.md): one Whombat's app, with the Chat and Inbox of every Whombat. The
 * same sidebar, list, thread and Inbox as one Whombat's, each row on its own Whombat (its data, its buttons, its name
 * after a dot in its colour). Its own small router serves `/all` (Chat) and `/all/inbox`; any other page a link leads
 * to (a server, a run, Settings) opens in the Whombat the person was acting in.
 */

import {
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
  useNavigate,
  useRouterState,
} from '@tanstack/react-router';
import { membersWords } from '@whombat/client';
import { useBootstrap, useChannels, useTheAgent } from '@whombat/client/react';
import {
  boxMenu,
  type MenuPlace,
  replyOnPlaceholder,
  shortCount,
  unifiedWords,
  waitingTotal,
} from '@whombat/client/unified';
import { agentLookOf } from '@whombat/core';
import { Inbox, Lock, MessageCircle, Search, Zap } from 'lucide-react';
import {
  type MouseEvent,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { BoxProviders, Providers } from '../../app/providers';
import { useSearchUpdate } from '../../app/routing/navigation';
import type { AppServices } from '../../app/services';
import { Me } from '../../app/shell/AssistantSidebar';
import sidebarStyles from '../../app/shell/AssistantSidebar.module.css';
import { SEARCH_INPUT_SELECTOR, useBurrowRealtime, useSignOut } from '../../app/shell/hooks';
import { ModalHost } from '../../app/shell/hosts';
import { resolveKeyAction } from '../../app/shell/keyboard';
import { ShellLayout } from '../../app/shell/ShellLayout';
import { modalFor } from '../../app/shell/shellState';
import { UnifiedSwitcher } from '../../app/shell/WhombatSwitcher';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { isApplePlatform, Kbd } from '../../components/Kbd';
import { SidePane } from '../../components/SidePane/SidePane';
import { liveT } from '../../i18n/live';
import { useWebI18n } from '../../i18n/provider';
import { appPlaceWords, CHAT_WORDS, PLACES_WORDS, SEARCH_WORDS } from '../../i18n/shared';
import { useInboxSplit } from '../chats/inboxNav';
import { SubjectChip } from '../chats/SubjectChip';
import { AppLink } from '../files/AppLink';
import { HomeRowMark, useHomeBoxEntries, useHomeHub, useHomeSeen } from '../homeBoxApp/homeHubContext';
import { ThreadPane } from '../messaging/ThreadPane';
import { useNow } from '../messaging/useRoom';
import { AllAutomationsScreen } from './AllAutomations';
import { AllChatContext, AllChatScreen, type BoxChat, BoxChatRows } from './AllChat';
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
  isReady,
  type ReadyBox,
  useAllWhombats,
} from './allContext';
import { useAllHomeInboxCount } from './allHomes';
import unifiedStyles from './unified.module.css';
import type { UnifiedSwitch } from './unifiedSwitch';
import { labelWithAgent, markAgentOf, WhombatMark, WhombatTag } from './WhombatMark';

export interface AllWhombatsProps {
  boxes: readonly AllBox[];
  unified: UnifiedSwitch;
  /** The Whombat used last: the page takes its language and theme, and a new chat starts there. */
  lastUsed: string | null;
}

/** Where the Whombat chosen for a new chat is remembered in this browser. */
const NEW_CHAT_KEY = 'whombat:all:new-chat';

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
  const setNewChatBox = useCallback((device: string) => {
    setNewChat(device);
    keepNewChatBox(device);
  }, []);
  const value = useMemo(
    (): AllWhombatsValue | null =>
      lead ? { boxes, unified, active, lead, newChatBox: newChat ?? lead.device, setNewChatBox } : null,
    [boxes, unified, lead, newChat, setNewChatBox],
  );
  if (!value || !lead) return <AllConnecting unified={unified} />;
  return (
    <AllWhombatsContext.Provider value={value}>
      <Providers services={lead.services}>
        <AllRouter />
      </Providers>
    </AllWhombatsContext.Provider>
  );
}

/** None of the Whombats can be read yet: the name's menu, and a quiet line. */
function AllConnecting({ unified }: { unified: UnifiedSwitch }) {
  const { tag: uiLocale } = useWebI18n();
  const w = unifiedWords(uiLocale).switcher;
  return (
    <div className={unifiedStyles.allWaiting} data-all-whombats="" aria-busy="true">
      <aside className={sidebarStyles.side}>
        <UnifiedSwitcher unified={unified} place={ALL_PLACE} />
      </aside>
      <main className={unifiedStyles.allWaitingMain}>
        <p role="status">{w.connecting}</p>
      </main>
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
  const [router] = useState(createAllRouter);
  return <RouterProvider router={router} />;
}

/** A page of one Whombat (a server, a run, Settings): it opens there, in the Whombat the person was acting in. */
function OpenElsewhere() {
  const all = useAllWhombats();
  const href = useRouterState({ select: (s) => s.location.href });
  const done = useRef(false);
  useEffect(() => {
    if (done.current) return;
    done.current = true;
    all.unified.open(all.active.current ?? all.lead.device, href);
  }, [all, href]);
  return null;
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

/** The frame: the sidebar, the page, and the open thread beside Chat's list. */
function AllShell() {
  const all = useAllWhombats();
  const navigate = useNavigate();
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
  const split = useInboxSplit();
  const now = useNow(60_000);
  const lastOutsideSearch = useRef<string>(ALL_CHAT_PATH);
  useEffect(() => {
    if (place !== 'search' && pathname.startsWith(ALL_CHAT_PATH)) lastOutsideSearch.current = href;
  }, [place, pathname, href]);

  // Every Whombat's Chat list, read while Chat is open.
  const [parts, setParts] = useState<ReadonlyMap<string, BoxChat>>(new Map());
  const onPart = useCallback(
    (part: BoxChat) =>
      setParts((prev) => {
        if (prev.get(part.device) === part) return prev;
        const next = new Map(prev);
        next.set(part.device, part);
        return next;
      }),
    [],
  );
  const threadId = place === 'chat' && typeof search.thread === 'string' ? search.thread : null;
  // The thread's Whombat: the row that holds it (Settle opens the next row, which may be on another Whombat), else
  // the address's.
  let threadBox: string | null = null;
  if (threadId) {
    for (const part of parts.values())
      if (part.rows.some((r) => r.rootId === threadId)) {
        threadBox = part.device;
        break;
      }
    if (!threadBox && typeof search.box === 'string') threadBox = search.box;
  }
  const openBox = threadId && threadBox ? ready.find((b) => b.device === threadBox) : undefined;
  const open = useMemo(
    () => (threadId && openBox ? { rootId: threadId, device: openBox.device } : null),
    [threadId, openBox],
  );
  const chat = useMemo(() => ({ parts, open }), [parts, open]);
  const beside = split && !!open;

  // The Whombat the person acts in: a link that leaves All Whombats opens there.
  useEffect(() => {
    const track = (event: Event) => {
      const device = boxOfEvent(event.target);
      if (device) all.active.current = device;
    };
    document.addEventListener('pointerdown', track, true);
    document.addEventListener('focusin', track, true);
    return () => {
      document.removeEventListener('pointerdown', track, true);
      document.removeEventListener('focusin', track, true);
    };
  }, [all.active]);

  // An approval opened from an Inbox row (`?approval=`) is that Whombat's.
  const modal = modalFor(search);
  const modalBox = modal ? ready.find((b) => b.device === all.active.current) : undefined;

  // Global shortcuts in All Whombats: ⌘K / Ctrl+K opens unified search; Esc closes modal → thread → search.
  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      const dialogInDom = !!document.querySelector('[role="dialog"], [role="alertdialog"]');
      const action = resolveKeyAction(event, {
        modalOpen: !!modal,
        dialogInDom,
        paneOpen: !!open,
        searchOpen: place === 'search',
      });
      if (!action) return;
      if (action === 'openSearch') {
        event.preventDefault();
        if (place === 'search') {
          document.querySelector<HTMLInputElement>(SEARCH_INPUT_SELECTOR)?.focus();
        } else {
          void navigate({ to: ALL_SEARCH_PATH as never });
        }
      } else if (action === 'closeModal') {
        event.preventDefault();
        void updateSearch((s) => ({ ...s, approval: undefined, browse: undefined }));
      } else if (action === 'closePane') {
        event.preventDefault();
        void updateSearch((s) => ({ ...s, thread: undefined, box: undefined, focus: undefined }));
      } else if (action === 'closeSearch') {
        event.preventDefault();
        void navigate({ to: (lastOutsideSearch.current || ALL_CHAT_PATH) as never });
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [modal, open, place, navigate, updateSearch]);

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
          <BoxLive burrow={b.burrow} />
          {place === 'chat' ? (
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
        sidebar={<AllSidebar place={place} />}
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
                <AllThread box={openBox} rootId={open.rootId} />
              </BoxProviders>
            </SidePane>
          ) : null
        }
        paneFocus={!!open && !beside}
        paneBeside={beside}
        navKey={href}
        modals={
          modal && modalBox ? (
            <BoxProviders services={modalBox.services} look={modalBox.look} pipe={false}>
              <Suspense fallback={null}>
                <ModalHost burrow={modalBox.burrow} modal={modal} />
              </Suspense>
            </BoxProviders>
          ) : null
        }
      >
        <Outlet />
      </ShellLayout>
    </AllChatContext.Provider>
  );
}

/** One Whombat's live connection while All Whombats is open: its events keep its rows current. Draws nothing. */
function BoxLive({ burrow }: { burrow: string }) {
  const { data } = useBootstrap({ params: { burrow } });
  const topics = data?.realtime.topics;
  useBurrowRealtime(burrow, topics);
  return null;
}

/** The open thread: the same pane as one Whombat's Chat, its head naming the Whombat, its box saying who answers. */
function AllThread({ box, rootId }: { box: ReadyBox; rootId: string }) {
  const { tag: uiLocale } = useWebI18n();
  const updateSearch = useSearchUpdate();
  const { words, agent } = useTheAgent(box.burrow);
  const close = () =>
    void updateSearch((s) => ({ ...s, thread: undefined, box: undefined, focus: undefined }));
  return (
    <ThreadPane
      key={rootId}
      burrow={box.burrow}
      threadId={rootId}
      focus
      onClose={close}
      onFocusChange={(focus) => {
        if (!focus) close();
      }}
      chatRoom="chat"
      back={{ label: CHAT_WORDS.chat, href: ALL_CHAT_PATH, onBack: close }}
      renderSubject={(subject) => <SubjectChip burrow={box.burrow} subject={subject} />}
      replyPlaceholder={replyOnPlaceholder(words.name, box.name, uiLocale)}
      whombat={
        <WhombatTag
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

/**
 * All Whombats' sidebar: the name's menu, Chat with Private and every Whombat's channels (each named with its
 * Whombat), the Inbox with what needs the person on all of them, and YOUR WHOMBATS, each opening that Whombat.
 */
/** Search's shortcut as the person's keyboard writes it: “⌘ K” on a Mac, “Ctrl K” elsewhere. */
function searchShortcut(): string {
  // i18n-ignore: keyboard shortcut label
  return isApplePlatform() ? '⌘ K' : 'Ctrl K';
}

/**
 * The person's shared Home boxes under their own label after Your Whombats, each once however many Whombats reach it,
 * drawn as a Whombat's row with the house on wood (docs/decisions/home.md HOM-81). A join that waits doesn't open.
 */
function AllHomeBoxes() {
  const hub = useHomeHub();
  const { tag } = useWebI18n();
  const entries = useHomeBoxEntries(hub);
  const seen = useHomeSeen(hub);
  const menu = useMemo(
    () =>
      boxMenu({
        whombats: [],
        homes: entries,
        place: { kind: 'all' },
        app: 'web',
        seen,
        locale: tag,
      }),
    [entries, seen, tag],
  );
  const rows = menu.homes;
  // All Whombats is where the person looks across their boxes: the browser opens its session with each home here, so
  // its row says how it is now.
  useEffect(() => {
    hub?.look?.();
  }, [hub]);
  if (!hub || !rows.length) return null;
  return (
    <section aria-labelledby="all-whombats-homes" data-all-homeboxes="">
      <div className={sidebarStyles.label}>
        <h2 id="all-whombats-homes" className={sidebarStyles.labelText}>
          {menu.lists.homes}
        </h2>
      </div>
      {rows.map((r) => {
        const hooks = { 'data-homebox': r.box, 'data-reach': r.reach, 'data-dot': r.dot ?? 'none' };
        const body = (
          <>
            <HomeRowMark row={r} small />
            <span className={sidebarStyles.navLabel}>{r.name}</span>
            {r.waiting ? (
              <span
                className={cx(sidebarStyles.count, sidebarStyles.badge, sidebarStyles.badgeNews)}
                aria-hidden="true"
              >
                {shortCount(r.waiting)}
              </span>
            ) : null}
          </>
        );
        return r.opens ? (
          <button
            key={r.box}
            type="button"
            className={sidebarStyles.navRow}
            aria-label={r.label}
            onClick={() => hub.open(r.box)}
            {...hooks}
          >
            {body}
          </button>
        ) : (
          <div key={r.box} className={sidebarStyles.navRow} role="note" aria-label={r.label} {...hooks}>
            {body}
          </div>
        );
      })}
    </section>
  );
}

function AllSidebar({ place }: { place: 'chat' | 'inbox' | 'automations' | 'search' | null }) {
  const all = useAllWhombats();
  const { t, tag: uiLocale } = useWebI18n();
  const w = unifiedWords(uiLocale).switcher;
  const snapshots = useSyncExternalStore(all.unified.subscribe, all.unified.snapshots, all.unified.snapshots);
  const menu = useMemo(
    () => boxMenu({ whombats: snapshots, homes: [], place: { kind: 'all' }, app: 'web', locale: uiLocale }),
    [snapshots, uiLocale],
  );
  const unread = snapshots.reduce((sum, b) => sum + b.unreadChatCount, 0);
  // The homes' rows count while the Inbox shows them, so the badge says what Needs you lists.
  const waiting = waitingTotal(snapshots) + useAllHomeInboxCount();
  const ready = all.boxes.filter(isReady);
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
            href={ALL_CHAT_PATH}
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
            <AppLink
              href={ALL_CHAT_PATH}
              className={cx(sidebarStyles.channelRow, place === 'chat' && sidebarStyles.channelOn)}
              aria-current={place === 'chat' ? 'page' : undefined}
              data-channel="private"
            >
              <span className={sidebarStyles.channelGlyph} aria-hidden="true">
                <Icon icon={Lock} size={14} />
              </span>
              <span className={sidebarStyles.channelName}>{membersWords(uiLocale).private}</span>
            </AppLink>
            {ready.map((b) => (
              <BoxProviders
                key={`${b.device}:${servicesKey(b.services)}`}
                services={b.services}
                look={b.look}
                pipe={false}
              >
                <BoxChannels box={b} />
              </BoxProviders>
            ))}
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
                  name={r.name}
                  accent={r.accent}
                  online={r.online}
                  health={r.health}
                  agent={agent}
                  small
                />
                <span className={sidebarStyles.navLabel}>{r.name}</span>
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
        <AllHomeBoxes />
      </div>
      <AllMe onSignOut={onSignOut} />
    </aside>
  );
}

/** One Whombat's channels under Chat, each with its Whombat's name; a channel opens in its Whombat. */
function BoxChannels({ box }: { box: ReadyBox }) {
  const all = useAllWhombats();
  const { t } = useWebI18n();
  const { data } = useChannels(box.burrow);
  const channels = (data?.channels ?? []).filter((c) => !c.archived);
  return channels.map((c) => (
    <a
      key={c.id}
      href={`/?box=${encodeURIComponent(box.device)}`}
      className={sidebarStyles.channelRow}
      aria-label={[`# ${c.name}`, box.name, c.unread ? `${c.unread} ${t('sidebar.unread')}` : null]
        .filter(Boolean)
        .join(', ')}
      onClick={(event) => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
        event.preventDefault();
        all.unified.open(box.device, `/channels/${c.id}`);
      }}
      data-channel={c.id}
      {...{ [BOX_ATTR]: box.device }}
    >
      <span className={sidebarStyles.channelGlyph} aria-hidden="true">
        #
      </span>
      <span className={sidebarStyles.channelName}>{c.name}</span>
      <span className={unifiedStyles.roomWhombat} aria-hidden="true">
        {box.name}
      </span>
      {c.unread ? (
        <span className={sidebarStyles.channelTail} aria-hidden="true">
          <span className={sidebarStyles.unread}>{c.unread}</span>
        </span>
      ) : null}
    </a>
  ));
}

/** The person at the bottom, naming the lead Whombat on Profile and offering explicit Settings per Whombat. */
function AllMe({ onSignOut }: { onSignOut: () => void }) {
  const all = useAllWhombats();
  const { tag: uiLocale } = useWebI18n();
  const w = unifiedWords(uiLocale).switcher;
  const { data } = useBootstrap({ params: { burrow: all.lead.burrow } });
  const me = data?.me;
  if (!me) return null;
  const multi = all.boxes.length > 1;
  return (
    <div {...{ [BOX_ATTR]: all.lead.device }} className={unifiedStyles.allMe}>
      <Me
        model={{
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
