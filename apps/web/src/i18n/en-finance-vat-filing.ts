/**
 * Finance's VAT return marked filed, its settlement and payment, and *Keep aside for tax* (English source).
 * Kept in its own file so `en-finance.ts` stays well under the line cap.
 */
export const EN_FINANCE_VAT_FILING = {
  // Reports → VAT return: marking it filed
  'fin.vf.markTitle': 'Mark as filed',
  'fin.vf.markLine':
    'When you or your accountant filed this return, mark it here. Whombat files nothing itself.',
  'fin.vf.markButton': 'Mark as filed…',
  'fin.vf.waitsOn': 'Before you mark it filed',
  'fin.vf.block.no_statements': 'No bank statements yet for {account}.',
  'fin.vf.block.before': 'Bank statements for {account} start only on {day}.',
  'fin.vf.block.between': 'A bank statement for {account} is missing between {after} and {before}.',
  'fin.vf.block.after': 'Bank statements for {account} stop on {day}.',
  'fin.vf.block.orConfirm': 'Import one, or confirm it had no movement when you mark the return filed.',
  'fin.vf.block.incompleteImport':
    'A bank statement for {account} ({from} to {to}) isn’t fully imported yet. Let its import finish first.',
  'fin.vf.block.documents': {
    one: '1 document of this period isn’t booked yet.',
    other: '{n} documents of this period aren’t booked yet.',
  },
  'fin.vf.block.review': { one: '1 line to decide first.', other: '{n} lines to decide first.' },
  'fin.vf.block.role': 'The settlement needs an account for “{role}”. Add it in Settings → Accounts.',
  'fin.vf.checkYourself': 'Check these boxes yourself: {boxes}. Whombat works out only the common cases.',
  'fin.vf.forAccountant': {
    one: '1 item for your accountant in this period.',
    other: '{n} items for your accountant in this period.',
  },
  'fin.vf.forYou': {
    one: '1 item to check in this period.',
    other: '{n} items to check in this period.',
  },
  'fin.vf.forAccountantOpen': 'See them',
  'fin.vf.opening':
    'The VAT accounts held amounts from before {day}: {accounts}. Your accountant places them; the settlement leaves them alone.',
  'fin.vf.hand': {
    one: 'A settlement already in your books for this period is counted.',
    other: '{n} settlements already in your books for this period are counted.',
  },
  'fin.vf.preview': 'Whombat drafts this on {day}, for you to approve',
  'fin.vf.previewNothing': 'Nothing to book: the VAT accounts of this period are settled already.',
  'fin.vf.part.vat': 'VAT account',
  'fin.vf.part.settlement': 'To pay or get back',
  'fin.vf.part.rounding': 'Rounding to whole euros',
  'fin.vf.part.difference': 'For your accountant',
  'fin.vf.col.account': 'Account',
  'fin.vf.col.debit': 'Debit',
  'fin.vf.col.credit': 'Credit',
  'fin.vf.unavailable.cash_scheme':
    'Under the cash scheme Whombat doesn’t settle the return from the books. Your accountant does.',
  'fin.vf.unavailable.overlaps': 'A return marked filed for other dates already covers some of these days.',
  'fin.vf.unavailable.settled_undone':
    'A settlement in your books already covers some of these days for another period. Reverse it first.',

  // Reports → VAT return: once filed
  'fin.vf.filed.owner': 'Filed on {day} by you',
  'fin.vf.filed.accountant': 'Filed on {day} by your accountant',
  'fin.vf.filedFiveG': '5g as filed: {amount}',
  'fin.vf.filedNoFiveG': 'Filed without a 5g in Whombat',
  'fin.vf.pay.nothing': 'Nothing to pay',
  'fin.vf.pay.unknown': 'Payment unknown without a 5g',
  'fin.vf.pay.open': 'Not paid yet',
  'fin.vf.pay.part': '{paid} of {amount} paid',
  'fin.vf.pay.paid': 'Paid',
  'fin.vf.get.open': 'Not received yet',
  'fin.vf.get.part': '{paid} of {amount} received',
  'fin.vf.get.paid': 'Received',
  'fin.vf.settled': 'Settled',
  'fin.vf.settlement.draft': 'The settlement waits for your approval.',
  'fin.vf.settlement.posted': 'Settlement booked on {day}.',
  'fin.vf.settlement.none': 'Nothing to book for the settlement.',
  'fin.vf.settlement.rejected':
    'You rejected the settlement. Book it yourself, or mark the return as not filed.',
  'fin.vf.settlement.reversed':
    'The settlement was reversed. Book it yourself, or mark the return as not filed.',
  'fin.vf.undo': 'Not filed after all',
  'fin.vf.undoAsk': 'Mark {period} as not filed?',
  'fin.vf.undoLine':
    'The figures kept as filed go, and a settlement waiting for your approval is withdrawn. A settlement already booked stays in your books. If you mark it filed again, Whombat keeps the figures as they are then.',
  'fin.vf.undoConfirm': 'Not filed after all',
  'fin.vf.correction.next_return':
    'This return changed by {amount} since it was filed. Up to €1,000 can go in your next return.',
  'fin.vf.correction.suppletie':
    'This return changed by {amount} since it was filed. File a correction by {day}.',
  'fin.vf.correction.suppletieNoDay':
    'This return changed by {amount} since it was filed. File a correction within eight weeks of finding the change.',
  'fin.vf.correction.waitAssessment':
    'Pay the extra VAT once the tax office sends its additional assessment.',
  'fin.vf.correction.too_late':
    'This return changed by {amount} since it was filed. It can’t be corrected any more.',
  'fin.vf.late': 'Arrived after this period',
  'fin.vf.lateNote': 'Their VAT goes in the return of the period they arrived in.',
  'fin.vf.lateNoteNextYear':
    'Their VAT goes in the return of the period they arrived in. One that arrived in the next fiscal year stays in this one, and your accountant places its VAT.',
  'fin.vf.lateLine': 'Invoice date {issued} · arrived {arrived}',
  'fin.vf.lateBooked': 'booked on {day}',
  'fin.vf.lateToBook': 'to be booked on {day}',
  'fin.vf.lateNextYear': 'next fiscal year: your accountant places its VAT',
  'fin.vf.lateAsk': 'Invoice date {issued} · added {stored} · say when it arrived',

  // A purchase invoice's page: the day it arrived
  'fin.arr.title': 'When it arrived',
  'fin.arr.ask':
    'Whombat got this invoice on {stored}, after its VAT period ended. Its VAT goes in the return of the period it reached you in. When did it arrive?',
  'fin.arr.askUnknown':
    'Whombat couldn’t find in your mailbox when this invoice reached you, and its VAT period has ended. Its VAT goes in the return of the period it reached you in. When did it arrive?',
  'fin.arr.lookup':
    'Finance is still looking up in your mailbox when this invoice came in. Its VAT goes in the return of that day’s period.',
  'fin.arr.day': 'Arrived on',
  'fin.arr.range': 'Pick a day from its invoice date up to today.',
  'fin.arr.late': 'Arrived on {day}, after its VAT period. It goes in the books on {booked}.',
  'fin.arr.onTime': 'Arrived on {day}, in its VAT period. It goes in the books on its invoice date.',
  'fin.arr.nextYear':
    'Arrived on {day}, in the next fiscal year. It stays in its own year, on its invoice date, and your accountant places its VAT.',
  'fin.arr.change': 'Change',

  // The dialog
  'fin.vf.modalTitle': 'Mark {period} as filed',
  'fin.vf.filedOn': 'Filed on',
  'fin.vf.filedOnRange': 'Pick a day after the period ended, and not later than today.',
  'fin.vf.who': 'Who filed it',
  'fin.vf.byOwner': 'I did',
  'fin.vf.byAccountant': 'My accountant',
  'fin.vf.fiveG': 'Box 5g as filed, in whole euros',
  'fin.vf.fiveGHint': 'From your books: {amount}. A minus is VAT you get back.',
  'fin.vf.wholeEuros': 'Use whole euros.',
  'fin.vf.suspense':
    '{amount} differs from your books. Whombat keeps it apart to sort out with your accountant.',
  'fin.vf.quietTitle': 'Bank accounts without statements to the end',
  'fin.vf.quiet': 'No movement on {account} after {day}',
  'fin.vf.quietNone': 'No movement on {account} in this period',
  'fin.vf.quietHint': 'Whombat keeps this with the filing, for your accountant.',
  'fin.vf.takeInTitle': 'Corrections of earlier returns',
  'fin.vf.takeInMore': '{period}: {amount} paid too little',
  'fin.vf.takeInLess': '{period}: {amount} paid too much',
  'fin.vf.takeInHint':
    'Tick the ones you put in this return. Whombat then counts them here, not again on their own.',
  'fin.vf.quietMissing': 'Confirm each bank account, or import its statements first.',
  'fin.vf.changed': 'Your books changed while this was open. Look at the new figures, then mark it filed.',
  'fin.vf.showNew': 'Show the new figures',
  'fin.vf.manual': 'Boxes filled in by hand',
  'fin.vf.manualHint': 'Leave them empty when you didn’t use them.',
  'fin.vf.note': 'This keeps the figures as filed and drafts the settlement for you to approve.',
  'fin.vf.confirm': 'Mark as filed',

  // For your accountant
  'fin.acct.kind.vat_opening_balance': 'VAT balance from before Whombat',
  'fin.acct.kind.vat_settlement_difference': 'VAT settlement difference',
  'fin.acct.kind.vat_correction': 'Filed VAT return changed',
  'fin.acct.kind.vat_late_document': 'Purchase invoice arrived after its period',
  'fin.acct.vatAccounts': 'Accounts {codes}',
  'fin.acct.vatFiled': '{period} · filed {day}',
  'fin.acct.vatCorrection.next_return': 'Goes in the next return',
  'fin.acct.vatCorrection.suppletie': 'Correction due by {day}',
  'fin.acct.vatCorrection.suppletieNoDay': 'Correction due within eight weeks of finding it',
  'fin.acct.vatCorrection.wait': 'pay after the additional assessment',
  'fin.acct.vatCorrection.too_late': 'Too late to correct',

  // Bank → answer: the payment reference
  'fin.ans.refReads': 'The reference names {what}.',
  'fin.ans.refTax.vat': 'VAT',
  'fin.ans.refTax.payroll_tax': 'payroll tax',
  'fin.ans.refTax.vpb': 'corporate tax',
  'fin.ans.refTax.income_tax': 'income tax',
  'fin.ans.refTax.zvw': 'the Zvw contribution',

  // Overview: keep aside for tax
  'fin.aside.label': 'Keep aside for tax',
  'fin.aside.line': 'Not yours to spend: VAT you owe and tax still to pay.',
  'fin.aside.none': 'Nothing to keep aside right now.',
  'fin.aside.vat': 'VAT {amount}',
  'fin.aside.vatRefund': 'VAT to get back {amount}, not counted',
  'fin.aside.vpb': 'Corporate tax {year} {amount}',
  'fin.aside.income_tax': 'Income tax {year} {amount}',
  'fin.aside.enter': 'Assessments',
  'fin.aside.modalTitle': 'Provisional assessments',
  'fin.aside.modalLine.vpb':
    'Enter what the tax office’s provisional assessment asks for each year. What you paid comes from your books.',
  'fin.aside.modalLine.income_tax':
    'Enter what the provisional assessment asks for each year, and what you paid on it so far.',
  'fin.aside.year': 'Year {year}',
  'fin.aside.amount': 'Assessment',
  'fin.aside.paid': 'Paid so far',
  'fin.aside.paidFromBooks': 'Paid, from your books: {amount}',
  'fin.aside.invalid': 'Type an amount of zero or more.',
} as const;
