/**
 * `finance.todo` (docs/architecture/finance.md, To do): everything that waits for the owner in one list, one item per
 * subject, grouped by the effort it asks. The server reads what waits in scope (filtered by business or staging in SQL;
 * bank lines before a business's first day counted apart from current lines, each bounded by `TODO_SCAN`), evaluates
 * live `look` reasons and blocked bank-line days in one batched pass, lets core's `placeTodo` place each item and cut
 * the page, then fills only the page's objects, line notes and draft account names. A supplier whose drafts wait on the
 * suspense account for one plain choice shows as one card instead of those drafts, for an app that shows the cards; for
 * an app that reads one payment in one row, the payments of those invoices wait under the card, the payment a booked
 * invoice or receipt points to waits under that item's row, and the “Which business?” questions a group's card shows
 * leave the list and the counts (unless the list is narrowed to one reason or a return's period).
 * Reads only, in one snapshot, so open items, reservations, settled items, own IBANs and counterparty IBANs are loaded
 * once. The first page also carries what To do shows above its groups (`todo-top.ts`): each business's next VAT return
 * and its setup list.
 */
import type {
  AccountRole,
  DossierStatus,
  FieldCheck,
  FinanceBankLine,
  FinanceDeadlineReminder,
  FinanceDossierSummary,
  FinanceItemAsk,
  FinanceOverdueInvoice,
  FinanceProposal,
  FinanceRouting,
  FinanceSupplierCard,
  FinanceTodoBeforeStart,
  FinanceTodoItem,
  FinanceTodoPair,
  FinanceTodoStrip,
  FormKind,
  PeriodKey,
  QuestionReason,
  TodoGroup,
} from '@whombat/core';
import { FINANCE_ADMINISTRATIONS_MAX, FINANCE_BUSINESS_GROUP_MAX, FINANCE_SETUP_MAX } from '@whombat/core';
import type { FinanceTodoList } from '@whombat/core/contracts';
import {
  activeDeadlineReminders,
  administrationActiveOn,
  booksInPeriod,
  type DaySpan,
  deadlineTodoKey,
  overdueInvoiceTodoKey,
  placeTodo,
  relatedInvoice,
  relatedPayment,
  stripRolesFor,
  type TodoDatedPlace,
  type TodoDraftFacts,
  type TodoFacts,
  type TodoItemAskFacts,
  type TodoPaymentFacts,
  type TodoPlace,
  todoCounts,
  todoPage,
} from '@whombat/core/finance';
import {
  and,
  asc,
  eq,
  getTableColumns,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  ne,
  or,
  sql,
} from 'drizzle-orm';
import type { Db, Tx } from '../db/client';
import {
  burrows,
  financeAccounts,
  financeAdministrations,
  financeBankAccounts,
  financeBankLines,
  financeCounterparties,
  financeDifferences,
  financeDossiers,
  financeLines,
  financeProposals,
  financeQuestions,
} from '../db/schema/index';
import { computeBankLineNotes } from './bank/notes';
import { ownAccountIbansMap, ownBankAccounts } from './bank/own-accounts';
import { loadOwnTransferSnapshot, type OwnTransferSnapshot } from './bank/own-transfers';
import { type BankLineRow, toFinanceBankLine } from './bank/views';
import { bankLinkNeeds, readsBankLink } from './bank-link/views';
import { computeBankAnswerFlags } from './booking/answers-read';
import { CHOICE_KINDS, readyDossierTodoDetails } from './booking/dossiers';
import {
  counterpartyIdOfRef,
  dayBlockedReason,
  notAboutLineAfterBusinessEnd,
  type OpenItemRow,
  openItems,
  postingBounds,
} from './booking/facts';
import { evaluateDraftLook, loadLookSnapshot } from './booking/look';
import { computeCanPaysItem } from './booking/pays-item';
import { withProblems } from './booking/proposals';
import { loadSupplierCards, type SupplierCards } from './booking/supplier-choice';
import { dayIn } from './dates';
import { loadBusinessDeadlines, loadOverdueSales } from './deadlines';
import { isDateBeforeStart, isUntouchedRuleDraft } from './documents/before-start';
import { toFinanceQuestion } from './documents/views';
import { businessGroupsOf, readsBusinessGroups, toBusinessGroups } from './documents/which-business';
import { inSnapshot } from './ledger/snapshot';
import { dossierSummaries } from './reads';
import { loadItemAsks } from './receipts/asks';
import { exactCents } from './reports/balances';
import { toFinanceDifference } from './reports/comparison';
import { yearEndTodo } from './reports/year-end';
import { roleVisibleTo } from './roles';
import {
  draftSettledBy,
  loadTodoPairs,
  NO_PAIRS,
  PAIR_DOSSIER_COLUMNS,
  type PairDossier,
  type TodoPairs,
  toPairDossier,
} from './todo-pairs';
import { dossierBookingDays, nextReturns, setupList, vatLines } from './todo-top';
import type { ArrivalWait } from './vat-filing/arrival';
import { arrivalRefuses, arrivalWaits } from './vat-filing/late';
import { hasPostedPurchaseDocument } from './vat-schemes';
import {
  readsFinanceAnswers,
  readsFinanceArrivalLookup,
  readsFinanceDeadlines,
  readsFinanceForms,
  readsFinanceGuards,
  readsFinanceNoDraftReason,
  readsFinanceOnePaymentRow,
  readsFinancePaymentPairs,
  readsFinancePaysItem,
  readsFinanceRatesBeforeStart,
  readsFinanceReceipts,
  readsFinanceSupplierChoice,
  readsFinanceTodoSetup,
  readsFinanceVatFiled,
  readsFinanceVatScheme,
  readsFinanceYearEnd,
} from './views';

type Reader = Db | Tx;

/**
 * The most rows of each kind To do reads (questions, dossiers, drafts, current bank lines, pre-start bank lines,
 * differences), the oldest first: a bound on every read, far above what an owner works through. Past it the newest
 * wait until older ones are done.
 */
export const TODO_SCAN = 5_000;

/** The dossiers that wait for someone (or for their draft); settled ones never show. */
const WAITING_DOSSIERS: DossierStatus[] = ['new', 'needs_review', 'ready', 'proposed', 'error'];

interface TodoQuery {
  administrationId?: string | undefined;
  staging?: boolean | undefined;
  group?: TodoGroup | undefined;
  reason?: QuestionReason | undefined;
  only?: 'bank' | 'overdue' | 'deadlines' | undefined;
  /** Only the items that book in this VAT period. */
  period?: string | undefined;
  cursor?: string | undefined;
  limit: number;
}

/** A dossier as To do weighs it: its status, checks and what a payment of it would name. */
interface DossierFacts extends PairDossier {
  /** The day the owner said it arrived, which dates a late purchase. */
  arrivedOn: string | null;
  checksOk: boolean;
  problem: boolean;
  routing: FinanceRouting | null;
  duplicateOf: string | null;
}

