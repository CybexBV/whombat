/**
 * Finance-bonnetjes met hun betaling en eigen geld (Nederlands, informeel “je”): het bonnetjesformulier, *Bonnetje
 * toevoegen* bij een bankregel, de Te doen-regel die vraagt hoe een open bonnetje of factuur betaald is, en de
 * bonnetjes die de accountant nakijkt. Een eigen bestand, zodat `nl-finance.ts` onder de regelgrens blijft.
 */
import type { MessageValue as MessageEntry } from '@whombat/core/i18n';
import type { EN_FINANCE_RECEIPTS } from './en-finance-receipts';

export const NL_FINANCE_RECEIPTS = {
  // Het formulier openen
  'fin.rc.add': 'Bonnetje toevoegen',
  'fin.rc.type': 'Bonnetje invullen',
  'fin.rc.title.add': 'Een bonnetje toevoegen',
  'fin.rc.title.type': 'Het bonnetje invullen',
  'fin.rc.existing': 'Bonnetjes van dit bedrag',
  'fin.rc.new': 'Een nieuw bonnetje',

  // Het bestand
  'fin.rc.file': 'Foto of pdf van het bonnetje',
  'fin.rc.fileHint': 'Een foto of een pdf. Waar en waarmee een foto gemaakt is, blijft op je apparaat.',
  'fin.rc.fileWrong': 'Voeg een foto of een pdf toe.',
  'fin.rc.fileNeeded': 'Voeg eerst de foto of pdf van het bonnetje toe.',

  // Wat er op het bonnetje staat
  'fin.rc.business': 'Bedrijf',
  'fin.rc.businessNeeded': 'Kies eerst voor welk bedrijf dit bonnetje is.',
  'fin.rc.shop': 'Winkel',
  'fin.rc.date': 'Datum',
  'fin.rc.total': 'Totaal, inclusief btw',
  'fin.rc.bought': 'Wat is er gekocht',
  'fin.rc.bought.fuel': 'Brandstof',
  'fin.rc.bought.food_drink': 'Eten en drinken',
  'fin.rc.bought.hotel': 'Hotel',
  'fin.rc.bought.travel': 'Reizen en parkeren',
  'fin.rc.bought.gift': 'Een cadeau',
  'fin.rc.bought.office': 'Kantoorartikelen',
  'fin.rc.bought.other': 'Iets anders',
  'fin.rc.horeca': 'Gegeten of gedronken in een restaurant, café of hotel',
  'fin.rc.deduct': 'De btw aftrekken',
  'fin.rc.deductHint.food_drink':
    'Alleen voor personeel of een zakelijke maaltijd op het werk. Je accountant kijkt het na.',
  'fin.rc.deductHint.gift': 'Je accountant kijkt de grens van € 227 per persoon na.',
  'fin.rc.giftFor': 'Voor',
  'fin.rc.giftFor.relation': 'Een zakelijke relatie',
  'fin.rc.giftFor.staff': 'Personeel',
  'fin.rc.hotelFood': 'Eten en drinken op de rekening, inclusief btw',
  'fin.rc.hotelFoodNone': 'Geen eten of drinken op de rekening',
  'fin.rc.stay': 'Wie verbleef er',
  'fin.rc.stay.own': 'Ik',
  'fin.rc.stay.staff': 'Iemand van het personeel',
  'fin.rc.vat': 'Btw op het bonnetje',
  'fin.rc.vat.amounts': 'Bedragen',
  'fin.rc.vat.rate': 'Alleen een tarief',
  'fin.rc.vat.none': 'Geen aftrekbare btw',
  'fin.rc.vatRoom': 'Btw op de kamer',
  'fin.rc.vatAmountRoom': 'Btw kamer',
  'fin.rc.rate': 'Tarief',
  'fin.rc.vatAmount': 'Btw',
  'fin.rc.addRate': 'Een tweede tarief toevoegen',
  'fin.rc.removeRate': 'Het tweede tarief weghalen',
  'fin.rc.address': 'Het adres van de winkel staat op het bonnetje',
  'fin.rc.abroad': 'De winkel is in het buitenland',
  'fin.rc.currency':
    'Dit bonnetje is in {currency}: typ de bedragen zoals ze erop staan. Daarna vraagt de pagina van het bonnetje om de wisselkoers.',

  // Wat er met de btw gebeurt
  'fin.rc.outcome.yes': 'De btw wordt afgetrokken.',
  'fin.rc.outcome.no_vat': 'Er is geen btw om af te trekken.',
  'fin.rc.outcome.no_returns': 'Dit bedrijf trekt geen btw af.',
  'fin.rc.outcome.abroad': 'Btw die je in het buitenland betaalde, trek je hier niet af.',
  'fin.rc.outcome.over_100':
    'Boven € 100 is een bonnetje niet genoeg om btw af te trekken: voeg de volledige factuur toe bij Documenten.',
  'fin.rc.outcome.no_address': 'Zonder het adres van de winkel kun je de btw niet aftrekken.',
  'fin.rc.outcome.horeca': 'Btw op eten en drinken in een restaurant, café of hotel trek je nooit af.',
  'fin.rc.outcome.by_choice': 'De btw wordt niet afgetrokken.',
  'fin.rc.save': 'Bonnetje opslaan',
  'fin.rc.saving': 'Opslaan…',
  'fin.rc.missing': 'Vul de winkel, de datum en het totaal in.',
  'fin.rc.badAmount': 'Dat lijkt geen bedrag.',
  'fin.rc.foodNeeded': 'Vul het eten en drinken op de rekening in, of vink aan dat er niets op staat.',
  'fin.rc.sameRate': 'Elk btw-tarief één keer: verander het tweede of haal het weg.',
  'fin.rc.paymentFollows':
    'Bonnetje opgeslagen. De betaling op deze bankregel wordt klaargezet zodra het bonnetje klaar is om te boeken.',

  // Hoe een open bonnetje of factuur betaald is (Te doen)
  'fin.item.receiptLine': '{date} · De bank laat geen betaling zien. Hoe heb je betaald?',
  'fin.item.invoiceLine': 'Vervalt {date} · De bank laat geen betaling zien. Hoe heb je betaald?',
  'fin.item.ownMoney': 'Betaald met mijn eigen geld',
  'fin.item.ownMoneyKeepVat': 'Betaald met mijn eigen geld, btw houden',
  'fin.item.cash': 'Betaald uit de kas van het bedrijf',
  'fin.item.notReceipt': 'Geen bonnetje',
  'fin.item.later': 'Later',
  'fin.item.notPaidYet': 'Nog niet betaald',
  'fin.item.fuelVat':
    'Brandstof die je met je eigen geld betaalt, is vaak voor een privéauto. Daarom telt de btw ({vat}) niet mee in je aangifte, tenzij je hem houdt. Je accountant kan het zakelijke deel apart nemen.',
  'fin.item.paidByLine':
    'De bank laat op {date} een betaling van dit bedrag zien. Voeg dit bonnetje daaraan toe.',
  'fin.item.blocked.form_unconfirmed':
    'Voor “betaald met mijn eigen geld” zeg je eerst of dit bedrijf een bv of een eenmanszaak is.',
  'fin.item.blocked.form_other': 'Vraag je accountant hoe je eigen geld boekt bij dit soort bedrijf.',
  'fin.item.blocked.no_account':
    'Voor “betaald met mijn eigen geld” stel je eerst een rekening in voor geld dat je inbrengt.',

  // Een concept uit een antwoord, en de rol van de kas
  'fin.todo.origin.item_answer.own_money': '{day} · Betaald met je eigen geld',
  'fin.todo.origin.item_answer.cash': '{day} · Betaald uit de kas van het bedrijf',
  'fin.bank.origin.item_answer.own_money': 'Betaald met je eigen geld',
  'fin.bank.origin.item_answer.cash': 'Betaald uit de kas van het bedrijf',
  'fin.acc.role.cash': 'Kas',
  'fin.err.unsupported_photo':
    'Whombat kan het formaat van deze foto niet lezen. Sla hem op als JPEG en voeg hem opnieuw toe.',
  'fin.todo.notBooked': '{name} kon niet worden geboekt: {reason}',

  // Voor je accountant
  'fin.acct.kind.receipt_check': 'Bonnetje om na te kijken',
  'fin.rc.check.over_100': 'boven € 100: is er een volledige factuur?',
  'fin.rc.check.staff_stay': 'hotelverblijf van iemand van het personeel',
  'fin.rc.check.gift_threshold': 'een cadeau: binnen € 227 per persoon dit jaar?',
  'fin.rc.check.staff_provision': 'voor personeel: binnen de regel van € 227?',
  'fin.rc.check.mixed_split': 'misschien is maar een deel van de btw aftrekbaar',
  'fin.rc.check.late_month': 'in een latere maand geboekt',
  'fin.rc.check.vat_kept_own_money': 'btw op brandstof gehouden, betaald met eigen geld',
} as const satisfies Record<keyof typeof EN_FINANCE_RECEIPTS, MessageEntry>;
