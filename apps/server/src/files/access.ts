/**
 * Who may read an attachment's bytes, decided on every request (docs/decisions/bp-attachments.md BP-A05,
 * BP-A08):
 * - the person or the agent: any file on a message of the burrow, or saved straight into one of its conversations' Files
 *   (no message, files-space.md FS-01) — every conversation is the person's — or its uploader while it is not sent yet;
 * - a person's photo (no conversation, no message; docs/decisions/person-avatars.md PVA-06): anyone in its burrow while it
 *   is the photo of someone there (a replaced or removed photo's row is deleted at once);
 * - a repository's icon (no conversation, no message; docs/decisions/chat-inbox.md): anyone in its burrow while it is
 *   the icon kept for one of the burrow's repositories, a private repository's too, as nobody outside the burrow reads it;
 * - an agent in a dispatch: attachments on the messages the dispatch shows it — the trigger, the window of
 *   recent top-level messages and the thread — of its own conversation. Answer-mode
 *   (search) dispatches get none: their answer goes to someone else. A website visitor's screenshots (a Whombat
 *   Feedback report's root message) only reach the report's assessment and an approved handoff (FB-F3-12). An
 *   outsiders' turn is shown only its request and its thread, never the room's window (its room is usually the
 *   person's Chat or Feedback room); one of an automation run (incoming mail, a tracker report) only the files the
 *   server handed over from what started its run (`outsidersFileIds`), never one the person or anyone else added to
 *   its thread. Besides those, the files in its conversation's Files (FS-08; `dispatchFileRows`), not in an
 *   assessment, a search answer or an outsiders' turn: they are the person's files.
 * - a member the owner invited (docs/decisions/members-channels.md): only files on messages of channels they see
 *   (`channels/access.ts`), their own uploads for such a channel not sent yet, and people's photos. Never a file of the owner's rooms,
 *   their Files or a repository's icon.
 * - a Finance file (docs/decisions/finance.md): one on a Finance answer or card, or one that was and kept the mark when
 *   its message went (`attachments.finance`). It holds what the owner's books showed, so only the owner reads it, and
 *   of the turns only one with Finance in view, on a message in its own place (its thread, or the top of its room)
 *   that it is shown; one with no message has no such place. It is in no agent's Files (`inFiles`).
 * Everything else is “not found”, so nobody can probe for ids.
 */
