/**
 * Finance dated VAT scheme (KOR and wholly exempt) copy (English source).
 * Kept in its own file so `en-finance.ts` stays well under the line cap.
 */
export const EN_FINANCE_VAT_SCHEME = {
  // Settings → Business → Dated VAT scheme periods
  'fin.biz.vatSchemes': 'VAT scheme periods',
  'fin.biz.vatSchemesHint':
    'Keep each scheme with its dates so earlier periods stay as they were. Leave the end date empty while a scheme is ongoing.',
  'fin.biz.vatScheme.standard': 'Standard VAT',
  'fin.biz.vatScheme.kor': 'KOR',
  'fin.biz.vatScheme.exempt': 'Wholly exempt',
  'fin.biz.vatSchemeFrom': 'From {from} · ongoing',
  'fin.biz.vatSchemeRange': '{from} – {to}',
  'fin.biz.vatSchemeAdd': 'Add period',
  'fin.biz.vatSchemePick': 'VAT scheme',
  'fin.biz.vatSchemeStart': 'Starts on',
  'fin.biz.vatSchemeEnd': 'Ends on (optional)',
  'fin.biz.vatSchemeEndBeforeStart': 'The end date can’t be before the start date.',
  'fin.biz.vatSchemeOverlap': 'Periods can’t overlap. Set an end date on the earlier period first.',
  'fin.biz.vatSchemeInvalidDate': 'Enter a real calendar date.',
  'fin.biz.vatSchemeEmpty': 'Add at least one VAT scheme period.',
  'fin.biz.vatSchemeFuture': 'A change counts from today or an earlier day. Save it on the day it starts.',
  'fin.biz.vatSinceStart': 'Since the books’ first day',
  'fin.biz.vatKorSchemeNote':
    'In KOR or wholly exempt periods, Whombat drafts purchases at the full amount with no VAT split, and books reverse-charged purchases without input VAT for an incidental return. Keep an eye on the €20,000 KOR turnover limit and update the scheme dates as soon as this business switches.',

  // Live `look` reasons and ready notes for dated VAT schemes
  'fin.look.vat_sale_in_no_returns.kor':
    'This business is under KOR on this date, so a sale shouldn’t charge VAT: check or credit the invoice with your accountant.',
  'fin.look.vat_sale_in_no_returns.exempt':
    'This business is wholly exempt on this date, so a sale shouldn’t charge VAT: check or credit the invoice with your accountant.',
  'fin.look.vat_eu_goods_threshold':
    'EU goods in a KOR or exempt period: above €10,000 a year, or always if you chose to be taxed on them or they are a new means of transport or excise goods, you file an incidental VAT return without input VAT; otherwise book the invoice gross with no VAT.',
  'fin.look.vat_gross_in_returns':
    'This suggestion puts the VAT in the cost as for a KOR or exempt day, but its day now has VAT returns: split the VAT off only if this business can deduct it, or correct the dates in Settings.',
  'fin.look.keepVatInCost': 'Keep the VAT in the cost',
  'fin.look.vat_credit_note_booking.booked_with_vat':
    'The invoice this credit note credits was booked with split VAT: book this credit note’s VAT the same way.',
  'fin.look.vat_credit_note_booking.booked_without_vat':
    'The invoice this credit note credits was booked without input VAT: book this credit note without input VAT too.',
  'fin.look.vat_credit_note_booking.vat_due':
    'The VAT shifted to you on this credit note doesn’t match how the invoice it credits was booked: book it the same way.',
  'fin.look.vat_credit_note_scheme.booked_with_vat':
    'The invoice this credit note credits was booked with split VAT: check the VAT on this credit note before booking.',
  'fin.look.vat_credit_note_scheme.unknown_invoice':
    'Whombat couldn’t match this credit note to a booked purchase invoice: check whether to book it gross or with VAT.',
  'fin.readyNote.incidental_vat_return':
    'VAT shifted to you in a KOR or exempt period: needs an incidental VAT return (no input VAT).',

  // Overview & Reports notes for dated VAT schemes
  'fin.fig.vat.noReturnsLabel': 'VAT',
  'fin.fig.vatKorNoReturn': 'KOR · no regular VAT return',
  'fin.fig.vatKorIncidental': 'KOR · incidental VAT return needed',
  'fin.fig.vatExemptNoReturn': 'Wholly exempt · no regular VAT return',
  'fin.fig.vatExemptIncidental': 'Wholly exempt · incidental VAT return needed',
  'fin.fig.vatNoReturnsDeducts':
    'Some bookings deduct VAT although the business didn’t file returns then: check them with your accountant.',
  'fin.fig.vatIncidentalPart': 'Plus {amount} VAT due on its KOR or exempt days, for an incidental return',
  'fin.fig.vatSchemeMixed': 'VAT scheme changed during this period',
  'fin.rep.vatSchemeNoReturnsNote':
    'No regular VAT return for this period: purchases are drafted gross with no input VAT. Reverse-charged services from abroad and domestic reverse charge still need an incidental VAT return, and EU goods do above €10,000 a year, or always if you chose to be taxed on them or they are a new means of transport or excise goods.',
  'fin.rep.vatNoReturnsDeducts':
    'Some bookings in this period deduct VAT although the business didn’t file returns then: check them with your accountant.',
  'fin.rep.vatSchemeMixedNote':
    'The VAT scheme changed during this period: check which bookings belong to the standard VAT days and which belong to the KOR or exempt days.',
  'fin.rep.plNoReturnsNote':
    'Purchases in this period include VAT in the cost, since this business can’t deduct it.',
  'fin.rep.plSchemeMixedNote':
    'The VAT scheme changed during this period: purchases in KOR or exempt days include VAT in the cost, while purchases in standard VAT days split VAT off.',
} as const;
