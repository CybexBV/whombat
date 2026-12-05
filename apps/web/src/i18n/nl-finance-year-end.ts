/**
 * Finance's year-end checklist (session minor 48), in Dutch (informal “je”, `docs/decisions/i18n.md`). Kept in its own
 * file so `nl-finance.ts` stays well under the line cap.
 */
import type { MessageValue as MessageEntry } from '@whombat/core/i18n';
import type { EN_FINANCE_YEAR_END } from './en-finance-year-end';

export const NL_FINANCE_YEAR_END = {
  'fin.ye.title': 'Jaarafsluiting {year}',
  'fin.ye.line':
    'Wat je accountant één keer per jaar vraagt. Whombat bewaart je antwoorden en rekent er geen belasting mee uit.',
  'fin.ye.progress': '{answered} van {total} beantwoord',
  'fin.ye.handedOn': 'Op {date} aan je accountant gegeven',
  'fin.ye.formUnknown': 'Bevestig de rechtsvorm in Instellingen om alle vragen te zien.',
  'fin.ye.early': 'Je kunt dit nu al invullen. Whombat vraagt erom op {day}, als het jaar voorbij is.',
  'fin.ye.formChanged':
    'De rechtsvorm is in Instellingen gewijzigd. Sla op om de vragen daarvan te zien: wat je typte past erbij en blijft staan.',
  'fin.ye.leftOut':
    'De rechtsvorm is in Instellingen gewijzigd, en deze antwoorden passen daar niet bij: {answers}. Ze blijven hier staan tot je opslaat, en worden dan weggelaten.',
  'fin.ye.moved.currency': 'De valuta van de boekhouding is in Instellingen gewijzigd van {was} naar {now}.',
  'fin.ye.moved.year':
    'Dit boekjaar is in Instellingen gewijzigd: het liep van {wasFrom} tot en met {wasTo}, en loopt nu van {from} tot en met {to}.',
  'fin.ye.moved.check':
    'Controleer de getallen die je daarvoor hebt getypt: typ ze opnieuw, of laat ze zoals ze zijn.',
  'fin.ye.moved.keep': 'Zo laten',
  'fin.ye.moved.field': 'Getypt voor de wijziging in Instellingen: typ het opnieuw, of laat het zo.',
  'fin.ye.gone.notOpen':
    'Het boekjaar is in Instellingen gewijzigd: {year} loopt nu van {from} tot en met {to}, en de vragen ervan openen op {opensOn}. Wat je hebt getypt blijft hier staan tot je deze pagina verlaat, maar kan tot dan niet bij dat jaar worden opgeslagen.',
  'fin.ye.gone.beforeBooks':
    'De boekhouding van dit bedrijf begint nu op {date}, dus {year} heeft geen vragen. Wat je hebt getypt blijft hier staan tot je deze pagina verlaat, maar kan niet bij dat jaar worden opgeslagen.',
  'fin.ye.gone.handedOver':
    '{year} is aan je accountant gegeven, dus deze periode toont het niet meer. Wat je hebt getypt blijft hier staan: sla het op om het aan dat jaar toe te voegen.',
  'fin.ye.otherForm':
    'Voor dit jaar zijn er nog antwoorden bewaard van toen dit bedrijf een andere rechtsvorm had: {answers}. Ze gaan niet naar je accountant, maar houden de valuta en de dagen van dit jaar vast in Instellingen.',
  'fin.ye.otherForm.clear': 'Wis ze',
  'fin.ye.settingsSaved':
    'Er zijn antwoorden voor de jaarafsluiting opgeslagen voor {years}. Wis ze eerst in Rapporten → Voor je accountant (heropen een jaar dat al aan je accountant is gegeven), en verander dit daarna.',
  'fin.ye.settingsSaved.otherForm':
    'Er zijn antwoorden voor de jaarafsluiting opgeslagen voor {years}, een deel van toen het bedrijf een andere rechtsvorm had. Wis ze eerst in Rapporten → Voor je accountant (heropen een jaar dat al aan je accountant is gegeven), en verander dit daarna.',
  'fin.ye.topic.hours': 'uren',
  'fin.ye.topic.car': 'auto',
  'fin.ye.topic.home_office': 'werkruimte thuis',
  'fin.ye.topic.assets': 'grotere aankopen',
  'fin.ye.topic.dga_salary': 'salaris',
  'fin.ye.topic.dividend': 'dividend',
  'fin.ye.topic.current_account': 'rekening-courant',
  'fin.ye.yes': 'Ja',
  'fin.ye.no': 'Nee',
  'fin.ye.save': 'Opslaan',
  'fin.ye.saved': 'Opgeslagen',
  'fin.ye.handOver': 'Aan mijn accountant gegeven',
  'fin.ye.reopen': 'Nog niet aan mijn accountant gegeven',
  'fin.ye.badAmount': 'Typ een bedrag, zoals 1250,00.',
  'fin.ye.badCount': 'Typ een heel getal van 0 tot en met {max}.',
  'fin.ye.badDividendDay': 'Kies een dag in dit boekjaar, van {from} tot en met {to}.',

  'fin.ye.q.hours': 'Hoeveel uur heb je dit jaar voor het bedrijf gewerkt?',
  'fin.ye.q.hours.hint':
    'Alles telt mee: werk voor klanten, offertes, je administratie. De Belastingdienst kijkt naar minstens 1.225 uur in het kalenderjaar.',
  'fin.ye.q.moreThanOtherWork':
    'Heb je meer tijd aan het bedrijf besteed dan aan ander werk, zoals een baan?',
  'fin.ye.q.car': 'Welke auto gebruikte je voor het bedrijf?',
  'fin.ye.q.car.none': 'Geen',
  'fin.ye.q.car.business': 'Een auto van het bedrijf',
  'fin.ye.q.car.own': 'Mijn eigen auto',
  'fin.ye.q.carPrivateKm': 'Hoeveel kilometer heb je er dit jaar privé mee gereden?',
  'fin.ye.q.carPrivateKm.hint':
    'Woon-werkverkeer telt als zakelijk. Tot 500 privékilometer per jaar, aangetoond met een rittenregistratie, betekent geen bijtelling.',
  'fin.ye.q.carTripLog': 'Heb je een rittenregistratie bijgehouden?',
  'fin.ye.q.carBusinessKm': 'Hoeveel kilometer heb je zakelijk gereden?',
  'fin.ye.q.homeOffice': 'Werk je vanuit een kamer in je huis?',
  'fin.ye.q.homeOfficeSelfContained': 'Heeft die ruimte een eigen ingang en een eigen toilet?',
  'fin.ye.q.homeOfficeSelfContained.hint':
    'Alleen zo’n ruimte kan als kosten tellen, en alleen met genoeg inkomen dat je er verdient: je accountant kijkt het na.',
  'fin.ye.q.assets':
    'Heb je dit jaar iets gekocht dat langer dan een jaar meegaat en €450 of meer kostte, zonder de btw die het bedrijf kan terugvragen?',
  'fin.ye.q.assets.hint':
    'Met de KOR of vrijgesteld werk telt de btw mee. Zo’n aankoop wordt soms verdeeld over de jaren dat hij meegaat. Wat bij elkaar hoort telt als één, zoals een computer met zijn scherm.',
  'fin.ye.q.assetsList': 'Wat, wanneer en voor hoeveel?',
  'fin.ye.q.dgaSalary': 'Welk brutoloon heeft de bv je dit jaar betaald?',
  'fin.ye.q.dgaSalary.hint':
    'Je accountant vergelijkt het met het gebruikelijk loon dat de Belastingdienst verwacht.',
  'fin.ye.q.dividend': 'Heeft de bv dit jaar dividend beschikbaar gesteld?',
  'fin.ye.q.dividendDate': 'Op welke dag?',
  'fin.ye.q.dividendAmount': 'Hoeveel, vóór dividendbelasting?',
  'fin.ye.q.dividendReturnFiled': 'Is de aangifte dividendbelasting gedaan?',
  'fin.ye.q.dividendReturnFiled.hint':
    'Die doe en betaal je binnen een maand na de dag dat het dividend beschikbaar kwam.',
  'fin.ye.q.currentAccountLoan': 'Is er een schriftelijke leningsovereenkomst tussen jou en de bv?',
  'fin.ye.q.currentAccountLoan.hint': 'Over een schriftelijke lening reken je altijd rente, hoe klein ook.',
  'fin.ye.q.caEnd': 'Hoe stond de rekening-courant op 31 december?',
  'fin.ye.q.caEnd.owner_owes': 'Ik had schuld aan de bv',
  'fin.ye.q.caEnd.bv_owes': 'De bv had schuld aan mij',
  'fin.ye.q.caEnd.zero': 'Op nul',
  'fin.ye.q.caEndAmount': 'Hoeveel?',
  'fin.ye.q.note': 'Moet je accountant nog iets anders weten?',

  'fin.ye.ca.title': 'Je rekening-courant met de bv',
  'fin.ye.ca.account': 'Rekening {code} {name}',
  'fin.ye.ca.owe': 'Op {date}: {amount} schuld aan de bv',
  'fin.ye.ca.owed': 'Op {date}: {amount} tegoed van de bv',
  'fin.ye.ca.zero': 'Op {date}: {amount}',
  'fin.ye.ca.soFar.owe': 'Tot nu toe, op {date}: {amount} schuld aan de bv',
  'fin.ye.ca.soFar.owed': 'Tot nu toe, op {date}: {amount} tegoed van de bv',
  'fin.ye.ca.soFar.zero': 'Tot nu toe, op {date}: {amount}',
  'fin.ye.ca.soFarHint': 'Whombat kijkt naar 31 december zodra die dag voorbij is.',
  'fin.ye.ca.largest': 'Hoogst dit jaar: {byYou} schuld aan de bv, {toYou} tegoed van de bv',
  'fin.ye.ca.none':
    'Het rekeningschema van dit bedrijf heeft geen rekening-courant met jou, dus Whombat kan de omvang niet lezen. Je kunt die hieronder invullen.',
  'fin.ye.ca.noneLater':
    'Het rekeningschema van dit bedrijf heeft geen rekening-courant met jou, dus Whombat kan de omvang niet lezen. Zodra 31 december voorbij is, kun je die hier invullen.',
  'fin.ye.ca.beforeBooks':
    'De boeken van dit bedrijf beginnen in Whombat na 31 december, dus Whombat kan de stand op die dag niet lezen. Je kunt die hieronder invullen.',
  'fin.ye.ca.notStarted':
    'De boeken van dit bedrijf zijn in Whombat nog niet begonnen, dus er is nog geen stand.',
  'fin.ye.note.limit':
    'Op 31 december had je meer dan {limit} schuld aan de bv (de standaardgrens; die van jou kan hoger zijn). De grens telt alle schulden aan al jouw bv’s en die van je partner samen, niet verrekend, min een eigenwoningschuld (een van 2023 of later alleen met recht van hypotheek), dus dit bedrag is alleen een aanleiding voor de vraag: je accountant beslist.',
  'fin.ye.note.interest':
    'De rekening-courant tussen jou en de bv stond dit jaar ergens boven {threshold}. De Belastingdienst verwacht dan zakelijke rente over het hele jaar, en over een schriftelijke lening altijd: overleg met je accountant.',

  'fin.ye.todo.title': 'Jaarafsluiting',
  'fin.ye.todo.line': 'Wat je accountant één keer per jaar vraagt',
  'fin.ye.todo.chip': 'Jaarafsluiting',
  'fin.ye.todo.row': 'Vragen van je accountant over {year}',
  'fin.ye.todo.count': '{business} · {answered} van {total} beantwoord',
  'fin.err.year_end_saved':
    'Er zijn antwoorden voor de jaarafsluiting opgeslagen bij dit bedrijf. Wis ze eerst in Rapporten → Voor je accountant (heropen een jaar dat al aan je accountant is gegeven), en verander dit daarna.',
} as const satisfies Record<keyof typeof EN_FINANCE_YEAR_END, MessageEntry>;
