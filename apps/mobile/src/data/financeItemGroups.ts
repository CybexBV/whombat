/**
 * The phone's cards that answer many receipts or a supplier's invoices with one press, as the web's To do cards do
 * (`financeQuestionCards` places them in the walk): a business's receipts that ask how they were paid, and a supplier's
 * invoices the business's bank statements show no payment of. Pure: no React Native imports, unit-tested with the
 * other questions.
 */
import { groupMonths } from '@whombat/client/finance/payments';
import {
  invoiceGroupAnswers,
  invoiceGroupEntryKey,
  invoiceGroupFacts,
  invoiceGroupItems,
  receiptGroupEntryKey,
  receiptGroupItems,
} from '@whombat/client/finance/review';
import type {
  FinanceInvoiceGroup,
  FinanceItemAnswersDone,
  FinanceReceiptGroup,
  ItemAnswerMany,
} from '@whombat/core';
import type { FinanceItemAnswersBody } from '@whombat/core/contracts';
import { mobileTranslator } from '../i18n/translate';
import { financeDate, financeMoney, financeMonthShort } from './financeFormat';
import type { AnswerButton, ListedRow, QuestionCard, QuestionInput } from './financeQuestions';

const enc = encodeURIComponent;

/** Receipts a receipts' card lists by name; the rest open under “and {n} more”. */
const LISTED = 3;

/**
 * A business's receipts that ask how they were paid, answered all at once as the web's card answers them: *Business
 * card*, *My own money* or *Cash*, all three alike, for every receipt it lists, each with its item and open amount. *My
 * own money* stays off while one of them can't take it. Leaving some out is the web's: the card says so and opens it
 * there.
 */
export function receiptGroupCard(
  group: FinanceReceiptGroup,
  input: QuestionInput,
  several: boolean,
): QuestionCard {
  const { t, tp } = mobileTranslator(input.locale);
  const business = input.businesses.find((b) => b.id === group.administrationId);
  const { receipts, count } = group;
  const items = receiptGroupItems(group);
  const blocked = receipts.find((r) => r.ownMoney === null);
  const fuel = receipts.filter((r) => r.ownMoney !== null && r.fuelVat).length;
  const days = receipts.map((r) => r.documentDate).filter((d): d is string => !!d);
  const answer = (to: ItemAnswerMany, label: string): AnswerButton => ({
    id: `items:${to}`,
    label,
    answer: { kind: 'items', body: { answer: to, items } },
    // None is advice: the bank shows no payment of them, and the web's card gives the three one look.
    main: false,
    ...(to === 'own_money' && blocked ? { disabled: true } : {}),
  });
  const shown = receipts.slice(0, LISTED);
  const row = (r: FinanceReceiptGroup['receipts'][number]): ListedRow => ({
    key: r.dossierId,
    name: r.counterpartyName?.trim() || t('finance.q.unnamed'),
    note: r.documentDate ? financeDate(r.documentDate, input.locale) : null,
    amount: financeMoney(r.open, r.currency, input.locale),
  });
  return {
    key: receiptGroupEntryKey(group),
    kind: 'receipt_group',
    review: {
      kind: 'receipt_group',
      clears: count,
      date: days.length ? days.reduce((a, b) => (a < b ? a : b)) : null,
      group: null,
      administrationId: group.administrationId,
    },
    kicker: t('finance.kind.receipts'),
    // What one press answers: the receipts it sends, every one of which the card can show.
    title: tp('finance.rg.title', items.length),
    amount: null,
    facts: [several && business ? business.name : null, t('finance.rg.line')].filter((f): f is string => !!f),
    list: shown.map(row),
    ...(receipts.length > shown.length
      ? { listMore: tp('finance.rg.andMore', receipts.length - shown.length), listAll: receipts.map(row) }
      : {}),
    question: tp('finance.rg.ask', items.length),
    answers: [
      answer('card', t('finance.rg.card')),
      answer('own_money', t('finance.rg.own')),
      answer('cash', t('finance.rg.cash')),
    ],
    more: [],
    notes: [
      t('finance.rg.cardNote'),
      fuel > 0 ? tp('finance.rg.fuelVat', fuel) : null,
      blocked?.ownMoneyBlocked ? t(`finance.paid.blocked.${blocked.ownMoneyBlocked}`) : null,
      count > receipts.length ? tp('finance.rg.later', count - receipts.length) : null,
    ].filter((n): n is string => !!n),
    web: `/finance/todo?admin=${enc(group.administrationId)}`,
    webLabel: t('finance.rg.web'),
    native: true,
  };
}

