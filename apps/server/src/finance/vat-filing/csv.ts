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
        null,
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
            ? `Changed by more than €1,000: file a correction (suppletie) by ${item.deadline ?? ''}.`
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
        `Invoice date ${item.issueDate}, arrived ${item.arrivedOn}: decide which return its VAT belongs in.`,
      ];
  }
}
