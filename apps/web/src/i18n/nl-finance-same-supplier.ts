/**
 * Het aanbod in Finance na één antwoord op “Voor welk bedrijf is dit?” (Nederlands, informeel “je”): hetzelfde doen voor
 * de andere facturen van die leverancier die nog op die vraag wachten. Een eigen bestand, zodat `nl-finance.ts` onder de
 * regelgrens blijft.
 */
import type { MessageValue as MessageEntry } from '@whombat/core/i18n';
import type { EN_FINANCE_SAME_SUPPLIER } from './en-finance-same-supplier';

export const NL_FINANCE_SAME_SUPPLIER = {
  'fin.same.ask': {
    one: 'Hetzelfde doen voor de andere factuur van {name}?',
    other: 'Hetzelfde doen voor de andere {n} facturen van {name}?',
  },
  'fin.same.askNoName': {
    one: 'Hetzelfde doen voor de andere factuur van deze leverancier?',
    other: 'Hetzelfde doen voor de andere {n} facturen van deze leverancier?',
  },
  'fin.same.yes': { one: 'Ja', other: 'Ja, alle {n}' },
  'fin.same.no': 'Nee',
  'fin.same.done': { one: 'Gedaan voor 1 factuur.', other: 'Gedaan voor {n} facturen.' },
  'fin.same.none': 'Niets meer te doen: ze waren al beantwoord.',
  'fin.same.changed': {
    one: 'Er is niets gedaan: de factuur is veranderd nadat je keek. Opnieuw gevraagd zoals die nu is.',
    other: 'Er is niets gedaan: de facturen zijn veranderd nadat je keek. Opnieuw gevraagd zoals ze nu zijn.',
  },
  'fin.err.same_supplier_changed':
    'Deze factuur is na je antwoord veranderd, dus er is niets gedaan. Beantwoord hem opnieuw om hetzelfde te doen voor de andere.',
} as const satisfies Record<keyof typeof EN_FINANCE_SAME_SUPPLIER, MessageEntry>;