/** How a supplier's invoices' card names one invoice: its number, else its day. */
function invoiceName(i: FinanceInvoiceGroup['invoices'][number], locale?: string | null): string {
  if (i.invoiceNumber) return i.invoiceNumber;
  return i.documentDate
    ? financeDate(i.documentDate, locale)
    : mobileTranslator(locale).t('finance.q.unnamed');
}

/**
 * A supplier's invoices that ask how they were paid and that no payment in the business's statements may pay, answered
 * all at once as the web's card answers them: the answers an invoice's own question gives (*Paid with my own money*,
 * the business's cash where it has a cash box, *Not paid yet*), all alike, for every invoice it lists, each with its
 * item and open amount. *Paid with my own money* stays off while one of them can't take it. Leaving some out is the
 * web's: the card says so and opens it there.
 */
export function invoiceGroupCard(group: FinanceInvoiceGroup, input: QuestionInput): QuestionCard {
  const { t, tp } = mobileTranslator(input.locale);
  const business = input.businesses.find((b) => b.id === group.administrationId);
  const { invoices, count } = group;
  const items = invoiceGroupItems(group);
  const facts = invoiceGroupFacts(group);
  const blocked = invoices.find((i) => i.ownMoney === null);
  const names = Object.fromEntries(invoices.map((i) => [i.dossierId, invoiceName(i, input.locale)]));
  const label: Record<'own_money' | 'cash' | 'later', string> = {
    own_money: t('finance.paid.ownMoney'),
    cash: t('finance.paid.cash'),
    later: t('finance.paid.notPaidYet'),
  };
  const months =
    facts.from && facts.to
      ? groupMonths(facts.from, facts.to, { monthShort: (m) => financeMonthShort(m, input.locale) })
      : null;
  const shown = invoices.slice(0, LISTED);
  const row = (i: FinanceInvoiceGroup['invoices'][number]): ListedRow => ({
    key: i.dossierId,
    name: invoiceName(i, input.locale),
    note: i.invoiceNumber && i.documentDate ? financeDate(i.documentDate, input.locale) : null,
    amount: financeMoney(i.open, i.currency, input.locale),
  });
  return {
    key: invoiceGroupEntryKey(group),
    kind: 'invoice_group',
    review: {
      kind: 'invoice_group',
      clears: count,
      date: facts.from,
      group: null,
      administrationId: group.administrationId,
    },
    kicker: t('finance.kind.invoices'),
    title: group.name?.trim() || t('finance.q.unnamed'),
    amount: financeMoney(facts.total, facts.currency, input.locale),
    facts: [
      [tp('finance.ig.count', items.length), months].filter(Boolean).join(' · '),
      business ? t('finance.ig.line', { business: business.name }) : null,
    ].filter((f): f is string => !!f),
    list: shown.map(row),
    ...(invoices.length > shown.length
      ? { listMore: tp('finance.rg.andMore', invoices.length - shown.length), listAll: invoices.map(row) }
      : {}),
    question: tp('finance.ig.ask', items.length),
    answers: invoiceGroupAnswers(invoices).map((a) => ({
      id: `invoices:${a.answer}`,
      label: label[a.answer],
      answer: { kind: 'invoices', body: { answer: a.answer, items }, names },
      // None is advice: the bank shows no payment of them, and the web's card gives the answers one look.
      main: false,
      ...(a.disabled ? { disabled: true } : {}),
    })),
    more: [],
    notes: [
      t('finance.ig.laterNote'),
      blocked?.ownMoneyBlocked ? t(`finance.paid.blocked.${blocked.ownMoneyBlocked}`) : null,
    ].filter((n): n is string => !!n),
    web: `/finance/todo?admin=${enc(group.administrationId)}`,
    webLabel: t('finance.rg.web'),
    native: true,
  };
}

/**
 * What a supplier's invoices' answer did, in plain words: how many were answered (or put off), and each one that changed
 * meanwhile by its number or day, which stays in To do. Null when all were answered: a short notice says so instead.
 */
export function invoiceGroupRefusals(
  result: Pick<FinanceItemAnswersDone, 'done' | 'refused'>,
  answer: FinanceItemAnswersBody['answer'],
  names: Readonly<Record<string, string>>,
  locale?: string | null,
): { title: string; body: string } | null {
  const { tp } = mobileTranslator(locale);
  if (result.refused.length === 0) return null;
  return {
    title: tp(answer === 'later' ? 'finance.ig.laterDone' : 'finance.ig.done', result.done),
    body: [
      tp('finance.ig.refusedHead', result.refused.length),
      ...result.refused.map((r) => names[r.dossierId] ?? r.dossierId),
    ].join('\n'),
  };
}
