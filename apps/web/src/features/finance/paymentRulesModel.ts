/**
 * Words for payment groups, the owner's rules and a waiting payment's hints (Whombat finance.md, “Payment groups and
 * rules”). Pure: To do's group card, the row hints, the Bank tab and Settings → Finance read them. The choices the
 * phone makes the same way (the one-press answer, the menu's order, a group's party and months) are in
 * `@whombat/client/finance/payments`.
 */
import {
  groupMonths,
  groupName,
  invoiceAsks,
  answerName as sharedAnswerName,
} from '@whombat/client/finance/payments';
import type {
  FinanceBankLine,
  FinancePaymentGroup,
  FinancePaymentHint,
  FinanceSameWayAnswer,
  FinanceSureAnswer,
} from '@whombat/core';
import { readCardShop } from '@whombat/core/finance';
import { type NamedAccount, plainAccountName } from './accountNames';
import type { FinanceFormat } from './format';

type Words = (key: string, values?: Record<string, string | number>) => string;

/** The catalog's name for what the accountant books on a sure answer: dividend tax, payroll tax or a net salary. */
export const SUSPENSE_SURE_KEY = {
  dividend_tax: 'dividend',
  payroll_tax: 'payrollTax',
  net_salary: 'netSalary',
} as const;

/** An account as the owner's screens name it (`useAccountLabel`). */
type AccountLabel = (account: NamedAccount) => string;

/** What the words need: the catalog and the page's dates and amounts. */
export interface PaymentWords {
  t: Words;
  tp: (key: string, count: number, values?: Record<string, string | number>) => string;
  dayShort: (date: string) => string;
  monthShort: (month: string) => string;
  money: (cents: number, currency?: string | null) => string;
  /** A period's words: a month (`June 2026`), a quarter (`Q3 2026`) or a year; the key itself when left out. */
  period?: ((key: string) => string) | undefined;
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
    period: fmt.period,
    ...(accountName ? { accountName } : {}),
  };
}

/**
 * An answer by its plain name: a cost by its category as every owner screen names it (“Phone and internet”, never the
 * chart's own “Telefoon en internet”; `label` follows *Show account numbers*), else the answer's own words, the same as
 * the phone's (“Money between me and {business}”, “my business” where the screen doesn't know which).
 */
export function answerName(
  answer: FinanceSameWayAnswer,
  accountName: string | null,
  t: Words,
  label?: AccountLabel,
  business?: string | null,
): string {
  const category =
    accountName !== null && (answer.answer === 'receipt_lost' || answer.answer === 'no_receipt_kind')
      ? (label ?? ((account: NamedAccount) => plainAccountName(account, t)))({
          code: answer.accountCode,
          name: accountName,
        })
      : null;
  return sharedAnswerName(answer, category, (key) =>
    key === 'current_account'
      ? t('fin.ans.current_account', { business: business || t('fin.ans.myBusiness') })
      : t(`fin.ans.${key}`),
  );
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
  business?: string | null,
): string[] {
  if (!hint) return [];
  const out: string[] = [];
  if (hint.rule) {
    out.push(
      w.t(`fin.pr.ruleWaits.${hint.rule.waits}`, {
        answer: answerName(hint.rule.answer, hint.rule.accountName, w.t, w.accountName, business),
      }),
    );
  } else if (hint.last) {
    out.push(
      w.t('fin.pr.last', {
        answer: answerName(hint.last.answer, hint.last.accountName, w.t, w.accountName, business),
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
 * What a waiting payment's row adds to its line on a box that knows its party (one sending `paymentHint`): the card's
 * shop and moment, then the hints. Nothing on an older box, whose rows stay as they were.
 */
export function paymentRowWords(
  line: Pick<FinanceBankLine, 'description'>,
  hint: FinancePaymentHint | undefined,
  today: string,
  w: Pick<PaymentWords, 't' | 'dayShort' | 'accountName'>,
  business?: string | null,
): string[] {
  if (!hint) return [];
  const card = cardShopWords(line.description, w);
  return [...(card ? [card] : []), ...paymentHintWords(hint, today, w, business)];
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

/**
 * What Whombat booked a payment as, in the list of what it booked by itself, in words: “VAT refund for Q3 2026”,
 * “Corporate tax 2026”, “Payroll tax for June 2026 · for your accountant”, “Net salary for June 2026 · for your
 * accountant”, “Between your own accounts”.
 */
export function sureBookedWords(sure: FinanceSureAnswer, w: Pick<PaymentWords, 't' | 'period'>): string {
  const period = (key: string) => {
    const weeks = /^(\d{4})-P(\d{2})$/.exec(key);
    if (weeks) return w.t('fin.sure.fourWeeks', { n: Number(weeks[2]), year: weeks[1] as string });
    return w.period ? w.period(key) : key;
  };
  switch (sure.answer) {
    case 'vat':
      return w.t(sure.refund ? 'fin.pr.sure.vatRefund' : 'fin.pr.sure.vat', {
        period: period(sure.vatPeriod),
      });
    case 'vpb':
      // Only a calendar year is ever sure: its first day's year names it.
      return w.t('fin.pr.sure.vpb', { period: sure.fiscalYear.from.slice(0, 4) });
    case 'payroll':
      return w.t(sure.part === 'payroll_tax' ? 'fin.pr.sure.payrollTax' : 'fin.sure.net_salary', {
        period: period(sure.period),
      });
    case 'for_accountant':
      return w.t(`fin.pr.sure.${SUSPENSE_SURE_KEY[sure.tax]}Accountant`, { period: period(sure.period) });
    case 'decide_later':
      // Never booked by itself (it waits for the owner); its button's words if one ever is listed.
      return w.t(`fin.sure.${SUSPENSE_SURE_KEY[sure.tax]}.decide_later`, { period: period(sure.period) });
    case 'own_transfer':
      return w.t('fin.pr.sure.ownTransfer');
  }
}
