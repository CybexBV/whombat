/**
 * What a thread is called (Whombat docs/decisions/thread-titles.md): a short title Whombat gives a thread a person
 * started, written by a quiet turn of the assistant on its provider's smallest model (trigger `thread_title`), or the
 * name a person gave it. Without one the thread is called by its first line, as before.
 */
import { z } from 'zod';

/** The longest title: a person's own name for a thread, and what Whombat keeps of a model's. */
export const THREAD_TITLE_MAX = 60;

/** Who gave the thread its title: Whombat (`auto`), or a person (`person`), which Whombat never changes by itself. */
export const THREAD_TITLE_BY = ['auto', 'person'] as const;
export const ThreadTitleBy = z.enum(THREAD_TITLE_BY);
export type ThreadTitleBy = z.infer<typeof ThreadTitleBy>;

/** A thread's title and who gave it. */
export const ThreadTitle = z.object({
  text: z.string().min(1).max(THREAD_TITLE_MAX),
  by: ThreadTitleBy,
});
export type ThreadTitle = z.infer<typeof ThreadTitle>;

/**
 * Why a title turn runs: `first` from the thread's first message, `again` once more after the assistant's first reply
 * when the first message didn't say what it is about, `refresh` because a person asked for a new title from the whole
 * thread.
 */
export const THREAD_TITLE_TURNS = ['first', 'again', 'refresh'] as const;
export const ThreadTitleTurn = z.enum(THREAD_TITLE_TURNS);
export type ThreadTitleTurn = z.infer<typeof ThreadTitleTurn>;

/** The longest piece of the thread the title turn reads, and all of it together. */
export const THREAD_TITLE_LINE_MAX = 2000;
export const THREAD_TITLE_READ_MAX = 8000;
/** At most this many of the thread's messages reach the title turn. */
export const THREAD_TITLE_LINES_MAX = 40;

/** One message of the thread as the title turn reads it: whose it is and its words. */
export const ThreadTitleLine = z.object({
  who: z.enum(['person', 'assistant']),
  text: z.string().max(THREAD_TITLE_LINE_MAX),
});
export type ThreadTitleLine = z.infer<typeof ThreadTitleLine>;

/** What a title turn is told (`DispatchContext.threadTitle`): the thread as data, and the title it has now. */
export const ThreadTitleContext = z.object({
  turn: ThreadTitleTurn,
  /** The title the thread has now (a refresh keeps it when it still fits); null when it has none. */
  previous: z.string().max(THREAD_TITLE_MAX).nullable(),
  /** The thread's messages in order: its first message first. */
  lines: z.array(ThreadTitleLine).max(THREAD_TITLE_LINES_MAX),
  /** Messages were left out or shortened to fit. */
  cut: z.boolean(),
});
export type ThreadTitleContext = z.infer<typeof ThreadTitleContext>;

/** `thread_title`'s input: the title, and whether the thread doesn't say yet what it is about. */
export const ThreadTitleInput = z.object({
  title: z.string().trim().min(1).max(200),
  /** The first message doesn't say what it is about yet (“fix this”, only a link or a picture). */
  unclear: z.boolean().optional(),
});
export type ThreadTitleInput = z.infer<typeof ThreadTitleInput>;

/** The one tool a title turn is served. */
export const THREAD_TITLE_TOOL_NAMES = ['thread_title'] as const;

/** `chats.renameThread`'s and `channels.renameThread`'s body: the new name, or null for Whombat's title again. */
export const RenameThreadBody = z.object({
  title: z.string().trim().min(1).max(THREAD_TITLE_MAX).nullable(),
});
export type RenameThreadBody = z.infer<typeof RenameThreadBody>;

/**
 * How a new title came out (`chats.retitleThread`): `new` a better title, `same` the title still fits, `failed` no
 * title could be made, `later` not ready yet (it shows by itself when it is).
 */
export const RETITLE_OUTCOMES = ['new', 'same', 'failed', 'later'] as const;
export const RetitleOutcome = z.enum(RETITLE_OUTCOMES);
export type RetitleOutcome = z.infer<typeof RetitleOutcome>;

/**
 * A title as a row shows it: one line, its words only. Markdown marks, quotes around it, a label before it (“Title:”)
 * and a full stop at its end go, spaces close up, and a title too long is cut at a word with “…”. Empty when nothing is
 * left.
 */
export function cleanThreadTitle(raw: string): string {
  const line =
    raw
      .split('\n')
      .map((l) => l.trim())
      .find((l) => l.length > 0) ?? '';
  let text = line
    .replace(/^\s*(?:[#>]+\s*|[-*+]\s+)*/, '')
    .replace(/[*`]/g, '')
    .replace(/(?<![\p{L}\p{N}])_+|_+(?![\p{L}\p{N}])/gu, '')
    .replace(/^(?:title|titel)\s*:\s*/i, '')
    .replace(/\s+/g, ' ')
    .trim();
  // Quotes around the whole title, as a model sometimes adds them.
  for (;;) {
    const unquoted = text.replace(/^(["'“”‘’«»„])(.*)(["'“”‘’«»])$/u, '$2').trim();
    if (unquoted === text) break;
    text = unquoted;
  }
  text = text.replace(/[.。]+$/u, '').trim();
  const chars = [...text];
  if (chars.length <= THREAD_TITLE_MAX) return text;
  const cut = chars.slice(0, THREAD_TITLE_MAX - 1).join('');
  const space = cut.lastIndexOf(' ');
  return `${(space > THREAD_TITLE_MAX / 2 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

/** A thread's name in a list or at its head: its title when it has one, else its first line (`firstLine`). */
export function threadName(thread: { title?: ThreadTitle | null }, firstLine: string): string {
  return thread.title?.text || firstLine;
}
