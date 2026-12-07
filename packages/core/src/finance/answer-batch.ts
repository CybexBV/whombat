/**
 * Many of To do's answers at once (docs/architecture/finance.md, “The assistant”): the assistant saves the answers the
 * owner gave it in their Chat for many waiting items in one call. These are the pure rules the box and its tests share:
 * which item an answer is about, so one item is never answered twice in a call. Pure.
 */

/** The most answers one call saves. */
export const FINANCE_ANSWERS_MAX = 200;

/** The kinds of answer the assistant may save, each the owner's own answer on To do. */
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
