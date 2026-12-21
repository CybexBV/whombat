/**
 * Settings keeps stable addresses for every page, including ones opened from another page.
 * The menu is a short projection of the pages this person can reach. Search and old links
 * use the full, permission-filtered list (docs/decisions/settings-pages.md).
 */
import { agentWords } from './agentName';
import { clientTranslator, clientTree } from './i18n/catalog';
import { MEMBERS_WORDS } from './i18n/messages/members';
import { settingsAssistantWords } from './i18n/messages/settingsAssistant';

/** The list's headings, in order. */
export type SettingsHeading = 'you' | 'assistant' | 'connected' | 'whombat';
export const SETTINGS_HEADINGS: readonly SettingsHeading[] = ['you', 'assistant', 'connected', 'whombat'];

/**
 * The pages, by their address (`/settings?tab=<page>`). `hardware` is Voice and devices: the id `devices` would read as
 * the old address of your phones and computers, which are Sign-in and security's now.
 */
export type SettingsPageId =
  | 'profile'
  | 'notifications'
  | 'look'
  | 'security'
  | 'people'
  | 'assistant'
  | 'ai'
  | 'may'
  | 'skills'
  | 'connections'
  | 'links'
  | 'status'
  | 'network'
  | 'backups'
  | 'updates'
  | 'screens'
  | 'hardware'
  | 'news'
  | 'finance'
  | 'help';

const PARENTS: Partial<Record<SettingsPageId, SettingsPageId>> = {
  look: 'profile',
  links: 'security',
  skills: 'assistant',
  connections: 'network',
  hardware: 'network',
  screens: 'network',
  news: 'network',
  finance: 'network',
  status: 'help',
};

export function settingsParentPage(page: SettingsPageId): SettingsPageId {
  return PARENTS[page] ?? page;
}

export function settingsMenuPages(pages: readonly SettingsPageId[]): SettingsPageId[] {
  return pages.filter((page) => settingsParentPage(page) === page);
}

/** Every page under its heading, in the list's order. */
export const SETTINGS_PAGE_LIST: readonly { id: SettingsPageId; heading: SettingsHeading }[] = [
  { id: 'profile', heading: 'you' },
  { id: 'notifications', heading: 'you' },
  { id: 'look', heading: 'you' },
  { id: 'security', heading: 'you' },
  { id: 'people', heading: 'you' },
  { id: 'assistant', heading: 'assistant' },
  { id: 'ai', heading: 'assistant' },
  { id: 'may', heading: 'assistant' },
  { id: 'skills', heading: 'assistant' },
  { id: 'connections', heading: 'connected' },
  { id: 'links', heading: 'connected' },
  { id: 'status', heading: 'whombat' },
  { id: 'network', heading: 'whombat' },
  { id: 'backups', heading: 'whombat' },
  { id: 'updates', heading: 'whombat' },
  { id: 'screens', heading: 'whombat' },
  { id: 'hardware', heading: 'whombat' },
  { id: 'news', heading: 'whombat' },
  { id: 'finance', heading: 'whombat' },
  { id: 'help', heading: 'whombat' },
];

export const SETTINGS_PAGE_IDS: readonly SettingsPageId[] = SETTINGS_PAGE_LIST.map((p) => p.id);

export function isSettingsPageId(value: unknown): value is SettingsPageId {
  return typeof value === 'string' && (SETTINGS_PAGE_IDS as readonly string[]).includes(value);
}

/**
 * A page's detail pages (`&part=`), each opened from a row on the page with a chevron and Back to the page:
 * Sign-in and security's Phone app and audit log, the assistant's Memory and Looks ahead, AI and model's AI
 * programs on this Whombat, How it's doing's Running. Screens keeps its own parts and screens (`&part=`, `&screen=`).
 */
export const SETTINGS_DETAILS = {
  security: ['phone', 'audit'],
  assistant: ['memory', 'ahead'],
  ai: ['machine'],
  status: ['running'],
} as const satisfies Partial<Record<SettingsPageId, readonly string[]>>;

export type SettingsDetail = (typeof SETTINGS_DETAILS)[keyof typeof SETTINGS_DETAILS][number];

/** The detail `part` names on `page`, or none. */
export function settingsDetails(page: SettingsPageId): readonly SettingsDetail[] {
  return (SETTINGS_DETAILS as Partial<Record<SettingsPageId, readonly SettingsDetail[]>>)[page] ?? [];
}

