/**
 * Dutch words for Finance's VAT return marked filed, its settlement and payment, and *Opzij voor belasting*.
 * Kept in its own file so `nl-finance.ts` stays well under the line cap.
 */
import type { MessageValue as MessageEntry } from '@whombat/core/i18n';
import type { EN_FINANCE_VAT_FILING } from './en-finance-vat-filing';

export const NL_FINANCE_VAT_FILING = {
  // Rapporten → Btw-aangifte: gedaan
  'fin.vf.markTitle': 'Aangifte gedaan',
  'fin.vf.markLine':
    'Heb jij of je accountant deze aangifte gedaan, zet het dan hier. Whombat doet zelf geen aangifte.',
  'fin.vf.markButton': 'Aangifte gedaan…',
  'fin.vf.waitsOn': 'Eerst nog',
  'fin.vf.block.no_statements': 'Nog geen bankafschriften van {account}.',
  'fin.vf.block.before': 'De bankafschriften van {account} beginnen pas op {day}.',
  'fin.vf.block.between': 'Er mist een bankafschrift van {account} tussen {after} en {before}.',
  'fin.vf.block.after': 'De bankafschriften van {account} houden op op {day}.',
  'fin.vf.block.orConfirm': 'Importeer er een, of bevestig bij Aangifte gedaan dat er niets op gebeurde.',
  'fin.vf.block.incompleteImport':
    'Een bankafschrift van {account} ({from} t/m {to}) is nog niet helemaal geïmporteerd. Laat de import eerst afronden.',
  'fin.vf.block.documents': {
    one: '1 document van deze periode is nog niet geboekt.',
    other: '{n} documenten van deze periode zijn nog niet geboekt.',
  },
  'fin.vf.block.review': { one: 'Eerst 1 regel beslissen.', other: 'Eerst {n} regels beslissen.' },
  'fin.vf.block.role':
    'De verrekening heeft een rekening voor “{role}” nodig. Voeg die toe in Instellingen → Rekeningen.',
  'fin.vf.checkYourself':
    'Controleer deze vakken zelf: {boxes}. Whombat rekent alleen de gewone gevallen uit.',
  'fin.vf.forAccountant': {
    one: '1 punt voor je accountant in deze periode.',
    other: '{n} punten voor je accountant in deze periode.',
  },
  'fin.vf.forYou': {
    one: '1 punt om na te kijken in deze periode.',
    other: '{n} punten om na te kijken in deze periode.',
  },
  'fin.vf.forAccountantOpen': 'Bekijken',
  'fin.vf.opening':
    'Op de btw-rekeningen stonden bedragen van vóór {day}: {accounts}. Je accountant plaatst ze; de verrekening laat ze staan.',
  'fin.vf.hand': {
    one: 'Een verrekening die al in je boeken staat voor deze periode telt mee.',
    other: '{n} verrekeningen die al in je boeken staan voor deze periode tellen mee.',
  },
  'fin.vf.preview': 'Dit zet Whombat klaar op {day}, zodat jij het goedkeurt',
  'fin.vf.previewNothing': 'Niets te boeken: de btw-rekeningen van deze periode zijn al verrekend.',
  'fin.vf.part.vat': 'Btw-rekening',
  'fin.vf.part.settlement': 'Te betalen of terug te krijgen',
  'fin.vf.part.rounding': 'Afronding op hele euro’s',
  'fin.vf.part.difference': 'Voor je accountant',
  'fin.vf.col.account': 'Rekening',
  'fin.vf.col.debit': 'Debet',
  'fin.vf.col.credit': 'Credit',
  'fin.vf.unavailable.cash_scheme':
    'Met het kasstelsel verrekent Whombat de aangifte niet uit de boeken. Dat doet je accountant.',
  'fin.vf.unavailable.overlaps':
    'Een aangifte voor andere data staat al als gedaan en dekt een deel van deze dagen.',
  'fin.vf.unavailable.settled_undone':
    'Een verrekening in je boeken dekt een deel van deze dagen al voor een andere periode. Draai die eerst terug.',

  // Rapporten → Btw-aangifte: na de aangifte
  'fin.vf.filed.owner': 'Aangifte gedaan op {day} door jou',
  'fin.vf.filed.accountant': 'Aangifte gedaan op {day} door je accountant',
  'fin.vf.filedFiveG': '5g in de aangifte: {amount}',
  'fin.vf.filedNoFiveG': 'Aangifte gedaan zonder 5g in Whombat',
  'fin.vf.pay.nothing': 'Niets te betalen',
  'fin.vf.pay.unknown': 'Betaling onbekend zonder 5g',
  'fin.vf.pay.open': 'Nog niet betaald',
  'fin.vf.pay.part': '{paid} van {amount} betaald',
  'fin.vf.pay.paid': 'Betaald',
  'fin.vf.get.open': 'Nog niet ontvangen',
  'fin.vf.get.part': '{paid} van {amount} ontvangen',
  'fin.vf.get.paid': 'Ontvangen',
  'fin.vf.settled': 'Afgerond',
  'fin.vf.settlement.draft': 'De verrekening wacht op je goedkeuring.',
  'fin.vf.settlement.posted': 'Verrekening geboekt op {day}.',
  'fin.vf.settlement.none': 'Niets te boeken voor de verrekening.',
  'fin.vf.settlement.rejected':
    'Je hebt de verrekening afgewezen. Boek hem zelf, of zet de aangifte terug op niet gedaan.',
  'fin.vf.settlement.reversed':
    'De verrekening is teruggedraaid. Boek hem zelf, of zet de aangifte terug op niet gedaan.',
  'fin.vf.undo': 'Toch niet gedaan',
  'fin.vf.undoAsk': 'Aangifte {period} toch niet gedaan?',
  'fin.vf.undoLine':
    'De cijfers zoals ze in de aangifte stonden vervallen, en een verrekening die op je goedkeuring wacht wordt ingetrokken. Een verrekening die al geboekt is blijft in je boeken. Zet je de aangifte later weer op gedaan, dan bewaart Whombat de cijfers zoals ze dan zijn.',
  'fin.vf.undoConfirm': 'Toch niet gedaan',
  'fin.vf.correction.next_return':
    'Deze aangifte is {amount} veranderd sinds hij is gedaan. Tot €1.000 mag in je volgende aangifte.',
  'fin.vf.correction.suppletie':
    'Deze aangifte is {amount} veranderd sinds hij is gedaan. Doe uiterlijk {day} een suppletie.',
  'fin.vf.correction.suppletieNoDay':
    'Deze aangifte is {amount} veranderd sinds hij is gedaan. Doe binnen acht weken nadat je de wijziging vond een suppletie.',
  'fin.vf.correction.waitAssessment':
    'Betaal de extra btw pas als de Belastingdienst de naheffingsaanslag stuurt.',
  'fin.vf.correction.too_late':
    'Deze aangifte is {amount} veranderd sinds hij is gedaan. Corrigeren kan niet meer.',
  'fin.vf.late': 'Binnengekomen na deze periode',
  'fin.vf.lateNote': 'Hun btw hoort in de aangifte van de periode waarin ze binnenkwamen.',
  'fin.vf.lateNoteNextYear':
    'Hun btw hoort in de aangifte van de periode waarin ze binnenkwamen. Kwam er een binnen in het volgende boekjaar, dan blijft hij in dit boekjaar en verwerkt je accountant de btw.',
  'fin.vf.lateLine': 'Factuurdatum {issued} · binnen {arrived}',
  'fin.vf.lateBooked': 'geboekt op {day}',
  'fin.vf.lateToBook': 'wordt geboekt op {day}',
  'fin.vf.lateNextYear': 'volgend boekjaar: je accountant verwerkt de btw',
  'fin.vf.lateAsk': 'Factuurdatum {issued} · toegevoegd {stored} · zeg wanneer hij binnenkwam',

  // De pagina van een inkoopfactuur: wanneer hij binnenkwam
  'fin.arr.title': 'Wanneer binnengekomen',
  'fin.arr.ask':
    'Whombat kreeg deze factuur op {stored}, na het einde van zijn btw-periode. De btw hoort in de aangifte van de periode waarin hij bij je binnenkwam. Wanneer kwam hij binnen?',
  'fin.arr.askUnknown':
    'Whombat kon in je mailbox niet vinden wanneer deze factuur bij je binnenkwam, en zijn btw-periode is voorbij. De btw hoort in de aangifte van de periode waarin hij bij je binnenkwam. Wanneer kwam hij binnen?',
  'fin.arr.lookup':
    'Financiën zoekt in je mailbox nog op wanneer deze factuur binnenkwam. De btw hoort in de aangifte van de periode van die dag.',
  'fin.arr.day': 'Binnengekomen op',
  'fin.arr.range': 'Kies een dag vanaf de factuurdatum tot en met vandaag.',
  'fin.arr.late': 'Binnengekomen op {day}, na zijn btw-periode. Hij komt in de boeken op {booked}.',
  'fin.arr.onTime': 'Binnengekomen op {day}, in zijn btw-periode. Hij komt in de boeken op de factuurdatum.',
  'fin.arr.nextYear':
    'Binnengekomen op {day}, in het volgende boekjaar. Hij blijft in zijn eigen jaar, op de factuurdatum, en je accountant verwerkt de btw.',
  'fin.arr.change': 'Wijzigen',

  // Het venster
  'fin.vf.modalTitle': 'Aangifte {period} gedaan',
  'fin.vf.filedOn': 'Gedaan op',
  'fin.vf.filedOnRange': 'Kies een dag na het einde van de periode, en niet later dan vandaag.',
  'fin.vf.who': 'Wie deed de aangifte',
  'fin.vf.byOwner': 'Ik',
  'fin.vf.byAccountant': 'Mijn accountant',
  'fin.vf.fiveG': 'Vak 5g in de aangifte, in hele euro’s',
  'fin.vf.fiveGHint': 'Uit je boeken: {amount}. Een min is btw die je terugkrijgt.',
  'fin.vf.wholeEuros': 'Gebruik hele euro’s.',
  'fin.vf.suspense':
    '{amount} wijkt af van je boeken. Whombat zet het apart om uit te zoeken met je accountant.',
  'fin.vf.quietTitle': 'Bankrekeningen zonder afschriften tot het einde',
  'fin.vf.quiet': 'Niets gebeurd op {account} na {day}',
  'fin.vf.quietNone': 'Niets gebeurd op {account} in deze periode',
  'fin.vf.quietHint': 'Whombat bewaart dit bij de aangifte, voor je accountant.',
  'fin.vf.takeInTitle': 'Correcties van eerdere aangiftes',
  'fin.vf.takeInMore': '{period}: {amount} te weinig betaald',
  'fin.vf.takeInLess': '{period}: {amount} te veel betaald',
  'fin.vf.takeInHint':
    'Vink aan wat je in deze aangifte hebt meegenomen. Whombat telt het dan hier, en niet nog eens apart.',
  'fin.vf.quietMissing': 'Bevestig elke bankrekening, of importeer eerst de afschriften.',
  'fin.vf.changed':
    'Je boeken zijn veranderd terwijl dit openstond. Bekijk de nieuwe cijfers en zet de aangifte dan op gedaan.',
  'fin.vf.showNew': 'Toon de nieuwe cijfers',
  'fin.vf.manual': 'Vakken die je zelf invulde',
  'fin.vf.manualHint': 'Laat ze leeg als je ze niet gebruikte.',
  'fin.vf.note':
    'Zo blijven de cijfers zoals ze in de aangifte stonden, en zet Whombat de verrekening klaar om goed te keuren.',
  'fin.vf.confirm': 'Aangifte gedaan',

  // Voor je accountant
  'fin.acct.kind.vat_opening_balance': 'Btw-saldo van vóór Whombat',
  'fin.acct.kind.vat_settlement_difference': 'Verschil in de btw-verrekening',
  'fin.acct.kind.vat_correction': 'Gedane btw-aangifte veranderd',
  'fin.acct.kind.vat_late_document': 'Inkoopfactuur na zijn periode binnengekomen',
  'fin.acct.vatAccounts': 'Rekeningen {codes}',
  'fin.acct.vatFiled': '{period} · gedaan {day}',
  'fin.acct.vatCorrection.next_return': 'Gaat in de volgende aangifte',
  'fin.acct.vatCorrection.suppletie': 'Suppletie uiterlijk {day}',
  'fin.acct.vatCorrection.suppletieNoDay': 'Suppletie binnen acht weken na het vinden',
  'fin.acct.vatCorrection.wait': 'betalen na de naheffingsaanslag',
  'fin.acct.vatCorrection.too_late': 'Te laat om te corrigeren',

  // Bank → antwoord: het betalingskenmerk
  'fin.ans.refReads': 'Het kenmerk noemt {what}.',
  'fin.ans.refTax.vat': 'btw',
  'fin.ans.refTax.payroll_tax': 'loonheffingen',
  'fin.ans.refTax.vpb': 'vennootschapsbelasting',
  'fin.ans.refTax.income_tax': 'inkomstenbelasting',
  'fin.ans.refTax.zvw': 'de Zvw-bijdrage',

  // Overzicht: opzij voor belasting
  'fin.aside.label': 'Opzij voor belasting',
  'fin.aside.line':
    'Niet om uit te geven: btw die je verschuldigd bent en belasting die je nog moet betalen.',
  'fin.aside.none': 'Nu niets om opzij te houden.',
  'fin.aside.vat': 'Btw {amount}',
  'fin.aside.vatRefund': 'Btw terug te krijgen {amount}, niet meegeteld',
  'fin.aside.vpb': 'Vennootschapsbelasting {year} {amount}',
  'fin.aside.income_tax': 'Inkomstenbelasting {year} {amount}',
  'fin.aside.enter': 'Aanslagen',
  'fin.aside.modalTitle': 'Voorlopige aanslagen',
  'fin.aside.modalLine.vpb':
    'Vul per jaar in wat de voorlopige aanslag van de Belastingdienst vraagt. Wat je betaalde komt uit je boeken.',
  'fin.aside.modalLine.income_tax':
    'Vul per jaar in wat de voorlopige aanslag vraagt, en wat je er tot nu toe op betaalde.',
  'fin.aside.year': 'Jaar {year}',
  'fin.aside.amount': 'Aanslag',
  'fin.aside.paid': 'Tot nu toe betaald',
  'fin.aside.paidFromBooks': 'Betaald, uit je boeken: {amount}',
  'fin.aside.invalid': 'Typ een bedrag van nul of meer.',
} as const satisfies Record<keyof typeof EN_FINANCE_VAT_FILING, MessageEntry>;
