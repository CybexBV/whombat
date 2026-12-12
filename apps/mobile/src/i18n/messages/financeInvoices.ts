import type { MessageValue } from '@whombat/core/i18n';

/**
 * The phone's words for a supplier's invoices the bank's statements show no payment of, asked once for all of them
 * (Whombat docs/decisions/finance.md, “One question for a supplier's invoices”). The answers keep the names an invoice's
 * own question gives them; the web's words where it has them.
 */
export const FINANCE_INVOICES_EN = {
  'finance.kind.invoices': 'INVOICES',

  'finance.ig.count': { one: '{count} invoice', other: '{count} invoices' },
  'finance.ig.line': 'Their payments aren’t in {business}’s bank statements.',
  'finance.ig.ask': { one: 'How did you pay it?', other: 'How did you pay them?' },
  'finance.ig.laterNote': 'Not paid yet: Whombat asks again once a newer bank statement is in.',
  'finance.ig.done': { one: '1 invoice answered.', other: '{count} invoices answered.' },
  'finance.ig.laterDone': {
    one: 'Whombat asks about 1 invoice again once a newer statement is in.',
    other: 'Whombat asks about {count} invoices again once a newer statement is in.',
  },
  'finance.ig.refusedHead': {
    one: 'This one changed meanwhile and stays in To do:',
    other: 'These {count} changed meanwhile and stay in To do:',
  },

  // *Add the invoice* from a payment whose invoice is missing
  'finance.kind.missingInvoice': 'MISSING INVOICE',
  'finance.inv.add': 'Add the invoice',
  'finance.inv.askNew': 'Add the invoice for this payment.',
  'finance.inv.askOne': 'Is it this one? Or add the invoice.',
  'finance.inv.askWhich': 'These could be it. Which one is it?',
  'finance.inv.whichLine': 'They look alike, so Whombat doesn’t choose.',
  'finance.inv.isIt': 'It’s {what}',
  'finance.inv.unnamed': 'An invoice',
  'finance.inv.camera': 'Take a photo',
  'finance.inv.photos': 'Choose a photo',
  'finance.inv.files': 'Choose a file',
  'finance.inv.filesLine': 'An e-invoice or PDF is read as an invoice. A photo is added as a receipt.',
  'finance.inv.notNow': 'Not now',
  'finance.inv.step.reading': 'Whombat is reading it',
  'finance.inv.step.pick': 'Does this invoice go with this payment?',
  'finance.inv.step.approve': 'Read. It waits for your approval.',
  'finance.inv.step.booked': 'This invoice is booked already',
  'finance.inv.step.not_invoice': 'This doesn’t look like an invoice',
  'finance.inv.step.problem': 'Whombat couldn’t read this file',
  'finance.inv.step.receipt': 'Added as a receipt',
  'finance.inv.line.reading': 'It shows up in your questions once it’s read.',
  'finance.inv.line.approve': 'Book it in your questions. Then this payment can pay it.',
  'finance.inv.line.booked': 'If it isn’t this payment’s, add another file.',
  'finance.inv.line.not_invoice': 'Try the invoice itself, or a clearer photo.',
  'finance.inv.line.receipt': 'Type it on the web, and it goes with this payment.',
  'finance.inv.already': 'Finance had this already, so nothing was added twice.',
  'finance.inv.fitSupplier': 'It’s from {name}, but the payment went to {party}.',
  'finance.inv.fitAmount': 'Its amount isn’t the {amount} that was paid.',
  'finance.inv.pays': 'Yes, this payment pays it',
  'finance.inv.paid': 'Done. It’s ready to book.',
  'finance.inv.another': 'Add another file',
  'finance.inv.done': 'Done',
  'finance.inv.failed': 'The invoice couldn’t be sent. Try again.',
  'finance.inv.fileWrong': 'Add an e-invoice (XML), a PDF or a photo.',
} as const;

