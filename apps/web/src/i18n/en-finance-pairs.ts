/**
 * Finance's double check on costs (English source): the To do row that holds a payment booked as a cost and a purchase
 * document with exactly the same amount, its two answers, and the accountant's items for it. Kept in its own file so
 * `en-finance.ts` stays under the line cap.
 */
export const EN_FINANCE_PAIRS = {
  // The hold on a draft
  'fin.look.same_purchase':
    'The payment of {day}, booked as a cost, and {kind} from {party} have exactly the same amount. Is it the same purchase?',
  'fin.look.same_purchase.noParty':
    'The payment of {day}, booked as a cost, and {kind} have exactly the same amount. Is it the same purchase?',
  'fin.look.same_purchase.byHand': 'If it is, change the payment’s booking by hand.',
  'fin.pair.kind.purchase_invoice': 'an invoice',
  'fin.pair.kind.receipt': 'a receipt',
  'fin.pair.kind.purchase_credit_note': 'a credit note',

  // Booking a held draft
  'fin.err.same_purchase':
    'A document of the same supplier has exactly this amount: say first whether it is the same purchase.',

  // The two answers
  'fin.pair.different': 'Different purchase',
  'fin.pair.same': 'Same purchase',
  'fin.pair.waits': 'Nothing is open on that document for this payment: the payment waits in To do.',
  'fin.pair.whenBooked': 'Once that document is booked, Whombat makes this payment’s draft for it.',

  // For your accountant
  'fin.acct.kind.possibly_same_purchase': 'Possibly the same purchase',
  'fin.acct.kind.same_amount_purchase': 'Same amount as a purchase',
  'fin.acct.note.samePurchase':
    'Booked as a cost and as a document of the same supplier: check it isn’t counted twice.',
  'fin.acct.note.sameAmount': 'Only the amount is the same: check whether it is one purchase.',
  'fin.acct.note.otherParty':
    'Only the amount is the same, and the payment went to someone else: probably two purchases.',
  'fin.acct.note.pairHeld': 'Waiting in To do until you say whether it is the same purchase.',
  'fin.acct.note.costDraft': 'Cost not booked yet',
  'fin.acct.note.documentDraft': 'Document not booked yet',
  'fin.acct.kind.cost_answer.receipt_lost': 'Cost without a receipt: receipt lost',
  'fin.acct.kind.cost_answer.no_receipt_kind': 'Cost without a receipt: none for this kind',
  'fin.acct.kind.cost_answer.supplier_refund': 'Refund from a supplier: check the VAT on its credit note',
  'fin.acct.note.changedByHand': 'Changed by hand',

  // Cost answers (session minor 68)
  'fin.ans.receipt_lost': 'Receipt lost',
  'fin.ans.no_receipt_kind': 'No receipt for this kind',
  'fin.ans.receipt_lost.hint': 'Booked as a cost without VAT, and listed for your accountant.',
  'fin.ans.no_receipt_kind.hint':
    'For costs that never come with a receipt, like a parking meter. Booked without VAT.',
  'fin.ans.cost.account': 'Account',
  'fin.ans.cost.pick': 'Choose an account',
  'fin.ans.cost.noAccounts': 'Add an expense account in Settings → Finance → Accounts first.',
} as const;
