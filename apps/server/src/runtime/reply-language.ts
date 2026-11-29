/**
 * The language a turn answers the person in (docs/decisions/dusty-replies.md): on a turn they started by writing, the
 * language of what they wrote; when that is too short or mixed to tell, or they started it with a yes or no on a card,
 * the language of their earlier messages in the thread; else their language setting. “More detail” goes on in the
 * language of the reply it opens. Every other turn (the agent's own, Whombat's, a council's or a delegation's) keeps
 * the setting.
 */
import type { DispatchTrigger } from '@whombat/core';
import { type Language, messageLanguage, replyLanguageFor } from '@whombat/core/i18n';
import { and, desc, eq, isNull, lt, or } from 'drizzle-orm';
import { threadedRoom } from '../chats/rooms';
import type { Db, Tx } from '../db/client';
import { messages } from '../db/schema/index';
import { loadConversationRow } from '../read/conversations';
import { loadMessageRow } from '../read/messages';
import type { DispatchRow } from './context';
import { dispatchPerson } from './person';

/** Turns the person started by writing (or asking again, “Try again”): their message says the language. */
const THEIR_WORDS: ReadonlySet<DispatchTrigger> = new Set(['dm', 'mention', 'retry']);
/** A yes or no on a card in a thread they wrote in: their earlier words there say the language. */
const TAPPED: ReadonlySet<DispatchTrigger> = new Set(['approval_granted', 'approval_declined']);
/** “More detail” on a reply: the reply it opens says the language. */
const EXPAND: DispatchTrigger = 'expand';
/** How many of their earlier messages are read, newest first. */
const EARLIER_MAX = 6;

type Said = { authorId: string; text: string };

/** Whether the turn's language comes from the person's or the agent's words at all; else the setting decides. */
function readsWords(trigger: DispatchTrigger): boolean {
  return THEIR_WORDS.has(trigger) || TAPPED.has(trigger) || trigger === EXPAND;
}

/** The language from what is known of the turn: its trigger, the person, their message, their earlier ones. */
export function turnReplyLanguage(input: {
  trigger: DispatchTrigger;
  personId: string | null;
  /** The turn's message: the person's, the card they answered, or the reply “More detail” opens. */
  message: Said | null;
  /** Messages before the trigger, newest first; only the person's count. */
  earlier: readonly Said[];
  setting: Language;
}): Language {
  const { personId, setting, trigger } = input;
  if (!personId || !readsWords(trigger)) return setting;
  if (trigger === EXPAND) return (input.message ? messageLanguage(input.message.text) : null) ?? setting;
  const theirs = input.message?.authorId === personId ? input.message.text : null;
  if (theirs === null && !TAPPED.has(trigger)) return setting;
  const earlier = input.earlier
    .filter((m) => m.authorId === personId)
    .slice(0, EARLIER_MAX)
    .map((m) => m.text);
  return replyLanguageFor({ message: theirs, earlier, setting });
}

/**
 * The language of a dispatch's turn, read from the database: its trigger message as posted and the person's earlier
 * messages in its thread (or at the top of a flat conversation). `setting` is the turn's language setting; `personId`
 * the person it is for, when the caller has them (else read here).
 */
export async function dispatchReplyLanguage(
  db: Db | Tx,
  row: Pick<
    DispatchRow,
    'burrowId' | 'onBehalfOfAccountId' | 'trigger' | 'messageId' | 'conversationId' | 'threadRootId'
  >,
  setting: Language,
  personId?: string | null,
): Promise<Language> {
  if (!readsWords(row.trigger)) return setting;
  const person = personId === undefined ? ((await dispatchPerson(db, row))?.id ?? null) : personId;
  if (!person) return setting;
  const message = row.messageId ? await loadMessageRow(db, row.messageId) : undefined;
  const said = message ? { authorId: message.authorId, text: message.text } : null;
  const known = { trigger: row.trigger, personId: person, message: said, setting };
  // Their message says it, or nothing they wrote earlier would count: no need to read the thread.
  const theirs = said?.authorId === person ? said.text : null;
  if (
    row.trigger === EXPAND ||
    (theirs !== null && messageLanguage(theirs)) ||
    (theirs === null && !TAPPED.has(row.trigger))
  )
    return turnReplyLanguage({ ...known, earlier: [] });
  // In the person's Chat and Feedback every top-level message starts a thread of its own: the messages around a turn
  // at the top belong to other threads and say nothing about this one.
  if (!row.threadRootId) {
    const conversation = await loadConversationRow(db, row.conversationId);
    if (!conversation || threadedRoom(conversation)) return turnReplyLanguage({ ...known, earlier: [] });
  }
  const place = row.threadRootId
    ? or(eq(messages.threadRootId, row.threadRootId), eq(messages.id, row.threadRootId))
    : isNull(messages.threadRootId);
  const earlier = await db
    .select({ authorId: messages.authorId, text: messages.text })
    .from(messages)
    .where(
      and(
        eq(messages.conversationId, row.conversationId),
        eq(messages.authorId, person),
        isNull(messages.deletedAt),
        place,
        ...(message ? [lt(messages.ord, message.ord)] : []),
      ),
    )
    .orderBy(desc(messages.ord))
    .limit(EARLIER_MAX);
  return turnReplyLanguage({ ...known, earlier });
}
