/**
 * Realtime topics for the session event log (`managed/events.ts`, ARCHITECTURE "Realtime"): who may subscribe to a
 * topic, and the viewer-relative fields of an event.
 *
 * The subscriber is an account's person principal in the topic's burrow (`SessionEventLog.principalFor`), so only the
 * devices of people on the Whombat get this far. For the owner, `burrow:` and `me:` topics are the caller's own; a
 * `conv:`, `run:` or `canvas:` topic needs its conversation, run or canvas to be one of the caller's burrow, re-checked
 * on every subscribe: every conversation is the owner's. A member the owner invited follows only their own `me:` topic
 * and the `conv:` topics of the channels they see (docs/decisions/members-channels.md, `channels/access.ts`), and only
 * the events of them that are about channels or their own account (`memberMayReceive`, checked again for each event as
 * it is delivered, so a member taken out of a channel stops hearing it at once). An owner's app from before channels gets nothing about one (`aboutChannel`).
 */
import { parseTopic, type RealtimeEvent } from '@whombat/core';
import { TunnelId } from '@whombat/home-api/v2';
import { eq } from 'drizzle-orm';
import { memberSeesChannel } from '../channels/access';
import { canvases, conversations, runs } from '../db/schema/index';
import { isMemberRow } from '../members/session';
import { inBurrow } from '../read/conversations';
import { personalizeMessage } from '../read/messages';
import type { PrincipalRow } from '../read/principals';
import type { Services } from '../services';

export type Authz = { ok: true } | { ok: false; reason: string };

/** Viewer-relative fields (`reactions[].mine`) for one recipient. */
export function personalize(event: RealtimeEvent, viewerId: string): RealtimeEvent {
  if (event.type === 'message.created' || event.type === 'message.updated') {
    return { ...event, message: personalizeMessage(event.message, viewerId) };
  }
  return event;
}

/** Checks a topic against the caller's burrow (the session event log's subscriptions). */
export async function authorizeTopic(
  services: Services,
  conn: { principal: PrincipalRow; burrowId: string },
  topic: string,
): Promise<Authz> {
  const parsed = parseTopic(topic);
  if (!parsed) return { ok: false, reason: 'bad_topic' };
  const db = services.db;
  const who = conn.principal;
  // Whombat House is gone: its topic, which an older app may still name, is never there.
  if (parsed.kind === 'house') return { ok: false, reason: 'not_found' };
  if (isMemberRow(who)) {
    if (parsed.kind === 'me') return parsed.id === who.id ? { ok: true } : { ok: false, reason: 'not_you' };
    if (parsed.kind === 'homebox') return { ok: false, reason: 'not_found' };
    if (parsed.kind === 'conv')
      return (await liveChannel(services, { id: who.id, burrowId: conn.burrowId }, parsed.id))
        ? { ok: true }
        : { ok: false, reason: 'not_a_channel' };
    return { ok: false, reason: 'member' };
  }
  switch (parsed.kind) {
    case 'burrow':
      return parsed.id === conn.burrowId ? { ok: true } : { ok: false, reason: 'other_burrow' };
    // A burrow's server events and live metrics; Home API 2 tunnel topics (`homebox:<tunnel>`) are checked per session.
    case 'hosts':
    case 'hosts-metrics':
      return parsed.id === conn.burrowId ? { ok: true } : { ok: false, reason: 'other_burrow' };
    case 'homebox':
      return { ok: false, reason: 'not_found' };
    case 'me':
      return parsed.id === who.id ? { ok: true } : { ok: false, reason: 'not_you' };
    case 'conv':
      return (await inBurrow(db, conn.burrowId, parsed.id))
        ? { ok: true }
        : { ok: false, reason: 'other_burrow' };
    case 'run': {
      const [run] = await db.select({ burrowId: runs.burrowId }).from(runs).where(eq(runs.id, parsed.id));
      return run && run.burrowId === conn.burrowId ? { ok: true } : { ok: false, reason: 'unknown_run' };
    }
    case 'canvas': {
      const [canvas] = await db
        .select({ burrowId: canvases.burrowId })
        .from(canvases)
        .where(eq(canvases.id, parsed.id));
      return canvas && canvas.burrowId === conn.burrowId
        ? { ok: true }
        : { ok: false, reason: 'unknown_canvas' };
    }
  }
}

/** Whether a conversation is a channel of the member's burrow they see now. */
export async function liveChannel(
  services: Services,
  member: { id: string; burrowId: string },
  conversationId: string,
): Promise<boolean> {
  return memberSeesChannel(services.db, member, conversationId);
}

/** The events a member's `conv:` topic of a channel carries to them. */
const MEMBER_CONV_EVENTS: ReadonlySet<string> = new Set([
  'message.created',
  'message.updated',
  'message.deleted',
  'typing',
  'activity.updated',
  'dispatch.updated',
  'channel.settled',
  'conversation.handoffs',
]);

