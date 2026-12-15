/**
 * A thread in pages (contracts 0.55, CT-299; MX-09): the thread opens with its newest `THREAD_PAGE_SIZE` replies, and
 * “Load earlier replies” under the root asks for the page before the oldest one shown (`more.before`), as often as
 * there are more.
 * Pure: the screen keeps the newest page and the earlier ones as separate cached queries (realtime keeps each current);
 * `threadMessages` puts them together. A message whose card moved down the thread links to it (`movedCardLinks`).
 */
import { earlierCardLine, movedCardLink } from '@whombat/client';
import type { Message, MessagePage, ThreadView } from '@whombat/core';
import { mobileTranslator } from '../i18n/translate';

/** Replies per page: the newest ones open the thread. */
export const THREAD_PAGE_SIZE = 50;

export function loadEarlierReplies(locale?: string): string {
  return mobileTranslator(locale).t('data.threadPages.loadEarlier');
}

/** `messages.thread`'s query: the newest page, or the page before `before`. */
export function threadQuery(before?: string): { limit: number; before?: string } {
  return before ? { before, limit: THREAD_PAGE_SIZE } : { limit: THREAD_PAGE_SIZE };
}

/**
 * The thread as one list (root, then replies oldest first, each once) and where earlier replies start (null: none
 * before these). `earlier` are the pages loaded by “Load earlier replies”, in the order they were loaded (each one
 * further back); one still loading (undefined) ends what is known.
 */
export function threadMessages(
  newest: ThreadView | undefined,
  earlier: readonly (ThreadView | undefined)[],
  options: { failed?: boolean } = {},
): { messages: Message[]; more: { before: string } | null } {
  if (!newest) return { messages: [], more: null };
  const pages: ThreadView[] = [newest];
  for (const page of earlier) {
    if (!page) break;
    pages.push(page);
  }
  const seen = new Set<string>([newest.root.id]);
  const replies: Message[] = [];
  // A reply that arrives live lands in every cached page: keep it once, and order by time.
  for (const page of [...pages].reverse())
    for (const r of page.replies) {
      if (seen.has(r.id)) continue;
      seen.add(r.id);
      replies.push(r);
    }
  replies.sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0));
  const oldest = pages.at(-1);
  // While an earlier page is still loading, nothing more is offered; if an earlier page failed, keep `more` so retry
  // remains available instead of pretending history ended.
  const loading = earlier.length > pages.length - 1 && !options.failed;
  return { messages: [newest.root, ...replies], more: loading ? null : (oldest?.more ?? null) };
}

/**
 * What a thread shows while its replies load: its root as the room already has it (in a `messages.list` page), no
 * replies yet. The room's row is the same message, so a thread opens on its question instead of grey rows; nothing is
 * offered before the answer says there is more. Undefined when no room page has it.
 */
export function threadPlaceholder(
  lists: readonly ({ pages: readonly MessagePage[] } | undefined)[],
  rootId: string,
): ThreadView | undefined {
  for (const list of lists)
    for (const page of list?.pages ?? []) {
      const root = page.messages.find((m) => m.id === rootId);
      if (root)
        return { root, replies: [], conversationId: root.conversationId, where: '', topic: null, more: null };
    }
  return undefined;
}

/** The quiet link under a message whose card moved on: its words, and the message that holds the card now. */
export interface MovedCardLink {
  label: string;
  targetId: string;
  /** Its card as it was, folded: the line naming it within the thread (a council by its title when there are two). */
  earlierLine?: string | null;
}

const NO_LINKS: ReadonlyMap<string, MovedCardLink> = new Map();

/**
 * The links under a thread's messages whose council or Tasks card moved to its end with its news (Whombat
 * card-moves.md CM-07), by message id: “Tick what you want” above points at the card there. `messages` is the thread
 * as loaded; a card not in it gets no link.
 */
export function movedCardLinks(
  messages: readonly Message[],
  locale?: string,
): ReadonlyMap<string, MovedCardLink> {
  let links: Map<string, MovedCardLink> | null = null;
  for (const m of messages) {
    const link = m.movedCard ? movedCardLink(m, messages, locale) : null;
    if (!link) continue;
    links ??= new Map();
    links.set(m.id, m.earlierCard ? { ...link, earlierLine: earlierCardLine(m, messages, locale) } : link);
  }
  return links ?? NO_LINKS;
}

/**
 * The links again with what didn't change kept as the same objects (the map itself too when nothing did): a new message
 * doesn't give every row a new link, which would draw each row again.
 */
export function keepSameLinks(
  previous: ReadonlyMap<string, MovedCardLink>,
  next: ReadonlyMap<string, MovedCardLink>,
): ReadonlyMap<string, MovedCardLink> {
  const same = (a: MovedCardLink | undefined, b: MovedCardLink) =>
    !!a &&
    a.label === b.label &&
    a.targetId === b.targetId &&
    (a.earlierLine ?? null) === (b.earlierLine ?? null);
  let changed = previous.size !== next.size;
  const kept = new Map<string, MovedCardLink>();
  for (const [id, link] of next) {
    const before = previous.get(id);
    if (same(before, link)) kept.set(id, before as MovedCardLink);
    else {
      changed = true;
      kept.set(id, link);
    }
  }
  return changed ? kept : previous;
}

/** A thread's earlier pages (`useQueries`' `combine`) as one value that changes only when a page does (MX-09). */
export function earlierPagesOf(
  results: readonly {
    data?: ThreadView;
    isPending: boolean;
    isFetching: boolean;
    isError: boolean;
    refetch: () => Promise<unknown>;
  }[],
) {
  const failedQueries = results.filter((r) => r.isError && !r.data);
  return {
    pages: results.map((r) => r.data),
    loading: results.some((r) => r.isPending || (r.isFetching && !r.data)),
    failed: failedQueries.length > 0,
    retry: () => {
      for (const q of failedQueries) void q.refetch();
    },
  };
}
