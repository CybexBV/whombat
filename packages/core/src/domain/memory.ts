/**
 * What the agent remembers (contracts 0.125, CT-1200…CT-1206; since 3.0 one person's, CT-1581; Whombat hermes-engine.md
 * HE-16, HE-19, HE-39, one-person.md OP-08): Hermes keeps it, Whombat shows it and lets you change it. Pure: the files'
 * shapes, their limits and Hermes's way of counting them, and the words you read.
 *
 * - **Your memory** lives in your Hermes profile (Hermes's default one): `memory` (Hermes's `MEMORY.md`, what the agent
 *   learned working with you) and `user` (`USER.md`, about you). Entries are separated by `MEMORY_ENTRY_SEPARATOR`;
 *   Hermes counts the characters of the entries joined by it and refuses a write past the file's limit.
 * - **The agent's notes**: one text you write (Settings → Agent → Notes); Whombat puts it in your profile's
 *   `whombat.md`, never in the profiles of outsiders' turns (OP-17).
 */

import { coreTranslator, coreWords } from '../i18n/catalog.js';
import { formatLocaleNumber } from '../i18n/format.js';

export {
  AGENT_NOTES_MAX,
  AgentNotes,
  AgentNotesText,
  emptyMemoryFile,
  MEMORY_ENTRY_SEPARATOR,
  MEMORY_FILE_LIMITS,
  MEMORY_FILES,
  MEMORY_TEXT_MAX,
  MEMORY_VIEW_TEXT_MAX,
  MemoryFile,
  MemoryFileView,
  memoryChars,
  memoryEntries,
  memoryFileProblem,
  memoryFileText,
  normalizeMemoryFile,
  PersonMemory,
} from './memory-core.js';

/* Words ------------------------------------------------------------------------------------------------------------- */

const MEMORY_COPY_KEYS = [
  'title',
  'intro',
  'memory',
  'memoryHint',
  'user',
  'userHint',
  'empty',
  'edit',
  'save',
  'cancel',
  'clear',
  'clearQuestion',
  'cleared',
  'full',
  'changed',
] as const;

/**
 * Settings → Memory (Whombat concise-replies.md: no file names). `{agent}` is the agent's name (`memoryCopy` fills it
 * in). Shared by web and Android.
 */
export function memoryWords(
  locale?: string | null,
): Readonly<Record<(typeof MEMORY_COPY_KEYS)[number], string>> {
  return coreWords(locale, 'memory', MEMORY_COPY_KEYS);
}

export const MEMORY_COPY = memoryWords('en');

/** `MEMORY_COPY` with the agent's name filled in, in a locale. */
export function memoryCopy(
  agentName: string,
  locale?: string | null,
): { -readonly [K in keyof typeof MEMORY_COPY]: string } {
  return fill(locale ? memoryWords(locale) : MEMORY_COPY, agentName);
}

const NOTES_COPY_KEYS = ['tab', 'title', 'intro', 'placeholder', 'empty', 'edit', 'save', 'cancel'] as const;

/** The agent's notes (Settings → Agent → Notes). `{agent}` is the agent's name (`notesCopy`). */
export function notesWords(
  locale?: string | null,
): Readonly<Record<(typeof NOTES_COPY_KEYS)[number], string>> {
  return coreWords(locale, 'notes', NOTES_COPY_KEYS);
}

export const NOTES_COPY = notesWords('en');

/** `NOTES_COPY` with the agent's name filled in, in a locale. */
export function notesCopy(
  agentName: string,
  locale?: string | null,
): { -readonly [K in keyof typeof NOTES_COPY]: string } {
  return fill(locale ? notesWords(locale) : NOTES_COPY, agentName);
}

/** “1,240 of 2,200 characters” (a file's or the notes' usage line); “1.240 van 2.200 tekens” in Dutch. */
export function memoryUsageText(used: number, limit: number, locale?: string | null): string {
  const tr = coreTranslator(locale);
  const n = (x: number) => formatLocaleNumber(x, tr.locale);
  return tr.t('memory.usage', { used: n(used), limit: n(limit) });
}

function fill<T extends Record<string, string>>(
  copy: T,
  agentName: string,
): { -readonly [K in keyof T]: string } {
  return Object.fromEntries(
    Object.entries(copy).map(([k, v]) => [k, v.replaceAll('{agent}', agentName)]),
  ) as {
    -readonly [K in keyof T]: string;
  };
}
