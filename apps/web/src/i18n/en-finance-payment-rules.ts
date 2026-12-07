/**
 * Finance's payment groups, the owner's rules and the money-in answers (English source): a party's waiting payments as
 * one group on To do, “Also for new payments from {party}”, what the rules booked with Undo, Settings → Finance → “What
 * Whombat does by itself”, the hints on a waiting payment, the invoice it waits for, and the two money-in answers. Kept
 * in its own file so `en-finance.ts` stays under the line cap.
 */
export const EN_FINANCE_PAYMENT_RULES = {
  // A party's waiting payments as one group on To do
  'fin.pr.group': {
    one: '{name} · 1 payment · {total} · {months}',
    other: '{name} · {n} payments · {total} · {months}',
  },
  'fin.pr.groupNoName': { one: '1 payment · {total} · {months}', other: '{n} payments · {total} · {months}' },
  'fin.pr.groupLine': 'One answer for all of them.',
  'fin.pr.showAll': { one: 'Show the payment', other: 'Show all {n}' },
  'fin.pr.pick': 'Choose which',
  'fin.pr.close': 'Close the list',
  'fin.pr.ticked': '{n} of {total} ticked',
  'fin.pr.noneTicked': 'Tick at least one payment to answer.',
  'fin.pr.answerAll': { one: 'What was this for?', other: 'What were these for?' },
  'fin.pr.remember': 'Also for new payments from {name}',
  'fin.pr.rememberNoName': 'Also for new payments like these',
  'fin.pr.rememberLine': 'Whombat books them by itself. You see them on To do and can undo each one.',
  'fin.pr.done': { one: 'Answered 1 payment.', other: 'Answered {n} payments.' },
  'fin.pr.ruleSaved': 'From now on Whombat books new payments from {name} by itself.',
  'fin.pr.ruleSavedNoName': 'From now on Whombat books new payments like these by itself.',
  'fin.pr.notRemembered':
    'Answered. Whombat can’t book this answer by itself, so new payments still ask you.',
  'fin.pr.refusedHead': {
    one: '1 payment wasn’t answered and stays in To do:',
    other: '{n} payments weren’t answered and stay in To do:',
  },
  'fin.pr.refusedRow': '{day} · {amount}: {why}',
  'fin.pr.why.group_changed': 'it changed since this list was made.',
  'fin.pr.why.document_fits': 'a document fits it, so pair them first.',
  'fin.pr.why.cannot_answer': 'this answer doesn’t fit it.',
  'fin.pr.why.answer_unread': 'its own words don’t say which period.',
  'fin.pr.why.not_found': 'it isn’t in the books any more.',

  // What a waiting payment's row knows
  'fin.pr.card': '{shop} · card · {day} {time}',
  'fin.pr.cardMoment': 'card · {when}',
  'fin.pr.last': 'Last time: {answer}',
  'fin.pr.probablyInvoice': 'Probably a {name} invoice',
  'fin.pr.noInvoiceYet': 'No invoice from {name} for this payment yet',
  'fin.pr.ruleWaits.document': 'Your rule says {answer}, but a document fits this one',
  'fin.pr.ruleWaits.amount': 'Your rule says {answer}, but this one is much larger',
  'fin.pr.ruleWaits.closed_period': 'Your rule says {answer}, but its month is closed',
  'fin.pr.ruleWaits.before_start': 'Your rule says {answer}, but it’s from before your books start',
  'fin.pr.ruleWaits.answer': 'Your rule says {answer}, but this one doesn’t say its period',
  'fin.pr.ruleWaits.earlier': 'Your rule says {answer}',
  'fin.pr.addInvoice': 'Add the invoice',
  'fin.pr.noInvoice': 'There is no invoice',

  // Quiet lines on To do
  'fin.pr.ruleBooked': {
    one: 'Your rules booked 1 payment since {day}',
    other: 'Your rules booked {n} payments since {day}',
  },
  'fin.pr.selfBooked': {
    one: 'Whombat booked 1 payment by itself since {day}',
    other: 'Whombat booked {n} payments by itself since {day}',
  },
  'fin.pr.seeThem': { one: 'See it', other: 'See them' },
  'fin.pr.waits': { one: '1 payment waits for its invoice', other: '{n} payments wait for their invoice' },
  'fin.pr.waitsLine': 'Whombat waits two weeks for an invoice before it asks you.',
  'fin.pr.asksOn': 'Asks on {day}',
  'fin.pr.hide': 'Hide',

  // What the rules booked
  'fin.pr.bookedTitle': 'What Whombat booked by itself',
  'fin.pr.bookedLine':
    'Everything Whombat booked by itself, newest first: what your rules answered, payments it paired with their invoice, tax payments whose reference says what they are, salaries your accountant books and money between your own accounts. Undo puts a payment back in To do. Your rules stay.',
  'fin.pr.bookedEmpty': 'Whombat hasn’t booked anything by itself yet.',
  'fin.pr.paired': 'Paired with invoice {number}',
  'fin.pr.pairedNoNumber': 'Paired with its invoice',
  'fin.pr.sure.vat': 'VAT for {period}',
  'fin.pr.sure.vatRefund': 'VAT refund for {period}',
  'fin.pr.sure.vpb': 'Corporate tax {period}',
  'fin.pr.sure.payrollTax': 'Payroll tax for {period}',
  'fin.pr.sure.payrollTaxAccountant': 'Payroll tax for {period} · for your accountant',
  'fin.pr.sure.dividendAccountant': 'Dividend tax for {period} · for your accountant',
  'fin.pr.sure.netSalaryAccountant': 'Net salary for {period} · for your accountant',
  'fin.pr.sure.ownTransfer': 'Between your own accounts',
  'fin.pr.undo': 'Undo',
  'fin.pr.undone': 'Taken back',
  'fin.pr.closedMonth': 'Its month is closed',
  'fin.pr.undoDone': 'Taken back. The payment is in To do again.',

  // Settings → Finance → What Whombat does by itself
  'fin.pr.setTitle': 'What Whombat does by itself',
  'fin.pr.setLine':
    'Payments Whombat books by itself: the ones your rules answer, a payment that surely pays a booked invoice (the exact amount, from that supplier, and nothing else fits), and a payment to or from the tax office whose reference says what it is. Stopping a rule keeps what it booked.',
  'fin.pr.setEmpty':
    'Nothing yet. When you answer a payment, tick “Also for new payments from …” and Whombat books that party’s new payments for you.',
  'fin.pr.out': 'Money out',
  'fin.pr.in': 'Money in',
  'fin.pr.uses': { one: 'Booked 1 payment · last on {day}', other: 'Booked {n} payments · last on {day}' },
  'fin.pr.unused': 'Hasn’t booked anything yet',
  'fin.pr.stopped': 'Stopped on {day}',
  'fin.pr.stop': 'Stop',
  'fin.pr.stopDone': 'Stopped. New payments from {name} ask you again.',
  'fin.pr.unknownParty': 'this party',
  'fin.pr.seeBooked': 'See what Whombat booked by itself',

  // Money in
  'fin.ans.customer_paid': 'A customer paid (the invoice isn’t in Whombat)',
  'fin.ans.customer_paid.hint': 'Booked as turnover. Choose the VAT on it.',
  'fin.ans.customer_paid.rate': 'VAT on this payment',
  'fin.ans.customer_paid.unknown': 'I don’t know',
  'fin.ans.customer_paid.unknownHint': 'Your accountant sorts it out.',
  'fin.ans.supplier_refund': 'A refund from a supplier',
  'fin.ans.supplier_refund.hint': 'Booked back on a category, without VAT. Your accountant checks it.',
} as const;
