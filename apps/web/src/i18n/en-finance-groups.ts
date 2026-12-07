/**
 * Finance's “Which business?” in groups (English source): To do's cards that answer many of those questions at once,
 * for invoices addressed to the same person or from the same supplier, and the payment shown as evidence on a
 * document's business card. Kept in its own file so `en-finance.ts` stays under the line cap.
 */
export const EN_FINANCE_GROUPS = {
  'fin.group.addressee': {
    one: '1 invoice is addressed to {name}, not to a business',
    other: '{n} invoices are addressed to {name}, not to a business',
  },
  'fin.group.addresseeNoName': {
    one: '1 invoice is addressed to a person, not to a business',
    other: '{n} invoices are addressed to the same person, not to a business',
  },
  'fin.group.supplier': { one: '{name} · 1 invoice', other: '{name} · {n} invoices' },
  'fin.group.supplierNoName': { one: 'One supplier · 1 invoice', other: 'One supplier · {n} invoices' },
  'fin.group.supplierLine': 'Which business are they for? One answer does them all.',
  'fin.group.from': 'From {suppliers}.',
  'fin.group.fromEndsInStop': 'From {suppliers}',
  'fin.group.more': { one: '1 more', other: '{n} more' },
  'fin.group.unknownSupplier': 'an unknown supplier',
  'fin.group.paid': {
    one: '1 was paid from {business}’s account.',
    other: '{n} were paid from {business}’s account.',
  },
  'fin.group.privateAddressee':
    'Private, not for a business: they stay out of the books. Their suppliers’ next invoices still come in, because they may bill a business too.',
  'fin.group.privateSupplier':
    'Private, not for a business: Whombat also leaves {name}’s next invoices alone when they don’t name one of your businesses.',
  'fin.group.privateSupplierNoName':
    'Private, not for a business: Whombat also leaves this supplier’s next invoices alone when they don’t name one of your businesses.',
  'fin.group.showAll': { one: 'Show it', other: 'Show all {n}' },
  'fin.group.pick': 'Leave some out',
  'fin.group.close': 'Close the list',
  'fin.group.ticked': '{n} of {total} ticked',
  'fin.group.leaveOut': 'Untick the ones that aren’t alike: they stay in To do.',
  'fin.group.bound': {
    one: 'This answers the first invoice; the rest come next.',
    other: 'This answers the first {n}; the rest come next.',
  },
  'fin.group.noneTicked': 'Tick at least one invoice.',
  'fin.group.invoice': 'Invoice {number}',
  'fin.group.done': { one: 'Done for 1 invoice.', other: 'Done for {n} invoices.' },
  'fin.group.changed': {
    one: '1 had changed meanwhile and was left as it is.',
    other: '{n} had changed meanwhile and were left as they are.',
  },
  'fin.group.none': 'Nothing was done: they had changed meanwhile. To do shows them as they are now.',
  'fin.group.supplierMarked':
    'Whombat leaves {name}’s next invoices alone when they don’t name one of your businesses.',
  'fin.dos.billedTo': 'Billed to',
  'fin.dos.buyer.name': 'Name “{value}”: {business}',
  'fin.dos.buyer.vatId': 'VAT id {value}: {business}',
  'fin.dos.buyer.registrationId': 'KVK number {value}: {business}',
  'fin.dos.buyer.none': 'none of your businesses',
  'fin.dos.privateLeaves': 'It leaves {business} and stays out of the books.',
} as const;
