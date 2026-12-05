/**
 * Who a purchase is from when its text doesn't say (English source): the suggestion from its bank payment or its mail
 * on To do and the document's page, and where a filled-in name came from. Kept in its own file so `en-finance.ts`
 * stays under the line cap.
 */
export const EN_FINANCE_SUPPLIER_HINT = {
  'fin.who.title': '{name}? · invoice {number}',
  'fin.who.titleNoNumber': '{name}?',
  'fin.who.notInText': 'The supplier’s name isn’t in its text.',
  'fin.who.paid': 'The bank paid {amount} to {name} for it on {day}.',
  'fin.who.mail': 'It came from {domain}.',
  'fin.who.ask': 'Who is it from? The supplier’s name isn’t in its text.',
  'fin.who.yes': 'Yes, {name}',
  'fin.who.use': 'Use {name}',
  'fin.src.payment': 'Bank',
  'fin.src.mail': 'Mail',
  'fin.srcTitle.payment': 'From the bank payment',
  'fin.srcTitle.mail': 'From the mail and its file name',
} as const;
