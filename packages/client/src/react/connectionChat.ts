import type { StartChatResponse } from '@whombat/core/contracts';
import { useRef } from 'react';
import { agentWords } from '../agentName';
import { clientTranslator } from '../i18n/catalog';
import { useStartChat } from './home';

/** Only send the person's request. Search text, deep links and Vault addresses can contain secrets. */
export function useConnectionChat(
  burrow: string,
  name: string | undefined,
  locale: string | null | undefined,
  open: (chat: StartChatResponse) => void,
  fromVault = false,
) {
  const { t } = clientTranslator(locale);
  const agent = agentWords(name, locale);
  const start = useStartChat(burrow);
  const starting = useRef(false);
  const ask = () => {
    if (starting.current) return;
    starting.current = true;
    start.mutate(
      { text: fromVault ? t('connections.askVault') : t('connections.askSetup') },
      {
        onSuccess(result) {
          if (result.status === 'ok') open(result.data);
        },
        onSettled() {
          starting.current = false;
        },
      },
    );
  };
  return {
    title: t('connections.notListed'),
    hint: t('connections.askHint', { agent: agent.Name }),
    label: agent.ask,
    ask,
    busy: start.isPending,
    error:
      start.isError || (start.isSuccess && start.data.status !== 'ok') ? t('connections.askFailed') : null,
  };
}
