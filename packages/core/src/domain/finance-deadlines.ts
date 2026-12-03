/**
 * Domain schemas for Finance overdue sales invoices and tax/filing deadlines (items 11 & 13, session minor
 * `FINANCE_DEADLINES_MINOR`): what applies to each business, who files it, by when, and the To do / Overview shapes.
 * Pure.
 */
import { z } from 'zod';
import {
  CurrencyCode,
  FinanceAdministrationId,
  FinanceDate,
  FinanceDeadlineId,
  FinanceDossierId,
  MinorAmount,
  OfficialFiler,
  PeriodKey,
} from './finance-types.js';

const Text = (max: number) => z.string().min(1).max(max);
const Name = z.string().trim().min(1).max(200);

/** Maximum deadlines returned per business in `finance.deadlinesList`. */
export const FINANCE_DEADLINES_MAX = 200;

/** The most VAT return periods a business's list holds (`vatReturnPeriods`): 33 years of monthly returns. */
export const VAT_RETURN_PERIODS_MAX = 400;

/**
 * Obligation kinds in display order: VAT and the accountant's handover dates first, followed by income tax (IB),
 * corporate tax (VPB) and KVK annual accounts filing.
 */
export const DEADLINE_KINDS = ['vat', 'handover', 'ib', 'vpb', 'kvk'] as const;
export const DeadlineKind = z.enum(DEADLINE_KINDS);
export type DeadlineKind = z.infer<typeof DeadlineKind>;

/**
 * Where an obligation's due date comes from:
 * - `standard`: computed by Whombat from Dutch standard VAT dates (`vatDueDate`); never used for IB, VPB, KVK or handover.
 * - `notice`: entered by the owner or accountant (from a tax office notice, KVK/adoption date, or handover agreement);
 *   for VAT, a notice date wins over the standard date.
 * - `none`: no date entered yet.
 */
export const DeadlineDateSource = z.enum(['standard', 'notice', 'none']);
export type DeadlineDateSource = z.infer<typeof DeadlineDateSource>;

/** Whether a filing obligation applies to a business given its legal form, VAT filing and filer. */
export const DeadlineApplicability = z.enum(['applies', 'optional', 'not_applicable', 'unconfirmed']);
export type DeadlineApplicability = z.infer<typeof DeadlineApplicability>;

/** One obligation's applicability and who files it for a business. */
export const FinanceObligation = z.object({
  kind: DeadlineKind,
  applicability: DeadlineApplicability,
  /** Effective filer for this obligation (per-obligation override, else the business's `officialFiler`). */
  filer: OfficialFiler,
  /** True when the owner explicitly set a per-obligation filer instead of inheriting the business default. */
  filerCustom: z.boolean(),
});
export type FinanceObligation = z.infer<typeof FinanceObligation>;

/** One resolved filing or handover deadline for a business and period (Settings and reads). */
export const FinanceDeadlineItem = z.object({
  id: FinanceDeadlineId.nullable(),
  administrationId: FinanceAdministrationId,
  kind: DeadlineKind,
  period: PeriodKey,
  /** Effective due date: notice date wins over standard VAT date; null when no date is known yet. */
  dueDate: FinanceDate.nullable(),
  /** Computed standard Dutch VAT due date for this period (null for non-VAT or periods without VAT returns). */
  standardDueDate: FinanceDate.nullable(),
  /** Owner-entered date from the notice / KVK / handover, or null. */
  noticeDueDate: FinanceDate.nullable(),
  dateSource: DeadlineDateSource,
  filer: OfficialFiler,
  /** True when `dueDate` falls on Saturday or Sunday (VAT payments do not move for a weekend). */
  weekend: z.boolean(),
  /** Last weekday on or before `dueDate` (Friday when `weekend` is true), or null without a due date. */
  payByDate: FinanceDate.nullable(),
  /** Short optional owner note (shown only inside Settings, never in Inbox, pushes or signed events). */
  note: Text(200).nullable(),
  /** ISO timestamp when the owner marked this deadline done / handled (Whombat files nothing). */
  doneAt: z.string().nullable(),
  /** True when this deadline currently appears as a reminder in Inbox and To do on `today`. */
  reminded: z.boolean(),
  /** True when `dueDate` is strictly before `today` and `doneAt` is null. */
  overdue: z.boolean(),
  /** Signed calendar days from `today` to `dueDate` (negative when overdue, 0 when due today). */
  daysUntil: z.number().int().nullable(),
});
export type FinanceDeadlineItem = z.infer<typeof FinanceDeadlineItem>;

/** Compact next-deadline line shown on Overview per business (no amounts, no free-text notes). */
export const FinanceDeadlineSummary = z.object({
  kind: DeadlineKind,
  period: PeriodKey,
  dueDate: FinanceDate,
  dateSource: z.enum(['standard', 'notice']),
  filer: OfficialFiler,
  weekend: z.boolean(),
  payByDate: FinanceDate,
  overdue: z.boolean(),
  daysUntil: z.number().int(),
});
export type FinanceDeadlineSummary = z.infer<typeof FinanceDeadlineSummary>;

/**
 * Deadline reminder carried on a Finance To do item (`kind: 'deadline'`).
 * Fixed structured fields only — never amounts or free-text notes.
 */
export const FinanceDeadlineReminder = FinanceDeadlineSummary.extend({
  administrationId: FinanceAdministrationId,
});
export type FinanceDeadlineReminder = z.infer<typeof FinanceDeadlineReminder>;

/** Unpaid sales invoice past its payment term, carried on a Finance To do item (`kind: 'overdue_invoice'`). */
export const FinanceOverdueInvoice = z.object({
  administrationId: FinanceAdministrationId,
  itemRef: Text(140),
  dossierId: FinanceDossierId.nullable(),
  counterpartyName: Name.nullable(),
  invoiceNumber: Text(100).nullable(),
  issueDate: FinanceDate.nullable(),
  dueDate: FinanceDate,
  daysOverdue: z.number().int().min(1),
  currency: CurrencyCode,
  /** Remaining open amount in minor units (strictly positive). */
  open: MinorAmount,
  /** Original invoice amount in minor units. */
  original: MinorAmount,
});
export type FinanceOverdueInvoice = z.infer<typeof FinanceOverdueInvoice>;
