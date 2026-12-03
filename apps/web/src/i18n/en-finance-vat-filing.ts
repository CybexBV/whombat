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
  'fin.vf.block.documents': {
    one: '1 document of this period isn’t booked yet.',
    other: '{n} documents of this period aren’t booked yet.',
  },
  'fin.vf.block.review': { one: '1 line to decide first.', other: '{n} lines to decide first.' },
  'fin.vf.block.role': 'The settlement needs an account for “{role}”. Add it in Settings → Accounts.',
  'fin.vf.checkYourself': 'Check boxes {boxes} yourself: Whombat works out only the common cases.',
  'fin.vf.forAccountant': {
    one: '1 item for your accountant in this period.',
    other: '{n} items for your accountant in this period.',
  },
  'fin.vf.forAccountantOpen': 'See them',
  'fin.vf.opening':
    'The VAT accounts held {amount} from before {day}. Your accountant places it; the settlement leaves it alone.',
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

  // Reports → VAT return: once filed
  'fin.vf.filed.owner': 'Filed on {day} by you',
  'fin.vf.filed.accountant': 'Filed on {day} by your accountant',
  'fin.vf.filedFiveG': '5g as filed: {amount}',
  'fin.vf.filedNoFiveG': 'Filed without a 5g in Whombat',
  'fin.vf.pay.nothing': 'Nothing to pay',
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
  'fin.vf.undo': 'Not filed after all',
  'fin.vf.correction.next_return':
    'This return changed by {amount} since it was filed. Up to €1,000 can go in your next return.',
  'fin.vf.correction.suppletie':
    'This return changed by {amount} since it was filed. File a correction by {day}.',
  'fin.vf.correction.too_late':
    'This return changed by {amount} since it was filed. It can’t be corrected any more.',
  'fin.vf.late': 'Arrived after this period',
  'fin.vf.lateNote': 'Their VAT goes in the return of the period they arrived in.',
  'fin.vf.lateLine': 'Invoice date {issued} · arrived {arrived}',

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
} as const;
