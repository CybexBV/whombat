/**
 * Finance's year-end checklist (session minor 48): its block in Reports → For your accountant and its To do row
 * (English source). Kept in its own file so `en-finance.ts` stays well under the line cap.
 */
export const EN_FINANCE_YEAR_END = {
  'fin.ye.title': 'Year end {year}',
  'fin.ye.line':
    'What your accountant asks once a year. Whombat keeps your answers and works out no tax from them.',
  'fin.ye.progress': '{answered} of {total} answered',
  'fin.ye.handedOn': 'Handed to your accountant on {date}',
  'fin.ye.formUnknown': 'Confirm the legal form in Settings to see all its questions.',
  'fin.ye.early': 'You can fill this in now. Whombat asks for it on {day}, once the year is over.',
  'fin.ye.formChanged':
    'The legal form changed in Settings. Save to see its questions: what you typed fits them and stays.',
  'fin.ye.leftOut':
    'The legal form changed in Settings, and these answers don’t fit it: {answers}. They stay here until you save, and are left out then.',
  'fin.ye.moved.currency': 'The books’ currency changed in Settings from {was} to {now}.',
  'fin.ye.moved.year':
    'This fiscal year changed in Settings: it ran from {wasFrom} to {wasTo}, and now runs from {from} to {to}.',
  'fin.ye.moved.check': 'Check the figures you typed before it: type them again, or keep them as they are.',
  'fin.ye.moved.keep': 'Keep them',
  'fin.ye.moved.field': 'Typed before the change in Settings: type it again, or keep it.',
  'fin.ye.gone.notOpen':
    'The fiscal year changed in Settings: {year} now runs from {from} to {to}, and its questions open on {opensOn}. What you typed stays here until you leave this page, but can’t be saved to that year before then.',
  'fin.ye.gone.beforeBooks':
    'This business’s books now start on {date}, so {year} has no questions. What you typed stays here until you leave this page, but can’t be saved to that year.',
  'fin.ye.gone.handedOver':
    '{year} went to your accountant, so this period doesn’t list it any more. What you typed stays here: save it to add it to that year.',
  'fin.ye.otherForm':
    'Answers from when this business had another legal form are kept for this year: {answers}. They don’t go to your accountant, but they keep this year’s currency and days fixed in Settings.',
  'fin.ye.otherForm.clear': 'Clear them',
  'fin.ye.settingsSaved':
    'Year-end answers are saved for {years}. Clear them in Reports → For your accountant first (reopen a year handed over), then change this.',
  'fin.ye.settingsSaved.otherForm':
    'Year-end answers are saved for {years}, some from when the business had another legal form. Clear them in Reports → For your accountant first (reopen a year handed over), then change this.',
  'fin.ye.topic.hours': 'hours',
  'fin.ye.topic.car': 'car',
  'fin.ye.topic.home_office': 'room at home',
  'fin.ye.topic.assets': 'larger purchases',
  'fin.ye.topic.dga_salary': 'salary',
  'fin.ye.topic.dividend': 'dividend',
  'fin.ye.topic.current_account': 'current account',
  'fin.ye.yes': 'Yes',
  'fin.ye.no': 'No',
  'fin.ye.save': 'Save',
  'fin.ye.saved': 'Saved',
  'fin.ye.handOver': 'Handed to my accountant',
  'fin.ye.reopen': 'Not handed over yet',
  'fin.ye.badAmount': 'Type an amount, such as 1250.00.',
  'fin.ye.badCount': 'Type a whole number from 0 to {max}.',
  'fin.ye.badDividendDay': 'Pick a day in this fiscal year, from {from} to {to}.',

  'fin.ye.q.hours': 'How many hours did you work for the business this year?',
  'fin.ye.q.hours.hint':
    'Everything counts: work for customers, quotes, your books. The tax office looks for at least 1,225 hours in the calendar year.',
  'fin.ye.q.moreThanOtherWork': 'Did you spend more time on the business than on other work, such as a job?',
  'fin.ye.q.car': 'Which car did you use for the business?',
  'fin.ye.q.car.none': 'None',
  'fin.ye.q.car.business': 'A car of the business',
  'fin.ye.q.car.own': 'My own car',
  'fin.ye.q.carPrivateKm': 'How many kilometres did you drive it privately this year?',
  'fin.ye.q.carPrivateKm.hint':
    'Driving between home and work counts as business. Up to 500 private kilometres a year, shown with a trip log, means no addition for private use.',
  'fin.ye.q.carTripLog': 'Did you keep a trip log?',
  'fin.ye.q.carBusinessKm': 'How many kilometres did you drive for the business?',
  'fin.ye.q.homeOffice': 'Do you work from a room at home?',
  'fin.ye.q.homeOfficeSelfContained': 'Does that room have its own entrance and its own toilet?',
  'fin.ye.q.homeOfficeSelfContained.hint':
    'Only such a room can count as costs, and only with enough income earned there: your accountant checks.',
  'fin.ye.q.assets':
    'Did you buy something this year that lasts longer than a year and cost €450 or more, not counting VAT the business can reclaim?',
  'fin.ye.q.assets.hint':
    'With the KOR or exempt work the VAT counts too. Such a purchase may be spread over the years it lasts. Parts that belong together count as one, such as a computer with its screen.',
  'fin.ye.q.assetsList': 'What, when and for how much?',
  'fin.ye.q.dgaSalary': 'What gross salary did the BV pay you this year?',
  'fin.ye.q.dgaSalary.hint': 'Your accountant compares it with the customary salary the tax office expects.',
  'fin.ye.q.dividend': 'Did the BV make a dividend available this year?',
  'fin.ye.q.dividendDate': 'On which day?',
  'fin.ye.q.dividendAmount': 'How much, before dividend tax?',
  'fin.ye.q.dividendReturnFiled': 'Was the dividend tax return filed?',
  'fin.ye.q.dividendReturnFiled.hint':
    'It is filed and paid within a month of the day the dividend was made available.',
  'fin.ye.q.currentAccountLoan': 'Is there a written loan agreement between you and the BV?',
  'fin.ye.q.currentAccountLoan.hint': 'A written loan needs interest at any size.',
  'fin.ye.q.caEnd': 'How did the current account stand on 31 December?',
  'fin.ye.q.caEnd.owner_owes': 'I owed the BV',
  'fin.ye.q.caEnd.bv_owes': 'The BV owed me',
  'fin.ye.q.caEnd.zero': 'Nothing either way',
  'fin.ye.q.caEndAmount': 'How much?',
  'fin.ye.q.note': 'Anything else your accountant should know?',

  'fin.ye.ca.title': 'Your current account with the BV',
  'fin.ye.ca.account': 'Account {code} {name}',
  'fin.ye.ca.owe': 'On {date}: {amount} you owe the BV',
  'fin.ye.ca.owed': 'On {date}: {amount} the BV owes you',
  'fin.ye.ca.zero': 'On {date}: {amount}',
  'fin.ye.ca.soFar.owe': 'So far, on {date}: {amount} you owe the BV',
  'fin.ye.ca.soFar.owed': 'So far, on {date}: {amount} the BV owes you',
  'fin.ye.ca.soFar.zero': 'So far, on {date}: {amount}',
  'fin.ye.ca.soFarHint': 'Whombat looks at 31 December once that day has passed.',
  'fin.ye.ca.largest': 'Most this year: {byYou} you owed the BV, {toYou} the BV owed you',
  'fin.ye.ca.none':
    'This business’s chart has no current account with you, so Whombat can’t read its size. You can give it below.',
  'fin.ye.ca.noneLater':
    'This business’s chart has no current account with you, so Whombat can’t read its size. Once 31 December has passed, you can give it here.',
  'fin.ye.ca.beforeBooks':
    'This business’s books in Whombat start after 31 December, so Whombat can’t read the balance on that day. You can give it below.',
  'fin.ye.ca.notStarted':
    'This business’s books in Whombat haven’t started yet, so there is no balance so far.',
  'fin.ye.note.limit':
    'On 31 December you owed the BV more than {limit} (the standard limit; yours can be higher). The limit counts every debt to all your and your partner’s BVs together, not netted, less a home loan (one from 2023 on only with a mortgage right), so this figure only prompts the question: your accountant decides.',
  'fin.ye.note.interest':
    'The current account between you and the BV was above {threshold} at some point this year. The tax office then expects arm’s-length interest on it for the whole year, and a written loan needs interest at any size: check with your accountant.',

  'fin.ye.todo.title': 'Year end',
  'fin.ye.todo.line': 'What your accountant asks once a year',
  'fin.ye.todo.chip': 'Year end',
  'fin.ye.todo.row': 'Questions for your accountant about {year}',
  'fin.ye.todo.count': '{business} · {answered} of {total} answered',
  'fin.err.year_end_saved':
    'Year-end answers are saved for this business. Clear them in Reports → For your accountant first (reopen a year handed over), then change this.',
} as const;
