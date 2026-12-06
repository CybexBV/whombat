/**
 * De hulp van de assistent bij Te doen (Nederlands, informeel “je”): de regel boven in Te doen die de assistent vraagt
 * het met de eigenaar door te lopen in hun Chat, en het eerste bericht dat daar in hun eigen woorden heen gaat. Een eigen
 * bestand, zodat `nl-finance.ts` onder de regelgrens blijft.
 */
import type { MessageValue as MessageEntry } from '@whombat/core/i18n';
import type { EN_FINANCE_ASSISTANT } from './en-finance-assistant';

export const NL_FINANCE_ASSISTANT = {
  'fin.assist.title': '{agent} kan ze met je doorlopen',
  'fin.assist.line': 'Een paar tegelijk, in je Chat. Je antwoorden komen op één kaart die je eerst nakijkt.',
  'fin.assist.button': 'Vraag {agent} om hulp',
  'fin.assist.first':
    'Wil je met me door Te doen in Financiën gaan? Vraag me steeds een paar dingen tegelijk.',
  'fin.assist.failed': 'Dat lukte niet. Probeer het nog eens.',
} as const satisfies Record<keyof typeof EN_FINANCE_ASSISTANT, MessageEntry>;