/** What waits in scope, each kind bounded, filtered by business/staging in SQL and with pre-start lines counted apart. */
async function gather(db: Reader, burrowId: string, query: TodoQuery) {
  const adminId = query.administrationId;
  const staging = Boolean(query.staging);

  const [questions, dossierRows, draftRows, currentLineRows, preStartLineRows, differenceRows] =
    await Promise.all([
      db
        .select({
          ...getTableColumns(financeQuestions),
          // The day of the bank line a question is about, which dates it: another business's line isn't read below.
          bankLineDate: sql<
            string | null
          >`(select bl.booking_date::text from ${financeBankLines} bl where bl.id = ${financeQuestions.bankLineId})`,
        })
        .from(financeQuestions)
        .where(
          and(
            eq(financeQuestions.burrowId, burrowId),
            eq(financeQuestions.status, 'open'),
            // A question about a bank line dated after its business stopped stays out, as the line does.
            notAboutLineAfterBusinessEnd(financeQuestions.bankLineId),
            ...(staging
              ? [isNull(financeQuestions.adminId)]
              : adminId
                ? [
                    or(
                      eq(financeQuestions.adminId, adminId),
                      // Cross-business `paid_by_other` questions belong to the invoice's business, yet hide the payer's bank line.
                      and(
                        eq(financeQuestions.reason, 'paid_by_other'),
                        sql`exists (select 1 from ${financeBankLines} bl where bl.id = ${financeQuestions.bankLineId} and bl.admin_id = ${adminId})`,
                      ),
                    ),
                  ]
                : []),
          ),
        )
        .orderBy(asc(financeQuestions.createdAt), asc(financeQuestions.id))
        .limit(TODO_SCAN),
      // Only what To do and a payment's match need: an invoice's lines and text stay where they are.
      db
        .select({
          ...PAIR_DOSSIER_COLUMNS,
          checks: financeDossiers.checks,
          problem: financeDossiers.problem,
          routing: financeDossiers.routing,
          duplicateOf: financeDossiers.duplicateOf,
          arrivedOn: financeDossiers.arrivedOn,
        })
        .from(financeDossiers)
        .leftJoin(financeCounterparties, eq(financeCounterparties.id, financeDossiers.counterpartyId))
        .where(
          and(
            eq(financeDossiers.burrowId, burrowId),
            ...(staging
              ? [isNull(financeDossiers.adminId)]
              : adminId
                ? [eq(financeDossiers.adminId, adminId)]
                : []),
            or(
              inArray(financeDossiers.status, WAITING_DOSSIERS),
              // A copy waits only through its question; it is read so the question has its day.
              sql`exists (select 1 from ${financeQuestions} q where q.dossier_id = ${financeDossiers.id} and q.status = 'open')`,
            ),
          ),
        )
        .orderBy(asc(financeDossiers.createdAt), asc(financeDossiers.id))
        .limit(TODO_SCAN),
      staging
        ? []
        : db
            .select()
            .from(financeProposals)
            .where(
              and(
                eq(financeProposals.burrowId, burrowId),
                eq(financeProposals.status, 'draft'),
                // Bank-line drafts dated after a stopped business's `endedOn` stay out of To do.
                notAboutLineAfterBusinessEnd(financeProposals.bankLineId),
                ...(adminId
                  ? [
                      or(
                        eq(financeProposals.adminId, adminId),
                        // Draft answering a `paid_by_other` question belongs to the paying business, shown on the question's row.
                        sql`exists (select 1 from ${financeQuestions} q where q.bank_line_id = ${financeProposals.bankLineId} and q.status = 'open' and q.reason = 'paid_by_other' and q.admin_id = ${adminId})`,
                      ),
                    ]
                  : []),
              ),
            )
            .orderBy(asc(financeProposals.entryDate), asc(financeProposals.id))
            .limit(TODO_SCAN),
      staging
        ? []
        : db
            .select({ line: financeBankLines })
            .from(financeBankLines)
            .innerJoin(financeAdministrations, eq(financeAdministrations.id, financeBankLines.adminId))
            .where(
              and(
                eq(financeBankLines.burrowId, burrowId),
                ...(adminId ? [eq(financeBankLines.adminId, adminId)] : []),
                inArray(financeBankLines.status, ['new', 'proposed']),
                gte(financeBankLines.bookingDate, financeAdministrations.startDate),
                or(
                  isNull(financeAdministrations.endedOn),
                  lte(financeBankLines.bookingDate, financeAdministrations.endedOn),
                ),
              ),
            )
            .orderBy(asc(financeBankLines.bookingDate), asc(financeBankLines.id))
            .limit(TODO_SCAN),
      staging
        ? []
        : db
            .select({ line: financeBankLines })
            .from(financeBankLines)
            .innerJoin(financeAdministrations, eq(financeAdministrations.id, financeBankLines.adminId))
            .where(
              and(
                eq(financeBankLines.burrowId, burrowId),
                ...(adminId ? [eq(financeBankLines.adminId, adminId)] : []),
                inArray(financeBankLines.status, ['new', 'proposed']),
                lt(financeBankLines.bookingDate, financeAdministrations.startDate),
                or(
                  isNull(financeAdministrations.endedOn),
                  lte(financeBankLines.bookingDate, financeAdministrations.endedOn),
                ),
              ),
            )
            .orderBy(asc(financeBankLines.bookingDate), asc(financeBankLines.id))
            .limit(TODO_SCAN),
      staging
        ? []
        : db
            .select()
            .from(financeDifferences)
            .where(
              and(
                eq(financeDifferences.burrowId, burrowId),
                eq(financeDifferences.status, 'open'),
                ...(adminId ? [eq(financeDifferences.adminId, adminId)] : []),
              ),
            )
            .orderBy(asc(financeDifferences.periodKey), asc(financeDifferences.id))
            .limit(TODO_SCAN),
    ]);
  const dossiers = dossierRows.map(
    (d): DossierFacts => ({
      ...toPairDossier(d),
      arrivedOn: d.arrivedOn,
      checksOk: (d.checks as FieldCheck[]).every((c) => c.ok),
      problem: d.problem !== null,
      routing: d.routing,
      duplicateOf: d.duplicateOf,
    }),
  );
  return {
    questions,
    dossiers,
    draftRows,
    lineRows: [...currentLineRows.map((r) => r.line), ...preStartLineRows.map((r) => r.line)],
    differences: differenceRows,
    /** Whether every read was whole, none cut at the scan's limit: the rows' pairs are offered only then. */
    complete: [questions, dossierRows, draftRows, currentLineRows, preStartLineRows, differenceRows].every(
      (rows) => rows.length < TODO_SCAN,
    ),
  };
}

/** Whether a document is dated before its business's books begin: never booked there, so no payment pairs with it. */
function beforeTheBooks(
  d: { administrationId: string | null; issueDate: string | null },
  boundsByAdmin: ReadonlyMap<string, { startDate: string }>,
): boolean {
  const bounds = d.administrationId ? boundsByAdmin.get(d.administrationId) : undefined;
  return bounds !== undefined && isDateBeforeStart(d.issueDate, bounds.startDate);
}

/** What may pay what: invoices and bank lines filed by business, amount and currency, the only ones that can pair. */
const amountKey = (adminId: string | null, amount: number, currency: string | null) =>
  `${adminId ?? ''}|${Math.abs(amount)}|${(currency ?? '').toUpperCase()}`;

function byAmount<T>(items: readonly T[], key: (item: T) => string | null): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const item of items) {
    const k = key(item);
    if (k !== null) out.set(k, [...(out.get(k) ?? []), item]);
  }
  return out;
}

/** The business a routing question leans to: one candidate that some evidence points to. */
function leansTo(routing: FinanceRouting | null): string | null {
  if (routing?.decision !== 'ask' || routing.candidates.length !== 1) return null;
  if (routing.reason === 'no_evidence' || routing.reason === 'not_ours') return null;
  return routing.candidates[0] ?? null;
}

/**
 * The business “Which business?” suggests: the one whose account paid the invoice, when the document doesn't point at
 * other businesses only; else the one its routing leans to.
 */
function suggestedBusiness(routing: FinanceRouting | null, paidBy: string | null): string | null {
  const candidates = routing?.candidates ?? [];
  if (paidBy && (candidates.length === 0 || candidates.includes(paidBy))) return paidBy;
  return leansTo(routing);
}

/** What a row's pair of a payment and its invoice is made of, before the page's objects are read. */
interface PairPlan {
  bankLineId: string;
  dossierId: string | null;
  proposal: { id: string; version: number } | null;
  item: { itemRef: string; side: 'receivable' | 'payable'; open: number } | null;
}

/**
 * The pair a row offers: on a ready invoice draft, its one waiting payment; on a payment, its one invoice, booked
 * already or with a ready draft that leaves exactly what the payment settles. A draft whose item has money open in the
 * books already (a credit note on an invoice, a second copy), or that another draft takes from too (a credit note's or
 * a payment's draft waiting on the same invoice), leaves more or less than its own amount: no pair.
 */
