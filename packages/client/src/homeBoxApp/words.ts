/**
 * The words of a Home box as a box of its own (docs/decisions/home.md), in the page's language: read when shown, never
 * kept from when a file loads.
 */
import { clientTree } from '../i18n/catalog';
import { HOME_BOX_APP_WORDS } from '../i18n/messages/homeBoxApp';
import { HOME_MIGRATE_WORDS } from '../i18n/messages/homeMigrate';
import { HOME_NOTIFY_WORDS } from '../i18n/messages/homeNotify';
import { HOME_RECOVERY_WORDS } from '../i18n/messages/homeRecovery';

export function homeBoxAppWords(locale?: string | null) {
  return clientTree(locale, HOME_BOX_APP_WORDS);
}

export type HomeBoxAppWords = ReturnType<typeof homeBoxAppWords>;

/** The move from Home Assistant's words: the wizard, Shadow, Take over, the card on Home and the Settings rows. */
export function homeMigrateWords(locale?: string | null) {
  return clientTree(locale, HOME_MIGRATE_WORDS);
}

export type HomeMigrateWords = ReturnType<typeof homeMigrateWords>;

/** Phone messages' words: the person's section in the Home box's Settings (Home API 2.8). */
export function homeNotifyWords(locale?: string | null) {
  return clientTree(locale, HOME_NOTIFY_WORDS);
}

export type HomeNotifyWords = ReturnType<typeof homeNotifyWords>;

export function homeRecoveryWords(locale?: string | null) {
  return clientTree(locale, HOME_RECOVERY_WORDS);
}

/** Fills `{holes}` in a sentence; a hole with no value stays as it is. */
export function fillWords(text: string, vars: Record<string, string>): string {
  return text.replace(/\{(\w+)\}/g, (all, key: string) => vars[key] ?? all);
}
