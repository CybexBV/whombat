/**
 * A party's waiting payments and what Whombat knows of them (Whombat docs/architecture/finance.md, “Payment groups and
 * rules”), as the web and the phone both read them. Pure, words left to each app:
 *
 * - `paymentGroupsShown`: which of To do's `paymentGroups` show, as To do shows them only beside everything or one
 *   business.
 * - `groupSuggestion`, `oneTapBody`, `groupOneTap`: the answer a group (or a payment) offers first, whether one press
 *   gives it, and what that press sends for the payments still ticked.
 * - `groupAnswerTarget`: the newest payment still ticked, answered first, and the others.
 * - `suggestedFirst`: an answer list with the party's last (or its rule's) answer first.
 * - `answerName`, `answerKey`: an answer by its plain name, a cost by its category.
 * - `cardShopName`, `groupName`, `groupMonths`: a card payment's shop, a group's party, the months it spans.
 * - `invoiceAsks`, `rememberOffered`: whether the two weeks for an invoice are over; whether an answer can be kept as
 *   the owner's rule.
 */
import type {
  FinanceBankAnswerBody,
  FinanceBankAnswerGroupBody,
  FinanceBankLine,
  FinancePaymentGroup,
  FinancePaymentHint,
  FinanceSameWayAnswer,
} from '@whombat/core';
import { readCardShop, ruleAnswerAllowed } from '@whombat/core/finance';

/**
 * Which of To do's payment groups show: only beside everything or one business, as the box sends them only there; never
 * beside a question's, a subset's or a return's filter, where each payment keeps its own row.
 */
export function paymentGroupsShown(
  first: readonly { paymentGroups?: FinancePaymentGroup[] | undefined }[],
  search: { reason?: unknown; only?: unknown; needs?: unknown },
  on: boolean,
): FinancePaymentGroup[] {
  if (!on || search.reason || search.only || search.needs) return [];
  return first.find((p) => p.paymentGroups)?.paymentGroups ?? [];
}

/** The catalog key's end for an answer's plain name: each app keeps its own words under its own prefix. */
export type AnswerKey =
  | Exclude<FinanceSameWayAnswer['answer'], 'payroll'>
  | `payroll.${Extract<FinanceSameWayAnswer, { answer: 'payroll' }>['part']}`;

/** An answer's catalog key end (`own_transfer`, `payroll.net_salary`). */
export function answerKey(answer: FinanceSameWayAnswer): AnswerKey {
  return answer.answer === 'payroll' ? `payroll.${answer.part}` : answer.answer;
}

/** An answer by its plain name: a cost by its category (“Phone and internet”), else the answer's own words. */
export function answerName(
  answer: FinanceSameWayAnswer,
  accountName: string | null,
  word: (key: AnswerKey) => string,
): string {
  if ((answer.answer === 'receipt_lost' || answer.answer === 'no_receipt_kind') && accountName)
    return accountName;
  return word(answerKey(answer));
}

/**
 * The shop a payment was made at with a card, and its place, in plain capitals (“Voorbeeld Print, Utrecht”); null when
 * the bank named the other party itself or the words aren't a card payment's.
 */
export function cardShopName(line: { counterpartyName?: string | null; description: string | null }) {
  const card = line.counterpartyName?.trim() ? null : readCardShop(line.description);
  if (!card) return null;
  return card.place ? `${card.shop}, ${card.place}` : card.shop;
}

/**
 * The party a group names: a card payment's shop and place in plain capitals (“Voorbeeld Print, Utrecht”), else the name
 * the box gave; null when it gave none.
 */
export function groupName(group: Pick<FinancePaymentGroup, 'name' | 'line'>): string | null {
  return cardShopName(group.line) ?? group.name;
}

/** The months a group's payments span: `Nov`, `Jan–Nov`, or `Nov 2025–Feb 2026` across a year. */
export function groupMonths(from: string, to: string, w: { monthShort: (month: string) => string }): string {
  const a = from.slice(0, 7);
  const b = to.slice(0, 7);
  if (a === b) return w.monthShort(a);
  if (a.slice(0, 4) === b.slice(0, 4)) return `${w.monthShort(a)}–${w.monthShort(b)}`;
  return `${w.monthShort(a)} ${a.slice(0, 4)}–${w.monthShort(b)} ${b.slice(0, 4)}`;
}

/** Whether the two weeks a payment waits for its invoice are over. */
export function invoiceAsks(invoice: NonNullable<FinancePaymentHint['invoice']>, today: string): boolean {
  return invoice.asksOn <= today;
}

