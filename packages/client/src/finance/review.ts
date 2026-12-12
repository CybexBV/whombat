/**
 * To do one thing at a time, and the number that says how much waits (Whombat docs/decisions/finance.md, “A calm To do
 * and one question at a time”). Pure, so the web and the phone read To do the same way:
 *
 * - `todoCountsShown`: To do's counts as the owner sees them, each card once (the tab, the overview's bar, the phone).
 * - `foldShown`: how much of a folded section shows (its first five, or all once asked).
 * - `reviewOrder`: the order *Start* walks through: what is ready as one *Book all*, then the cards that clear the most
 *   rows, then what the next VAT return needs, then the rest, oldest first.
 * - `reviewStart` / `reviewStep`: where the walk is (the current card, what was done or skipped, *Back*), kept in step
 *   with what still waits as the lists are read again.
 * - `reviewProgress`: “{i} of about {n} · about {m} minutes left”.
 * - `reviewLater`: what is left that only a later statement or document can settle.
 * - `itemAnswerChoices`: the answers a receipt's or invoice's “How was it paid?” offers, in their order.
 * - `receiptGroupItems`: what a receipts' card's answer sends for the receipts it lists.
 * - `invoiceGroupItems`, `invoiceGroupAnswers`, `invoiceGroupFacts`: a supplier's invoices' card: what its answer sends,
 *   which answers it offers, and what it says of them.
 * - `supplierAdvice`: the suggestion a supplier's card starts at, which is never a guessed *Private*.
 */
import type {
  FinanceBusinessGroup,
  FinanceInvoiceGroup,
  FinanceItemAsk,
  FinancePaymentGroup,
  FinancePeriodReadiness,
  FinanceReceiptGroup,
  FinanceSetupFact,
  FinanceSupplierCard,
  FinanceTodoBeforeStart,
  FinanceTodoCounts,
  FinanceTodoItem,
  FinanceTodoList,
  FinanceTodoVatLine,
  ItemAnswer,
  TodoGroup,
} from '@whombat/core';
import { periodRange } from '@whombat/core/finance';

/** Only tell the owner to wait for the bank when the rest of the return is clear. */
export function waitingOnlyForBank(
  check: Pick<
    FinancePeriodReadiness,
    | 'waitingForBank'
    | 'unexplainedPayments'
    | 'setAsidePayments'
    | 'waitingDocuments'
    | 'unroutedDocuments'
    | 'reviewLines'
    | 'differencesOpen'
  >,
  forAccountant: boolean,
): boolean {
  return (
    !!check.waitingForBank &&
    !check.unexplainedPayments &&
    (forAccountant || !check.setAsidePayments) &&
    !check.waitingDocuments &&
    !check.unroutedDocuments &&
    !check.reviewLines &&
    !check.differencesOpen
  );
}

/** The parts of To do's first page the count reads. */
export type TodoCountParts = Pick<FinanceTodoList, 'counts'> &
  Partial<
    Pick<
      FinanceTodoList,
      | 'supplierCards'
      | 'businessGroups'
      | 'beforeStart'
      | 'setup'
      | 'bankLinks'
      | 'yearEnd'
      | 'receiptGroups'
      | 'invoiceGroups'
    >
  >;

/** Which of the first page's parts this app shows (each from its own session minor). */
export interface TodoCountsOn {
  supplierCards?: boolean;
  /** The box leaves a group's questions out of its counts only from the one-payment-row minor. */
  businessGroups?: boolean;
  beforeStart?: boolean;
  setup?: boolean;
  bankLinks?: boolean;
  yearEnd?: boolean;
  /** Receipts asking how they were paid, one card per business (the box leaves them out of its rows). */
  receiptGroups?: boolean;
  /** A supplier's invoices asking how they were paid, one card per supplier and business (left out of the rows too). */
  invoiceGroups?: boolean;
}

