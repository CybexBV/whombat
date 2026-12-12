/**
 * Begeleide start, duidelijke startdatum voor de beginstand, automatische standaardcategorieën en een rustigere
 * Instellingen → Financiën (Nederlands, informeel “je”). In een eigen bestand, zodat `nl-finance.ts` ruim onder de
 * regelgrens blijft.
 */
import type { MessageValue as MessageEntry } from '@whombat/core/i18n';
import type { EN_FINANCE_START } from './en-finance-start';

export const NL_FINANCE_START = {
  // Navigatie & begeleide start
  'fin.tab.setup': 'Instellen',
  'fin.start.title': 'Financiën instellen',
  'fin.start.lead':
    'Vier korte stappen naar een werkende boekhouding. Er gaat niets naar je bank of de Belastingdienst.',
  'fin.start.state.done': 'Klaar',
  'fin.start.state.now': 'Nu',
  'fin.start.state.later': 'Later',
  'fin.start.stepCount': 'Stap {n} van {total}',
  'fin.start.openStep': 'Openen',
  'fin.start.backFinance': 'Naar Financiën',
  // Stap 1 · Je bedrijf
  'fin.start.s1.title': 'Je bedrijf',
  'fin.start.s1.line': 'Naam, rechtsvorm en waar je boekhouding begint.',
  'fin.start.s1.doneLine': '{business} · boekhouding begint op {day}',
  'fin.start.s1.doneMulti': { one: '1 bedrijf ingesteld', other: '{n} bedrijven ingesteld' },
  'fin.start.s1.who': 'Wie doet de officiële boekhouding?',
  'fin.start.s1.who.accountant': 'Mijn accountant',
  'fin.start.s1.who.accountantHint': 'Whombat werkt ernaast en helpt je vergelijken.',
  'fin.start.s1.who.whombat': 'Ikzelf',
  'fin.start.s1.who.whombatHint':
    'Je doet zelf aangifte vanuit deze boeken. Whombat stuurt zelf nooit iets in.',
  'fin.start.s1.cutoff': 'Tot en met welke dag heeft je accountant alles afgewerkt?',
  'fin.start.s1.cutoffMe': 'Tot en met welke dag is je boekhouding al bijgewerkt?',
  'fin.start.s1.cutoffHint':
    'Whombat begint op de volgende dag, zodat je geen vragen krijgt over maanden die al klaar zijn.',
  'fin.start.s1.cutoffPresetLastYear': 'Eind {year}',
  'fin.start.s1.cutoffPresetQuarter': 'Eind {period}',
  'fin.start.s1.cutoffPresetMonth': 'Eind {month}',
  'fin.start.s1.cutoffUnknown': 'Weet ik nog niet',
  'fin.start.s1.startsOn': 'Je boekhouding begint op {day}.',
  'fin.start.s1.vatAsk': 'Vraag ik aan mijn accountant',
  'fin.start.s1.vatAskHint': 'Dit vul je later in zodra je accountant het je laat weten.',
  'fin.start.s1.moreTax': 'Meer belastinginstellingen',
  'fin.start.s1.moreTaxHint':
    'KVK-nummer, btw-id, adres en boekjaar — er staan al veilige standaarden klaar.',
  'fin.start.s1.standardAccounts': 'Whombat stelt de standaardcategorieën voor je rechtsvorm vanzelf in.',
  'fin.start.s1.save': 'Bedrijf opslaan en verder',
  'fin.start.s1.addAnother': 'Nog een bedrijf toevoegen',
  'fin.start.s1.editInSettings': 'Wijzigen bij Instellingen',
  // Instellingen → Financiën → een bankrekening, als geen rekening vanzelf die van de bank is
  'fin.bka.accountPick': 'Kiezen…',
  // Stap 2 · Waar facturen binnenkomen
  'fin.start.s2.title': 'Waar facturen binnenkomen',
  'fin.start.s2.line':
    'Koppel een mailbox zodat Whombat binnenkomende facturen leest, of voeg zelf bestanden toe.',
  'fin.start.s2.doneMail': { one: '1 mailbox gekoppeld', other: '{n} mailboxen gekoppeld' },
  'fin.start.s2.doneManual': 'Je voegt zelf bestanden toe',
  'fin.start.s2.readOnly':
    'Alleen lezen: Whombat verstuurt, verplaatst of markeert nooit mail. Met Proefrun bekijk je eerst wat het zou ophalen.',
  'fin.start.s2.connectMail': 'Mailbox koppelen',
  'fin.start.s2.addAnotherMail': 'Nog een mailbox toevoegen',
  'fin.start.s2.noConnection':
    'Koppel eerst je e-mailaccount bij Instellingen → Koppelingen en kom daarna hier terug.',
  'fin.start.s2.openConnections': 'Koppelingen openen',
  'fin.start.s2.manual': 'Ik voeg zelf bestanden toe',
  'fin.start.s2.manualHint':
    'Je kunt altijd pdf’s of foto’s in Financiën neerzetten, of later een mailbox koppelen.',
  'fin.start.s2.continue': 'Verder',
  // Stap 3 · een eerste factuur als je zelf bestanden toevoegt (mag ook later)
  'fin.start.first.title': 'Voeg je eerste factuur toe',
  'fin.start.first.line': 'Niet verplicht. Zie wat Whombat uit één factuur leest voordat de rest binnenkomt.',
  'fin.start.first.add': 'Kies een bestand',
  'fin.start.first.reading': 'Whombat leest de factuur nu…',
  'fin.start.first.business': 'Bedrijf',
  'fin.start.first.noBusiness': 'Nog geen bedrijf',
  'fin.start.first.whichBusiness': 'Whombat wil van je weten voor welk bedrijf de factuur is.',
  'fin.start.first.questions': { one: 'Er wacht 1 vraag op je.', other: 'Er wachten {n} vragen op je.' },
  'fin.start.first.check': 'Kijk na wat Whombat las en boek de factuur dan.',
  'fin.start.first.booked': 'De factuur is geboekt.',
  'fin.start.first.unreadable':
    'Whombat kon de factuur niet goed lezen. Op de pagina zie je wat je kunt doen.',
  'fin.start.first.duplicate': 'Deze had je al eerder toegevoegd.',
  'fin.start.first.notInvoice': 'Dit lijkt geen factuur.',
  'fin.start.first.open': 'Openen',
  'fin.trial.byBusiness': 'Per bedrijf',
  'fin.trial.perBusiness': '{business}: {n}',
  // Stap 3 · Je bank
  'fin.start.s3.title': 'Je bank',
  'fin.start.s3.line': 'Voeg een bankafschrift toe zodat Whombat je betalingen kan koppelen.',
  'fin.start.s3.doneStatement': 'Bankafschriften geïmporteerd',
  'fin.start.s3.doneLink': 'Bankkoppeling verbonden',
  'fin.start.s3.noAccount':
    'Voeg eerst je zakelijke bankrekening toe en importeer daarna een CAMT.053-afschriftbestand van je bank.',
  'fin.start.s3.addAccount': 'Bankrekening toevoegen',
  'fin.start.s3.importStatement': 'Bankafschrift importeren',
  'fin.start.s3.linkBank': 'Koppel je bank automatisch',
  'fin.start.s3.linkBankHint': 'Of haal transacties automatisch binnen via Ponto.',
  'fin.start.s3.later': 'Later doen',
  'fin.start.s3.howTitle': 'Waar je een CAMT.053-afschrift downloadt',
  'fin.start.s3.bank.ing': 'ING',
  'fin.start.s3.bank.ingText':
    'Open in Mijn ING Zakelijk je rekening, kies Af- en bijschrijvingen downloaden, kies de periode vanaf {day} en kies CAMT.053 (XML).',
  'fin.start.s3.bank.rabobank': 'Rabobank',
  'fin.start.s3.bank.rabobankText':
    'Open in Rabo Business Banking de transacties van je rekening, kies Downloaden, kies de periode vanaf {day} en kies CAMT.053.',
  'fin.start.s3.bank.abn': 'ABN AMRO',
  'fin.start.s3.bank.abnText':
    'Open in Internet Bankieren Zakelijk de mutaties van je rekening, kies Downloaden, kies de periode vanaf {day} en kies CAMT.053.',
  'fin.start.s3.bank.other': 'Andere bank',
  'fin.start.s3.bank.otherText':
    'Open in de webomgeving van je bank de transacties van je rekening, kies Downloaden of Exporteren en kies CAMT.053 (XML) vanaf {day}.',
  // Stap 4 · Je accountant
  'fin.start.s4.title': 'Je accountant',
  'fin.start.s4.line': 'Vraag om je beginstand per {day}, zodat Whombat vanaf daar verder telt.',
  'fin.start.s4.lineGeneric': 'Vraag om je beginstand en eventuele al ingediende btw-aangiftes sindsdien.',
  'fin.start.s4.doneLine': 'Beginstand geregeld',
  'fin.start.s4.laterLine': 'Opengelaten voor later — je kunt deze e-mail altijd nog sturen.',
  'fin.start.s4.emailTitle': 'Klaarstaande e-mail voor je accountant',
  'fin.start.s4.emailSubjectLabel': 'Onderwerp',
  'fin.start.s4.copy': 'E-mail kopiëren',
  'fin.start.s4.copied': 'Gekopieerd',
  'fin.start.s4.openMail': 'Openen in mail-app',
  'fin.start.s4.importFile': 'Export van je accountant importeren',
  'fin.start.s4.later': 'Later',
  'fin.start.s4.finish': 'Instellen afronden',
  'fin.start.s4.emailToggle': 'E-mail voor je accountant kopiëren',
  'fin.start.s4.emailHide': 'E-mail verbergen',
  // Stap 4 als je de officiële boeken zelf bijhoudt: je eigen beginstand, geen accountant om te mailen
  'fin.start.s4.titleOwn': 'Je beginstand',
  'fin.start.s4.lineOwn': 'Importeer je beginstand per {day}, zodat Whombat vanaf daar verder telt.',
  'fin.start.s4.lineOwnGeneric': 'Importeer je beginstand, zodat Whombat vanaf daar verder telt.',
  'fin.start.s4.laterLineOwn': 'Opengelaten voor later — je kunt hem altijd nog importeren.',
  'fin.start.s4.ownYearStart':
    'Haal hem uit het programma waarin je je boeken tot nu toe bijhield: de export (auditfile) over {year} die opent op {day}.',
  'fin.start.s4.ownMidYear':
    'Haal hem uit het programma waarin je je boeken tot nu toe bijhield: de beginstand en openstaande facturen per {day}, als CSV.',
  'fin.start.s4.importOwn': 'Je beginstand importeren',
  // Klaarstaande e-mail voor de accountant
  'fin.start.email.subject': 'Beginstand voor {business} per {day}',
  'fin.start.email.greeting': 'Hoi,',
  'fin.start.email.intro':
    'Ik richt mijn dagelijkse boekhouding voor {business} in vanaf {day}. Zou je mij dit kunnen sturen:',
  'fin.start.email.xafYearStart':
    '• De export van mijn boekhouding (auditfile / XAF) over {year} die opent op {day} (met de beginstand en openstaande facturen per {day}).',
  'fin.start.email.xafMidYear': '• De beginstand en openstaande facturen per {day}, als beginbalans-CSV.',
  'fin.start.email.vatReturns': '• De al ingediende btw-aangiftes voor {business} sinds {day}.',
  'fin.start.email.vatFiling': '• Of {business} btw-aangifte doet en hoe vaak (per maand, kwartaal of jaar).',
  'fin.start.email.signoff': 'Alvast bedankt!',
  // Eindscherm begeleide start
  'fin.start.end.title': 'Je bent klaar om te starten',
  'fin.start.end.readingNone':
    'Whombat staat klaar voor je eerste facturen en bankafschriften. Kom morgen terug zodra ze binnen zijn.',
  'fin.start.end.reading': {
    one: 'Whombat leest 1 document. Kom morgen terug voor je eerste vragen.',
    other: 'Whombat leest {n} documenten. Kom morgen terug voor je eerste vragen.',
  },
  'fin.start.end.todo': {
    one: 'Er wacht al 1 ding op je in Te doen.',
    other: 'Er wachten al {n} dingen op je in Te doen.',
  },
  'fin.start.end.openLater': {
    one: 'Er staat nog 1 stap open voor later — kom altijd terug via Instellen.',
    other: 'Er staan nog {n} stappen open voor later — kom altijd terug via Instellen.',
  },
  'fin.start.end.openFinance': 'Naar Overzicht',
  'fin.start.end.openTodo': 'Naar Te doen',
  // Duidelijke melding bij verkeerde openingsdatum
  'fin.imp.openingDate.xaf':
    'Dit bestand opent op {fileDate}, terwijl de boekhouding van {business} begint op {startDate}. Vraag je accountant om de export (auditfile) die opent op {startDate}, of een beginbalans-CSV op {startDate}.',
  'fin.imp.openingDate.csv':
    'Dit bestand staat op {fileDate}, terwijl de boekhouding van {business} begint op {startDate}. Vraag je accountant om de beginstand op {startDate}.',
  'fin.imp.openingDate.noFileDate':
    'Dit bestand opent niet op {startDate}. Vraag je accountant om de export (auditfile) die opent op {startDate}.',
  'fin.imp.openingDate.xafOwn':
    'Dit bestand opent op {fileDate}, terwijl de boekhouding van {business} begint op {startDate}. Haal uit je vorige boekhoudprogramma de export (auditfile) die opent op {startDate}, of gebruik een beginbalans-CSV op {startDate}.',
  'fin.imp.openingDate.csvOwn':
    'Dit bestand staat op {fileDate}, terwijl de boekhouding van {business} begint op {startDate}. Gebruik de beginstand op {startDate}.',
  'fin.imp.openingDate.noFileDateOwn':
    'Dit bestand opent niet op {startDate}. Haal uit je vorige boekhoudprogramma de export (auditfile) die opent op {startDate}.',
  // Bedrijfsstrook standaardcategorieën (geen rollen kiezen voor de ondernemer)
  'fin.strip.rolesAutoNote':
    'Whombat gebruikt de standaardcategorieën voor je rechtsvorm. Je accountant kan ze aanpassen bij Instellingen → Financiën → Voor je accountant.',
  'fin.strip.rolesAutoLine':
    'Whombat kan de standaardcategorieën voor {business} vanzelf instellen. Je accountant kan ze later aanpassen bij Instellingen.',
  'fin.strip.rolesAutoNoteOwn':
    'Whombat gebruikt de standaardcategorieën voor je rechtsvorm. Je kunt ze later aanpassen bij Instellingen → Financiën.',
  'fin.strip.rolesAutoLineOwn':
    'Whombat kan de standaardcategorieën voor {business} vanzelf instellen. Je kunt ze later aanpassen bij Instellingen.',
  'fin.strip.rolesAutoAction': 'Standaardcategorieën gebruiken',
  // Instellingen → Financiën, rustiger
  'fin.set.guideRow': 'Begeleid instellen',
  'fin.set.guideLine': {
    one: 'Er staat nog 1 instelstap open.',
    other: 'Er staan nog {n} instelstappen open.',
  },
  'fin.set.guideOpen': 'Verder met instellen',
  'fin.set.mailPlain': 'Waar facturen binnenkomen',
  'fin.set.bankLineShort': '{business} · {name}',
  'fin.set.accountant.title': 'Voor je accountant',
  'fin.set.accountant.line': 'Grootboekrekeningen, rollen, maanden afsluiten en imports van je accountant.',
  'fin.set.accountant.show': 'Tonen',
  'fin.set.accountant.hide': 'Verbergen',
  'fin.set.accountant.imports': 'Imports van je accountant',
  'fin.set.accountant.importsLine':
    'Beginstand (auditfile of CSV), al ingediende btw-aangiftes en loonjournaals.',
  'fin.set.accountant.importXaf': 'Auditfile (XAF)',
  'fin.set.accountant.importOpening': 'Beginstand (CSV)',
  'fin.set.accountant.importVat': 'Al ingediende btw-aangiftes',
  'fin.set.accountant.importPayroll': 'Loonjournaal',
  'fin.set.accountant.rolesHint':
    'Whombat gebruikt automatisch de standaardcategorieën. Pas rollen hieronder bij Grootboekrekeningen aan als je accountant andere voorkeuren heeft.',
} as const satisfies Record<keyof typeof EN_FINANCE_START, MessageEntry>;