export function isSettingsDetail(page: SettingsPageId, value: unknown): value is SettingsDetail {
  return typeof value === 'string' && (settingsDetails(page) as readonly string[]).includes(value);
}

/** A page's words: its title, its line in the list, and the words search matches besides them (old names too). */
export interface SettingsPageWords {
  title: string;
  line: string;
  /** Space-separated search terms, older names of the place among them (“advanced”, “about”, “overview”). */
  terms: string;
}

/** The list's heading names, the assistant's by its name. */
export function settingsHeadingWords(agent: string, locale?: string | null): Record<SettingsHeading, string> {
  const tr = clientTranslator(locale);
  return {
    you: tr.t('settings.heading.you'),
    assistant: agentWords(agent, locale).Name,
    connected: tr.t('settings.heading.connected'),
    whombat: tr.t('settings.heading.whombat'),
  };
}

/**
 * Every page's words, the assistant by its name. A member's own pages (`member`) say what they hold for a member: no
 * finished threads, email or passkeys there.
 */
export function settingsPageWords(
  agent: string,
  locale?: string | null,
  member = false,
): Record<SettingsPageId, SettingsPageWords> {
  const tr = clientTranslator(locale);
  const Name = agentWords(agent, locale).Name;
  const memberLines: Partial<Record<SettingsPageId, string>> = member
    ? clientTree(locale, MEMBERS_WORDS).memberLines
    : {};
  const page = (id: SettingsPageId): SettingsPageWords => ({
    title: tr.t(`settings.page.${id}.title`, { Name }),
    line: memberLines[id] ?? tr.t(`settings.page.${id}.line`, { Name }),
    terms: tr.t(`settings.page.${id}.terms`, { Name }),
  });
  return Object.fromEntries(SETTINGS_PAGE_IDS.map((id) => [id, page(id)])) as Record<
    SettingsPageId,
    SettingsPageWords
  >;
}

/** The detail pages' titles, for their heading and the row that opens them. */
export function settingsDetailWords(
  agent: string,
  locale?: string | null,
): Record<SettingsDetail, { title: string; line: string }> {
  const tr = clientTranslator(locale);
  const Name = agentWords(agent, locale).Name;
  const detail = (id: SettingsDetail) => ({
    title: tr.t(`settings.detail.${id}.title`, { Name }),
    line: tr.t(`settings.detail.${id}.line`, { Name }),
  });
  return {
    phone: detail('phone'),
    audit: detail('audit'),
    memory: detail('memory'),
    ahead: detail('ahead'),
    machine: detail('machine'),
    running: detail('running'),
  };
}

/** Usage's row on AI and model: Usage is a place of its own (`?tab=advanced&part=spend`), opened from there. */
export function settingsUsageWords(agent: string, locale?: string | null): { title: string; line: string } {
  const tr = clientTranslator(locale);
  const Name = agentWords(agent, locale).Name;
  return {
    title: tr.t('settings.advanced.spend.title'),
    line: tr.t('settings.advanced.spend.line', { Name }),
  };
}

/** The list's own words: its search field, the empty search, More options and Back. */
export function settingsListWords(locale?: string | null) {
  const tr = clientTranslator(locale);
  return {
    title: tr.t('settings.title'),
    search: tr.t('settings.list.search'),
    noMatch: (query: string) => tr.t('settings.list.noMatch', { query }),
    more: tr.t('settings.list.more'),
    back: tr.t('settings.list.back'),
    backTo: (page: string) => tr.t('settings.list.backTo', { page }),
    pagesLabel: tr.t('settings.list.pagesLabel'),
  };
}

/** What a Whombat has, for the pages that show only where they apply. */
export interface SettingsPagesHere {
  /** A box reached through the encrypted session: shared links need Whombat's servers. */
  managed: boolean;
  /** The Whombat answers its place and the news (`placeNewsShown`). */
  news: boolean;
  /** The Whombat has a screen, or screens of widgets. */
  screens: boolean;
  /**
   * People (session minor 24; Whombat members-channels.md): the owner of a Whombat that takes members. Absent: not shown,
   * as on an older Whombat.
   */
  people?: boolean;
  /**
   * Finance (Whombat finance.md): the owner of a box that speaks Finance, on or off, since this page is where it is
   * turned on (`financeSettingsShown`).
   */
  finance?: boolean;
  /**
   * The viewer is a member, not the owner: only their own pages — Profile, Notifications, Look and language, Sign-in and
   * security.
   */
  member?: boolean;
  /**
   * The member is an admin (minor 26): People too, where they invite members and pick their channels. Counts only with
   * `member` and `people`.
   */
  admin?: boolean;
}

