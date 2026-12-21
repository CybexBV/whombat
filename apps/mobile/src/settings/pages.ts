/**
 * Settings on the phone as the one list of pages the web has (docs/decisions/settings-pages.md, the shared
 * `settingsPages` of `@whombat/client`): which screen each page is, which pages a phone shows, the list's rows with the
 * live line a page has (the AI sign-in, the connections, the Whombat's update and backups, the screens), what needs the person above the headings, and where an older place in Settings opens now. Pure: the screen
 * reads the facts.
 */
import {
  matchSettingsPages,
  matchSettingsShortcuts,
  SETTINGS_PAGE_LIST,
  type SettingsHeading,
  type SettingsPageId,
  type SettingsShortcut,
  settingsHeadingWords,
  settingsMenuPages,
  settingsPagesHere,
  settingsPageWords,
  settingsParentPage,
} from '@whombat/client';
import { updateStateWords } from '@whombat/client/managed';
import { mobileTranslator } from '../i18n/translate';
import type { AiProviderCardView } from './ai';
import { type ApplianceLine, aiLine, type SettingsTone, settingsText } from './list';

/** The screen each page is on the phone. */
export const PAGE_ROUTES = {
  profile: 'SettingsProfile',
  notifications: 'SettingsNotifications',
  look: 'SettingsLook',
  security: 'SettingsSecurity',
  people: 'SettingsPeople',
  assistant: 'SettingsAgent',
  ai: 'SettingsAi',
  finance: 'SettingsFinance',
  may: 'SettingsMay',
  skills: 'SettingsSkills',
  connections: 'Connections',
  links: 'SharedLinks',
  status: 'SettingsStatus',
  network: 'SettingsNetwork',
  backups: 'WhombatBackups',
  updates: 'SettingsUpdates',
  screens: 'SettingsDesk',
  hardware: 'SettingsHardware',
  news: 'SettingsNews',
  help: 'SettingsHelp',
} as const satisfies Record<SettingsPageId, string>;

/** The screen a page is on. */
export function pageRoute(page: SettingsPageId): string {
  return PAGE_ROUTES[page];
}

/**
 * The other screens that belong to a page: its older names and the pages it opens (a detail, a list behind a row), so
 * the list marks the page's row while one of them shows beside it.
 */
const BELONGS: Readonly<Record<string, SettingsPageId>> = {
  Devices: 'security',
  AuditLog: 'security',
  Memory: 'assistant',
  Spend: 'ai',
  Skills: 'skills',
  Skill: 'skills',
  SettingsPrompts: 'skills',
  PromptEdit: 'skills',
  AddConnection: 'connections',
  Connection: 'connections',
  Connect: 'connections',
  ConnectAccount: 'connections',
  Whombat: 'status',
  SettingsWhombat: 'status',
  WhombatAbout: 'updates',
  BackupOptions: 'backups',
  BackupDetail: 'backups',
  BackupBringBack: 'backups',
  BackupFile: 'backups',
  SettingsScreen: 'screens',
  SettingsScreenLayout: 'screens',
  WhombatHardware: 'hardware',
  WhombatRemoteHelp: 'help',
  TeamReports: 'help',
  TeamReportNew: 'help',
  TeamReport: 'help',
};

/** The page a screen shows or belongs to, or null when it isn't one of Settings'. */
export function pageOfRoute(name: string, params?: object): SettingsPageId | null {
  for (const id of Object.keys(PAGE_ROUTES) as SettingsPageId[]) if (PAGE_ROUTES[id] === name) return id;
  if (name === 'SettingsAdvancedPart') {
    const part = (params as { part?: unknown } | undefined)?.part;
    return part === 'running' ? 'status' : part === 'keys' ? 'may' : 'ai';
  }
  return BELONGS[name] ?? null;
}

/** What the phone needs to know to pick the pages it shows. */
export interface PhonePagesHere {
  managed: boolean;
  owner?: boolean;
  finance?: boolean;
  /** The Whombat answers its place and the news. */
  news: boolean;
  /** The Whombat has a screen, or screens of widgets. */
  screens: boolean;
  /** People: the owner of a Whombat that takes members (it answers its channels). */
  people?: boolean;
}

