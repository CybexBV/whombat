/**
 * Een rustig Te doen en één vraag tegelijk (Nederlands, informeel “je”): de hoofdknop van een rij en het ⋯-menu, de
 * ingeklapte onderdelen met hun aantal, de regel met wat er nog ingesteld moet worden en de volgende btw-aangiftes, en
 * de ronde die *Beginnen* opent. Een eigen bestand, zodat `nl-finance.ts` onder de regelgrens blijft.
 */
import type { MessageValue as MessageEntry } from '@whombat/core/i18n';
import type { EN_FINANCE_TODO_CALM } from './en-finance-todo-calm';

export const NL_FINANCE_TODO_CALM = {
  'fin.calm.more': 'Meer antwoorden',
  'fin.calm.whatFor': 'Waar was dit voor?',
  'fin.calm.paysInvoice': 'Betaalt factuur {number}',
  'fin.calm.show': 'Tonen',
  'fin.calm.hide': 'Verbergen',
  'fin.calm.showAll': { one: 'Tonen', other: 'Alle {n} tonen' },
  'fin.calm.fewer': 'Minder tonen',
  'fin.calm.suppliers': { one: '1 leverancier', other: '{n} leveranciers' },
  'fin.calm.invoices': { one: '1 factuur', other: '{n} facturen' },
  'fin.calm.documents': { one: '1 document', other: '{n} documenten' },
  'fin.calm.groups.title': 'Voor welk bedrijf?',
  'fin.calm.groups': { one: '1 groep', other: '{n} groepen' },
  'fin.calm.payments.title': 'Betalingen die bij elkaar horen',
  'fin.calm.payments': { one: '1 betaling', other: '{n} betalingen' },
  'fin.calm.receipts.title': 'Hoe zijn ze betaald?',
  'fin.calm.receipts': { one: '1 bon', other: '{n} bonnen' },
  'fin.calm.upNext': 'Wat eraan komt',
  'fin.calm.setup': { one: '1 ding om in te stellen', other: '{n} dingen om in te stellen' },
  'fin.calm.vatDue': 'aangifte {period} uiterlijk {day}',
  'fin.calm.vatDueOf': '{business}: aangifte {period} uiterlijk {day}',
  'fin.calm.vatBefore': { one: 'nog 1 ding ervoor', other: 'nog {n} dingen ervoor' },
  'fin.calm.vatClear': 'geen vragen in Te doen',
  'fin.calm.oneByOne': 'Eén voor één',
  'fin.calm.review.progress': '{i} van ongeveer {n}',
  'fin.calm.review.minutes': { one: 'nog ongeveer 1 minuut', other: 'nog ongeveer {n} minuten' },
  'fin.calm.review.skip': 'Overslaan',
  'fin.calm.review.back': 'Terug',
  'fin.calm.review.toList': 'Terug naar de lijst',
  'fin.calm.review.loading': 'Je vragen worden klaargezet…',
  'fin.calm.review.bookAll': { one: '1 klaar om te boeken', other: '{n} klaar om te boeken' },
  'fin.calm.review.bookSelectedLine': 'Alleen de aangevinkte boekingen en hun betalingen worden geboekt.',
  'fin.calm.review.bookAllLine': 'Gecontroleerd en in balans. Met één druk boek je ze allemaal.',
  'fin.calm.review.andMore': { one: 'en nog 1', other: 'en nog {n}' },
  'fin.calm.review.withPayments': { one: 'met de betaling erbij', other: 'met de {n} betalingen erbij' },
  'fin.calm.review.bookSome': '{n} boeken',
  'fin.calm.review.noneTicked': 'Vink er minstens één aan om te boeken.',
  'fin.calm.review.done': 'Alles gedaan voor nu',
  'fin.calm.review.doneLine': 'Verder heeft niets je nu nodig.',
  'fin.calm.review.later': 'Voor later',
  'fin.calm.review.skipped': { one: 'Je hebt er 1 overgeslagen.', other: 'Je hebt er {n} overgeslagen.' },
  'fin.calm.review.unpaid': {
    one: '1 verkoopfactuur wacht op de betaling. Een later bankafschrift laat die zien.',
    other: '{n} verkoopfacturen wachten op hun betaling. Een later bankafschrift laat ze zien.',
  },
  'fin.calm.review.arriving': {
    one: '1 aankoop wacht terwijl Whombat opzoekt wanneer de mail binnenkwam.',
    other: '{n} aankopen wachten terwijl Whombat opzoekt wanneer de mails binnenkwamen.',
  },
  'fin.calm.review.again': 'De overgeslagen doorlopen',
} as const satisfies Record<keyof typeof EN_FINANCE_TODO_CALM, MessageEntry>;
