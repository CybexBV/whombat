/**
 * The order the phone asks Finance's questions in, one at a time: what is ready to book first (one press each, or all
 * at once), then the cards that settle the most at once (a supplier with 24 invoices, 23 documents for one person),
 * then the rest, oldest first. One small function, so the phone can take To do's own order for going through it one
 * at a time when the apps share one. Pure.
 */

/** What the order needs of a card. */
export interface OrderedQuestion {
  key: string;
  /** `ready`: booked in one press; `card`: one answer settles several; `rest`: everything else. */
  stage: 'ready' | 'card' | 'rest';
  /** How many things one answer settles. */
  clears: number;
  /** The day it is about (`YYYY-MM-DD`); null when it has none. */
  date: string | null;
}

const STAGES = { ready: 0, card: 1, rest: 2 } as const;

/**
 * Ready first, in To do's order; then the cards that settle the most; then the rest, oldest first (a card without a
 * day after those with one). Ties keep the order they came in, so a list read again doesn't shuffle.
 */
export function orderFinanceQuestions<T extends OrderedQuestion>(cards: readonly T[]): T[] {
  return cards
    .map((card, index) => ({ card, index }))
    .sort((a, b) => {
      const stage = STAGES[a.card.stage] - STAGES[b.card.stage];
      if (stage !== 0) return stage;
      if (a.card.stage === 'card') {
        const clears = b.card.clears - a.card.clears;
        if (clears !== 0) return clears;
      }
      if (a.card.stage === 'rest') {
        const ad = a.card.date;
        const bd = b.card.date;
        if (ad !== bd) {
          if (ad === null) return 1;
          if (bd === null) return -1;
          return ad < bd ? -1 : 1;
        }
      }
      return a.index - b.index;
    })
    .map(({ card }) => card);
}