/**
 * The pages this phone shows, in the list's order: the shared choice (Shared links on a box, News and weather and Screens
 * where they apply), and Notifications only on a Whombat — the demo world has no account to keep them.
 */
export function phonePagesHere(here: PhonePagesHere): SettingsPageId[] {
  return settingsPagesHere({
    ...here,
    finance: here.managed && here.owner === true && here.finance === true,
  }).filter((id) => id !== 'notifications' || here.managed);
}

/** The Whombat's own status as the list reads it: the shared Overview's two lists and the update waiting for a yes. */
export interface OverviewLists {
  needsYou: readonly OverviewItem[];
  glance: readonly OverviewItem[];
}

type Dot = 'ok' | 'warn' | 'bad' | 'mut';

interface OverviewItem {
  key: string;
  part: string;
  dot: Dot;
  title: string;
  meta?: string;
  state?: string;
}

/** What the list read; undefined while a part loads, null where it can't be read. */
export interface SettingsListFacts {
  /** The pages shown (`phonePagesHere`). */
  pages: readonly SettingsPageId[];
  /** The assistant's name. */
  agent: string;
  ai?: readonly Pick<AiProviderCardView, 'name' | 'tone' | 'status' | 'trouble'>[] | null;
  /** Connections' line (`connectionsLine`). */
  connections?: ApplianceLine | null;
  /** A managed Whombat's Overview; a demo world has none. */
  overview?: OverviewLists | null;
  /** The release waiting for the owner's yes (`updateReady`). */
  ready?: string | null;
  /** The screens' line (how many, or the box's own screen). */
  screens?: string | null;
  /** The demo world: How it's doing says so. */
  demo?: boolean;
}

/** A row of the list: its page, the heading it sits under, its words and the tone of its line. */
export interface SettingsListRow {
  target?: SettingsShortcut['target'];
  page: SettingsPageId;
  heading: SettingsHeading;
  title: string;
  line: string;
  tone: SettingsTone | null;
  /** What VoiceOver and TalkBack read. */
  label: string;
}

const tone = (dot: Dot): SettingsTone | null => (dot === 'bad' ? 'bad' : dot === 'warn' ? 'warn' : null);

/** How the updates stand: an update waiting for a yes first, else the update row's state. */
function updatesLine(f: SettingsListFacts, locale?: string | null): ApplianceLine | null {
  if (f.ready) return { value: updateStateWords(locale).ready, tone: 'warn' };
  const update = f.overview?.glance.find((g) => g.key === 'update');
  return update ? { value: update.state ?? update.title, tone: tone(update.dot) } : null;
}

/** How the backups stand: what needs the person about them, else the last one. */
function backupsLine(f: SettingsListFacts): ApplianceLine | null {
  const item = [...(f.overview?.needsYou ?? []), ...(f.overview?.glance ?? [])].find(
    (i) => i.key === 'backups',
  );
  return item ? { value: item.title, tone: tone(item.dot) } : null;
}

/** A page's live line where the phone has one; null where its own words say it best. */
function liveLine(page: SettingsPageId, f: SettingsListFacts, locale?: string | null): ApplianceLine | null {
  switch (page) {
    case 'ai':
      return f.ai ? aiLine(f.ai, locale) : null;
    case 'connections':
      return f.connections ?? null;
    case 'status':
      // What isn't fine is above the list already; the row says what the page holds (the demo, that it is one).
      return f.demo ? { value: settingsText(locale ?? undefined).demo, tone: null } : null;
    case 'updates':
      return updatesLine(f, locale);
    case 'backups':
      return backupsLine(f);
    case 'screens':
      return f.screens ? { value: f.screens, tone: null } : null;
    default:
      return null;
  }
}

/** The list's rows, in order: each page shown, with its live line where it has one, else what it holds. */
export function settingsListRows(f: SettingsListFacts, locale?: string | null): SettingsListRow[] {
  const words = settingsPageWords(f.agent, locale);
  return SETTINGS_PAGE_LIST.filter((p) => f.pages.includes(p.id)).map(({ id, heading }) => {
    const live = liveLine(id, f, locale);
    const line = live?.value ?? words[id].line;
    return {
      page: id,
      heading,
      title: words[id].title,
      line,
      tone: live?.tone ?? null,
      label: `${words[id].title}, ${line}`,
    };
  });
}

