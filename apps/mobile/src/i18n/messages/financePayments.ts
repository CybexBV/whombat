import type { MessageValue } from '@whombat/core/i18n';

/**
 * The phone's words for a party's waiting payments (Whombat docs/decisions/finance.md, “Finance on the phone”): a group
 * of one party's payments answered in one press, what Whombat knows of a payment (its last answer, a rule that left it
 * to the owner, the invoice it probably pays), “Also for new payments from {party}” and what the owner's rules booked.
 * The web's words where it has them.
 */
export const FINANCE_PAYMENTS_EN = {
  'finance.kind.payments': 'PAYMENTS',

  'finance.pg.count': { one: '{count} payment', other: '{count} payments' },
  'finance.pg.ask': { one: 'What was this for?', other: 'What were these for?' },
  'finance.pg.andMore': { one: 'and 1 more', other: 'and {count} more' },
  'finance.pg.oneNote': {
    one: 'One answer for this payment.',
    other: 'One answer for all {count}, each booked as if you answered it alone.',
  },
  'finance.pg.bound': {
    one: 'The newest payment is answered now. The rest come next.',
    other: 'The newest {count} are answered now. The rest come next.',
  },
  'finance.pg.webOnly':
    'Choose what these were for on the web. There you can also leave out the ones that were for something else.',
  'finance.pg.web': 'Some were for something else? Open on the web',
  'finance.pg.done': { one: 'Answered 1 payment.', other: 'Answered {count} payments.' },
  'finance.pg.refusedHead': {
    one: '1 payment wasn’t answered and stays in To do:',
    other: '{count} payments weren’t answered and stay in To do:',
  },
  'finance.pg.refusedRow': '{day} · {amount}: {why}',
  'finance.pg.why.group_changed': 'it changed since this list was made.',
  'finance.pg.why.document_fits': 'a document fits it, so pair them first.',
  'finance.pg.why.cannot_answer': 'this answer doesn’t fit it.',
  'finance.pg.why.answer_unread': 'its own words don’t say which period.',
  'finance.pg.why.not_found': 'it isn’t in the books any more.',
  'finance.pg.why.other': 'it couldn’t be answered this way.',

  'finance.pg.remember': 'Also for new payments from {name}',
  'finance.pg.rememberNoName': 'Also for new payments like these',
  'finance.pg.rememberLine': 'Whombat books them by itself. You see them on To do and can undo each one.',
  'finance.pg.ruleSaved': 'From now on Whombat books new payments from {name} by itself.',
  'finance.pg.ruleSavedNoName': 'From now on Whombat books new payments like these by itself.',

  'finance.pg.card': '{shop} · card · {day} {time}',
  'finance.pg.cardMoment': 'card · {when}',
  'finance.pg.last': 'Last time: {answer}',
  'finance.pg.probablyInvoice': 'Probably a {name} invoice',
  'finance.pg.noInvoiceYet': 'No invoice from {name} for this payment yet',
  'finance.pg.ruleWaits.document': 'Your rule says {answer}, but a document fits this one',
  'finance.pg.ruleWaits.amount': 'Your rule says {answer}, but this one is much larger',
  'finance.pg.ruleWaits.closed_period': 'Your rule says {answer}, but its month is closed',
  'finance.pg.ruleWaits.before_start': 'Your rule says {answer}, but it’s from before your books start',
  'finance.pg.ruleWaits.answer': 'Your rule says {answer}, but this one doesn’t say its period',
  'finance.pg.ruleWaits.earlier': 'Your rule says {answer}',

  'finance.pg.ruleBooked': {
    one: 'Your rules booked 1 payment since {day}',
    other: 'Your rules booked {count} payments since {day}',
  },
  'finance.pg.seeOnWeb': 'See them on the web',

  'finance.ans.receipt_lost': 'Receipt lost',
  'finance.ans.no_receipt_kind': 'No receipt for this kind',
  'finance.ans.vat': 'VAT',
  'finance.ans.vpb': 'Corporate tax',
  'finance.ans.payroll.net_salary': 'Net salary',
  'finance.ans.payroll.payroll_tax': 'Payroll tax',
} as const;