/** A member's own pages: everything else on the list is the owner's. */
export const MEMBER_SETTINGS_PAGES: readonly SettingsPageId[] = [
  'profile',
  'notifications',
  'look',
  'security',
];

/**
 * The pages this Whombat shows, in order: Shared links only on a box, News and weather and Screens where they apply,
 * Finance and Whombat Home for the owner of a box that speaks them.
 */
export function settingsPagesHere(here: SettingsPagesHere): SettingsPageId[] {
  return SETTINGS_PAGE_IDS.filter((id) => {
    if (here.member)
      return MEMBER_SETTINGS_PAGES.includes(id) || (id === 'people' && !!here.admin && !!here.people);
    if (id === 'people') return here.people === true;
    if (id === 'finance') return here.finance === true;
    if (id === 'links') return here.managed;
    if (id === 'news') return here.news;
    if (id === 'screens') return here.screens;
    return true;
  });
}

/**
 * The details this Whombat shows on a page: Looks ahead where it answers it, Running where the host runs services. A
 * member has none: the Phone app's setup and the audit log are the owner's.
 */
export function settingsDetailsHere(
  page: SettingsPageId,
  here: { looksAhead?: boolean; services?: boolean; member?: boolean },
): SettingsDetail[] {
  if (here.member) return [];
  return settingsDetails(page).filter((d) => {
    if (d === 'ahead') return here.looksAhead !== false;
    if (d === 'running') return here.services !== false;
    return true;
  });
}

/** Folds case and accents so “wifi” finds “Wi‑Fi” and “Netwerk” finds “netwerk”. */
function fold(s: string): string {
  return s
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .replace(/[‐-―-]/g, '')
    .toLowerCase();
}

/**
 * The pages a search in the list matches, in the list's order: every word typed must be in the page's title, line or
 * terms. An empty search matches every page given.
 */
export function matchSettingsPages(
  pages: readonly SettingsPageId[],
  words: Record<SettingsPageId, SettingsPageWords>,
  query: string,
): SettingsPageId[] {
  const asked = fold(query).split(/\s+/).filter(Boolean);
  if (asked.length === 0) return [...pages];
  return pages.filter((id) => {
    const w = words[id];
    const hay = fold(`${w.title} ${w.line} ${w.terms}`);
    return asked.every((a) => hay.includes(a));
  });
}

export interface SettingsShortcut {
  page: SettingsPageId;
  target: 'memory' | 'audit' | 'model' | 'quiet';
  title: string;
}

/** Search can open these controls directly. Only the owner's pages include the assistant and the audit log. */
export function matchSettingsShortcuts(
  pages: readonly SettingsPageId[],
  agent: string,
  query: string,
  locale?: string | null,
): SettingsShortcut[] {
  const tokens = fold(query).split(/\s+/).filter(Boolean);
  if (!tokens.length) return [];
  const details = settingsDetailWords(agent, locale);
  const candidates: SettingsShortcut[] = [
    { page: 'assistant', target: 'memory', title: details.memory.title },
    { page: 'ai', target: 'model', title: settingsAssistantWords(agent, locale).ai.modelTitle },
    { page: 'notifications', target: 'quiet', title: clientTranslator(locale).t('settings.shortcut.quiet') },
  ];
  if (pages.includes('assistant'))
    candidates.push({ page: 'security', target: 'audit', title: details.audit.title });
  return candidates.filter(
    ({ page, title }) => pages.includes(page) && tokens.every((token) => fold(title).includes(token)),
  );
}

/** A place in Settings: its page, a detail page on it, and a place on the page (`#tailscale`). */
export interface SettingsPagePlace {
  page: SettingsPageId;
  part?: string;
  hash?: string;
}

/**
 * An older Settings address, as its parts (`?tab=`, `&part=`, `&section=`, `#hash`): the groups and their tabs, Advanced
 * and the tabs before them.
 */
