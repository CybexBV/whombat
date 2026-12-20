/**
 * Where the person was, kept across a killed process (MN-01). Pure: what of the navigation state is saved (route names,
 * plain params and the open tab — no keys), and what of a saved one is restored: not older than 24 hours, the same
 * burrow, the tabs at the bottom, and only screens on the list below whose data the app can still vouch for — a
 * conversation or Files place must still be in the sidebar; a run, approval,
 * thread, plan, pull request, Vault entry or connection is restored and then watched: if its read answers that it is gone
 * (`RESTORE_WATCH`, `isGoneError`), the app falls back to the tabs. The stack is cut at the first screen that fails, so a
 * screen is never restored above one that couldn't be. Only known screens and the tabs available to this viewer
 * can be restored. A cold start opens Chat under those screens. Switching Whombats or opening a notification
 * keeps the selected tab. An action, a link's anchor and temporary notification screens are never saved.
 */
import { HOME_TAB, TABS, type Tab, tabWords } from '../data/shell';
import { branchRoomFor, type SidebarLookup, stripLinkedActionParams } from './routes';

/** The file's name in the secure box (per storage scope). */
export const NAV_STATE_NAME = 'navigation';
/** An older saved place isn't restored. */
export const NAV_MAX_AGE_MS = 24 * 3600_000;
/** At most this many screens are restored (the tabs and the top ones). */
export const NAV_MAX_DEPTH = 8;

export interface SavedRoute {
  name: string;
  params?: Record<string, unknown>;
  state?: SavedState;
}

export interface SavedState {
  index: number;
  routes: SavedRoute[];
}

export interface SavedNavigation {
  v: 1;
  savedAt: number;
  /** The burrow (slug) the place belongs to. */
  burrow: string;
  state: SavedState;
  person?: string;
  scroll?: Record<string, number>;
}

/** As much of React Navigation's state as this reads. */
export interface NavigationStateLike {
  index?: number;
  routes: readonly { key?: string; name: string; params?: object; state?: NavigationStateLike | object }[];
}

/** Only inert page addresses. Never persist an invite, provider callback, action or message jump. */
const PLACE_PARAMS = new Set([
  'back',
  'title',
  'room',
  'channel',
  'conversationId',
  'messageId',
  'thread',
  'itemId',
  'number',
  'id',
  'planId',
  'stepId',
  'prNumber',
  'repo',
  'path',
  'folder',
  'entryId',
  'connectionId',
  'slug',
  'checkpointId',
  'name',
  'screen',
  'part',
  'thingId',
  'serverId',
  'guestId',
  'q',
  'tab',
  'who',
  'section',
]);

function plainParams(name: string, params: object | undefined): Record<string, unknown> | undefined {
  if (!params || typeof params !== 'object' || Array.isArray(params)) return undefined;
  const entries = Object.entries(params).filter(
    ([key, value]) =>
      PLACE_PARAMS.has(key) &&
      (typeof value === 'string'
        ? value.length <= 2048
        : typeof value === 'number' && Number.isSafeInteger(value)),
  );
  // A scoped draft must never reopen with the assistant picker. Only the live host can supply its destination.
  if (name === 'NewChat' && 'privateChat' in params && params.privateChat != null)
    entries.push(['privateChat', 'restore']);
  return entries.length ? Object.fromEntries(entries) : undefined;
}

function snapshotState(state: NavigationStateLike): SavedState {
  const index = Math.min(Math.max(state.index ?? state.routes.length - 1, 0), state.routes.length - 1);
  // Only the routes up to the focused one: what is above it is gone already (a stack) or isn't where the person was.
  const temporary = state.routes.findIndex((r) => r.key?.startsWith('push-'));
  const routes = state.routes
    .slice(0, temporary < 0 ? index + 1 : Math.min(index + 1, temporary))
    .map((r) => {
      const out: SavedRoute = { name: r.name };
      const params = plainParams(r.name, r.params);
      if (params) out.params = params;
      const nested = r.state as NavigationStateLike | undefined;
      if (nested && Array.isArray(nested.routes) && nested.routes.length) out.state = snapshotState(nested);
      return out;
    });
  return { index: routes.length - 1, routes };
}

/** What is saved of the root state now; null when there is nothing to save. */
export function snapshotNavigation(
  state: NavigationStateLike | undefined,
  burrow: string,
  now: number,
): SavedNavigation | null {
  if (!state || !Array.isArray(state.routes) || state.routes.length === 0) return null;
  return { v: 1, savedAt: now, burrow, state: snapshotState(state) };
}

