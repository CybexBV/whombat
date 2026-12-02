/**
 * The notifications a message makes (docs/decisions/essentials-people.md EP-11…EP-13): per person and conversation
 * level (`all` / `mentions` / `none`), mentions, replies in threads they're in and the agent's updates in a person's
 * own rooms. Run after the message's commit (`postMessage`, and an edit that adds
 * mentions). The rule itself is pure (`message-notify-rules.ts`); this loads what it needs and hands the rows to
 * `notify` (inbox, realtime, push held back in quiet time).
 *
 * The entry point for other streams: `notifyForMessage(services, {burrow, messageId})` after a post, and
 * `notifyForMessage(services, {burrow, messageId, addedMentions})` after an edit (only the people it newly mentions,
 * once each: every message notification carries the dedup key `msg:<messageId>`).
 */
import {
  conversationLabel,
  DEFAULT_NOTIFICATION_PREFERENCES,
  notificationPreferencesOf,
  type Preferences,
  plainMessageText,
  type StoredCard,
} from '@whombat/core';
import { eq, inArray, or } from 'drizzle-orm';
import { channelAudience } from '../channels/access';
import { channelLevelsOf } from '../channels/notify-levels';
import { accounts, approvals, messages, principals } from '../db/schema/index';
import { deskReaderOf } from '../desk/talk-mark';
import { tServer } from '../i18n/catalog';
import { isLookThread } from '../looks/threads';
import { memberCardText, memberReader } from '../members/approval-view';
import { loadConversationRow } from '../read/conversations';
import { loadMessageRow } from '../read/messages';
import type { PrincipalRow } from '../read/principals';
import { toApproval } from '../read/work';
import type { Services } from '../services';
import { linkOfMessage } from './links';
import {
  type MessageNotifyOptions,
  type NotifyRecipient,
  planMessageNotifications,
} from './message-notify-rules';
import { type NotificationDraft, notify } from './notify';
import { threadPushGroup, withoutCodeBlocks } from './push-preview';
import { thePerson } from './the-person';

export type { MessageNotifyOptions } from './message-notify-rules';

export interface NotifyForMessageInput extends MessageNotifyOptions {
  burrow: { id: string; slug: string };
  messageId: string;
  /**
   * A message told again for another reason (a council's card when it needs the person, and when it ended): its own
   * dedup key and time, so it isn't taken for the message's first notice.
   */
  again?: {
    dedupKey: string;
    at: Date;
    /** What the notice says instead of the message's own words (a report updated in place says so). */
    text?: string;
  };
}

/** The dedup key of a message's notifications: one row per person and message, whatever edits follow. */
export function messageDedupKey(messageId: string): string {
  return `msg:${messageId}`;
}

/**
 * Who is in the message's thread: the root's author, every reply's author, and everyone mentioned in it; in a channel
 * only those who wrote in it (a mention once doesn't make every reply theirs).
 */
async function threadPeople(
  services: Services,
  rootId: string,
  opts: { writersOnly?: boolean } = {},
): Promise<Set<string>> {
  const rows = await services.db
    .select({ authorId: messages.authorId, mentions: messages.mentions })
    .from(messages)
    .where(or(eq(messages.id, rootId), eq(messages.threadRootId, rootId)));
  const out = new Set<string>();
  for (const r of rows) {
    out.add(r.authorId);
    if (!opts.writersOnly) for (const m of r.mentions) out.add(m);
  }
  return out;
}

/** `Preferences.notifications.threadReplies` of each person's account. */
async function threadRepliesOf(
  services: Services,
  people: readonly PrincipalRow[],
): Promise<Map<string, boolean>> {
  const ids = people.flatMap((p) => (p.accountId ? [p.accountId] : []));
  const rows = ids.length
    ? await services.db
        .select({ id: accounts.id, preferences: accounts.preferences })
        .from(accounts)
        .where(inArray(accounts.id, ids))
    : [];
  const byAccount = new Map(rows.map((r) => [r.id, prefsOf(r.preferences).threadReplies]));
  return new Map(people.map((p) => [p.id, (p.accountId ? byAccount.get(p.accountId) : undefined) ?? true]));
}

/**
 * Notifies the people a message is for (EP-11). Never throws for a message that is gone (deleted before the hook
 * ran): nothing is sent then.
 */
