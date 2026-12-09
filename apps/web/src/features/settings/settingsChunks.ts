/**
 * Settings' pages, each in a chunk of its own: opening Settings draws the list and Profile (or the page asked for)
 * without first fetching the code and words of every other page. A page that shows Finance's or the servers' words
 * fetches them with its chunk, so it never draws before them. Resting on a page's row in the list fetches its chunk
 * (`preloadSettingsPage`).
 */
import type { SettingsDetail, SettingsPageId } from '@whombat/client';
import { withCatalogParts } from '../../i18n/parts';

export const settingsChunks = {
  notifications: () => import('./NotificationsTab'),
  devices: () => import('./SecurityDevices'),
  people: withCatalogParts(['servers'], () => import('./PeoplePage')),
  agent: withCatalogParts(['servers'], () => import('./AgentParts')),
  software: () => import('../software/SoftwarePage'),
  skills: () => import('./SkillsPage'),
  connections: withCatalogParts(['servers'], () => import('./ConnectionsTab')),
  links: () => import('./SharedLinks'),
  whombat: () => import('./WhombatPages'),
  homebox: () => import('../homeBox/HomeBoxPage'),
  news: () => import('./NewsWeatherTab'),
  finance: withCatalogParts(['finance'], () => import('../finance/FinanceSettingsPage')),
  phone: () => import('../mobile'),
  usage: () => import('../spend'),
} as const;

type SettingsChunk = keyof typeof settingsChunks;

/** The chunk each page opens with; null for the pages Settings draws with its own code. */
const PAGE_CHUNKS: Record<SettingsPageId, SettingsChunk | null> = {
  profile: null,
  look: null,
  notifications: 'notifications',
  security: 'devices',
  people: 'people',
  assistant: 'agent',
  ai: 'agent',
  software: 'software',
  may: 'agent',
  skills: 'skills',
  connections: 'connections',
  links: 'links',
  status: 'whombat',
  network: 'whombat',
  backups: 'whombat',
  updates: 'whombat',
  screens: 'whombat',
  hardware: 'whombat',
  homebox: 'homebox',
  news: 'news',
  finance: 'finance',
  help: 'whombat',
};

/** The chunk each detail page opens with; null for the ones drawn with Settings' own code. */
const DETAIL_CHUNKS: Record<SettingsDetail, SettingsChunk | null> = {
  phone: 'phone',
  audit: null,
  memory: 'agent',
  ahead: 'agent',
  council: 'agent',
  machine: 'agent',
  running: 'agent',
};

function preload(chunk: SettingsChunk | null): void {
  if (chunk) void settingsChunks[chunk]().catch(() => undefined);
}

/** Fetches a page's chunk (and its words) before it opens. */
export function preloadSettingsPage(page: SettingsPageId, detail?: SettingsDetail): void {
  preload(detail ? DETAIL_CHUNKS[detail] : PAGE_CHUNKS[page]);
}
