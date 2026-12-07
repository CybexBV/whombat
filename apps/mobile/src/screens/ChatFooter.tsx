/**
 * After a conversation's newest message: the screen's footer, then who is thinking here and what they do. It follows
 * typing and the agents' activity itself so those don't re-render the conversation around it.
 */
import { useAgentNow, useTyping } from '@whombat/client/react';
import type { ReactNode } from 'react';
import { View } from 'react-native';
import type { People } from '../data/people';
import { offersStop } from '../data/turns';
import { WorkingBubble } from '../ui/chat';

export function ChatFooter({
  conversationId,
  threadRootId,
  footer,
  people,
  clock,
  stopViewer,
  stopping,
  onStop,
}: {
  conversationId: string | null;
  threadRootId: string | null;
  footer: ReactNode;
  people: People;
  clock: () => number;
  stopViewer: { id: string; kind: 'person' };
  stopping: string | null;
  onStop: (dispatchId: string, agentName: string) => void;
}) {
  const { typing } = useTyping(conversationId, threadRootId);
  const agentNow = useAgentNow(conversationId);
  if (!footer && typing.length === 0) return null;
  return (
    <View style={{ gap: 14 }}>
      {footer}
      {typing.map((t) => (
        <WorkingBubble
          key={t.principalId}
          principalId={t.principalId}
          agent={people.get(t.principalId)}
          name={people.name(t.principalId)}
          threadRootId={threadRootId}
          agentNow={agentNow}
          clock={clock}
          {...(t.dispatchId && offersStop({ typing: t, viewer: stopViewer })
            ? {
                onStop: () => onStop(t.dispatchId ?? '', people.name(t.principalId)),
                stopping: stopping === t.dispatchId,
              }
            : {})}
        />
      ))}
    </View>
  );
}
