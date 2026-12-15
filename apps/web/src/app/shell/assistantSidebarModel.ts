/**
 * The assistant shell's sidebar (mock 1; one-whombat.md ONE-04; app one-whombat-shell.md AP-1256): pure, so its rules
 * are unit-tested.
 *
 * - The burrow's name (its switcher), then the places in one order: Chat, Inbox, Servers, Connections, Automations,
 *   Home, Finance, Screens, Files, Vault (servers-connections-places.md). Home shows while a Home box is paired
 *   (docs/decisions/home.md); Finance only to the box's owner, once it is on (Whombat finance.md); Screens once
 *   *Screens in the app* is on (Whombat desk-display.md DK-217). Settings is in the account menu (and ⌘, / Ctrl ,),
 *   Search is ⌘K / Ctrl K, Usage opens only at its address: none is a row of its own. Chat's badge counts its unread
 *   replies and Feedback's (Feedback opens from Chat's head); the Inbox's is the one count of what needs the person
 *   (`summary.needsYou`) in the colour of the worst of them. A count shows once the Whombat has answered and never at
 *   zero.
 * - Servers shows once there is a server or the Whombat runs the hosts service; Connections always shows, since it is
 *   where the first connection is added. Each carries the worst mark of what it holds and is the selected place on the
 *   page of one of its own (Servers also on the view of every guest). Their lists are drawn beside the page (`features/things/places`), not in the sidebar.
 * - The person at the bottom, with the account menu.
 *
 * Before the Chat shell (no rooms; tests and an older Whombat): CONVERSATIONS and **Ask Neo** stay (the assistant's
 * name, Whombat assistant-name.md AN-01).
 */
import {
  agentWords,
  type ChatRooms,
  type ChatRow,
  type CodeProjectDot,
  type CodeSidebarSection,
  chatRows,
  placeSpoken,
  placeTone,
  placeWords,
  type ThingPlace,
  type ThingRow,
  theAgentOf,
  thingRows,
} from '@whombat/client';
import {
  type Bootstrap,
  type ChatSummary,
  CONNECTIONS_HREF,
  type HomeSeverity,
  type Person,
  type ThingSummary,
} from '@whombat/core';
import { vaultCopy } from '@whombat/core/vault';
import { clearChatWords } from '../../features/chats/clearWords';
import { countWord } from '../../features/codeProjects/model';
import { currentLocale, webTranslator } from '../../i18n/provider';
import { appPlaceWords, PLACES_WORDS, SETTLE_WORDS } from '../../i18n/shared';
import type { ChannelsSidebarSection } from './channelsSidebar';
import { INBOX_PATH, type ShellLocation } from './location';

export type AssistantNavId =
  | 'chat'
  | 'projects'
  | 'needsYou'
  | 'servers'
  | 'connections'
  | 'automations'
  | 'finance'
  | 'screens'
  | 'files'
  | 'vault';

/** The addresses of the two places: `/connections` holds the connections' own pages, so Connections is `/connected`. */
export const PLACE_HREFS: Record<ThingPlace, string> = { servers: '/servers', connections: '/connected' };

export interface AssistantNavRow {
  id: AssistantNavId;
  label: string;
  href: string;
  selected: boolean;
  /** The Inbox's badge: what needs the person (`summary.needsYou`); null at none. */
  badge: number | null;
  /**
   * The badge's colour: the worst item's that needs the person (`needsYouWorst`) — red for a problem, amber for something
   * to look at, grey for a question; red when it can't be told. Null without a badge.
   */
  badgeTone: HomeSeverity | null;
  /** Chat's threads with something new, Feedback's with them; null at none. */
  unread: number | null;
  /** Servers' and Connections' mark: the worst of what they hold when it isn't fine; null otherwise. */
  mark: 'bad' | 'warn' | null;
  /**
   * Servers' or Connections' item while one of its pages is open: on a wide window the list is beside it already, so
   * the item leaves the page as it is rather than open the place again.
   */
  pageOpen?: boolean;
  /** “Inbox, 3 things need you”, “Chat, 2 unread replies”: the badge is said once, in the name. */
  ariaLabel: string;
}

