/**
 * Which pane and modal the URL asks for. Panes: `?thread=`, `?plan=&step=`, `?plans=1` or `?pins=1` on a branch room, a
 * task chat, Chat and Feedback, and `?settled=1` (the settled threads) on Chat and Feedback. Modal:
 * `?approval=<n>` anywhere in a burrow, and `?whatsNew=1` (What's new) under it. The branch room's own side pane is part of that screen, not the shell's.
 */
import type { ShellLocation } from './location';

export type PaneState =
  /** `focus`: the thread full width instead of the conversation (`&focus=1`, ui-improvements.md AP-304). */
  | {
      kind: 'thread';
      threadId: string;
      focus: boolean;
      room?: 'chat' | 'feedback';
      /** A channel's thread (members-channels.md): its conversation, opened over the channel as Chat's are. */
      channel?: string;
      /** A plan opened from this room thread (`&plan=`): its pane beside the thread, which stays open. */
      plan?: PlanPaneState;
    }
  | ({ kind: 'plan' } & PlanPaneState)
  | { kind: 'plans' }
  /** The conversation's pinned messages (`?pins=1`, essentials-messages.md AP-445). */
  | { kind: 'pins' }
  /** A room's settled threads (`?settled=1` on Chat or Feedback; chat-settle.md). */
  | { kind: 'settled'; room: 'chat' | 'feedback' }
  /** A channel's settled threads (`?settled=1` on a channel). */
  | { kind: 'channelSettled'; channel: string }
  | null;
export interface PlanPaneState {
  planId: string;
  stepId?: string;
}
export type ModalState = { kind: 'approval'; number: number } | { kind: 'whatsNew' } | null;

const flagged = (v: unknown) => v === true || v === 1 || v === '1';

type Search = Record<string, unknown>;

export function paneFor(location: ShellLocation, search: Search): PaneState {
  if (
    location.kind === 'pr' ||
    // A task chat's threads: website feedback lands there as a report with its thread (feedback-chat.md AP-1833).
    location.kind === 'chat' ||
    // Chat and Feedback: every thread opens full width over its room (chat-channel.md AP-2404, AP-2415).
    location.kind === 'room' ||
    // A channel's threads open as Chat's do (members-channels.md).
    (location.kind === 'channel' && location.id !== null)
  ) {
    // The plan pane (WS-09). It wins over a task chat's thread (`validateConversationSearch` keeps only one); a room's
    // or channel's thread stays open with the plan beside it.
    const planId = search.plan;
    const step = search.step;
    const plan: PlanPaneState | undefined =
      typeof planId === 'string' && planId
        ? typeof step === 'string' && step
          ? { planId, stepId: step }
          : { planId }
        : undefined;
    const roomThread = typeof search.thread === 'string' && search.thread ? search.thread : null;
    if (plan && roomThread && location.kind === 'room')
      return { kind: 'thread', threadId: roomThread, focus: true, room: location.room, plan };
    if (plan && roomThread && location.kind === 'channel' && location.id)
      return { kind: 'thread', threadId: roomThread, focus: true, channel: location.id, plan };
    if (plan) return { kind: 'plan', ...plan };
    if (flagged(search.plans)) return { kind: 'plans' };
    if (flagged(search.pins)) return { kind: 'pins' };
    if (location.kind === 'room' && flagged(search.settled)) return { kind: 'settled', room: location.room };
    if (location.kind === 'channel' && location.id && flagged(search.settled))
      return { kind: 'channelSettled', channel: location.id };
    const thread = search.thread;
    if (typeof thread === 'string' && thread) {
      const focus = search.focus;
      // A thread of Chat or Feedback is always full width; it has no split view (AP-2415).
      if (location.kind === 'room')
        return { kind: 'thread', threadId: thread, focus: true, room: location.room };
      if (location.kind === 'channel' && location.id)
        return { kind: 'thread', threadId: thread, focus: true, channel: location.id };
      return { kind: 'thread', threadId: thread, focus: focus === true || focus === 1 || focus === '1' };
    }
  }
  return null;
}

export function modalFor(search: Search): ModalState {
  const approval = Number(search.approval);
  if (Number.isInteger(approval) && approval > 0) return { kind: 'approval', number: approval };
  if (flagged(search.whatsNew)) return { kind: 'whatsNew' };
  return null;
}
