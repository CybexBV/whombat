/**
 * A supplier's invoices the bank's statements show no payment of, asked once for all of them (English source): the card
 * on To do and its folded section. The answers keep the names an invoice's own question gives them. Kept in its own
 * file so `en-finance.ts` stays under the line cap.
 */
export const EN_FINANCE_INVOICE_GROUPS = {
  'fin.ig.title': {
    one: '{name} · 1 invoice · {total} · {months}',
    other: '{name} · {n} invoices · {total} · {months}',
  },
  'fin.ig.titleNoDays': { one: '{name} · 1 invoice · {total}', other: '{name} · {n} invoices · {total}' },
  'fin.ig.line': 'Their payments aren’t in {business}’s bank statements. How did you pay them?',
  'fin.ig.lineNoName': 'Their payments aren’t in the business’s bank statements. How did you pay them?',
  'fin.ig.laterNote': 'Not paid yet: Whombat asks again once a newer bank statement is in.',
  'fin.ig.showAll': { one: 'Show 1 invoice', other: 'Show all {n}' },
  'fin.ig.noneTicked': 'Tick at least one invoice.',
  'fin.ig.done': { one: '1 invoice answered.', other: '{n} invoices answered.' },
  'fin.ig.laterDone': {
    one: 'Whombat asks about 1 invoice again once a newer statement is in.',
    other: 'Whombat asks about {n} invoices again once a newer statement is in.',
  },
  'fin.ig.refused': {
    one: 'Not answered because it changed: {names}. It stays in To do.',
    other: 'Not answered because they changed: {names}. They stay in To do.',
  },
  'fin.calm.invoiceGroups.title': 'How were these invoices paid?',
} as const;
