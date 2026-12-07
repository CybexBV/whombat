/**
 * English words for Finance's money picture, completeness, period readiness checklist, and simplified Reports.
 * Kept in its own file so `en-finance.ts` stays well under the line cap.
 */
export const EN_FINANCE_MONEY_PICTURE = {
  // Money picture row above Overview's business cards
  'fin.mp.label': 'Money picture',
  'fin.mp.spendable': 'Yours to spend',
  'fin.mp.keepAside': 'Keep aside',
  'fin.mp.comingIn': 'Coming in',
  'fin.mp.why': 'Why?',
  'fin.mp.hideWhy': 'Hide',
  'fin.mp.asOf': 'Bank balance on {day}',
  'fin.mp.stale': 'Bank balance from {day}',
  'fin.mp.addNewerStatementsStart': 'Add newer statements',
  'fin.mp.accountsNotCounted': {
    one: '{n} account without statements isn’t counted',
    other: '{n} accounts without statements aren’t counted',
  },
  'fin.mp.notCounted': 'Not counted yet: {names} (no bank balance)',
  'fin.mp.noStatements': 'Add bank statements to see what you can spend',
  'fin.mp.noBank': 'Add a bank account to see what you can spend',
  'fin.mp.foreignOnly': 'No euro balance',
  'fin.mp.foreignOnlyCur': 'No {currency} balance',
  'fin.mp.addStatements': 'Add statements',
  'fin.mp.keepAsideNone': 'Nothing to keep aside right now',
  'fin.mp.keepAsideExact': 'VAT and tax bills',
  'fin.mp.keepAsideVatOnly': 'VAT owed',
  'fin.mp.keepAsideTaxOnly': 'Tax bills',
  'fin.mp.estimateSub': 'Includes about {amount}, a rough estimate until your tax bill arrives',
  'fin.mp.estimateOnly': 'About {amount}, a rough estimate until your tax bill arrives',
  'fin.mp.vatRefundNote': '{amount} VAT to claim back (not counted)',
  'fin.mp.comingInNone': 'No open sales invoices',
  'fin.mp.comingInCount': {
    one: '{n} open invoice',
    other: '{n} open invoices',
  },
  'fin.mp.comingInLate': {
    one: '{n} late',
    other: '{n} late',
  },
  // Why? unfolded breakdown
  'fin.mp.whyTitle': 'How this adds up',
  'fin.mp.whyBank': 'Bank balance on {day}',
  'fin.mp.whyBankUnknown': 'Bank balance',
  'fin.mp.whyMinusVat': 'VAT owed',
  'fin.mp.whyMinusTaxBills': 'Tax bills',
  'fin.mp.whyMinusEstimateVpb': 'Rough corporate-tax estimate (until your tax bill arrives)',
  'fin.mp.whyMinusEstimateIb': 'Rough income-tax estimate (until your tax bill arrives)',
  'fin.mp.whyMinusEstimateMixed': 'Rough tax estimate (until your tax bill arrives)',
  'fin.mp.whyMinusBillsSoon': 'Bills due within 30 days',
  'fin.mp.whyMinusBillsAll': 'Open purchase invoices',
  'fin.mp.whyTotal': 'Yours to spend',
  'fin.mp.whyNeverCounted':
    'Open sales invoices, supplier refunds and VAT to claim back are never added to what you can spend.',
  'fin.mp.whyBillsLater': 'Another {amount} in bills is due later than 30 days.',
  'fin.mp.whyForeign': 'Not in {currency}: {balances}',
  'fin.mp.whyOtherBiz': 'Shown in its own currency on its card: {names}',
  'fin.mp.whyMissingStatements': {
    one: '{n} account has no statements yet, so its money isn’t counted.',
    other: '{n} accounts have no statements yet, so their money isn’t counted.',
  },
  'fin.mp.whyNoStatements': 'No bank statements yet.',
  'fin.mp.whyNoStatementsOf':
    '{name} has no bank statements yet, so its money, tax and bills aren’t in this sum.',
  'fin.mp.whyNoBank': 'No bank account yet.',
  'fin.mp.whyNoBankOf': '{name} has no bank account yet, so its money, tax and bills aren’t in this sum.',
  'fin.mp.whyForeignOnly': 'Only bank accounts in another currency.',
  'fin.mp.whyForeignOnlyOf':
    '{name} has only bank accounts in another currency, so its money, tax and bills aren’t in this sum.',
  'fin.mp.fromBooksPart': '{amount} from the books',
  'fin.mp.whyBankGap': 'Your bank balance and books differ by {amount}.',
  'fin.mp.whyWaitingPayments': {
    one: '{n} payment still waits to be explained.',
    other: '{n} payments still wait to be explained.',
  },
  'fin.mp.whyVatToDecide': {
    one: '{n} VAT line still needs a decision.',
    other: '{n} VAT lines still need a decision.',
  },
  // Business card details fold, tax bills button & foreign-only bank balance
  'fin.mp.taxBillsBtn': 'Tax bills',
  'fin.mp.cardWhy': 'Why?',
  'fin.mp.cardWhyHide': 'Hide details',
  'fin.mp.foreignOn': '{amount} · on {day}',
  'fin.mp.foreignNoStatements': '{currency} · no statements yet',
  'fin.mp.setAsideEstimate': 'about {amount}, a rough estimate until your tax bill arrives',
  // Complete up to
  'fin.complete.upTo': 'Complete up to {day}',
  'fin.complete.none': 'Not complete yet',
  'fin.complete.block.before_start': 'Books haven’t started yet',
  'fin.complete.block.no_bank_account': 'Add a bank account first',
  'fin.complete.block.no_statements': 'Add bank statements first',
  'fin.complete.block.no_statementsAccount': 'Add statements for {account}',
  'fin.complete.block.statement_gap': 'Statements have a gap',
  'fin.complete.block.statement_gapAccount': 'Statements for {account} have a gap',
  'fin.complete.block.statements_end': 'Statements stop on {day}',
  'fin.complete.block.statements_endAccount': 'Statements for {account} stop on {day}',
  'fin.complete.block.set_aside_payments': {
    one: '{n} payment waits for your accountant (from {day})',
    other: '{n} payments wait for your accountant (from {day})',
  },
  'fin.complete.block.set_aside_paymentsLater': {
    one: '{n} payment waits until you decide (from {day})',
    other: '{n} payments wait until you decide (from {day})',
  },
  'fin.complete.block.unrouted_documents': {
    one: '{n} document waits for “Which business?” (from {day})',
    other: '{n} documents wait for “Which business?” (from {day})',
  },
  'fin.complete.block.unexplained_payments': {
    one: '{n} payment not explained (from {day})',
    other: '{n} payments not explained (from {day})',
  },
  'fin.complete.block.waiting_documents': {
    one: '{n} document waits (from {day})',
    other: '{n} documents wait (from {day})',
  },
  // Ready for your accountant checklist (Overview & VAT return)
  'fin.ready.title': 'Ready for your accountant · {period}',
  'fin.ready.titleOwn': 'Ready to file · {period}',
  'fin.ready.due': 'Return due {day}',
  'fin.ready.filed': 'Return marked filed',
  'fin.ready.statusReady': 'Ready',
  'fin.ready.statusNotReady': 'Needs attention',
  'fin.ready.statementsOk': 'Statements through {day}',
  'fin.ready.statementsMissing': 'Statements missing before {day}',
  'fin.ready.noBank': 'No bank account yet',
  'fin.ready.paymentsOk': 'Every payment explained',
  'fin.ready.paymentsWait': {
    one: '{n} payment not explained',
    other: '{n} payments not explained',
  },
  'fin.ready.setAsidePayments': {
    one: '{n} payment waits for your accountant',
    other: '{n} payments wait for your accountant',
  },
  'fin.ready.setAsidePaymentsLater': {
    one: '{n} payment waits until you decide',
    other: '{n} payments wait until you decide',
  },
  'fin.ready.docsOk': 'No documents waiting',
  'fin.ready.docsWait': {
    one: '{n} document waits',
    other: '{n} documents wait',
  },
  'fin.ready.unroutedDocs': {
    one: '{n} document still asks “Which business?”',
    other: '{n} documents still ask “Which business?”',
  },
  'fin.ready.vatLinesWait': {
    one: '{n} VAT line to decide',
    other: '{n} VAT lines to decide',
  },
  'fin.ready.diffOk': 'Matches your accountant’s figures',
  'fin.ready.diffWait': {
    one: '{n} difference with your accountant’s figures',
    other: '{n} differences with your accountant’s figures',
  },
  'fin.ready.diffNone': 'No accountant’s figures imported yet',
  'fin.ready.vatGuesses': {
    one: '{n} booking’s VAT is a guess for your accountant to check',
    other: '{n} bookings’ VAT is a guess for your accountant to check',
  },
  'fin.ready.vatGuessesOwn': {
    one: '{n} booking’s VAT is a guess for you to check',
    other: '{n} bookings’ VAT is a guess for you to check',
  },
  'fin.ready.downloadPackage': 'Download package',
  'fin.ready.downloadPackagePeriod': 'Download package ({dates})',
  'fin.ready.openTodo': 'Open To do',
  'fin.ready.openCompare': 'Compare',
  'fin.ready.openImport': 'Import',
  'fin.ready.openVatReturn': 'Open the VAT return',
  'fin.ready.seeSetAside': 'See them',
  // Simpler Reports (4 views + accountant sub-views + visible package button + VAT fold)
  'fin.rep.group.accountant': 'For your accountant',
  'fin.rep.sub.label': 'Accountant views',
  'fin.rep.sub.accountant': 'Accountant’s list',
  'fin.rep.sub.trial': 'Account totals',
  'fin.rep.sub.bookings': 'All bookings',
  'fin.rep.sub.compare': 'With your accountant',
  'fin.rep.sub.icp': 'Opgaaf ICP',
  'fin.rep.openComingIn': 'Money coming in',
  'fin.rep.openBillsToPay': 'Bills to pay',
  'fin.rep.packageBtn': 'Download package',
  'fin.vf.accountingDetails': 'Accounting details',
  'fin.vf.accountingDetailsHide': 'Hide accounting details',
  'fin.vf.previewSummary':
    'Once you mark it filed, Whombat suggests the booking of the VAT you pay or get back, on {day}.',
  // The Overview's footer where the owner files every business shown from these books.
  'fin.ov.shadowOwn':
    'Whombat keeps these books for you. It sends nothing to your bank, the tax office or anyone else.',
  // A business card's Why?: each line a whole sentence that names the figure it is about.
  'fin.mp.whyWithoutStatements': {
    one: 'The bank figure leaves out 1 account without statements.',
    other: 'The bank figure leaves out {n} accounts without statements.',
  },
  'fin.mp.whyBeforeCorporateTax':
    'The result this year is before corporate tax, which your accountant books.',
  'fin.mp.whyBeforeCorporateTaxOwn': 'The result this year is before corporate tax.',
  'fin.mp.whyWaitingPaymentsOwn': {
    one: '1 payment waits for you, so the result this year can still change.',
    other: '{n} payments wait for you, so the result this year can still change.',
  },
  'fin.mp.whyVatWeekend': 'The VAT is due on a weekend: pay it before the weekend.',
  'fin.mp.whyVatCash': 'This VAT is counted by invoice date, though the business files VAT by payment date.',
} as const;
