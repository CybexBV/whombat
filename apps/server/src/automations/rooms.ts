/**
 * Where an automation's run posts (docs/decisions/members-channels.md, chat-channel.md; one-agent.md): the person
 * talks with the agent in their Chat, their Feedback room and the channels they share with the people on the Whombat.
 * A run whose room is one of the publisher's rooms or a channel that isn't archived posts there, so the people in a
 * channel see the whole run; anything else (an archived or gone channel, a task chat) posts in the publisher's rooms
 * instead — the Feedback room when its recipe assesses reports or issues (`recipe.job === 'assess'`; made when
 * missing), else their Chat. Decided when the run is made (`createRun`), so published versions stay as they are and
 * every step, notice and later run about the same item read one room. A burrow without its agent keeps the room it was
 * given.
 */
import { type AutomationDefinition, recipeOf } from '@whombat/core';
import { chatRoomOf } from '../chats/rooms';
import { applyContext, loadBurrowRow } from '../commit/pipeline';
import type { TxSession } from '../commit/types';
import { ensurePersonalDm } from '../domain/personal-dm';
import { ensureFeedbackRoom } from '../feedback/chat';
import { iso } from '../lib/time';
import { type ConversationRow, loadConversationRow } from '../read/conversations';
import { loadAgentRow, loadPrincipalRow, toActor } from '../read/principals';

/** Whether a run of this definition posts in the Feedback room rather than Chat: its recipe assesses. */
export function postsInFeedback(definition: AutomationDefinition): boolean {
  return recipeOf(definition)?.job === 'assess';
}

/** Whether a run may post in this room as a channel: one of this burrow's channels that isn't archived. */
export function openChannelOf(
  room: Pick<ConversationRow, 'kind' | 'burrowId' | 'chatArchivedAt'> | null | undefined,
  burrowId: string,
): boolean {
  return room?.kind === 'channel' && room.burrowId === burrowId && room.chatArchivedAt === null;
}

/**
 * The room a new run posts in: `conversationId` when it is one of the publisher's rooms or an open channel, else the publisher's Feedback
 * room or Chat (see the module comment). In the caller's transaction;
 * a Feedback room made here is signed by the publisher (`chat.started`), as their own save would.
 */
export async function runRoomOf(
  session: TxSession & { now?: Date },
  args: { definition: AutomationDefinition; publishedById: string; conversationId: string },
): Promise<string> {
  const tx = session.tx;
  const publisher = await loadPrincipalRow(tx, args.publishedById);
  if (publisher?.kind !== 'person' || publisher.burrowId !== session.burrowId) return args.conversationId;
  const agent = await loadAgentRow(tx, session.burrowId);
  if (!agent) return args.conversationId;
  const room = await loadConversationRow(tx, args.conversationId);
  if (room && room.dmPersonId === publisher.id && chatRoomOf(room)) return room.id;
  if (openChannelOf(room, session.burrowId)) return args.conversationId;
  const burrow = await loadBurrowRow(tx, session.burrowId);
  if (!burrow) return args.conversationId;
  const now = session.now ?? session.services.clock();
  const ctx = applyContext(session, {
    burrow,
    actor: toActor(publisher),
    now,
    at: iso(now),
    decision: null,
    requirement: null,
    approvalId: null,
    onBehalfOf: {},
  });
  if (postsInFeedback(args.definition)) return (await ensureFeedbackRoom(ctx, publisher)).conversation.id;
  return ensurePersonalDm(ctx, agent, publisher);
}
