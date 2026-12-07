/**
 * Finance's first guesses and answers for many at once (English source): the supplier cards' newer choices, where a
 * suggestion comes from and *Use all suggestions*; the receipts' group and *Business card*; how a receipt was paid on
 * its form; Whombat's reasons for “Which business?”; and the bookings whose VAT is a guess for the accountant. Kept in
 * its own file so `en-finance.ts` stays under the line cap.
 */
export const EN_FINANCE_GUESSES = {
  'fin.sup.c.car': 'Car and fuel',
  'fin.sup.c.marketing': 'Marketing and ads',
  'fin.sup.c.rent': 'Rent',
  'fin.sup.c.food': 'Food and drinks',
  'fin.sup.c.training': 'Training and books',
  'fin.sup.c.freelancers': 'Freelancers and contractors',
  'fin.sup.c.bank_costs': 'Bank costs',
  'fin.sup.c.private': 'Private, not for a business',
  'fin.sup.guess': '{category}?',
  'fin.sup.from.other_business': 'What you chose for it in another business',
  'fin.sup.from.known_supplier': 'A supplier Whombat knows',
  'fin.sup.from.invoice_words': 'From “{word}” on its invoices',
  'fin.sup.use': 'Use',
  'fin.sup.else': 'Something else',
  'fin.sup.private': {
    one: '1 invoice leaves the business as private.',
    other: '{n} invoices leave the business as private.',
  },
  'fin.sup.privateDone': {
    one: '1 invoice taken out of the business as private.',
    other: '{n} invoices taken out of the business as private.',
  },
  'fin.sup.readyN': { one: '1 ready to book', other: '{n} ready to book' },
  'fin.sup.lookN': { one: '1 needs a look', other: '{n} need a look' },
  'fin.sup.suggestions': { one: '1 suggestion ready', other: '{n} suggestions ready' },
  'fin.sup.checkAll': 'Check and use all',
  'fin.sup.useAll': { one: 'Use 1 suggestion', other: 'Use {n} suggestions' },
  'fin.sup.useAllLine': 'Untick any that aren’t right; they stay for you to choose.',
  'fin.sup.useAllDone': { one: '1 supplier done.', other: '{n} suppliers done.' },
  'fin.sup.refused': 'Not used, look at them again: {names}.',
  'fin.rg.title': { one: '1 receipt · How was it paid?', other: '{n} receipts · How were they paid?' },
  'fin.rg.line': 'The bank shows no payment of these.',
  'fin.rg.leaveOut': 'Untick the ones paid another way: they stay in To do.',
  'fin.rg.card': 'Business card',
  'fin.rg.own': 'My own money',
  'fin.rg.cash': 'Cash',
  'fin.rg.cardNote':
    'Business card waits for each receipt’s own card payment in the bank and shows it when it comes in.',
  'fin.rg.fuelVat': {
    one: '1 fuel receipt. Paid with your own money? Then you don’t get the VAT on this fuel back.',
    other: '{n} fuel receipts. Paid with your own money? Then you don’t get the VAT on these back.',
  },
  'fin.rg.pick': 'Leave some out',
  'fin.rg.showAll': { one: 'Show 1 receipt', other: 'Show all {n}' },
  'fin.rg.close': 'Close the list',
  'fin.rg.ticked': '{n} of {total} ticked',
  'fin.rg.noneTicked': 'Tick at least one receipt.',
  'fin.rg.more': { one: '1 more asks after these.', other: '{n} more ask after these.' },
  'fin.rg.done': { one: '1 receipt answered.', other: '{n} receipts answered.' },
  'fin.rg.refused': {
    one: '1 receipt changed and stays in the list.',
    other: '{n} receipts changed and stay in the list.',
  },
  'fin.item.card': 'Business card',
  'fin.item.said.card': 'You said the business card paid it; no card payment came in yet.',
  'fin.item.said.own_money': 'You said you paid it with your own money.',
  'fin.item.said.cash': 'You said you paid it in cash.',
  'fin.rc.paidWith': 'How was it paid?',
  'fin.rc.paidWith.unknown': 'Not sure',
  'fin.rc.paidWith.card': 'Business card',
  'fin.rc.paidWith.own_money': 'My own money',
  'fin.rc.paidWith.cash': 'Cash',
  'fin.rc.paidWithHint':
    'Business card waits for this receipt’s own card payment in the bank. Not sure: Whombat asks once the bank shows none.',
  'fin.why.title': 'Why Whombat thinks so',
  'fin.why.paid_from': { one: 'Paid from {business}’s account', other: '{n} paid from {business}’s account' },
  'fin.why.billed_to': { one: 'Sent to {business}’s address', other: '{n} sent to {business}’s address' },
  'fin.why.earlier_invoices': {
    one: 'Its earlier invoice went to {business}',
    other: 'Its {n} earlier invoices went to {business}',
  },
  'fin.why.addressed_to_person': {
    one: 'Addressed to a person, not a business',
    other: '{n} addressed to a person, not a business',
  },
  'fin.why.earlier_private': {
    one: 'Its earlier invoice was private',
    other: 'Its {n} earlier invoices were private',
  },
  'fin.vatGuesses': {
    one: '1 booking’s VAT is a guess for your accountant to check.',
    other: '{n} bookings’ VAT is a guess for your accountant to check.',
  },
  'fin.vatGuessesOwn': {
    one: '1 booking’s VAT is a guess for you to check.',
    other: '{n} bookings’ VAT is a guess for you to check.',
  },
  'fin.acct.vatGuess': 'VAT is a guess',
} as const;
