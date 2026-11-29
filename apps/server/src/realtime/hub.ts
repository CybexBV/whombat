/**
 * Realtime topics for the session event log (`managed/events.ts`, ARCHITECTURE "Realtime"): who may subscribe to a
 * topic, and the viewer-relative fields of an event.
 *
 * The subscriber is an account's person principal in the topic's burrow (`SessionEventLog.principalFor`), so only the
 * devices of people on the Whombat get this far. For the owner, `burrow:` and `me:` topics are the caller's own; a
 * `conv:`, `run:` or `canvas:` topic needs its conversation, run or canvas to be one of the caller's burrow, re-checked
 * on every subscribe: every conversation is the owner's. A member the owner invited follows only their own `me:` topic
 * and the `conv:` topics of channels that aren't archived (Whombat members-channels.md MC-31), and only the events of
 * them that are about channels (`memberMayReceive`, checked again for each event as it is delivered).
 */
import { parseTopic, type RealtimeEvent } from '@whombat/core';
import { eq } from 'drizzle-orm';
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
  if (isMemberRow(who)) {
    if (parsed.kind === 'me') return parsed.id === who.id ? { ok: true } : { ok: false, reason: 'not_you' };
    if (parsed.kind === 'conv')
      return (await liveChannel(services, conn.burrowId, parsed.id))
        ? { ok: true }
        : { ok: false, reason: 'not_a_channel' };
    return { ok: false, reason: 'member' };
  }
  switch (parsed.kind) {
    case 'burrow':
      return parsed.id === conn.burrowId ? { ok: true } : { ok: false, reason: 'other_burrow' };
    // A burrow's server events (contracts 0.80, CT-339), like `burrow`.
    case 'hosts':
      return parsed.id === conn.burrowId ? { ok: true } : { ok: false, reason: 'other_burrow' };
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

/** Whether a conversation is a channel of the burrow that isn't archived: what a member may see. */
export async function liveChannel(
  services: Services,
  burrowId: string,
  conversationId: string,
): Promise<boolean> {
  const [row] = await services.db
    .select({
      burrowId: conversations.burrowId,
      kind: conversations.kind,
      archived: conversations.chatArchivedAt,
    })
    .from(conversations)
    .where(eq(conversations.id, conversationId));
  return !!row && row.burrowId === burrowId && row.kind === 'channel' && row.archived === null;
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
 * Whether a member gets this event of a topic they follow, decided again as it is delivered: on a channel's `conv:`
 * topic the channel's own events while it is live; on their `me:` topic only what is about a channel (a channel's
 * archiving included, so their app drops it). Everything else is dropped before it is sent.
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
    return MEMBER_CONV_EVENTS.has(event.type) && (await liveChannel(services, member.burrowId, parsed.id));
  if (parsed.kind !== 'me' || parsed.id !== member.id) return false;
  const conversationId = meEventConversation(event);
  if (!conversationId) return false;
  if (event.type === 'channels.changed') {
    const [row] = await services.db
      .select({ burrowId: conversations.burrowId, kind: conversations.kind })
      .from(conversations)
      .where(eq(conversations.id, conversationId));
    return !!row && row.burrowId === member.burrowId && row.kind === 'channel';
  }
  return liveChannel(services, member.burrowId, conversationId);
}