export const FINANCE_PAYMENTS_NL: Record<keyof typeof FINANCE_PAYMENTS_EN, MessageValue> = {
  'finance.kind.payments': 'BETALINGEN',

  'finance.pg.count': { one: '{count} betaling', other: '{count} betalingen' },
  'finance.pg.ask': { one: 'Waar was dit voor?', other: 'Waar waren deze voor?' },
  'finance.pg.andMore': { one: 'en nog 1', other: 'en nog {count}' },
  'finance.pg.oneNote': {
    one: 'Eén antwoord voor deze betaling.',
    other: 'Eén antwoord voor alle {count}, elk geboekt alsof je hem los beantwoordde.',
  },
  'finance.pg.bound': {
    one: 'De nieuwste betaling wordt nu beantwoord. De rest komt daarna.',
    other: 'De nieuwste {count} worden nu beantwoord. De rest komt daarna.',
  },
  'finance.pg.webOnly':
    'Kies op het web waar deze voor waren. Daar laat je ook de betalingen weg die ergens anders voor waren.',
  'finance.pg.web': 'Sommige ergens anders voor? Op het web openen',
  'finance.pg.done': { one: '1 betaling beantwoord.', other: '{count} betalingen beantwoord.' },
  'finance.pg.refusedHead': {
    one: '1 betaling is niet beantwoord en blijft in Te doen:',
    other: '{count} betalingen zijn niet beantwoord en blijven in Te doen:',
  },
  'finance.pg.refusedRow': '{day} · {amount}: {why}',
  'finance.pg.why.group_changed': 'hij is veranderd sinds deze lijst gemaakt is.',
  'finance.pg.why.document_fits': 'er past een document bij, dus koppel die eerst.',
  'finance.pg.why.cannot_answer': 'dit antwoord past er niet bij.',
  'finance.pg.why.answer_unread': 'in de eigen omschrijving staat niet over welke periode het gaat.',
  'finance.pg.why.not_found': 'hij staat niet meer in de boeken.',
  'finance.pg.why.other': 'hij kon niet zo beantwoord worden.',

  'finance.pg.remember': 'Ook voor nieuwe betalingen van {name}',
  'finance.pg.rememberNoName': 'Ook voor nieuwe betalingen zoals deze',
  'finance.pg.rememberLine':
    'Whombat boekt ze dan zelf. Je ziet ze in Te doen en kunt ze een voor een terugdraaien.',
  'finance.pg.ruleSaved': 'Vanaf nu boekt Whombat nieuwe betalingen van {name} zelf.',
  'finance.pg.ruleSavedNoName': 'Vanaf nu boekt Whombat nieuwe betalingen zoals deze zelf.',

  'finance.pg.card': '{shop} · pin · {day} {time}',
  'finance.pg.cardMoment': 'pin · {when}',
  'finance.pg.last': 'Vorige keer: {answer}',
  'finance.pg.probablyInvoice': 'Waarschijnlijk een factuur van {name}',
  'finance.pg.noInvoiceYet': 'Nog geen factuur van {name} voor deze betaling',
  'finance.pg.ruleWaits.document': 'Je regel zegt {answer}, maar er past een document bij deze',
  'finance.pg.ruleWaits.amount': 'Je regel zegt {answer}, maar deze is veel hoger',
  'finance.pg.ruleWaits.closed_period': 'Je regel zegt {answer}, maar de maand is afgesloten',
  'finance.pg.ruleWaits.before_start': 'Je regel zegt {answer}, maar dit is van vóór de start van je boeken',
  'finance.pg.ruleWaits.answer': 'Je regel zegt {answer}, maar bij deze staat de periode er niet bij',
  'finance.pg.ruleWaits.earlier': 'Je regel zegt {answer}',

  'finance.pg.ruleBooked': {
    one: 'Je regels boekten 1 betaling sinds {day}',
    other: 'Je regels boekten {count} betalingen sinds {day}',
  },
  'finance.pg.seeOnWeb': 'Bekijk ze op het web',

  'finance.ans.receipt_lost': 'Bonnetje kwijt',
  'finance.ans.no_receipt_kind': 'Hier hoort geen bonnetje bij',
  'finance.ans.vat': 'Btw',
  'finance.ans.vpb': 'Vennootschapsbelasting',
  'finance.ans.payroll.net_salary': 'Nettoloon',
  'finance.ans.payroll.payroll_tax': 'Loonheffing',
};
