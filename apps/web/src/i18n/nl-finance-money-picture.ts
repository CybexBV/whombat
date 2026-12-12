/**
 * Dutch words for Finance's money picture, completeness, period readiness checklist, and simplified Reports
 * (informal “je”). Kept in its own file so `nl-finance.ts` stays well under the line cap.
 */
import type { MessageValue as MessageEntry } from '@whombat/core/i18n';
import type { EN_FINANCE_MONEY_PICTURE } from './en-finance-money-picture';

export const NL_FINANCE_MONEY_PICTURE = {
  // Geldoverzicht boven de bedrijfskaarten op Overzicht
  'fin.mp.label': 'Geldoverzicht',
  'fin.mp.spendable': 'Vrij te besteden',
  'fin.mp.keepAside': 'Opzijzetten',
  'fin.mp.comingIn': 'Komt binnen',
  'fin.mp.why': 'Waarom?',
  'fin.mp.hideWhy': 'Verbergen',
  'fin.mp.asOf': 'Banksaldo op {day}',
  'fin.mp.stale': 'Banksaldo van {day}',
  'fin.mp.addNewerStatementsStart': 'Voeg nieuwere afschriften toe',
  'fin.mp.accountsNotCounted': {
    one: '{n} rekening zonder afschriften telt niet mee',
    other: '{n} rekeningen zonder afschriften tellen niet mee',
  },
  'fin.mp.notCounted': 'Nog niet meegeteld: {names} (geen banksaldo)',
  'fin.mp.noStatements': 'Voeg bankafschriften toe om te zien wat je kunt besteden',
  'fin.mp.noBank': 'Voeg een bankrekening toe om te zien wat je kunt besteden',
  'fin.mp.foreignOnly': 'Geen eurosaldo',
  'fin.mp.foreignOnlyCur': 'Geen saldo in {currency}',
  'fin.mp.addStatements': 'Afschriften toevoegen',
  'fin.mp.keepAsideNone': 'Nu niets om opzij te zetten',
  'fin.mp.keepAsideExact': 'Btw en aanslagen',
  'fin.mp.keepAsideVatOnly': 'Btw te betalen',
  'fin.mp.keepAsideTaxOnly': 'Aanslagen',
  'fin.mp.estimateSub': 'Inclusief ongeveer {amount}, een grove schatting tot je aanslag komt',
  'fin.mp.estimateOnly': 'Ongeveer {amount}, een grove schatting tot je aanslag komt',
  'fin.mp.vatRefundNote': '{amount} btw terug te krijgen (niet meegeteld)',
  'fin.mp.comingInNone': 'Geen openstaande verkoopfacturen',
  'fin.mp.comingInCount': {
    one: '{n} openstaande factuur',
    other: '{n} openstaande facturen',
  },
  'fin.mp.comingInLate': {
    one: '{n} te laat',
    other: '{n} te laat',
  },
  // Uitklapbare uitleg bij Waarom?
  'fin.mp.whyTitle': 'Hoe dit optelt',
  'fin.mp.whyBank': 'Banksaldo op {day}',
  'fin.mp.whyBankUnknown': 'Banksaldo',
  'fin.mp.whyMinusVat': 'Btw te betalen',
  'fin.mp.whyMinusTaxBills': 'Aanslagen',
  'fin.mp.whyMinusEstimateVpb': 'Grove schatting vennootschapsbelasting (tot je aanslag komt)',
  'fin.mp.whyMinusEstimateIb': 'Grove schatting inkomstenbelasting (tot je aanslag komt)',
  'fin.mp.whyMinusEstimateMixed': 'Grove belastingschatting (tot je aanslag komt)',
  'fin.mp.whyMinusBillsSoon': 'Rekeningen binnen 30 dagen',
  'fin.mp.whyMinusBillsAll': 'Openstaande inkoopfacturen',
  'fin.mp.whyTotal': 'Vrij te besteden',
  'fin.mp.whyNeverCounted':
    'Openstaande verkoopfacturen, terugbetalingen en btw die je terugkrijgt tellen nooit mee bij wat je kunt besteden.',
  'fin.mp.whyBillsLater': 'Nog {amount} aan rekeningen vervalt pas na 30 dagen.',
  'fin.mp.whyForeign': 'Niet in {currency}: {balances}',
  'fin.mp.whyOtherBiz': 'Staat in eigen valuta op de eigen kaart: {names}',
  'fin.mp.whyMissingStatements': {
    one: '{n} rekening heeft nog geen afschriften, dus dat geld telt niet mee.',
    other: '{n} rekeningen hebben nog geen afschriften, dus dat geld telt niet mee.',
  },
  'fin.mp.whyNoStatements': 'Nog geen bankafschriften.',
  'fin.mp.whyNoStatementsOf':
    '{name} heeft nog geen bankafschriften, dus het geld, de belasting en de rekeningen daarvan tellen hier niet mee.',
  'fin.mp.whyNoBank': 'Nog geen bankrekening.',
  'fin.mp.whyNoBankOf':
    '{name} heeft nog geen bankrekening, dus het geld, de belasting en de rekeningen daarvan tellen hier niet mee.',
  'fin.mp.whyForeignOnly': 'Alleen bankrekeningen in een andere valuta.',
  'fin.mp.whyForeignOnlyOf':
    '{name} heeft alleen bankrekeningen in een andere valuta, dus het geld, de belasting en de rekeningen daarvan tellen hier niet mee.',
  'fin.mp.fromBooksPart': '{amount} uit de boekhouding',
  'fin.mp.whyBankGap': 'Je banksaldo en je boekhouding verschillen {amount}.',
  'fin.mp.whyWaitingPayments': {
    one: '{n} betaling wacht nog op uitleg.',
    other: '{n} betalingen wachten nog op uitleg.',
  },
  'fin.mp.whyVatToDecide': {
    one: '{n} btw-regel wacht nog op een keuze.',
    other: '{n} btw-regels wachten nog op een keuze.',
  },
  // Details op de bedrijfskaart, knop Aanslagen en vreemde-valutasaldo
  'fin.mp.taxBillsBtn': 'Aanslagen',
  'fin.mp.cardWhy': 'Waarom?',
  'fin.mp.cardWhyHide': 'Details verbergen',
  'fin.mp.foreignOn': '{amount} · op {day}',
  'fin.mp.foreignNoStatements': '{currency} · nog geen afschriften',
  'fin.mp.setAsideEstimate': 'ongeveer {amount}, een grove schatting tot je aanslag komt',
  // Bijgewerkt tot
  'fin.focus.allPayments': 'Alle betalingen',
  'fin.focus.paymentGone': 'Je hoeft niets meer met deze betaling te doen.',
  'fin.focus.openPayment': 'Open betaling van {day}',
  'fin.focus.checkBalances': 'Controleer de afschriften voor {account} · {from} – {to}',
  'fin.focus.statement': 'Voeg het afschrift toe voor {account} · {from} – {to}',
  'fin.focus.waitBank': 'Wachten op het volgende bankafschrift.',
  'fin.focus.checking': 'Aangifte controleren…',
  'fin.focus.checklist': 'Btw-controle · {period}',
  'fin.complete.upTo': 'Bijgewerkt tot {day}',
  'fin.complete.none': 'Nog niet bijgewerkt',
  'fin.complete.block.before_start': 'Boekhouding is nog niet gestart',
  'fin.complete.block.no_bank_account': 'Voeg eerst een bankrekening toe',
  'fin.complete.block.no_statements': 'Voeg eerst bankafschriften toe',
  'fin.complete.block.no_statementsAccount': 'Voeg afschriften toe voor {account}',
  'fin.complete.block.statement_gap': 'Er ontbreekt een stuk in de afschriften',
  'fin.complete.block.statement_gapAccount': 'Afschriften van {account} missen dagen',
  'fin.complete.block.statements_end': 'Afschriften stoppen op {day}',
  'fin.complete.block.statements_endAccount': 'Afschriften van {account} stoppen op {day}',
  'fin.complete.block.set_aside_payments': {
    one: '{n} betaling wacht op je accountant (vanaf {day})',
    other: '{n} betalingen wachten op je accountant (vanaf {day})',
  },
  'fin.complete.block.set_aside_paymentsLater': {
    one: '{n} betaling wacht tot je kiest (vanaf {day})',
    other: '{n} betalingen wachten tot je kiest (vanaf {day})',
  },
  'fin.complete.block.unrouted_documents': {
    one: '{n} document wacht op “Voor welk bedrijf?” (vanaf {day})',
    other: '{n} documenten wachten op “Voor welk bedrijf?” (vanaf {day})',
  },
  'fin.complete.block.unexplained_payments': {
    one: '{n} betaling niet uitgelegd (vanaf {day})',
    other: '{n} betalingen niet uitgelegd (vanaf {day})',
  },
  'fin.complete.block.waiting_documents': {
    one: '{n} document wacht (vanaf {day})',
    other: '{n} documenten wachten (vanaf {day})',
  },
  // Checklist Klaar voor je accountant (Overzicht & btw-aangifte)
  'fin.ready.title': 'Klaar voor je accountant · {period}',
  'fin.ready.titleOwn': 'Klaar voor je aangifte · {period}',
  'fin.ready.due': 'Aangifte voor {day}',
  'fin.ready.filed': 'Aangifte als ingediend gemarkeerd',
  'fin.ready.statusReady': 'Klaar',
  'fin.ready.statusNotReady': 'Nog niet klaar',
  'fin.ready.statementsOk': 'Afschriften tot en met {day}',
  'fin.ready.statementsMissing': 'Afschriften ontbreken tot {day}',
  'fin.ready.noBank': 'Nog geen bankrekening',
  'fin.ready.paymentsOk': 'Alle betalingen uitgelegd',
  'fin.ready.paymentsWait': {
    one: '{n} betaling niet uitgelegd',
    other: '{n} betalingen niet uitgelegd',
  },
  'fin.ready.setAsidePayments': {
    one: '{n} betaling wacht op je accountant',
    other: '{n} betalingen wachten op je accountant',
  },
  'fin.ready.setAsidePaymentsLater': {
    one: '{n} betaling wacht tot je kiest',
    other: '{n} betalingen wachten tot je kiest',
  },
  'fin.ready.docsOk': 'Geen wachtende documenten',
  'fin.ready.docsWait': {
    one: '{n} document wacht',
    other: '{n} documenten wachten',
  },
  'fin.ready.unroutedDocs': {
    one: '{n} document vraagt nog “Voor welk bedrijf?”',
    other: '{n} documenten vragen nog “Voor welk bedrijf?”',
  },
  'fin.ready.vatLinesWait': {
    one: '{n} btw-regel te kiezen',
    other: '{n} btw-regels te kiezen',
  },
  'fin.ready.diffOk': 'Klopt met de cijfers van je accountant',
  'fin.ready.diffWait': {
    one: '{n} verschil met de cijfers van je accountant',
    other: '{n} verschillen met de cijfers van je accountant',
  },
  'fin.ready.diffNone': 'Nog geen cijfers van je accountant geïmporteerd',
  'fin.ready.vatGuesses': {
    one: 'Btw van {n} boeking is een inschatting voor je accountant om te controleren',
    other: 'Btw van {n} boekingen is een inschatting voor je accountant om te controleren',
  },
  'fin.ready.vatGuessesOwn': {
    one: 'Btw van {n} boeking is een inschatting die je zelf controleert',
    other: 'Btw van {n} boekingen is een inschatting die je zelf controleert',
  },
  'fin.ready.downloadPackage': 'Pakket downloaden',
  'fin.ready.downloadPackagePeriod': 'Pakket downloaden ({dates})',
  'fin.ready.openTodo': 'Open Te doen',
  'fin.ready.openCompare': 'Vergelijken',
  'fin.ready.openImport': 'Importeren',
  'fin.ready.openVatReturn': 'Btw-aangifte openen',
  'fin.ready.seeSetAside': 'Bekijken',
  // Eenvoudigere Rapporten (4 overzichten + accountant-subtabbladen + zichtbare pakketknop + btw-inklap)
  'fin.rep.group.accountant': 'Voor je accountant',
  'fin.rep.sub.label': 'Overzichten voor je accountant',
  'fin.rep.sub.accountant': 'Lijst voor je accountant',
  'fin.rep.sub.trial': 'Saldi per categorie',
  'fin.rep.sub.bookings': 'Alle boekingen',
  'fin.rep.sub.compare': 'Met je accountant',
  'fin.rep.sub.icp': 'Opgaaf ICP',
  'fin.rep.openComingIn': 'Geld dat binnenkomt',
  'fin.rep.openBillsToPay': 'Rekeningen om te betalen',
  'fin.rep.packageBtn': 'Pakket downloaden',
  'fin.vf.accountingDetails': 'Boekhoudkundige details',
  'fin.vf.accountingDetailsHide': 'Boekhoudkundige details verbergen',
  'fin.vf.previewSummary':
    'Markeer je hem als ingediend, dan stelt Whombat de boeking voor van de btw die je betaalt of terugkrijgt, op {day}.',
  'fin.ov.shadowOwn':
    'Whombat houdt deze boekhouding voor je bij. Er gaat niets naar je bank, de Belastingdienst of wie dan ook.',
  'fin.mp.whyWithoutStatements': {
    one: 'Het bedrag op de bank telt 1 rekening zonder afschriften niet mee.',
    other: 'Het bedrag op de bank telt {n} rekeningen zonder afschriften niet mee.',
  },
  'fin.mp.whyBeforeCorporateTax':
    'Het resultaat dit jaar is vóór vennootschapsbelasting, die je accountant boekt.',
  'fin.mp.whyBeforeCorporateTaxOwn': 'Het resultaat dit jaar is vóór vennootschapsbelasting.',
  'fin.mp.whyWaitingPaymentsOwn': {
    one: '1 betaling wacht op jou, dus het resultaat dit jaar kan nog veranderen.',
    other: '{n} betalingen wachten op jou, dus het resultaat dit jaar kan nog veranderen.',
  },
  'fin.mp.whyVatWeekend': 'De btw-deadline valt in een weekend: betaal vóór het weekend.',
  'fin.mp.whyVatCash': 'Deze btw is geteld op factuurdatum, terwijl het bedrijf btw aangeeft op betaaldatum.',
} as const satisfies Record<keyof typeof EN_FINANCE_MONEY_PICTURE, MessageEntry>;
