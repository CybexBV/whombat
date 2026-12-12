/**
 * To do as the walk one card at a time reads it (`TodoReview.tsx`), for the walk and for a Finance question in the
 * owner's Chat (`ChatQuestionCard.tsx`): each section's first page of up to 200 rows, the cards of the first pages as
 * this box speaks them, every row as the list draws it, and each question found by To do's own key (`questionTarget`).
 * One read for both: they share its pages, so an answer in either reads To do again for both.
 */
import { useQueryClient } from '@tanstack/react-query';
import { paymentGroupsShown } from '@whombat/client/finance/payments';
import { useFinancePages } from '@whombat/client/finance/react';
import {
  beforeStartEntryKey,
  groupEntryKey,
  invoiceGroupEntryKey,
  paymentGroupEntryKey,
  receiptGroupEntryKey,
  setupEntryKey,
  supplierEntryKey,
} from '@whombat/client/finance/review';
import { invalidateFinance } from '@whombat/client/query';
import { useSessionProtocol } from '@whombat/client/react';
import type {
  FinanceAdministration,
  FinanceBusinessGroup,
  FinanceInvoiceGroup,
  FinancePaymentGroup,
  FinanceReceiptGroup,
  FinanceSetupFact,
  FinanceSupplierCard,
  FinanceTodoBeforeStart,
  TodoGroup,
} from '@whombat/core';
import { api } from '@whombat/core/contracts';
import {
  FINANCE_FOCUSED_REVIEW_MINOR,
  FINANCE_GUARDS_MINOR,
  FINANCE_ONE_PAYMENT_ROW_MINOR,
  FINANCE_RATES_BEFORE_START_MINOR,
  FINANCE_TODO_SETUP_MINOR,
  protocolAtLeast,
} from '@whombat/protocol/session';
import { useBusinessGroupsOn } from './BusinessGroups';
import type { FinanceFormat } from './format';
import { useInvoiceGroupsOn } from './InvoiceGroups';
import { usePaymentRulesOn } from './PaymentGroups';
import { useReceiptGroupsOn } from './ReceiptGroups';
import { bookAllFollowers } from './receiptModel';
import { useSupplierCardsOn } from './SupplierCards';
import type { FinanceSearch } from './search';
import { todoFilter } from './TodoTab';
import { useTodoContext } from './todoAnswers';
import { type TodoRow, todoRow } from './todoModel';

const f = api.finance;

/** The walk reads up to this many rows of each section at once; past it the count says “about”. */
export const REVIEW_PAGE = 200;

/** One of To do's questions, as the card or row that draws it (exactly one is set). */
export interface QuestionTarget {
  row: TodoRow | null;
  supplierCard: FinanceSupplierCard | null;
  businessGroup: FinanceBusinessGroup | null;
  paymentGroup: FinancePaymentGroup | null;
  receiptGroup: FinanceReceiptGroup | null;
  invoiceGroup: FinanceInvoiceGroup | null;
  beforeStart: FinanceTodoBeforeStart | null;
  setupFact: FinanceSetupFact | null;
}

