/**
 * Finance receipts with their payment and own money (English source): the receipt form, *Add receipt* on a bank line,
 * the To do row that asks how an open receipt or invoice was paid, and the accountant's receipts to check. Kept in its
 * own file so `en-finance.ts` stays under the line cap.
 */
export const EN_FINANCE_RECEIPTS = {
  // Opening the form
  'fin.rc.add': 'Add receipt',
  'fin.rc.type': 'Type receipt',
  'fin.rc.title.add': 'Add a receipt',
  'fin.rc.title.type': 'Type the receipt',
  'fin.rc.existing': 'Receipts of this amount',
  'fin.rc.new': 'A new receipt',

  // The file
  'fin.rc.file': 'Photo or PDF of the receipt',
  'fin.rc.fileHint': 'A photo or a PDF. Where and with what a photo was taken stays on your device.',
  'fin.rc.fileWrong': 'Add a photo or a PDF.',
  'fin.rc.fileNeeded': 'Add the photo or PDF of the receipt first.',

  // What the receipt prints
  'fin.rc.business': 'Business',
  'fin.rc.businessNeeded': 'Choose the business this receipt is for first.',
  'fin.rc.shop': 'Shop',
  'fin.rc.date': 'Date',
  'fin.rc.total': 'Total, VAT included',
  'fin.rc.bought': 'What was bought',
  'fin.rc.bought.fuel': 'Fuel',
  'fin.rc.bought.food_drink': 'Food and drink',
  'fin.rc.bought.hotel': 'Hotel',
  'fin.rc.bought.travel': 'Travel and parking',
  'fin.rc.bought.gift': 'A gift',
  'fin.rc.bought.office': 'Office supplies',
  'fin.rc.bought.other': 'Something else',
  'fin.rc.horeca': 'Had in a restaurant, café or hotel',
  'fin.rc.deduct': 'Deduct its VAT',
  'fin.rc.deductHint.food_drink': 'Only for staff or a business meal at work. Your accountant checks it.',
  'fin.rc.deductHint.gift': 'Your accountant checks the €227 limit per person.',
  'fin.rc.giftFor': 'For',
  'fin.rc.giftFor.relation': 'A business contact',
  'fin.rc.giftFor.staff': 'Staff',
  'fin.rc.hotelFood': 'Food and drink on the bill, VAT included',
  'fin.rc.hotelFoodNone': 'No food or drink on the bill',
  'fin.rc.stay': 'Whose stay',
  'fin.rc.stay.own': 'Mine',
  'fin.rc.stay.staff': 'A staff member’s',
  'fin.rc.vat': 'VAT on the receipt',
  'fin.rc.vat.amounts': 'Amounts',
  'fin.rc.vat.rate': 'Only a rate',
  'fin.rc.vat.none': 'No deductible VAT',
  'fin.rc.vatRoom': 'VAT on the room',
  'fin.rc.vatAmountRoom': 'Room VAT',
  'fin.rc.rate': 'Rate',
  'fin.rc.vatAmount': 'VAT',
  'fin.rc.addRate': 'Add a second rate',
  'fin.rc.removeRate': 'Remove the second rate',
  'fin.rc.address': 'The receipt shows the shop’s address',
  'fin.rc.abroad': 'The shop is abroad',
  'fin.rc.currency':
    'This receipt is in {currency}: type its amounts as printed. Its page then asks for the exchange rate.',

  // What happens to its VAT
  'fin.rc.outcome.yes': 'Its VAT is deducted.',
  'fin.rc.outcome.no_vat': 'There is no VAT to deduct.',
  'fin.rc.outcome.no_returns': 'This business doesn’t deduct VAT.',
  'fin.rc.outcome.abroad': 'VAT paid abroad isn’t deducted here.',
  'fin.rc.outcome.over_100':
    'Above €100 a receipt isn’t enough to deduct VAT: add the full invoice in Documents.',
  'fin.rc.outcome.no_address': 'Without the shop’s address its VAT can’t be deducted.',
  'fin.rc.outcome.horeca': 'VAT on food and drink in a restaurant, café or hotel is never deducted.',
  'fin.rc.outcome.by_choice': 'Its VAT isn’t deducted.',
  'fin.rc.save': 'Save receipt',
  'fin.rc.saving': 'Saving…',
  'fin.rc.missing': 'Fill in the shop, the date and the total.',
  'fin.rc.badAmount': 'That amount doesn’t read as money.',
  'fin.rc.foodNeeded': 'Fill in the food and drink on the bill, or tick that there is none.',
  'fin.rc.sameRate': 'Each VAT rate once: change or remove the second.',
  'fin.rc.paymentFollows':
    'Receipt saved. Its payment is drafted on this bank line once the receipt is ready to book.',

  // How an open receipt or invoice was paid (To do)
  'fin.item.receiptLine': '{date} · The bank shows no payment of it. How did you pay?',
  'fin.item.invoiceLine': 'Due {date} · The bank shows no payment of it. How did you pay?',
  'fin.item.ownMoney': 'Paid with my own money',
  'fin.item.ownMoneyKeepVat': 'Paid with my own money, keep VAT',
  'fin.item.cash': 'Paid from the business’s cash',
  'fin.item.notReceipt': 'Not a receipt',
  'fin.item.later': 'Later',
  'fin.item.notPaidYet': 'Not paid yet',
  'fin.item.fuelVat':
    'Fuel paid with your own money is often for a private car: its VAT ({vat}) stays out of your return unless you keep it. Your accountant can split off the business share.',
  'fin.item.paidByLine': 'The bank shows a payment of this amount on {date}. Add this receipt to it.',
  'fin.item.blocked.form_unconfirmed':
    'For “paid with my own money”, first say whether this business is a BV or an eenmanszaak.',
  'fin.item.blocked.form_other': 'For own money in this kind of business, ask your accountant.',
  'fin.item.blocked.no_account': 'For “paid with my own money”, first set an account for money you put in.',

  // A draft made from an answer, and the cash box's role
  'fin.todo.origin.item_answer.own_money': '{day} · Paid with your own money',
  'fin.todo.origin.item_answer.cash': '{day} · Paid from the business’s cash',
  'fin.bank.origin.item_answer.own_money': 'Paid with your own money',
  'fin.bank.origin.item_answer.cash': 'Paid from the business’s cash',
  'fin.acc.role.cash': 'Cash box',
  'fin.err.unsupported_photo': 'Whombat can’t read this photo’s format. Save it as JPEG and add it again.',
  'fin.todo.notBooked': '{name} couldn’t be booked: {reason}',

  // For your accountant
  'fin.acct.kind.receipt_check': 'Receipt to check',
  'fin.rc.check.over_100': 'over €100: is there a full invoice?',
  'fin.rc.check.staff_stay': 'a staff member’s hotel stay',
  'fin.rc.check.gift_threshold': 'a gift: within €227 per person this year?',
  'fin.rc.check.staff_provision': 'for staff: within the €227 rule?',
  'fin.rc.check.mixed_split': 'only part of its VAT may be deductible',
  'fin.rc.check.late_month': 'booked in a later month',
  'fin.rc.check.vat_kept_own_money': 'fuel VAT kept, paid with own money',
} as const;
