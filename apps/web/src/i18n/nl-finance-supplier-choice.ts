/**
 * De leverancierskaarten in To do (Nederlands, informeel “je”): één gewone keuze voor alle facturen van een leverancier
 * die wachten omdat Finance niet weet waar ze voor zijn. Een eigen bestand, zodat `nl-finance.ts` onder de regelgrens
 * blijft.
 */
import type { MessageValue as MessageEntry } from '@whombat/core/i18n';
import type { EN_FINANCE_SUPPLIER_CHOICE } from './en-finance-supplier-choice';

export const NL_FINANCE_SUPPLIER_CHOICE = {
  'fin.sup.title': 'Leveranciers',
  'fin.sup.line': 'Eén keuze boekt alle facturen van een leverancier',
  'fin.sup.count': { one: '1 factuur', other: '{n} facturen' },
  'fin.sup.paymentsWait': { one: '1 betaling wacht hierop', other: '{n} betalingen wachten hierop' },
  'fin.sup.ask': 'Waar is dit voor?',
  'fin.sup.c.software': 'Software',
  'fin.sup.c.hosting': 'Hosting',
  'fin.sup.c.phone_internet': 'Telefoon en internet',
  'fin.sup.c.accountant': 'Accountant',
  'fin.sup.c.energy': 'Energie',
  'fin.sup.c.office': 'Kantoorartikelen',
  'fin.sup.c.equipment': 'Apparatuur',
  'fin.sup.c.travel': 'Reizen',
  'fin.sup.c.insurance': 'Verzekering',
  'fin.sup.c.other': 'Iets anders…',
  'fin.sup.c.for_accountant': 'Laat mijn accountant beslissen',
  'fin.sup.gets': { one: '1 factuur krijgt {account}.', other: '{n} facturen krijgen {account}.' },
  'fin.sup.getsNew': {
    one: '1 factuur krijgt {account}, een nieuwe rekening in je rekeningschema.',
    other: '{n} facturen krijgen {account}, een nieuwe rekening in je rekeningschema.',
  },
  'fin.sup.forAccountant': {
    one: '1 factuur wordt geboekt op {account}, zodat je accountant hem uitzoekt.',
    other: '{n} facturen worden geboekt op {account}, zodat je accountant ze uitzoekt.',
  },
  'fin.sup.suggested': 'Wat je voor deze leverancier in een ander bedrijf koos.',
  'fin.sup.account': 'Grootboekrekening',
  'fin.sup.pick': 'Kies een rekening',
  'fin.sup.apply': 'Gebruik dit',
  'fin.sup.change': 'Wijzigen',
  'fin.sup.cancel': 'Annuleren',
  'fin.sup.chosenLine': 'Tot je er een boekt, kun je dit nog wijzigen.',
  'fin.sup.done': { one: '1 factuur opnieuw opgesteld.', other: '{n} facturen opnieuw opgesteld.' },
  'fin.sup.doneReady': { one: '1 staat klaar om te boeken.', other: '{n} staan klaar om te boeken.' },
  'fin.sup.saved': 'Keuze opgeslagen.',
} as const satisfies Record<keyof typeof EN_FINANCE_SUPPLIER_CHOICE, MessageEntry>;
