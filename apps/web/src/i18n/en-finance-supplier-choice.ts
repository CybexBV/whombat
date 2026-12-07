/**
 * To do's supplier cards (English source): one plain choice for all of a supplier’s invoices that wait because Finance
 * doesn’t know what they are for. Kept in its own file so `en-finance.ts` stays under the line cap.
 */
export const EN_FINANCE_SUPPLIER_CHOICE = {
  'fin.sup.title': 'Suppliers',
  'fin.sup.line': 'One choice per supplier prepares all its invoices for you to book',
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
  'fin.sup.c.for_accountant': 'To sort out with my accountant',
  'fin.sup.gets': { one: '1 invoice goes under {category}.', other: '{n} invoices go under {category}.' },
  'fin.sup.getsNew': {
    one: '1 invoice goes under {category}, new in your categories.',
    other: '{n} invoices go under {category}, new in your categories.',
  },
  'fin.sup.forAccountant': {
    one: '1 invoice goes to sort out with your accountant; its VAT is a guess for them to check.',
    other: '{n} invoices go to sort out with your accountant; their VAT is a guess for them to check.',
  },
  'fin.sup.decideLater': {
    one: '1 invoice goes under To sort out until you decide; its VAT is a guess for you to check.',
    other: '{n} invoices go under To sort out until you decide; their VAT is a guess for you to check.',
  },
  'fin.sup.suggested': 'What you chose for this supplier in another business.',
  'fin.sup.account': 'Category',
  'fin.sup.pick': 'Choose a category',
  'fin.sup.apply': 'Use this',
  'fin.sup.change': 'Change',
  'fin.sup.cancel': 'Cancel',
  'fin.sup.chosenLine': 'You can still change this until you book one.',
  'fin.sup.saved': 'Choice saved.',
} as const;