export interface AssistantSidebarModel {
  burrowName: string;
  burrowSlug: string;
  /** The new-chat button: “Ask Neo” (AN-01); null in the Chat shell, where Chat's box asks (AP-2401). */
  ask: string | null;
  nav: AssistantNavRow[];
  /** The rooms' addresses in order (Chat, then Feedback once it exists): Alt+↑/↓ steps through them. */
  roomPaths: string[];
  /** Servers: null while there is nothing to show (no server, no hosts service). */
  servers: AssistantServersSection | null;
  /** Connections: everything listed but the servers. */
  things: ThingRow[];
  /** Null until the Whombat has answered (no section flashes empty). */
  thingsKnown: boolean;
  chats: ChatRow[];
  me: Pick<Person, 'id' | 'name' | 'initials' | 'tone' | 'title' | 'avatarUrl'>;
  /** The rooms under Chat (`channelsSidebar`); absent or null: none (an older Whombat). */
  channels?: ChannelsSidebarSection | null;
  /** A member's sidebar (members-channels.md): no places, and the account menu without the owner's parts. */
  member?: boolean;
  /** The busy projects under Projects and the row the rest fold into; absent or null: no Projects place. */
  projects?: AssistantProjectsSection | null;
}

/** The rows under Projects (Whombat projects-place.md): the busy projects, then one row for the rest. */
export interface AssistantProjectsSection {
  rows: AssistantProjectRow[];
  /** “Three calm” (or “Two more” when busy ones didn't fit), opening All projects; null: none folded. */
  fold: { label: string; href: string; dot: CodeProjectDot } | null;
}

export interface AssistantProjectRow {
  id: string;
  label: string;
  href: string;
  dot: CodeProjectDot;
  /** What is at work on it; null at none. */
  count: number | null;
  selected: boolean;
  /** “Whombat, needs you”: the dot said in words. */
  ariaLabel: string;
}

export interface AssistantServersSection {
  /** Add a server (the `+`); null without the hosts service. */
  addHref: string | null;
  rows: ThingRow[];
}

export interface AssistantSidebarInput {
  location: ShellLocation;
  things: readonly ThingSummary[] | undefined;
  chats: readonly ChatSummary[] | undefined;
  /** What needs the person (Home's `summary.needsYou`, the one count), null until known. */
  needsYou: number | null;
  /** The worst of those items' severity (`needsYouWorst`); absent when it can't be told. */
  needsYouWorst?: HomeSeverity | null | undefined;
  /** One of them isn't working: the Inbox's name says so. */
  needsYouBroken?: boolean | undefined;
  /** The hosts service (`hosts.status`): whether it runs here. */
  hosts?: { present: boolean } | undefined;
  /**
   * The Chat shell's rooms (`useChatRooms`, AP-2401): Chat and, once it exists, Feedback lead the places, and the
   * conversations list and the Ask button go. Absent: the task chats of before.
   */
  rooms?: ChatRooms | undefined;
  /** Finance's place: for the box's owner on a box that speaks Finance, once it is on (`useFinanceStatus().shown`). */
  finance?: boolean | undefined;
  /** Screens' place: once *Screens in the app* is on (`desk.screens`' `inApp`; desk-display.md DK-217). */
  screens?: boolean | undefined;
  /**
   * The Projects place (Whombat projects-place.md): its sidebar rows while software development is on and the Whombat
   * answers (`useCodeProjects`' `shown`); absent or null: no Projects row.
   */
  projects?: CodeSidebarSection | null | undefined;
}

