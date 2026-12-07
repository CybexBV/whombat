/**
 * The top of Finance → To do (English source): what is missing from the books, each business's next VAT return with
 * what of To do comes before it, and the overview's bank tile without statements. Kept in its own file so
 * `en-finance.ts` stays well under the line cap.
 */
export const EN_FINANCE_SETUP = {
  // To do → Missing from the books
  'fin.setup.title': 'Missing from the books',
  'fin.setup.line': 'Answer these once and Whombat can count on them.',
  'fin.setup.chip': 'Setup',
  'fin.setup.no_statements': 'Import {business}’s bank statements',
  'fin.setup.no_statements.line':
    'There are no statements of {account} yet, so its payments can’t be matched.',
  'fin.setup.statements_stop': '{business}’s statements stop on {day}',
  'fin.setup.statements_stop.line': 'The {period} return needs those of {account} up to {end}.',
  'fin.setup.statements_stop.lineNewer': 'Import newer ones of {account}, so their payments can be matched.',
  'fin.setup.opening_balance': 'Did {business} exist before {day}?',
  'fin.setup.opening_balance.line':
    'Then import your accountant’s export (auditfile) that opens on {day}, so your books start from those starting figures.',
  'fin.setup.opening_balance.lineOwn':
    'Then import the export (auditfile) of your earlier books that opens on {day}, so your books start from those starting figures.',
  'fin.setup.opening_balance.lineCsv':
    'Then import the starting figures as of {day} that your accountant sends (a CSV), so your books start from there.',
  'fin.setup.opening_balance.lineCsvOwn':
    'Then import your starting figures as of {day} as a CSV, so your books start from there.',
  'fin.setup.earlier_returns': 'Did your accountant file {periods} for {business}?',
  'fin.setup.earlier_returnsOwn': 'Did you file {periods} for {business}?',
  'fin.setup.earlier_returns.line': 'Then import those returns, so Whombat counts on from what was filed.',
  'fin.setup.periods': '{first} to {last}',
  'fin.setup.importStatements': 'Import statements',
  'fin.setup.importFile': 'Import the file',
  'fin.setup.importReturns': 'Import the returns',
  'fin.setup.dismiss': 'Not needed',
  'fin.setup.dismissNo': 'No, it started then',
  'fin.setup.dismissNoneFiled': 'None were filed',
  'fin.setup.dismissed': 'Whombat won’t ask about this again.',
  'fin.setup.later': 'Later',
  'fin.setup.laterDone': 'Whombat asks again on {day}.',
  // To do → the next VAT return
  'fin.vatLine.title': '{period} return · due {day}',
  'fin.vatLine.titleOf': '{business} · {period} return · due {day}',
  'fin.vatLine.documents': { one: '1 document', other: '{n} documents' },
  'fin.vatLine.bankLines': { one: '1 payment', other: '{n} payments' },
  'fin.vatLine.others': { one: '1 other item', other: '{n} other items' },
  'fin.vatLine.before': '{what} to do before it',
  'fin.vatLine.clear': 'Nothing left to do before it',
  'fin.vatLine.only': 'Only what {period} needs',
  'fin.quarterOnly': 'Q{n}',
  'fin.vatLine.chip': 'VAT',
  'fin.todo.onlyNeeds': 'Only what the {period} return needs',
  // A row of To do whose payment waits under it
  'fin.todo.paymentsHere': { one: 'its payment is here too', other: '{n} of its payments are here too' },
  // Overview → Bank
  'fin.fig.noStatements': 'No statements yet',
  'fin.fig.withoutStatements': { one: '1 without statements', other: '{n} without statements' },
  'fin.fig.importStatements': 'Import',
} as const;
