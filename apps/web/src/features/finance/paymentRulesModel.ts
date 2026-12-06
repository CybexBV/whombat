/**
 * Words and choices for payment groups, the owner's rules and a waiting payment's hints (Whombat finance.md, “Payment
 * groups and rules”). Pure: To do's group card, the row hints, the Bank tab and Settings → Finance read them.
 */
import type {
  FinanceBankAnswerBody,
  FinanceBankLine,
  FinancePaymentGroup,
  FinancePaymentHint,
  FinanceSameWayAnswer,
} from '@whombat/core';
import { readCardShop } from '@whombat/core/finance';
import { type NamedAccount, plainAccountName } from './accountNames';
import type { FinanceFormat } from './format';

type Words = (key: string, values?: Record<string, string | number>) => string;

/** An account as the owner's screens name it (`useAccountLabel`). */
type AccountLabel = (account: NamedAccount) => string;

/** What the words need: the catalog and the page's dates and amounts. */
export interface PaymentWords {
  t: Words;
  tp: (key: string, count: number, values?: Record<string, string | number>) => string;
  dayShort: (date: string) => string;
  monthShort: (month: string) => string;
  money: (cents: number, currency?: string | null) => string;
  /** A category as the owner's screens name it, with *Show account numbers*; its plain name when left out. */
  accountName?: AccountLabel | undefined;
}

/** The words the payment helpers need, from the page's format and the screen's account names (`useAccountLabel`). */
export function paymentWords(fmt: FinanceFormat, accountName?: AccountLabel): PaymentWords {
  return {
    t: (key, values) => fmt.t(key as never, values),
    tp: (key, count, values) => fmt.tp(key as never, count, values),
    dayShort: fmt.dayShort,
    monthShort: fmt.monthShort,
    money: fmt.money,
    ...(accountName ? { accountName } : {}),
  };
}

/**
 * An answer by its plain name: a cost by its category as every owner screen names it (“Phone and internet”, never the
 * chart's own “Telefoon en internet”; `label` follows *Show account numbers*), else the answer's own words.
 */