export const FINANCE_INVOICES_NL: Record<keyof typeof FINANCE_INVOICES_EN, MessageValue> = {
  'finance.kind.invoices': 'FACTUREN',

  'finance.ig.count': { one: '{count} factuur', other: '{count} facturen' },
  'finance.ig.line': 'De betalingen staan niet op de bankafschriften van {business}.',
  'finance.ig.ask': { one: 'Hoe heb je hem betaald?', other: 'Hoe heb je ze betaald?' },
  'finance.ig.laterNote':
    'Nog niet betaald: Whombat vraagt het opnieuw zodra er een nieuwer bankafschrift is.',
  'finance.ig.done': { one: '1 factuur beantwoord.', other: '{count} facturen beantwoord.' },
  'finance.ig.laterDone': {
    one: 'Whombat vraagt opnieuw naar 1 factuur zodra er een nieuwer afschrift is.',
    other: 'Whombat vraagt opnieuw naar {count} facturen zodra er een nieuwer afschrift is.',
  },
  'finance.ig.refusedHead': {
    one: 'Deze is intussen veranderd en blijft in Te doen:',
    other: 'Deze {count} zijn intussen veranderd en blijven in Te doen:',
  },

  // *Factuur toevoegen* bij een betaling zonder factuur
  'finance.kind.missingInvoice': 'FACTUUR ONTBREEKT',
  'finance.inv.add': 'Factuur toevoegen',
  'finance.inv.askNew': 'Voeg de factuur voor deze betaling toe.',
  'finance.inv.askOne': 'Is het deze? Of voeg de factuur toe.',
  'finance.inv.askWhich': 'Een van deze kan het zijn. Welke is het?',
  'finance.inv.whichLine': 'Ze lijken op elkaar, dus Whombat kiest niet.',
  'finance.inv.isIt': 'Het is {what}',
  'finance.inv.unnamed': 'Een factuur',
  'finance.inv.camera': 'Foto maken',
  'finance.inv.photos': 'Foto kiezen',
  'finance.inv.files': 'Bestand kiezen',
  'finance.inv.filesLine':
    'Een e-factuur of pdf wordt gelezen als factuur. Een foto wordt toegevoegd als bonnetje.',
  'finance.inv.notNow': 'Nu niet',
  'finance.inv.step.reading': 'Whombat leest hem',
  'finance.inv.step.pick': 'Hoort deze factuur bij deze betaling?',
  'finance.inv.step.approve': 'Gelezen. Hij wacht op je goedkeuring.',
  'finance.inv.step.booked': 'Deze factuur is al geboekt',
  'finance.inv.step.not_invoice': 'Dit lijkt geen factuur',
  'finance.inv.step.problem': 'Whombat kon dit bestand niet lezen',
  'finance.inv.step.receipt': 'Toegevoegd als bonnetje',
  'finance.inv.line.reading': 'Hij komt bij je vragen zodra hij gelezen is.',
  'finance.inv.line.approve': 'Boek hem bij je vragen. Daarna kan deze betaling hem betalen.',
  'finance.inv.line.booked': 'Hoort hij niet bij deze betaling? Voeg dan een ander bestand toe.',
  'finance.inv.line.not_invoice': 'Probeer de factuur zelf, of een duidelijkere foto.',
  'finance.inv.line.receipt': 'Vul hem in op het web, dan hoort hij bij deze betaling.',
  'finance.inv.already': 'Finance had dit al, dus er is niets dubbel toegevoegd.',
  'finance.inv.fitSupplier': 'Hij is van {name}, maar de betaling ging naar {party}.',
  'finance.inv.fitAmount': 'Het bedrag is niet de {amount} die betaald is.',
  'finance.inv.pays': 'Ja, deze betaling betaalt hem',
  'finance.inv.paid': 'Klaar. Hij staat klaar om te boeken.',
  'finance.inv.another': 'Een ander bestand toevoegen',
  'finance.inv.done': 'Klaar',
  'finance.inv.failed': 'De factuur kon niet worden verstuurd. Probeer het opnieuw.',
  'finance.inv.fileWrong': 'Voeg een e-factuur (xml), een pdf of een foto toe.',
};
