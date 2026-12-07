/**
 * De eerste gokken van Finance en antwoorden voor veel tegelijk (Nederlands, informeel “je”): de nieuwere keuzes op de
 * leverancierskaarten, waar een voorstel vandaan komt en *Alle voorstellen gebruiken*; de groep bonnetjes en
 * *Zakelijke pas*; hoe een bon betaald is op het formulier; waarom Whombat bij “Welk bedrijf?” ergens naar neigt; en de
 * boekingen waarvan de btw een gok is voor je accountant. Een eigen bestand, zodat `nl-finance.ts` onder de regelgrens
 * blijft.
 */
import type { MessageValue as MessageEntry } from '@whombat/core/i18n';
import type { EN_FINANCE_GUESSES } from './en-finance-guesses';

export const NL_FINANCE_GUESSES = {
  'fin.sup.c.car': 'Auto en brandstof',
  'fin.sup.c.marketing': 'Marketing en advertenties',
  'fin.sup.c.rent': 'Huur',
  'fin.sup.c.food': 'Eten en drinken',
  'fin.sup.c.training': 'Opleiding en boeken',
  'fin.sup.c.freelancers': 'Freelancers en inhuur',
  'fin.sup.c.bank_costs': 'Bankkosten',
  'fin.sup.c.private': 'Privé, niet voor een bedrijf',
  'fin.sup.guess': '{category}?',
  'fin.sup.from.other_business': 'Wat je er in een ander bedrijf voor koos',
  'fin.sup.from.known_supplier': 'Een leverancier die Whombat kent',
  'fin.sup.from.invoice_words': 'Door “{word}” op de facturen',
  'fin.sup.use': 'Gebruiken',
  'fin.sup.else': 'Iets anders',
  'fin.sup.private': {
    one: '1 factuur gaat als privé uit het bedrijf.',
    other: '{n} facturen gaan als privé uit het bedrijf.',
  },
  'fin.sup.privateDone': {
    one: '1 factuur als privé uit het bedrijf gehaald.',
    other: '{n} facturen als privé uit het bedrijf gehaald.',
  },
  'fin.sup.readyN': { one: '1 klaar om te boeken', other: '{n} klaar om te boeken' },
  'fin.sup.lookN': { one: '1 om naar te kijken', other: '{n} om naar te kijken' },
  'fin.sup.suggestions': { one: '1 voorstel klaar', other: '{n} voorstellen klaar' },
  'fin.sup.checkAll': 'Bekijk en gebruik alle',
  'fin.sup.useAll': { one: '1 voorstel gebruiken', other: '{n} voorstellen gebruiken' },
  'fin.sup.useAllLine': 'Vink uit wat niet klopt; die blijven staan zodat je zelf kiest.',
  'fin.sup.useAllDone': { one: '1 leverancier klaar.', other: '{n} leveranciers klaar.' },
  'fin.sup.refused': 'Niet gebruikt, kijk er nog eens naar: {names}.',
  'fin.rg.title': { one: '1 bon · Hoe is hij betaald?', other: '{n} bonnen · Hoe zijn ze betaald?' },
  'fin.rg.line': 'De bank laat hier geen betaling van zien.',
  'fin.rg.leaveOut': 'Vink uit wat op een andere manier betaald is: die blijven in Te doen.',
  'fin.rg.card': 'Zakelijke pas',
  'fin.rg.own': 'Mijn eigen geld',
  'fin.rg.cash': 'Contant',
  'fin.rg.cardNote':
    'Zakelijke pas wacht bij de bank op de eigen betaling met de pas van elke bon en laat die zien zodra hij binnenkomt.',
  'fin.rg.fuelVat': {
    one: '1 tankbon. Met je eigen geld betaald? Dan krijg je de btw op deze brandstof niet terug.',
    other: '{n} tankbonnen. Met je eigen geld betaald? Dan krijg je de btw op deze brandstof niet terug.',
  },
  'fin.rg.pick': 'Een paar weglaten',
  'fin.rg.showAll': { one: 'Toon 1 bon', other: 'Toon alle {n}' },
  'fin.rg.close': 'Lijst sluiten',
  'fin.rg.ticked': '{n} van {total} aangevinkt',
  'fin.rg.noneTicked': 'Vink minstens één bon aan.',
  'fin.rg.more': { one: 'Daarna vraagt er nog 1.', other: 'Daarna vragen er nog {n}.' },
  'fin.rg.done': { one: '1 bon beantwoord.', other: '{n} bonnen beantwoord.' },
  'fin.rg.refused': {
    one: '1 bon is veranderd en blijft in de lijst.',
    other: '{n} bonnen zijn veranderd en blijven in de lijst.',
  },
  'fin.item.card': 'Zakelijke pas',
  'fin.item.said.card': 'Je zei dat de zakelijke pas hem betaalde; die betaling is nog niet binnen.',
  'fin.item.said.own_money': 'Je zei dat je hem met je eigen geld betaalde.',
  'fin.item.said.cash': 'Je zei dat je hem contant betaalde.',
  'fin.rc.paidWith': 'Hoe is hij betaald?',
  'fin.rc.paidWith.unknown': 'Weet ik niet',
  'fin.rc.paidWith.card': 'Zakelijke pas',
  'fin.rc.paidWith.own_money': 'Mijn eigen geld',
  'fin.rc.paidWith.cash': 'Contant',
  'fin.rc.paidWithHint':
    'Zakelijke pas wacht bij de bank op de eigen betaling met de pas van deze bon. Weet je het niet, dan vraagt Whombat het zodra de bank er geen laat zien.',
  'fin.why.title': 'Waarom Whombat dit denkt',
  'fin.why.paid_from': {
    one: 'Betaald vanaf de rekening van {business}',
    other: '{n} betaald vanaf de rekening van {business}',
  },
  'fin.why.billed_to': {
    one: 'Gestuurd naar het adres van {business}',
    other: '{n} gestuurd naar het adres van {business}',
  },
  'fin.why.earlier_invoices': {
    one: 'De vorige factuur ging naar {business}',
    other: 'De {n} vorige facturen gingen naar {business}',
  },
  'fin.why.addressed_to_person': {
    one: 'Gericht aan een persoon, niet aan een bedrijf',
    other: '{n} gericht aan een persoon, niet aan een bedrijf',
  },
  'fin.why.earlier_private': {
    one: 'De vorige factuur was privé',
    other: 'De {n} vorige facturen waren privé',
  },
  'fin.vatGuesses': {
    one: 'Bij 1 boeking is de btw een gok die je accountant nakijkt.',
    other: 'Bij {n} boekingen is de btw een gok die je accountant nakijkt.',
  },
  'fin.vatGuessesOwn': {
    one: 'Bij 1 boeking is de btw een gok die je zelf nakijkt.',
    other: 'Bij {n} boekingen is de btw een gok die je zelf nakijkt.',
  },
  'fin.acct.vatGuess': 'Btw is een gok',
} as const satisfies Record<keyof typeof EN_FINANCE_GUESSES, MessageEntry>;
