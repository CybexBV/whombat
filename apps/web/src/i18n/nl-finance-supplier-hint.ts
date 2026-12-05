/**
 * Van wie een aankoop is als de tekst het niet zegt (Nederlands, informeel “je”): de suggestie uit de betaling bij de
 * bank of uit de mail, op To do en op de pagina van het document, en waar een ingevulde naam vandaan kwam. Een eigen
 * bestand, zodat `nl-finance.ts` onder de regelgrens blijft.
 */
import type { MessageValue as MessageEntry } from '@whombat/core/i18n';
import type { EN_FINANCE_SUPPLIER_HINT } from './en-finance-supplier-hint';

export const NL_FINANCE_SUPPLIER_HINT = {
  'fin.who.title': '{name}? · factuur {number}',
  'fin.who.titleNoNumber': '{name}?',
  'fin.who.notInText': 'De naam van de leverancier staat niet in de tekst.',
  'fin.who.paid': 'De bank betaalde er {amount} voor aan {name} op {day}.',
  'fin.who.mail': 'Hij kwam van {domain}.',
  'fin.who.ask': 'Van wie is hij? De naam van de leverancier staat niet in de tekst.',
  'fin.who.yes': 'Ja, {name}',
  'fin.who.use': '{name} gebruiken',
  'fin.src.payment': 'Bank',
  'fin.src.mail': 'Mail',
  'fin.srcTitle.payment': 'Uit de betaling bij de bank',
  'fin.srcTitle.mail': 'Uit de mail en de bestandsnaam',
} as const satisfies Record<keyof typeof EN_FINANCE_SUPPLIER_HINT, MessageEntry>;
