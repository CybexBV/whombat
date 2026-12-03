/**
 * Finance ICP listing (item 17) and KOR / EU-KOR / EU distance-sales thresholds (item 16 part 2) copy (English source).
 * Kept in its own file so `en-finance.ts` stays well under the line cap.
 */
export const EN_FINANCE_ICP_KOR = {
  // Reports → ICP segment & view
  'fin.rep.seg.icp': 'ICP listing',
  'fin.icp.hero.goods': 'EU goods',
  'fin.icp.hero.services': 'EU services',
  'fin.icp.hero.total': 'ICP total',
  'fin.icp.hero.due': 'File by {date}',
  'fin.icp.hero.duePermit': 'File by {date} (yearly permit)',
  'fin.icp.hero.noFilingNeeded': 'No ICP listing needed — no EU supplies in this period.',
  'fin.icp.hero.noRegularDue': 'No due date for this period under your current ICP cadence.',
  'fin.icp.hero.box3bMatch': 'Matches VAT return box 3b ({amount})',
  'fin.icp.hero.box3bDiff': 'Differs from VAT return box 3b ({box3b}) by {diff}',
  'fin.icp.hero.box3bRounding': 'Whole-euro rounding difference with box 3b: {diff}',
  'fin.icp.cadence.title': 'ICP filing cadence & €50,000 goods check',
  'fin.icp.cadence.effective': 'Effective cadence: {cadence} (chosen: {chosen})',
  'fin.icp.cadence.month': 'Monthly',
  'fin.icp.cadence.quarter': 'Quarterly',
  'fin.icp.cadence.year': 'Yearly',
  'fin.icp.cadence.goodsMonthly':
    'EU goods passed €50,000 in this quarter or one of the four previous quarters: file ICP monthly.',
  'fin.icp.cadence.quartersLeft': {
    one: '1 more consecutive quarter at or below €50,000 before quarterly goods ICP is allowed again.',
    other: '{n} more consecutive quarters at or below €50,000 before quarterly goods ICP is allowed again.',
  },
  'fin.icp.cadence.crossingTitle': 'Crossing quarter ({quarter}) — Belastingdienst filing schedule',
  'fin.icp.cadence.crossingNote':
    'EU goods crossed €50,000 in month {month} ({total}). Whombat shows the Belastingdienst filing schedule for this quarter without auto-splitting two-month filings:',
  'fin.icp.cadence.filingMonth': 'Monthly filing ({months}) · due {due}',
  'fin.icp.cadence.filingTwoMonths': 'Two-month filing ({months}) · due {due}',
  'fin.icp.cadence.filingQuarter':
    'Quarter filing ({months}) · due {due}, then monthly from the next quarter',
  'fin.icp.cadence.yearlyPermit': 'Yearly ICP permit conditions',
  'fin.icp.cadence.yearlyPermitOk':
    'All book-checkable conditions are met (yearly VAT return, turnover {turnover} ≤ €200,000, EU supplies {eu} ≤ €15,000). Check no new means of transport are supplied.',
  'fin.icp.cadence.yearlyPermitWarn':
    'Yearly ICP requires a written Belastingdienst permit (requested before 1 May for this year), yearly VAT returns, total turnover ≤ €200,000 ({turnover}) and EU supplies ≤ €15,000 ({eu}).',
  'fin.icp.goods.title': 'Goods to EU businesses',
  'fin.icp.services.title': 'Services to EU businesses',
  'fin.icp.col.country': 'Country',
  'fin.icp.col.vatId': 'Customer VAT id',
  'fin.icp.col.customer': 'Customer',
  'fin.icp.col.lines': 'Lines',
  'fin.icp.col.amount': 'Amount',
  'fin.icp.col.whole': 'Whole euros',
  'fin.icp.noneRows': 'None in this period.',
  'fin.icp.issues.title': {
    one: '1 EU supply needs a valid EU VAT id',
    other: '{n} EU supplies need a valid EU VAT id',
  },
  'fin.icp.issues.sub':
    'These box 3b lines couldn’t be placed on the ICP listing yet. Add or check the customer’s EU VAT id.',
  'fin.icp.issue.missing_vat_id': 'Customer VAT id missing',
  'fin.icp.issue.invalid_eu_vat_id': 'Not a valid EU VAT id ({vatId})',
  'fin.icp.issue.xi_service_not_eu':
    'Northern Ireland (XI) counts as EU for goods only, not for services ({vatId})',
  'fin.icp.portalLimit':
    'More than 100 rows in a section: Mijn Belastingdienst Zakelijk accepts up to 100 rows per section — use the CSV export with accounting software or your tax advisor.',
  'fin.icp.hintDates':
    'Opgaaf ICP lists EU goods by invoice date and EU services by the date the service was supplied. Whombat counts bookings by entry date and files nothing: copy the figures or send the CSV to your accountant.',
  'fin.icp.hintKor':
    'This period is under KOR or wholly exempt: businesses under Dutch KOR don’t file Opgaaf ICP for domestic KOR supplies.',

  // Reports → VAT return → KOR, EU-KOR & EU distance sales thresholds
  'fin.thr.title': 'VAT thresholds ({year})',
  'fin.thr.sub': 'Tracked per calendar year as the Belastingdienst counts turnover. Whombat files nothing.',
  'fin.thr.kor.title': 'National KOR (€20,000)',
  'fin.thr.kor.thisYear': '{year} turnover',
  'fin.thr.kor.prevYear': '{year} turnover',
  'fin.thr.kor.prevPartial': 'partial year (books started later)',
  'fin.thr.kor.prevNone': 'No books in {year}',
  'fin.thr.kor.statusOk': 'Within €20,000 limit',
  'fin.thr.kor.statusNear': 'Nearing €20,000 limit',
  'fin.thr.kor.statusExceeded': 'Over €20,000 limit',
  'fin.thr.kor.excluded':
    'Excluded from KOR count: {items}. Check real-estate, financial and insurance exempt sales (those still count) and used business assets.',
  'fin.thr.kor.exExempt': 'exempt {amount}',
  'fin.thr.kor.exForeignEu': 'EU services {amount}',
  'fin.thr.kor.exOutsideEu': 'non-EU services {amount}',
  'fin.thr.kor.exNoneStandard': 'no-VAT on standard days {amount}',
  'fin.thr.kor.toReview': {
    one: '1 revenue line still has VAT to review and isn’t counted yet.',
    other: '{n} revenue lines still have VAT to review and aren’t counted yet.',
  },
  'fin.thr.kor.crossing':
    'Entry {entry} on {date} ({amount}) pushes {year} turnover over €20,000. From that sale on, this business charges VAT and files returns again.',
  'fin.thr.kor.crossingUntaxed': 'That crossing sale isn’t taxed with VAT yet — check and correct its VAT.',
  'fin.thr.kor.endBtn': 'End KOR from {date}',
  'fin.thr.kor.endConfirmTitle': 'End KOR from {date}?',
  'fin.thr.kor.endConfirmBody':
    'KOR will close on {dayBefore}, and standard VAT returns will start on {date} (the crossing sale’s day). Tell the Belastingdienst via Mijn Belastingdienst Zakelijk; re-entry isn’t allowed for the rest of this year and the next calendar year.',
  'fin.thr.kor.endConfirmYes': 'Confirm — end KOR',
  'fin.thr.kor.endDone': 'KOR closed on {dayBefore}; standard VAT returns start on {date}.',
  'fin.thr.kor.endFuture':
    'The crossing date ({date}) is after today: save the KOR end date on or after that day.',

  'fin.thr.euKor.title': 'EU-wide KOR (€100,000)',
  'fin.thr.euKor.off':
    'Not enabled for this business (turn on in Settings if registered for EU-KOR since 1 Jan 2025).',
  'fin.thr.euKor.exceeded':
    'EU-wide turnover passed €100,000: EU-KOR ends from the crossing sale. Submit the EU-KOR termination form to the Belastingdienst within 15 days.',
  'fin.thr.euKor.quarterTitle': 'Quarterly turnover report ({quarter}) · due {due}',
  'fin.thr.euKor.quarterNote':
    'File every quarter within one month after the quarter ends — even when turnover is €0.',
  'fin.thr.euKor.exportCsv': 'Export EU-KOR CSV',
  'fin.thr.euKor.colCountry': 'EU country',
  'fin.thr.euKor.colInScheme': 'EU-KOR',
  'fin.thr.euKor.yes': 'Yes',
  'fin.thr.euKor.no': 'No',
  'fin.thr.euKor.unknown':
    '{count} EU line(s) without a customer country ({amount}) — add the customer’s country.',

  'fin.thr.dist.title': 'EU distance sales & digital services (€10,000)',
  'fin.thr.dist.opted': 'Voluntarily opted into foreign EU VAT / OSS (binds for at least 2 years).',
  'fin.thr.dist.exceeded':
    'Combined EU B2C distance sales & digital services passed €10,000: charge destination-country VAT from the crossing sale via OSS (Unieregeling), local registration (box 3c) or EU-KOR.',
  'fin.thr.dist.near': 'Combined EU B2C distance sales & digital services are nearing €10,000.',
  'fin.thr.dist.ok':
    'Within the €10,000 EU B2C combined threshold (Dutch VAT applies unless opted into foreign VAT or established in another EU country).',
  'fin.thr.dist.none': 'No EU B2C distance sales or digital services booked in {year}.',

  // Overview calm threshold notes
  'fin.ov.thr.kor.near': 'KOR turnover in {year} is {amount} of {limit} — nearing the KOR limit.',
  'fin.ov.thr.kor.exceeded':
    'KOR turnover in {year} reached {amount} (limit {limit}) — KOR ends from the crossing sale.',
  'fin.ov.thr.kor.prevExceeded': 'Last year’s turnover passed {limit}: check KOR eligibility for {year}.',
  'fin.ov.thr.eu_kor.near': 'EU-KOR turnover in {year} is {amount} of {limit} across the EU.',
  'fin.ov.thr.eu_kor.exceeded':
    'EU-KOR turnover in {year} reached {amount} (limit {limit}) — submit termination within 15 days.',
  'fin.ov.thr.distance_sales.near': 'EU B2C distance sales in {year} are {amount} of {limit}.',
  'fin.ov.thr.distance_sales.exceeded':
    'EU B2C distance sales in {year} passed {limit} ({amount}) — foreign EU VAT / OSS applies.',
  'fin.ov.thr.icp_goods.near': 'EU goods in {quarter} are {amount} of {limit} — nearing monthly ICP.',
  'fin.ov.thr.icp_goods.exceeded': 'EU goods passed {limit} ({quarter}: {amount}) — file Opgaaf ICP monthly.',
  'fin.ov.thr.openVat': 'Open VAT report',
  'fin.ov.thr.openIcp': 'Open ICP listing',

  // Live `look` reason for KOR crossing sale
  'fin.look.kor_threshold_crossed.taxed':
    'This sale pushes {year} KOR turnover past {limit} ({before} + {sale}): confirm ending KOR from {date} first, then book this taxed sale.',
  'fin.look.kor_threshold_crossed.untaxed':
    'This sale pushes {year} KOR turnover past {limit} ({before} + {sale}): this sale itself must be taxed with VAT and KOR ends from {date}.',

  // Settings → Finance → Business (ICP, EU-KOR & distance sales)
  'fin.biz.icpKorSection': 'ICP listing, EU-KOR & EU distance sales',
  'fin.biz.icpPeriod': 'ICP listing cadence',
  'fin.biz.icpPeriodDefault': 'Quarterly (default)',
  'fin.biz.icpPeriodHint':
    'Quarterly by default, or monthly. Passing €50,000 in EU goods in a quarter requires monthly ICP.',
  'fin.biz.icpYearlyPermit': 'Written Belastingdienst permit for yearly ICP',
  'fin.biz.icpYearlyPermitHint':
    'Only with a written permit (request before 1 May; yearly VAT return, turnover ≤ €200,000, EU supplies ≤ €15,000).',
  'fin.biz.icpYearlyPermitDue': 'Due date on yearly ICP permit (optional)',
  'fin.biz.icpYearlyPermitDueHint': 'Leave empty for the standard 31 January due date.',
  'fin.biz.euKor': 'Participates in EU-wide KOR (EU-KOR)',
  'fin.biz.euKorHint':
    'Available since 1 January 2025 up to €100,000 EU-wide turnover; requires a quarterly turnover report even at €0.',
  'fin.biz.euKorCountries': 'EU-KOR countries (other EU states)',
  'fin.biz.euKorCountriesHint':
    'Pick the other EU member states where this business applies EU-KOR (NL is covered by national KOR).',
  'fin.biz.distanceSalesOptedForeign': 'Voluntarily charges foreign EU VAT / OSS below €10,000',
  'fin.biz.distanceSalesOptedForeignHint':
    'Tick if you opted into destination-country VAT for EU consumer sales under €10,000 (binds for at least 2 years).',
} as const;