function planPair(
  place: TodoPlace,
  ctx: {
    pairs: TodoPairs;
    readyDraftOf: ReadonlyMap<string, string>;
    allOpenItems: readonly Pick<OpenItemRow, 'administrationId' | 'itemRef' | 'open'>[];
    itemAsks: ReadonlyMap<string, FinanceItemAsk>;
    onePaymentRow: boolean;
  },
  dossierOf: ReadonlyMap<string, DossierFacts>,
  draftOf: ReadonlyMap<string, FinanceProposal>,
  draftsOnItem: ReadonlyMap<string, number>,
): PairPlan | null {
  const openInBooks = (draft: FinanceProposal) =>
    draft.lines.some(
      (l) =>
        l.itemRef !== null &&
        ((draftsOnItem.get(`${draft.administrationId}:${l.itemRef}`) ?? 0) > 1 ||
          ctx.allOpenItems.some(
            (i) => i.administrationId === draft.administrationId && i.itemRef === l.itemRef && i.open !== 0,
          )),
    );
  const withDraft = (dossierId: string, proposalId: string | undefined): PairPlan | null => {
    const pay = ctx.pairs.paymentOfDossier.get(dossierId);
    const draft = proposalId ? draftOf.get(proposalId) : undefined;
    const dossier = dossierOf.get(dossierId);
    if (!pay || !draft || !dossier || !draftSettledBy(draft, dossier.kind, pay.amount)) return null;
    if (openInBooks(draft)) return null;
    // A draft whose item was put under another party than its document's pays that party: the pair weighed the document's.
    const onItem = draft.lines.find((l) => l.itemRef !== null);
    const itemParty = onItem?.counterpartyId ?? counterpartyIdOfRef(onItem?.itemRef);
    if (dossier.counterpartyId && itemParty !== dossier.counterpartyId) return null;
    return {
      bankLineId: pay.bankLineId,
      dossierId,
      proposal: { id: draft.id, version: draft.version },
      item: null,
    };
  };
  if (place.kind === 'draft' && place.group === 'ready' && place.dossierId && place.proposalId) {
    return place.bankLineId === null ? withDraft(place.dossierId, place.proposalId) : null;
  }
  // A booked invoice asking how it was paid, whose payment it points to fits it and nothing else: booked in one press.
  if (place.kind === 'item') {
    const ask = ctx.onePaymentRow ? ctx.itemAsks.get(place.key) : undefined;
    const lineId = ask?.paidBy?.id;
    const target = lineId ? ctx.pairs.ofLine.get(lineId) : undefined;
    if (!ask || !lineId || target?.kind !== 'item' || target.itemRef !== ask.itemRef) return null;
    if (target.administrationId !== place.administrationId || target.open !== ask.open) return null;
    return {
      bankLineId: lineId,
      dossierId: target.dossierId,
      proposal: null,
      item: { itemRef: target.itemRef, side: target.side, open: target.open },
    };
  }
  if (place.kind !== 'bank_line' || !place.bankLineId) return null;
  const target = ctx.pairs.ofLine.get(place.bankLineId);
  if (target?.kind === 'dossier') return withDraft(target.dossierId, ctx.readyDraftOf.get(target.dossierId));
  if (target?.kind !== 'item') return null;
  return {
    bankLineId: place.bankLineId,
    dossierId: target.dossierId,
    proposal: null,
    item: { itemRef: target.itemRef, side: target.side, open: target.open },
  };
}

type AccountSummary = { code: string; name: string; type: string; role: string | null };

/** A document as the period filter weighs it where To do lists no row of it: by the day it books on. */
function documentPlace(d: DossierFacts): TodoDatedPlace {
  return {
    kind: 'draft',
    administrationId: d.administrationId,
    date: d.issueDate,
    dossierId: d.id,
    bankLineId: null,
  };
}

/**
 * The supplier cards beside the filter to a VAT period: those with an invoice that books in it among the ones the card
 * stands for. While a card waits for its first choice, those are the invoices it covers; once chosen, the supplier's
 * invoices in that business whose drafts Whombat made from the choice (`madeFromChoice`), back in the list.
 */
function supplierCardsIn(
  suppliers: SupplierCards,
  period: PeriodKey,
  dossiers: readonly DossierFacts[],
  dossierDays: ReadonlyMap<string, DaySpan | null>,
  madeFromChoice: (d: DossierFacts) => boolean,
): FinanceSupplierCard[] {
  const covered = new Set<string>();
  const chosen = new Set<string>();
  for (const d of dossiers) {
    if (!d.administrationId || !d.counterpartyId) continue;
    if (!booksInPeriod(documentPlace(d), period, dossierDays)) continue;
    const card = `${d.administrationId}|${d.counterpartyId}`;
    if (suppliers.coveredDossiers.has(d.id)) covered.add(card);
    else if (madeFromChoice(d)) chosen.add(card);
  }
  return suppliers.cards.filter((c) => {
    const card = `${c.administrationId}|${c.counterpartyId}`;
    return covered.has(card) || (c.chosen !== null && chosen.has(card));
  });
}

/**
 * The payments that wait only for a ready document draft to be booked (their one reason to look): *Book all* books each
 * right after it, wherever the payment is listed.
 */
function paymentsAfter(
  drafts: readonly FinanceProposal[],
): ReadonlyMap<string, { id: string; version: number; description: string }[]> {
  const after = new Map<string, { id: string; version: number; description: string }[]>();
  for (const d of drafts) {
    const reasons = d.lookReasons ?? [];
    const [reason] = reasons;
    if (d.status !== 'draft' || d.problems.length > 0 || reasons.length !== 1) continue;
    if (reason?.code !== 'item_not_in_books' || !reason.waitsFor) continue;
    const list = after.get(reason.waitsFor) ?? [];
    if (list.length < 20)
      list.push({ id: d.id, version: d.version, description: d.description.slice(0, 200) });
    after.set(reason.waitsFor, list);
  }
  return after;
}

/** Picks the main account of a draft so To do names it without the web loading charts. */
function pickDraftAccount(
  proposal: FinanceProposal,
  chart: ReadonlyMap<string, AccountSummary> | undefined,
): { code: string; name: string } | null {
  if (!chart) return null;
  const resolve = (code: string) => chart.get(code) ?? null;
  if (proposal.bankLineId) {
    const counter = proposal.lines
      .filter((l) => !l.bankLineId)
      .map((l) => resolve(l.accountCode))
      .filter((a): a is AccountSummary => a !== null && a.role !== 'bank');
    const chosen =
      counter.find((a) => a.type === 'expense' || a.type === 'revenue') ??
      counter.find((a) => a.role !== 'vat_input' && a.role !== 'vat_output' && a.role !== 'vat_payable') ??
      counter[0];
    return chosen ? { code: chosen.code, name: chosen.name } : null;
  }
  const all = proposal.lines
    .map((l) => resolve(l.accountCode))
    .filter((a): a is AccountSummary => a !== null);
  // A receipt's payment is named by where the money came from: its line that settles no item (own money, the cash box,
  // or the account the owner edited it onto).
  const paidFrom =
    proposal.origin?.kind === 'item_answer'
      ? proposal.lines
          .filter((l) => l.itemRef === null)
          .map((l) => resolve(l.accountCode))
          .find((a): a is AccountSummary => a !== null)
      : undefined;
  const chosen =
    paidFrom ??
    all.find((a) => a.type === 'expense' || a.type === 'revenue') ??
    all.find((a) => a.role === null) ??
    all[0];
  return chosen ? { code: chosen.code, name: chosen.name } : null;
}