/**
 * The answer a group or a row can give in one press, as the body the box takes: only answers with nothing more to pick
 * (no period, no year, no confirmation). Null for the others, which open the answer menu.
 */
export function oneTapBody(answer: FinanceSameWayAnswer): FinanceBankAnswerBody | null {
  switch (answer.answer) {
    case 'own_transfer':
    case 'money_to_you':
    case 'money_from_you':
    case 'for_accountant':
    case 'decide_later':
      return { answer: answer.answer, expectedDraft: null };
    case 'receipt_lost':
    case 'no_receipt_kind':
      return { answer: answer.answer, accountCode: answer.accountCode, expectedDraft: null };
    default:
      return null;
  }
}

/** What a payment or group offers first: the party's rule's answer, else the party's last. */
export interface PaymentSuggestion {
  answer: FinanceSameWayAnswer;
  accountName: string | null;
  /** Whose answer it is: the owner's rule (that left this one to them), or the party's last payment's. */
  from: 'rule' | 'last';
}

/** The answer a group offers first: its party's rule's, else the party's last. */
export function groupSuggestion(hint: FinancePaymentHint): PaymentSuggestion | null {
  if (hint.rule) return { answer: hint.rule.answer, accountName: hint.rule.accountName, from: 'rule' };
  if (hint.last) return { answer: hint.last.answer, accountName: hint.last.accountName, from: 'last' };
  return null;
}

/**
 * The answer menu's choices with the one the party's rule or last payment had first (the same answer, whatever its
 * period or category); the others keep the box's order.
 */
export function suggestedFirst<C extends { answer: string }>(
  choices: readonly C[],
  suggested: { answer: string } | null,
): C[] {
  if (!suggested) return [...choices];
  const at = choices.findIndex((c) => c.answer === suggested.answer);
  if (at <= 0) return [...choices];
  return [choices[at] as C, ...choices.slice(0, at), ...choices.slice(at + 1)];
}

/**
 * What a group's answer sends: the newest payment kept ticked (answered first, its answer read from it) and the others
 * kept ticked; null when none is.
 */
export function groupAnswerTarget(
  group: FinancePaymentGroup,
  leftOut: ReadonlySet<string> = new Set(),
): { line: FinanceBankLine; bankLineIds: string[] } | null {
  const ticked = group.lines.filter((l) => !leftOut.has(l.id));
  const newest = ticked[ticked.length - 1];
  if (!newest) return null;
  // The group carries the newest payment in full; another one takes its own day, amount and words over it.
  const line =
    newest.id === group.line.id
      ? group.line
      : {
          ...group.line,
          id: newest.id,
          bookingDate: newest.bookingDate,
          amount: newest.amount,
          description: newest.description,
        };
  return { line, bankLineIds: ticked.map((l) => l.id) };
}

/**
 * Whether an answer can be kept as the owner's rule (“Also for new payments from {party}”): every one-press answer but
 * *Decide later*, which puts the question off rather than answering it. The money-in answers never are one press.
 */
export function rememberOffered(answer: FinanceSameWayAnswer): boolean {
  return ruleAnswerAllowed(answer);
}

/** A group's one-press answer: the party's last (or rule's) answer and what pressing it sends. */
export interface GroupOneTap {
  suggestion: PaymentSuggestion;
  /** The payment in the path (the newest still ticked), answered first. */
  bankLineId: string;
  body: FinanceBankAnswerGroupBody;
  /** Whether “Also for new payments from {party}” can go with it. */
  remember: boolean;
}

/**
 * What the group's one-press answer sends (`finance.bankAnswerGroup`) for the payments still ticked, with `remember` when
 * the owner ticked “Also for new payments from {party}”; null when the party has no answer that needs nothing more, or
 * no payment is ticked.
 */
export function groupOneTap(
  group: FinancePaymentGroup,
  leftOut: ReadonlySet<string> = new Set(),
  remember = false,
): GroupOneTap | null {
  const suggestion = groupSuggestion(group.hint);
  const body = suggestion ? oneTapBody(suggestion.answer) : null;
  const target = groupAnswerTarget(group, leftOut);
  if (!suggestion || !body || !target) return null;
  const canRemember = rememberOffered(suggestion.answer);
  return {
    suggestion,
    bankLineId: target.line.id,
    body: {
      body,
      bankLineIds: target.bankLineIds,
      ...(remember && canRemember ? { remember: true } : {}),
    },
    remember: canRemember,
  };
}
