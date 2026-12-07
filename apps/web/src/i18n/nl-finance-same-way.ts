/**
 * Het voor de hand liggende antwoord op een bankregel en hetzelfde antwoord voor de rest (Nederlands, informeel “je”):
 * de eerste knop van een wachtende bankregel als de eigen woorden het antwoord zeker maken (“Btw · K2 2026”), en na één
 * antwoord het aanbod om de andere wachtende betalingen van die partij net zo te beantwoorden. Een eigen bestand, zodat
 * `nl-finance.ts` onder de regelgrens blijft.
 */
import type { MessageValue as MessageEntry } from '@whombat/core/i18n';
import type { EN_FINANCE_SAME_WAY } from './en-finance-same-way';

export const NL_FINANCE_SAME_WAY = {
  'fin.sure.vat': 'Btw · {period}',
  'fin.sure.vatRefund': 'Btw-teruggaaf · {period}',
  'fin.sure.payroll_tax': 'Loonheffing · {period}',
  'fin.sure.net_salary': 'Nettoloon · {period}',
  'fin.sure.vpb': 'Vennootschapsbelasting · {period}',
  'fin.sure.dividend.for_accountant': 'Dividendbelasting voor mijn accountant · {period}',
  'fin.sure.dividend.decide_later': 'Dividendbelasting, later beslissen · {period}',
  'fin.sure.payrollTax.for_accountant': 'Loonheffing over {period} · boekt mijn accountant',
  'fin.sure.payrollTax.decide_later': 'Loonheffing over {period} · later beslissen',
  'fin.sure.netSalary.for_accountant': 'Nettoloon over {period} · boekt mijn accountant',
  'fin.sure.netSalary.decide_later': 'Nettoloon over {period} · later beslissen',
  'fin.sure.fourWeeks': 'Periode {n} {year}',
  'fin.sameWay.ask': {
    one: 'De andere betaling van {name} ook zo beantwoorden?',
    other: 'De andere {n} van {name} ook zo beantwoorden?',
  },
  'fin.sameWay.askNoName': {
    one: 'De andere betaling ook zo beantwoorden?',
    other: 'De andere {n} ook zo beantwoorden?',
  },
  'fin.sameWay.yes': { one: 'Ja', other: 'Ja, alle {n}' },
  'fin.sameWay.no': 'Nee',
  'fin.sameWay.done': { one: '1 betaling beantwoord.', other: '{n} betalingen beantwoord.' },
  'fin.sameWay.none': 'Niets meer te doen: ze waren al beantwoord.',
  'fin.sameWay.refused': {
    one: '1 betaling kon niet worden beantwoord en blijft in Te doen: {why}',
    other: '{n} betalingen konden niet worden beantwoord en blijven in Te doen. De eerste: {why}',
  },
  'fin.err.same_way_changed':
    'Deze betaling is na je antwoord veranderd, dus er is niets gedaan. Beantwoord hem opnieuw om hetzelfde te doen voor de andere.',
} as const satisfies Record<keyof typeof EN_FINANCE_SAME_WAY, MessageEntry>;