/** The conversation a `me:` event is about, for the events a member may get there; null for every other event. */
function meEventConversation(event: RealtimeEvent): string | null {
  switch (event.type) {
    case 'conversation.updated':
      return event.conversation.id;
    case 'conversation.notify':
    case 'conversation.unread':
    case 'channels.changed':
      return event.conversationId;
    default:
      return null;
  }
}

/**
 * Whether a `me:` event is about the member's own account: their own name and photo, and their own notifications (only
 * a channel's message ever makes one for a member). Nothing of the owner's rooms or settings.
 */
function aboutOwnAccount(event: RealtimeEvent, memberId: string): boolean {
  switch (event.type) {
    case 'person.updated':
      return event.person.id === memberId;
    case 'notification.created':
      return event.item.principalId === memberId && event.item.approval === null;
    case 'notification.read':
    case 'preferences.updated':
      return true;
    default:
      return false;
  }
}

/**
 * Whether a member gets this event of a topic they follow, decided again as it is delivered: on a channel's `conv:`
 * topic the channel's own events while it is live; on their `me:` topic what is about a channel (a channel's archiving
 * included, so their app drops it) and about their own account. Everything else is dropped before it is sent.
 */
export async function memberMayReceive(
  services: Services,
  member: { id: string; burrowId: string },
  topic: string,
  event: RealtimeEvent,
): Promise<boolean> {
  const parsed = parseTopic(topic);
  if (!parsed) return false;
  if (parsed.kind === 'conv')
    return MEMBER_CONV_EVENTS.has(event.type) && (await liveChannel(services, member, parsed.id));
  if (parsed.kind === 'homebox') {
    return (
      TunnelId.safeParse(parsed.id).success &&
      event.type === 'homeBox.message' &&
      (event.message.kind === 'sealed' || event.message.kind === 'sealed_closed')
    );
  }
  if (parsed.kind !== 'me' || parsed.id !== member.id) return false;
  if (aboutOwnAccount(event, member.id)) return true;
  const conversationId = meEventConversation(event);
  if (!conversationId) return false;
  // A channel that changed reaches them by its id even when they no longer see it: their app reads the list again and
  // drops it.
  if (event.type === 'channels.changed') {
    const [row] = await services.db
      .select({ burrowId: conversations.burrowId, kind: conversations.kind })
      .from(conversations)
      .where(eq(conversations.id, conversationId));
    return !!row && row.burrowId === member.burrowId && row.kind === 'channel';
  }
  return liveChannel(services, member, conversationId);
}

/** The conversation a run was asked in: what its own topic's frames (its log lines) are about. */
async function runConversation(services: Services, runId: string): Promise<string | null> {
  const [row] = await services.db
    .select({ conversationId: runs.conversationId })
    .from(runs)
    .where(eq(runs.id, runId));
  return row?.conversationId ?? null;
}

/** The conversation an event outside a `conv:` topic is about, when it names one. */
function eventConversation(event: RealtimeEvent): string | null {
  switch (event.type) {
    case 'conversation.updated':
      return event.conversation.id;
    case 'message.created':
    case 'message.updated':
      return event.message.conversationId;
    // The owner's burrow-wide frames about a turn's work in a channel (a member's ask there).
    case 'approval.updated':
      return event.approval.conversationId;
    case 'plan.updated':
      return event.plan.conversationId;
    case 'run.updated':
      return event.run.conversationId;
    case 'activity.updated':
      return event.activity.conversationId;
    case 'dispatch.updated':
      return event.dispatch.conversationId;
    case 'message.deleted':
    case 'conversation.notify':
    case 'conversation.unread':
    case 'conversation.handoffs':
    case 'files.changed':
    case 'chat.cleared':
    case 'chat.settled':
    case 'chat.thread_runtime':
    case 'chat.placed':
      return event.conversationId;
    case 'notification.created': {
      const link = event.item.link;
      if (link.type === 'chat') return link.id;
      if (link.type === 'message' && link.in.type === 'chat') return link.in.id;
      return null;
    }
    default:
      return null;
  }
}

/**
 * Whether an event is about a channel: one on a channel's `conv:` topic, a channel's own event, or one that names a
 * channel. An owner's app from before channels gets none of them: its contracts don't know the kind.
 */
export async function aboutChannel(
  services: Services,
  topic: string,
  event: RealtimeEvent,
): Promise<boolean> {
  if (event.type === 'channels.changed' || event.type === 'channel.settled') return true;
  if (event.type === 'conversation.updated') return event.conversation.kind === 'channel';
  const parsed = parseTopic(topic);
  const conversationId =
    parsed?.kind === 'conv'
      ? parsed.id
      : parsed?.kind === 'run'
        ? await runConversation(services, parsed.id)
        : eventConversation(event);
  if (!conversationId) return false;
  const [row] = await services.db
    .select({ kind: conversations.kind })
    .from(conversations)
    .where(eq(conversations.id, conversationId));
  return row?.kind === 'channel';
}