/** A heading of the list: a shared one, or the shortcuts a search finds to the pages inside the eleven. */
export type SettingsListHeading = SettingsHeading | 'shortcuts';

export interface SettingsListSection {
  heading: SettingsListHeading;
  title: string;
  rows: SettingsListRow[];
}

/** The rows under their headings, in the list's order, the empty headings left out (a search that matched none). */
export function settingsListSections(
  rows: readonly SettingsListRow[],
  agent: string,
  locale?: string | null,
): SettingsListSection[] {
  const names = settingsHeadingWords(agent, locale);
  return (['you', 'assistant', 'connected', 'whombat'] as const).flatMap((heading) => {
    const mine = rows.filter((r) => r.heading === heading);
    return mine.length ? [{ heading, title: names[heading], rows: mine }] : [];
  });
}

/**
 * The list the Settings tab shows: the eleven pages of the menu (`settingsMenuPages`) under their headings. A search
 * looks through every page this Whombat has: the menu's that match under their headings, and first, as Shortcuts, the
 * pages that live inside one of them (Shared links, Screens, How it’s doing), so none is out of reach.
 */
export function settingsMenuSections(
  rows: readonly SettingsListRow[],
  agent: string,
  query: string,
  locale?: string | null,
): SettingsListSection[] {
  const menu = new Set(settingsMenuPages(rows.map((r) => r.page)));
  const searching = query.trim() !== '';
  const hits = new Set(
    matchSettingsPages(
      rows.map((r) => r.page),
      settingsPageWords(agent, locale),
      query,
    ),
  );
  const sections = settingsListSections(
    rows.filter((r) => menu.has(r.page) && hits.has(r.page)),
    agent,
    locale,
  );
  if (!searching) return sections;
  const shortcuts = rows.filter((r) => !menu.has(r.page) && hits.has(r.page));
  for (const match of matchSettingsShortcuts(
    rows.map((r) => r.page),
    agent,
    query,
    locale,
  )) {
    const parent = rows.find((r) => r.page === match.page);
    if (parent) shortcuts.push({ ...parent, ...match, line: parent.title, label: match.title, tone: null });
  }
  return shortcuts.length
    ? [
        {
          heading: 'shortcuts',
          title: mobileTranslator(locale).t('settings3.list.shortcuts'),
          rows: shortcuts,
        },
        ...sections,
      ]
    : sections;
}

/** The pages inside `parent` (Shared links in Sign-in and security, Screens in Device and network), in the list's order. */
export function settingsSubRows(rows: readonly SettingsListRow[], parent: SettingsPageId): SettingsListRow[] {
  return rows.filter((r) => r.page !== parent && settingsParentPage(r.page) === parent);
}

/** Something that needs the person, above the list: its dot, words and the page that fixes it. */
export interface SettingsNeed {
  key: string;
  dot: Dot;
  title: string;
  /** What it is about, then the page it opens (“So you can still get in … · Sign-in and security”). */
  line: string;
  page: SettingsPageId;
  label: string;
}

/** Where a part of the old This Whombat is now, for a row about it. */
function pageOfPart(part: string, key: string): SettingsPageId {
  if (key === 'update') return 'updates';
  if (key === 'plan' || key === 'version') return 'help';
  switch (part) {
    case 'backups':
      return 'backups';
    case 'devices':
      return 'security';
    case 'access':
      return 'may';
    case 'about':
      return 'updates';
    default:
      return 'status';
  }
}

const WORST: Record<Dot, number> = { bad: 0, warn: 1, mut: 2, ok: 3 };

/**
 * What needs the person, worst first, each opening the page that fixes it: the Whombat's NEEDS YOU and what isn't fine at
 * a glance (an update waiting for a yes says “Update ready”), the AI sign-in in trouble and a connection that needs them.
 * Only on pages the phone shows.
 */
