/**
 * An answer to the assistant's question from the Inbox (`messages.send` with `question`, docs/decisions/inbox.md): it is
 * posted only while that question still waits where it was asked, as the Inbox lists it: nobody answered there since and
 * the assistant asked nothing newer there, its thread isn't settled, its chat isn't archived and it isn't older than the
 * Inbox keeps questions. Checked in the commit that posts the answer, so a button drawn before never answers a newer
 * question, and never reopens a thread or a chat the person put away (an answer there would).
 */
import { and, eq, gt, isNull, or, sql } from 'drizzle-orm';
import { threadedByKey } from '../chats/rooms';
import type { ApplyContext } from '../commit/types';
import { messages } from '../db/schema/index';
import { tServer } from '../i18n/catalog';
import { burrowLocale } from '../i18n/locale';
import { conflict } from '../lib/errors';
import type { ConversationRow } from '../read/conversations';
import { loadMessageRow } from '../read/messages';

/** How long an unanswered question stays in the Inbox at all: a month, the last three weeks of it in Later. */
export const QUESTION_LEAVES_AFTER_MS = 30 * 24 * 3600_000;

export async function assertQuestionWaits(
  ctx: ApplyContext,
  conversation: Pick<ConversationRow, 'id' | 'kind' | 'taskKey' | 'chatArchivedAt'>,
  answer: { questionId: string; threadRootId: string | null; clientId: string | null },
): Promise<void> {
  const { tx } = ctx;
  // A retry of an answer that went through is that answer, whatever came after it.
  if (answer.clientId) {
    const [sent] = await tx
      .select({ id: messages.id })
      .from(messages)
      .where(
        and(
          eq(messages.conversationId, conversation.id),
          eq(messages.authorId, ctx.actor.id),
          eq(messages.clientId, answer.clientId),
        ),
      )
      .limit(1);
    if (sent) return;
  }
  const refuse = async () => conflict(tServer(await burrowLocale(ctx.services), 'home.question.changed'));
  const question = await loadMessageRow(tx, answer.questionId);
  if (
    !question ||
    question.conversationId !== conversation.id ||
    question.deletedAt ||
    !question.asks ||
    question.outsidersRun ||
    question.provenance ||
    conversation.chatArchivedAt ||
    ctx.now.getTime() - question.createdAt.getTime() > QUESTION_LEAVES_AFTER_MS
  )
    throw await refuse();
  // In Chat, Feedback or a project chat a question waits in its own thread; a task chat holds one question at a time.
  const threaded = threadedByKey(conversation);
  const root = question.threadRootId ?? question.id;
  if (threaded && answer.threadRootId !== root) throw await refuse();
  if (threaded) {
    const rootRow = root === question.id ? question : await loadMessageRow(tx, root);
    if (rootRow?.settledAt) throw await refuse();
  }
  const [after] = await tx
    .select({ id: messages.id })
    .from(messages)
    .where(
      and(
        eq(messages.conversationId, conversation.id),
        gt(messages.ord, question.ord),
        isNull(messages.deletedAt),
        threaded ? sql`coalesce(${messages.threadRootId}, ${messages.id}) = ${root}` : undefined,
        or(
          eq(messages.authorId, ctx.actor.id),
          and(eq(messages.authorId, question.authorId), eq(messages.asks, true)),
        ),
      ),
    )
    .limit(1);
  if (after) throw await refuse();
}
