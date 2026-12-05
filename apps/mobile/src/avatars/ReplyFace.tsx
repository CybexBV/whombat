/**
 * The picture beside the assistant's newest message in Chat: it shows what the assistant does about the next reply
 * (thinking, at work once it does something, sorry when the reply failed). Every other message's picture is `idle`.
 * At the small head's sizes there is only one picture, and then nothing here listens for typing.
 */
import { HEAD_SMALL_MAX_SIZE } from '@whombat/avatars';
import { agentNowFor, isAutomationPrincipal } from '@whombat/client';
import { useAgentNow, useTyping } from '@whombat/client/react';
import { type AgentLook, agentLookOf, type Principal } from '@whombat/core';
import { PrincipalAvatar, WhombatAvatar } from './Avatars';
import { replyFaceState } from './faceState';

/** Where the reply is being worked on: the conversation and the thread (null: its top level). */
export interface ReplyPlace {
  conversationId: string;
  threadRootId: string | null;
}

export function ReplyFace({
  principal,
  size,
  live,
  failed,
}: {
  principal: Principal | null | undefined;
  size: number;
  /** Set on the assistant's newest message only. */
  live: ReplyPlace | null;
  /** The message is a reply that failed. */
  failed: boolean;
}) {
  const agent = principal?.kind === 'agent' && !isAutomationPrincipal(principal) ? principal : null;
  if (!live || !agent || size <= HEAD_SMALL_MAX_SIZE)
    return <PrincipalAvatar principal={principal} size={size} />;
  return (
    <LiveReplyFace
      agentId={agent.id}
      look={agent.look ? agentLookOf(agent) : undefined}
      size={size}
      place={live}
      failed={failed}
    />
  );
}

function LiveReplyFace({
  agentId,
  look,
  size,
  place,
  failed,
}: {
  agentId: string;
  /** The agent's own look; without it, the Whombat's on screen. */
  look: AgentLook | undefined;
  size: number;
  place: ReplyPlace;
  failed: boolean;
}) {
  const { typing } = useTyping(place.conversationId, place.threadRootId);
  const agentNow = useAgentNow(place.conversationId);
  const thinking = typing.some((t) => t.principalId === agentId);
  const acting = !!agentNowFor(agentNow, agentId, place.threadRootId, Date.now())?.title.trim();
  return (
    <WhombatAvatar size={size} look={look} state={replyFaceState({ typing: thinking, acting, failed })} />
  );
}
