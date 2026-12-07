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
};
