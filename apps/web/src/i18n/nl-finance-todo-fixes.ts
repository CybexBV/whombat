/**
 * To do, de rondgang kaart voor kaart en de pagina van een document, na de eerste ronde van de raad (Nederlands,
 * informeel “je”): een verschil met de accountant zonder nummers en met zijn kant (je boekhouding of je btw-aangifte), de ⋯ van elke rij met de naam van die rij, *Meer
 * antwoorden* in de rondgang, en een document dat pas geboekt wordt als je zegt wanneer het binnenkwam. Een eigen
 * bestand, zodat `nl-finance.ts` onder de regelgrens blijft.
 */
import type { MessageValue as MessageEntry } from '@whombat/core/i18n';
import type { EN_FINANCE_TODO_FIXES } from './en-finance-todo-fixes';

export const NL_FINANCE_TODO_FIXES = {
  'fin.todo.diff.category': 'Een categorie',
  'fin.todo.diff.books': '{what} in je boekhouding',
  'fin.todo.diff.return': '{what} op je btw-aangifte',
  'fin.calm.moreFor': 'Meer antwoorden voor {what}',
  'fin.pr.untick': 'Vink uit wat anders is.',
  'fin.arr.booksAfter': 'Boeken wacht tot je zegt wanneer hij binnenkwam.',
  'fin.dos.chip.arrivalOff': 'Zeg wanneer hij binnenkwam',
} as const satisfies Record<keyof typeof EN_FINANCE_TODO_FIXES, MessageEntry>;
