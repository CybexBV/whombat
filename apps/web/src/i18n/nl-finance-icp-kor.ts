/**
 * Finance ICP listing (item 17) and KOR / EU-KOR / EU distance-sales thresholds (item 16 part 2) copy (Dutch, informal “je”).
 * Kept in its own file so `nl-finance.ts` stays well under the line cap.
 */
import type { MessageValue as MessageEntry } from '@whombat/core/i18n';
import type { EN_FINANCE_ICP_KOR } from './en-finance-icp-kor';

export const NL_FINANCE_ICP_KOR = {
  // Rapporten → Opgaaf ICP
  'fin.rep.seg.icp': 'Opgaaf ICP',
  'fin.icp.hero.goods': 'EU-goederen',
  'fin.icp.hero.services': 'EU-diensten',
  'fin.icp.hero.total': 'ICP-totaal',
  'fin.icp.hero.due': 'Indienen uiterlijk {date}',
  'fin.icp.hero.duePermit': 'Indienen uiterlijk {date} (jaarvergunning)',
  'fin.icp.hero.noFilingNeeded': 'Geen Opgaaf ICP nodig — geen EU-leveringen of -diensten in dit tijdvak.',
  'fin.icp.hero.noRegularDue': 'Geen indiendatum voor dit tijdvak bij je huidige ICP-tijdvak.',
  'fin.icp.hero.box3bMatch': 'Sluit aan op rubriek 3b van de btw-aangifte ({amount})',
  'fin.icp.hero.box3bDiff': 'Wijkt {diff} af van rubriek 3b van de btw-aangifte ({box3b})',
  'fin.icp.hero.box3bRounding': 'Afrondingsverschil in hele euro’s met rubriek 3b: {diff}',
  'fin.icp.cadence.title': 'ICP-tijdvak & €50.000-grens goederen',
  'fin.icp.cadence.effective': 'Geldend tijdvak: {cadence} (gekozen: {chosen})',
  'fin.icp.cadence.month': 'Per maand',
  'fin.icp.cadence.quarter': 'Per kwartaal',
  'fin.icp.cadence.year': 'Per jaar',
  'fin.icp.cadence.goodsMonthly':
    'EU-goederen kwamen in dit kwartaal of een van de vier vorige kwartalen boven €50.000 uit: dien Opgaaf ICP per maand in.',
  'fin.icp.cadence.quartersLeft': {
    one: 'Nog 1 aaneengesloten kwartaal op of onder €50.000 voordat ICP per kwartaal voor goederen weer mag.',
    other:
      'Nog {n} aaneengesloten kwartalen op of onder €50.000 voordat ICP per kwartaal voor goederen weer mag.',
  },
  'fin.icp.cadence.crossingTitle': 'Overschrijdingskwartaal ({quarter}) — indienschema Belastingdienst',
  'fin.icp.cadence.crossingNote':
    'EU-goederen gingen in maand {month} over €50.000 heen ({total}). Whombat toont het indienschema van de Belastingdienst voor dit kwartaal zonder tweemaandsopgaven automatisch op te splitsen:',
  'fin.icp.cadence.filingMonth': 'Maandopgaaf ({months}) · uiterlijk {due}',
  'fin.icp.cadence.filingTwoMonths': 'Tweemaandsopgaaf ({months}) · uiterlijk {due}',
  'fin.icp.cadence.filingQuarter':
    'Kwartaalopgaaf ({months}) · uiterlijk {due}, daarna per maand vanaf het volgende kwartaal',
  'fin.icp.cadence.yearlyPermit': 'Voorwaarden vergunning jaaropgaaf ICP',
  'fin.icp.cadence.yearlyPermitOk':
    'Aan alle controleerbare voorwaarden is voldaan (jaaraangifte btw, omzet {turnover} ≤ €200.000, EU-leveringen {eu} ≤ €15.000). Controleer dat je geen nieuwe vervoermiddelen levert.',
  'fin.icp.cadence.yearlyPermitWarn':
    'Voor een jaaropgaaf ICP is een schriftelijke vergunning van de Belastingdienst nodig (vóór 1 mei aanvragen voor dit jaar), jaaraangifte btw, totale omzet ≤ €200.000 ({turnover}) en EU-prestaties ≤ €15.000 ({eu}).',
  'fin.icp.goods.title': 'Goederen naar EU-ondernemers',
  'fin.icp.services.title': 'Diensten naar EU-ondernemers',
  'fin.icp.col.country': 'Land',
  'fin.icp.col.vatId': 'Btw-id klant',
  'fin.icp.col.customer': 'Klant',
  'fin.icp.col.lines': 'Regels',
  'fin.icp.col.amount': 'Bedrag',
  'fin.icp.col.whole': 'Hele euro’s',
  'fin.icp.noneRows': 'Geen in dit tijdvak.',
  'fin.icp.issues.title': {
    one: '1 EU-prestatie mist een geldig EU-btw-id',
    other: '{n} EU-prestaties missen een geldig EU-btw-id',
  },
  'fin.icp.issues.sub':
    'Deze regels uit rubriek 3b konden nog niet op de Opgaaf ICP worden gezet. Vul het EU-btw-id van de klant aan of controleer het.',
  'fin.icp.issue.missing_vat_id': 'Btw-id van de klant ontbreekt',
  'fin.icp.issue.invalid_eu_vat_id': 'Geen geldig EU-btw-id ({vatId})',
  'fin.icp.issue.xi_service_not_eu':
    'Noord-Ierland (XI) telt alleen als EU voor goederen, niet voor diensten ({vatId})',
  'fin.icp.portalLimit':
    'Meer dan 100 regels in een onderdeel: Mijn Belastingdienst Zakelijk accepteert maximaal 100 regels per onderdeel — gebruik de CSV-export met boekhoudsoftware of je adviseur.',
  'fin.icp.hintDates':
    'Opgaaf ICP rekent EU-goederen op factuurdatum en EU-diensten op de datum waarop de dienst is geleverd. Whombat telt boekingen op boekingsdatum en dient niets in: neem de bedragen over of stuur de CSV naar je accountant.',
  'fin.icp.hintKor':
    'Dit tijdvak valt onder de KOR of is volledig vrijgesteld: onder de Nederlandse KOR doe je geen Opgaaf ICP voor KOR-leveringen.',

  // Rapporten → Btw-aangifte → KOR, EU-KOR & EU-afstandsverkopen
  'fin.thr.title': 'Btw-omzetgrenzen ({year})',
  'fin.thr.sub': 'Bijgehouden per kalenderjaar zoals de Belastingdienst omzet telt. Whombat dient niets in.',
  'fin.thr.kor.title': 'Nederlandse KOR (€20.000)',
  'fin.thr.kor.thisYear': 'Omzet {year}',
  'fin.thr.kor.prevYear': 'Omzet {year}',
  'fin.thr.kor.prevPartial': 'deels jaar (boeken begonnen later)',
  'fin.thr.kor.prevNone': 'Geen boeken in {year}',
  'fin.thr.kor.statusOk': 'Binnen grens van €20.000',
  'fin.thr.kor.statusNear': 'Bijna op €20.000',
  'fin.thr.kor.statusExceeded': 'Boven €20.000',
  'fin.thr.kor.excluded':
    'Niet meegeteld voor de KOR: {items}. Controleer vrijgestelde onroerende zaken, financiële diensten en verzekeringen (die tellen wel mee) en gebruikte bedrijfsmiddelen.',
  'fin.thr.kor.exExempt': 'vrijgesteld {amount}',
  'fin.thr.kor.exForeignEu': 'EU-diensten {amount}',
  'fin.thr.kor.exOutsideEu': 'diensten buiten EU {amount}',
  'fin.thr.kor.exNoneStandard': 'geen btw op normale dagen {amount}',
  'fin.thr.kor.toReview': {
    one: '1 omzetregel heeft nog btw om te controleren en telt nog niet mee.',
    other: '{n} omzetregels hebben nog btw om te controleren en tellen nog niet mee.',
  },
  'fin.thr.kor.crossing':
    'Boeking {entry} op {date} ({amount}) brengt de omzet van {year} boven €20.000. Vanaf die verkoop bereken je weer btw en doe je weer aangifte.',
  'fin.thr.kor.crossingUntaxed':
    'Op die overschrijdende verkoop staat nog geen btw — controleer en pas de btw aan.',
  'fin.thr.kor.endBtn': 'KOR beëindigen vanaf {date}',
  'fin.thr.kor.endConfirmTitle': 'KOR beëindigen vanaf {date}?',
  'fin.thr.kor.endConfirmBody':
    'De KOR sluit op {dayBefore}, en normale btw-aangifte begint op {date} (de dag van de overschrijdende verkoop). Meld je af via Mijn Belastingdienst Zakelijk; opnieuw aanmelden kan de rest van dit jaar en het volgende kalenderjaar niet.',
  'fin.thr.kor.endConfirmYes': 'Bevestigen — KOR beëindigen',
  'fin.thr.kor.endDone': 'KOR gesloten op {dayBefore}; normale btw-aangifte begint op {date}.',
  'fin.thr.kor.endFuture':
    'De datum van overschrijding ({date}) ligt na vandaag: sla het einde van de KOR op op of na die dag.',

  'fin.thr.euKor.title': 'EU-KOR (€100.000)',
  'fin.thr.euKor.off':
    'Niet ingeschakeld voor dit bedrijf (zet aan bij Instellingen als je sinds 1 jan 2025 meedoet aan de EU-KOR).',
  'fin.thr.euKor.exceeded':
    'De EU-brede omzet kwam boven €100.000: de EU-KOR eindigt vanaf de overschrijdende verkoop. Dien binnen 15 dagen het beëindigingsformulier EU-KOR in bij de Belastingdienst.',
  'fin.thr.euKor.quarterTitle': 'Opgaaf kwartaalomzet ({quarter}) · uiterlijk {due}',
  'fin.thr.euKor.quarterNote': 'Dien elk kwartaal binnen een maand na afloop in — ook als de omzet €0 is.',
  'fin.thr.euKor.exportCsv': 'EU-KOR CSV exporteren',
  'fin.thr.euKor.colCountry': 'EU-land',
  'fin.thr.euKor.colInScheme': 'EU-KOR',
  'fin.thr.euKor.yes': 'Ja',
  'fin.thr.euKor.no': 'Nee',
  'fin.thr.euKor.unknown':
    '{count} EU-regel(s) zonder land van de klant ({amount}) — vul het land van de klant aan.',

  'fin.thr.dist.title': 'EU-afstandsverkopen & digitale diensten (€10.000)',
  'fin.thr.dist.opted': 'Vrijwillig gekozen voor buitenlandse EU-btw / OSS (geldt minimaal 2 jaar).',
  'fin.thr.dist.exceeded':
    'EU-afstandsverkopen en digitale diensten aan particulieren gingen boven €10.000: bereken vanaf de overschrijdende verkoop btw van het bestemmingsland via OSS (Unieregeling), lokale registratie (rubriek 3c) of EU-KOR.',
  'fin.thr.dist.near': 'EU-afstandsverkopen en digitale diensten aan particulieren naderen €10.000.',
  'fin.thr.dist.ok':
    'Binnen de EU-grens van €10.000 voor particulieren (Nederlandse btw geldt, tenzij je vrijwillig koos voor buitenlandse btw of een vaste inrichting in een ander EU-land hebt).',
  'fin.thr.dist.none': 'Geen EU-afstandsverkopen of digitale diensten aan particulieren geboekt in {year}.',

  // Overzicht rustige drempelnotities
  'fin.ov.thr.kor.near': 'KOR-omzet in {year} is {amount} van {limit} — bijna op de KOR-grens.',
  'fin.ov.thr.kor.exceeded':
    'KOR-omzet in {year} bereikte {amount} (grens {limit}) — KOR eindigt vanaf de overschrijdende verkoop.',
  'fin.ov.thr.kor.prevExceeded':
    'De omzet van vorig jaar ging over {limit}: controleer of de KOR in {year} geldt.',
  'fin.ov.thr.eu_kor.near': 'EU-KOR-omzet in {year} is {amount} van {limit} in de hele EU.',
  'fin.ov.thr.eu_kor.exceeded':
    'EU-KOR-omzet in {year} bereikte {amount} (grens {limit}) — dien beëindiging binnen 15 dagen in.',
  'fin.ov.thr.distance_sales.near': 'EU-afstandsverkopen in {year} zijn {amount} van {limit}.',
  'fin.ov.thr.distance_sales.exceeded':
    'EU-afstandsverkopen in {year} gingen boven {limit} ({amount}) — buitenlandse EU-btw / OSS geldt.',
  'fin.ov.thr.icp_goods.near': 'EU-goederen in {quarter} zijn {amount} van {limit} — bijna maandelijks ICP.',
  'fin.ov.thr.icp_goods.exceeded':
    'EU-goederen gingen boven {limit} ({quarter}: {amount}) — dien Opgaaf ICP per maand in.',
  'fin.ov.thr.openVat': 'Btw-rapport openen',
  'fin.ov.thr.openIcp': 'Opgaaf ICP openen',

  // Live `look`-reden voor KOR-overschrijding
  'fin.look.kor_threshold_crossed.taxed':
    'Deze verkoop brengt de KOR-omzet van {year} boven {limit} ({before} + {sale}): bevestig eerst het einde van de KOR vanaf {date} en boek deze belaste verkoop daarna.',
  'fin.look.kor_threshold_crossed.untaxed':
    'Deze verkoop brengt de KOR-omzet van {year} boven {limit} ({before} + {sale}): deze verkoop zelf moet met btw worden belast en de KOR eindigt vanaf {date}.',

  // Instellingen → Financiën → Bedrijf (ICP, EU-KOR & afstandsverkopen)
  'fin.biz.icpKorSection': 'Opgaaf ICP, EU-KOR & EU-afstandsverkopen',
  'fin.biz.icpPeriod': 'Tijdvak Opgaaf ICP',
  'fin.biz.icpPeriodDefault': 'Per kwartaal (standaard)',
  'fin.biz.icpPeriodHint':
    'Standaard per kwartaal, of per maand. Boven €50.000 aan EU-goederen in een kwartaal is maandelijkse Opgaaf ICP verplicht.',
  'fin.biz.icpYearlyPermit': 'Schriftelijke vergunning Belastingdienst voor jaaropgaaf ICP',
  'fin.biz.icpYearlyPermitHint':
    'Alleen met schriftelijke vergunning (vóór 1 mei aanvragen; jaaraangifte btw, omzet ≤ €200.000, EU-prestaties ≤ €15.000).',
  'fin.biz.icpYearlyPermitDue': 'Indiendatum op jaarvergunning ICP (optioneel)',
  'fin.biz.icpYearlyPermitDueHint': 'Laat leeg voor de standaarddatum van 31 januari.',
  'fin.biz.euKor': 'Doet mee aan de EU-KOR',
  'fin.biz.euKorHint':
    'Beschikbaar sinds 1 januari 2025 tot €100.000 EU-brede omzet; vraagt elk kwartaal een opgaaf kwartaalomzet, ook bij €0.',
  'fin.biz.euKorCountries': 'EU-KOR-landen (andere EU-lidstaten)',
  'fin.biz.euKorCountriesHint':
    'Kies de andere EU-lidstaten waar dit bedrijf de EU-KOR toepast (voor Nederland geldt de Nederlandse KOR).',
  'fin.biz.distanceSalesOptedForeign': 'Berekent vrijwillig buitenlandse EU-btw / OSS onder €10.000',
  'fin.biz.distanceSalesOptedForeignHint':
    'Vink aan als je vrijwillig btw van het bestemmingsland berekent voor EU-particulieren onder €10.000 (geldt minimaal 2 jaar).',
} as const satisfies Record<keyof typeof EN_FINANCE_ICP_KOR, MessageEntry>;
