/**
 * Woorden voor de Opgaaf ICP, de grenzen van de KOR en de EU-KOR en de €10.000 voor goederen naar particulieren in de
 * EU (Nederlands, informeel “je”). In een eigen bestand zodat `nl-finance.ts` ruim onder de regelgrens blijft.
 */
import type { MessageValue as MessageEntry } from '@whombat/core/i18n';
import type { EN_FINANCE_ICP_KOR } from './en-finance-icp-kor';

export const NL_FINANCE_ICP_KOR = {
  // Rapporten → Opgaaf ICP
  'fin.rep.seg.icp': 'Opgaaf ICP',
  'fin.icp.hero.goods': 'EU-goederen',
  'fin.icp.hero.services': 'EU-diensten',
  'fin.icp.hero.total': 'Totaal Opgaaf ICP',
  'fin.icp.hero.due': 'Indienen uiterlijk {date}',
  'fin.icp.hero.duePermit': 'Indienen uiterlijk {date} (jaarvergunning)',
  'fin.icp.hero.noFilingNeeded':
    'Geen leveringen naar andere EU-landen in dit tijdvak, dus geen Opgaaf ICP nodig.',
  'fin.icp.hero.notOneFiling': 'Dit tijdvak is geen eigen opgaaf: de bedragen horen in de opgaven hieronder.',
  'fin.icp.hero.dateMissing': 'Vul de indiendatum van je jaarvergunning in bij Instellingen.',
  'fin.icp.hero.noFiling': 'Voor dit tijdvak doe je geen Opgaaf ICP.',
  'fin.icp.hero.box3bMatch': 'Klopt met rubriek 3b van de btw-aangifte ({amount})',
  'fin.icp.hero.box3bDiff': 'Wijkt {diff} af van rubriek 3b van de btw-aangifte ({box3b})',
  'fin.icp.hero.box3bRounding': 'Afgerond op hele euro’s wijkt het {diff} af van rubriek 3b',
  'fin.icp.box3b.corrections': 'Correcties van eerdere opgaven: {amount}',
  'fin.icp.box3b.unassigned': 'Leveringen zonder geldig EU-btw-id: {amount}',
  'fin.icp.box3b.timing': 'Geleverd in een ander tijdvak dan geboekt: {amount}',
  'fin.icp.cadence.title': 'Wanneer je indient',
  'fin.icp.cadence.effective': 'Indienen: {cadence}. Gekozen bij Instellingen: {chosen}.',
  'fin.icp.cadence.month': 'Per maand',
  'fin.icp.cadence.quarter': 'Per kwartaal',
  'fin.icp.cadence.year': 'Per jaar',
  'fin.icp.cadence.goodsMonthly':
    'Goederen naar EU-ondernemers kwamen in dit kwartaal of een van de vier ervoor boven €50.000, dus je dient elke maand in.',
  'fin.icp.cadence.quartersLeft': {
    one: 'Na nog 1 kwartaal op of onder €50.000 mag je weer per kwartaal indienen.',
    other: 'Na nog {n} kwartalen op of onder €50.000 mag je weer per kwartaal indienen.',
  },
  'fin.icp.cadence.crossingTitle': 'Goederen kwamen in {month} boven €50.000',
  'fin.icp.cadence.crossingNote':
    'Goederen naar EU-ondernemers kwamen in {quarter} op {total}. Vanaf die maand dien je elke maand in.',
  'fin.icp.filings.title': {
    one: 'De opgaaf voor dit tijdvak',
    other: 'De {n} opgaven voor dit tijdvak',
  },
  'fin.icp.filings.line': '{range} · uiterlijk {due}',
  'fin.icp.filings.lineNoDate': '{range} · vul de datum van de vergunning in bij Instellingen',
  'fin.icp.permit.title': 'Jaarvergunning',
  'fin.icp.permit.ok':
    'De boeken voldoen aan de voorwaarden van de vergunning: btw-aangifte per jaar, omzet {turnover} (hoogstens €200.000) en EU-leveringen {eu} (hoogstens €15.000). Kijk na dat je geen nieuwe vervoermiddelen levert.',
  'fin.icp.permit.fails':
    'De boeken voldoen niet aan de voorwaarden van de vergunning: btw-aangifte per jaar, omzet hoogstens €200.000 (nu {turnover}) en EU-leveringen hoogstens €15.000 (nu {eu}). Dien elk kwartaal in en meld het aan de Belastingdienst.',
  'fin.icp.permit.none':
    'Eens per jaar indienen kan alleen met een vergunning van de Belastingdienst. Zonder vergunning dien je elk kwartaal in.',
  'fin.icp.goods.title': 'Goederen naar EU-ondernemers',
  'fin.icp.services.title': 'Diensten naar EU-ondernemers',
  'fin.icp.corrections.title': 'Correcties van eerdere opgaven',
  'fin.icp.corrections.sub':
    'Creditnota’s voor leveringen uit een eerdere opgaaf. Geef ze op als correctie van het tijdvak van die opgaaf.',
  'fin.icp.col.country': 'Land',
  'fin.icp.col.vatId': 'Btw-id klant',
  'fin.icp.col.customer': 'Klant',
  'fin.icp.col.kind': 'Soort',
  'fin.icp.col.corrects': 'Corrigeert',
  'fin.icp.col.lines': 'Regels',
  'fin.icp.col.amount': 'Bedrag',
  'fin.icp.col.whole': 'Hele euro’s',
  'fin.icp.kind.goods': 'Goederen',
  'fin.icp.kind.services': 'Diensten',
  'fin.icp.noneRows': 'Geen in dit tijdvak.',
  'fin.icp.issues.title': {
    one: '1 levering heeft een geldig EU-btw-id nodig',
    other: '{n} leveringen hebben een geldig EU-btw-id nodig',
  },
  'fin.icp.issues.sub':
    'Deze regels uit rubriek 3b staan nog niet op de Opgaaf ICP. Vul het btw-id van de klant aan of kijk het na.',
  'fin.icp.issue.missing_vat_id': 'Geen btw-id voor deze klant',
  'fin.icp.issue.invalid_eu_vat_id': '{vatId} is geen geldig EU-btw-id',
  'fin.icp.issue.xi_service_not_eu':
    'Noord-Ierland (XI) telt als EU voor goederen, niet voor diensten ({vatId})',
  'fin.icp.timing.here': {
    one: '1 levering hier is in een ander tijdvak geboekt',
    other: '{n} leveringen hier zijn in een ander tijdvak geboekt',
  },
  'fin.icp.timing.elsewhere': {
    one: '1 levering die hier is geboekt, hoort in een ander tijdvak',
    other: '{n} leveringen die hier zijn geboekt, horen in een ander tijdvak',
  },
  'fin.icp.timing.sub':
    'Goederen tellen op de factuurdatum (uiterlijk de 15e van de maand na de levering), diensten op de dag waarop je ze leverde.',
  'fin.icp.timing.row': 'Geboekt {booked} · telt op {date}',
  'fin.icp.servicesByInvoice': {
    one: '1 dienst heeft geen leverdatum op de factuur, dus hij telt op de factuurdatum. Kijk hem na.',
    other: '{n} diensten hebben geen leverdatum op de factuur, dus ze tellen op de factuurdatum. Kijk ze na.',
  },
  'fin.icp.portalLimit':
    'Meer dan 100 regels in een onderdeel. Mijn Belastingdienst Zakelijk neemt er hoogstens 100 per onderdeel: gebruik de CSV in boekhoudsoftware of stuur hem naar je accountant.',
  'fin.icp.hintDates': 'Whombat dient niets in: neem de bedragen over of stuur de CSV naar je accountant.',
  'fin.icp.hintKor': 'Onder de KOR of een volledige vrijstelling doe je voor dit tijdvak geen Opgaaf ICP.',

  // Het dossier van een verkoopfactuur: de dag van levering, die de verkoop in de Opgaaf ICP dateert
  'fin.f.supplyDate': 'Leverdatum',

  // Instellingen → Financiën → Grootboekrekeningen: wat er op een opbrengstrekening staat, voor de btw-grenzen
  'fin.acc.revenueKind': 'Wat erop staat',
  'fin.acc.revenueKind.none': 'Niet gezegd',
  'fin.acc.revenueKind.goods': 'Goederen',
  'fin.acc.revenueKind.services': 'Diensten',
  'fin.acc.revenueKind.digital_services': 'Digitale diensten',
  'fin.acc.revenueKind.rent': 'Verhuur van vastgoed',
  'fin.acc.revenueKind.financial': 'Financiële of verzekeringsdiensten',
  'fin.acc.revenueKind.not_sale': 'Geen verkoop (rente, subsidies)',

  // Rapporten → Btw-aangifte → KOR, EU-KOR en goederen naar particulieren in de EU
  'fin.thr.title': 'Btw-grenzen ({year})',
  'fin.thr.sub': 'Geteld per kalenderjaar, zoals de Belastingdienst omzet telt. Whombat dient niets in.',
  'fin.thr.kor.title': 'KOR (€20.000)',
  'fin.thr.kor.thisYear': 'Omzet {year}',
  'fin.thr.kor.prevYear': 'Omzet {year}',
  'fin.thr.kor.prevPartial': 'deel van het jaar: de boeken begonnen later',
  'fin.thr.kor.prevNone': 'Geen boeken in {year}',
  'fin.thr.kor.statusOk': 'Onder €20.000',
  'fin.thr.kor.statusNear': 'Bijna €20.000',
  'fin.thr.kor.statusExceeded': 'Boven €20.000',
  'fin.thr.kor.exemptCounted': {
    one: 'Meegeteld: 1 vrijgestelde verkoop van huur of financiële of verzekeringsdiensten ({amount}).',
    other: 'Meegeteld: {n} vrijgestelde verkopen van huur of financiële of verzekeringsdiensten ({amount}).',
  },
  'fin.thr.kor.exemptToCheck': {
    one: 'Nog niet meegeteld: 1 vrijgestelde verkoop ({amount}). Huur en financiële of verzekeringsdiensten tellen mee voor de KOR, andere vrijgestelde verkopen zoals zorg of lessen niet. Kijk hem na.',
    other:
      'Nog niet meegeteld: {n} vrijgestelde verkopen ({amount}). Huur en financiële of verzekeringsdiensten tellen mee voor de KOR, andere vrijgestelde verkopen zoals zorg of lessen niet. Kijk ze na.',
  },
  'fin.thr.kor.incomeToCheck': {
    one: 'Nog niet meegeteld: 1 boeking zonder btw op een rekening die misschien geen verkopen heeft ({amount}), zoals een subsidie. Kijk hem na.',
    other:
      'Nog niet meegeteld: {n} boekingen zonder btw op een rekening die misschien geen verkopen heeft ({amount}), zoals een subsidie. Kijk ze na.',
  },
  'fin.thr.setAccounts': {
    one: 'Zeg bij Instellingen → Financiën → Grootboekrekeningen wat er op {accounts} staat.',
    other: 'Zeg bij Instellingen → Financiën → Grootboekrekeningen wat er op {accounts} staat.',
  },
  'fin.thr.kor.excluded': 'Niet meegeteld: {items}.',
  'fin.thr.kor.exAbroad': 'verkopen belast in het buitenland {amount}',
  'fin.thr.kor.exNoneStandard': 'inkomsten zonder btw die geen KOR-omzet zijn, zoals rente {amount}',
  'fin.thr.kor.needsVat': {
    one: '1 verkoop zonder btw nadat de KOR stopte ({amount}). Daar hoort btw op.',
    other: '{n} verkopen zonder btw nadat de KOR stopte ({amount}). Daar hoort btw op.',
  },
  'fin.thr.kor.toReview': {
    one: 'Bij 1 verkoop moet je de btw nog nakijken. Die telt nog niet mee.',
    other: 'Bij {n} verkopen moet je de btw nog nakijken. Die tellen nog niet mee.',
  },
  'fin.thr.kor.crossing':
    'Met boeking {entry} op {date} ({amount}) komt de omzet van {year} boven €20.000. Vanaf die verkoop reken je btw en doe je aangifte.',
  'fin.thr.kor.crossingUntaxed': 'Op sommige regels staat nog geen btw: zet die eerst.',
  'fin.thr.kor.ended': 'Vanaf {date} geldt de KOR niet meer: je rekent btw en doet aangifte.',
  'fin.thr.kor.endBtn': 'KOR stoppen vanaf {date}',
  'fin.thr.kor.endConfirmTitle': 'KOR stoppen vanaf {date}?',
  'fin.thr.kor.endConfirmBody':
    'De KOR stopt op {dayBefore} en je rekent btw vanaf {date}, de dag van die verkoop. Meld het aan de Belastingdienst in Mijn Belastingdienst Zakelijk. De rest van dit jaar en volgend jaar kun je de KOR niet meer gebruiken.',
  'fin.thr.kor.endConfirmYes': 'KOR stoppen',
  'fin.thr.kor.endDone': 'De KOR stopte op {dayBefore}. Je rekent btw vanaf {date}.',
  'fin.thr.kor.endRedrafted': {
    one: '1 inkoopconcept is opnieuw gemaakt met de btw die je terugvraagt.',
    other: '{n} inkoopconcepten zijn opnieuw gemaakt met de btw die je terugvraagt.',
  },
  'fin.thr.kor.endFuture': 'Die verkoop is na vandaag gedateerd ({date}). Stop de KOR op of na die dag.',

  'fin.thr.euKor.title': 'EU-KOR (€100.000)',
  'fin.thr.euKor.off':
    'Staat uit voor dit bedrijf. Zet hem aan bij Instellingen als je meedoet aan de EU-KOR.',
  'fin.thr.euKor.startsOn': 'De EU-KOR geldt vanaf {date}.',
  'fin.thr.euKor.endedNote':
    'De EU-KOR geldt niet meer. De opgaven van de kwartalen waarin hij gold blijven hier staan.',
  'fin.thr.euKor.exceeded':
    'De omzet in de EU kwam boven €100.000: de EU-KOR stopt vanaf die verkoop. Meld het binnen 15 dagen aan de Belastingdienst.',
  'fin.thr.euKor.quarter': 'Kwartaal',
  'fin.thr.euKor.quarterTitle': 'Opgaaf kwartaalomzet voor {quarter} · uiterlijk {due}',
  'fin.thr.euKor.quarterNote': 'Dien hem elk kwartaal in binnen een maand na afloop, ook als de omzet €0 is.',
  'fin.thr.euKor.notRequired': 'Geen opgaaf kwartaalomzet voor {quarter}: de EU-KOR gold toen niet.',
  'fin.thr.euKor.exportCsv': 'EU-KOR-CSV downloaden',
  'fin.thr.euKor.colCountry': 'Land',
  'fin.thr.euKor.colInScheme': 'EU-KOR',
  'fin.thr.euKor.yes': 'Ja',
  'fin.thr.euKor.no': 'Nee',
  'fin.thr.euKor.unknown': {
    one: '1 EU-verkoop ({amount}) hoort nog bij geen land. Vul het land of het btw-id van de klant aan.',
    other:
      '{n} EU-verkopen ({amount}) horen nog bij geen land. Vul het land of het btw-id van de klanten aan.',
  },

  'fin.thr.dist.title': 'Goederen en digitale diensten aan particulieren in de EU (€10.000)',
  'fin.thr.dist.foreignVat': 'Je rekent de btw van het land van de klant op deze verkopen.',
  'fin.thr.dist.opted':
    'Je koos ervoor om onder €10.000 de btw van het land van de klant te rekenen, vanaf {date}. Die keuze geldt minstens twee jaar.',
  'fin.thr.dist.exceeded':
    'Goederen en digitale diensten aan particulieren in andere EU-landen kwamen boven €10.000. Vanaf de verkoop waarmee dat gebeurde reken je daarop de btw van het land van de klant. Andere diensten blijven Nederlands.',
  'fin.thr.dist.near':
    'Goederen en digitale diensten aan particulieren in andere EU-landen zijn bijna €10.000. Andere diensten tellen niet mee.',
  'fin.thr.dist.ok':
    'Onder €10.000: op deze verkopen geldt Nederlandse btw. Andere diensten tellen niet mee.',
  'fin.thr.dist.none': 'Geen goederen of digitale diensten aan particulieren in andere EU-landen in {year}.',
  'fin.thr.dist.toCheck': {
    one: 'Kijk 1 verkoop aan een klant elders in de EU na ({amount}): vul het btw-id aan als het een bedrijf is. Goederen en digitale diensten tellen hier mee, andere diensten niet. Tot dan blijft hij Nederlands.',
    other:
      'Kijk {n} verkopen aan klanten elders in de EU na ({amount}): vul het btw-id aan waar het een bedrijf is. Goederen en digitale diensten tellen hier mee, andere diensten niet. Tot dan blijven ze Nederlands.',
  },

  // Overzicht: notities over de grenzen
  'fin.ov.thr.kor.near': 'Je omzet voor de KOR in {year} is {amount} van {limit}.',
  'fin.ov.thr.kor.exceeded':
    'Je omzet voor de KOR in {year} kwam boven {limit} ({amount}). De KOR stopt vanaf die verkoop.',
  'fin.ov.thr.kor.prevExceeded':
    'Je omzet kwam vorig jaar boven {limit}: kijk na of de KOR in {year} nog geldt.',
  'fin.ov.thr.eu_kor.near': 'Je omzet voor de EU-KOR in {year} is {amount} van {limit}.',
  'fin.ov.thr.eu_kor.prevExceeded':
    'Je omzet in de EU kwam vorig jaar boven {limit}, dus de EU-KOR geldt in {year} niet.',
  'fin.ov.thr.eu_kor.exceeded':
    'Je omzet voor de EU-KOR in {year} kwam boven {limit} ({amount}). Meld het binnen 15 dagen aan de Belastingdienst.',
  'fin.ov.thr.distance_sales.prevExceeded':
    'Goederen en digitale diensten aan particulieren in andere EU-landen kwamen vorig jaar boven {limit}: reken daarop in {year} de btw van het land van de klant.',
  'fin.ov.thr.distance_sales.near':
    'Goederen en digitale diensten aan particulieren in andere EU-landen: {amount} van {limit} in {year}.',
  'fin.ov.thr.distance_sales.exceeded':
    'Goederen en digitale diensten aan particulieren in andere EU-landen kwamen in {year} boven {limit} ({amount}). Reken daarop de btw van het land van de klant.',
  'fin.ov.thr.icp_goods.near': 'Goederen naar EU-ondernemers in {quarter}: {amount} van {limit}.',
  'fin.ov.thr.icp_goods.exceeded':
    'Goederen naar EU-ondernemers kwamen in {quarter} boven {limit} ({amount}). Dien de Opgaaf ICP elke maand in.',
  'fin.ov.thr.icp_goods.earlier':
    'Goederen naar EU-ondernemers kwamen in {quarter} boven {limit}, dus je dient de Opgaaf ICP voorlopig elke maand in.',
  'fin.ov.thr.openVat': 'Btw-rapport openen',
  'fin.ov.thr.openIcp': 'Opgaaf ICP openen',

  // Een verkoopconcept dat bij de KOR-grens wacht
  'fin.look.kor_threshold_crossed.taxed':
    'Met deze verkoop komt je omzet voor de KOR in {year} boven {limit} ({before} + {sale}). Stop eerst de KOR vanaf {date} en boek hem daarna.',
  'fin.look.kor_threshold_crossed.untaxed':
    'Met deze verkoop komt je omzet voor de KOR in {year} boven {limit} ({before} + {sale}), dus gelden de gewone btw-regels. Zet eerst op elke regel de btw: een tarief, btw verlegd naar de klant, 0% of vrijgesteld.',
  'fin.look.kor_threshold_crossed.after_taxed':
    'Je omzet voor de KOR kwam op {date} boven {limit}. Stop eerst de KOR vanaf die dag en boek deze verkoop daarna.',
  'fin.look.kor_threshold_crossed.after_untaxed':
    'Je omzet voor de KOR kwam op {date} boven {limit}, dus voor deze latere verkoop gelden de gewone btw-regels. Zet eerst op elke regel de btw.',
  'fin.look.kor_threshold_crossed.later':
    'Met deze verkoop komt je omzet voor de KOR met boeking {entry} op {date} boven {limit}. Kijk de btw op die verkoop na.',
  'fin.look.kor_threshold_crossed.laterDraft':
    'Met deze verkoop komt je omzet voor de KOR met een verkoop op {date} boven {limit}. Kijk de btw op die verkoop na.',
  'fin.look.kor_ended_no_vat':
    'Vanaf {date} geldt de KOR niet meer, dus voor deze verkoop gelden de gewone btw-regels. Zet eerst op elke regel de btw.',

  // Weigeringen bij KOR stoppen
  'fin.err.kor_end_refused': 'De KOR kan niet vanaf die dag stoppen.',
  'fin.err.kor_end_refused.not_kor': 'Op die dag geldt de KOR niet, dus er valt niets te stoppen.',
  'fin.err.kor_end_refused.later_period':
    'Na die dag volgt nog een btw-periode. Pas de btw-instellingen aan bij Instellingen.',
  'fin.err.kor_end_refused.crossing_changed':
    'De verkoop waarmee de omzet boven €20.000 komt, is veranderd. Kijk er opnieuw naar.',

  // Instellingen → Financiën → Bedrijf (Opgaaf ICP, EU-KOR, goederen naar particulieren in de EU)
  'fin.biz.icpKorSection': 'Opgaaf ICP, EU-KOR en verkopen aan particulieren in de EU',
  'fin.biz.icpPeriod': 'Opgaaf ICP indienen',
  'fin.biz.icpPeriodDefault': 'Per kwartaal (standaard)',
  'fin.biz.icpPeriodHint':
    'Elk kwartaal, of elke maand. Boven €50.000 aan goederen naar EU-ondernemers in een kwartaal dien je elke maand in. Een wijziging telt vanaf het eerste kwartaal dat op of na de datum ervan begint.',
  'fin.biz.icpYearlyPermit': 'Ik heb een vergunning om de Opgaaf ICP eens per jaar in te dienen',
  'fin.biz.icpYearlyPermitHint':
    'Van de Belastingdienst, met btw-aangifte per jaar, omzet hoogstens €200.000 en EU-leveringen hoogstens €15.000. Hij geldt voor een heel jaar: een jaar dat hij niet van begin tot eind dekt, dien je per kwartaal in.',
  'fin.biz.icpYearlyPermitDue': 'Indiendatum op de vergunning',
  'fin.biz.icpYearlyPermitDueHint': 'Zoals op de vergunning staat. Whombat vraagt erom zolang hij leeg is.',
  'fin.biz.euKor': 'Ik doe mee aan de EU-KOR',
  'fin.biz.euKorHint':
    'Vanaf 1 januari 2025, tot €100.000 omzet in de EU. Je geeft elk kwartaal je omzet op, ook als die €0 is.',
  'fin.biz.euKorCountries': 'EU-KOR-landen',
  'fin.biz.euKorCountriesHint':
    'De andere EU-landen waar je de EU-KOR gebruikt. Nederland heeft een eigen KOR.',
  'fin.biz.distanceSalesForeignVat':
    'Ik reken de btw van het land van de klant op goederen naar particulieren in de EU',
  'fin.biz.distanceSalesForeignVatHint':
    'Nodig zodra deze verkopen boven €10.000 per jaar komen. Whombat telt ze dan niet mee voor de Nederlandse KOR.',
  'fin.biz.distanceSalesOptedForeign': 'Daarvoor gekozen onder €10.000',
  'fin.biz.distanceSalesOptedForeignHint':
    'Een keuze die je bij de Belastingdienst maakt. Die geldt minstens twee jaar.',
} as const satisfies Record<keyof typeof EN_FINANCE_ICP_KOR, MessageEntry>;
