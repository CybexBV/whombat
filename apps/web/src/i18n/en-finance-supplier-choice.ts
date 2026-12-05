/**
 * To do's supplier cards (English source): one plain choice for all of a supplier’s invoices that wait because Finance
 * doesn’t know what they are for. Kept in its own file so `en-finance.ts` stays under the line cap.
 */
export const EN_FINANCE_SUPPLIER_CHOICE = {
  'fin.sup.title': 'Suppliers',
  'fin.sup.line': 'One choice books all of a supplier’s invoices',
  'fin.sup.count': { one: '1 invoice', other: '{n} invoices' },
  'fin.sup.paymentsWait': { one: '1 payment waits for these', other: '{n} payments wait for these' },
  'fin.sup.ask': 'What is this for?',
  'fin.sup.c.software': 'Software',
  'fin.sup.c.hosting': 'Hosting',
  'fin.sup.c.phone_internet': 'Phone and internet',
  'fin.sup.c.accountant': 'Accountant',
  'fin.sup.c.energy': 'Energy',
  'fin.sup.c.office': 'Office supplies',
  'fin.sup.c.equipment': 'Equipment',
  'fin.sup.c.travel': 'Travel',
  'fin.sup.c.insurance': 'Insurance',
  'fin.sup.c.other': 'Something else…',
  'fin.sup.c.for_accountant': 'Let my accountant decide',
  'fin.sup.gets': { one: '1 invoice gets {account}.', other: '{n} invoices get {account}.' },
  'fin.sup.getsNew': {
    one: '1 invoice gets {account}, a new account in your chart.',
    other: '{n} invoices get {account}, a new account in your chart.',
  },
  'fin.sup.forAccountant': {
    one: '1 invoice is booked on {account} for your accountant to sort out.',
    other: '{n} invoices are booked on {account} for your accountant to sort out.',
  },
  'fin.sup.suggested': 'What you chose for this supplier in another business.',
  'fin.sup.account': 'Account',
  'fin.sup.pick': 'Choose an account',
  'fin.sup.apply': 'Use this',
  'fin.sup.change': 'Change',
  'fin.sup.cancel': 'Cancel',
  'fin.sup.chosenLine': 'You can still change this until you book one.',
  'fin.sup.done': { one: '1 invoice drafted again.', other: '{n} invoices drafted again.' },
  'fin.sup.doneReady': { one: '1 is ready to book.', other: '{n} are ready to book.' },
  'fin.sup.saved': 'Choice saved.',
} as const;
