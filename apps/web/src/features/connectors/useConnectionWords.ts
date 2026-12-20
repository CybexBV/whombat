import { type ConnectionWords, connectionWords } from '@whombat/client/connections';
import { useTheAgent } from '@whombat/client/react';
import { useWebI18n } from '../../i18n/provider';

/** Connections' words (less-is-more.md AP-1802): the agent by its name. */
export function useConnectionWords(burrow: string): ConnectionWords {
  const { agent } = useTheAgent(burrow);
  const { tag } = useWebI18n();
  // Website feedback's reports always come to the person's Feedback (feedback-chat.md AP-1834; one-agent.md OA-04).
  return connectionWords(agent?.name, { feedbackChat: true, locale: tag });
}
