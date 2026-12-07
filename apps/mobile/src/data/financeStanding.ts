/**
 * Where a booked receipt or invoice stands, as the phone's card for its question says it: the same sentence its page on
 * the web says first (`@whombat/client/finance/standing`), with the phone's own money and day formats.
 */
import { askStanding, standingLine } from '@whombat/client/finance/standing';
import type { FinanceItemAsk } from '@whombat/core';
import { financeDayMonth, financeMoney } from './financeFormat';

/** “Booked in Voorbeeld B.V.. One thing isn’t clear: how it was paid. …”, for the question how it was paid. */
export function askSentence(ask: FinanceItemAsk, business: string, locale?: string | null): string {
  return standingLine(askStanding(ask, business), {
    locale,
    money: (minor, currency) => financeMoney(minor, currency, locale),
    day: (date) => financeDayMonth(date, locale),
  });
}