export function settingsNeeds(f: SettingsListFacts, locale?: string | null): SettingsNeed[] {
  const words = settingsPageWords(f.agent, locale);
  const out: Omit<SettingsNeed, 'line' | 'label'>[] = [];
  const metas = new Map<string, string | undefined>();
  const push = (need: Omit<SettingsNeed, 'line' | 'label'>, meta?: string) => {
    out.push(need);
    metas.set(need.key, meta);
  };
  for (const item of f.overview?.needsYou ?? [])
    push(
      { key: item.key, dot: item.dot, title: item.title, page: pageOfPart(item.part, item.key) },
      item.meta,
    );
  for (const item of f.overview?.glance ?? []) {
    // Once each: what NEEDS YOU already has stays there.
    if ((item.dot !== 'bad' && item.dot !== 'warn') || out.some((n) => n.key === item.key)) continue;
    const ready = item.key === 'update' && f.ready;
    push(
      {
        key: item.key,
        dot: item.dot,
        title: ready ? updateStateWords(locale).ready : (item.state ?? item.title),
        page: pageOfPart(item.part, item.key),
      },
      item.meta,
    );
  }
  if (f.ready && !out.some((n) => n.key === 'update'))
    push({ key: 'update', dot: 'warn', title: updateStateWords(locale).ready, page: 'updates' });
  const ai = f.ai ? aiLine(f.ai, locale) : null;
  if (ai?.tone) push({ key: 'ai', dot: ai.tone, title: ai.value, page: 'ai' });
  if (f.connections?.tone)
    push({ key: 'connections', dot: f.connections.tone, title: f.connections.value, page: 'connections' });
  return out
    .filter((n) => f.pages.includes(n.page))
    .map((n, i) => ({ n, i }))
    .sort((a, b) => WORST[a.n.dot] - WORST[b.n.dot] || a.i - b.i)
    .map(({ n }) => {
      const line = [metas.get(n.key), words[n.page].title].filter(Boolean).join(' · ');
      return { ...n, line, label: `${n.title}, ${line}` };
    });
}

/* Older places ------------------------------------------------------------------------------------------------- */

/** A key row's name in a link (`&key=deploy`), when it looks like one; the screen checks it again. */
const KEY_PARAM = /^[a-z][a-z0-9._-]{0,63}$/;

/**
 * The phone's address of a page (`whombat://settings/network`), a detail page on it (`&part=`), or the place on it a
 * hash names where the phone has one of its own (Prompts on Skills and prompts).
 */
export function pageAppPath(page: SettingsPageId, part?: string, hash?: string): string {
  switch (page) {
    case 'assistant':
      return part === 'memory' || part === 'ahead' || part === 'name' || part === 'talk'
        ? `settings/agent?part=${part}`
        : 'settings/agent';
    case 'ai':
      return part === 'machine' ? 'settings/advanced/ai' : 'settings/ai';
    case 'security':
      return part === 'audit' ? 'log' : 'settings/security';
    case 'status':
      return part === 'running' ? 'settings/advanced/running' : 'settings/status';
    case 'skills':
      return hash === 'prompts' ? 'settings/prompts' : 'settings/skills';
    case 'backups':
      return 'settings/whombat/backups';
    case 'screens':
      return 'settings/screen';
    case 'links':
      return 'settings/links';
    default:
      return `settings/${page}`;
  }
}

/**
 * Where an older part of the assistant's page or of Advanced opens that isn't a page of Settings: Usage, the schedules
 * in Automations, the home network's ranges in the Vault, GitHub and Website feedback as their connection's page, the
 * keys at a row. Null for the rest (`olderSettingsPlace` has them).
 */
export function movedPartPath(
  tab: string | undefined,
  part: string | undefined,
  key?: string,
): string | null {
  const keys = `settings/advanced/keys${key && KEY_PARAM.test(key) ? `?key=${key}` : ''}`;
  if (tab === 'agent' || tab === 'may') {
    if (part === 'keys' || (part === 'may' && key) || (tab === 'may' && key)) return keys;
    if (part === 'schedules') return 'automations';
    if (part === 'spend') return 'spend';
  }
  if (tab === 'advanced')
    switch (part) {
      case 'keys':
        return keys;
      case 'spend':
        return 'spend';
      case 'schedules':
        return 'automations';
      case 'network':
        return 'vault';
      case 'github':
      case 'feedback':
        return `settings/connections/account/${part}`;
    }
  if (tab === 'spend') return 'spend';
  return null;
}