import type { AttachmentRef } from '@whombat/core';
import { and, desc, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import { stepTurnFileIds } from '../automations/handed-files';
import { memberSeesChannel } from '../channels/access';
import { readsRoomWindow } from '../chats/rooms';
import type { Db } from '../db/client';
import { attachments, events, feedbackReports, messages, principals, repoIcons } from '../db/schema/index';
import { loadConversationRow } from '../read/conversations';
import { afterClear } from '../read/messages';
import { financeFile, financeMessage } from '../runtime/finance-mark';
import { financeShownTo } from '../runtime/finance-view';
import { dispatchPerson, outsidersTurn } from '../runtime/person';
import { isBurrowAvatar } from './avatars';
import type { AttachmentRow } from './service';
import { fileRow } from './space';

type DispatchLike = {
  id: string;
  agentId: string;
  burrowId: string;
  conversationId: string;
  messageId: string | null;
  threadRootId: string | null;
  search: unknown;
  trigger?: string;
  /** The person the turn is for; null: an outsiders' turn (`runtime/person.ts`). */
  onBehalfOfAccountId: string | null;
};

/** The attachment if `viewerId` may read it now, else null (answer 404). */
export async function readableAttachment(
  db: Db,
  burrowId: string,
  viewerId: string,
  attachmentId: string,
): Promise<AttachmentRow | null> {
  const [row] = await db.select().from(attachments).where(eq(attachments.id, attachmentId));
  if (!row || row.burrowId !== burrowId || row.state !== 'ready') return null;
  if (await isMember(db, viewerId)) return (await memberReadable(db, burrowId, viewerId, row)) ? row : null;
  // A Finance file is the owner's alone, on its message or not.
  if (row.finance) return (await personInBurrow(db, burrowId, viewerId)) ? row : null;
  if (row.conversationId === null && !row.messageId)
    return (await viewerInBurrow(db, burrowId, viewerId)) &&
      ((await isBurrowAvatar(db, burrowId, row.id)) || (await isRepoIcon(db, burrowId, row.id)))
      ? row
      : null;
  // Saved straight into Files (files-space.md FS-01): the burrow's, as its conversation is.
  if (!row.messageId && row.filedAt && row.conversationId)
    return (await viewerInBurrow(db, burrowId, viewerId)) ? row : null;
  if (!row.messageId) return row.uploadedById === viewerId ? row : null;
  const [message] = await db
    .select({
      conversationId: messages.conversationId,
      burrowId: messages.burrowId,
      finance: onFinanceMessage,
    })
    .from(messages)
    .where(eq(messages.id, row.messageId));
  if (!message || message.burrowId !== burrowId) return null;
  if (message.finance) return (await personInBurrow(db, burrowId, viewerId)) ? row : null;
  return (await viewerInBurrow(db, burrowId, viewerId)) ? row : null;
}

/** SQL: the message is a Finance answer or card (the file's own mark is read before). */
const onFinanceMessage = sql<boolean>`coalesce((${financeMessage}), false)`;

/** Whether the viewer is a member the owner invited (removed ones included: they read nothing). */
async function isMember(db: Db, viewerId: string): Promise<boolean> {
  const [viewer] = await db
    .select({ access: principals.memberAccess })
    .from(principals)
    .where(eq(principals.id, viewerId));
  return !!viewer?.access;
}

/**
 * A member's rules: a file in a channel they see, their own unsent upload for such a channel, or a person's photo.
 */
async function memberReadable(
  db: Db,
  burrowId: string,
  viewerId: string,
  row: AttachmentRow,
): Promise<boolean> {
  const [viewer] = await db
    .select({ burrowId: principals.burrowId, removedAt: principals.memberRemovedAt })
    .from(principals)
    .where(eq(principals.id, viewerId));
  if (!viewer || viewer.burrowId !== burrowId || viewer.removedAt || row.finance) return false;
  if (row.conversationId === null && !row.messageId) return isBurrowAvatar(db, burrowId, row.id);
  if (!row.messageId)
    return (
      !row.filedAt &&
      row.uploadedById === viewerId &&
      row.conversationId !== null &&
      (await liveChannel(db, burrowId, viewerId, row.conversationId))
    );
  const [message] = await db
    .select({ conversationId: messages.conversationId, burrowId: messages.burrowId })
    .from(messages)
    .where(eq(messages.id, row.messageId));
  return (
    !!message &&
    message.burrowId === burrowId &&
    (await liveChannel(db, burrowId, viewerId, message.conversationId))
  );
}

/** A channel of the burrow the member sees now. */
async function liveChannel(
  db: Db,
  burrowId: string,
  viewerId: string,
  conversationId: string,
): Promise<boolean> {
  return memberSeesChannel(db, { id: viewerId, burrowId }, conversationId);
}

/** Whether the attachment is the icon kept for one of the burrow's repositories. */
async function isRepoIcon(db: Db, burrowId: string, attachmentId: string): Promise<boolean> {
  const [hit] = await db
    .select({ one: sql<number>`1` })
    .from(repoIcons)
    .where(and(eq(repoIcons.burrowId, burrowId), eq(repoIcons.attachmentId, attachmentId)))
    .limit(1);
  return Boolean(hit);
}

/** The viewer is the person or the agent of the burrow. */
async function viewerInBurrow(db: Db, burrowId: string, viewerId: string): Promise<boolean> {
  const [viewer] = await db
    .select({ burrowId: principals.burrowId })
    .from(principals)
    .where(eq(principals.id, viewerId));
  return !!viewer && viewer.burrowId === burrowId;
}

/** The viewer is the person of the burrow (members read nothing of the owner's rooms, `memberReadable`). */
async function personInBurrow(db: Db, burrowId: string, viewerId: string): Promise<boolean> {
  const [viewer] = await db
    .select({ burrowId: principals.burrowId, kind: principals.kind })
    .from(principals)
    .where(eq(principals.id, viewerId));
  return !!viewer && viewer.burrowId === burrowId && viewer.kind === 'person';
}

/** Ids of the messages a dispatch shows its agent (see `buildDispatchContext`). */
async function dispatchMessageIds(db: Db, row: DispatchLike, windowSize: number): Promise<string[]> {
  // A feedback assessment (docs/decisions/feedback.md FB-21) uses only the report's own screenshots: the files on
  // its root message, never files posted in its thread or elsewhere in the channel.
  if (row.trigger === 'feedback') return row.threadRootId ? [row.threadRootId] : [];
  const ids = new Set<string>();
  if (row.messageId) ids.add(row.messageId);
  // Share the room-window predicate with dispatch context building so files and context stay aligned.
  const [conversation, person] = await Promise.all([
    loadConversationRow(db, row.conversationId),
    outsidersTurn(row) ? null : dispatchPerson(db, row),
  ]);
  const window =
    conversation && readsRoomWindow(conversation, person, row.trigger)
      ? await db
          .select({ id: messages.id })
          .from(messages)
          .where(
            and(
              eq(messages.conversationId, row.conversationId),
              isNull(messages.threadRootId),
              afterClear(conversation.roomClearedAt),
            ),
          )
          .orderBy(desc(messages.createdAt), desc(messages.ord))
          .limit(windowSize)
      : [];
  for (const m of window) ids.add(m.id);
  if (row.threadRootId) {
    const [root] = await db
      .select({ id: messages.id, threadRootId: messages.threadRootId })
      .from(messages)
      .where(eq(messages.id, row.threadRootId));
    const rootId = root?.threadRootId ?? root?.id;
    if (rootId) {
      const thread = await db
        .select({ id: messages.id })
        .from(messages)
        .where(or(eq(messages.id, rootId), eq(messages.threadRootId, rootId)));
      for (const m of thread) ids.add(m.id);
    }
  }
  return [...ids];
}

/**
 * The report whose screenshots this dispatch may use besides its assessment: the root message of the report an
 * approved development handoff gave this agent (its trigger is the handoff message the signed
 * `feedback.handoff_started` names, for this agent, in that report's thread). Null for every other dispatch.
 */
async function handoffRootId(db: Db, row: DispatchLike): Promise<string | null> {
  if (!row.messageId || !row.threadRootId) return null;
  const [started] = await db
    .select({ payload: events.payload })
    .from(events)
    .where(
      and(
        eq(events.burrowId, row.burrowId),
        eq(events.type, 'feedback.handoff_started'),
        sql`${events.payload}->>'messageId' = ${row.messageId}`,
      ),
    )
    .limit(1);
  const payload = started?.payload as { reportId?: string; handoffAgentId?: string } | undefined;
  if (!payload?.reportId || payload.handoffAgentId !== row.agentId) return null;
  const [report] = await db
    .select({ rootMessageId: feedbackReports.rootMessageId })
    .from(feedbackReports)
    .where(and(eq(feedbackReports.id, payload.reportId), eq(feedbackReports.burrowId, row.burrowId)));
  return report?.rootMessageId === row.threadRootId ? report.rootMessageId : null;
}

/**
 * A Feedback report's screenshots go to its assessment and approved handoff. A person's turn sees none of the
 * attachments on outsiders' posts in its automatic context. A person can explicitly save one to Files.
 */
async function withoutOutsideFiles(db: Db, row: DispatchLike, ids: string[]): Promise<string[]> {
  if (row.trigger === 'feedback' || !ids.length) return ids;
  const roots = await db
    .select({ id: messages.id, outside: messages.outsidersRun })
    .from(messages)
    .where(
      and(
        inArray(messages.id, ids),
        or(
          sql`${messages.card}->>'kind' = 'report'`,
          outsidersTurn(row) ? undefined : eq(messages.outsidersRun, true),
        ),
      ),
    );
  if (!roots.length) return ids;
  const allowed = await handoffRootId(db, row);
  const drop = new Set(roots.filter((r) => r.outside || r.id !== allowed).map((r) => r.id));
  return ids.filter((id) => !drop.has(id));
}

/**
 * The only files an outsiders' turn other than a feedback assessment may be shown and use: those the server
 * handed over from what started the automation run whose step queued it (the email's; none for a tracker report).
 * Any other such turn has none. Null for every other dispatch, which the rules above decide alone.
 */
export async function outsidersFileIds(
  db: Db,
  row: Pick<DispatchLike, 'id' | 'trigger' | 'onBehalfOfAccountId'>,
): Promise<ReadonlySet<string> | null> {
  if (!outsidersTurn(row) || row.trigger === 'feedback') return null;
  return new Set(row.trigger === 'automation' ? await stepTurnFileIds(db, row.id) : []);
}

/**
 * Whether the turn may be shown a Finance answer's files in full now: by default the check without marking the turn
 * (`financeShownTo`; a context being built marks it with what it decided); a read in the middle of a turn passes one
 * that marks it (`financeTurnNow`), so its answer tells the engine.
 */
export type FinanceShown = () => Promise<boolean>;

/** The ready attachments a dispatch's agent may use now, oldest message first. */
export async function dispatchAttachmentRows(
  db: Db,
  row: DispatchLike,
  windowSize: number,
  financeShown: FinanceShown = () => financeShownTo(db, row.id),
): Promise<AttachmentRow[]> {
  if (row.search) return [];
  const only = await outsidersFileIds(db, row);
  if (only?.size === 0) return [];
  const ids = await withoutOutsideFiles(db, row, await dispatchMessageIds(db, row, windowSize));
  if (!ids.length) return [];
  const found = await db
    .select({
      attachment: attachments,
      createdAt: messages.createdAt,
      ord: messages.ord,
      messageId: messages.id,
      threadRootId: messages.threadRootId,
      finance: financeFile,
    })
    .from(attachments)
    .innerJoin(messages, eq(messages.id, attachments.messageId))
    .where(
      and(
        inArray(attachments.messageId, ids),
        eq(attachments.state, 'ready'),
        eq(attachments.burrowId, row.burrowId),
        eq(messages.conversationId, row.conversationId),
        ...(only ? [inArray(attachments.id, [...only])] : []),
      ),
    );
  // A Finance file goes only to a turn that may be shown a Finance answer in full (the same check as its words), on a
  // message in that turn's own place.
  const inPlace = (m: { messageId: string; threadRootId: string | null }) =>
    row.threadRootId ? (m.threadRootId ?? m.messageId) === row.threadRootId : m.threadRootId === null;
  const open = found.some((r) => r.finance && inPlace(r)) && (await financeShown());
  const rows = found.filter((r) => !r.finance || (open && inPlace(r)));
  rows.sort(
    (a, b) =>
      a.createdAt.getTime() - b.createdAt.getTime() ||
      Number(a.ord) - Number(b.ord) ||
      a.attachment.id.localeCompare(b.attachment.id),
  );
  return rows.map((r) => r.attachment);
}

/**
 * Whether a dispatch's agent may use its conversation's Files (files-space.md FS-08): not in a search answer (its answer
 * goes to someone else), a feedback assessment (only the report's own screenshots) or any other outsiders' turn (the
 * Files of the person's Chat or Feedback room are the person's files).
 */
export function dispatchSeesFiles(row: DispatchLike): boolean {
  return !row.search && row.trigger !== 'feedback' && !outsidersTurn(row);
}

/**
 * One attachment a dispatch's agent may read now (the runner fetch, `read_attachment`): a file on the messages it is
 * shown (BP-A09), else a file of its conversation's Files (FS-08). Re-checked on every call. Both callers pass a
 * `financeShown` that marks the turn, so a Finance answer's file makes it a Finance turn as its words do.
 */
export async function dispatchReadableAttachment(
  db: Db,
  row: DispatchLike,
  windowSize: number,
  attachmentId: string,
  financeShown?: FinanceShown,
): Promise<AttachmentRow | null> {
  const shown = (await dispatchAttachmentRows(db, row, windowSize, financeShown)).find(
    (r) => r.id === attachmentId,
  );
  if (shown) return shown;
  if (!dispatchSeesFiles(row)) return null;
  const file = await fileRow(db, attachmentId, true);
  if (
    !file ||
    file.attachment.conversationId !== row.conversationId ||
    file.attachment.burrowId !== row.burrowId
  )
    return null;
  return file.attachment;
}

export function toAttachmentRef(row: AttachmentRow, conversationId: string): AttachmentRef {
  return {
    id: row.id,
    name: row.name,
    contentType: row.contentType,
    size: row.size,
    kind: row.kind,
    sha256: row.sha256 ?? '',
    messageId: row.messageId ?? '',
    conversationId,
    width: row.width ?? null,
    height: row.height ?? null,
  };
}
