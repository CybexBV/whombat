/**
 * The older Settings groups (settings-groups.md): kept for the phone's screens and the words older addresses still
 * carry; Settings is one list of pages now (`settingsPages`, docs/decisions/settings-pages.md). The groups: **You** (your
 * profile, notifications, devices and passkeys), **the assistant by its name** (its name and face, the AI sign-in,
 * what it remembers, and what it may do), **Connections** (what this Whombat is signed in to, and how), **This
 * Whombat** (backups, updates, the screen, network, Bluetooth, voice, About), **News and weather** (where the Whombat
 * is and the news it reads) and **Advanced**, a list of the expert
 * pages that stays folded until one is opened. Every setting that was in Settings before is in one of them. Pure: the
 * groups, their parts, their words, and where an old address goes.
 */
import { agentWords } from './agentName';
import { clientTranslator } from './i18n/catalog';

export type SettingsGroup = 'you' | 'agent' | 'connections' | 'appliance' | 'news' | 'advanced';

/** The groups in their order. */
export const SETTINGS_GROUPS: readonly SettingsGroup[] = [
  'you',
  'agent',
  'connections',
  'appliance',
  'news',
  'advanced',
];

/** You: Profile by default. */
export type YouPart = 'profile' | 'notifications' | 'devices' | 'links' | 'prompts';

/** The assistant's group: its name and face by default. */
export type AgentGroupPart = 'profile' | 'ai' | 'memory' | 'may' | 'ahead' | 'council';
export const AGENT_GROUP_PARTS: readonly AgentGroupPart[] = [
  'profile',
  'ai',
  'memory',
  'may',
  'ahead',
  'council',
];

/** Advanced's pages; without one, the list. */
export type AdvancedPart = 'model' | 'ai' | 'spend' | 'running' | 'skills' | 'audit' | 'diagnostics';

/** Advanced's pages in order. */
export const ADVANCED_PARTS: readonly AdvancedPart[] = [
  'model',
  'ai',
  'spend',
  'running',
  'skills',
  'audit',
  'diagnostics',
];

/**
 * Advanced's pages that live elsewhere now; an old address (`?tab=advanced&part=keys`) still lands there. Connections
 * (`accounts`) is a group on the home, GitHub and Website feedback are connections on it, the keys and the always allowed
 * commands are in What the assistant may do, the home network ranges under its local network switch there, and the
 * assistant's schedules are in Automations.
 */
export type MovedAdvancedPart = 'accounts' | 'keys' | 'network' | 'schedules' | 'github' | 'feedback';
export const MOVED_ADVANCED_PARTS: readonly MovedAdvancedPart[] = [
  'accounts',
  'keys',
  'network',
  'schedules',
  'github',
  'feedback',
];

export function isMovedAdvancedPart(value: unknown): value is MovedAdvancedPart {
  return typeof value === 'string' && (MOVED_ADVANCED_PARTS as readonly string[]).includes(value);
}

export function settingsGroupText(locale?: string | null) {
  const tr = clientTranslator(locale);
  return {
    groups: (agent: string): Record<SettingsGroup, string> => ({
      you: tr.t('settings.group.you'),
      agent: agentWords(agent, locale).Name,
      connections: tr.t('settings.group.connections'),
      appliance: tr.t('settings.group.appliance'),
      news: tr.t('settings.group.news'),
      advanced: tr.t('settings.group.advanced'),
    }),
    you: {
      profile: tr.t('settings.you.profile'),
      notifications: tr.t('settings.you.notifications'),
      devices: tr.t('settings.you.devices'),
      links: tr.t('settings.you.links'),
      prompts: tr.t('settings.you.prompts'),
    } satisfies Record<YouPart, string>,
    agent: (agent: string): Record<AgentGroupPart, string> => ({
      profile: tr.t('settings.agent.profile'),
      ai: tr.t('settings.agent.ai'),
      memory: tr.t('settings.agent.memory'),
      may: tr.t('settings.agent.may', { Name: agentWords(agent, locale).Name }),
      ahead: tr.t('settings.agent.ahead'),
      council: tr.t('settings.agent.council'),
    }),
    partsLabel: (group: string) => tr.t('settings.partsLabel', { group }),
  };
}

/** The Settings page's title. */
export function settingsHomeText(locale?: string | null) {
  const tr = clientTranslator(locale);
  return {
    title: tr.t('settings.title'),
  };
}

/** What a Whombat has, for the parts that show only where they apply. */
export interface SettingsHere {
  /** A box reached through the encrypted session: devices, diagnostics. */
  managed: boolean;
  /** The host runs the assistant's services (`host.info` says so). */
  services?: boolean;
  /** The viewer may see the spend (`spend.overview` answered). */
  spend?: boolean;
  /** The Whombat has Looks ahead's setting (`hasLooksAhead`); false leaves its part out. */
  looksAhead?: boolean;
}
export function isAgentGroupPart(value: unknown): value is AgentGroupPart {
  return typeof value === 'string' && (AGENT_GROUP_PARTS as readonly string[]).includes(value);
}
export function isAdvancedPart(value: unknown): value is AdvancedPart {
  return typeof value === 'string' && (ADVANCED_PARTS as readonly string[]).includes(value);
}

/** The keys' page, a part of What the assistant may do (the phone draws it as a page of its own, opened from there). */
export function agentKeysText(agent: string, locale?: string | null): { title: string; line: string } {
  const tr = clientTranslator(locale);
  const N = agentWords(agent, locale).Name;
  return {
    title: tr.t('settings.agentKeys.title'),
    line: tr.t('settings.agentKeys.line', { Name: N }),
  };
}

/**
 * The theme's three choices, the same words and order on the web and the phone: light, dark, or Auto, which follows the
 * device (the account's `system`).
 */
export const THEME_CHOICES = ['light', 'dark', 'system'] as const;
export type ThemeChoice = (typeof THEME_CHOICES)[number];
export function themeWords(locale?: string | null) {
  const tr = clientTranslator(locale);
  return {
    title: tr.t('settings.theme.title'),
    choices: {
      light: tr.t('settings.theme.light'),
      dark: tr.t('settings.theme.dark'),
      system: tr.t('settings.theme.system'),
    } satisfies Record<ThemeChoice, string>,
  };
}