/**
 * A detail page of the assistant's, opened from its page: Name and look (its Edit), Way of talking, Memory and Looks
 * ahead.
 */
export type AssistantDetail = 'name' | 'talk' | 'memory' | 'ahead';

/** Where an address of the assistant's page opens (`whombat://settings/agent?part=…`). */
export type AssistantTarget =
  | { kind: 'page' }
  | { kind: 'detail'; part: AssistantDetail }
  | { kind: 'elsewhere'; route: { name: string; params?: object } };

/**
 * A part of the assistant's page opens its detail page (Name and look, Way of talking, Memory); an older one opens where
 * it is now: Notes is in Memory; the AI sign-in and the model are AI
 * and model's; What it may do is its own page, and the keys a page under it (at a key row); what runs is How it's
 * doing's Running; Usage, the skills and the schedules (Automations) their own places. Looks ahead only where the
 * Whombat has it. Anything else unknown is the page itself.
 */
export function assistantTarget(raw: unknown, here: { looksAhead: boolean }, key?: string): AssistantTarget {
  switch (raw) {
    case 'memory':
    case 'notes':
      return { kind: 'detail', part: 'memory' };
    case 'name':
    case 'look':
      return { kind: 'detail', part: 'name' };
    case 'talk':
    case 'face':
      return { kind: 'detail', part: 'talk' };
    case 'ahead':
      return here.looksAhead ? { kind: 'detail', part: 'ahead' } : { kind: 'page' };
    case 'ai':
    case 'model':
      return { kind: 'elsewhere', route: { name: 'SettingsAi' } };
    case 'may':
      return key
        ? { kind: 'elsewhere', route: { name: 'SettingsAdvancedPart', params: { part: 'keys', key } } }
        : { kind: 'elsewhere', route: { name: 'SettingsMay' } };
    case 'keys':
      return {
        kind: 'elsewhere',
        route: { name: 'SettingsAdvancedPart', params: key ? { part: 'keys', key } : { part: 'keys' } },
      };
    case 'services':
      return { kind: 'elsewhere', route: { name: 'SettingsAdvancedPart', params: { part: 'running' } } };
    case 'spend':
      return { kind: 'elsewhere', route: { name: 'Spend' } };
    case 'skills':
      return { kind: 'elsewhere', route: { name: 'SettingsSkills' } };
    case 'schedules':
      return { kind: 'elsewhere', route: { name: 'Tabs', params: { screen: 'Automations' } } };
    default:
      return { kind: 'page' };
  }
}

/** A detail page at `settings/advanced/:part`, or where an older one opens now. */
export type DetailTarget =
  | { kind: 'machine' | 'running' | 'keys' }
  | { kind: 'elsewhere'; route: { name: string; params?: object } };

/**
 * `settings/advanced/:part`, the address the detail pages always had: AI on this Whombat, Running and the keys. Model
 * and effort is on AI and model now; anything else (Advanced's old pages that are rows elsewhere) opens the list.
 */
export function detailTarget(part: unknown): DetailTarget {
  switch (part) {
    case 'ai':
      return { kind: 'machine' };
    case 'running':
      return { kind: 'running' };
    case 'keys':
      return { kind: 'keys' };
    case 'model':
      return { kind: 'elsewhere', route: { name: 'SettingsAi' } };
    case 'skills':
      return { kind: 'elsewhere', route: { name: 'SettingsSkills' } };
    case 'spend':
      return { kind: 'elsewhere', route: { name: 'Spend' } };
    case 'audit':
      return { kind: 'elsewhere', route: { name: 'AuditLog' } };
    default:
      return { kind: 'elsewhere', route: { name: 'Tabs', params: { screen: 'Settings' } } };
  }
}
