/**
 * What a member sees of an approval card in a channel (docs/decisions/members-channels.md): only the owner answers
 * one, so a member sees what it is about and where it stands, never what it would run. The member's card is built anew
 * from the fields known to say no more than that, so a field approvals gain later stays out until someone decides a
 * member may see it:
 * - every card keeps its title, question and target, its conditions and its state, and leaves out what happens, the
 *   summary and the explainer (they spell out the exact command, message or change, partly in the requester's own
 *   words), how its run went wrong, where its result is and a connection call's arguments;
 * - a command card leaves out the command and the agent's note about it;
 * - a card about the owner's own mail, calendar or files says only what kind of change it is (no recipient, subject,
 *   file or message);
 * - a message to someone outside leaves out its words, a refund its reason, any other action the data it carries.
 * Applied to reads and to live frames alike, so neither path shows more than the other.
 */
import {
  type Approval,
  type ApprovalAction,
  actionCopy,
  actionKey,
  describeActionForLog,
  isPersonalAction,
  KEY_CATALOG,
  type Message,
  type MessageCard,
  type RealtimeEvent,
} from '@whombat/core';
import { eq } from 'drizzle-orm';
import type { Db, Tx } from '../db/client';
import { principals } from '../db/schema/index';

/** Stands in for a command a member may not read (the contract wants some text there). */
export const MEMBER_HIDDEN_COMMAND = '…';

/** “send an email” as a card's title: “Send an email”. */
const titled = (what: string) => `${what.charAt(0).toUpperCase()}${what.slice(1)}`;

/** The action as a member may see it: what it is about, without what it would run or say. */
function actionForMember(action: ApprovalAction): ApprovalAction {
  switch (action.type) {
    case 'run_command': {
      const { category, target } = action.params;
      return {
        type: 'run_command',
        params: { command: MEMBER_HIDDEN_COMMAND, category, target, reason: null },
      };
    }
    case 'message_external':
      return { type: 'message_external', params: { to: action.params.to, body: '' } };
    case 'refund': {
      const { reason: _reason, ...params } = action.params;
      return { type: 'refund', params };
    }
    case 'custom': {
      // Which automation asks stays (an id, for the automation's mark on the card); what else it carries is the owner's.
      const { automationId } = action.params.data;
      const data: Record<string, string> = typeof automationId === 'string' ? { automationId } : {};
      return { type: 'custom', params: { name: action.params.name, keyId: action.params.keyId, data } };
    }
    // Named by what they are about only: a connection call's arguments stay with the deferred call.
    case 'deploy':
    case 'push_shared_branch':
    case 'merge_pr':
    case 'grant_key':
    case 'connection_call':
      return action;
    // The owner's mail, calendar and files: only what kind of change it is (`personalCopy` words the card).
    case 'mail_send':
    case 'calendar_invite':
    case 'files_share':
    case 'files_trash':
      return {
        type: 'custom',
        params: { name: describeActionForLog(action).slice(0, 80), keyId: actionKey(action), data: {} },
      };
  }
}

type MemberCopy = Pick<Approval, 'action' | 'title' | 'question' | 'target'>;

/** A card about the owner's own mail, calendar or files: only what kind of change it is. */
function personalCopy(approval: Approval): MemberCopy | null {
  if (!isPersonalAction(approval.action) && KEY_CATALOG[approval.keyId]?.group !== 'personal') return null;
  // A connector's own ask under such a key is named by what it does (“create a file”), never by its input.
  const what = (
    approval.action.type === 'custom' ? approval.action.params.name : describeActionForLog(approval.action)
  ).slice(0, 80);
  return {
    action: { type: 'custom', params: { name: what, keyId: approval.keyId, data: {} } },
    title: titled(what),
    question: `${titled(what)}?`,
    target: '',
  };
}

/** What a member's card says it is about. */
function memberCopy(approval: Approval): MemberCopy {
  const personal = personalCopy(approval);
  if (personal) return personal;
  const action = actionForMember(approval.action);
  // A command card's words come from the action without its command, whatever the stored copy says.
  if (action.type === 'run_command') {
    const { title, question, target } = actionCopy(action);
    return { action, title, question, target };
  }
  return { action, title: approval.title, question: approval.question, target: approval.target };
}

export function approvalForMember(approval: Approval): Approval {
  const { state, startedAt, finishedAt, durationMs } = approval.execution;
  return {
    id: approval.id,
    number: approval.number,
    burrowId: approval.burrowId,
    requesterId: approval.requesterId,
    keyId: approval.keyId,
    ...memberCopy(approval),
    ...(approval.connection
      ? {
          connection: {
            label: approval.connection.label,
            catalogId: approval.connection.catalogId,
            argumentsPreview: null,
          },
        }
      : {}),
    whatHappens: [],
    explainer: '',
    summary: '',
    conditions: approval.conditions,
    state: approval.state,
    decidedById: approval.decidedById,
    decidedAt: approval.decidedAt,
    execution: { state, startedAt, finishedAt, durationMs, resultUrl: null, error: null },
    executedAt: approval.executedAt,
    ...(approval.executeAt !== undefined ? { executeAt: approval.executeAt } : {}),
    conversationId: approval.conversationId,
    messageId: approval.messageId,
    involvedIds: approval.involvedIds,
    eventId: approval.eventId,
    ...(approval.scope !== undefined ? { scope: approval.scope } : {}),
    createdAt: approval.createdAt,
  };
}

function cardForMember<C extends MessageCard | null | undefined>(card: C): C {
  return card?.kind === 'approval' ? ({ ...card, approval: approvalForMember(card.approval) } as C) : card;
}

export function messageForMember(message: Message): Message {
  const hasCard = message.card?.kind === 'approval' || message.earlierCard?.kind === 'approval';
  if (!hasCard) return message;
  return {
    ...message,
    card: cardForMember(message.card),
    ...(message.earlierCard !== undefined ? { earlierCard: cardForMember(message.earlierCard) } : {}),
  };
}

export function eventForMember(event: RealtimeEvent): RealtimeEvent {
  if (event.type === 'message.created' || event.type === 'message.updated')
    return { ...event, message: messageForMember(event.message) };
  if (event.type === 'approval.updated') return { ...event, approval: approvalForMember(event.approval) };
  return event;
}

/** Whether a reader is a member the owner invited (removed or not); null and anyone else read in full. */
export async function readsAsMember(db: Db | Tx, viewerId: string | null): Promise<boolean> {
  if (!viewerId) return false;
  const [row] = await db
    .select({ access: principals.memberAccess })
    .from(principals)
    .where(eq(principals.id, viewerId));
  return row?.access != null;
}
