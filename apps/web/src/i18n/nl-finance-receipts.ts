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
  'fin.rc.outcome.shop_abroad':
    'Op het bonnetje staat een winkel buiten Nederland, dus je trekt de btw hier niet af. Klopt dat niet? Verbeter dan het btw-nummer van de winkel op de pagina van het bonnetje.',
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
  'fin.rc.pick': 'Kies…',
  'fin.rc.currencyNeeded': 'Kies de valuta die op het bonnetje staat.',
  'fin.rc.rateNeeded': 'Kies het btw-tarief dat op het bonnetje staat.',
  'fin.rc.typeFirst': 'Vul dit bonnetje eerst in: wat erop staat, bepaalt de btw.',
  'fin.rc.typedAmounts': 'Dit bonnetje is ingevuld: de bedragen verander je met Bonnetje invullen.',
  'fin.rc.paymentFollows':
    'Bonnetje opgeslagen. Whombat zet deze betaling klaar zodra het bonnetje klaar is om te boeken.',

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
  'fin.item.paidByInvoice':
    'De bank laat op {date} een betaling van dit bedrag zien. Betaal deze factuur daarmee.',
  'fin.item.paidByCardOn': 'Met de pas betaald op {day}.',
  'fin.item.paidOn': 'Betaald op {day}.',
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
  'fin.err.receipt_typed': 'Dit bonnetje is ingevuld: verander de bedragen met Bonnetje invullen.',
  'fin.err.already_in_finance':
    'Dit bestand staat al in Financiën, als bonnetje dat is ingevuld of betaald. Open het daar.',
  'fin.err.not_a_receipt': 'Dit document is geen bonnetje. Verander eerst de soort, of boek het als factuur.',
  'fin.err.untyped_receipt': 'Vul dit bonnetje eerst in: wat erop staat, bepaalt de btw.',
  'fin.rc.openHolder': 'Open het bonnetje van {shop}',
  'fin.rc.openHolderOn': 'Open het bonnetje van {shop} ({date})',
  'fin.err.line_has_receipt': 'Er staat al een ander bonnetje op deze betaling. Open dat eerst.',
  'fin.err.receipt_on_other_line':
    'Dit bonnetje staat al op een andere betaling. Open het vanaf die betaling.',
  'fin.err.line_other_business': 'Die betaling hoort bij een ander bedrijf.',
  'fin.err.line_money_in': 'Alleen geld dat eruit gaat, betaalt een bonnetje.',
  'fin.err.no_payment': 'Whombat kan van deze betaling niet zelf een boeking maken.',
  'fin.err.vat_over_total': 'De btw is hoger dan het totaal toelaat. Kijk de bedragen op het bonnetje na.',
  'fin.err.food_over_total':
    'Het eten en drinken is meer dan de hele rekening. Kijk de bedragen op de rekening na.',
  'fin.err.food_needed': 'Vul het eten en drinken op de rekening in, of vink aan dat er niets op staat.',
  'fin.err.hotel_one_rate':
    'Een hotelkamer heeft één btw-tarief. Zet ontbijt en andere maaltijden bij eten en drinken.',
  'fin.err.still_reading': 'Whombat leest dit bestand nog. Probeer het zo nog eens.',
  'fin.err.currency_needed': 'Kies de valuta die op het bonnetje staat.',
  'fin.err.paid_by_line':
    'De bank laat rond die dag een betaling van dit bedrag zien. Koppel het aan die betaling.',
  'fin.err.not_receipt_paid': 'Alleen een bonnetje waarop nog niets is betaald, kun je terugnemen.',
  'fin.err.form_other': 'Vraag je accountant hoe je eigen geld boekt bij dit soort bedrijf.',
  'fin.err.no_own_money_account':
    'Stel eerst in het rekeningschema een rekening in voor geld dat je inbrengt.',
  'fin.err.cash_box_closed':
    'Dit bedrijf heeft op die dag geen kas open. Stel er eerst een in het rekeningschema in.',
  'fin.todo.followerLooks': '{name} moet je eerst bekijken: {reason}',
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

  // *De factuur toevoegen* bij een betaling zonder factuur
  'fin.inv.title': 'De factuur toevoegen',
  'fin.inv.existing': 'Al in Financiën',
  'fin.inv.which': 'Een van deze kan het zijn. Welke is het?',
  'fin.inv.whichHint':
    'Ze lijken op elkaar, dus Whombat kiest niet. Kies de factuur die met deze betaling betaald is.',
  'fin.inv.new': 'De factuur toevoegen',
  'fin.inv.newOr': 'Of voeg de factuur toe',
  'fin.inv.file': 'E-factuur, pdf of foto',
  'fin.inv.fileHint':
    'Een e-factuur of pdf wordt gelezen als factuur voor dit bedrijf. Een foto vul je hier in als bonnetje.',
  'fin.inv.fileWrong': 'Voeg een e-factuur (xml), een pdf of een foto toe.',
  'fin.inv.step.sending': 'De factuur wordt verstuurd…',
  'fin.inv.readLater': 'Dit kan wat langer duren. Je vindt de factuur bij Documenten.',
  'fin.inv.back': 'Terug naar betaling',
  'fin.inv.step.reading': 'De factuur wordt gelezen…',
  'fin.inv.step.pick': 'Hoort deze factuur bij deze betaling?',
  'fin.inv.step.approve': 'Gelezen. Hij wacht op je goedkeuring.',
  'fin.inv.step.booked': 'Deze factuur is al geboekt.',
  'fin.inv.step.not_invoice': 'Dit lijkt geen factuur.',
  'fin.inv.step.problem': 'Whombat kon dit bestand niet lezen.',
  'fin.inv.already': 'Financiën had dit al, dus er is niets dubbel toegevoegd.',
  'fin.inv.approveLine': 'Kijk wat Whombat las en boek hem. Daarna kan deze betaling hem betalen.',
  'fin.inv.approve': 'De factuur bekijken',
  'fin.inv.line.booked': 'Hoort hij niet bij deze betaling? Voeg dan een ander bestand toe.',
  'fin.inv.line.not_invoice': 'Probeer de factuur zelf, of een duidelijkere foto.',
  'fin.inv.line.problem': 'Probeer een ander bestand, of een duidelijkere foto.',
  'fin.inv.fit.supplier': 'Hij is van {name}, maar de betaling ging naar {party}.',
  'fin.inv.fit.amount': 'Het bedrag is niet de {amount} die betaald is.',
  'fin.inv.fit.reference': 'De betaling noemt deze factuur.',
  'fin.inv.pays': 'Ja, deze betaling betaalt hem',
  'fin.inv.another': 'Een ander bestand toevoegen',
} as const satisfies Record<keyof typeof EN_FINANCE_RECEIPTS, MessageEntry>;