/** What the app knows when it restores: the burrow's sidebar. */
export interface RestoreWorld {
  /** The sidebar: the person's Chat and Feedback room, and the branch rooms. */
  sidebar: SidebarLookup;
  /** Managed builds have This Whombat's screens (the Overview, Backups, Devices, About) and Backup file. */
  managed: boolean;
  tabs?: readonly Tab[];
  /** The All Whombats host still holds this viewer's Private choice for this Whombat. */
  canResumePrivateChat?: boolean;
}

const str = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 200;
const positive = (v: unknown): boolean => typeof v === 'number' && Number.isInteger(v) && v > 0;

function conversationKnown(params: Record<string, unknown>, world: RestoreWorld): boolean {
  const { sidebar } = world;
  if ('conversationId' in params) {
    const id = params.conversationId;
    return str(id) && [...sidebar.dms, ...sidebar.branchRooms].some((c) => c.id === id);
  }
  if ('room' in params) return params.room === 'chat' || params.room === 'feedback';
  if ('prNumber' in params) {
    const number = Number(params.prNumber);
    const repo = typeof params.repo === 'string' ? params.repo : undefined;
    return positive(number) && branchRoomFor(sidebar.branchRooms, number, repo) !== null;
  }
  return false;
}

/** Screens whose data can only be checked by reading it: restored, then the read is watched (`RESTORE_WATCH`). */
const ENTITY_PARAMS: Record<string, (p: Record<string, unknown>) => boolean> = {
  Run: (p) => positive(p.number),
  Approval: (p) => positive(p.number),
  Automation: (p) => str(p.id),
  AutomationRun: (p) => positive(p.number),
  Thread: (p) => str(p.messageId),
  Plan: (p) => str(p.planId),
  PullRequest: (p) => positive(p.number),
  PullRequestFile: (p) => positive(p.number) && str(p.path),
  VaultEntry: (p) => str(p.entryId),
  Connection: (p) => str(p.connectionId),
  Canvas: (p) => str(p.slug),
};

/**
 * Lists that need nothing but the burrow. The Work screen is gone (work-removal-android.md AP-861): a place saved on it
 * is cut there like any screen not listed, so it opens on the tabs beneath.
 */
const LISTS = new Set([
  'ServersPlace',
  'ConnectionsPlace',
  'Plans',
  'Deploys',
  'Vault',
  'Connections',
  'AddConnection',
  'Files',
  'AuditLog',
  // The Settings list's pages (docs/decisions/settings-pages.md) and Prompts under Skills and prompts.
  'SettingsProfile',
  'SettingsNotifications',
  'SettingsLook',
  'SettingsSecurity',
  'SettingsAgent',
  'SettingsAi',
  'SettingsFinance',
  'SettingsMay',
  'SettingsSkills',
  'SettingsPrompts',
  'SettingsStatus',
  'SettingsWhombat',
  'SettingsNetwork',
  'SettingsUpdates',
  'SettingsDesk',
  'SettingsHardware',
  'SettingsNews',
  'SettingsHelp',
  // Search, with what was typed (phone-shell-final.md).
  'Search',
]);

/** Whether a saved screen may be restored now (see the file comment). */
export function restorableRoute(route: SavedRoute, world: RestoreWorld): boolean {
  const p = route.params ?? {};
  switch (route.name) {
    case 'Plans':
      // One conversation's plans (work-removal-android.md AP-859), or all of them.
      return !('conversationId' in p) || conversationKnown(p, world);
    case 'Conversation':
    case 'Pins':
    case 'ConversationFiles':
      return conversationKnown(p, world);
    case 'Spend':
      return true;
    case 'Memory':
      // What the agent remembers about you (AP-5271).
      return true;
    case 'Whombat':
    case 'WhombatBackups':
    case 'Devices':
    case 'WhombatAbout':
    case 'WhombatHardware':
    case 'WhombatRemoteHelp':
    case 'BackupFile':
    case 'BackupOptions':
      return world.managed;
    case 'BackupDetail':
      return world.managed && str(p.checkpointId);
    // The one-Whombat screens (AP-1374, AP-2451), then watched (`RESTORE_WATCH`).
    case 'Chat':
      return str(p.conversationId);
    case 'Done':
    case 'Protected':
    case 'Skills':
    case 'Feedback':
      return true;
    case 'Skill':
      return str(p.name);
    // Settings → Screens → a screen and its layout (desk-display-android.md AP-6004): a screen that's gone says so.
    case 'SettingsScreen':
    case 'SettingsScreenLayout':
      return str(p.screen);
    // A detail page of Settings (AI on this Whombat, Running, the keys): an unknown one opens the list.
    case 'SettingsAdvancedPart':
      return str(p.part);
    case 'Thing':
      return str(p.thingId);
    case 'Guest':
      return str(p.serverId) && str(p.guestId);
    case 'ServerUpdates':
      return str(p.serverId);
    case 'NeedsYouItem':
      return str(p.itemId);
    case 'NewChat':
    case 'Settled':
      // The draft survives a restart, but only a live Private choice can reopen its composer.
      if (p.privateChat === 'restore' && !world.canResumePrivateChat) return false;
      if (p.channel !== undefined) return str(p.channel);
      return p.room === undefined || p.room === 'chat' || p.room === 'feedback';
    default: {
      if (LISTS.has(route.name)) return true;
      const entity = ENTITY_PARAMS[route.name];
      return Object.hasOwn(ENTITY_PARAMS, route.name) && !!entity && entity(p);
    }
  }
}

