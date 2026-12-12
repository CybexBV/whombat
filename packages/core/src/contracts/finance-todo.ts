/**
 * Finance's To do and overview (Whombat finance.md, session minor 33): everything that waits for the owner in one list,
 * and how each business is doing from its own books. Part of `financeEndpoints` (`finance.todo`, `finance.overview`),
 * kept in a file of its own so the Finance contract stays readable.
 */
import { z } from 'zod';
import { Cursor } from '../domain/common.js';
import {
  FINANCE_ADMINISTRATIONS_MAX,
  FINANCE_LIST_MAX,
  FinanceAdministrationId,
  FinanceTodoCounts,
  FinanceTodoItem,
  FinanceTodoStrip,
  QuestionReason,
  TodoGroup,
} from '../domain/finance.js';
import { FINANCE_BANK_LINKS_MAX, FinanceTodoBankLink } from '../domain/finance-bank-link.js';
import { FinanceTodoBeforeStart } from '../domain/finance-before-start.js';
import { FinanceBusinessFigures } from '../domain/finance-figures.js';
import { FinanceRuleBooked } from '../domain/finance-payment-rules.js';
import {
  FINANCE_INVOICE_GROUPS_MAX,
  FinanceInvoiceGroup,
  FinanceReceiptGroup,
} from '../domain/finance-receipt-types.js';
import {
  FINANCE_SETUP_MAX,
  FinanceSetupDismissed,
  FinanceSetupFact,
  FinanceSetupKey,
  FinanceTodoVatLine,
} from '../domain/finance-setup.js';
import { FINANCE_SUPPLIER_CARDS_MAX, FinanceSupplierCard } from '../domain/finance-supplier-choice.js';
import { PeriodKey } from '../domain/finance-types.js';
import { FinanceTodoYearEnd, YEAR_END_OPEN_MAX } from '../domain/finance-year-end.js';
import { BurrowParam, endpoint, limitQuery, QueryBool } from './endpoint.js';
import {
  FINANCE_PAYMENT_GROUPS_MAX,
  FinanceInvoiceWaits,
  FinancePaymentGroup,
} from './finance-payment-rules.js';
import { FINANCE_BUSINESS_GROUPS_MAX, FinanceBusinessGroup } from './finance-which-business.js';

// The same paging and path as the rest of Finance's contract.
const B = z.object({ burrow: BurrowParam });
const Page = { cursor: Cursor.optional(), limit: limitQuery(50, FINANCE_LIST_MAX) };
const NextCursor = Cursor.nullable();
const P = '/burrows/:burrow/finance';

