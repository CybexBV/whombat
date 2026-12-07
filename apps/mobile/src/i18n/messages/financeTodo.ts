import type { MessageValue } from '@whombat/core/i18n';

/**
 * The phone's words for To do's newer cards (Whombat docs/decisions/finance.md, “Finance on the phone”): a business's
 * receipts answered all at once, *Business card* and what the owner already said on one receipt, why own money can't
 * be given yet, and where a supplier's suggestion comes from. The web's words where it has them.
 */
export const FINANCE_TODO_EN = {
  'finance.kind.receipts': 'RECEIPTS',

  'finance.rg.title': { one: '{count} receipt', other: '{count} receipts' },
  'finance.rg.line': 'The bank shows no payment of these.',
  'finance.rg.ask': { one: 'How was it paid?', other: 'How were they paid?' },
  'finance.rg.card': 'Business card',
  'finance.rg.own': 'My own money',
  'finance.rg.cash': 'Cash',
  'finance.rg.andMore': { one: 'and 1 more', other: 'and {count} more' },
  'finance.rg.cardNote':
    'Business card waits for each receipt’s own card payment in the bank and shows it when it comes in.',
  'finance.rg.fuelVat': {
    one: '1 fuel receipt. Paid with your own money? Then you don’t get the VAT on this fuel back.',
    other: '{count} fuel receipts. Paid with your own money? Then you don’t get the VAT on these back.',
  },
  'finance.rg.later': { one: '1 more asks after these.', other: '{count} more ask after these.' },
  'finance.rg.web': 'Some paid another way? Open on the web',
  'finance.rg.done': { one: '1 receipt answered.', other: '{count} receipts answered.' },
  'finance.rg.refused': {
    one: '1 changed meanwhile and stays in To do.',
    other: '{count} changed meanwhile and stay in To do.',
  },

  'finance.paid.card': 'Business card',
  'finance.paid.said.card': 'You said the business card paid it; no card payment came in yet.',
  'finance.paid.said.own_money': 'You said you paid it with your own money.',
  'finance.paid.said.cash': 'You said you paid it in cash.',
  'finance.paid.blocked.form_unconfirmed':
    'For “paid with my own money”, first say whether this business is a BV or an eenmanszaak.',
  'finance.paid.blocked.form_other': 'For own money in this kind of business, ask your accountant.',
  'finance.paid.blocked.no_account':
    'For “paid with my own money”, first set an account for money you put in.',

  'finance.supplier.from.other_business': 'What you chose for it in another business',
  'finance.supplier.from.known_supplier': 'A supplier Whombat knows',
  'finance.supplier.from.invoice_words': 'From “{word}” on its invoices',

  // *Private* for a supplier also leaves its later mail alone: said under the buttons, in the web's words.
  'finance.supplier.privateNote': {
    one: 'Private, not for a business: this invoice leaves the business, and Whombat leaves this supplier’s next invoices alone when they don’t name one of your businesses.',
    other:
      'Private, not for a business: these {count} invoices leave the business, and Whombat leaves this supplier’s next invoices alone when they don’t name one of your businesses.',
  },
  'finance.group.privateNote':
    'Private, not for a business: Whombat also leaves {name}’s next invoices alone when they don’t name one of your businesses.',
  // Under one document's “Which business?”, where *Private* is one of the answers.
  'finance.which.privateNote':
    'Private, not for a business: Whombat also leaves this supplier’s next invoices alone when they don’t name one of your businesses.',
} as const;

export const FINANCE_TODO_NL: Record<keyof typeof FINANCE_TODO_EN, MessageValue> = {
  'finance.kind.receipts': 'BONNETJES',

  'finance.rg.title': { one: '{count} bonnetje', other: '{count} bonnetjes' },
  'finance.rg.line': 'De bank laat hier geen betaling van zien.',
  'finance.rg.ask': { one: 'Hoe is het betaald?', other: 'Hoe zijn ze betaald?' },
  'finance.rg.card': 'Zakelijke pas',
  'finance.rg.own': 'Mijn eigen geld',
  'finance.rg.cash': 'Contant',
  'finance.rg.andMore': { one: 'en nog 1', other: 'en nog {count}' },
  'finance.rg.cardNote':
    'Zakelijke pas wacht bij de bank op de eigen betaling met de pas van elke bon en laat die zien zodra hij binnenkomt.',
  'finance.rg.fuelVat': {
    one: '1 tankbon. Met je eigen geld betaald? Dan krijg je de btw op deze brandstof niet terug.',
    other: '{count} tankbonnen. Met je eigen geld betaald? Dan krijg je de btw op deze brandstof niet terug.',
  },
  'finance.rg.later': { one: 'Daarna vraagt er nog 1.', other: 'Daarna vragen er nog {count}.' },
  'finance.rg.web': 'Sommige anders betaald? Op het web openen',
  'finance.rg.done': { one: '1 bonnetje beantwoord.', other: '{count} bonnetjes beantwoord.' },
  'finance.rg.refused': {
    one: '1 is intussen veranderd en blijft in Te doen.',
    other: '{count} zijn intussen veranderd en blijven in Te doen.',
  },

  'finance.paid.card': 'Zakelijke pas',
  'finance.paid.said.card': 'Je zei dat de zakelijke pas het betaalde; die betaling is nog niet binnen.',
  'finance.paid.said.own_money': 'Je zei dat je het met je eigen geld betaalde.',
  'finance.paid.said.cash': 'Je zei dat je het contant betaalde.',
  'finance.paid.blocked.form_unconfirmed':
    'Voor “betaald met mijn eigen geld” zeg je eerst of dit bedrijf een bv of een eenmanszaak is.',
  'finance.paid.blocked.form_other': 'Vraag je accountant hoe je eigen geld boekt bij dit soort bedrijf.',
  'finance.paid.blocked.no_account':
    'Voor “betaald met mijn eigen geld” stel je eerst een rekening in voor geld dat je inbrengt.',

  'finance.supplier.from.other_business': 'Wat je er in een ander bedrijf voor koos',
  'finance.supplier.from.known_supplier': 'Een leverancier die Whombat kent',
  'finance.supplier.from.invoice_words': 'Door “{word}” op de facturen',

  'finance.supplier.privateNote': {
    one: 'Privé, niet voor een bedrijf: deze factuur gaat uit het bedrijf, en Whombat laat de volgende facturen van deze leverancier met rust als ze geen van je bedrijven noemen.',
    other:
      'Privé, niet voor een bedrijf: deze {count} facturen gaan uit het bedrijf, en Whombat laat de volgende facturen van deze leverancier met rust als ze geen van je bedrijven noemen.',
  },
  'finance.group.privateNote':
    'Privé, niet voor een bedrijf: Whombat laat ook de volgende facturen van {name} met rust als ze geen van je bedrijven noemen.',
  'finance.which.privateNote':
    'Privé, niet voor een bedrijf: Whombat laat ook de volgende facturen van deze leverancier met rust als ze geen van je bedrijven noemen.',
};
