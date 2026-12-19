/**
 * Pure agent memory limits, parsing, counting, and wire schemas (decoupled from i18n copy so headless engine and
 * runner processes do not retain translation catalogs).
 */
import { z } from 'zod';
import { Count, Timestamp } from './common.js';

/** Hermes's two memory files of a profile: `memory` (`MEMORY.md`) and `user` (`USER.md`). */
export const MEMORY_FILES = ['memory', 'user'] as const;
export const MemoryFile = z.enum(MEMORY_FILES);
export type MemoryFile = z.infer<typeof MemoryFile>;

/** Each file's limit in characters, as Hermes counts them. */
export const MEMORY_FILE_LIMITS: Readonly<Record<MemoryFile, number>> = { memory: 2200, user: 1375 };

/** What separates two entries in a memory file; an entry may span lines. */
export const MEMORY_ENTRY_SEPARATOR = '\n§\n';

/** The longest text a write takes before it is counted. */
export const MEMORY_TEXT_MAX = 8000;
/** The longest text a file's view carries. */
export const MEMORY_VIEW_TEXT_MAX = 65_536;

/**
 * A file's entries as Hermes reads them: split on the whole separator (a bare `§` stays in its entry), each trimmed,
 * empty ones dropped, a repeated entry kept once (the first).
 */
export function memoryEntries(text: string): string[] {
  const entries = text
    .replace(/\r\n?/g, '\n')
    .split(MEMORY_ENTRY_SEPARATOR)
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
  return [...new Set(entries)];
}

/** The text of a file with these entries, as Hermes writes it. */
export function memoryFileText(entries: readonly string[]): string {
  return entries.join(MEMORY_ENTRY_SEPARATOR);
}

/** A text as it is stored: its entries (`memoryEntries`) joined again, so what is counted is what Hermes reads. */
export function normalizeMemoryFile(text: string): string {
  return memoryFileText(memoryEntries(text));
}

/** The characters a file's text uses, as Hermes counts them: code points of its entries joined by the separator. */
export function memoryChars(text: string): number {
  return [...normalizeMemoryFile(text)].length;
}

const thousands = (n: number) => n.toLocaleString('en-US');

/** Why a text can't be a file's (it is over the file's limit, in Hermes's count), or null. */
export function memoryFileProblem(file: MemoryFile, text: string): string | null {
  const used = memoryChars(text);
  const limit = MEMORY_FILE_LIMITS[file];
  if (used <= limit) return null;
  return `That’s ${thousands(used)} characters; this holds ${thousands(limit)}. Shorten or remove something first.`;
}

/** One memory file as shown in settings. */
export const MemoryFileView = z.object({
  text: z.string().max(MEMORY_VIEW_TEXT_MAX),
  used: Count,
  limit: Count,
  version: z.string().max(16),
  updatedAt: Timestamp.nullable(),
});
export type MemoryFileView = z.infer<typeof MemoryFileView>;

/** Your memory (`memory.mine`): what the agent remembers about working with you, and about you. */
export const PersonMemory = z.object({ memory: MemoryFileView, user: MemoryFileView });
export type PersonMemory = z.infer<typeof PersonMemory>;

/** An empty file's view (`limit` the file's own). */
export function emptyMemoryFile(file: MemoryFile): MemoryFileView {
  return { text: '', used: 0, limit: MEMORY_FILE_LIMITS[file], version: '', updatedAt: null };
}

/** The longest notes, in characters. */
export const AGENT_NOTES_MAX = 1500;

/** The notes' text: trimmed, at most `AGENT_NOTES_MAX` characters (code points); empty clears them. */
export const AgentNotesText = z
  .string()
  .transform((text) => text.replace(/\r\n?/g, '\n').trim())
  .refine((text) => [...text].length <= AGENT_NOTES_MAX, {
    message: `Notes hold at most ${AGENT_NOTES_MAX.toLocaleString('en-US')} characters.`,
  });

/** The agent's notes as shown in settings (`memory.notes`). */
export const AgentNotes = z.object({
  text: z.string(),
  used: Count,
  limit: Count,
  updatedAt: Timestamp.nullable(),
});
export type AgentNotes = z.infer<typeof AgentNotes>;