/** Builds To do's business setup strips for businesses in scope with a `new` bank line or a draft in To do. */
async function buildTodoStrips(
  db: Reader,
  burrowId: string,
  scoped: readonly TodoPlace[],
  draftFacts: readonly TodoDraftFacts[],
  rolesReady: boolean,
  protocolMinor?: number,
): Promise<FinanceTodoStrip[]> {
  // Businesses that have a `new` bank line or a draft in To do (dormant businesses wait in Settings).
  const activeAdminIds = [
    ...new Set(
      scoped.flatMap((i) =>
        i.administrationId && (i.kind === 'bank_line' || i.kind === 'draft') ? [i.administrationId] : [],
      ),
    ),
  ];
  if (activeAdminIds.length === 0) return [];

  const [admins, accounts, bankAccounts] = await Promise.all([
    db
      .select({
        id: financeAdministrations.id,
        name: financeAdministrations.name,
        formKind: financeAdministrations.formKind,
        vatFiling: financeAdministrations.vatFiling,
        skippedRoles: financeAdministrations.skippedRoles,
      })
      .from(financeAdministrations)
      .where(
        and(
          eq(financeAdministrations.burrowId, burrowId),
          inArray(financeAdministrations.id, activeAdminIds),
        ),
      )
      .orderBy(asc(financeAdministrations.name)),
    db
      .select({
        id: financeAccounts.id,
        adminId: financeAccounts.adminId,
        code: financeAccounts.code,
        type: financeAccounts.type,
        role: financeAccounts.role,
      })
      .from(financeAccounts)
      .where(inArray(financeAccounts.adminId, activeAdminIds)),
    db
      .select({
        adminId: financeBankAccounts.adminId,
        accountId: financeBankAccounts.accountId,
      })
      .from(financeBankAccounts)
      .where(inArray(financeBankAccounts.adminId, activeAdminIds)),
  ]);

  const accountsByAdmin = new Map<string, (typeof accounts)[number][]>();
  for (const a of accounts) {
    const list = accountsByAdmin.get(a.adminId) ?? [];
    list.push(a);
    accountsByAdmin.set(a.adminId, list);
  }
  const bankMappedByAdmin = new Map<string, Set<string>>();
  for (const b of bankAccounts) {
    const set = bankMappedByAdmin.get(b.adminId) ?? new Set<string>();
    set.add(b.accountId);
    bankMappedByAdmin.set(b.adminId, set);
  }

  // Filter down to businesses that actually need the strip (unconfirmed form/VAT filing or missing unskipped strip roles).
  const needed: {
    admin: (typeof admins)[number];
    needsForm: boolean;
    missingRoles: AccountRole[];
    accounts: (typeof accounts)[number][];
  }[] = [];
  for (const admin of admins) {
    const chart = accountsByAdmin.get(admin.id) ?? [];
    const needsForm = admin.formKind === null || admin.vatFiling === null;
    const assigned = new Set(chart.flatMap((a) => (a.role ? [a.role] : [])));
    const skipped = new Set(admin.skippedRoles ?? []);
    const missingRoles = needsForm
      ? []
      : stripRolesFor(admin.formKind as FormKind | null).filter(
          (role) => !assigned.has(role) && !skipped.has(role) && roleVisibleTo(role, protocolMinor),
        );
    if (!needsForm && missingRoles.length === 0) continue;
    needed.push({ admin, needsForm, missingRoles, accounts: chart });
  }
  if (needed.length === 0) return [];

  const neededAssetIds = needed.flatMap((n) => n.accounts.filter((a) => a.type === 'asset').map((a) => a.id));
  const code0700Ids = needed.flatMap((n) => {
    if (n.admin.formKind !== null && n.admin.formKind !== 'eenmanszaak') return [];
    const a = n.accounts.find((x) => x.code === '0700');
    return a ? [a.id] : [];
  });

  // A first KOR or exempt answer asks from which day it counts only once a purchase is booked (minor 61).
  const asksSchemeStart = readsFinanceVatScheme(protocolMinor);
  const [vatLineAccounts, balance0700Rows, purchasePosted] = await Promise.all([
    neededAssetIds.length === 0
      ? []
      : db
          .selectDistinct({ accountId: financeLines.accountId })
          .from(financeLines)
          .where(
            and(
              inArray(financeLines.accountId, neededAssetIds),
              or(
                and(isNotNull(financeLines.vatCode), ne(financeLines.vatCode, 'none')),
                isNotNull(financeLines.vatBase),
              ),
            ),
          ),
    code0700Ids.length === 0
      ? []
      : db
          .select({
            accountId: financeLines.accountId,
            debit: sql<string>`coalesce(sum(${financeLines.debit}), 0)::text`,
            credit: sql<string>`coalesce(sum(${financeLines.credit}), 0)::text`,
          })
          .from(financeLines)
          .where(inArray(financeLines.accountId, code0700Ids))
          .groupBy(financeLines.accountId),
    Promise.all(
      needed.map(async (n) =>
        asksSchemeStart && n.needsForm && n.admin.vatFiling === null
          ? [n.admin.id, await hasPostedPurchaseDocument(db, n.admin.id)]
          : [n.admin.id, null],
      ),
    ).then((pairs) => new Map(pairs as [string, boolean | null][])),
  ]);

  const vatBlockedIds = new Set(vatLineAccounts.map((r) => r.accountId));
  const balanceByAccountId = new Map(
    balance0700Rows.map((r) => [r.accountId, exactCents(r.debit) - exactCents(r.credit)]),
  );

  const vatHeldByAdmin = new Map<string, number>();
  for (const d of draftFacts) {
    if (d.lookReasons?.some((r) => r.code === 'vat_unconfirmed')) {
      vatHeldByAdmin.set(d.administrationId, (vatHeldByAdmin.get(d.administrationId) ?? 0) + 1);
    }
  }

  return needed.map(({ admin, needsForm, missingRoles, accounts: chart }): FinanceTodoStrip => {
    const mappedIds = bankMappedByAdmin.get(admin.id) ?? new Set<string>();
    const vatBlockedCodes = chart
      .filter((a) => vatBlockedIds.has(a.id))
      .map((a) => a.code)
      .slice(0, 200);
    const bankMappedCodes = chart
      .filter((a) => mappedIds.has(a.id))
      .map((a) => a.code)
      .slice(0, 200);
    const acc0700 = chart.find((a) => a.code === '0700');
    const bal0700 = acc0700 ? (balanceByAccountId.get(acc0700.id) ?? 0) : 0;
    return {
      administrationId: admin.id,
      name: admin.name,
      needsForm,
      vatHeldCount: vatHeldByAdmin.get(admin.id) ?? 0,
      missingRoles,
      rolesReady,
      vatBlockedCodes,
      bankMappedCodes,
      ...(bal0700 !== 0 ? { balance0700: bal0700 } : {}),
      ...(typeof purchasePosted.get(admin.id) === 'boolean'
        ? { purchasePosted: purchasePosted.get(admin.id) as boolean }
        : {}),
    };
  });
}

/** The box's own time zone. */
async function burrowTimeZone(db: Db | Tx, burrowId: string): Promise<string> {
  const [burrow] = await db
    .select({ timeZone: burrows.timeZone })
    .from(burrows)
    .where(eq(burrows.id, burrowId));
  return burrow?.timeZone ?? 'UTC';
}

/** Today in the box's own time zone. */
async function burrowToday(db: Db | Tx, burrowId: string): Promise<string> {
  return dayIn(new Date(), await burrowTimeZone(db, burrowId));
}

/**
 * To do of the box. `today` is the business's day (the route gives it from the box's clock); without it, today in the
 * box's own time zone.
 */
