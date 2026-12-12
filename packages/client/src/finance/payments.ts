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
 * - `invoiceFit`, `likelyInvoices`, `invoiceUploadStep`: *Add the invoice* on a payment: how a document fits it, which
 *   documents already in Finance could be its invoice, and where an invoice added for it stands.
 */
import type {
  BankPayItemChoice,
  DossierStatus,
  FinanceBankAnswerBody,
  FinanceBankAnswerGroupBody,
  FinanceBankLine,
  FinancePaymentGroup,
  FinancePaymentHint,
  FinanceSameWayAnswer,
} from '@whombat/core';
import {
  counterpartyNamesMatch,
  normalizeInvoiceNumber,
  readCardShop,
  ruleAnswerAllowed,
} from '@whombat/core/finance';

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

/**
 * The payment a missing invoice is asked for, kept as the clues *Add the invoice* checks a document against: its amount
 * (signed, minor units) and currency, who the bank names, its words, and the supplier Whombat expects the invoice from.
 */
export interface PaymentClues {
  amount: number;
  currency: string;
  counterpartyName: string | null;
  description: string | null;
  /** The supplier the payment's invoice probably comes from (`paymentHint.invoice.name`). */
  expectedName?: string | null | undefined;
}

/** One clue against the payment: the same, different, or not known on one side. */
export type ClueFit = 'same' | 'differs' | 'unknown';

/** What a document says that can be checked against a payment. */
export interface InvoiceFacts {
  counterpartyName: string | null;
  invoiceNumber: string | null;
  paymentReference?: string | null | undefined;
  /** What it asks to be paid, minor units (either sign); null when not read. */
  amount: number | null;
  /** Null when it is the payment's own (a choice's amounts are in the business's currency). */
  currency?: string | null | undefined;
}

/**
 * How a document fits a payment: its supplier (the bank's name or the expected supplier's), its reference (an invoice
 * number or payment reference the payment's words carry; a reference the bank leaves out is never a difference) and its
 * amount.
 */
export function invoiceFit(
  doc: InvoiceFacts,
  payment: PaymentClues,
): { supplier: ClueFit; reference: ClueFit; amount: ClueFit } {
  const names = [payment.counterpartyName, payment.expectedName].filter((n): n is string => !!n?.trim());
  const supplier: ClueFit =
    !doc.counterpartyName || names.length === 0
      ? 'unknown'
      : names.some((n) => counterpartyNamesMatch(doc.counterpartyName, n))
        ? 'same'
        : 'differs';
  const words = normalizeInvoiceNumber(payment.description);
  const refs = [doc.invoiceNumber, doc.paymentReference]
    .map((r) => normalizeInvoiceNumber(r))
    // A reference of three characters or fewer is found in too many payments' words to say anything.
    .filter((r): r is string => !!r && r.length >= 4 && /\d/.test(r));
  const reference: ClueFit = words && refs.some((r) => words.includes(r)) ? 'same' : 'unknown';
  const amount: ClueFit =
    doc.amount === null || (doc.currency && doc.currency !== payment.currency)
      ? 'unknown'
      : Math.abs(doc.amount) === Math.abs(payment.amount)
        ? 'same'
        : 'differs';
  return { supplier, reference, amount };
}

/**
 * The documents already in Finance that could be a payment's invoice, likeliest first: one whose reference the payment
 * carries, or one of its amount from its supplier (or a supplier nobody named). One taken by another draft is left out.
 * `ask`: more than one could be it, so the owner chooses; one is never chosen for them.
 */
export function likelyInvoices(
  choices: readonly BankPayItemChoice[],
  payment: PaymentClues,
): { likely: BankPayItemChoice[]; ask: boolean } {
  const scored = choices
    .filter((c) => c.takenByDraft === null)
    .map((choice, at) => {
      const fit = invoiceFit(
        {
          counterpartyName: choice.counterpartyName,
          invoiceNumber: choice.invoiceNumber,
          amount: choice.open,
        },
        payment,
      );
      const likely = fit.reference === 'same' || (fit.amount === 'same' && fit.supplier !== 'differs');
      const rank = (fit.reference === 'same' ? 0 : 2) + (fit.supplier === 'same' ? 0 : 1);
      return { choice, likely, rank, at };
    })
    .filter((s) => s.likely)
    .sort((a, b) => a.rank - b.rank || a.at - b.at);
  const likely = scored.map((s) => s.choice);
  return { likely, ask: likely.length > 1 };
}

/**
 * Where an invoice added for a payment stands, from what the box says of it:
 *
 * - `sending`: still going up; `reading`: Whombat reads it;
 * - `pick`: booked, and the payment can pay it: the owner says so (`choice`), Whombat never pairs it for them here;
 * - `approve`: read, and its booking waits for the owner's approval (or a question of its own); for a copy of an
 *   invoice Finance had, that invoice's;
 * - `booked`: booked, and not open for this payment (paired already, or another amount);
 * - `not_invoice`: it doesn't read as an invoice; `problem`: it couldn't be read.
 *
 * `already`: the box had this file, or the invoice in it, before (nothing new was added).
 */
export type InvoiceUploadStep =
  | { step: 'sending' | 'reading' | 'approve' | 'booked' | 'not_invoice' | 'problem'; already: boolean }
  | { step: 'pick'; already: boolean; choice: BankPayItemChoice };

export function invoiceUploadStep(input: {
  /** Null while the file goes up. */
  sent: { duplicate: boolean } | null;
  dossier: { id: string; status: DossierStatus; duplicateOf: string | null } | null;
  /** What the payment can pay, as read now. */
  choices: readonly BankPayItemChoice[] | null;
}): InvoiceUploadStep {
  const { sent, dossier } = input;
  const already = !!sent?.duplicate || !!dossier?.duplicateOf || dossier?.status === 'duplicate';
  if (!sent) return { step: 'sending', already: false };
  if (!dossier) return { step: 'reading', already };
  // The invoice Finance had already: its own dossier is the one that can be paid.
  const own = dossier.duplicateOf ?? dossier.id;
  const choice = input.choices?.find((c) => c.dossierId === own && c.takenByDraft === null);
  if (choice) return { step: 'pick', already, choice };
  switch (dossier.status) {
    case 'new':
      return { step: 'reading', already };
    case 'booked':
      return { step: 'booked', already };
    case 'not_invoice':
      return { step: 'not_invoice', already };
    case 'error':
      return { step: 'problem', already };
    default:
      return { step: 'approve', already };
  }
}
