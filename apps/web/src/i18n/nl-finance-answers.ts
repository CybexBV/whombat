/**
 * Finance quick answers, For your accountant report and waiting-line reminder copy (Dutch, informal “je”).
 * Kept in its own file so `nl-finance.ts` stays well under the line cap.
 */
import type { MessageValue as MessageEntry } from '@whombat/core/i18n';
import type { EN_FINANCE_ANSWERS } from './en-finance-answers';

export const NL_FINANCE_ANSWERS = {
  // Live `look` reasons (C1)
  'fin.look.document_unbooked':
    'Een document dat bij deze betaling past is nog niet geboekt: boek het eerst en betaal het daarna hier.',
  'fin.look.invoice_booked_use_pays':
    'Een factuur die bij deze betaling past is geboekt en staat open: gebruik Betaalt een factuur.',
  'fin.look.vat_not_eur':
    'Deze administratie is niet in euro’s, dus Whombat kan dit niet vergelijken met je btw.',
  'fin.look.vat_no_returns_answer': 'Dit bedrijf doet geen btw-aangifte: is dit btw?',
  'fin.look.vat_period_before_start': 'Whombat heeft geen btw-cijfers voor dit tijdvak.',
  'fin.look.vat_incomplete': 'De btw voor {period} is nog niet compleet in je boekhouding.',
  'fin.look.vat_already_paid': 'De btw van dit tijdvak lijkt al betaald.',
  'fin.look.vat_amount_differs':
    'Dit verschilt van de btw voor {period} in je boekhouding: controleer het tijdvak, of boek het zelf.',
  'fin.look.current_account_limit':
    'Boven {limit} op 31 december (de standaardgrens; die van jou kan hoger zijn), voor alle bv’s van jou en je partner samen, wordt het meerdere meestal belast als inkomen: overleg met je accountant.',
  'fin.look.payroll_exceeds_balance': 'Dit is meer dan er nog openstaat op loon ({room}).',
  'fin.look.payroll_another_draft_first': 'Een ander loonvoorstel gebruikt dit saldo al.',
  'fin.look.payroll_period_paid.net_salary': 'Het nettoloon van dit tijdvak lijkt al betaald.',
  'fin.look.payroll_period_paid.payroll_tax': 'De loonheffing van dit tijdvak lijkt al betaald.',
  'fin.look.payroll_period_paid.pension': 'Het pensioen van dit tijdvak lijkt al betaald.',
  'fin.look.payroll_period_exceeds': 'Dit is meer dan {period} nog openstaat.',

  // Non-blocking ready notes (C1)
  'fin.readyNote.current_account_owe': '{before} → {after} schuld aan de bv',
  'fin.readyNote.current_account_owed': '{before} → {after} tegoed van de bv',
  'fin.readyNote.current_account_zero': '{before} → {after}',
  'fin.readyNote.current_account_interest':
    'Boven €17.500 verwacht de Belastingdienst rente over het hele jaar: overleg met je accountant.',
  'fin.readyNote.incoming_not_counted_vat': 'Als dit omzet is, telt de btw nog niet mee',

  // Draft origin subtitles (C1)
  'fin.todo.origin.for_accountant': '{day} · Je accountant beslist waar dit hoort',
  'fin.todo.origin.decide_later': '{day} · Het wacht in Te doen tot je kiest',
  'fin.bank.origin.for_accountant': 'Je accountant beslist waar dit hoort',
  'fin.bank.origin.decide_later': 'Het wacht in Te doen tot je kiest',
  'fin.todo.origin.answerDetail': '{day} · {detail}',
  'fin.ans.refLabel': 'Kenmerk: {ref}',

  // Quick answer labels, buttons and modal copy
  'fin.ans.action': 'Iets anders…',
  'fin.ans.title': 'Waar was dit voor?',
  'fin.ans.loading': 'Antwoorden laden…',
  'fin.ans.empty': 'Er zijn geen snelle antwoorden beschikbaar voor deze betaling.',
  'fin.ans.for_accountant': 'Uitzoeken met mijn accountant',
  'fin.ans.decide_later': 'Later beslissen',
  'fin.ans.for_accountant.inBiz': 'Uitzoeken met mijn accountant ({business})',
  'fin.ans.decide_later.inBiz': 'Later beslissen ({business})',
  'fin.ans.own_transfer': 'Tussen mijn eigen rekeningen',
  'fin.ans.vat': 'Btw',
  'fin.ans.vpb': 'Vennootschapsbelasting (vpb)',
  'fin.ans.payroll': 'Loon',
  'fin.ans.money_to_you': 'Geld dat ik voor mezelf nam',
  'fin.ans.money_from_you': 'Geld dat ik erin stopte',
  'fin.ans.money_to_you.hint': 'Privé-opnamen (ook je inkomstenbelasting en Zvw).',
  'fin.ans.money_from_you.hint': 'Privé-stortingen (ook teruggaven van inkomstenbelasting en Zvw).',
  'fin.ans.current_account': 'Geld tussen mij en {business}',
  'fin.ans.myBusiness': 'mijn bedrijf',
  'fin.ans.current_account.taxHint': 'Je eigen inkomstenbelasting, betaald door de bv',
  'fin.ans.for_accountant.hint': 'Je accountant beslist waar dit hoort.',
  'fin.ans.decide_later.hint': 'Het wacht in Te doen tot je kiest.',
  'fin.ans.own_transfer.hint': 'Geld tussen rekeningen van dit bedrijf.',
  'fin.ans.otherBusinessNote':
    'Geld tussen je eigen bedrijven: kies Uitzoeken met mijn accountant, behalve als het een factuur tussen hen betaalt (Betaalt een factuur).',
  'fin.ans.otherBusinessNoteDecide':
    'Geld tussen je eigen bedrijven gaat naar Later beslissen, behalve als het een factuur tussen hen betaalt (Betaalt een factuur).',
  'fin.ans.unconfirmedFormNote':
    'Bevestig de rechtsvorm van dit bedrijf bij Instellingen → Financiën voor rechtsvormspecifieke antwoorden.',
  'fin.ans.unbookedDocNote':
    'Een document dat bij deze betaling past is nog niet geboekt: boek het eerst en betaal het daarna hier.',
  'fin.ans.missingRole':
    'Zet de rol “{role}” eerst op één open rekening bij Instellingen → Financiën → Grootboekrekeningen.',
  'fin.ans.skippedRole':
    'Je hebt “{role}” overgeslagen: zet hem weer aan bij Instellingen → Financiën → Grootboekrekeningen om dit antwoord te gebruiken.',
  'fin.ans.taxWarning':
    'Alleen de belasting zelf. Rente, een boete of dividendbelasting: Uitzoeken met mijn accountant.',
  'fin.ans.vpbWarning':
    'Alleen de eigen vennootschapsbelasting van deze bv aan de Belastingdienst (in een fiscale eenheid voor de vpb betaalt de moedermaatschappij die).',
  'fin.ans.taxOfficeAssessmentHint':
    'Controleer het kenmerk op de aanslag: vennootschapsbelasting is van de bv, inkomstenbelasting is van jou.',
  'fin.ans.vat.period': 'Btw-tijdvak',
  'fin.ans.vat.matches5g': 'Komt overeen met de btw-aangifte van dit tijdvak',
  'fin.ans.vpb.year': 'Boekjaar',
  'fin.ans.vpb.custom': 'Gebroken of verlengd boekjaar',
  'fin.ans.vpb.from': 'Begint op',
  'fin.ans.vpb.to': 'Eindigt op',
  'fin.ans.payroll.part': 'Wat betaalt dit?',
  'fin.ans.payroll.net_salary': 'Nettoloon',
  'fin.ans.payroll.payroll_tax': 'Loonheffing',
  'fin.ans.payroll.pension': 'Pensioen',
  'fin.ans.payroll.period': 'Loontijdvak',
  'fin.ans.payroll.bookRunFirst': 'Boek eerst de loonrun',
  'fin.ans.payroll.bookRunFirstPeriod': 'Boek eerst de loonrun ({period} is nog een concept)',
  'fin.ans.payroll.exceedsRoom': 'Dit is meer dan er nog openstaat op loon ({room})',
  'fin.ans.payroll.exceedsRoomOpening': 'Dit is meer dan er nog openstaat op loon',
  'fin.ans.payroll.useAccountant': 'Kies in plaats daarvan Uitzoeken met mijn accountant.',
  'fin.ans.payroll.useDecideLater': 'Gebruik in plaats daarvan Later beslissen.',
  'fin.ans.payroll.noAccount': 'Geen open loonschuldrekening in je rekeningschema.',
  'fin.ans.payroll.matchesRoom': 'Komt overeen met wat nog openstaat',
  'fin.ans.payroll.eenmanszaakNote':
    'Alleen voor werknemers. Geld voor jezelf is Geld dat ik voor mezelf nam.',
  'fin.ans.current_account.confirm':
    'Alleen geld tussen jou en de bv op je rekening-courant. Op deze manier geld opnemen in plaats van loon voorkomt niet het gebruikelijk loon dat de Belastingdienst van je verwacht. Geen loon — dat hoort in een loonrun — en geen dividend. Is dit dividend, dan zijn een aandeelhoudersbesluit en de uitkeringstoets van het bestuur nodig, en moet de dividendbelasting binnen een maand na beschikbaarstelling worden aangegeven en betaald: geef het door aan je accountant.',
  'fin.ans.current_account.balanceLabel': 'Saldo na deze betaling',
  'fin.ans.submit': 'Dit antwoord gebruiken',
  'fin.ans.confirmCurrentAccount': 'Bevestigen en concept maken',
  'fin.ans.draftOnQuestion': 'Concept gemaakt voor {business}',

  // Overview & VAT return notes (C1)
  'fin.fig.waitingPayments': {
    one: '1 betaling wacht op je accountant of op jou: dit resultaat kan nog veranderen.',
    other: '{n} betalingen wachten op je accountant of op jou: dit resultaat kan nog veranderen.',
  },
  'fin.fig.beforeCorporateTax': 'vóór vennootschapsbelasting, die je accountant boekt',
  'fin.fig.vatIncomingWaiting': {
    one: '1 inkomende betaling is nog niet geboekt: als het omzet is, kan deze btw nog veranderen',
    other: '{n} inkomende betalingen zijn nog niet geboekt: als het omzet is, kan deze btw nog veranderen',
  },
  'fin.fig.vatIncomingOther': {
    one: '1 inkomende betaling is geboekt als privé, rekening-courant of eigen overboeking: als het omzet is, kan deze btw nog veranderen',
    other:
      '{n} inkomende betalingen zijn geboekt als privé, rekening-courant of eigen overboeking: als een ervan omzet is, kan deze btw nog veranderen',
  },

  // To do bank filter & draft reject
  'fin.todo.onlyBank': 'Alleen wachtende betalingen',
  'fin.todo.reject': 'Afwijzen',

  // Reports → For your accountant
  'fin.rep.seg.accountant': 'Voor je accountant',
  'fin.acct.title': 'Voor je accountant',
  'fin.acct.empty': 'Er wacht niets voor je accountant in dit tijdvak.',
  'fin.acct.suspenseZero': 'Vraagposten staat op nul: controleer of deze regels zijn weggeboekt.',
  'fin.acct.pairedByAmount': 'Regels op vraagposten en tegenboekingen zijn op bedrag gekoppeld.',
  'fin.acct.col.date': 'Datum',
  'fin.acct.col.what': 'Wat',
  'fin.acct.col.detail': 'Toelichting',
  'fin.acct.col.amount': 'Bedrag',
  'fin.acct.kind.suspense_open': 'Wacht op vraagposten',
  'fin.acct.kind.suspense_unpaired_memorial': 'Tegenboeking zonder wachtende betaling',
  'fin.acct.kind.tax_answer': 'Belastingbetaling',
  'fin.acct.kind.payroll_answer': 'Loonbetaling',
  'fin.acct.kind.current_account_movement': 'Rekening-courant',
  'fin.acct.kind.private_movement': 'Privé',
  'fin.acct.kind.payroll_debit_balance': 'Loonschuld met debetsaldo',
  'fin.acct.kind.vpb_debit_balance': 'Vpb vooruitbetaald of teruggaaf',
  'fin.acct.kind.vat_debit_balance': 'Btw vooruitbetaald of teruggaaf',
  'fin.acct.kind.left_behind_role_balance': 'Achtergebleven rekeningsaldo',
  'fin.acct.kind.bv_account_on_eenmanszaak': 'Bv-rekening bij eenmanszaak',
  'fin.acct.kind.unpaired_transit_leg': 'Ongekoppelde eigen overboeking',
  'fin.acct.kind.non_bank_transit': 'Boeking buiten de bank op kruisposten',
  'fin.acct.kind.uncovered_ignored_transfer': 'Opzijgezette eigen overboeking',
  'fin.acct.kind.posted_answer_matches_invoice': 'Geboekte betaling past bij open factuur',
  'fin.acct.kind.lookalike_booked_documents': 'Op elkaar lijkende geboekte documenten',
  'fin.acct.kind.stale_receipt_item': 'Onbetaalde bon ouder dan een maand',
  'fin.acct.kind.stale_open_item_anomaly': 'Openstaande post ouder dan een maand',
  'fin.acct.kind.statement_gap': 'Verschil tussen bankafschriften',
  'fin.acct.kind.closed_month_new_line': 'Ongeboekte bankregel in gesloten maand',
  'fin.acct.kind.stale_foreign_new_line': 'Ongeboekte bankregel in vreemde valuta',
  'fin.acct.note.unpairedMemorial':
    'Deze boeking van je accountant werkt een betaling weg die niet op vraagposten staat: controleer dit.',
  'fin.acct.note.paidAhead': 'vooruitbetaald of nog terug te krijgen: je accountant verrekent dit',
  'fin.acct.note.reverseAndPay': 'draai het antwoord terug en kies daarna Betaalt een factuur',
  'fin.acct.note.uncoveredIgnored': 'opzijgezet, maar geen boeking op {account} dekt dit meer: zet hem terug',
  'fin.acct.note.closedMonth': 'niet geboekt, maand gesloten: heropen de maand om te antwoorden',
  'fin.acct.note.foreign': 'niet geboekt, in vreemde valuta: boek hem met de koers',
  'fin.acct.note.ref': 'Kenmerk {ref}',
  'fin.acct.note.period': 'Tijdvak {period}',
  'fin.acct.note.entry': 'Boeking {entry}',
  'fin.acct.note.account': '{code} {name}',
} as const satisfies Record<keyof typeof EN_FINANCE_ANSWERS, MessageEntry>;
