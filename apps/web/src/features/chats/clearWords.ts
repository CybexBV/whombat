import type { ChatRoom } from '@whombat/core';
import { liveT } from '../../i18n/live';
import { CHAT_WORDS } from '../../i18n/shared';

/**
 * What clearing a room says, before and after (chat-clear.md AP-4502, AP-4503). The cleared threads are found with
 * search; the room's head lists only settled ones (chat-settle.md AP-6253).
 */
export function clearChatWords(room: ChatRoom, assistantName?: string) {
  const name = CHAT_WORDS[room];
  const agent = assistantName ?? liveT('actionText.clear.yourAgent');
  return room === 'chat'
    ? {
        menu: liveT('actionText.clear.chatMenu'),
        kicker: liveT('actionText.clear.chatKicker'),
        title: liveT('actionText.clear.title', { name }),
        body: liveT('actionText.clear.chatBody', { name, agent }),
        done: liveT('actionText.clear.chatDone', { name }),
        empty: liveT('actionText.clear.empty', { name }),
      }
    : {
        menu: liveT('actionText.clear.feedbackMenu'),
        kicker: liveT('actionText.clear.feedbackKicker'),
        title: liveT('actionText.clear.title', { name }),
        body: liveT('actionText.clear.feedbackBody', { name }),
        done: liveT('actionText.clear.feedbackDone', { name }),
        empty: liveT('actionText.clear.empty', { name }),
      };
}
