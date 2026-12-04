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
    'Whombat weet niet zeker dat deze integratie alleen leest, dus gebruikt hem niet. Maak er een met “AIS only” in Ponto.',
  'fin.err.bank_link_pilot_off': 'Een bank koppelen kan nog niet op deze Whombat.',
  'fin.err.bank_link_twice': 'Deze integratie is al gekoppeld.',
  'fin.err.bank_link_behind_month':
    'De bankkoppeling heeft nog niet elke regel van deze maand binnengebracht.',
  // Instellingen → Financiën
  'fin.link.title': 'Bankkoppeling',
  'fin.link.line':
    'Je bankregels komen vanzelf binnen via Ponto, een paar keer per dag. Whombat kan ze alleen lezen, nooit betalen.',
  'fin.link.add': 'Koppel je bank',
  'fin.link.row': 'Ponto · client-ID …{end}',
  'fin.link.read': 'Gelezen {ago}',
  'fin.link.notRead': 'Nog niet gelezen',
  'fin.link.problem.refused': 'Ponto accepteert de client-ID en het geheim niet meer',
  'fin.link.problem.can_pay': 'Whombat weet niet zeker dat de integratie alleen leest, dus gebruikt hem niet',
  'fin.link.problem.unavailable': 'Ponto gaf geen antwoord. Whombat probeert het over een halfuur opnieuw.',
  'fin.link.problem.failed':
    'Het laatste lezen stopte door een fout. Whombat probeert het opnieuw na de volgende ronde van Ponto.',
  'fin.link.noAccounts': 'Ponto geeft nog geen rekeningen. Kies ze voor de integratie in Ponto.',
  'fin.link.acct.current': 'In de boeken tot en met {date}',
  'fin.link.acct.currentSoon': 'Komt binnen zodra de volgende dagen bij de bank vastliggen',
  'fin.link.acct.waiting': 'Nog niet gelezen',
  'fin.link.acct.not_in_books': 'Niet een van je bankrekeningen hier, dus Whombat laat hem met rust',
  'fin.link.acct.behind': 'Loopt achter',
  'fin.link.acct.from': 'Komt binnen vanaf {date}. Importeer een afschrift voor de dagen ervoor.',
  'fin.link.consentEnds': 'De toestemming van de bank loopt af op {date}',
  'fin.link.consentEnded': 'De toestemming van de bank is afgelopen op {date}',
  'fin.link.consentEndedNoDate': 'De bank heeft de toestemming beëindigd',
  'fin.link.why.balance': 'De regels en het saldo van de bank kloppen niet, dus er ontbreekt een regel.',
  'fin.link.why.overlap': 'De dagen overlappen een afschrift dat je hebt geïmporteerd.',
  'fin.link.why.unreadable': 'Ponto gaf een regel die Whombat niet kan lezen.',
  'fin.link.why.consent': 'De toestemming van de bank is afgelopen. Vernieuw hem in Ponto.',
  'fin.link.why.stale':
    'Ponto kon je bank niet lezen of is ermee gestopt. Kijk in Ponto naar de verbinding met de bank.',
  'fin.link.why.stalled':
    'Whombat kan de regels van deze rekening al meer dan twee dagen niet met de bank controleren.',
  'fin.link.why.gone': 'Ponto geeft deze rekening niet meer.',
  'fin.link.why.too_many': 'Ponto heeft meer dan 20.000 regels voor deze rekening, meer dan Whombat leest.',
  'fin.link.why.unfinished':
    'Het laatste afschrift dat ervoor is geïmporteerd, is nog niet klaar. Daarna gaat de koppeling verder.',
  'fin.link.why.partial':
    'Het laatste afschrift dat ervoor is geïmporteerd, stopt halverwege een dag. Importeer er een dat tot het eind van een dag loopt, dan gaat de koppeling daarna verder.',
  'fin.link.fix': 'Importeer een afschrift voor de dagen na {date}.',
  'fin.link.fixNoDate': 'Importeer een afschrift om de dagen aan te vullen.',
  'fin.link.fixGone': 'Heb je hem opgeheven of uit Ponto gehaald? Haal hem dan van de bankkoppeling.',
  'fin.link.forget': 'Van de bankkoppeling halen',
  'fin.link.disk':
    'De schijf van deze Whombat is niet versleuteld. Wie hem kopieert, kan via deze koppeling je bankregels lezen, maar nooit betalen. Raakt de box kwijt, verwijder dan de integratie in Ponto bij Integrations.',
  'fin.link.diskUnknown':
    'Whombat kan niet zien of de schijf van deze box versleuteld is. Is hij dat niet, dan kan wie hem kopieert via deze koppeling je bankregels lezen, maar nooit betalen. Raakt de box kwijt, verwijder dan de integratie in Ponto bij Integrations.',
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
  'fin.todo.link.can_pay': 'De integratie in Ponto mag meer dan lezen',
  'fin.todo.link.can_payLine':
    'Whombat leest alleen. Maak een integratie met “AIS only” en geef Whombat de sleutel.',
  'fin.todo.link.ended': 'Vernieuw de toestemming van je bank in Ponto',
  'fin.todo.link.endedLine':
    'Hij is afgelopen op {date}. Je bankregels komen weer binnen zodra je hem vernieuwt.',
  'fin.todo.link.endedLineNoDate':
    'De bank heeft hem beëindigd. Je bankregels komen weer binnen zodra je hem vernieuwt.',
  'fin.todo.link.ending': 'De toestemming van je bank loopt af op {date}',
  'fin.todo.link.endingLine': 'Vernieuw hem vóór die tijd in Ponto. Ponto mailt je er ook over.',
  'fin.todo.link.behind': 'Bankkoppeling loopt achter · {account}',
  'fin.todo.link.unavailable': 'Ponto geeft al een dag geen antwoord',
  'fin.todo.link.unavailableLine':
    'Whombat blijft het proberen. Kijk in Ponto of het werkt; je bankregels komen binnen zodra het antwoordt.',
  'fin.todo.link.failed': 'Whombat kon de bankkoppeling al een dag niet lezen',
  'fin.todo.link.failedLine':
    'Whombat probeert het na elke ronde van Ponto opnieuw. Je bankregels komen binnen zodra het lezen weer lukt.',
  // Tabblad Bank
  'fin.bank.link': 'Komt binnen via Ponto · in de boeken tot en met {date}',
  'fin.bank.linkSoon': 'Komt binnen via Ponto',
  'fin.bank.linkBehind': 'Bankkoppeling loopt achter',
  // Instellingen → Financiën → Maanden
  'fin.set.closeLinkBehind':
    'De bankkoppeling heeft nog niet elke regel van {month} binnengebracht. Regels die later binnenkomen, worden bewaard, maar kun je niet boeken in een afgesloten maand.',
  'fin.set.closeLinkWait': 'Wachten',
  'fin.set.closeLinkAnyway': 'Toch afsluiten',
} as const satisfies Record<keyof typeof EN_FINANCE_LINK, MessageEntry>;
