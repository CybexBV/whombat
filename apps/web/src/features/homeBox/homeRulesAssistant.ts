/**
 * Edit with the assistant, for a shared Home box's automations and scenes (Home API 2.1; the design in
 * docs/design-handoff/home-automations/, its note 10): a new chat with the assistant of one of the person's Whombats,
 * whose way into this home has the Assistant job, asking about one automation, a new one, or a room's scenes. Only
 * owners and admins have it, since the assistant drafts as the person and a draft needs that role.
 */
import { startedChatPath } from '@whombat/client';
import { homeRulesAssistantAsk, homeRulesAssistantWay, homeRulesWords } from '@whombat/client/home-box';
import { useHomeMe } from '@whombat/client/home-box-app/react';
import { useStartChat, useTheAgent } from '@whombat/client/react';
import { useAppServices } from '../../app/providers';
import { useNavigateHref } from '../../app/routing/navigation';
import { useToast } from '../../components/Toast';
import { useWebI18n } from '../../i18n/provider';
import { useHomeBoxHere } from '../homeBoxApp/context';

export type RulesAssistantAbout = Parameters<typeof homeRulesAssistantAsk>[0];

export interface RulesAssistant {
  /** The assistant's own name (“Dusty”), for Edit with and New with. */
  name: string;
  /** A chat is being started now. */
  pending: boolean;
  /** Starts the chat with its first message, then opens it. */
  ask(about: RulesAssistantAbout): void;
}

/**
 * The assistant who changes this home's automations for the person, or null when there is none to ask from here: a
 * member, someone none of whose Whombats has the Assistant job on this home, or a Whombat with it that this web app
 * isn't holding open (its chat can only start in the Whombat whose pages frame the Home box). The Whombat carrying the
 * session comes first when it has the job.
 */
export function useRulesAssistant(burrow: string, home: string, enabled: boolean): RulesAssistant | null {
  const here = useHomeBoxHere();
  const services = useAppServices();
  const { tag } = useWebI18n();
  const open = here?.state.phase === 'open';
  const me = useHomeMe(here?.app ?? null, enabled && open);
  const { agent, words } = useTheAgent(burrow);
  const start = useStartChat(burrow);
  const navigate = useNavigateHref();
  const toast = useToast();
  if (!here || !enabled || !agent) return null;

  const whombats = here.hub.whombats();
  const reach = here.state.phase === 'open' ? here.state.reach : null;
  const carrying = reach && reach.route !== 'home_network' ? (reach.device ?? null) : null;
  const carryingKey = whombats.find((w) => w.device === carrying)?.key ?? null;
  const way = homeRulesAssistantWay(me.data ?? null, carryingKey);
  if (!way) return null;
  const target = whombats.find((w) => w.key === way.key);
  // The Whombat whose pages are open now: the app's own, or the only one a single Whombat's page holds.
  const openNow =
    services.managed?.applianceId ?? (whombats.length === 1 ? (whombats[0]?.device ?? null) : null);
  if (!target || target.device !== openNow) return null;

  return {
    name: words.name,
    pending: start.isPending,
    ask(about) {
      const text = homeRulesAssistantAsk(about, home, { locale: tag });
      start
        .mutateAsync({ text })
        .catch(() => null)
        .then((result) => {
          if (result?.status === 'ok') navigate(startedChatPath(result.data));
          else toast.show(homeRulesWords(tag).agent.failed);
        });
    },
  };
}
