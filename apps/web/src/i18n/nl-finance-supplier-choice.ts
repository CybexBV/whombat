/**
 * De leverancierskaarten in To do (Nederlands, informeel “je”): één gewone keuze voor alle facturen van een leverancier
 * die wachten omdat Finance niet weet waar ze voor zijn. Een eigen bestand, zodat `nl-finance.ts` onder de regelgrens
 * blijft.
 */
import type { MessageValue as MessageEntry } from '@whombat/core/i18n';
import type { EN_FINANCE_SUPPLIER_CHOICE } from './en-finance-supplier-choice';

export const NL_FINANCE_SUPPLIER_CHOICE = {
  'fin.sup.title': 'Leveranciers',
  'fin.sup.line': 'Eén keuze per leverancier zet al zijn facturen voor je klaar om te boeken',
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
  'fin.sup.c.for_accountant': 'Uitzoeken met mijn accountant',
  'fin.sup.gets': { one: '1 factuur valt onder {category}.', other: '{n} facturen vallen onder {category}.' },
  'fin.sup.getsNew': {
    one: '1 factuur valt onder {category}, nieuw in je categorieën.',
    other: '{n} facturen vallen onder {category}, nieuw in je categorieën.',
  },
  'fin.sup.forAccountant': {
    one: '1 factuur gaat naar Uitzoeken met je accountant; de btw is een gok die je accountant nakijkt.',
    other: '{n} facturen gaan naar Uitzoeken met je accountant; de btw is een gok die je accountant nakijkt.',
  },
  'fin.sup.decideLater': {
    one: '1 factuur gaat naar Nog uit te zoeken tot je beslist; de btw is een gok die je zelf nakijkt.',
    other: '{n} facturen gaan naar Nog uit te zoeken tot je beslist; de btw is een gok die je zelf nakijkt.',
  },
  'fin.sup.suggested': 'Wat je voor deze leverancier in een ander bedrijf koos.',
  'fin.sup.account': 'Categorie',
  'fin.sup.pick': 'Kies een categorie',
  'fin.sup.apply': 'Gebruik dit',
  'fin.sup.change': 'Wijzigen',
  'fin.sup.cancel': 'Annuleren',
  'fin.sup.chosenLine': 'Tot je er een boekt, kun je dit nog wijzigen.',
  'fin.sup.saved': 'Keuze opgeslagen.',
} as const satisfies Record<keyof typeof EN_FINANCE_SUPPLIER_CHOICE, MessageEntry>;