export function buildAssistantSidebarModel(
  bootstrap: Pick<Bootstrap, 'burrow' | 'me'> & Partial<Pick<Bootstrap, 'principals'>>,
  input: AssistantSidebarInput,
): AssistantSidebarModel {
  const { location, rooms } = input;
  const agent = theAgentOf(bootstrap.principals)?.name;
  const words = appPlaceWords(agent ?? '');
  const row = (id: AssistantNavId, label: string, href: string, selected: boolean): AssistantNavRow => ({
    id,
    label,
    href,
    selected,
    badge: null,
    badgeTone: null,
    unread: null,
    mark: null,
    ariaLabel: label,
  });
  // The view of every guest is reached from Servers (“All guests”): Servers stays selected.
  const allGuests = location.kind === 'thing' && location.id === 'servers';
  const inRoom = location.kind === 'room' ? location.room : null;
  // Chat's badge: what is unread in the rooms you aren't reading now (Feedback opens from Chat's head).
  const chatUnread =
    (inRoom === 'chat' ? 0 : (rooms?.chat?.unread ?? 0)) +
    (inRoom === 'feedback' ? 0 : (rooms?.feedback?.unread ?? 0));
  const chat = row('chat', words.chat.label, '/chat', inRoom !== null);
  if (chatUnread > 0) {
    chat.unread = chatUnread;
    chat.ariaLabel = PLACES_WORDS.chatUnread(chatUnread, !!rooms?.feedback);
  }
  const inbox = row('needsYou', words.inbox.label, INBOX_PATH, location.kind === 'needsYou');
  if (input.needsYou && input.needsYou > 0) {
    inbox.badge = input.needsYou;
    inbox.badgeTone = input.needsYouWorst ?? 'bad';
    inbox.ariaLabel = PLACES_WORDS.inboxWaiting(input.needsYou, !!input.needsYouBroken);
  }
  const { me } = bootstrap;
  const rows = thingRows(input.things ?? [], location.kind === 'thing' ? location.id : null, currentLocale());
  const serverIds = new Set((input.things ?? []).filter((t) => t.kind === 'server').map((t) => t.id));
  const servers = serversSection(
    input,
    rows.filter((r) => serverIds.has(r.id)),
  );
  const connections = rows.filter((r) => !serverIds.has(r.id));
  // Servers and Connections: the place is selected on its address and on the page of one of its own.
  const placeRow = (place: ThingPlace, held: readonly ThingRow[]) => {
    const here =
      (location.kind === 'place' && location.place === place) ||
      (place === 'servers' && allGuests) ||
      (location.kind === 'thing' && held.some((r) => r.id === location.id));
    const r = row(place, placeWords(currentLocale())[place].title, PLACE_HREFS[place], here);
    r.mark = placeTone(held);
    r.pageOpen = location.kind === 'thing' && here;
    r.ariaLabel = placeSpoken(place, r.mark, currentLocale());
    return r;
  };
  const nav: AssistantNavRow[] = [
    chat,
    // Projects after Chat while software development is on: the person's T3 Code projects with the assistant.
    ...(input.projects
      ? [
          row(
            'projects',
            webTranslator(currentLocale()).t('cp.place'),
            '/projects',
            location.kind === 'projects',
          ),
        ]
      : []),
    inbox,
    ...(servers ? [placeRow('servers', servers.rows)] : []),
    // Also with nothing connected yet: its list is where the first one is added.
    placeRow('connections', connections),
    // Automations without a count: a total says nothing, a failed run is in the Inbox (SB-07, AP-2606).
    row('automations', words.automations.label, '/automations', location.kind === 'automations'),
    ...(input.finance
      ? [
          row(
            'finance',
            webTranslator(currentLocale()).t('fin.place'),
            '/finance',
            location.kind === 'finance',
          ),
        ]
      : []),
    // Screens once its switch is on (Settings → Screens): the Whombat's screens as they show now. Named as the page
    // names itself, from the page's own words, so the shell doesn't load the desk's code to read one label.
    ...(input.screens
      ? [
          row(
            'screens',
            webTranslator(currentLocale()).t('screensPage.title'),
            '/screens',
            location.kind === 'screens',
          ),
        ]
      : []),
    row('files', words.files.label, '/files', location.kind === 'files'),
    row('vault', words.vault.label, '/vault', location.kind === 'vault'),
  ];
  return {
    burrowName: bootstrap.burrow.name,
    burrowSlug: bootstrap.burrow.slug,
    ask: rooms ? null : agentWords(agent, currentLocale()).ask,
    nav,
    roomPaths: rooms ? ['/chat', ...(rooms.feedback ? ['/feedback'] : [])] : [],
    servers,
    things: connections,
    thingsKnown: input.things !== undefined,
    chats: rooms ? [] : chatRows(input.chats ?? [], location.kind === 'chat' ? location.id : null),
    me: {
      id: me.id,
      name: me.name,
      initials: me.initials,
      tone: me.tone,
      title: me.title,
      ...(me.avatarUrl && { avatarUrl: me.avatarUrl }),
    },
    ...(input.projects ? { projects: projectsSection(input.projects) } : {}),
  };
}

