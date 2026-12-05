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
  FinanceBusinessFigures,
  FinanceTodoCounts,
  FinanceTodoItem,
  FinanceTodoStrip,
  QuestionReason,
  TodoGroup,
} from '../domain/finance.js';
import { FINANCE_BANK_LINKS_MAX, FinanceTodoBankLink } from '../domain/finance-bank-link.js';
import { FINANCE_SUPPLIER_CARDS_MAX, FinanceSupplierCard } from '../domain/finance-supplier-choice.js';
import { FinanceTodoYearEnd, YEAR_END_OPEN_MAX } from '../domain/finance-year-end.js';
import { BurrowParam, endpoint, limitQuery, QueryBool } from './endpoint.js';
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
   * (from session minor 89): on the first page of everything or of the `choice` group, for all businesses or staging.
   */
  businessGroups: z.array(FinanceBusinessGroup).max(FINANCE_BUSINESS_GROUPS_MAX).optional(),
  /**
   * Suppliers whose waiting invoices follow one plain choice, one card per supplier and business, on the first page
   * (from session minor 88). Their drafts the card covers are left out of `items` and `counts` while it waits.
   */
  supplierCards: z.array(FinanceSupplierCard).max(FINANCE_SUPPLIER_CARDS_MAX).optional(),
});
export type FinanceTodoList = z.infer<typeof FinanceTodoList>;

export const FinanceOverviewQuery = z.object({ administrationId: FinanceAdministrationId.optional() });
export const FinanceOverview = z.object({
  /** One per business, in the administrations list's order. */
  businesses: z.array(FinanceBusinessFigures).max(FINANCE_ADMINISTRATIONS_MAX),
});
export type FinanceOverview = z.infer<typeof FinanceOverview>;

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
};