/**
 * To do's counts as the owner sees them: the box's rows, plus each card once where the box leaves what it stands for
 * out of its rows. Choices: a supplier's card still waiting for its first choice, a “Which business?” group, a
 * receipts' card, a supplier's invoices' card, a setup fact. Looks: the documents from before a business's books (one per business), a bank link
 * that needs the owner, a year end still open. Other parts' cards add theirs with `extra`. The VAT return's lines add
 * nothing: they count rows already counted.
 */
export function todoCountsShown(
  list: TodoCountParts | null | undefined,
  on: TodoCountsOn,
  extra: { choice?: number; look?: number } = {},
): FinanceTodoCounts | null {
  if (!list) return null;
  const waitingCards = on.supplierCards
    ? (list.supplierCards ?? []).filter((c) => c.chosen === null).length
    : 0;
  const groups = on.businessGroups ? (list.businessGroups?.length ?? 0) : 0;
  const setup = on.setup ? (list.setup?.length ?? 0) : 0;
  const beforeStart = on.beforeStart ? (list.beforeStart?.length ?? 0) : 0;
  const links = on.bankLinks ? (list.bankLinks?.length ?? 0) : 0;
  const yearEnd = on.yearEnd ? (list.yearEnd?.length ?? 0) : 0;
  const receipts = on.receiptGroups ? (list.receiptGroups?.length ?? 0) : 0;
  const invoices = on.invoiceGroups ? (list.invoiceGroups?.length ?? 0) : 0;
  const choice = waitingCards + groups + receipts + invoices + setup + (extra.choice ?? 0);
  const look = beforeStart + links + yearEnd + (extra.look ?? 0);
  if (choice === 0 && look === 0) return list.counts;
  return { ...list.counts, choice: list.counts.choice + choice, look: list.counts.look + look };
}

/** Everything To do holds, as one number. */
export function todoTotal(counts: Pick<FinanceTodoCounts, 'ready' | 'choice' | 'look'>): number {
  return counts.ready + counts.choice + counts.look;
}

/** A VAT return due within this many days (or overdue) stays open at the top of To do. */
export const VAT_URGENT_DAYS = 14;

