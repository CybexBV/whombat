/**
 * `finance.todo` (docs/architecture/finance.md, To do): everything that waits for the owner in one list, one item per
 * subject, grouped by the effort it asks. The server reads what waits in the whole box (open questions, dossiers not
 * settled, drafts with their problems, bank lines to book, open differences), each kind at most `TODO_SCAN` rows, oldest
 * first; core's `placeTodo` decides each item's group and what hides what; then the business asked for is kept and the
 * page cut. Only the page's items are filled in with their objects and their other half (`related`). Reads only, in
 * one snapshot, so a draft approved meanwhile is in all of it or in none.
 */
import type {
  DossierKind,
  DossierStatus,
  FieldCheck,
  FinanceBankLine,
  FinanceDossierSummary,
  FinanceProposal,
  FinanceRouting,
  FinanceTodoItem,
  QuestionReason,
  TodoGroup,
} from '@whombat/core';
import type { FinanceTodoList } from '@whombat/core/contracts';
import {
  placeTodo,
  relatedInvoice,
  relatedPayment,
  type TodoInvoiceFacts,
  type TodoPaymentFacts,
  type TodoPlace,
  todoCounts,
  todoPage,
} from '@whombat/core/finance';
import { and, asc, eq, inArray, or, sql } from 'drizzle-orm';
import type { Db, Tx } from '../db/client';
import {
  financeBankLines,
  financeCounterparties,
  financeDifferences,
  financeDossiers,
  financeProposals,
  financeQuestions,
} from '../db/schema/index';
import { ownAccountIbansMap, ownBankAccounts } from './bank/own-accounts';
import { toFinanceBankLine } from './bank/views';
import { withProblems } from './booking/proposals';
import { SALES_KINDS, toFinanceQuestion } from './documents/views';
import { dossierSummaries } from './reads';
import { inSnapshot } from './reports/balances';
import { toFinanceDifference } from './reports/comparison';

type Reader = Db | Tx;

/**
 * The most rows of each kind To do reads (questions, dossiers, drafts, bank lines, differences), the oldest first: a
 * bound on every read, far above what an owner works through. Past it the newest wait until older ones are done.
 */
export const TODO_SCAN = 5_000;

/** The dossiers that wait for someone (or for their draft); settled ones never show. */
const WAITING_DOSSIERS: DossierStatus[] = ['new', 'needs_review', 'ready', 'proposed', 'error'];

interface TodoQuery {
  administrationId?: string | undefined;
  staging?: boolean | undefined;
  group?: TodoGroup | undefined;
  reason?: QuestionReason | undefined;
  cursor?: string | undefined;
  limit: number;
}

/** A dossier as To do weighs it: its status, checks and what a payment of it would name. */
interface DossierFacts extends TodoInvoiceFacts {
  issueDate: string | null;
  createdAt: string;
  checksOk: boolean;
  problem: boolean;
  routing: FinanceRouting | null;
  duplicateOf: string | null;
}

