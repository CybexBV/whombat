/**
 * The VAT items of the list for the accountant as CSV rows, in the columns of `formatAccountantCsv` (section, date,
 * entry, account, period, debit, credit, amount, reference, description, note).
 */
import type { AccountantReportItem } from '@whombat/core';

type VatItem = Extract<
  AccountantReportItem,
  { kind: 'vat_opening_balance' | 'vat_settlement_difference' | 'vat_correction' | 'vat_late_document' }
>;
type Cell = string | number | null;

export function vatAccountantCsvRow(item: VatItem, money: (n: number | null) => string | null): Cell[] {
  switch (item.kind) {
    case 'vat_opening_balance':
      return [
        'vat opening balance',
        item.asOf,
        null,
        item.accountCodes.join(', '),
        null,
        null,
        null,
        money(item.balance),
        null,
        item.accounts.map((a) => `${a.accountCode} ${money(a.balance)}`).join(', '),
        'On the VAT accounts from before the first return filed in Whombat: settle it with the return it belongs to.',
      ];
    case 'vat_settlement_difference':
      return [
        'vat settlement difference',
        item.entryDate,
        item.entryNumber,
        item.accountCode,
        item.period,
        money(item.difference > 0 ? item.difference : 0),
        money(item.difference < 0 ? -item.difference : 0),
        null,
        null,
        `Filed ${item.filedOn}`,
        'The return as filed differs from the books (boxes typed in, another 5g): on suspense for you.',
      ];
    case 'vat_correction':
      return [
        'vat correction',
        item.foundOn,
        null,
        null,
        item.period,
        null,
        null,
        money(item.difference),
        null,
        `Filed ${item.filedOn}`,
        item.rule === 'next_return'
          ? 'Changed by €1,000 or less since it was filed: correct it in the next return.'
          : item.rule === 'suppletie'
            ? `Changed by more than €1,000: file a correction (suppletie)${item.deadline ? ` by ${item.deadline}` : ' within eight weeks of finding it'}.${item.difference > 0 ? ' Pay once the tax office sends its additional assessment.' : ''}`
            : 'More than five years ago: it can no longer be corrected.',
      ];
    case 'vat_late_document':
      return [
        'late purchase document',
        item.arrivedOn,
        null,
        null,
        item.period,
        null,
        null,
        null,
        item.invoiceNumber,
        item.counterpartyName,
        item.asked
          ? `Invoice date ${item.issueDate}, stored ${item.arrivedOn}: the day it arrived isn't given yet.`
          : `Invoice date ${item.issueDate}, arrived ${item.arrivedOn}, booked ${item.entryDate ?? 'not yet'}: check which return its VAT belongs in.`,
      ];
  }
}