export const FinanceTodoQuery = z.object({
  administrationId: FinanceAdministrationId.optional(),
  /** Only what waits for a business. */
  staging: QueryBool.optional(),
  /** One group; absent gives every group, `ready` first, then `choice`, then `look`. */
  group: TodoGroup.optional(),
  /** Only the questions with this reason (what an Inbox item opens); the counts stay over everything. */
  reason: QuestionReason.optional(),
  /**
   * Subset filter for To do: `bank` (waiting bank lines and drafts, from FINANCE_ANSWERS_MINOR),
   * `overdue` (unpaid sales invoices past their due date) or `deadlines` (tax, KVK and handover dates,
   * from FINANCE_DEADLINES_MINOR).
   */
  only: z.enum(['bank', 'overdue', 'deadlines']).optional(),
  /**
   * Only what a VAT return of this period needs: the items whose booking day falls in it, as the return dates them
   * (from FINANCE_TODO_SETUP_MINOR); the counts stay over everything.
   */
  period: PeriodKey.optional(),
  /** Keep a period review to its own rows and counts, without choices that update a supplier across periods. */
  individual: QueryBool.optional(),
  ...Page,
});
export const FinanceTodoList = z.object({
  items: z.array(FinanceTodoItem).max(FINANCE_LIST_MAX),
  nextCursor: NextCursor,
  /** Over every page and every group, for the same business filter. */
  counts: FinanceTodoCounts,
  /** Business setup strips for form/VAT filing confirmation and missing strip roles (from FINANCE_FORMS_MINOR). */
  strips: z.array(FinanceTodoStrip).max(FINANCE_ADMINISTRATIONS_MAX).optional(),
  /** Year-end checklists open and not yet handed to the accountant, per business and year (from session minor 44). */
  yearEnd: z
    .array(FinanceTodoYearEnd)
    .max(FINANCE_ADMINISTRATIONS_MAX * YEAR_END_OPEN_MAX)
    .optional(),
  /** Bank links that need the owner: consent ending or ended, can't read, an account behind (from session minor 65). */
  bankLinks: z.array(FinanceTodoBankLink).max(FINANCE_BANK_LINKS_MAX).optional(),
  /**
   * “Which business?” questions one answer can settle together, by the person they are addressed to or by supplier
   * (from session minor 91): on the first page of everything or of the `choice` group, for all businesses or staging.
   */
  businessGroups: z.array(FinanceBusinessGroup).max(FINANCE_BUSINESS_GROUPS_MAX).optional(),
  /**
   * Suppliers whose waiting invoices follow one plain choice, one card per supplier and business, on the first page
   * (from session minor 90). Their drafts the card covers are left out of `items` and `counts` while it waits.
   */
  supplierCards: z.array(FinanceSupplierCard).max(FINANCE_SUPPLIER_CARDS_MAX).optional(),
  /**
   * Per business, its receipts that ask how they were paid, answered together (from session minor 108): on the first
   * page of everything or of the `choice` group. Their rows are left out of `items` and `counts` while the group shows.
   */
  receiptGroups: z.array(FinanceReceiptGroup).max(FINANCE_ADMINISTRATIONS_MAX).optional(),
  /**
   * Per supplier and business, its booked invoices that ask how they were paid and that no payment in the statements
   * may pay, answered together (from session minor 113): on the first page of everything or of the `choice` group. Their
   * rows are left out of `items` and `counts` while the card shows.
   */
  invoiceGroups: z.array(FinanceInvoiceGroup).max(FINANCE_INVOICE_GROUPS_MAX).optional(),
  /** On the first page: what stands in the way of each business's next return, not left out (from session minor 93). */
  setup: z.array(FinanceSetupFact).max(FINANCE_SETUP_MAX).optional(),
  /** On the first page: each business's next VAT return and how much of To do books in it (from session minor 93). */
  vatLines: z.array(FinanceTodoVatLine).max(FINANCE_ADMINISTRATIONS_MAX).optional(),
  /** Documents dated before each business's first day, grouped once per business with *Set aside* (from minor 94). */
  beforeStart: z.array(FinanceTodoBeforeStart).max(FINANCE_ADMINISTRATIONS_MAX).optional(),
  /**
   * A party's waiting payments one answer can settle together, on the first page of everything or of the choices (from
   * session minor 107); their rows leave the list and the counts while no filter narrows it.
   */
  paymentGroups: z.array(FinancePaymentGroup).max(FINANCE_PAYMENT_GROUPS_MAX).optional(),
  /** Payments to a supplier that sends invoices, waiting two weeks for theirs before they ask (from minor 107). */
  invoiceWaits: FinanceInvoiceWaits.optional(),
  /** What the owner's rules booked by themselves in the last 30 days, when they booked any (from minor 107). */
  ruleBooked: FinanceRuleBooked.optional(),
});
export type FinanceTodoList = z.infer<typeof FinanceTodoList>;

export const FinanceOverviewQuery = z.object({ administrationId: FinanceAdministrationId.optional() });
export const FinanceOverview = z.object({
  /** One per business, in the administrations list's order. */
  businesses: z.array(FinanceBusinessFigures).max(FINANCE_ADMINISTRATIONS_MAX),
});
export type FinanceOverview = z.infer<typeof FinanceOverview>;

/**
 * Leave one setup fact out of To do for good (owner only), or with `later` (from session minor 97) put it off for four
 * weeks: the box picks the day it asks again.
 */
export const FinanceSetupDismissBody = z.strictObject({
  key: FinanceSetupKey,
  later: z.literal(true).optional(),
});
export type FinanceSetupDismissBody = z.infer<typeof FinanceSetupDismissBody>;

export const financeTodoEndpoints = {
  todo: endpoint({
    id: 'finance.todo',
    method: 'GET',
    path: `${P}/todo`,
    summary:
      'Everything that waits for the owner in one list, one item per subject, grouped by the effort it asks (ready, choice, look).',
    params: B,
    query: FinanceTodoQuery,
    response: FinanceTodoList,
  }),
  overview: endpoint({
    id: 'finance.overview',
    method: 'GET',
    path: `${P}/overview`,
    summary:
      'How each business is doing from its own books: bank, result this year, VAT this period, owed both ways.',
    params: B,
    query: FinanceOverviewQuery,
    response: FinanceOverview,
  }),
  setupDismiss: endpoint({
    id: 'finance.setupDismiss',
    method: 'POST',
    path: `${P}/administrations/:administrationId/setup/dismiss`,
    summary:
      'Leave one fact of To do’s setup list out for good, or put it off for four weeks with `later` (owner only): a bank account without statements, statements that stop early, the opening balance or earlier returns.',
    params: B.extend({ administrationId: FinanceAdministrationId }),
    body: FinanceSetupDismissBody,
    response: FinanceSetupDismissed,
  }),
};
