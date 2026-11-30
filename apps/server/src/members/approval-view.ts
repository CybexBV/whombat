/**
 * What a member sees of an approval card in a channel (docs/decisions/members-channels.md): only the owner answers
 * one, so a member sees what it is about and where it stands, never what it would run. A command card leaves out the
 * exact command and the agent's note about it, a card about the owner's own mail, calendar or files says only what
 * kind of change it is (no recipient, subject, file or message), and every card leaves out how its run went wrong and
 * where its result is. Applied to reads and to live frames alike, so neither path shows more than the other.
 */
import {
  type Approval,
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

export function approvalForMember(approval: Approval): Approval {
  const { actionHash: _hash, ...rest } = approval;
  const execution = { ...approval.execution, error: null, resultUrl: null };
  if (approval.keyId && KEY_CATALOG[approval.keyId]?.group === 'personal') {
    const what = isPersonalAction(approval.action) ? describeActionForLog(approval.action) : null;
    return {
      ...rest,
      execution,
      ...(what
        ? {
            action: { type: 'custom', params: { name: what.slice(0, 80), keyId: approval.keyId, data: {} } },
            title: titled(what),
            question: `${titled(what)}?`,
            target: '',
          }
        : {}),
      whatHappens: [],
      summary: '',
    };
  }
  if (approval.action.type !== 'run_command') return { ...rest, execution };
  return {
    ...rest,
    execution,
    action: {
      ...approval.action,
      params: { ...approval.action.params, command: MEMBER_HIDDEN_COMMAND, reason: null },
    },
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
