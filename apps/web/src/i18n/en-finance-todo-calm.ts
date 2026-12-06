/**
 * A calm To do and one question at a time (English source): the main button of a row and its ⋯ menu, the folded
 * sections with their counts, the line that sums up what to set up and the next VAT returns, and the walk *Start*
 * opens. Kept in its own file so `en-finance.ts` stays under the line cap.
 */
export const EN_FINANCE_TODO_CALM = {
  'fin.calm.more': 'More answers',
  'fin.calm.whatFor': 'What was this for?',
  'fin.calm.paysInvoice': 'Pays invoice {number}',
  'fin.calm.show': 'Show',
  'fin.calm.hide': 'Hide',
  'fin.calm.showAll': { one: 'Show it', other: 'Show all {n}' },
  'fin.calm.fewer': 'Show fewer',
  'fin.calm.suppliers': { one: '1 supplier', other: '{n} suppliers' },
  'fin.calm.invoices': { one: '1 invoice', other: '{n} invoices' },
  'fin.calm.documents': { one: '1 document', other: '{n} documents' },
  'fin.calm.groups.title': 'Which business?',
  'fin.calm.groups': { one: '1 group', other: '{n} groups' },
  'fin.calm.upNext': 'Coming up',
  'fin.calm.setup': { one: '1 thing to set up', other: '{n} things to set up' },
  'fin.calm.vatDue': '{period} return due {day}',
  'fin.calm.vatDueOf': '{business}: {period} return due {day}',
  'fin.calm.vatBefore': { one: '1 thing before it', other: '{n} things before it' },
  'fin.calm.vatClear': 'nothing before it',
  'fin.calm.oneByOne': 'One at a time',
  'fin.calm.review.progress': '{i} of about {n}',
  'fin.calm.review.minutes': { one: 'about 1 minute left', other: 'about {n} minutes left' },
  'fin.calm.review.skip': 'Skip',
  'fin.calm.review.back': 'Back',
  'fin.calm.review.toList': 'Back to the list',
  'fin.calm.review.loading': 'Getting your questions ready…',
  'fin.calm.review.bookAll': { one: '1 ready to book', other: '{n} ready to book' },
  'fin.calm.review.bookAllLine': 'Checked and balanced. One press books them all.',
  'fin.calm.review.andMore': { one: 'and 1 more', other: 'and {n} more' },
  'fin.calm.review.done': 'All done for now',
  'fin.calm.review.doneLine': 'Nothing else needs you right now.',
  'fin.calm.review.later': 'Left for later',
  'fin.calm.review.skipped': { one: 'You skipped 1.', other: 'You skipped {n}.' },
  'fin.calm.review.unpaid': {
    one: '1 sales invoice waits for its payment. A later bank statement will show it.',
    other: '{n} sales invoices wait for their payment. A later bank statement will show them.',
  },
  'fin.calm.review.arriving': {
    one: '1 purchase waits while Whombat looks up when its email came in.',
    other: '{n} purchases wait while Whombat looks up when their emails came in.',
  },
  'fin.calm.review.again': 'Go through the skipped ones',
} as const;
