/**
 * Many of To do's answers on one card (docs/architecture/finance.md, “The assistant”): the assistant proposes answers for
 * many waiting items at once and the owner approves them on one card. These are the pure rules the box and its tests
 * share: which item an answer is about (so one item is never answered twice on a card), and how the card's lines are
 * grouped by answer with counts and amounts (“14 payments to KPN → Phone and internet · €840,00”). Pure.
 */

/** The most answers one card carries: more make a card nobody reads through. */
export const FINANCE_ANSWERS_MAX = 200;

/** The kinds of answer one card may carry, each the owner's own answer on To do. */
export const FINANCE_ANSWER_KINDS = [
  'payment',
  'supplier',
  'business',
  'business_group',
  'receipt',
  'setup_later',
] as const;
export type FinanceAnswerKind = (typeof FINANCE_ANSWER_KINDS)[number];

/** What an answer is about, as far as telling two answers to the same item apart goes. */
export type FinanceAnswerSubject =
  | { kind: 'payment'; bankLineId: string }
  | { kind: 'supplier'; administrationId: string; counterpartyId: string }
  | { kind: 'business'; dossierId: string }
  | { kind: 'business_group'; by: string; key: string }
  | { kind: 'receipt'; dossierId: string }
  | { kind: 'setup_later'; administrationId: string; key: string };

/** One string per item: two answers with the same one answer the same item. */
export function answerSubjectKey(subject: FinanceAnswerSubject): string {
  switch (subject.kind) {
    case 'payment':
      return `payment:${subject.bankLineId}`;
    case 'supplier':
      return `supplier:${subject.administrationId}:${subject.counterpartyId}`;
    case 'business':
      // A document answered alone and by its receipt question are different questions; alone, it is its business.
      return `business:${subject.dossierId}`;
    case 'business_group':
      return `group:${subject.by}:${subject.key}`;
    case 'receipt':
      return `receipt:${subject.dossierId}`;
    case 'setup_later':
      return `setup:${subject.administrationId}:${subject.key}`;
  }
}

/** The positions (0-based) of the answers that name an item an earlier answer named already. */
export function repeatedSubjects(subjects: readonly FinanceAnswerSubject[]): number[] {
  const seen = new Set<string>();
  const repeated: number[] = [];
  subjects.forEach((subject, at) => {
    const key = answerSubjectKey(subject);
    if (seen.has(key)) repeated.push(at);
    else seen.add(key);
  });
  return repeated;
}

/** One line of a card as it is grouped: which group it falls in, and what it counts and adds up there. */
export interface AnswerLine {
  /** Lines with the same group are one group on the card (the answer and, for payments, the party). */
  group: string;
  /** How many items the line stands for (a “Which business?” group answers all its documents): 1 when left out. */
  count?: number;
  /** The amount the line adds to its group's total, in `currency`; null when it has none. */
  amount: number | null;
  currency: string | null;
}

/** A group of a card's lines: how many items, and their total when they share one currency. */
export interface AnswerGroup {
  group: string;
  /** The positions of its lines, in the order they came. */
  lines: number[];
  count: number;
  /** The sum of its amounts, when every line has one in the same currency; null otherwise. */
  total: number | null;
  currency: string | null;
}

/**
 * A card's lines grouped by answer, in the order each group first came, so the card can say “14 payments to KPN →
 * Phone and internet · €840,00” above the list of every item. A total is only given when every line of the group has
 * an amount in the same currency: a total over two currencies, or over lines of which some have none, would say
 * something that isn't so.
 */
export function groupAnswerLines(lines: readonly AnswerLine[]): AnswerGroup[] {
  const groups = new Map<string, AnswerGroup & { mixed: boolean }>();
  lines.forEach((line, at) => {
    const count = line.count ?? 1;
    const found = groups.get(line.group);
    if (!found) {
      groups.set(line.group, {
        group: line.group,
        lines: [at],
        count,
        total: line.amount,
        currency: line.amount === null ? null : line.currency,
        mixed: line.amount === null,
      });
      return;
    }
    found.lines.push(at);
    found.count += count;
    if (found.mixed) return;
    if (line.amount === null || line.currency !== found.currency) {
      found.mixed = true;
      found.total = null;
      found.currency = null;
      return;
    }
    found.total = (found.total ?? 0) + line.amount;
  });
  return [...groups.values()].map(({ mixed: _, ...group }) => group);
}
