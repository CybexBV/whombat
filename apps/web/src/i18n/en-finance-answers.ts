/**
 * Finance quick answers, For your accountant report and waiting-line reminder copy (English source).
 * Kept in its own file so `en-finance.ts` stays well under the line cap.
 */
export const EN_FINANCE_ANSWERS = {
  // Live `look` reasons (C1)
  'fin.look.document_unbooked':
    'A document that fits this payment isn’t booked yet: book it first, then pay it here.',
  'fin.look.invoice_booked_use_pays':
    'An invoice that fits this payment is booked and open: use Pays an invoice.',
  'fin.look.vat_not_eur': 'These books aren’t in euros, so Whombat can’t compare this with your VAT.',
  'fin.look.vat_no_returns_answer': 'This business doesn’t file VAT returns: is this VAT?',
  'fin.look.vat_period_before_start': 'Whombat has no VAT figures for this period.',
  'fin.look.vat_incomplete': 'The VAT for {period} isn’t complete in your books yet.',
  'fin.look.vat_already_paid': 'This period’s VAT seems paid already.',
  'fin.look.vat_amount_differs':
    'This differs from the VAT for {period} in your books: check the period, or book it yourself.',
  'fin.look.current_account_limit':
    'Above {limit} on 31 December (the standard limit; yours can be higher), counting all your and your partner’s BVs together, the excess is usually taxed as your income: check with your accountant.',
  'fin.look.payroll_exceeds_balance': 'This is more than the payroll still owes ({room}).',
  'fin.look.payroll_another_draft_first': 'Another payroll suggestion already takes this balance.',
  'fin.look.payroll_period_paid.net_salary': 'This period’s net salary seems paid already.',
  'fin.look.payroll_period_paid.payroll_tax': 'This period’s payroll tax seems paid already.',
  'fin.look.payroll_period_paid.pension': 'This period’s pension seems paid already.',
  'fin.look.payroll_period_exceeds': 'This is more than {period} still owes.',

  // Non-blocking ready notes (C1)
  'fin.readyNote.current_account_owe': '{before} → {after} you owe the BV',
  'fin.readyNote.current_account_owed': '{before} → {after} the BV owes you',
  'fin.readyNote.current_account_zero': '{before} → {after}',
  'fin.readyNote.current_account_interest':
    'Above €17,500 the tax office expects interest on it for the whole year: check with your accountant.',
  'fin.readyNote.incoming_not_counted_vat': 'If this is a sale, its VAT isn’t counted yet',

  // Draft origin subtitles (C1)
  'fin.todo.origin.for_accountant': '{day} · Your accountant decides where this goes',
  'fin.todo.origin.decide_later': '{day} · It waits in To do until you decide',
  'fin.bank.origin.for_accountant': 'Your accountant decides where this goes',
  'fin.bank.origin.decide_later': 'It waits in To do until you decide',
  'fin.todo.origin.answerDetail': '{day} · {detail}',
  'fin.ans.refLabel': 'Reference: {ref}',

  // Quick answer labels, buttons and modal copy
  'fin.ans.action': 'Something else…',
  'fin.ans.title': 'What was this for?',
  'fin.ans.loading': 'Loading answers…',
  'fin.ans.empty': 'No quick answers are available for this payment.',
  'fin.ans.for_accountant': 'To sort out with my accountant',
  'fin.ans.decide_later': 'Decide later',
  'fin.ans.for_accountant.inBiz': 'To sort out with my accountant ({business})',
  'fin.ans.decide_later.inBiz': 'Decide later ({business})',
  'fin.ans.own_transfer': 'Between my own accounts',
  'fin.ans.vat': 'VAT',
  'fin.ans.vpb': 'Corporate tax (VPB)',
  'fin.ans.payroll': 'Payroll',
  'fin.ans.money_to_you': 'Money I took for myself',
  'fin.ans.money_from_you': 'Money I put in',
  'fin.ans.money_to_you.hint': 'Private withdrawal (your income tax and Zvw too).',
  'fin.ans.money_from_you.hint': 'Private deposit (your income tax and Zvw refunds too).',
  'fin.ans.current_account': 'Money between me and {business}',
  'fin.ans.myBusiness': 'my business',
  'fin.ans.current_account.taxHint': 'Your own income tax, paid by the BV',
  'fin.ans.for_accountant.hint': 'Your accountant decides where this goes.',
  'fin.ans.decide_later.hint': 'It waits in To do until you decide.',
  'fin.ans.own_transfer.hint': 'Money moving between accounts of this business.',
  'fin.ans.otherBusinessNote':
    'Money between your own businesses: choose To sort out with my accountant, unless it pays an invoice between them (Pays an invoice).',
  'fin.ans.otherBusinessNoteDecide':
    'Money between your own businesses goes to Decide later, unless it pays an invoice between them (Pays an invoice).',
  'fin.ans.unconfirmedFormNote':
    'Confirm this business’s legal form in Settings → Finance to see form-specific answers.',
  'fin.ans.unbookedDocNote':
    'A document that fits this payment isn’t booked yet: book it first, then pay it here.',
  'fin.ans.missingRole': 'Set the “{role}” role on one open account in Settings → Finance → Accounts first.',
  'fin.ans.skippedRole':
    'You skipped “{role}”: unskip it in Settings → Finance → Accounts to use this answer.',
  'fin.ans.taxWarning':
    'Only the tax itself. Interest, a fine or dividend tax: To sort out with my accountant.',
  'fin.ans.vpbWarning':
    'Only this BV’s own corporate tax, paid to the tax office (in a fiscal unity for corporate tax the parent pays it).',
  'fin.ans.taxOfficeAssessmentHint':
    'Check the reference on the assessment: corporate tax is the BV’s, income tax is yours.',
  'fin.ans.vat.period': 'VAT period',
  'fin.ans.vat.matches5g': 'Matches this period’s VAT return',
  'fin.ans.vpb.year': 'Fiscal year',
  'fin.ans.vpb.custom': 'Broken or long fiscal year',
  'fin.ans.vpb.from': 'Starts on',
  'fin.ans.vpb.to': 'Ends on',
  'fin.ans.payroll.part': 'What does this pay?',
  'fin.ans.payroll.net_salary': 'Net salary',
  'fin.ans.payroll.payroll_tax': 'Payroll tax',
  'fin.ans.payroll.pension': 'Pension',
  'fin.ans.payroll.period': 'Payroll period',
  'fin.ans.payroll.bookRunFirst': 'Book the payroll run first',
  'fin.ans.payroll.bookRunFirstPeriod': 'Book the payroll run first ({period} is still a draft)',
  'fin.ans.payroll.exceedsRoom': 'This is more than the payroll still owes ({room})',
  'fin.ans.payroll.exceedsRoomOpening': 'This is more than the payroll still owes',
  'fin.ans.payroll.useAccountant': 'Choose To sort out with my accountant instead.',
  'fin.ans.payroll.useDecideLater': 'Use Decide later instead.',
  'fin.ans.payroll.noAccount': 'No open payroll liability account in your chart.',
  'fin.ans.payroll.matchesRoom': 'Matches what is owed',
  'fin.ans.payroll.eenmanszaakNote': 'For employees only. Money for yourself is Money I took for myself.',
  'fin.ans.current_account.confirm':
    'Only money between you and the BV on your current account. Taking money this way instead of a salary doesn’t avoid the customary salary (gebruikelijk loon) the tax office expects of you. Not a salary, which belongs in a payroll run, and not a dividend. If this is a dividend, it needs a shareholders’ resolution and the board’s payout test, and the dividend tax is filed and paid within a month of making it available: tell your accountant.',
  'fin.ans.current_account.balanceLabel': 'Balance after this payment',
  'fin.ans.submit': 'Use this answer',
  'fin.ans.confirmCurrentAccount': 'Confirm and draft',
  'fin.ans.draftOnQuestion': 'Drafted for {business}',

  // Overview & VAT return notes (C1)
  'fin.fig.waitingPayments': {
    one: '1 payment waits for your accountant or for you: this result can still change.',
    other: '{n} payments wait for your accountant or for you: this result can still change.',
  },
  'fin.fig.beforeCorporateTax': 'before corporate tax, which your accountant books',
  'fin.fig.vatIncomingWaiting': {
    one: '1 incoming payment isn’t booked yet: if it is a sale, this VAT can still change',
    other: '{n} incoming payments aren’t booked yet: if they are sales, this VAT can still change',
  },
  'fin.fig.vatIncomingOther': {
    one: '1 incoming payment is booked as private, current account or own transfer: if it is a sale, this VAT can still change',
    other:
      '{n} incoming payments are booked as private, current account or own transfer: if any is a sale, this VAT can still change',
  },

  // To do bank filter & draft reject
  'fin.todo.onlyBank': 'Only waiting payments',
  'fin.todo.reject': 'Reject',

  // Reports → For your accountant
  'fin.rep.seg.accountant': 'For your accountant',
  'fin.acct.title': 'For your accountant',
  'fin.acct.empty': 'Nothing waiting for your accountant in this period.',
  'fin.acct.suspenseZero': 'Suspense is zero: check that these lines are cleared.',
  'fin.acct.pairedByAmount': 'Lines on suspense and clearing bookings are paired by amount.',
  'fin.acct.col.date': 'Date',
  'fin.acct.col.what': 'What',
  'fin.acct.col.detail': 'Detail',
  'fin.acct.col.amount': 'Amount',
  'fin.acct.kind.suspense_open': 'Waiting on suspense',
  'fin.acct.kind.suspense_unpaired_memorial': 'Clearing without a waiting payment',
  'fin.acct.kind.tax_answer': 'Tax payment',
  'fin.acct.kind.payroll_answer': 'Payroll payment',
  'fin.acct.kind.current_account_movement': 'Current account',
  'fin.acct.kind.private_movement': 'Private',
  'fin.acct.kind.payroll_debit_balance': 'Payroll liability debit balance',
  'fin.acct.kind.vpb_debit_balance': 'Corporate tax paid ahead or refund',
  'fin.acct.kind.vat_debit_balance': 'VAT paid ahead or refund',
  'fin.acct.kind.left_behind_role_balance': 'Left-behind account balance',
  'fin.acct.kind.bv_account_on_eenmanszaak': 'BV account on eenmanszaak',
  'fin.acct.kind.unpaired_transit_leg': 'Unpaired own-transfer leg',
  'fin.acct.kind.non_bank_transit': 'Non-bank booking on transit',
  'fin.acct.kind.uncovered_ignored_transfer': 'Set-aside own transfer',
  'fin.acct.kind.posted_answer_matches_invoice': 'Booked payment fits open invoice',
  'fin.acct.kind.lookalike_booked_documents': 'Look-alike booked documents',
  'fin.acct.kind.stale_receipt_item': 'Unpaid receipt older than a month',
  'fin.acct.kind.stale_open_item_anomaly': 'Open item older than a month',
  'fin.acct.kind.statement_gap': 'Bank statement balance gap',
  'fin.acct.kind.closed_month_new_line': 'Unbooked bank line in closed month',
  'fin.acct.kind.stale_foreign_new_line': 'Unbooked foreign-currency bank line',
  'fin.acct.note.unpairedMemorial':
    'This booking of your accountant clears a payment that isn’t on suspense: check it.',
  'fin.acct.note.paidAhead': 'paid ahead or a refund to come: your accountant settles it',
  'fin.acct.note.reverseAndPay': 'reverse the answer, then Pays an invoice',
  'fin.acct.note.uncoveredIgnored': 'set aside, but no booking on {account} covers it: restore it',
  'fin.acct.note.closedMonth': 'not booked, month closed: reopen the month to answer it',
  'fin.acct.note.foreign': 'not booked, in another currency: book it with its rate',
  'fin.acct.note.ref': 'Ref {ref}',
  'fin.acct.note.period': 'Period {period}',
  'fin.acct.note.entry': 'Entry {entry}',
  'fin.acct.note.account': '{code} {name}',
} as const;