export function useReviewLists(
  burrow: string,
  admins: FinanceAdministration[],
  search: FinanceSearch,
  fmt: FinanceFormat,
  enabled = true,
) {
  const qc = useQueryClient();
  const protocol = useSessionProtocol();
  const guardsOn = protocolAtLeast(protocol, FINANCE_GUARDS_MINOR);
  const setupOn = protocolAtLeast(protocol, FINANCE_TODO_SETUP_MINOR);
  const cardsOn = useSupplierCardsOn();
  // A group stands for its questions only from the one-payment-row minor; before it they are rows too.
  const groupsOn = useBusinessGroupsOn() && protocolAtLeast(protocol, FINANCE_ONE_PAYMENT_ROW_MINOR);
  const beforeStartOn = protocolAtLeast(protocol, FINANCE_RATES_BEFORE_START_MINOR);
  const receiptGroupsOn = useReceiptGroupsOn();
  const invoiceGroupsOn = useInvoiceGroupsOn();
  const paymentRulesOn = usePaymentRulesOn();
  const query = (group: TodoGroup) =>
    enabled
      ? {
          params: { burrow },
          query: {
            limit: REVIEW_PAGE,
            group,
            ...todoFilter(search.admin),
            ...(search.needs && setupOn
              ? {
                  period: search.needs,
                  ...(protocolAtLeast(protocol, FINANCE_FOCUSED_REVIEW_MINOR) ? { individual: true } : {}),
                }
              : {}),
          },
        }
      : null;
  const sections = {
    ready: useFinancePages(f.todo, query('ready'), (p) => p.nextCursor),
    choice: useFinancePages(f.todo, query('choice'), (p) => p.nextCursor),
    look: useFinancePages(f.todo, query('look'), (p) => p.nextCursor),
  };
  const lists = Object.values(sections);
  const loaded = lists.every((s) => s.loaded);
  const error = lists.find((s) => s.error)?.error ?? null;
  const nextSection = lists.find((s) => s.hasMore);
  const hasMore = nextSection !== undefined;
  const loadingMore = lists.some((s) => s.busy);
  const fetchNextPage = () => {
    if (nextSection && !nextSection.busy) nextSection.more();
  };
  const retry = () => {
    if (loaded && nextSection?.error) {
      if (!nextSection.busy) nextSection.more();
      return;
    }
    invalidateFinance(qc);
  };
  const first = lists.flatMap((s) => (s.pages[0] ? [s.pages[0]] : []));
  const items = lists.flatMap((s) => s.pages.flatMap((p) => p.items));
  const counts = first[0]?.counts ?? null;
  const ctx = useTodoContext(burrow, items, admins, fmt);
  const rows = new Map(items.map((i) => [i.key, todoRow(i, ctx)] as const));
  const readyItems = sections.ready.pages.flatMap((p) => p.items);
  const readyRows = readyItems.flatMap((i) => rows.get(i.key) ?? []);
  const followers = bookAllFollowers([...readyItems, ...sections.look.pages.flatMap((p) => p.items)]);
  const supplierCards = cardsOn ? (first.find((p) => p.supplierCards)?.supplierCards ?? []) : [];
  const businessGroups =
    groupsOn && admins.length > 0 ? (first.find((p) => p.businessGroups)?.businessGroups ?? []) : [];
  const paymentGroups = paymentGroupsShown(first, search, paymentRulesOn);
  const receiptGroups = receiptGroupsOn ? (first.find((p) => p.receiptGroups)?.receiptGroups ?? []) : [];
  const invoiceGroups = invoiceGroupsOn ? (first.find((p) => p.invoiceGroups)?.invoiceGroups ?? []) : [];
  const beforeStart = beforeStartOn ? (first.find((p) => p.beforeStart)?.beforeStart ?? []) : [];
  const setup = setupOn && !search.needs ? (first.find((p) => p.setup)?.setup ?? []) : [];
  const vatLines = setupOn ? (first.find((p) => p.vatLines)?.vatLines ?? []) : [];
  /** The question To do holds under `key`, or null when it holds none (answered, or not read yet). */
  const questionTarget = (key: string): QuestionTarget | null => {
    const target: QuestionTarget = {
      row: rows.get(key) ?? null,
      // A supplier's card with a choice is answered: it only waits for its invoices to be booked with it.
      supplierCard: supplierCards.find((c) => c.chosen === null && supplierEntryKey(c) === key) ?? null,
      businessGroup: businessGroups.find((g) => groupEntryKey(g) === key) ?? null,
      paymentGroup: paymentGroups.find((g) => paymentGroupEntryKey(g) === key) ?? null,
      receiptGroup: receiptGroups.find((g) => receiptGroupEntryKey(g) === key) ?? null,
      invoiceGroup: invoiceGroups.find((g) => invoiceGroupEntryKey(g) === key) ?? null,
      beforeStart: beforeStart.find((g) => beforeStartEntryKey(g) === key) ?? null,
      setupFact: setup.find((s) => setupEntryKey(s) === key) ?? null,
    };
    return Object.values(target).some((v) => v !== null) ? target : null;
  };
  return {
    sections,
    loaded,
    error,
    hasMore,
    loadingMore,
    fetchNextPage,
    retry,
    first,
    items,
    counts,
    rows,
    readyRows,
    followers,
    supplierCards,
    businessGroups,
    paymentGroups,
    receiptGroups,
    invoiceGroups,
    beforeStart,
    setup,
    vatLines,
    guardsOn,
    questionTarget,
  };
}

export type ReviewLists = ReturnType<typeof useReviewLists>;
