/**
 * Finance's bank link copy (Dutch, informal “je”). Kept in its own file so `nl-finance.ts` stays well under the line
 * cap. Ponto's own words for what the owner picks on its site (“AIS only”) stay as Ponto writes them.
 */
import type { MessageValue as MessageEntry } from '@whombat/core/i18n';
import type { EN_FINANCE_LINK } from './en-finance-link';

export const NL_FINANCE_LINK = {
  // Weigeringen
  'fin.err.bank_link_refused':
    'Ponto accepteerde deze client-ID en dit geheim niet. Kopieer ze nog eens uit Ponto.',
  'fin.err.bank_link_can_pay':
    'Deze integratie mag ook betalingen doen, dus Whombat gebruikt hem niet. Maak er een met “AIS only” in Ponto.',
  // Instellingen → Financiën
  'fin.link.title': 'Bankkoppeling',
  'fin.link.line':
    'Je bankregels komen vanzelf binnen via Ponto, een paar keer per dag. Whombat kan ze alleen lezen, nooit betalen.',
  'fin.link.add': 'Koppel je bank',
  'fin.link.row': 'Ponto · client-ID …{end}',
  'fin.link.read': 'Gelezen {ago}',
  'fin.link.notRead': 'Nog niet gelezen',
  'fin.link.problem.refused': 'Ponto accepteert de client-ID en het geheim niet meer',
  'fin.link.problem.can_pay': 'De integratie mag ook betalen, dus Whombat gebruikt hem niet',
  'fin.link.problem.unavailable':
    'Ponto gaf geen antwoord. Whombat probeert het bij de volgende keer lezen opnieuw.',
  'fin.link.noAccounts': 'Ponto geeft nog geen rekeningen. Kies ze voor de integratie in Ponto.',
  'fin.link.acct.current': 'In de boeken tot en met {date}',
  'fin.link.acct.currentSoon': 'Komt binnen zodra de volgende dagen bij de bank vastliggen',
  'fin.link.acct.waiting': 'Nog niet gelezen',
  'fin.link.acct.not_in_books': 'Niet een van je bankrekeningen hier, dus Whombat laat hem met rust',
  'fin.link.acct.behind': 'Loopt achter',
  'fin.link.consentEnds': 'De toestemming van de bank loopt af op {date}',
  'fin.link.consentEnded': 'De toestemming van de bank is afgelopen op {date}',
  'fin.link.why.balance': 'De regels en het saldo van de bank kloppen niet, dus er ontbreekt een regel.',
  'fin.link.why.overlap': 'De dagen overlappen een afschrift dat je hebt geïmporteerd.',
  'fin.link.why.unreadable': 'Ponto gaf een regel die Whombat niet kan lezen.',
  'fin.link.why.consent': 'De toestemming van de bank is afgelopen. Vernieuw hem in Ponto.',
  'fin.link.fix': 'Importeer een afschrift voor de dagen na {date}.',
  'fin.link.fixNoDate': 'Importeer een afschrift om de dagen aan te vullen.',
  'fin.link.disk':
    'De schijf van deze Whombat is niet versleuteld. Wie hem kopieert, kan via deze koppeling je bankregels lezen, maar nooit betalen. Raakt de box kwijt, verwijder dan de integratie in Ponto bij Integrations.',
  // Koppelen
  'fin.link.setupTitle': 'Koppel je bank via Ponto',
  'fin.link.setupLine':
    'Ponto leest je zakelijke bankrekeningen voor Whombat. Je stelt het in op de site van Ponto zelf. Ponto rekent je bedrijf er kosten voor, en laat daar de prijs zien.',
  'fin.link.step1':
    'Log in bij Ponto en koppel daar je zakelijke bankrekeningen. Je logt één keer in bij je bank.',
  'fin.link.step2':
    'Maak een integratie voor Whombat. Kies “AIS only”, zodat hij alleen kan lezen, en de rekeningen die Whombat mag lezen.',
  'fin.link.step3':
    'Kopieer de client-ID en het client secret die Ponto laat zien, en plak ze hieronder. Ponto laat het geheim maar één keer zien.',
  'fin.link.openPonto': 'Open Ponto',
  'fin.link.newTab': '(opent Ponto in een nieuw tabblad)',
  'fin.link.openSetup': 'Maak de integratie in Ponto',
  'fin.link.newSecretTitle': 'Geef de bankkoppeling een nieuw geheim',
  'fin.link.newSecretLine':
    'Maak in Ponto een nieuw geheim voor de integratie van Whombat, bij Integrations. Plak daarna de client-ID en het nieuwe geheim hier.',
  'fin.link.clientId': 'Client-ID',
  'fin.link.clientSecret': 'Client secret',
  'fin.link.save': 'Koppelen',
  'fin.link.checking': 'Even navragen bij Ponto…',
  // Eén koppeling
  'fin.link.manageTitle': 'Bankkoppeling via Ponto',
  'fin.link.lastStored': {
    one: 'Bracht laatst 1 regel binnen, {ago}',
    other: 'Bracht laatst {n} regels binnen, {ago}',
  },
  'fin.link.readNow': 'Nu lezen',
  'fin.link.reading': 'Bezig met lezen…',
  'fin.link.readNowLine':
    'Whombat leest wat Ponto heeft. Ponto vraagt het zelf vier keer per dag aan je bank.',
  'fin.link.newSecret': 'Nieuw geheim',
  'fin.link.remove': 'Koppeling verwijderen',
  'fin.link.removeLine':
    'Wat hij binnenbracht blijft in de boeken. Wil je dat Ponto ook stopt met lezen, verwijder dan de integratie in Ponto bij Integrations.',
  // Te doen
  'fin.todo.link.title': 'Bankkoppeling',
  'fin.todo.link.line': 'Je bankregels komen binnen via Ponto.',
  'fin.todo.link.refused': 'Ponto accepteert de sleutel van Whombat niet meer',
  'fin.todo.link.refusedLine': 'Geef de bankkoppeling een nieuw geheim, of koppel je bank opnieuw.',
  'fin.todo.link.can_pay': 'De integratie in Ponto mag ook betalen',
  'fin.todo.link.can_payLine':
    'Whombat leest alleen. Maak een integratie met “AIS only” en geef Whombat de sleutel.',
  'fin.todo.link.ended': 'Vernieuw de toestemming van je bank in Ponto',
  'fin.todo.link.endedLine':
    'Hij is afgelopen op {date}. Je bankregels komen weer binnen zodra je hem vernieuwt.',
  'fin.todo.link.ending': 'De toestemming van je bank loopt af op {date}',
  'fin.todo.link.endingLine': 'Vernieuw hem vóór die tijd in Ponto. Ponto mailt je er ook over.',
  'fin.todo.link.behind': 'Bankkoppeling loopt achter · {account}',
  // Tabblad Bank
  'fin.bank.link': 'Komt binnen via Ponto · in de boeken tot en met {date}',
  'fin.bank.linkSoon': 'Komt binnen via Ponto',
  'fin.bank.linkBehind': 'Bankkoppeling loopt achter',
} as const satisfies Record<keyof typeof EN_FINANCE_LINK, MessageEntry>;
