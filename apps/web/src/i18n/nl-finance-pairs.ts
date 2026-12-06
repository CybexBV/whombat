/**
 * De dubbele controle op kosten in Finance (Nederlands, informeel “je”): de Te doen-regel die een betaling die als
 * kosten is geboekt en een aankoopdocument met precies hetzelfde bedrag vasthoudt, de twee antwoorden, en wat de
 * accountant erover ziet. Een eigen bestand, zodat `nl-finance.ts` onder de regelgrens blijft.
 */
import type { MessageValue as MessageEntry } from '@whombat/core/i18n';
import type { EN_FINANCE_PAIRS } from './en-finance-pairs';

export const NL_FINANCE_PAIRS = {
  // Vastgehouden concept
  'fin.look.same_purchase':
    'De betaling van {day}, geboekt als kosten, en {kind} van {party} hebben precies hetzelfde bedrag. Is het dezelfde aankoop?',
  'fin.look.same_purchase.noParty':
    'De betaling van {day}, geboekt als kosten, en {kind} hebben precies hetzelfde bedrag. Is het dezelfde aankoop?',
  'fin.look.same_purchase.byHand': 'Is dat zo, pas de boeking van de betaling dan zelf aan.',
  'fin.pair.kind.purchase_invoice': 'een factuur',
  'fin.pair.kind.receipt': 'een bonnetje',
  'fin.pair.kind.purchase_credit_note': 'een creditnota',

  // Een vastgehouden concept boeken
  'fin.err.same_purchase':
    'Een document van dezelfde leverancier heeft precies dit bedrag: zeg eerst of het dezelfde aankoop is.',

  // De twee antwoorden
  'fin.pair.different': 'Andere aankoop',
  'fin.pair.same': 'Dezelfde aankoop',
  'fin.pair.waits': 'Op dat document staat niets open voor deze betaling: de betaling wacht in Te doen.',
  'fin.pair.whenBooked': 'Zodra dat document is geboekt, maakt Whombat het concept van deze betaling ervoor.',

  // Voor je accountant
  'fin.acct.kind.possibly_same_purchase': 'Misschien dezelfde aankoop',
  'fin.acct.kind.same_amount_purchase': 'Zelfde bedrag als een aankoop',
  'fin.acct.note.samePurchase':
    'Geboekt als kosten én als document van dezelfde leverancier: kijk of het niet dubbel telt.',
  'fin.acct.note.sameAmount': 'Alleen het bedrag is hetzelfde: kijk of het één aankoop is.',
  'fin.acct.note.otherParty':
    'Alleen het bedrag is hetzelfde, en de betaling ging naar iemand anders: waarschijnlijk twee aankopen.',
  'fin.acct.note.pairHeld': 'Wacht in Te doen tot je zegt of het dezelfde aankoop is.',
  'fin.acct.note.costDraft': 'Kosten nog niet geboekt',
  'fin.acct.note.documentDraft': 'Document nog niet geboekt',
  'fin.acct.kind.cost_answer.receipt_lost': 'Kosten zonder bonnetje: bonnetje kwijt',
  'fin.acct.kind.cost_answer.no_receipt_kind': 'Kosten zonder bonnetje: daar is er geen voor',
  'fin.acct.kind.cost_answer.supplier_refund':
    'Terugbetaling van een leverancier: controleer de btw op de creditnota',
  'fin.acct.note.changedByHand': 'Met de hand aangepast',

  // Cost answers (session minor 68)
  'fin.ans.receipt_lost': 'Bonnetje kwijt',
  'fin.ans.no_receipt_kind': 'Hier hoort geen bonnetje bij',
  'fin.ans.receipt_lost.hint': 'Geboekt als kosten zonder btw, en op de lijst voor je accountant.',
  'fin.ans.no_receipt_kind.hint':
    'Voor kosten zonder bonnetje, zoals een parkeerautomaat. Geboekt zonder btw.',
  'fin.ans.cost.account': 'Grootboekrekening',
  'fin.ans.cost.pick': 'Kies een rekening',
  'fin.ans.cost.noAccounts':
    'Voeg eerst een kostenrekening toe bij Instellingen → Financiën → Grootboekrekeningen.',
} as const satisfies Record<keyof typeof EN_FINANCE_PAIRS, MessageEntry>;