/**
 * The initial state to restore, or undefined (nothing usable: none saved, too old, another burrow or format, or
 * nothing to restore). Only tabs the person can open may be selected.
 */
export function restorableNavigation(
  saved: SavedNavigation | null | undefined,
  input: {
    now: number;
    burrow: string;
    world: RestoreWorld;
    locale?: string;
    person?: string;
    restoreTab?: boolean;
  },
): SavedState | undefined {
  if (
    saved?.v !== 1 ||
    saved.person !== input.person ||
    saved.burrow !== input.burrow ||
    !saved.state ||
    !Array.isArray(saved.state.routes)
  )
    return undefined;
  if (!(input.now - saved.savedAt < NAV_MAX_AGE_MS) || saved.savedAt > input.now + 60_000) return undefined;
  const [first, ...rest] = saved.state.routes;
  const above: SavedRoute[] = [];
  for (const route of first?.name === 'Tabs' ? rest : saved.state.routes) {
    if (typeof route?.name !== 'string') break;
    const clean = plainParams(route.name, route.params);
    const safe = clean ? { name: route.name, params: clean } : { name: route.name };
    if (!restorableRoute(safe, input.world)) break;
    const params = chatParams(safe, input.locale);
    above.push(params ? { name: route.name, params } : { name: route.name });
  }
  const tabs: SavedRoute = { name: 'Tabs' };
  const state = first?.name === 'Tabs' ? first.state : null;
  if (state && Array.isArray(state.routes)) {
    const allowed: readonly string[] = input.world.tabs ?? TABS;
    const chat = state.routes.find((tab) => tab?.name === HOME_TAB);
    const selected = input.restoreTab ? state.routes[state.index] : chat;
    const index = allowed.indexOf(selected?.name ?? '');
    const room = chat?.params?.room;
    if (index >= 0) {
      tabs.state = {
        index,
        routes: allowed.map((name) =>
          name === HOME_TAB && str(room) ? { name, params: { room } } : { name },
        ),
      };
    }
  }
  if (!above.length && !tabs.state) return undefined;
  const routes: SavedRoute[] = [tabs, ...above.slice(-(NAV_MAX_DEPTH - 1))];
  return stripLinkedActionParams({ index: routes.length - 1, routes });
}

/**
 * What the tabs that are gone used to be called (Code, and the Overview in English and Dutch): a page opened from one
 * goes back to the tabs, which open on Chat.
 */
const GONE_TAB_WORDS: readonly unknown[] = ['Code', 'Overview', 'Overzicht'];

/**
 * A saved screen's params as they read now that the Code and Overview tabs are gone: a page opened from one says
 * “‹ Chat” and goes back there, and Code's Settled is Chat's.
 */
function chatParams(route: SavedRoute, locale?: string): Record<string, unknown> | undefined {
  const p = route.params;
  const gone = !!p && GONE_TAB_WORDS.includes(p.back);
  if (!p || (!gone && !(route.name === 'Settled' && 'place' in p))) return p;
  const out = { ...p };
  if (gone) out.back = tabWords(locale).ChatRoom;
  if (route.name === 'Settled') delete out.place;
  return out;
}

/**
 * The read each entity screen opens with (endpoint id): when it answers that the thing is gone, a restored screen
 * falls back to the tabs.
 */
export const RESTORE_WATCH: Readonly<Record<string, string>> = {
  Run: 'runs.get',
  Approval: 'approvals.get',
  Automation: 'automations.get',
  AutomationRun: 'automations.run',
  Thread: 'messages.thread',
  Plan: 'plans.get',
  PullRequest: 'prs.get',
  PullRequestFile: 'prs.get',
  VaultEntry: 'vault.get',
  Connection: 'connections.tools',
  Canvas: 'canvases.content',
  Conversation: 'conversations.get',
  Chat: 'conversations.get',
  Thing: 'hosts.getServer',
  Guest: 'hosts.getGuest',
  ServerUpdates: 'hosts.getServer',
  Skill: 'skills.librarySkill',
};

/** A read's error that means the thing is gone for this person: not found, gone, or no longer allowed. */
export function isGoneError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const { status, code } = error as { status?: unknown; code?: unknown };
  return status === 404 || status === 410 || status === 403 || code === 'not_found' || code === 'forbidden';
}
