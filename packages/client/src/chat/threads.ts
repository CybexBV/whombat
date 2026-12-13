/**
 * A room's threads (Whombat chat-channel.md CHT-02, CHT-07; contracts 0.93.0 `ChatThread`, `chats.threads`; app
 * chat-channel.md AP-2405…AP-2409): the Threads list's rows, what a new message does to a cached list, and the line
 * under a thread's first message while the assistant works on it. Pure; web and phone share it.
 */
import {
  CHAT_THREAD_TEXT_MAX,
  type ChannelThread,
  type ChatRoom,
  type ChatSubject,
  type ChatThread,
  cardTitle,
  chatThreadHref,
  formatReplies,
  type Message,
  type ThreadSettle,
} from '@whombat/core';
import { doneWhen } from '../home/time';
import { lastReplyLabel } from '../threads';
import { lastOfMessage } from './inbox';

/** A row of the Threads list (AP-2407). */
export interface ThreadRow {
  rootId: string;
  room: ChatRoom;
  /** `/chat?thread=<root>`. */
  href: string;
  authorId: string;
  /** What the thread is called: its title, else its first message's first line, plain. */
  text: string;
  subject: ChatSubject | null;
  /** “4 replies”, or null before the first. */
  replies: string | null;
  /** “Last reply 2 min ago” after replies; else when it was asked (“09:41”, “Fri”, “3 Oct”). */
  when: string;
  /** The assistant works on it now (“Neo is looking into it”). */
  working: boolean;
  /** Something in it waits for the person (contracts 3.8; chat-settle.md AP-6153). */
  waiting: boolean;
  /** Settled, and how (AP-6153); null while open. */
  settled: ThreadSettle | null;
}

