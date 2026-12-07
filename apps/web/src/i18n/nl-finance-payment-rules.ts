/**
 * Betalingen per partij, je eigen regels en geld dat binnenkomt (Nederlands, informeel “je”): de wachtende betalingen
 * van één partij als één groep in Te doen, “Ook voor nieuwe betalingen van {party}”, wat je regels boekten met
 * Terugdraaien, Instellingen → Financiën → “Wat Whombat zelf doet”, wat een wachtende betaling laat zien, de factuur
 * waarop hij wacht, en de twee antwoorden voor geld dat binnenkomt. Een eigen bestand, zodat `nl-finance.ts` onder de
 * regelgrens blijft.
 */
import type { MessageValue as MessageEntry } from '@whombat/core/i18n';
import type { EN_FINANCE_PAYMENT_RULES } from './en-finance-payment-rules';

export const NL_FINANCE_PAYMENT_RULES = {
  'fin.pr.group': {
    one: '{name} · 1 betaling · {total} · {months}',
    other: '{name} · {n} betalingen · {total} · {months}',
  },
  'fin.pr.groupNoName': {
    one: '1 betaling · {total} · {months}',
    other: '{n} betalingen · {total} · {months}',
  },
  'fin.pr.groupLine': 'Eén antwoord voor allemaal.',
  'fin.pr.showAll': { one: 'Toon de betaling', other: 'Toon alle {n}' },
  'fin.pr.pick': 'Kies welke',
  'fin.pr.close': 'Lijst sluiten',
  'fin.pr.ticked': '{n} van {total} aangevinkt',
  'fin.pr.noneTicked': 'Vink minstens één betaling aan om te antwoorden.',
  'fin.pr.answerAll': { one: 'Waar was dit voor?', other: 'Waar waren deze voor?' },
  'fin.pr.remember': 'Ook voor nieuwe betalingen van {name}',
  'fin.pr.rememberNoName': 'Ook voor nieuwe betalingen zoals deze',
  'fin.pr.rememberLine':
    'Whombat boekt ze dan zelf. Je ziet ze in Te doen en kunt ze een voor een terugdraaien.',
  'fin.pr.done': { one: '1 betaling beantwoord.', other: '{n} betalingen beantwoord.' },
  'fin.pr.ruleSaved': 'Vanaf nu boekt Whombat nieuwe betalingen van {name} zelf.',
  'fin.pr.ruleSavedNoName': 'Vanaf nu boekt Whombat nieuwe betalingen zoals deze zelf.',
  'fin.pr.notRemembered':
    'Beantwoord. Dit antwoord kan Whombat niet zelf boeken, dus nieuwe betalingen vragen het je nog.',
  'fin.pr.refusedHead': {
    one: '1 betaling is niet beantwoord en blijft in Te doen:',
    other: '{n} betalingen zijn niet beantwoord en blijven in Te doen:',
  },
  'fin.pr.refusedRow': '{day} · {amount}: {why}',
  'fin.pr.why.group_changed': 'hij is veranderd sinds deze lijst gemaakt is.',
  'fin.pr.why.document_fits': 'er past een document bij, dus koppel die eerst.',
  'fin.pr.why.cannot_answer': 'dit antwoord past er niet bij.',
  'fin.pr.why.answer_unread': 'in de eigen omschrijving staat niet over welke periode het gaat.',
  'fin.pr.why.not_found': 'hij staat niet meer in de boeken.',

  'fin.pr.card': '{shop} · pin · {day} {time}',
  'fin.pr.cardMoment': 'pin · {when}',
  'fin.pr.last': 'Vorige keer: {answer}',
  'fin.pr.probablyInvoice': 'Waarschijnlijk een factuur van {name}',
  'fin.pr.noInvoiceYet': 'Nog geen factuur van {name} voor deze betaling',
  'fin.pr.ruleWaits.document': 'Je regel zegt {answer}, maar er past een document bij deze',
  'fin.pr.ruleWaits.amount': 'Je regel zegt {answer}, maar deze is veel hoger',
  'fin.pr.ruleWaits.closed_period': 'Je regel zegt {answer}, maar de maand is afgesloten',
  'fin.pr.ruleWaits.before_start': 'Je regel zegt {answer}, maar dit is van vóór de start van je boeken',
  'fin.pr.ruleWaits.answer': 'Je regel zegt {answer}, maar bij deze staat de periode er niet bij',
  'fin.pr.ruleWaits.earlier': 'Je regel zegt {answer}',
  'fin.pr.addInvoice': 'Factuur toevoegen',
  'fin.pr.noInvoice': 'Er is geen factuur',

  'fin.pr.ruleBooked': {
    one: 'Je regels hebben sinds {day} 1 betaling geboekt',
    other: 'Je regels hebben sinds {day} {n} betalingen geboekt',
  },
  'fin.pr.selfBooked': {
    one: 'Whombat heeft sinds {day} 1 betaling zelf geboekt',
    other: 'Whombat heeft sinds {day} {n} betalingen zelf geboekt',
  },
  'fin.pr.seeThem': { one: 'Bekijken', other: 'Bekijken' },
  'fin.pr.waits': { one: '1 betaling wacht op de factuur', other: '{n} betalingen wachten op hun factuur' },
  'fin.pr.waitsLine': 'Whombat wacht twee weken op een factuur voordat het je iets vraagt.',
  'fin.pr.asksOn': 'Vraagt op {day}',
  'fin.pr.hide': 'Verbergen',

  'fin.pr.bookedTitle': 'Wat Whombat zelf boekte',
  'fin.pr.bookedLine':
    'Alles wat Whombat zelf boekte, nieuwste eerst: wat je regels beantwoordden, betalingen die het aan hun factuur koppelde, belastingbetalingen waarvan het betalingskenmerk zegt wat ze zijn, salarissen die je accountant boekt en geld tussen je eigen rekeningen. Terugdraaien zet een betaling terug in Te doen. Je regels blijven.',
  'fin.pr.bookedEmpty': 'Whombat heeft nog niets zelf geboekt.',
  'fin.pr.paired': 'Gekoppeld aan factuur {number}',
  'fin.pr.pairedNoNumber': 'Gekoppeld aan de factuur',
  'fin.pr.sure.vat': 'Btw over {period}',
  'fin.pr.sure.vatRefund': 'Btw-teruggaaf over {period}',
  'fin.pr.sure.vpb': 'Vennootschapsbelasting {period}',
  'fin.pr.sure.payrollTax': 'Loonheffing over {period}',
  'fin.pr.sure.payrollTaxAccountant': 'Loonheffing over {period} · voor je accountant',
  'fin.pr.sure.dividendAccountant': 'Dividendbelasting over {period} · voor je accountant',
  'fin.pr.sure.netSalaryAccountant': 'Nettoloon over {period} · voor je accountant',
  'fin.pr.sure.ownTransfer': 'Tussen je eigen rekeningen',
  'fin.pr.undo': 'Terugdraaien',
  'fin.pr.undone': 'Teruggedraaid',
  'fin.pr.closedMonth': 'De maand is afgesloten',
  'fin.pr.undoDone': 'Teruggedraaid. De betaling staat weer in Te doen.',

  'fin.pr.setTitle': 'Wat Whombat zelf doet',
  'fin.pr.setLine':
    'Betalingen die Whombat zelf boekt: die je regels beantwoorden, een betaling die zeker bij een geboekte factuur hoort (precies het bedrag, van die leverancier, en verder past er niets), en een betaling van of aan de Belastingdienst waarvan het betalingskenmerk zegt wat het is. Stoppen laat staan wat al geboekt is.',
  'fin.pr.setEmpty':
    'Nog niets. Vink bij een antwoord “Ook voor nieuwe betalingen van …” aan, dan boekt Whombat de nieuwe betalingen van die partij voor je.',
  'fin.pr.out': 'Geld eruit',
  'fin.pr.in': 'Geld erin',
  'fin.pr.uses': {
    one: '1 betaling geboekt · laatst op {day}',
    other: '{n} betalingen geboekt · laatst op {day}',
  },
  'fin.pr.unused': 'Nog niets geboekt',
  'fin.pr.stopped': 'Gestopt op {day}',
  'fin.pr.stop': 'Stoppen',
  'fin.pr.stopDone': 'Gestopt. Bij nieuwe betalingen van {name} vraagt Whombat het je weer.',
  'fin.pr.unknownParty': 'deze partij',
  'fin.pr.seeBooked': 'Bekijk wat Whombat zelf boekte',

  'fin.ans.customer_paid': 'Een klant betaalde (de factuur staat niet in Whombat)',
  'fin.ans.customer_paid.hint': 'Geboekt als omzet. Kies de btw erop.',
  'fin.ans.customer_paid.rate': 'Btw op deze betaling',
  'fin.ans.customer_paid.unknown': 'Weet ik niet',
  'fin.ans.customer_paid.unknownHint': 'Je accountant zoekt het uit.',
  'fin.ans.supplier_refund': 'Geld terug van een leverancier',
  'fin.ans.supplier_refund.hint': 'Terug op een categorie, zonder btw. Je accountant kijkt het na.',
} as const satisfies Record<keyof typeof EN_FINANCE_PAYMENT_RULES, MessageEntry>;