export async function financeTodo(
  db: Db,
  burrowId: string,
  query: TodoQuery,
  protocolMinor?: number,
  rolesReady = true,
  /**
   * The box's today: overdue invoices and deadlines are read against it (the clock's day without it), and with it (from
   * the year-end minor) To do also names the year-end checklists still open.
   */
  today?: string,
  /** The moment the bank link's needs are read against. */
  now = new Date(),
): Promise<FinanceTodoList> {
  return inSnapshot(db, async (snapshot) => {
    const guards = readsFinanceGuards(protocolMinor);
    const forms = readsFinanceForms(protocolMinor);
    const deadlinesOn = readsFinanceDeadlines(protocolMinor);
    const ratesBeforeStartOn = readsFinanceRatesBeforeStart(protocolMinor);
    const todayDay = today ?? new Date().toISOString().slice(0, 10);
    // What To do shows above its groups rides on a business's first page; the period filter on any page.
    const setupOn = readsFinanceTodoSetup(protocolMinor);
    const topWanted = setupOn && deadlinesOn && !query.staging && !query.cursor;
    const period = setupOn && query.period ? query.period : null;
    const [gathered, loadedDeadlines, adminStartRows] = await Promise.all([
      gather(snapshot, burrowId, query),
      deadlinesOn && !query.staging
        ? loadBusinessDeadlines(snapshot, burrowId, todayDay, query.administrationId, {
            allowMissing: true,
            periods: topWanted,
          })
        : null,
      ratesBeforeStartOn && !query.staging
        ? snapshot
            .select({
              id: financeAdministrations.id,
              name: financeAdministrations.name,
              startDate: financeAdministrations.startDate,
            })
            .from(financeAdministrations)
            .where(
              and(
                eq(financeAdministrations.burrowId, burrowId),
                ...(query.administrationId ? [eq(financeAdministrations.id, query.administrationId)] : []),
              ),
            )
            .orderBy(asc(financeAdministrations.name))
        : [],
    ]);
    const toBookRows = gathered.lineRows.filter((l) => l.status === 'new' && !l.proposalId);
    const toBookAdminIds = [...new Set(toBookRows.map((l) => l.adminId))];
    const draftAdminIds = [...new Set(gathered.draftRows.map((d) => d.adminId))];
    const allAdminIds = [...new Set([...toBookAdminIds, ...draftAdminIds])];
    const deadlineAdminIds = loadedDeadlines ? loadedDeadlines.admins.map((a) => a.id) : [];

    const [ownAccounts, boundsByAdmin, allOpenItems, ownTransfers, overdueInvoices] = await Promise.all([
      allAdminIds.length > 0 ? ownBankAccounts(snapshot, allAdminIds) : new Map(),
      allAdminIds.length > 0 ? postingBounds(snapshot, allAdminIds) : new Map(),
      allAdminIds.length > 0 ? openItems(snapshot, allAdminIds) : [],
      allAdminIds.length > 0 ? loadOwnTransferSnapshot(snapshot, burrowId, allAdminIds) : undefined,
      deadlinesOn && deadlineAdminIds.length > 0
        ? loadOverdueSales(snapshot, burrowId, deadlineAdminIds, todayDay)
        : [],
    ]);
    const deadlineReminders = loadedDeadlines
      ? [...loadedDeadlines.byAdmin.values()].flatMap((b) => activeDeadlineReminders(b.deadlines))
      : [];
    const overdueByKey = new Map(
      overdueInvoices.map((inv) => [
        overdueInvoiceTodoKey(inv.administrationId, inv.itemRef, inv.dossierId),
        inv,
      ]),
    );
    const deadlineByKey = new Map(
      deadlineReminders.map((dl) => [deadlineTodoKey(dl.administrationId, dl.kind, dl.period), dl]),
    );
    const ownIbansByAdmin = new Map(
      [...ownAccounts.keys()].map((adminId) => [adminId, ownAccountIbansMap(ownAccounts, adminId)]),
    );

    const lookSnap =
      gathered.draftRows.length > 0
        ? await loadLookSnapshot(snapshot, burrowId, gathered.draftRows, {
            openItems: allOpenItems,
            ownTransfers,
          })
        : undefined;
    // A purchase's draft that waits on the day its document arrived is held, as approval holds it: one dated on a day
    // the rule no longer gives, or whose mail's own date is still looked up, always; one still asked only for an app
    // that can ask it (`ledger/approve.ts`).
    const waits =
      gathered.draftRows.length > 0
        ? await arrivalWaits(snapshot, gathered.draftRows)
        : new Map<string, ArrivalWait>();
    const drafts =
      gathered.draftRows.length > 0
        ? await withProblems(snapshot, gathered.draftRows, protocolMinor, {
            lookSnapshot: lookSnap,
            arrivalWaits: waits,
          })
        : [];
    const held = new Set(
      [...waits].flatMap(([id, wait]) => (arrivalRefuses(wait, protocolMinor) ? [id] : [])),
    );
    // What To do says it waits on: the day asked on its page, or the mailbox's answer for an app that reads that.
    const waitsOn = new Map<string, 'arrival' | 'arrival_lookup'>();
    for (const id of held) {
      if (waits.get(id) !== 'lookup') {
        if (readsFinanceVatFiled(protocolMinor)) waitsOn.set(id, 'arrival');
      } else if (readsFinanceArrivalLookup(protocolMinor)) waitsOn.set(id, 'arrival_lookup');
    }

    // A supplier's drafts that wait on the suspense account for one plain choice show as that supplier's card instead,
    // for an app that shows the cards.
    const suppliers =
      readsFinanceSupplierChoice(protocolMinor) && !query.staging
        ? await loadSupplierCards(snapshot, burrowId, { adminId: query.administrationId })
        : null;
    // Placement always uses live `look` reasons and refusals even when an older app omits those fields on the wire.
    const draftFacts: TodoDraftFacts[] = drafts.map((d, idx) => {
      const row = gathered.draftRows[idx];
      if (!row || !lookSnap) return d;
      const look = evaluateDraftLook(row, lookSnap);
      return {
        ...d,
        origin: row.origin,
        lookReasons: look.reasons,
        refuses: look.refuses || held.has(d.id),
      };
    });

    const lineViews = gathered.lineRows.map((r) => toFinanceBankLine(r, protocolMinor));
    const toBookViews = lineViews.filter((l) => l.status === 'new' && !l.proposalId);

    // A bank line to book pays an invoice that waits when exactly one fits: the invoice is opened first. Lines naming
    // another of the business's own bank accounts, or before the first day / in a closed month, never pair, and nor do
    // documents from before the books: Whombat never books those, so a payment waiting for one would wait for good.
    const invoicesByAmount = byAmount(
      gathered.dossiers.filter((d) => !beforeTheBooks(d, boundsByAdmin)),
      (d) => (d.totalGross === null ? null : amountKey(d.administrationId, d.totalGross, d.currency)),
    );
    const relatedDossierOf = new Map<string, string>();
    const blockedBankLineIds = new Set<string>();
    for (const line of toBookViews) {
      const bounds = boundsByAdmin.get(line.administrationId);
      if (bounds && dayBlockedReason(line.bookingDate, bounds) !== null) {
        blockedBankLineIds.add(line.id);
        continue;
      }
      const id = relatedInvoice(
        line,
        invoicesByAmount.get(amountKey(line.administrationId, line.amount, line.currency)) ?? [],
        ownIbansByAdmin.get(line.administrationId),
      );
      if (id) relatedDossierOf.set(line.id, id);
    }

    // Pre-start dossiers without an edited/person/assistant draft are grouped once per business at minor 94+
    // (when not filtering to a single Inbox question reason), matching pre-start bank lines.
    const startDateByAdmin = new Map(adminStartRows.map((a) => [a.id, a.startDate]));
    const protectedBeforeStart = new Set(
      gathered.draftRows.flatMap((p) => (p.dossierId && !isUntouchedRuleDraft(p) ? [p.dossierId] : [])),
    );
    const askedDossiers = new Set(gathered.questions.map((q) => q.dossierId));
    const beforeStartByAdmin = new Map<string, DossierFacts[]>();
    const beforeStartIds = new Set<string>();
    if (ratesBeforeStartOn && !query.staging && !query.reason) {
      for (const d of gathered.dossiers) {
        if (!d.administrationId || d.setAside) continue;
        if (d.status === 'booked' || d.status === 'not_invoice' || d.status === 'duplicate') continue;
        if (d.status === 'new' && !d.problem && !askedDossiers.has(d.id)) continue;
        const startDate = startDateByAdmin.get(d.administrationId);
        if (!startDate || !isDateBeforeStart(d.issueDate, startDate)) continue;
        if (protectedBeforeStart.has(d.id)) continue;
        beforeStartIds.add(d.id);
        const list = beforeStartByAdmin.get(d.administrationId) ?? [];
        list.push(d);
        beforeStartByAdmin.set(d.administrationId, list);
      }
    }

    // The days each document books on, as the VAT return dates them: for the period filter and the next returns. One
    // from before its business's books books in none of them, also when someone's draft keeps it in *Needs a look*.
    const dossierDays: ReadonlyMap<string, DaySpan | null> =
      topWanted || period
        ? await dossierBookingDays(
            snapshot,
            gathered.dossiers,
            gathered.draftRows,
            waits,
            await burrowTimeZone(snapshot, burrowId),
          )
        : new Map();
    // One payment in one row (an app that reads it): a payment under the item or card that waits for it, and a group's
    // card in place of its rows.
    const onePaymentRow = readsFinanceOnePaymentRow(protocolMinor);
    // Open receipts and invoices the bank shows no payment of ask how they were paid (from the receipts minor).
    const asks =
      readsFinanceReceipts(protocolMinor) && !query.staging
        ? await loadItemAsks(snapshot, burrowId, { today: today ?? (await burrowToday(snapshot, burrowId)) })
        : [];
    const itemAsks = new Map(asks.map((a) => [a.place.key, a.ask]));
    const askFacts = asks.map(
      (a): TodoItemAskFacts => ({
        key: a.place.key,
        administrationId: a.place.administrationId ?? '',
        dossierId: a.ask.dossierId,
        date: a.place.date,
        ...(onePaymentRow && a.ask.paidBy ? { paymentLineId: a.ask.paidBy.id } : {}),
      }),
    );
    const placeFacts: TodoFacts = {
      questions: gathered.questions
        .filter((q) => !q.dossierId || q.reason === 'paid_by_other' || !beforeStartIds.has(q.dossierId))
        .map((q) => ({ ...toFinanceQuestion(q), bankLineDate: q.bankLineDate })),
      dossiers: gathered.dossiers.filter(
        (d) => !beforeStartIds.has(d.id) && !suppliers?.coveredDossiers.has(d.id),
      ),
      drafts: draftFacts.filter(
        (p) => (!p.dossierId || !beforeStartIds.has(p.dossierId)) && !suppliers?.covered.has(p.id),
      ),
      bankLines: lineViews,
      differences: gathered.differences.map(toFinanceDifference),
      ...(deadlinesOn
        ? {
            overdueInvoices,
            deadlines: deadlineReminders,
          }
        : {}),
      relatedDossierOf,
      blockedBankLineIds,
      // The bank lines' own list (an Inbox reminder's, the Bank tab's hints) keeps every line in its row.
      paymentsUnderInvoice: setupOn && query.only !== 'bank',
      itemAsks: askFacts,
      // The invoices a supplier's card stands for, so their payments wait under it.
      ...(onePaymentRow && suppliers
        ? {
            cardDossiers: gathered.dossiers.flatMap((d) =>
              suppliers.coveredDossiers.has(d.id) && d.administrationId && d.counterpartyId
                ? [
                    {
                      dossierId: d.id,
                      administrationId: d.administrationId,
                      date: d.issueDate,
                      card: `${d.administrationId}|${d.counterpartyId}`,
                    },
                  ]
                : [],
            ),
          }
        : {}),
    };
    const placed = placeTodo(placeFacts);
    const inScope = (adminId: string | null) =>
      query.staging ? adminId === null : query.administrationId ? adminId === query.administrationId : true;
    const inScopeSorted = (items: TodoPlace[]) => items.filter((i) => inScope(i.administrationId));
    const scoped = inScopeSorted(placed.items);
    // What the filter to a VAT period lists: a payment waits under its invoice only when the period holds the invoice,
    // else it has its own row there. Placed once per period asked for (the filter's, each next return's).
    const placedIn = new Map<PeriodKey, { items: TodoPlace[]; underCards: ReadonlyMap<string, number> }>();
    const placeIn = (p: PeriodKey) => {
      let found = placedIn.get(p);
      if (!found) {
        const out = placeTodo({ ...placeFacts, shows: (i) => booksInPeriod(i, p, dossierDays) });
        found = {
          items: inScopeSorted(out.items).filter((i) => booksInPeriod(i, p, dossierDays)),
          underCards: out.underCards,
        };
        placedIn.set(p, found);
      }
      return found;
    };
    const scopedIn = (p: PeriodKey): TodoPlace[] => placeIn(p).items;
    // Documents still being read aren't To do yet; the overview says how many there are.
    const reading = gathered.dossiers.filter(
      (d) => d.status === 'new' && !d.problem && !askedDossiers.has(d.id) && inScope(d.administrationId),
    ).length;
    const reasonOf = new Map(gathered.questions.map((q) => [q.id, q.reason]));
    // “Which business?” in groups: where the box's or staging's questions show (`businessGroupsOf` reads staging's).
    const groupsOn = readsBusinessGroups(protocolMinor) && !query.administrationId;
    // A group's card stands for its rows (an app that reads one payment in one row): its questions leave the counts,
    // and the list unless that is narrowed to one reason or a return's period, where the card doesn't show for them.
    const groupsHide = groupsOn && onePaymentRow;
    // “Which business?” in groups, on the first page of everything or of the choices, where staging's questions show;
    // not beside the filter to a VAT period: a group gathers documents of every period.
    const groupsSent =
      groupsOn &&
      !query.cursor &&
      !query.only &&
      !period &&
      (!query.group || query.group === 'choice') &&
      (!query.reason || query.reason === 'choose_administration');
    const allGroups = groupsHide || groupsSent ? await businessGroupsOf(snapshot, burrowId) : null;
    const groups = groupsSent ? allGroups : null;
    const grouped = new Set(
      groupsHide
        ? (allGroups ?? []).flatMap((g) =>
            g.members.slice(0, FINANCE_BUSINESS_GROUP_MAX).map((m) => m.dossierId),
          )
        : [],
    );
    const inGroup = (i: TodoPlace) =>
      i.kind === 'question' &&
      i.dossierId !== null &&
      grouped.has(i.dossierId) &&
      i.questionId !== null &&
      reasonOf.get(i.questionId) === 'choose_administration';
    const groupsStandIn = grouped.size > 0 && !query.reason && !period;
    const shown = (period ? scopedIn(period) : scoped).filter(
      (i) =>
        !(groupsStandIn && inGroup(i)) &&
        (!query.group || i.group === query.group) &&
        (!query.reason || (i.questionId !== null && reasonOf.get(i.questionId) === query.reason)) &&
        (!query.only ||
          (query.only === 'bank' && i.bankLineId !== null && i.questionId === null) ||
          (query.only === 'overdue' && i.kind === 'overdue_invoice') ||
          (query.only === 'deadlines' && i.kind === 'deadline')),
    );
    const page = todoPage(shown, query.cursor, query.limit);
    // A payment and the one invoice it pays: read only when the page has a row that can show one.
    const pairsWanted =
      readsFinancePaymentPairs(protocolMinor) &&
      ((groups?.length ?? 0) > 0 ||
        page.items.some(
          (i) =>
            i.kind === 'bank_line' ||
            (i.kind === 'draft' && i.group === 'ready') ||
            (onePaymentRow && i.kind === 'item' && Boolean(itemAsks.get(i.key)?.paidBy)) ||
            (i.questionId !== null && reasonOf.get(i.questionId) === 'choose_administration'),
        ));
    const pairs = pairsWanted
      ? await loadTodoPairs(snapshot, burrowId, gathered.complete, TODO_SCAN)
      : NO_PAIRS;
    // An invoice's draft that *Book* books as it is: the one a pair with its payment books first.
    const readyDraftOf = new Map(
      placed.items.flatMap((i) =>
        i.kind === 'draft' && i.group === 'ready' && i.dossierId && i.proposalId && i.bankLineId === null
          ? [[i.dossierId, i.proposalId] as const]
          : [],
      ),
    );
    const returns =
      topWanted && loadedDeadlines ? await nextReturns(snapshot, loadedDeadlines, todayDay) : null;
    // The invoices a supplier's card stands for still book in their return: its line counts them as documents, once
    // (a question about one is a row of the list already).
    const listedDossiers = new Set(scoped.flatMap((i) => (i.dossierId ? [i.dossierId] : [])));
    const coveredPlaces: TodoDatedPlace[] =
      returns && suppliers
        ? gathered.dossiers.flatMap((d) =>
            suppliers.coveredDossiers.has(d.id) && inScope(d.administrationId) && !listedDossiers.has(d.id)
              ? [documentPlace(d)]
              : [],
          )
        : [];
    let cards = suppliers?.cards;
    if (suppliers && period) {
      // The documents whose draft is Whombat's own, unchanged: those a choice on their supplier's card makes again.
      const untouched = new Set(
        gathered.draftRows.flatMap((p) =>
          p.dossierId && p.madeBy === 'rule' && !p.edited ? [p.dossierId] : [],
        ),
      );
      // A stopped business's document after its stop day, or undated, is routing's to move: no card's, as the cards
      // themselves read it.
      const stopped = await snapshot
        .select({ id: financeAdministrations.id, endedOn: financeAdministrations.endedOn })
        .from(financeAdministrations)
        .where(and(eq(financeAdministrations.burrowId, burrowId), isNotNull(financeAdministrations.endedOn)));
      const endedOn = new Map(stopped.map((a) => [a.id, a.endedOn]));
      cards = supplierCardsIn(
        suppliers,
        period,
        gathered.dossiers,
        dossierDays,
        (d) =>
          untouched.has(d.id) &&
          d.status === 'proposed' &&
          CHOICE_KINDS.has(d.kind) &&
          administrationActiveOn({ endedOn: endedOn.get(d.administrationId ?? '') ?? null }, d.issueDate),
      );
    }
    // How many payments wait under each supplier's card, as the list shows it (beside the filter, that period's).
    const underCards = period ? placeIn(period).underCards : placed.underCards;
    const withPayments = (list: FinanceSupplierCard[]): FinanceSupplierCard[] =>
      onePaymentRow
        ? list.map((c) => {
            const payments = underCards.get(`${c.administrationId}|${c.counterpartyId}`) ?? 0;
            return payments > 0 ? { ...c, payments } : c;
          })
        : list;
    const [items, strips, yearEnd, setup] = await Promise.all([
      fill(snapshot, burrowId, page.items, {
        gathered,
        drafts,
        toBookViews,
        ownAccounts,
        ownIbansByAdmin,
        ownTransfers,
        boundsByAdmin,
        allOpenItems,
        allAdminIds,
        draftAdminIds,
        lookSnap,
        protocolMinor,
        guards,
        waitsOn,
        deadlinesOn,
        overdueByKey,
        deadlineByKey,
        itemAsks,
        pairs,
        readyDraftOf,
        onePaymentRow,
      }),
      forms && !query.staging
        ? buildTodoStrips(snapshot, burrowId, scoped, draftFacts, rolesReady, protocolMinor)
        : undefined,
      readsFinanceYearEnd(protocolMinor) && today && !query.staging
        ? yearEndTodo(snapshot, burrowId, query.administrationId, today)
        : undefined,
      returns && loadedDeadlines
        ? setupList(snapshot, burrowId, loadedDeadlines, returns.next, returns.filed, todayDay)
        : undefined,
    ]);
    // The bank link's needs ride on the first page, for the business asked about (an app from before the link has no
    // place for them).
    const links =
      readsBankLink(protocolMinor) && !query.staging && !query.cursor
        ? await bankLinkNeeds(snapshot, burrowId, now, query.administrationId)
        : undefined;
    // Documents from before the books never book in one of their returns: not beside the period filter.
    const includeBeforeStart =
      ratesBeforeStartOn &&
      !query.staging &&
      !query.reason &&
      !query.only &&
      !period &&
      !query.cursor &&
      (!query.group || query.group === 'look');
    let beforeStart: FinanceTodoBeforeStart[] | undefined;
    if (includeBeforeStart) {
      const groupedAdmins = adminStartRows.filter((a) => (beforeStartByAdmin.get(a.id)?.length ?? 0) > 0);
      const sortedByAdmin = new Map<string, DossierFacts[]>();
      const summaryIds: string[] = [];
      for (const a of groupedAdmins) {
        const sorted = [...(beforeStartByAdmin.get(a.id) ?? [])].sort(
          (x, y) =>
            (x.issueDate ?? '').localeCompare(y.issueDate ?? '') ||
            x.createdAt.localeCompare(y.createdAt) ||
            x.id.localeCompare(y.id),
        );
        sortedByAdmin.set(a.id, sorted);
        for (const d of sorted.slice(0, 100)) summaryIds.push(d.id);
      }
      const loadedSummaries =
        summaryIds.length > 0
          ? await dossierSummaries(snapshot, burrowId, summaryIds, {
              receipts: readsFinanceReceipts(protocolMinor),
              beforeStart: true,
            })
          : [];
      const summaryMap = new Map(loadedSummaries.map((s) => [s.id, s]));
      beforeStart = groupedAdmins.map((a): FinanceTodoBeforeStart => {
        const list = sortedByAdmin.get(a.id) ?? [];
        return {
          administrationId: a.id,
          startDate: a.startDate,
          count: list.length,
          dossiers: list
            .slice(0, 100)
            .map((d) => summaryMap.get(d.id))
            .filter((s): s is FinanceDossierSummary => s !== undefined),
        };
      });
    }
    return {
      items,
      nextCursor: page.nextCursor,
      // A group's questions are counted as its card, which the app counts as one choice.
      counts: todoCounts(groupsHide ? scoped.filter((i) => !inGroup(i)) : scoped, reading),
      ...(strips !== undefined ? { strips } : {}),
      ...(yearEnd !== undefined ? { yearEnd } : {}),
      ...(links !== undefined ? { bankLinks: links } : {}),
      ...(cards && !query.cursor ? { supplierCards: withPayments(cards) } : {}),
      ...(groups ? { businessGroups: toBusinessGroups(groups, pairs.paymentOfDossier) } : {}),
      ...(setup !== undefined ? { setup: setup.slice(0, FINANCE_SETUP_MAX) } : {}),
      ...(returns
        ? {
            vatLines: vatLines(returns.next, (p) => [...scopedIn(p), ...coveredPlaces], dossierDays).slice(
              0,
              FINANCE_ADMINISTRATIONS_MAX,
            ),
          }
        : {}),
      ...(beforeStart !== undefined ? { beforeStart } : {}),
    };
  });
}