/** The first non-empty line of a message, Markdown marks dropped: what a thread is called in a list. */
export function threadTitle(text: string): string {
  const line =
    text
      .split('\n')
      .map((l) =>
        l
          .replace(/^[#>*\-\s]+/, '')
          .replace(/[*_`]/g, '')
          .trim(),
      )
      .find((l) => l.length > 0) ?? '';
  return line;
}

/**
 * What a thread is called from its first message, as the server's `chats.threads` says it: its words, else how many files
 * it has, else what its card is called (a guide's “Your email”), so a thread that starts with a card has a real title.
 */
export function rootText(m: Pick<Message, 'text' | 'attachments' | 'card'>): string {
  const text = m.text.slice(0, CHAT_THREAD_TEXT_MAX);
  if (text.trim()) return text;
  const files = m.attachments?.length ?? 0;
  if (files) return files === 1 ? 'A file' : `${files} files`;
  return m.card ? cardTitle(m.card).slice(0, CHAT_THREAD_TEXT_MAX) : '';
}

/** The title of an open thread's head: its first message's first line, or what `rootText` calls it. */
export function rootTitle(m: Pick<Message, 'text' | 'attachments' | 'card'>): string {
  return threadTitle(m.text) || threadTitle(rootText(m));
}

/** The Threads list's rows, newest activity first as the server sends them (CHT-07). */
export function threadRows(
  threads: readonly ChatThread[],
  now: Date | number,
  timeZone: string,
): ThreadRow[] {
  return threads.map((t) => ({
    rootId: t.rootId,
    room: t.room,
    href: chatThreadHref(t.room, t.rootId),
    authorId: t.authorId,
    text: t.title?.text || threadTitle(t.text),
    subject: t.subject ?? null,
    replies: t.replyCount > 0 ? formatReplies(t.replyCount) : null,
    when: t.replyCount > 0 ? lastReplyLabel(t.lastAt, now, timeZone) : doneWhen(t.createdAt, now, timeZone),
    working: t.working,
    waiting: !!t.waiting,
    settled: t.settled ?? null,
  }));
}

/** A thread from its first message (a new top-level message, `chats.start`'s answer). */
export function threadOfMessage(m: Message, room: ChatRoom): ChatThread {
  return {
    conversationId: m.conversationId,
    room,
    rootId: m.id,
    authorId: m.authorId,
    text: rootText(m),
    subject: m.subject ?? null,
    createdAt: m.createdAt,
    replyCount: m.replyCount,
    lastAt: m.lastReplyAt ?? m.createdAt,
    working: false,
    settled: m.settled ?? null,
  };
}

/** A channel's thread from its first message (a new top-level message there): a Chat thread without its room. */
export function channelThreadOfMessage(m: Message): ChannelThread {
  const { room: _room, ...thread } = threadOfMessage(m, 'chat');
  return thread;
}

/**
 * A row of any threads list: a Chat or Feedback thread (`ChatThread`) or a channel's (`ChannelThread`), which is the
 * same without its room. The list helpers below work on both.
 */
export type ListedThread = ChannelThread;

/** Which threads a cached list holds besides its room: when asked by subject, only those about it; open or settled. */
export interface ThreadListFilter {
  subjectKind?: string | null;
  subjectId?: string | null;
  /** `chats.threads`' `state` (contracts 3.8, CHS-10): only open threads, or only settled ones; absent: all. */
  state?: 'open' | 'settled' | null;
}

/** Which threads a cached list of a room holds: its room and, when asked by subject, only those about it. */
export interface ThreadListScope extends ThreadListFilter {
  room: ChatRoom;
}

function about(scope: ThreadListFilter, subject: ChatSubject | null | undefined): boolean {
  if (!scope.subjectKind && !scope.subjectId) return true;
  return (
    !!subject &&
    (!scope.subjectKind || subject.kind === scope.subjectKind) &&
    (!scope.subjectId || subject.id === scope.subjectId)
  );
}

export interface ThreadMessagePatch {
  /** Trust the new title, or change it only if the row still has this previous title. */
  title?: boolean | string;
  /** An edit can change the preview of a thread the list already shows. */
  previewOnly?: boolean;
}

/**
 * A list's pages with a message in them (AP-2408), newest first: a new top-level message of the list's room (and
 * subject) starts a thread at the top; a reply moves its thread to the top with one more reply and its time (an agent's
 * reply ends “is looking into it”); a root edited in place keeps its spot with its new words. A duplicate reply changes
 * nothing. `null` asks for a fresh list when the thread isn't loaded, a count reveals a reply with the same time,
 * or an edit may change which reply is shown. `room` is the message's conversation's room, or null when unknown:
 * then only a thread already listed moves.
 * A list of settled threads (`state: settled`) takes no new thread and keeps its rows: a reply opens its thread again,
 * which the server says with `chat.settled` (chat-settle.md CHS-04). A settled root that isn't listed stays out.
 * A root the list hasn't loaded goes where its last activity puts it: a new question at the top, an older one changed
 * (a reaction, an edit, a pin) among the loaded rows, or past them only when the list is `complete` (no older page).
 */
export function threadPagesWithMessage(
  pages: readonly (readonly ChatThread[])[],
  m: Message,
  scope: ThreadListScope,
  room: ChatRoom | null,
  agent: (principalId: string) => boolean = () => false,
  complete = false,
  patch: ThreadMessagePatch = {},
): ChatThread[][] | null {
  return pagesWithMessage(
    pages,
    m,
    scope,
    room !== null && room === scope.room,
    () => threadOfMessage(m, room as ChatRoom),
    agent,
    complete,
    patch,
  );
}

/**
 * A channel's threads list with a message in it, as `threadPagesWithMessage` does for a room: `channelId` is the
 * list's channel, so a message of another conversation only moves a thread already listed (none is).
 */
export function channelThreadPagesWithMessage(
  pages: readonly (readonly ChannelThread[])[],
  m: Message,
  channelId: string,
  filter: ThreadListFilter,
  agent: (principalId: string) => boolean = () => false,
  complete = false,
  patch: ThreadMessagePatch = {},
): ChannelThread[][] | null {
  return pagesWithMessage(
    pages,
    m,
    filter,
    m.conversationId === channelId,
    () => channelThreadOfMessage(m),
    agent,
    complete,
    patch,
  );
}

/** `threadPagesWithMessage` for any list: `belongs` says the message's conversation is the list's, `make` its row. */
function pagesWithMessage<T extends ListedThread>(
  pages: readonly (readonly T[])[],
  m: Message,
  scope: ThreadListFilter,
  belongs: boolean,
  make: () => T,
  agent: (principalId: string) => boolean,
  complete: boolean,
  { title = true, previewOnly = false }: ThreadMessagePatch,
): T[][] | null {
  const rootId = m.threadRootId ?? m.id;
  let found: T | undefined;
  for (const page of pages) {
    found = page.find((t) => t.rootId === rootId);
    if (found) break;
  }
  if (!found && previewOnly) return pages as T[][];
  if (!m.threadRootId) {
    if (found) {
      // The reply's timestamp can't distinguish it from one the row already counted.
      if (
        !previewOnly &&
        m.replyCount > found.replyCount &&
        m.lastReplyAt &&
        Date.parse(m.lastReplyAt) <= Date.parse(found.lastAt)
      )
        return null;
      const text = rootText(m);
      if (found.text === text) return pages as T[][];
      // List rows carry no edit time. A command receipt cannot order its title against the one already shown.
      if (title !== true && title !== found.text) return null;
      return pages.map((page) =>
        page.some((t) => t.rootId === rootId)
          ? page.map((t) => (t.rootId === rootId ? { ...t, text } : t))
          : (page as T[]),
      );
    }
    // A settled root isn't a new thread: settling sends its first message again, after it left the open list.
    if (scope.state === 'settled' || m.settled || !belongs || !about(scope, m.subject)) return pages as T[][];
    return placedByActivity(pages, make(), complete);
  }
  // A subject's list only holds threads about it: one it doesn't have is about something else.
  if (!found)
    return scope.state !== 'settled' && belongs && !scope.subjectKind && !scope.subjectId
      ? null
      : (pages as T[][]);
  const at = Date.parse(m.createdAt);
  const newer = at > Date.parse(found.lastAt);
  const shown = found.last;
  if ((m.editedAt || previewOnly) && (newer || !shown || at >= Date.parse(shown.at))) {
    // The preview has no message id. Reread it when the edit could have changed the reply the server chose.
    const last = lastOfMessage(m);
    if (newer || last?.text !== shown?.text || last?.authorId !== shown?.authorId || last?.at !== shown?.at)
      return null;
  }
  if (previewOnly || scope.state === 'settled' || !newer) return pages as T[][];
  // The row's second line follows the newest reply with words or files (chat-inbox.md CIB-03).
  const last = lastOfMessage(m);
  const bumped: T = {
    ...found,
    replyCount: found.replyCount + 1,
    lastAt: m.createdAt,
    working: agent(m.authorId) ? false : found.working,
    ...(last ? { last } : {}),
  };
  const next = threadPagesWithout(pages, found.rootId) as T[][];
  next[0] = [bumped, ...(next[0] ?? [])];
  return next;
}

/**
 * The pages with a thread put before the first loaded row with no newer activity (newest first, so a new question goes
 * first); past the last loaded row only when nothing is older or nothing is loaded. Unchanged pages keep their arrays.
 */
export function placedByActivity<T extends ListedThread>(
  pages: readonly (readonly T[])[],
  t: T,
  complete: boolean,
): T[][] {
  const at = Date.parse(t.lastAt);
  for (let i = 0; i < pages.length; i++) {
    const page = pages[i] as readonly T[];
    const j = page.findIndex((x) => Date.parse(x.lastAt) <= at);
    if (j < 0) continue;
    const next = [...pages] as T[][];
    next[i] = [...page.slice(0, j), t, ...page.slice(j)];
    return next;
  }
  const loaded = pages.some((p) => p.length > 0);
  if (loaded && !complete) return pages as T[][];
  const next = pages.length ? ([...pages] as T[][]) : [[]];
  const last = next.length - 1;
  next[last] = [...(next[last] ?? []), t];
  return next;
}

/** A list's pages without a thread whose first message is gone (`message.deleted` of a root). */
export function threadPagesWithout<T extends ListedThread>(
  pages: readonly (readonly T[])[],
  rootId: string,
): T[][] | null {
  let next: T[][] | null = null;
  for (let i = 0; i < pages.length; i++) {
    const page = pages[i] as readonly T[];
    if (!page.some((t) => t.rootId === rootId)) continue;
    // Unchanged pages keep their arrays so the query cache can skip comparing their rows.
    next ??= [...pages] as T[][];
    next[i] = page.filter((t) => t.rootId !== rootId);
  }
  return next;
}