export async function notifyForMessage(services: Services, input: NotifyForMessageInput): Promise<void> {
  const db = services.db;
  const message = await loadMessageRow(db, input.messageId);
  if (!message || message.burrowId !== input.burrow.id) return;
  const conversation = await loadConversationRow(db, message.conversationId);
  if (!conversation) return;
  const [author] = await db
    .select({ kind: principals.kind, name: principals.name })
    .from(principals)
    .where(eq(principals.id, message.authorId));
  if (!author) return;

  // The one who can read it: the person, at their level for this conversation; agents have no inbox.
  const person = await thePerson(db, conversation.burrowId);
  if (!person) return;
  // A Chat of someone who was on the box before it was one person's is history: nobody hears about it.
  if (conversation.kind === 'dm' && conversation.dmPersonId && conversation.dmPersonId !== person.id) return;
  const [account] = person.accountId
    ? await db
        .select({ preferences: accounts.preferences })
        .from(accounts)
        .where(eq(accounts.id, person.accountId))
    : [];

  const rootId = message.threadRootId;
  // A look's thread never pushes or lands in the inbox: the look itself tells the person (look-research.md LR-04).
  if (author.kind === 'agent' && rootId && (await isLookThread(db, rootId))) return;
  const channel = conversation.kind === 'channel';
  const inThread = rootId
    ? await threadPeople(services, rootId, { writersOnly: channel })
    : new Set<string>();
  const recipients: NotifyRecipient[] = [
    {
      id: person.id,
      notify: conversation.notify ?? null,
      threadReplies: prefsOf(account?.preferences).threadReplies,
      inThread: inThread.has(person.id),
    },
  ];
  // In a channel everyone who sees it hears about it on their own devices, each at their own level (every new message
  // and reply unless they chose less). Someone who doesn't see the channel (an archived one, or one they weren't picked
  // for) hears nothing about it, not even when named there.
  if (channel) {
    const members = (await channelAudience(db, conversation)).filter((p) => p.id !== person.id);
    const [replies, levels] = await Promise.all([
      threadRepliesOf(services, members),
      channelLevelsOf(db, conversation, [person.id, ...members.map((m) => m.id)], person.id),
    ]);
    const own = recipients[0];
    if (own) own.notify = levels.get(person.id) ?? null;
    for (const m of members)
      recipients.push({
        id: m.id,
        notify: levels.get(m.id) ?? null,
        threadReplies: replies.get(m.id) ?? true,
        inThread: inThread.has(m.id),
      });
  }
  const planned = planMessageNotifications(
    {
      kind: conversation.kind,
      authorId: message.authorId,
      authorKind: author.kind === 'person' ? 'person' : 'agent',
      mentionIds: message.mentions,
      isReply: rootId !== null,
    },
    recipients,
    input,
  );
  if (planned.length === 0) return;

  // The assistant's answer to a desk question while its person reads the unlocked desk screen: no push (DK-T13).
  const deskReader =
    author.kind === 'agent' && rootId
      ? await deskReaderOf(services, {
          authorKind: 'agent',
          root: (await loadMessageRow(db, rootId)) ?? null,
        })
      : null;
  const link = await linkOfMessage(db, conversation, message.id, rootId);
  // Inbox rows and push show plain text: “**Worth a look**” reads “Worth a look” there (RM-03).
  // A council is told by the words under its card (the go-ahead it asks, its conclusion), not the question above it; a
  // delegation by its summary (delegate.md).
  const said =
    ((message.card?.kind === 'council' || message.card?.kind === 'delegation') && message.card.note) ||
    message.text;
  // The assistant's Finance answer is told in one fixed line, in the owner's language: its words carry their figures,
  // and an Inbox row or a lock screen is read beyond their Chat (runtime/finance-view.ts).
  const financeLine = message.finance
    ? tServer((account?.preferences as { locale?: string | null } | null)?.locale, 'finance.answer.notice', {
        agent: author.name,
      })
    : null;
  const text =
    financeLine ??
    input.again?.text ??
    (plainMessageText(said) || said || (message.attachmentIds.length ? 'Shared a file.' : ''));
  // A push preview never shows code: fenced blocks read “(code)” there (NT-14).
  const previewText =
    financeLine ??
    (message.outsidersRun
      ? 'There’s an update in your conversation.'
      : (input.again?.text ?? (plainMessageText(withoutCodeBlocks(said)) || text)));
  const group = threadPushGroup(conversation.id, rootId);
  // A member hears about an approval card in the words their card says, never the ones it was posted with (they name
  // what it would run), in their own language.
  const memberWords = await memberCardWords(services, message, person.id, planned);
  const drafts: NotificationDraft[] = planned.map((p) => ({
    burrowId: input.burrow.id,
    burrowSlug: input.burrow.slug,
    principalId: p.principalId,
    kind: p.kind,
    actorId: message.authorId,
    // An agent's message in its DM reads “Direct” (as before); a channel reads “#name”; everything else names the
    // conversation.
    where:
      conversation.kind === 'dm' && p.kind === 'agent_update'
        ? 'Direct'
        : channel
          ? `#${conversation.title}`
          : conversationLabel(conversation),
    ...(conversation.kind === 'dm' && p.kind === 'agent_update' ? { direct: true } : {}),
    text: financeLine ?? memberWords.get(p.principalId) ?? text,
    previewText: financeLine ?? memberWords.get(p.principalId) ?? previewText,
    group,
    link,
    createdAt: input.again?.at ?? message.createdAt,
    dedupKey: input.again?.dedupKey ?? messageDedupKey(message.id),
    messageId: message.id,
    view: { conversationId: conversation.id, threadRootId: rootId },
    ...(p.principalId === deskReader ? { pushHeld: true } : {}),
  }));
  await notify(services, drafts);
}

/** What each member told about a message with an approval card reads instead of its words; empty otherwise. */
async function memberCardWords(
  services: Services,
  message: { card: StoredCard | null; earlierCard?: StoredCard | null },
  ownerId: string,
  planned: readonly { principalId: string }[],
): Promise<Map<string, string>> {
  const card = message.card?.kind === 'approval' ? message.card : message.earlierCard;
  const others = planned.filter((p) => p.principalId !== ownerId).map((p) => p.principalId);
  if (card?.kind !== 'approval' || !others.length) return new Map();
  const [row] = await services.db.select().from(approvals).where(eq(approvals.id, card.approvalId));
  if (!row) return new Map();
  const approval = toApproval(row);
  const out = new Map<string, string>();
  for (const id of others) {
    const member = await memberReader(services.db, id);
    if (member) out.set(id, memberCardText(approval, member.locale));
  }
  return out;
}

function prefsOf(preferences: Preferences | null | undefined) {
  return preferences ? notificationPreferencesOf(preferences) : DEFAULT_NOTIFICATION_PREFERENCES;
}
