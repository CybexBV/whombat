/**
 * De hulp van de assistent bij Te doen (Nederlands, informeel “je”): de regel boven in Te doen die de assistent vraagt
 * het met de eigenaar door te lopen in hun Chat, het eerste bericht dat daar in hun eigen woorden heen gaat, en de
 * vraagkaart die de assistent daar laat zien. Een eigen bestand, zodat `nl-finance.ts` onder de regelgrens blijft.
 */
import type { MessageValue as MessageEntry } from '@whombat/core/i18n';
import type { EN_FINANCE_ASSISTANT } from './en-finance-assistant';

export const NL_FINANCE_ASSISTANT = {
  'fin.assist.title': '{agent} kan ze met je doorlopen',
  'fin.assist.line': 'Een paar tegelijk, in je Chat. Wat je antwoordt, wordt meteen bewaard.',
  'fin.assist.button': 'Vraag {agent} om hulp',
  'fin.assist.first':
    'Wil je met me door Te doen in Financiën gaan? Laat me bij elke vraag zien waar die over gaat.',
  'fin.assist.firstIn':
    'Wil je met me door Te doen in Financiën gaan voor {selection}? Laat me bij elke vraag zien waar die over gaat.',
  'fin.assist.failed': 'Dat lukte niet. Probeer het nog eens.',
  'fin.chatq.eyebrow': 'Financiën · Te doen',
  'fin.chatq.answered': 'Beantwoord',
  'fin.chatq.toTodo': 'Te doen openen',
  'fin.chatq.openInFinance': 'In Financiën openen',
  'fin.chatq.seeInvoice': 'De factuur bekijken',
} as const satisfies Record<keyof typeof EN_FINANCE_ASSISTANT, MessageEntry>;
