/** The live-activity viewer (`LiveViewer`) from the burrow's bootstrap. Pure. */
import { type Bootstrap, shortNameOf } from '@whombat/core';
import type { LiveViewer } from '../../modules/whombat-live/src/content';
import { conversationsById, type People } from '../data/people';
import { mobileTranslator } from '../i18n/translate';

export function liveViewer(
  bootstrap: Pick<Bootstrap, 'me' | 'sidebar'>,
  people: People,
  locale?: string,
): LiveViewer {
  const conversations = conversationsById(bootstrap);
  const someone = mobileTranslator(locale).t('data.approval.someone');
  return {
    id: bootstrap.me.id,
    // Whombat's own signers (an automation asking for a run) aren't a person: as the agent, the room's people see it.
    kindOf: (id) => {
      const kind = people.get(id)?.kind;
      return kind === 'system' ? 'agent' : kind;
    },
    nameOf: (id) => {
      const p = people.get(id);
      return p ? shortNameOf(p) : someone;
    },
    inConversation: (id) => conversations.has(id),
  };
}
