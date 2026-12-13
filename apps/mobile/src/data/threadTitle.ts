/**
 * A thread's title on the phone (Whombat thread-titles.md): Rename and Refresh title at the top of a thread row's menu
 * (Chat's list, Feedback's, a channel's, Settled), with the system's symbols on iPhone, and what a rename sends. The
 * words are the shared `threadTitleWords`; the prompt and the requests are `screens/threadTitle.tsx`'s. Pure (no React
 * Native imports) so it is unit-tested in Node.
 */
import { renameInput, threadTitleWords } from '@whombat/client';
import { THREAD_TITLE_MAX, type ThreadTitle } from '@whombat/core';
import type { NativeMenuItem } from './nativeMenu';

/** The ids of a thread row's title actions: its menu's and its screen reader actions. */
export type ThreadTitleActionId = 'rename' | 'retitle';

/** Each title action's SF Symbol. */
export const TITLE_SYMBOLS: Record<ThreadTitleActionId, string> = {
  rename: 'pencil',
  retitle: 'arrow.clockwise',
};

/** Rename, then Refresh title, as a row's menu or a screen reader offers them. */
export function threadTitleActions(locale?: string): { id: ThreadTitleActionId; title: string }[] {
  const w = threadTitleWords(locale);
  return [
    { id: 'rename', title: w.rename },
    { id: 'retitle', title: w.refresh },
  ];
}

/** The same two as a menu's group, with their symbols. */
export function threadTitleMenuItems(locale?: string): NativeMenuItem[] {
  return threadTitleActions(locale).map((a) => ({ id: a.id, title: a.title, icon: TITLE_SYMBOLS[a.id] }));
}

export function isThreadTitleAction(id: string): id is ThreadTitleActionId {
  return id === 'rename' || id === 'retitle';
}

/** What the rename prompt starts from: the thread's title as it is, and whether a person gave it. */
export interface RenameCurrent {
  /** The title's words; empty when the thread is still called by its first line. */
  text: string;
  renamed: boolean;
}

export function renameCurrent(title: ThreadTitle | null | undefined): RenameCurrent {
  return { text: title?.text ?? '', renamed: title?.by === 'person' };
}

/**
 * What saving the rename prompt sends: the typed name (trimmed, spaces closed up, at most the longest a title may be),
 * or null for Whombat's title again when the field was emptied of a person's own name. Null when nothing changes: the
 * same name, or an empty field on a thread nobody renamed.
 */
export function renameChange(typed: string, current: RenameCurrent): { title: string | null } | null {
  const named = renameInput(typed);
  if (named === null) return current.renamed ? { title: null } : null;
  // iOS's prompt has no length limit of its own.
  const title = [...named].slice(0, THREAD_TITLE_MAX).join('').trimEnd();
  return title === current.text ? null : { title };
}