/** The page's items with their objects, line notes, draft account, routing hint, copy's original and other half. */
async function fill(
  db: Reader,
  burrowId: string,
  places: readonly TodoPlace[],
  ctx: {
    gathered: Awaited<ReturnType<typeof gather>>;
    drafts: readonly FinanceProposal[];
    toBookViews: readonly FinanceBankLine[];
    ownAccounts: Awaited<ReturnType<typeof ownBankAccounts>>;
    ownIbansByAdmin: ReadonlyMap<string, ReadonlyMap<string, string>>;
    ownTransfers: OwnTransferSnapshot | undefined;
    boundsByAdmin: Awaited<ReturnType<typeof postingBounds>>;
    allOpenItems: Awaited<ReturnType<typeof openItems>>;
    allAdminIds: readonly string[];
    draftAdminIds: readonly string[];
    lookSnap: Awaited<ReturnType<typeof loadLookSnapshot>> | undefined;
    protocolMinor: number | undefined;
    guards: boolean;
    /** What a held draft waits on, by proposal id, as the app reads it. */
    waitsOn: ReadonlyMap<string, 'arrival' | 'arrival_lookup'>;
    deadlinesOn: boolean;
    overdueByKey: ReadonlyMap<string, FinanceOverdueInvoice>;
    deadlineByKey: ReadonlyMap<string, FinanceDeadlineReminder>;
    itemAsks: ReadonlyMap<string, FinanceItemAsk>;
    pairs: TodoPairs;
    /** By dossier id: its draft when To do lists it ready to book. */
    readyDraftOf: ReadonlyMap<string, string>;
    /** Whether the app reads one payment in one row: an item's row then offers its payment's pair. */
    onePaymentRow: boolean;
  },
): Promise<FinanceTodoItem[]> {
  const { gathered, drafts, toBookViews, ownIbansByAdmin, protocolMinor, guards } = ctx;
  const dossierOf = new Map(gathered.dossiers.map((d) => [d.id, d]));
  const questionOf = new Map(gathered.questions.map((q) => [q.id, q]));
  const draftOf = new Map(drafts.map((p) => [p.id, p]));
  // How many drafts take from each item, by business and item: an invoice's draft shares its item with a credit note's.
  const draftsOnItem = new Map<string, number>();
  for (const d of drafts) {
    for (const ref of new Set(d.lines.flatMap((l) => (l.itemRef ? [l.itemRef] : [])))) {
      const k = `${d.administrationId}:${ref}`;
      draftsOnItem.set(k, (draftsOnItem.get(k) ?? 0) + 1);
    }
  }
  const differenceOf = new Map(gathered.differences.map((d) => [d.id, d]));
  const linesByAmount = byAmount(toBookViews, (l) => amountKey(l.administrationId, l.amount, l.currency));
  // A dossier's payment that waits, for a dossier and a question about one; a line's invoice was found while placing.
  const paymentOf = new Map<string, string>();
  for (const place of places) {
    if (place.kind !== 'dossier' && place.kind !== 'question') continue;
    const dossier = place.dossierId ? dossierOf.get(place.dossierId) : undefined;
    if (!dossier || dossier.totalGross === null || beforeTheBooks(dossier, ctx.boundsByAdmin)) continue;
    const pays = relatedPayment(
      dossier,
      linesByAmount.get(amountKey(dossier.administrationId, dossier.totalGross, dossier.currency)) ??
        ([] as TodoPaymentFacts[]),
      dossier.administrationId ? ownIbansByAdmin.get(dossier.administrationId) : undefined,
    );
    if (pays) paymentOf.set(dossier.id, pays);
  }
  const duplicateOf = (place: TodoPlace) => {
    const question = place.questionId ? questionOf.get(place.questionId) : undefined;
    if (question?.reason !== 'possible_duplicate' || !place.dossierId) return null;
    return dossierOf.get(place.dossierId)?.duplicateOf ?? null;
  };
  const pairPlans = new Map<string, PairPlan>();
  const paidFrom = new Map<string, { administrationId: string; bankLineId: string }>();
  for (const place of places) {
    const plan = planPair(place, ctx, dossierOf, draftOf, draftsOnItem);
    if (plan) pairPlans.set(place.key, plan);
    const question = place.questionId ? questionOf.get(place.questionId) : undefined;
    const pay =
      question?.reason === 'choose_administration' && place.dossierId
        ? ctx.pairs.paymentOfDossier.get(place.dossierId)
        : undefined;
    if (pay) paidFrom.set(place.key, pay);
  }
  const dossierIds = new Set<string>();
  const lineIds = new Set<string>();
  const pageDraftAdminIds = new Set<string>();
  for (const plan of pairPlans.values()) {
    lineIds.add(plan.bankLineId);
    if (plan.dossierId) dossierIds.add(plan.dossierId);
  }
  for (const pay of paidFrom.values()) lineIds.add(pay.bankLineId);
  for (const place of places) {
    if (place.dossierId) dossierIds.add(place.dossierId);
    if (place.relatedDossierId) dossierIds.add(place.relatedDossierId);
    const original = duplicateOf(place);
    if (original) dossierIds.add(original);
    if (place.bankLineId) lineIds.add(place.bankLineId);
    const pays = place.dossierId ? paymentOf.get(place.dossierId) : undefined;
    if (pays) lineIds.add(pays);
    if (place.proposalId) {
      const p = draftOf.get(place.proposalId);
      if (p) pageDraftAdminIds.add(p.administrationId);
    }
  }
  const lineRowOf = new Map<string, BankLineRow>(gathered.lineRows.map((l) => [l.id, l]));
  // A question's bank line can be one that doesn't wait any more (booked or set aside after the question was asked).
  const missing = [...lineIds].filter((id) => !lineRowOf.has(id));
  if (missing.length > 0) {
    const rows = await db
      .select()
      .from(financeBankLines)
      .where(and(eq(financeBankLines.burrowId, burrowId), inArray(financeBankLines.id, missing)));
    for (const row of rows) lineRowOf.set(row.id, row);
  }
  const pageLineRows = [...lineIds].flatMap((id) => {
    const row = lineRowOf.get(id);
    return row ? [row] : [];
  });

  const paysItem = readsFinancePaysItem(protocolMinor);
  const answersOn = readsFinanceAnswers(protocolMinor);
  const noDraftReasonOn = readsFinanceNoDraftReason(protocolMinor);
  const readyDossierIds = noDraftReasonOn
    ? places.flatMap((place) =>
        place.kind === 'dossier' && place.dossierId && dossierOf.get(place.dossierId)?.status === 'ready'
          ? [place.dossierId]
          : [],
      )
    : [];
  // What To do read of own accounts covers its own businesses only: a payment “Which business?” shows from another
  // business reads that business's itself.
  const ownRead = pageLineRows.every((l) => ctx.allAdminIds.includes(l.adminId))
    ? ctx.ownAccounts
    : undefined;
  const [summariesList, notesByLine, canPaysByLine, answerFlagsByLine, accountRows, readyDetails] =
    await Promise.all([
      dossierSummaries(db, burrowId, [...dossierIds], {
        receipts: readsFinanceReceipts(protocolMinor),
        beforeStart: readsFinanceRatesBeforeStart(protocolMinor),
      }),
      guards && pageLineRows.length > 0
        ? computeBankLineNotes(db, burrowId, pageLineRows, {
            ownAccounts: ctx.ownAccounts,
            ownTransfers: ctx.ownTransfers,
            boundsByAdmin: ctx.boundsByAdmin,
            openItems: ctx.allOpenItems,
            openItemAdminIds: new Set(ctx.allAdminIds),
            ...(ctx.lookSnap
              ? { reservations: ctx.lookSnap.reservations, reservationAdminIds: new Set(ctx.draftAdminIds) }
              : {}),
          })
        : new Map(),
      paysItem && pageLineRows.length > 0
        ? computeCanPaysItem(db, burrowId, pageLineRows, {
            ownAccounts: ownRead,
            boundsByAdmin: ctx.boundsByAdmin,
          })
        : null,
      answersOn && pageLineRows.length > 0
        ? computeBankAnswerFlags(db, burrowId, pageLineRows, {
            ownAccounts: ownRead,
            boundsByAdmin: ctx.boundsByAdmin,
          })
        : null,
      guards && pageDraftAdminIds.size > 0
        ? db
            .select({
              adminId: financeAccounts.adminId,
              code: financeAccounts.code,
              name: financeAccounts.name,
              type: financeAccounts.type,
              role: financeAccounts.role,
            })
            .from(financeAccounts)
            .where(inArray(financeAccounts.adminId, [...pageDraftAdminIds]))
        : [],
      readyDossierIds.length > 0
        ? readyDossierTodoDetails(db, burrowId, readyDossierIds, {
            suggestReceiptRates: readsFinanceRatesBeforeStart(protocolMinor),
          })
        : { reasons: new Map(), suggestedRates: new Map() },
    ]);
  const noDraftByDossier = readyDetails.reasons;
  const suggestedRateByDossier = readyDetails.suggestedRates;

  const accountsByAdmin = new Map<string, Map<string, AccountSummary>>();
  for (const a of accountRows) {
    const chart = accountsByAdmin.get(a.adminId) ?? new Map<string, AccountSummary>();
    chart.set(a.code, { code: a.code, name: a.name, type: a.type, role: a.role });
    accountsByAdmin.set(a.adminId, chart);
  }
  const lineOf = new Map<string, FinanceBankLine>();
  for (const row of pageLineRows) {
    lineOf.set(
      row.id,
      toFinanceBankLine(
        row,
        protocolMinor,
        guards ? (notesByLine.get(row.id) ?? []) : undefined,
        canPaysByLine?.get(row.id),
        answerFlagsByLine?.get(row.id),
      ),
    );
  }
  const summaries = new Map(summariesList.map((s) => [s.id, s]));
  const summary = (id: string | null): FinanceDossierSummary | null =>
    id ? (summaries.get(id) ?? null) : null;
  const bankLine = (id: string | null): FinanceBankLine | null => (id ? (lineOf.get(id) ?? null) : null);

  const after = readsFinanceReceipts(protocolMinor) ? paymentsAfter(drafts) : new Map();
  return places.map((place): FinanceTodoItem => {
    const question = place.questionId ? questionOf.get(place.questionId) : undefined;
    const dossier = place.dossierId ? dossierOf.get(place.dossierId) : undefined;
    const proposal: FinanceProposal | null = place.proposalId
      ? (draftOf.get(place.proposalId) ?? null)
      : null;
    const difference = place.differenceId ? differenceOf.get(place.differenceId) : undefined;
    const pays = place.dossierId ? (paymentOf.get(place.dossierId) ?? null) : null;
    const plan = pairPlans.get(place.key);
    const pairLine = plan ? bankLine(plan.bankLineId) : null;
    const pair: FinanceTodoPair | null =
      plan && pairLine
        ? { bankLine: pairLine, dossier: summary(plan.dossierId), proposal: plan.proposal, item: plan.item }
        : null;
    const payer = paidFrom.get(place.key);
    const payerLine = payer ? bankLine(payer.bankLineId) : null;
    const related =
      place.relatedDossierId !== null
        ? { dossier: summary(place.relatedDossierId), bankLine: null }
        : pays !== null && (place.kind === 'dossier' || place.kind === 'question')
          ? { dossier: null, bankLine: bankLine(pays) }
          : null;
    return {
      key: place.key,
      group: place.group,
      kind: place.kind,
      administrationId: place.administrationId,
      date: place.date,
      question: question ? toFinanceQuestion(question) : null,
      dossier: summary(place.dossierId),
      bankLine: bankLine(place.bankLineId),
      proposal,
      difference: difference ? toFinanceDifference(difference) : null,
      checksOk: dossier ? dossier.checksOk : null,
      suggestedAdministrationId:
        question?.reason === 'choose_administration' && dossier
          ? suggestedBusiness(dossier.routing, payerLine ? (payer?.administrationId ?? null) : null)
          : null,
      duplicateOf: summary(duplicateOf(place)),
      related: related && (related.dossier || related.bankLine) ? related : null,
      ...(place.proposalId !== null && ctx.waitsOn.has(place.proposalId)
        ? { waitsOn: ctx.waitsOn.get(place.proposalId) }
        : {}),
      ...(guards
        ? {
            draftAccount: proposal
              ? pickDraftAccount(proposal, accountsByAdmin.get(proposal.administrationId))
              : null,
          }
        : {}),
      ...(ctx.deadlinesOn && place.kind === 'overdue_invoice'
        ? { overdueInvoice: ctx.overdueByKey.get(place.key) ?? null }
        : {}),
      ...(ctx.deadlinesOn && place.kind === 'deadline'
        ? { deadline: ctx.deadlineByKey.get(place.key) ?? null }
        : {}),
      ...(place.kind === 'item' && ctx.itemAsks.has(place.key)
        ? { itemAsk: ctx.itemAsks.get(place.key) as FinanceItemAsk }
        : {}),
      ...(place.group === 'ready' && proposal && after.has(proposal.id)
        ? { bookAfter: after.get(proposal.id) }
        : {}),
      ...(place.kind === 'dossier' && place.dossierId && noDraftByDossier.has(place.dossierId)
        ? { noDraftReason: noDraftByDossier.get(place.dossierId) }
        : {}),
      ...(place.kind === 'dossier' && place.dossierId && suggestedRateByDossier.has(place.dossierId)
        ? { suggestedRate: suggestedRateByDossier.get(place.dossierId) }
        : {}),
      ...(pair ? { pair } : {}),
      ...(place.paymentsHere ? { paymentsHere: place.paymentsHere } : {}),
      ...(payer && payerLine
        ? { paidFrom: { administrationId: payer.administrationId, bankLine: payerLine } }
        : {}),
    };
  });
}
