/**
 * The order the phone asks Finance's questions in, one at a time: To do's own walk order, the web's (`reviewOrder` in
 * `@whombat/client/finance/review`). What is ready first, then the cards that clear the most rows (a supplier, a
 * group, a business's receipts, a party's payments), then what each business's next VAT return needs, then the rest, questions before
 * what needs a look, oldest first. Where the phone differs: a card it can't answer in place (it opens the web) comes
 * after every card it can, in the same order among themselves. Pure.
 */
import { type ReviewEntry, reviewOrder } from '@whombat/client/finance/review';
import type { FinanceTodoVatLine } from '@whombat/core';

/** What the order needs of a card. */
export interface OrderedQuestion {
  key: string;
  /** Where it stands in To do's walk. */
  review: Omit<ReviewEntry, 'key'>;
  /** Whether the phone answers it in place. */
  native: boolean;
}

export function orderFinanceQuestions<T extends OrderedQuestion>(
  cards: readonly T[],
  vatLines: readonly Pick<FinanceTodoVatLine, 'administrationId' | 'period' | 'due'>[] = [],
): T[] {
  const byKey = new Map(cards.map((card) => [card.key, card] as const));
  const walk = reviewOrder(
    cards.map((card) => ({ key: card.key, ...card.review })),
    vatLines,
  ).flatMap((entry) => byKey.get(entry.key) ?? []);
  return [...walk.filter((card) => card.native), ...walk.filter((card) => !card.native)];
}