/** The rows under Projects in the person's words: each busy project with its dot said, and the folded row's count. */
function projectsSection(section: CodeSidebarSection): AssistantProjectsSection {
  const { t, tp } = webTranslator(currentLocale());
  const state = { wait: t('cp.dot.wait'), work: t('cp.dot.work'), idle: t('cp.dot.idle') };
  const rows = section.rows.map((r) => ({
    id: r.id,
    label: r.name,
    href: `/projects/${encodeURIComponent(r.id)}`,
    dot: r.dot,
    count: r.count,
    selected: r.selected,
    ariaLabel: t('cp.sidebar.spoken', { name: r.name, state: state[r.dot] }),
  }));
  const n = section.folded;
  const word = countWord(t('cp.numbers'), n);
  const fold = n
    ? {
        label: tp(section.foldedCalm ? 'cp.sidebar.calm' : 'cp.sidebar.more', n, { countWord: word }),
        href: '/projects',
        dot: section.foldedCalm ? ('idle' as const) : ('work' as const),
      }
    : null;
  return { rows, fold };
}

/** Servers: shown with a server or the hosts service; Add a server (`/servers?add=1`) with the hosts service. */
function serversSection(input: AssistantSidebarInput, rows: ThingRow[]): AssistantServersSection | null {
  if (!rows.length && !input.hosts?.present) return null;
  return { addHref: input.hosts?.present ? '/servers?add=1' : null, rows };
}

/** Add a connection, the page the Connections list's + opens. */
export const ADD_CONNECTION_HREF = `${CONNECTIONS_HREF}?connection=add`;

/**
 * The chats' paths in sidebar order (Alt+↑/↓ steps through them, as through the crew shell's conversations); in the Chat
 * shell Chat and Feedback.
 */
export function assistantConversationPaths(model: AssistantSidebarModel): string[] {
  return model.roomPaths.length ? model.roomPaths : model.chats.map((c) => c.href);
}

/** One entry of a place's right-click menu (chat-clear.md AP-4500, AP-4501). */
export interface NavMenuEntry {
  id:
    | 'settled'
    | 'clear'
    | 'settle-finished'
    | 'new-channel'
    | 'add-server'
    | 'add-connection'
    | 'new-automation'
    | 'add-to-vault';
  label: string;
  /** Where it goes; null for Clear, which asks first, and Settle finished threads, which doesn't. */
  href: string | null;
  /** In the bad tone, below a line (Clear, like Clear all messages). */
  danger?: boolean;
  /** Below a line (Chat's own entries under New channel). */
  separated?: boolean;
}

/**
 * A place's right-click menu (John, 2026-10-21; chat-clear.md AP-4500, AP-4501): Chat makes a new channel for the
 * owner of a Whombat that has channels, then opens its Settled, clears and settles its finished threads
 * (chat-settle.md AP-6155); Feedback opens from Chat's head, not from here; Servers adds a server, Connections a
 * connection (servers-connections-places.md), Automations starts
 * a new one, the Vault adds to it. The other places have nothing a menu would add, so they have none and keep the
 * browser's own.
 */
export function navMenu(
  row: Pick<AssistantNavRow, 'id' | 'href'>,
  model: Pick<AssistantSidebarModel, 'servers'> & Partial<Pick<AssistantSidebarModel, 'channels'>>,
  locale?: string | null,
): NavMenuEntry[] {
  const { t } = webTranslator(locale);
  const VAULT_COPY = vaultCopy(locale);
  switch (row.id) {
    case 'chat':
      return [
        // The owner makes channels here as well as under Chat: where they look for what Chat can do.
        ...(model.channels?.create
          ? [{ id: 'new-channel' as const, label: model.channels.create, href: null }]
          : []),
        {
          id: 'settled',
          label: SETTLE_WORDS.settled,
          href: '/chat?settled=1',
          separated: !!model.channels?.create,
        },
        { id: 'clear', label: clearChatWords('chat').menu, href: null, danger: true },
        // After Clear chats (chat-settle.md AP-6155): tidies the room's finished threads at once.
        { id: 'settle-finished', label: SETTLE_WORDS.settleFinished, href: null },
      ];
    // Servers adds a server, Connections a connection.
    case 'servers':
      return model.servers?.addHref
        ? [{ id: 'add-server', label: t('sidebar.addServer'), href: model.servers.addHref }]
        : [];
    case 'connections':
      return [{ id: 'add-connection', label: t('sidebar.addConnection'), href: ADD_CONNECTION_HREF }];
    case 'automations':
      return [{ id: 'new-automation', label: t('sidebar.newAutomation'), href: '/automations?new=1' }];
    case 'vault':
      return [{ id: 'add-to-vault', label: VAULT_COPY.add, href: '/vault?add=1' }];
    default:
      return [];
  }
}