export interface OlderSettingsAddress {
  tab?: string | undefined;
  part?: string | undefined;
  section?: string | undefined;
  hash?: string | undefined;
}

/**
 * Where an older Settings address lands now — a page, or `home` (the list) — or null when it isn't one (a current
 * page, or something that isn't Settings' own: Connections' pages, the Vault, Automations, Usage at
 * `?tab=advanced&part=spend`, GitHub and the assistant's schedules are the caller's). Hashes that name a section keep
 * it; one that names a part of the old This Whombat → Overview or About picks the page that has that part now.
 */
export function olderSettingsPlace(old: OlderSettingsAddress): SettingsPagePlace | 'home' | null {
  const { tab, part, section } = old;
  const hash = old.hash?.replace(/^#/, '') || undefined;
  const keep = (page: SettingsPageId, extra: Omit<SettingsPagePlace, 'page'> = {}): SettingsPagePlace => {
    const place: SettingsPagePlace = { page };
    const p = extra.part;
    const h = extra.hash ?? hash;
    if (p) place.part = p;
    if (h) place.hash = h;
    return place;
  };
  // Parts of the old This Whombat (and their hashes) by where they are now.
  const whombatHash = (h: string | undefined): SettingsPagePlace | null => {
    switch (h) {
      case 'network':
      case 'wifi':
      case 'tailscale':
      case 'mail':
      case 'reach':
      case 'link':
      case 'own-address':
      case 'address':
        return keep('network');
      case 'voice':
      case 'bluetooth':
      case 'hardware':
        return keep('hardware');
      case 'remote-help':
      case 'team-reports':
      case 'diagnostics':
      case 'policy':
        return keep('help');
      case 'updates':
      case 'changes':
      case 'quiet-hours':
      case 'agent-updates':
        return keep('updates');
      case 'screen':
        return keep('screens', { hash: '' });
      default:
        return null;
    }
  };
  switch (tab) {
    case undefined:
    case 'you':
      switch (part) {
        case 'notifications':
          return keep('notifications');
        case 'devices':
          return keep('security');
        // The assistant names Settings → People by this address (`you.people`).
        case 'people':
          return keep('people');
        case 'links':
          return keep('links');
        case 'prompts':
          return keep('skills', { hash: 'prompts' });
        case 'profile':
          return hash === 'language' ? keep('look') : keep('profile');
        default:
          return null;
      }
    case 'agent':
      switch (part) {
        case undefined:
        case 'profile':
          return keep('assistant');
        case 'ai':
          return keep('ai');
        case 'memory':
        case 'notes':
          return keep('assistant', { part: 'memory' });
        case 'ahead':
          return keep('assistant', { part: 'ahead' });
        case 'may':
        case 'keys':
          return keep('may');
        case 'model':
          return keep('ai', { hash: 'model' });
        case 'services':
          return keep('status', { part: 'running' });
        case 'skills':
          return keep('skills');
        default:
          return keep('assistant');
      }
    case 'appliance': {
      switch (section) {
        case 'backups':
          return keep('backups');
        case 'screen':
          return keep('screens', { hash: '' });
        case 'devices':
          return keep('security');
        case 'access':
          return keep('may');
        case 'about':
          return whombatHash(hash) ?? keep('updates');
        default:
          return whombatHash(hash) ?? keep('status');
      }
    }
    case 'advanced':
      switch (part) {
        case 'model':
          return keep('ai', { hash: 'model' });
        case 'ai':
          return keep('ai', { part: 'machine' });
        case 'running':
          return keep('status', { part: 'running' });
        case 'skills':
          return keep('skills');
        case 'audit':
          return keep('security', { part: 'audit' });
        case 'diagnostics':
          return keep('help', { hash: 'diagnostics' });
        case 'keys':
          return keep('may');
        case 'network':
          return keep('may', { hash: 'local-network' });
        case 'accounts':
          return keep('connections');
        // Advanced's list is gone: its address opens the Settings list.
        case undefined:
          return 'home';
        default:
          return null;
      }
    case 'phone':
      return keep('security', { part: 'phone' });
    case 'about':
      return keep('assistant', { part: 'memory' });
    case 'devices':
      return keep('security');
    case 'packs':
      return keep('skills');
    case 'screen':
      return keep('screens', { hash: '' });
    case 'usage':
      return keep('ai');
    case 'general':
      return keep('profile');
    default:
      return null;
  }
}