/** Today on this device's calendar (`YYYY-MM-DD`). */
export function localDay(now: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/** Whether a return due on `due` can't wait: due within two weeks of `today`, or overdue. */
export function vatUrgent(due: string | null, today: string): boolean {
  if (!due) return false;
  const days = (Date.parse(`${due}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000;
  return days <= VAT_URGENT_DAYS;
}

/** A folded section shows this many of its cards until the owner asks for all. */
export const FOLD_FIRST = 5;

/** What a folded section shows: its first five, or every card once asked, and how many stay hidden. */
export function foldShown<T>(items: readonly T[], all: boolean): { shown: readonly T[]; hidden: number } {
  if (all || items.length <= FOLD_FIRST) return { shown: items, hidden: 0 };
  return { shown: items.slice(0, FOLD_FIRST), hidden: items.length - FOLD_FIRST };
}

/** The kinds of card *Start* walks through. Other parts add their own kinds. */
export type ReviewKind =
  | 'book_all'
  | 'supplier'
  | 'business_group'
  | 'payment_group'
  | 'receipt_group'
  | 'invoice_group'
  | 'before_start'
  | 'setup'
  | 'row'
  | (string & {});

/** One card of the walk. */
export interface ReviewEntry {
  /** Unique within the walk: a row's own key, else the card's kind and key. */
  key: string;
  kind: ReviewKind;
  /** How many of To do's rows one answer here settles. */
  clears: number;
  /** The day it is about, for the oldest first; null when undated. */
  date: string | null;
  /** A row's section; null for a card. */
  group: TodoGroup | null;
  administrationId: string | null;
}

/** About how long each kind takes the owner, in seconds, for “about {m} minutes left”. */
const SECONDS: Record<string, number> = {
  book_all: 20,
  supplier: 40,
  business_group: 40,
  payment_group: 40,
  receipt_group: 30,
  invoice_group: 30,
  before_start: 30,
  setup: 30,
  ready: 10,
  choice: 20,
  look: 60,
  card: 40,
};

export function reviewSeconds(entry: Pick<ReviewEntry, 'kind' | 'group'>): number {
  if (entry.kind === 'row') return SECONDS[entry.group ?? 'choice'] ?? 20;
  return SECONDS[entry.kind] ?? SECONDS.card ?? 40;
}

/**
 * The suggestion a supplier's card starts at and draws as its main answer, or null for none. *Private* only when the owner
 * chose it for this supplier in another business (an older box suggests nothing else): one press takes the invoices out
 * of the books and leaves the supplier's later mail alone, which a guess from Whombat's own list of suppliers mustn't
 * make one press away. Such a guess is left out, and the card shows every choice alike.
 */
export function supplierAdvice(
  card: Pick<FinanceSupplierCard, 'suggested' | 'suggestedFrom'>,
): FinanceSupplierCard['suggested'] {
  if (card.suggested === 'private' && card.suggestedFrom && card.suggestedFrom !== 'other_business')
    return null;
  return card.suggested;
}

/** A row's key in the walk (its own) and a card's (`<kind>:<key>`): core's, which a Finance question in Chat names too. */
export {
  BOOK_ALL_KEY,
  beforeStartEntryKey,
  groupEntryKey,
  invoiceGroupEntryKey,
  paymentGroupEntryKey,
  receiptGroupEntryKey,
  setupEntryKey,
  supplierEntryKey,
} from '@whombat/core/finance';

import {
  BOOK_ALL_KEY,
  beforeStartEntryKey,
  groupEntryKey,
  invoiceGroupEntryKey,
  paymentGroupEntryKey,
  receiptGroupEntryKey,
  setupEntryKey,
  supplierEntryKey,
} from '@whombat/core/finance';

/** Rows the walk leaves out: nothing the owner can do settles them now (`reviewLater` names them). */
export function waitsForLater(item: Pick<FinanceTodoItem, 'kind' | 'waitsOn'>): boolean {
  return item.kind === 'overdue_invoice' || item.waitsOn === 'arrival_lookup';
}

/** What *Start* reads to make its walk. */
export interface ReviewInput {
  /** Every row loaded, of every section. */
  items: readonly FinanceTodoItem[];
  /**
   * The ready rows *Book all* books, and how many bookings that is (payments that follow a receipt count too); `key`
   * names this round of it, so rows that become ready after one *Book all* make a card of their own.
   */
  bookAll: { keys: readonly string[]; count: number; key?: string } | null;
  supplierCards?: readonly FinanceSupplierCard[];
  businessGroups?: readonly FinanceBusinessGroup[];
  paymentGroups?: readonly FinancePaymentGroup[];
  receiptGroups?: readonly FinanceReceiptGroup[];
  invoiceGroups?: readonly FinanceInvoiceGroup[];
  beforeStart?: readonly FinanceTodoBeforeStart[];
  setup?: readonly FinanceSetupFact[];
  /** Other parts' cards, as entries of their own kinds. */
  extra?: readonly ReviewEntry[];
}

/** Each card of the walk, unordered: *Book all* as one card when it books two or more, each other row as itself. */
export function reviewEntries(input: ReviewInput): ReviewEntry[] {
  const out: ReviewEntry[] = [];
  const inBookAll = new Set(input.bookAll && input.bookAll.count >= 2 ? input.bookAll.keys : []);
  if (inBookAll.size > 0 && input.bookAll) {
    const dates = input.items.filter((i) => inBookAll.has(i.key)).map((i) => i.date);
    out.push({
      key: input.bookAll.key ?? BOOK_ALL_KEY,
      kind: 'book_all',
      clears: input.bookAll.count,
      date: oldest(dates),
      group: null,
      administrationId: null,
    });
  }
  for (const card of input.supplierCards ?? []) {
    if (card.chosen !== null) continue;
    out.push({
      key: supplierEntryKey(card),
      kind: 'supplier',
      clears: card.documents + (card.payments ?? 0),
      date: card.firstDay,
      group: null,
      administrationId: card.administrationId,
    });
  }
  for (const g of input.businessGroups ?? []) {
    out.push({
      key: groupEntryKey(g),
      kind: 'business_group',
      clears: g.waiting,
      date: oldest(g.dossiers.map((d) => d.issueDate)),
      group: null,
      administrationId: null,
    });
  }
  for (const g of input.paymentGroups ?? []) {
    out.push({
      key: paymentGroupEntryKey(g),
      kind: 'payment_group',
      clears: g.waiting,
      date: g.from,
      group: null,
      administrationId: g.administrationId,
    });
  }
  for (const g of input.receiptGroups ?? []) {
    out.push({
      key: receiptGroupEntryKey(g),
      kind: 'receipt_group',
      clears: g.count,
      date: oldest(g.receipts.map((r) => r.documentDate)),
      group: null,
      administrationId: g.administrationId,
    });
  }
  for (const g of input.invoiceGroups ?? []) {
    out.push({
      key: invoiceGroupEntryKey(g),
      kind: 'invoice_group',
      clears: g.count,
      date: oldest(g.invoices.map((r) => r.documentDate)),
      group: null,
      administrationId: g.administrationId,
    });
  }
  for (const g of input.beforeStart ?? []) {
    out.push({
      key: beforeStartEntryKey(g),
      kind: 'before_start',
      clears: g.count,
      date: oldest(g.dossiers.map((d) => d.issueDate)),
      group: null,
      administrationId: g.administrationId,
    });
  }
  for (const fact of input.setup ?? []) {
    out.push({
      key: setupEntryKey(fact),
      kind: 'setup',
      clears: 1,
      date: null,
      group: null,
      administrationId: fact.administrationId,
    });
  }
  for (const item of input.items) {
    if (inBookAll.has(item.key) || waitsForLater(item)) continue;
    out.push({
      key: item.key,
      kind: 'row',
      clears: 1 + (item.paymentsHere ?? 0),
      date: item.date,
      group: item.group,
      administrationId: item.administrationId,
    });
  }
  out.push(...(input.extra ?? []));
  return out;
}

/** The earliest of some days; null when none has one. */
function oldest(days: readonly (string | null | undefined)[]): string | null {
  return days.reduce<string | null>((a, d) => (d && (!a || d < a) ? d : a), null);
}

/** Oldest first, undated last, then by key: To do's own order inside a section. */
function byDate(a: ReviewEntry, b: ReviewEntry): number {
  if (a.date !== b.date) {
    if (a.date === null) return 1;
    if (b.date === null) return -1;
    return a.date < b.date ? -1 : 1;
  }
  return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
}

const GROUP_ORDER: Record<TodoGroup, number> = { ready: 0, choice: 1, look: 2 };

/**
 * The walk's order:
 * 1. *Book all* as one card (or the one ready row when only one is ready);
 * 2. the cards, those that clear the most rows first;
 * 3. what each business's next VAT return needs: its setup facts, then its rows dated in the return's period, the
 *    return due first;
 * 4. the rest by section (questions before what needs a look), oldest first.
 */
export function reviewOrder(
  entries: readonly ReviewEntry[],
  vatLines: readonly Pick<FinanceTodoVatLine, 'administrationId' | 'period' | 'due'>[] = [],
): ReviewEntry[] {
  const returns = vatLines.map((l) => ({ ...l, ...periodRange(l.period) }));
  // The return a row helps: its business's next one, when the row's day falls in its period.
  const returnOf = (e: ReviewEntry) =>
    e.administrationId
      ? returns.find(
          (r) =>
            r.administrationId === e.administrationId &&
            (e.kind === 'setup' || (e.date !== null && e.date >= r.from && e.date <= r.to)),
        )
      : undefined;
  const tier = (e: ReviewEntry): number => {
    if (e.kind === 'book_all' || (e.kind === 'row' && e.group === 'ready')) return 1;
    if (e.kind !== 'row' && e.kind !== 'setup') return 2;
    if (e.kind === 'setup' || returnOf(e)) return 3;
    return 4;
  };
  const due = (e: ReviewEntry) => returnOf(e)?.due ?? '9999-12-31';
  return [...entries].sort((a, b) => {
    const ta = tier(a);
    const tb = tier(b);
    if (ta !== tb) return ta - tb;
    if (ta === 1) return a.kind === 'book_all' ? -1 : b.kind === 'book_all' ? 1 : byDate(a, b);
    if (ta === 2) return b.clears - a.clears || byDate(a, b);
    if (ta === 3) {
      const d = due(a).localeCompare(due(b));
      if (d !== 0) return d;
      const setupFirst = Number(b.kind === 'setup') - Number(a.kind === 'setup');
      return setupFirst || byDate(a, b);
    }
    const g = GROUP_ORDER[a.group ?? 'look'] - GROUP_ORDER[b.group ?? 'look'];
    return g || byDate(a, b);
  });
}

/** Where the walk is. */
export interface ReviewState {
  /** Every card's key in the walk's order; cards that turn up later join at the end. */
  order: readonly string[];
  /** The card shown; null once nothing is left. */
  at: string | null;
  /** Cards answered, here or elsewhere, in the order they went. */
  done: readonly string[];
  /** Cards passed over with *Skip*, which *Back* brings back. */
  skipped: readonly string[];
}

export type ReviewEvent =
  /** The card shown was answered. */
  | { type: 'answered' }
  /** The owner passed it over for now. */
  | { type: 'skip' }
  /** The card skipped last comes back. */
  | { type: 'back' }
  /** The lists were read again: the keys of every card still waiting, in the walk's order. */
  | { type: 'live'; keys: readonly string[] }
  /** Go through the skipped ones again. */
  | { type: 'again' }
  /**
   * Rows the owner left out of a *Book all* wait for later as skipped ones, each as its own card. They may not be in
   * the walk yet (they were inside the *Book all* card): they join its order, and the shown one moves on.
   */
  | { type: 'later'; keys: readonly string[] };

/** The walk at its start: the first card of `order`. */
export function reviewStart(order: readonly string[]): ReviewState {
  return { order, at: order[0] ?? null, done: [], skipped: [] };
}

/** The next card after the shown one: the first in order not done, not skipped and still waiting. */
function nextOf(state: ReviewState, live: ReadonlySet<string> | null): string | null {
  const gone = new Set([...state.done, ...state.skipped]);
  return state.order.find((k) => k !== state.at && !gone.has(k) && (live === null || live.has(k))) ?? null;
}

export function reviewStep(state: ReviewState, event: ReviewEvent): ReviewState {
  switch (event.type) {
    case 'answered': {
      if (state.at === null) return state;
      const done = [...state.done, state.at];
      const next = { ...state, done };
      return { ...next, at: nextOf(next, null) };
    }
    case 'skip': {
      if (state.at === null) return state;
      const next = { ...state, skipped: [...state.skipped, state.at] };
      return { ...next, at: nextOf(next, null) };
    }
    case 'back': {
      const last = state.skipped.at(-1);
      if (last === undefined) return state;
      return { ...state, skipped: state.skipped.slice(0, -1), at: last };
    }
    case 'again': {
      if (state.skipped.length === 0) return state;
      const skipped = new Set(state.skipped);
      // The skipped ones come back in the walk's order.
      const order = [
        ...state.order.filter((k) => skipped.has(k)),
        ...state.order.filter((k) => !skipped.has(k)),
      ];
      return { ...state, order, skipped: [], at: order.find((k) => skipped.has(k)) ?? null };
    }
    case 'later': {
      const known = new Set(state.order);
      const order = [...state.order, ...event.keys.filter((k) => !known.has(k))];
      const skipped = [...state.skipped, ...event.keys.filter((k) => !state.skipped.includes(k))];
      const next = { ...state, order, skipped };
      return state.at !== null && event.keys.includes(state.at) ? { ...next, at: nextOf(next, null) } : next;
    }
    case 'live': {
      const live = new Set(event.keys);
      const known = new Set(state.order);
      const order = [...state.order, ...event.keys.filter((k) => !known.has(k))];
      // Gone from the lists without an answer here: answered elsewhere (another tab, the assistant, Book all).
      const doneKeys = new Set(state.done);
      const goneNow = state.order.filter(
        (k) => !live.has(k) && !doneKeys.has(k) && !state.skipped.includes(k),
      );
      const done = goneNow.length > 0 ? [...state.done, ...goneNow] : state.done;
      const skipped = state.skipped.filter((k) => live.has(k));
      const next: ReviewState = { order, at: state.at, done, skipped };
      if (state.at !== null && live.has(state.at)) return next;
      // The shown card left (or the walk had ended and new cards came): show the next still waiting.
      if (state.at === null && order.length === state.order.length) return next;
      return { ...next, at: nextOf({ ...next, at: null }, live) };
    }
  }
}

/** How far the walk is: “{at} of about {about} · about {minutes} minutes left”. */
export interface ReviewProgress {
  /** The shown card's number, from 1; the count of cards gone through once the walk ends. */
  at: number;
  /** About how many there are: those gone through, those still to come, and rows the walk hasn't read yet. */
  about: number;
  /** About how many minutes are left, at least 1 while a card shows. */
  minutes: number;
}

export function reviewProgress(
  state: ReviewState,
  entries: ReadonlyMap<string, Pick<ReviewEntry, 'kind' | 'group'>>,
  /** Rows the box counts that no page read holds yet. */
  unread = 0,
): ReviewProgress {
  const behind = state.done.length + state.skipped.length;
  const gone = new Set([...state.done, ...state.skipped]);
  const ahead = state.order.filter((k) => !gone.has(k) && entries.has(k));
  const seconds =
    ahead.reduce((n, k) => n + reviewSeconds(entries.get(k) ?? { kind: 'row', group: 'choice' }), 0) +
    unread * (SECONDS.choice ?? 20);
  const about = behind + ahead.length + unread;
  return {
    at: state.at === null ? behind : behind + 1,
    about: Math.max(about, behind + (state.at === null ? 0 : 1)),
    minutes: state.at === null ? 0 : Math.max(1, Math.ceil(seconds / 60)),
  };
}

/** What is left at the end that only a later statement or document settles, and what was skipped. */
export interface ReviewLater {
  skipped: number;
  /** Documents Whombat is still reading. */
  reading: number;
  /** Sales invoices past their due day: their payment comes with a later statement. */
  unpaid: number;
  /** Purchases waiting while Finance looks up when their mail came in. */
  arriving: number;
}

export function reviewLater(
  state: ReviewState,
  items: readonly Pick<FinanceTodoItem, 'kind' | 'waitsOn'>[],
  counts: Pick<FinanceTodoCounts, 'reading'> | null,
): ReviewLater {
  return {
    skipped: state.skipped.length,
    reading: counts?.reading ?? 0,
    unpaid: items.filter((i) => i.kind === 'overdue_invoice').length,
    arriving: items.filter((i) => i.waitsOn === 'arrival_lookup').length,
  };
}

/** One answer a receipt's or invoice's “How was it paid?” offers. */
export interface ItemAnswerChoice {
  answer: ItemAnswer;
  /** Fuel paid with own money: keep its VAT in the return. */
  keepVat?: true;
}

/**
 * The answers an open receipt's or invoice's question offers, in order: on a receipt, with `card` (a box from the
 * document-guesses minor), the business card first; own money (twice for fuel, the second keeping its VAT), the
 * business's cash, not a receipt, later. What the owner already said it was paid with (`said`) comes first of all.
 */
export function itemAnswerChoices(
  ask: Pick<FinanceItemAsk, 'documentKind' | 'ownMoney' | 'fuelVat' | 'canNotReceipt' | 'said'>,
  card = false,
): ItemAnswerChoice[] {
  const choices: ItemAnswerChoice[] = [
    ...(card && ask.documentKind === 'receipt' ? [{ answer: 'card' as const }] : []),
    ...(ask.ownMoney ? [{ answer: 'own_money' as const }] : []),
    ...(ask.ownMoney && ask.fuelVat ? [{ answer: 'own_money' as const, keepVat: true as const }] : []),
    { answer: 'cash' },
    ...(ask.canNotReceipt ? [{ answer: 'not_receipt' as const }] : []),
    { answer: 'later' },
  ];
  const said = choices.findIndex((c) => c.answer === ask.said && !c.keepVat);
  return said > 0 ? [choices[said] as ItemAnswerChoice, ...choices.filter((_, i) => i !== said)] : choices;
}

/**
 * What a receipts' card's answer sends (`finance.itemAnswers`): each receipt it lists but those left out, with its item
 * and the open amount the card showed, so a receipt that changed since is refused and keeps its row.
 */
export function receiptGroupItems(
  group: Pick<FinanceReceiptGroup, 'administrationId' | 'receipts'>,
  leftOut: ReadonlySet<string> = new Set(),
) {
  return itemsOf(group.administrationId, group.receipts, leftOut);
}

/** What a group card's answer sends for the documents it lists, but those left out, as the card showed them. */
function itemsOf(administrationId: string, asks: readonly FinanceItemAsk[], leftOut: ReadonlySet<string>) {
  return asks
    .filter((r) => !leftOut.has(r.dossierId))
    .map((r) => ({ administrationId, dossierId: r.dossierId, itemRef: r.itemRef, open: r.open }));
}

/**
 * What a supplier's invoices' card's answer sends (`finance.itemAnswers`): each invoice it lists but those left out,
 * with its item and the open amount the card showed, so an invoice that changed since is refused and keeps its row.
 */
export function invoiceGroupItems(
  group: Pick<FinanceInvoiceGroup, 'administrationId' | 'invoices'>,
  leftOut: ReadonlySet<string> = new Set(),
) {
  return itemsOf(group.administrationId, group.invoices, leftOut);
}

/** One answer a supplier's invoices' card offers; `disabled` while one of the ticked invoices can't take it yet. */
export interface InvoiceGroupAnswer {
  answer: 'own_money' | 'cash' | 'later';
  disabled?: true;
}

/**
 * The answers a supplier's invoices' card offers, in the order an invoice's own question offers them: *Paid with my own
 * money* (shown but off while one of the ticked invoices' business can't take it yet), the business's cash only where
 * the business has a cash account (one press never adds a cash box for many invoices), and *Later*.
 */
export function invoiceGroupAnswers(
  ticked: readonly Pick<FinanceItemAsk, 'ownMoney' | 'cashAccount'>[],
): InvoiceGroupAnswer[] {
  const blocked = ticked.length === 0 || ticked.some((i) => i.ownMoney === null);
  const cash = ticked.length > 0 && ticked.every((i) => i.cashAccount !== null);
  return [
    { answer: 'own_money', ...(blocked ? { disabled: true as const } : {}) },
    ...(cash ? [{ answer: 'cash' as const }] : []),
    { answer: 'later' },
  ];
}

/** What a supplier's invoices' card says of them: their open amounts together, and the first and last invoice's days. */
export function invoiceGroupFacts(group: Pick<FinanceInvoiceGroup, 'invoices'>): {
  total: number;
  currency: string;
  from: string | null;
  to: string | null;
} {
  const days = group.invoices.flatMap((i) => (i.documentDate ? [i.documentDate] : [])).sort();
  return {
    total: group.invoices.reduce((n, i) => n + i.open, 0),
    currency: group.invoices[0]?.currency ?? 'EUR',
    from: days[0] ?? null,
    to: days[days.length - 1] ?? null,
  };
}
