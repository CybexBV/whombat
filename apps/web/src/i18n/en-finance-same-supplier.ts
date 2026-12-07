/**
 * Finance's offer after one “Which business?” answer (English source): do the same for the other invoices from that
 * supplier that still wait for it. Kept in its own file so `en-finance.ts` stays under the line cap.
 */
export const EN_FINANCE_SAME_SUPPLIER = {
  'fin.same.ask': {
    one: 'Do the same for the other invoice from {name}?',
    other: 'Do the same for the other {n} invoices from {name}?',
  },
  'fin.same.askNoName': {
    one: 'Do the same for the other invoice from this supplier?',
    other: 'Do the same for the other {n} invoices from this supplier?',
  },
  'fin.same.yes': { one: 'Yes', other: 'Yes, all {n}' },
  'fin.same.no': 'No',
  'fin.same.done': { one: 'Done for 1 invoice.', other: 'Done for {n} invoices.' },
  'fin.same.none': 'Nothing left to do: they were answered already.',
  'fin.same.changed': {
    one: 'Nothing was done: the invoice changed after you looked. Asked again as it is now.',
    other: 'Nothing was done: the invoices changed after you looked. Asked again as they are now.',
  },
  'fin.err.same_supplier_changed':
    'This invoice changed after your answer, so nothing was done. Answer it again to do the same for the others.',
} as const;
