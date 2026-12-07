/**
 * Words for Finance's Opgaaf ICP, the KOR and EU-KOR limits and the €10,000 for goods sent to private customers in the
 * EU (English source). Kept in its own file so `en-finance.ts` stays well under the line cap.
 */
export const EN_FINANCE_ICP_KOR = {
  // Reports → Opgaaf ICP
  'fin.rep.seg.icp': 'Opgaaf ICP',
  'fin.icp.hero.goods': 'EU goods',
  'fin.icp.hero.services': 'EU services',
  'fin.icp.hero.total': 'Opgaaf ICP total',
  'fin.icp.hero.due': 'File by {date}',
  'fin.icp.hero.duePermit': 'File by {date} (yearly permit)',
  'fin.icp.hero.noFilingNeeded':
    'No supplies to other EU countries in this period, so no Opgaaf ICP is needed.',
  'fin.icp.hero.notOneFiling': 'This period isn’t one filing: its figures go in the filings below.',
  'fin.icp.hero.dateMissing': 'Enter the filing date on your yearly permit in Settings.',
  'fin.icp.hero.noFiling': 'No Opgaaf ICP is filed for this period.',
  'fin.icp.hero.box3bMatch': 'Matches box 3b of the VAT return ({amount})',
  'fin.icp.hero.box3bDiff': 'Differs from box 3b of the VAT return ({box3b}) by {diff}',
  'fin.icp.hero.box3bRounding': 'Rounded to whole euros it differs from box 3b by {diff}',
  'fin.icp.box3b.corrections': 'Corrections of earlier filings: {amount}',
  'fin.icp.box3b.unassigned': 'Supplies without a valid EU VAT id: {amount}',
  'fin.icp.box3b.timing': 'Supplied in another period than booked: {amount}',
  'fin.icp.cadence.title': 'When to file',
  'fin.icp.cadence.effective': 'Filing: {cadence}. Chosen in Settings: {chosen}.',
  'fin.icp.cadence.month': 'Monthly',
  'fin.icp.cadence.quarter': 'Quarterly',
  'fin.icp.cadence.year': 'Yearly',
  'fin.icp.cadence.goodsMonthly':
    'Goods to EU businesses passed €50,000 in this quarter or one of the four before it, so you file every month.',
  'fin.icp.cadence.quartersLeft': {
    one: 'After 1 more quarter at or below €50,000 you may file every quarter again.',
    other: 'After {n} more quarters at or below €50,000 you may file every quarter again.',
  },
  'fin.icp.cadence.crossingTitle': 'Goods passed €50,000 in {month}',
  'fin.icp.cadence.crossingNote':
    'Goods to EU businesses reached {total} in {quarter}. From that month you file every month.',
  'fin.icp.filings.title': {
    one: 'The filing for this period',
    other: 'The {n} filings for this period',
  },
  'fin.icp.filings.line': '{range} · file by {due}',
  'fin.icp.filings.lineNoDate': '{range} · enter the permit’s date in Settings',
  'fin.icp.permit.title': 'Yearly permit',
  'fin.icp.permit.ok':
    'The books meet the permit’s conditions: yearly VAT returns, turnover {turnover} (at most €200,000) and EU supplies {eu} (at most €15,000). Check that you don’t supply new means of transport.',
  'fin.icp.permit.fails':
    'The books don’t meet the permit’s conditions: yearly VAT returns, turnover at most €200,000 (now {turnover}) and EU supplies at most €15,000 (now {eu}). File every quarter instead, and tell the tax office.',
  'fin.icp.permit.none':
    'Filing once a year needs a permit from the tax office. Without one you file every quarter.',
  'fin.icp.goods.title': 'Goods to EU businesses',
  'fin.icp.services.title': 'Services to EU businesses',
  'fin.icp.corrections.title': 'Corrections of earlier filings',
  'fin.icp.corrections.sub':
    'Credits for supplies in an earlier filing. Report each as a correction of that filing’s period.',
  'fin.icp.col.country': 'Country',
  'fin.icp.col.vatId': 'Customer’s VAT id',
  'fin.icp.col.customer': 'Customer',
  'fin.icp.col.kind': 'Kind',
  'fin.icp.col.corrects': 'Corrects',
  'fin.icp.col.lines': 'Lines',
  'fin.icp.col.amount': 'Amount',
  'fin.icp.col.whole': 'Whole euros',
  'fin.icp.kind.goods': 'Goods',
  'fin.icp.kind.services': 'Services',
  'fin.icp.noneRows': 'None in this period.',
  'fin.icp.issues.title': {
    one: '1 supply needs a valid EU VAT id',
    other: '{n} supplies need a valid EU VAT id',
  },
  'fin.icp.issues.sub':
    'These box 3b lines aren’t on the Opgaaf ICP yet. Add or check the customer’s VAT id.',
  'fin.icp.issue.missing_vat_id': 'No VAT id for this customer',
  'fin.icp.issue.invalid_eu_vat_id': '{vatId} isn’t a valid EU VAT id',
  'fin.icp.issue.xi_service_not_eu':
    'Northern Ireland (XI) counts as EU for goods, not for services ({vatId})',
  'fin.icp.timing.here': {
    one: '1 supply listed here was booked in another period',
    other: '{n} supplies listed here were booked in another period',
  },
  'fin.icp.timing.elsewhere': {
    one: '1 supply booked here goes in another period',
    other: '{n} supplies booked here go in another period',
  },
  'fin.icp.timing.sub':
    'Goods count on the invoice date (at the latest the 15th of the month after delivery), services on the day they were supplied.',
  'fin.icp.timing.row': 'Booked {booked} · counts on {date}',
  'fin.icp.servicesByInvoice': {
    one: '1 service has no supply date on its invoice, so it counts on the invoice date. Check it.',
    other:
      '{n} services have no supply date on their invoice, so they count on the invoice date. Check them.',
  },
  'fin.icp.portalLimit':
    'More than 100 rows in a section. Mijn Belastingdienst Zakelijk takes at most 100 per section: use the CSV in accounting software or send it to your accountant.',
  'fin.icp.hintDates': 'Whombat files nothing: copy the figures or send the CSV to your accountant.',
  'fin.icp.hintKor': 'Under KOR or a full exemption you don’t file an Opgaaf ICP for this period.',

  // A sales invoice's dossier: the day it was supplied, which dates it in the Opgaaf ICP
  'fin.f.supplyDate': 'Supply date',

  // Settings → Finance → Accounts: what a revenue account holds, for the VAT limits
  'fin.acc.revenueKind': 'What it holds',
  'fin.acc.revenueKind.none': 'Not said',
  'fin.acc.revenueKind.goods': 'Goods',
  'fin.acc.revenueKind.services': 'Services',
  'fin.acc.revenueKind.digital_services': 'Digital services',
  'fin.acc.revenueKind.rent': 'Rent of property',
  'fin.acc.revenueKind.financial': 'Financial or insurance services',
  'fin.acc.revenueKind.not_sale': 'Not a sale (interest, grants)',

  // Reports → VAT return → KOR, EU-KOR and goods sent to private customers in the EU
  'fin.thr.title': 'VAT limits ({year})',
  'fin.thr.sub': 'Counted per calendar year, as the tax office counts turnover. Whombat files nothing.',
  'fin.thr.kor.title': 'KOR (€20,000)',
  'fin.thr.kor.thisYear': '{year} turnover',
  'fin.thr.kor.prevYear': '{year} turnover',
  'fin.thr.kor.prevPartial': 'part of the year: the books started later',
  'fin.thr.kor.prevNone': 'No books in {year}',
  'fin.thr.kor.statusOk': 'Below €20,000',
  'fin.thr.kor.statusNear': 'Close to €20,000',
  'fin.thr.kor.statusExceeded': 'Over €20,000',
  'fin.thr.kor.exemptCounted': {
    one: 'Counted: 1 exempt sale of rent or financial or insurance services ({amount}).',
    other: 'Counted: {n} exempt sales of rent or financial or insurance services ({amount}).',
  },
  'fin.thr.kor.exemptToCheck': {
    one: 'Not counted yet: 1 exempt sale ({amount}). Rent and financial or insurance services count for KOR, other exempt sales such as care or lessons don’t. Check it.',
    other:
      'Not counted yet: {n} exempt sales ({amount}). Rent and financial or insurance services count for KOR, other exempt sales such as care or lessons don’t. Check them.',
  },
  'fin.thr.kor.incomeToCheck': {
    one: 'Not counted yet: 1 booking without VAT on an account that may not hold sales ({amount}), such as a grant. Check it.',
    other:
      'Not counted yet: {n} bookings without VAT on an account that may not hold sales ({amount}), such as a grant. Check them.',
  },
  'fin.thr.setAccounts': {
    one: 'Say what {accounts} holds in Settings → Finance → Accounts.',
    other: 'Say what {accounts} hold in Settings → Finance → Accounts.',
  },
  'fin.thr.kor.excluded': 'Left out: {items}.',
  'fin.thr.kor.exAbroad': 'sales taxed abroad {amount}',
  'fin.thr.kor.exNoneStandard': 'income without VAT that isn’t KOR turnover, such as interest {amount}',
  'fin.thr.kor.needsVat': {
    one: '1 sale without VAT after KOR ended ({amount}). It needs VAT.',
    other: '{n} sales without VAT after KOR ended ({amount}). They need VAT.',
  },
  'fin.thr.kor.toReview': {
    one: '1 sale still has VAT to check and isn’t counted yet.',
    other: '{n} sales still have VAT to check and aren’t counted yet.',
  },
  'fin.thr.kor.crossing':
    'Booking {entry} on {date} ({amount}) takes {year} turnover past €20,000. From that sale on you charge VAT and file returns.',
  'fin.thr.kor.crossingUntaxed': 'Some of its lines have no VAT set yet: set it first.',
  'fin.thr.kor.ended': 'KOR no longer applies from {date}: you charge VAT and file returns.',
  'fin.thr.kor.endBtn': 'End KOR from {date}',
  'fin.thr.kor.endConfirmTitle': 'End KOR from {date}?',
  'fin.thr.kor.endConfirmBody':
    'KOR ends on {dayBefore} and you charge VAT from {date}, the day of that sale. Tell the tax office in Mijn Belastingdienst Zakelijk. You can’t use KOR again for the rest of this year and next year.',
  'fin.thr.kor.endConfirmYes': 'End KOR',
  'fin.thr.kor.endDone': 'KOR ended on {dayBefore}. You charge VAT from {date}.',
  'fin.thr.kor.endRedrafted': {
    one: '1 purchase draft was made again with the VAT you can claim back.',
    other: '{n} purchase drafts were made again with the VAT you can claim back.',
  },
  'fin.thr.kor.endFuture': 'That sale is dated after today ({date}). End KOR on or after that day.',

  'fin.thr.euKor.title': 'EU-KOR (€100,000)',
  'fin.thr.euKor.off': 'Off for this business. Turn it on in Settings if you take part in EU-KOR.',
  'fin.thr.euKor.startsOn': 'EU-KOR applies from {date}.',
  'fin.thr.euKor.endedNote': 'EU-KOR no longer applies. The reports of the quarters it applied in stay here.',
  'fin.thr.euKor.exceeded':
    'Turnover in the EU passed €100,000: EU-KOR ends from that sale. Tell the tax office within 15 days.',
  'fin.thr.euKor.quarter': 'Quarter',
  'fin.thr.euKor.quarterTitle': 'Quarterly turnover report for {quarter} · file by {due}',
  'fin.thr.euKor.quarterNote':
    'File it every quarter within a month after it ends, also when turnover is €0.',
  'fin.thr.euKor.notRequired': 'No quarterly report for {quarter}: EU-KOR didn’t apply then.',
  'fin.thr.euKor.exportCsv': 'Download EU-KOR CSV',
  'fin.thr.euKor.colCountry': 'Country',
  'fin.thr.euKor.colInScheme': 'EU-KOR',
  'fin.thr.euKor.yes': 'Yes',
  'fin.thr.euKor.no': 'No',
  'fin.thr.euKor.unknown': {
    one: '1 EU sale ({amount}) can’t be placed in a country. Add the customer’s country or VAT id.',
    other: '{n} EU sales ({amount}) can’t be placed in a country. Add the customers’ country or VAT id.',
  },

  'fin.thr.dist.title': 'Goods and digital services to private customers in the EU (€10,000)',
  'fin.thr.dist.foreignVat': 'You charge the customer’s country’s VAT on these sales.',
  'fin.thr.dist.opted':
    'You chose to charge the customer’s country’s VAT below €10,000 from {date}. That choice lasts at least two years.',
  'fin.thr.dist.exceeded':
    'Goods sent and digital services sold to private customers in other EU countries passed €10,000. From the sale that passed it you charge the customer’s country’s VAT on them. Other services stay Dutch.',
  'fin.thr.dist.near':
    'Goods sent and digital services sold to private customers in other EU countries are close to €10,000. Other services don’t count.',
  'fin.thr.dist.ok': 'Below €10,000: Dutch VAT applies to these sales. Other services don’t count.',
  'fin.thr.dist.none':
    'No goods or digital services sold to private customers in other EU countries in {year}.',
  'fin.thr.dist.toCheck': {
    one: 'Check 1 sale to a customer elsewhere in the EU ({amount}): add the VAT id if it’s a business. Goods and digital services count here, other services don’t. Until then it stays Dutch.',
    other:
      'Check {n} sales to customers elsewhere in the EU ({amount}): add the VAT id where it’s a business. Goods and digital services count here, other services don’t. Until then they stay Dutch.',
  },

  // Overview: notes about the limits
  'fin.ov.thr.kor.near': 'KOR turnover in {year} is {amount} of {limit}.',
  'fin.ov.thr.kor.exceeded': 'KOR turnover in {year} passed {limit} ({amount}). KOR ends from that sale.',
  'fin.ov.thr.kor.prevExceeded':
    'Turnover last year passed {limit}: check whether KOR still applies in {year}.',
  'fin.ov.thr.eu_kor.near': 'EU-KOR turnover in {year} is {amount} of {limit}.',
  'fin.ov.thr.eu_kor.prevExceeded':
    'Turnover in the EU passed {limit} last year, so EU-KOR doesn’t apply in {year}.',
  'fin.ov.thr.eu_kor.exceeded':
    'EU-KOR turnover in {year} passed {limit} ({amount}). Tell the tax office within 15 days.',
  'fin.ov.thr.distance_sales.prevExceeded':
    'Goods and digital services to private customers in other EU countries passed {limit} last year: charge the customer’s country’s VAT on them in {year}.',
  'fin.ov.thr.distance_sales.near':
    'Goods and digital services to private customers in other EU countries: {amount} of {limit} in {year}.',
  'fin.ov.thr.distance_sales.exceeded':
    'Goods and digital services to private customers in other EU countries passed {limit} in {year} ({amount}). Charge the customer’s country’s VAT on them.',
  'fin.ov.thr.icp_goods.near': 'Goods to EU businesses in {quarter}: {amount} of {limit}.',
  'fin.ov.thr.icp_goods.exceeded':
    'Goods to EU businesses passed {limit} in {quarter} ({amount}). File the Opgaaf ICP every month.',
  'fin.ov.thr.icp_goods.earlier':
    'Goods to EU businesses passed {limit} in {quarter}, so you file the Opgaaf ICP every month for now.',
  'fin.ov.thr.openVat': 'Open VAT report',
  'fin.ov.thr.openIcp': 'Open Opgaaf ICP',

  // A sales draft held at the KOR limit
  'fin.look.kor_threshold_crossed.taxed':
    'This sale takes {year} KOR turnover past {limit} ({before} + {sale}). End KOR from {date} first, then book it.',
  'fin.look.kor_threshold_crossed.untaxed':
    'This sale takes {year} KOR turnover past {limit} ({before} + {sale}), so normal VAT rules apply. Set the VAT on each line first: a rate, VAT shifted to the customer, 0% or exempt.',
  'fin.look.kor_threshold_crossed.after_taxed':
    'KOR turnover passed {limit} on {date}. End KOR from that day first, then book this sale.',
  'fin.look.kor_threshold_crossed.after_untaxed':
    'KOR turnover passed {limit} on {date}, so normal VAT rules apply to this later sale. Set the VAT on each line first.',
  'fin.look.kor_threshold_crossed.later':
    'With this sale, booking {entry} on {date} takes KOR turnover past {limit}. Check the VAT on that sale.',
  'fin.look.kor_threshold_crossed.laterDraft':
    'With this sale, a sale on {date} takes KOR turnover past {limit}. Check the VAT on that sale.',
  'fin.look.kor_ended_no_vat':
    'KOR no longer applies from {date}, so normal VAT rules apply to this sale. Set the VAT on each line first.',

  // Refusals of End KOR
  'fin.err.kor_end_refused': 'KOR can’t end from that day.',
  'fin.err.kor_end_refused.not_kor': 'KOR doesn’t apply on that day, so there is nothing to end.',
  'fin.err.kor_end_refused.later_period':
    'A later VAT period follows that day. Change the VAT settings in Settings instead.',
  'fin.err.kor_end_refused.crossing_changed':
    'The sale that takes turnover past €20,000 changed. Look at it again.',

  // Settings → Finance → Business (Opgaaf ICP, EU-KOR, goods sent to private customers in the EU)
  'fin.biz.icpKorSection': 'Opgaaf ICP, EU-KOR and sales to private customers in the EU',
  'fin.biz.icpPeriod': 'File the Opgaaf ICP',
  'fin.biz.icpPeriodDefault': 'Quarterly (default)',
  'fin.biz.icpPeriodHint':
    'Every quarter, or every month. Goods to EU businesses above €50,000 in a quarter mean filing every month. A change counts from the first quarter that starts on or after its date.',
  'fin.biz.icpYearlyPermit': 'I have a permit to file the Opgaaf ICP once a year',
  'fin.biz.icpYearlyPermitHint':
    'From the tax office, with yearly VAT returns, turnover at most €200,000 and EU supplies at most €15,000. It covers a whole year: a year it doesn’t cover from start to end is filed per quarter.',
  'fin.biz.icpYearlyPermitDue': 'Filing date on the permit',
  'fin.biz.icpYearlyPermitDueHint': 'As it says on the permit. Whombat asks for it while it’s empty.',
  'fin.biz.euKor': 'I take part in EU-KOR',
  'fin.biz.euKorHint':
    'From 1 January 2025, up to €100,000 turnover in the EU. You report turnover every quarter, also when it is €0.',
  'fin.biz.euKorCountries': 'EU-KOR countries',
  'fin.biz.euKorCountriesHint':
    'The other EU countries where you use EU-KOR. The Netherlands has its own KOR.',
  'fin.biz.distanceSalesForeignVat':
    'I charge the customer’s country’s VAT on goods sent to private customers in the EU',
  'fin.biz.distanceSalesForeignVatHint':
    'Needed once these sales pass €10,000 a year. Whombat then leaves them out of the Dutch KOR count.',
  'fin.biz.distanceSalesOptedForeign': 'I chose that below €10,000',
  'fin.biz.distanceSalesOptedForeignHint':
    'A choice you make with the tax office. It lasts at least two years.',
} as const;