/** What waits in the box, each kind bounded, read in one snapshot. */
async function gather(db: Reader, burrowId: string) {
  const f = financeDossiers.fields;
  const [questions, dossierRows, draftRows, lineRows, differenceRows] = await Promise.all([
    db
      .select()
      .from(financeQuestions)
      .where(and(eq(financeQuestions.burrowId, burrowId), eq(financeQuestions.status, 'open')))
      .orderBy(asc(financeQuestions.createdAt), asc(financeQuestions.id))
      .limit(TODO_SCAN),
    // Only what To do and a payment's match need: an invoice's lines and text stay where they are.
    db
      .select({
        id: financeDossiers.id,
        adminId: financeDossiers.adminId,
        status: financeDossiers.status,
        kind: financeDossiers.kind,
        checks: financeDossiers.checks,
        problem: financeDossiers.problem,
        setAsideAt: financeDossiers.setAsideAt,
        routing: financeDossiers.routing,
        duplicateOf: financeDossiers.duplicateOf,
        createdAt: financeDossiers.createdAt,
        issueDate: sql<string | null>`${f}->>'issueDate'`,
        invoiceNumber: sql<string | null>`${f}->>'invoiceNumber'`,
        currency: sql<string | null>`${f}->>'currency'`,
        paymentReference: sql<string | null>`${f}->>'paymentReference'`,
        total: sql<string | null>`coalesce(${f}->>'totalGross', ${f}->>'amountDue')`,
        buyer: sql<string | null>`${f}->'buyer'->>'name'`,
        supplier: sql<string | null>`${f}->'supplier'->>'name'`,
        party: financeCounterparties.name,
        ibans: financeCounterparties.ibans,
      })
      .from(financeDossiers)
      .leftJoin(financeCounterparties, eq(financeCounterparties.id, financeDossiers.counterpartyId))
      .where(
        and(
          eq(financeDossiers.burrowId, burrowId),
          or(
            inArray(financeDossiers.status, WAITING_DOSSIERS),
            // A copy waits only through its question; it is read so the question has its day.
            sql`exists (select 1 from ${financeQuestions} q where q.dossier_id = ${financeDossiers.id} and q.status = 'open')`,
          ),
        ),
      )
      .orderBy(asc(financeDossiers.createdAt), asc(financeDossiers.id))
      .limit(TODO_SCAN),
    db
      .select()
      .from(financeProposals)
      .where(and(eq(financeProposals.burrowId, burrowId), eq(financeProposals.status, 'draft')))
      .orderBy(asc(financeProposals.entryDate), asc(financeProposals.id))
      .limit(TODO_SCAN),
    db
      .select()
      .from(financeBankLines)
      .where(
        and(eq(financeBankLines.burrowId, burrowId), inArray(financeBankLines.status, ['new', 'proposed'])),
      )
      .orderBy(asc(financeBankLines.bookingDate), asc(financeBankLines.id))
      .limit(TODO_SCAN),
    db
      .select()
      .from(financeDifferences)
      .where(and(eq(financeDifferences.burrowId, burrowId), eq(financeDifferences.status, 'open')))
      .orderBy(asc(financeDifferences.periodKey), asc(financeDifferences.id))
      .limit(TODO_SCAN),
  ]);
  const dossiers = dossierRows.map((d): DossierFacts => {
    const total = d.total !== null && /^-?\d+$/.test(d.total) ? Number(d.total) : null;
    return {
      id: d.id,
      administrationId: d.adminId,
      status: d.status as DossierStatus,
      kind: d.kind as DossierKind,
      issueDate: d.issueDate && /^\d{4}-\d{2}-\d{2}$/.test(d.issueDate) ? d.issueDate : null,
      createdAt: d.createdAt.toISOString(),
      checksOk: (d.checks as FieldCheck[]).every((c) => c.ok),
      problem: d.problem !== null,
      setAside: d.setAsideAt !== null,
      totalGross: total !== null && Number.isSafeInteger(total) ? total : null,
      currency: d.currency,
      invoiceNumber: d.invoiceNumber,
      paymentReference: d.paymentReference,
      counterpartyName: d.party ?? (SALES_KINDS.has(d.kind) ? d.buyer : d.supplier),
      counterpartyIbans: d.ibans ?? [],
      routing: d.routing,
      duplicateOf: d.duplicateOf,
    };
  });
  return {
    questions,
    dossiers,
    drafts: await withProblems(db, draftRows),
    lines: lineRows.map(toFinanceBankLine),
    differences: differenceRows,
  };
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

export async function financeTodo(db: Db, burrowId: string, query: TodoQuery): Promise<FinanceTodoList> {
  return inSnapshot(db, async (snapshot) => {
    const facts = await gather(snapshot, burrowId);
    // A bank line to book pays an invoice that waits when exactly one fits: the invoice is opened first. Lines naming
    // another of the business's own bank accounts are never shown beside an unbooked document.
    const toBook = facts.lines.filter((l) => l.status === 'new' && !l.proposalId);
    const ownAccounts = await ownBankAccounts(snapshot, [...new Set(toBook.map((l) => l.administrationId))]);
    const ownIbansByAdmin = new Map(
      [...ownAccounts.keys()].map((adminId) => [adminId, ownAccountIbansMap(ownAccounts, adminId)]),
    );
    const invoicesByAmount = byAmount(facts.dossiers, (d) =>
      d.totalGross === null ? null : amountKey(d.administrationId, d.totalGross, d.currency),
    );
    const relatedDossierOf = new Map<string, string>();
    for (const line of toBook) {
      const id = relatedInvoice(
        line,
        invoicesByAmount.get(amountKey(line.administrationId, line.amount, line.currency)) ?? [],
        ownIbansByAdmin.get(line.administrationId),
      );
      if (id) relatedDossierOf.set(line.id, id);
    }
    const placed = placeTodo({
      questions: facts.questions.map(toFinanceQuestion),
      dossiers: facts.dossiers,
      drafts: facts.drafts,
      bankLines: facts.lines,
      differences: facts.differences.map(toFinanceDifference),
      relatedDossierOf,
    });
    const inScope = (adminId: string | null) =>
      query.staging ? adminId === null : query.administrationId ? adminId === query.administrationId : true;
    const scoped = placed.items.filter((i) => inScope(i.administrationId));
    // Documents still being read aren't To do yet; the overview says how many there are.
    const asked = new Set(facts.questions.map((q) => q.dossierId));
    const reading = facts.dossiers.filter(
      (d) => d.status === 'new' && !d.problem && !asked.has(d.id) && inScope(d.administrationId),
    ).length;
    const reasonOf = new Map(facts.questions.map((q) => [q.id, q.reason]));
    const shown = scoped.filter(
      (i) =>
        (!query.group || i.group === query.group) &&
        (!query.reason || (i.questionId !== null && reasonOf.get(i.questionId) === query.reason)),
    );
    const page = todoPage(shown, query.cursor, query.limit);
    return {
      items: await fill(snapshot, burrowId, page.items, facts, toBook, ownIbansByAdmin),
      nextCursor: page.nextCursor,
      counts: todoCounts(scoped, reading),
    };
  });
}

/** The page's items with their objects, the business a routing question leans to, a copy's original and the other half. */
async function fill(
  db: Reader,
  burrowId: string,
  places: readonly TodoPlace[],
  facts: Awaited<ReturnType<typeof gather>>,
  toBook: readonly FinanceBankLine[],
  ownIbansByAdmin: ReadonlyMap<string, ReadonlyMap<string, string>>,
): Promise<FinanceTodoItem[]> {
  const dossierOf = new Map(facts.dossiers.map((d) => [d.id, d]));
  const questionOf = new Map(facts.questions.map((q) => [q.id, q]));
  const draftOf = new Map(facts.drafts.map((p) => [p.id, p]));
  const differenceOf = new Map(facts.differences.map((d) => [d.id, d]));
  const linesByAmount = byAmount(toBook, (l) => amountKey(l.administrationId, l.amount, l.currency));
  // A dossier's payment that waits, for a dossier and a question about one; a line's invoice was found while placing.
  const paymentOf = new Map<string, string>();
  for (const place of places) {
    if (place.kind !== 'dossier' && place.kind !== 'question') continue;
    const dossier = place.dossierId ? dossierOf.get(place.dossierId) : undefined;
    if (!dossier || dossier.totalGross === null) continue;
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
  const dossierIds = new Set<string>();
  const lineIds = new Set<string>();
  for (const place of places) {
    if (place.dossierId) dossierIds.add(place.dossierId);
    if (place.relatedDossierId) dossierIds.add(place.relatedDossierId);
    const original = duplicateOf(place);
    if (original) dossierIds.add(original);
    if (place.bankLineId) lineIds.add(place.bankLineId);
    const pays = place.dossierId ? paymentOf.get(place.dossierId) : undefined;
    if (pays) lineIds.add(pays);
  }
  const lineOf = new Map(facts.lines.map((l) => [l.id, l]));
  // A question's bank line can be one that doesn't wait any more (booked or set aside after the question was asked).
  const missing = [...lineIds].filter((id) => !lineOf.has(id));
  if (missing.length > 0) {
    const rows = await db
      .select()
      .from(financeBankLines)
      .where(and(eq(financeBankLines.burrowId, burrowId), inArray(financeBankLines.id, missing)));
    for (const row of rows) lineOf.set(row.id, toFinanceBankLine(row));
  }
  const summaries = new Map((await dossierSummaries(db, burrowId, [...dossierIds])).map((s) => [s.id, s]));
  const summary = (id: string | null): FinanceDossierSummary | null =>
    id ? (summaries.get(id) ?? null) : null;
  const bankLine = (id: string | null): FinanceBankLine | null => (id ? (lineOf.get(id) ?? null) : null);

  return places.map((place): FinanceTodoItem => {
    const question = place.questionId ? questionOf.get(place.questionId) : undefined;
    const dossier = place.dossierId ? dossierOf.get(place.dossierId) : undefined;
    const proposal: FinanceProposal | null = place.proposalId
      ? (draftOf.get(place.proposalId) ?? null)
      : null;
    const difference = place.differenceId ? differenceOf.get(place.differenceId) : undefined;
    const pays = place.dossierId ? (paymentOf.get(place.dossierId) ?? null) : null;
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
        question?.reason === 'choose_administration' && dossier ? leansTo(dossier.routing) : null,
      duplicateOf: summary(duplicateOf(place)),
      related: related && (related.dossier || related.bankLine) ? related : null,
    };
  });
}
