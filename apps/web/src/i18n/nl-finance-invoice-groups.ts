/**
 * Facturen van één leverancier waarvan de bankafschriften geen betaling laten zien, in één keer gevraagd (Nederlands,
 * informeel “je”): de kaart in Te doen en het ingeklapte deel. De antwoorden houden de namen die de vraag van één
 * factuur ze geeft. Een eigen bestand, zodat `nl-finance.ts` onder de regelgrens blijft.
 */
import type { MessageValue as MessageEntry } from '@whombat/core/i18n';
import type { EN_FINANCE_INVOICE_GROUPS } from './en-finance-invoice-groups';

export const NL_FINANCE_INVOICE_GROUPS = {
  'fin.ig.title': {
    one: '{name} · 1 factuur · {total} · {months}',
    other: '{name} · {n} facturen · {total} · {months}',
  },
  'fin.ig.titleNoDays': { one: '{name} · 1 factuur · {total}', other: '{name} · {n} facturen · {total}' },
  'fin.ig.line': 'De betalingen staan niet op de bankafschriften van {business}. Hoe heb je ze betaald?',
  'fin.ig.lineNoName':
    'De betalingen staan niet op de bankafschriften van het bedrijf. Hoe heb je ze betaald?',
  'fin.ig.laterNote': 'Nog niet betaald: Whombat vraagt het opnieuw zodra er een nieuwer bankafschrift is.',
  'fin.ig.showAll': { one: 'Toon 1 factuur', other: 'Toon alle {n}' },
  'fin.ig.noneTicked': 'Vink minstens één factuur aan.',
  'fin.ig.done': { one: '1 factuur beantwoord.', other: '{n} facturen beantwoord.' },
  'fin.ig.laterDone': {
    one: 'Whombat vraagt opnieuw naar 1 factuur zodra er een nieuwer afschrift is.',
    other: 'Whombat vraagt opnieuw naar {n} facturen zodra er een nieuwer afschrift is.',
  },
  'fin.ig.refused': {
    one: 'Niet beantwoord omdat hij veranderd is: {names}. Hij blijft in Te doen.',
    other: 'Niet beantwoord omdat ze veranderd zijn: {names}. Ze blijven in Te doen.',
  },
  'fin.calm.invoiceGroups.title': 'Hoe zijn deze facturen betaald?',
} as const satisfies Record<keyof typeof EN_FINANCE_INVOICE_GROUPS, MessageEntry>;
