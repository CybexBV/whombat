/**
 * A thread's title (Whombat thread-titles.md, session minor 134): the words of its menu (Rename, Refresh title), what a
 * new title came out as, and what a rename or a new title does to a cached threads list. Pure; web and phone share it.
 */
import type { ChannelThread, ChatThread, RetitleOutcome, ThreadTitle } from '@whombat/core';
import { interpolate } from '@whombat/core/i18n';
import { clientTree } from '../i18n/catalog';
import { CHAT_AREA_WORDS } from '../i18n/messages/chatWork/chat';

/** The words of a thread's title and its row's menu, in a locale (English when none). */
export function threadTitleWords(locale?: string | null) {
  const w = clientTree(locale, CHAT_AREA_WORDS).title;
  return {
    /** “{title}: actions”: a row's menu and toolbar, for screen readers. */
    actions: (title: string) => interpolate(w.actions, { title }),
    /** The row's ⋯ button. */
    more: w.more,
    rename: w.rename,
    /** The name field's label. */
    renameLabel: w.renameLabel,
    /** Under the name field: empty gives the assistant's title again. */
    renameHint: (assistant: string) => interpolate(w.renameHint, { assistant }),
    save: w.save,
    cancel: w.cancel,
    refresh: w.refresh,
    /** While a new title is being made. */
    refreshing: w.refreshing,
    stillFits: w.stillFits,
    couldntRefresh: w.couldntRefresh,
    couldntRename: w.couldntRename,
    openInNewTab: w.openInNewTab,
    copyLink: w.copyLink,
    linkCopied: w.linkCopied,
  };
}

/** The title words, in English. */
export const THREAD_TITLE_WORDS = threadTitleWords();

/**
 * What the person is told once a new title came out (`chats.retitleThread`): nothing for a new title (the row shows it)
 * or one still on its way, “The title still fits.” for the same, and a try-again for a failure.
 */
export function retitleToast(outcome: RetitleOutcome, locale?: string | null): string | null {
  const w = threadTitleWords(locale);
  if (outcome === 'same') return w.stillFits;
  if (outcome === 'failed') return w.couldntRefresh;
  return null;
}

/** A person's own name for a thread from what they typed: trimmed; empty gives Whombat's title again (null). */
export function renameInput(typed: string): string | null {
  const text = typed.replace(/\s+/g, ' ').trim();
  return text ? text : null;
}

/** A list row with its title changed, or the same row when nothing changed. */
export function withThreadTitle<T extends ChatThread | ChannelThread>(row: T, title: ThreadTitle | null): T {
  const now = row.title ?? null;
  if (now?.text === title?.text && now?.by === title?.by) return row;
  if (title) return { ...row, title };
  const { title: _old, ...rest } = row;
  return rest as T;
}