export function answerName(
  answer: FinanceSameWayAnswer,
  accountName: string | null,
  t: Words,
  label?: AccountLabel,
): string {
  switch (answer.answer) {
    case 'receipt_lost':
    case 'no_receipt_kind': {
      if (accountName === null) return t(`fin.ans.${answer.answer}`);
      const account = { code: answer.accountCode, name: accountName };
      return label ? label(account) : plainAccountName(account, t);
    }
    case 'payroll':
      return t(`fin.ans.payroll.${answer.part}`);
    default:
      return t(`fin.ans.${answer.answer}`);
  }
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

/** A card payment's shop, place and moment: “Voorbeeld Print, Utrecht · card · 4 Nov 10:42”; null for other words. */
export function cardShopWords(
  description: string | null | undefined,
  w: Pick<PaymentWords, 't' | 'dayShort'>,
) {
  const card = readCardShop(description);
  if (!card) return null;
  return w.t('fin.pr.card', {
    shop: card.place ? `${card.shop}, ${card.place}` : card.shop,
    day: w.dayShort(card.day),
    time: card.time,
  });
}

/**
 * A card payment under its shop's name (a group's title, the Bank tab's name), after its booking day: “card · 10:42”,
 * with the card's own day when the bank booked it later (“card · 3 Nov 18:20”); null for other words.
 */
export function cardMomentWords(
  description: string | null | undefined,
  bookedOn: string,
  w: Pick<PaymentWords, 't' | 'dayShort'>,
) {
  const card = readCardShop(description);
  if (!card) return null;
  const when = card.day === bookedOn ? card.time : `${w.dayShort(card.day)} ${card.time}`;
  return w.t('fin.pr.cardMoment', { when });
}

/**
 * What Whombat knows of a waiting payment, in the words its row shows: why the party's rule left it to the owner (or
 * else the party's last answer), and the invoice it probably pays, asking for it once two weeks have gone by.
 */
export function paymentHintWords(
  hint: FinancePaymentHint | null | undefined,
  today: string,
  w: Pick<PaymentWords, 't' | 'accountName'>,
): string[] {
  if (!hint) return [];
  const out: string[] = [];
  if (hint.rule) {
    out.push(
      w.t(`fin.pr.ruleWaits.${hint.rule.waits}`, {
        answer: answerName(hint.rule.answer, hint.rule.accountName, w.t, w.accountName),
      }),
    );
  } else if (hint.last) {
    out.push(
      w.t('fin.pr.last', {
        answer: answerName(hint.last.answer, hint.last.accountName, w.t, w.accountName),
      }),
    );
  }
  if (hint.invoice) out.push(invoiceWords(hint.invoice, today, w));
  return out;
}

/** “Probably a {party} invoice” while it waits, “No invoice from {party} for this payment yet” once it asks. */
export function invoiceWords(
  invoice: NonNullable<FinancePaymentHint['invoice']>,
  today: string,
  w: Pick<PaymentWords, 't'>,
): string {
  return w.t(invoiceAsks(invoice, today) ? 'fin.pr.noInvoiceYet' : 'fin.pr.probablyInvoice', {
    name: invoice.name,
  });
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

/** The answer a group offers first: its party's rule's, else the party's last. */
export function groupSuggestion(
  hint: FinancePaymentHint,
): { answer: FinanceSameWayAnswer; accountName: string | null } | null {
  if (hint.rule) return { answer: hint.rule.answer, accountName: hint.rule.accountName };
  if (hint.last) return { answer: hint.last.answer, accountName: hint.last.accountName };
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

/** The months a group's payments span: `Nov`, `Jan–Nov`, or `Nov 2025–Feb 2026` across a year. */
export function groupMonths(from: string, to: string, w: Pick<PaymentWords, 'monthShort'>): string {
  const a = from.slice(0, 7);
  const b = to.slice(0, 7);
  if (a === b) return w.monthShort(a);
  if (a.slice(0, 4) === b.slice(0, 4)) return `${w.monthShort(a)}–${w.monthShort(b)}`;
  return `${w.monthShort(a)} ${a.slice(0, 4)}–${w.monthShort(b)} ${b.slice(0, 4)}`;
}

/**
 * The party a group names: a card payment's shop and place in plain capitals (“Voorbeeld Print, Utrecht”), else the name
 * the box gave; null when it gave none.
 */
export function groupName(group: Pick<FinancePaymentGroup, 'name' | 'line'>): string | null {
  return cardShopName(group.line) ?? group.name;
}

/** A group's title: “KPN · 14 payments · €840 · Jan–Nov”. */
export function groupTitle(group: FinancePaymentGroup, w: PaymentWords): string {
  const values = {
    total: w.money(Math.abs(group.total), group.currency),
    months: groupMonths(group.from, group.to, w),
  };
  const name = groupName(group);
  return name
    ? w.tp('fin.pr.group', group.waiting, { ...values, name })
    : w.tp('fin.pr.groupNoName', group.waiting, values);
}

/**
 * What a group's answer sends: the newest payment kept ticked (answered first, its answer read from it) and the others
 * kept ticked; null when none is.
 */
export function groupAnswerTarget(
  group: FinancePaymentGroup,
  leftOut: ReadonlySet<string>,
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
 * What a waiting payment's row adds to its line on a box that knows its party (one sending `paymentHint`): the card's
 * shop and moment, then the hints. Nothing on an older box, whose rows stay as they were.
 */
export function paymentRowWords(
  line: Pick<FinanceBankLine, 'description'>,
  hint: FinancePaymentHint | undefined,
  today: string,
  w: Pick<PaymentWords, 't' | 'dayShort' | 'accountName'>,
): string[] {
  if (!hint) return [];
  const card = cardShopWords(line.description, w);
  return [...(card ? [card] : []), ...paymentHintWords(hint, today, w)];
}

/** The browser's day, `YYYY-MM-DD`. */
export function localDay(now = new Date()): string {
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${now.getFullYear()}-${m}-${d}`;
}

/** The party's name a rule or a group names, or the plain “this party”. */
export function partyName(name: string | null | undefined, t: Words): string {
  return name?.trim() ? name : t('fin.pr.unknownParty');
}
