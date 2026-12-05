/**
 * Who a purchase may be from when its text doesn't say (docs/architecture/finance.md, “Who it is from”): the words the
 * To do row and the document's page say about the box's suggestion, from its bank payment or its mail. Pure.
 */
import type { FinanceSupplierHint } from '@whombat/core';

export interface SupplierHintWords {
  t: (key: string, values?: Record<string, string | number>) => string;
  money: (cents: number, currency?: string | null) => string;
  dayShort: (date: string) => string;
}

/** “The supplier’s name isn’t in its text.” and what the suggestion rests on: the bank's payment, or the mail's sender. */
export function supplierHintLine(hint: FinanceSupplierHint, w: SupplierHintWords): string {
  const pay = hint.payment;
  const rests = pay
    ? w.t('fin.who.paid', {
        amount: w.money(Math.abs(pay.amount), pay.currency),
        name: hint.name,
        day: w.dayShort(pay.day),
      })
    : hint.domain
      ? w.t('fin.who.mail', { domain: hint.domain })
      : null;
  return [w.t('fin.who.notInText'), rests].filter(Boolean).join(' ');
}
