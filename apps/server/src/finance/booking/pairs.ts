/**
 * Finance's double check on costs (release C2's check, docs/architecture/finance.md): a draft that books a payment as a
 * cost waits while a purchase document of the same party has exactly its amount within the document window, and so
 * does that document's own draft while the payment's cost booking stands (pending or posted), until the owner says
 * *Different purchase* or *Same purchase* (`finance_purchase_pairs`). The live `look` names it (`same_purchase`) and
 * approval refuses it (`same_purchase`) from this one reading, so the two never disagree. An amount-only pair holds
 * nothing (`reports/accountant-pairs.ts` lists it for the accountant).
 */
import type { DossierKind, FinanceDate, InvoiceFields, JsonObject, SamePurchaseReason } from '@whombat/core';
import {
  addDays,
  type CostBookingAccount,
  costBookingOf,
  isPurchasePairKind,
  type PairDocumentFacts,
  type PairLineFacts,
  purchasePairOf,
} from '@whombat/core/finance';
import { and, eq, gte, inArray, isNull, lte, ne, notInArray, or, sql } from 'drizzle-orm';
import type { Db, Tx } from '../../db/client';
import {
  financeAccounts,
  financeBankAccounts,
  financeBankLines,
  financeCounterparties,
  financeDossiers,
  financeProposals,
  financePurchasePairs,
} from '../../db/schema/index';
import { financeError } from '../module';
import type { ProposalRow } from '../views';
import { dayBlockedReason, type PostingBounds, postingBounds } from './facts';

type Reader = Db | Tx;

const PAIR_KINDS = ['purchase_invoice', 'receipt', 'purchase_credit_note'] as const;
const PENDING = ['draft', 'approved'] as const;
/** The window a document's date is searched in, from a payment's day (the inverse of C1's document window). */
const WINDOW_BACK_DAYS = 60;
const WINDOW_AHEAD_DAYS = 14;

export type PairDraft = Pick<
  ProposalRow,
  'id' | 'adminId' | 'dossierId' | 'bankLineId' | 'kind' | 'status' | 'version' | 'entryDate' | 'lines'
>;

type LineRow = Pick<
  typeof financeBankLines.$inferSelect,
  | 'id'
  | 'adminId'
  | 'bankAccountId'
  | 'bookingDate'
  | 'amount'
  | 'currency'
  | 'counterpartyName'
  | 'counterpartyIban'
  | 'description'
  | 'endToEndId'
  | 'status'
>;

/** A live purchase document as the check reads it. */
export interface PairDocument {
  id: string;
  adminId: string;
  kind: (typeof PAIR_KINDS)[number];
  status: string;
  version: number;
  facts: PairDocumentFacts;
}

/** A cost booking of a bank line: a pending draft, or the posted draft of an entry that stands. */
export interface PairCostBooking {
  proposalId: string;
  version: number;
  posted: boolean;
  entryId: string | null;
  entryDate: FinanceDate;
  simple: boolean;
}

const lineCols = {
  id: financeBankLines.id,
  adminId: financeBankLines.adminId,
  bankAccountId: financeBankLines.bankAccountId,
  bookingDate: financeBankLines.bookingDate,
  amount: financeBankLines.amount,
  currency: financeBankLines.currency,
  counterpartyName: financeBankLines.counterpartyName,
  counterpartyIban: financeBankLines.counterpartyIban,
  description: financeBankLines.description,
  endToEndId: financeBankLines.endToEndId,
  status: financeBankLines.status,
};

export function pairLineFacts(line: LineRow): PairLineFacts {
  return {
    amount: line.amount,
    currency: line.currency,
    bookingDate: line.bookingDate,
    counterpartyName: line.counterpartyName,
    counterpartyIban: line.counterpartyIban,
    description: line.description,
    endToEndId: line.endToEndId,
  };
}

/** A document's facts for the check: its fields, its party's name and known IBANs, its date or the day it came. */
export function pairDocumentOf(row: {
  id: string;
  adminId: string | null;
  kind: string;
  status: string;
  version: number;
  fields: InvoiceFields;
  createdAt: Date;
  cpName: string | null;
  cpIbans: string[] | null;
}): PairDocument | null {
  if (!row.adminId || !isPurchasePairKind(row.kind)) return null;
  const f = row.fields;
  return {
    id: row.id,
    adminId: row.adminId,
    kind: row.kind,
    status: row.status,
    version: row.version,
    facts: {
      kind: row.kind as DossierKind,
      totalGross: f.totalGross ?? null,
      currency: f.currency ?? null,
      date: f.issueDate ?? row.createdAt.toISOString().slice(0, 10),
      counterpartyName: row.cpName ?? f.supplier?.name ?? null,
      counterpartyIbans: [...(row.cpIbans ?? []), ...(f.supplier?.iban ? [f.supplier.iban] : [])],
      invoiceNumber: f.invoiceNumber ?? null,
      paymentReference: f.paymentReference ?? null,
    },
  };
}

const docCols = {
  id: financeDossiers.id,
  adminId: financeDossiers.adminId,
  kind: financeDossiers.kind,
  status: financeDossiers.status,
  version: financeDossiers.version,
  fields: financeDossiers.fields,
  createdAt: financeDossiers.createdAt,
  setAsideAt: financeDossiers.setAsideAt,
  cpName: financeCounterparties.name,
  cpIbans: financeCounterparties.ibans,
};

/** Live purchase documents of the businesses whose total is one of `amounts`. */
export async function pairDocumentsByAmount(
  db: Reader,
  adminIds: readonly string[],
  amounts: readonly number[],
): Promise<PairDocument[]> {
  if (adminIds.length === 0 || amounts.length === 0) return [];
  const gross = sql`(case when jsonb_typeof(${financeDossiers.fields}->'totalGross') = 'number' then (${financeDossiers.fields}->>'totalGross')::numeric end)`;
  const rows = await db
    .select(docCols)
    .from(financeDossiers)
    .leftJoin(financeCounterparties, eq(financeCounterparties.id, financeDossiers.counterpartyId))
    .where(
      and(
        inArray(financeDossiers.adminId, [...adminIds]),
        inArray(financeDossiers.kind, [...PAIR_KINDS]),
        notInArray(financeDossiers.status, ['duplicate', 'not_invoice']),
        isNull(financeDossiers.setAsideAt),
        sql`${gross} in (${sql.join(
          amounts.map((a) => sql`${Math.abs(a)}`),
          sql`, `,
        )})`,
      ),
    )
    .orderBy(financeDossiers.createdAt, financeDossiers.id);
  return rows.flatMap((r) => pairDocumentOf(r) ?? []);
}

/** What the cost-booking test needs per business: the chart by code and the codes that hold a bank account. */
export interface PairCharts {
  accounts: Map<string, Map<string, CostBookingAccount>>;
  bankLedgerCodes: Map<string, Set<string>>;
  /** Bank account id → the code of its ledger account. */
  bankCodeOf: Map<string, string>;
}

export async function loadPairCharts(db: Reader, adminIds: readonly string[]): Promise<PairCharts> {
  const out: PairCharts = { accounts: new Map(), bankLedgerCodes: new Map(), bankCodeOf: new Map() };
  if (adminIds.length === 0) return out;
  const [accounts, banks] = await Promise.all([
    db
      .select({
        id: financeAccounts.id,
        adminId: financeAccounts.adminId,
        code: financeAccounts.code,
        type: financeAccounts.type,
        role: financeAccounts.role,
      })
      .from(financeAccounts)
      .where(inArray(financeAccounts.adminId, [...adminIds])),
    db
      .select({
        id: financeBankAccounts.id,
        adminId: financeBankAccounts.adminId,
        accountId: financeBankAccounts.accountId,
      })
      .from(financeBankAccounts)
      .where(inArray(financeBankAccounts.adminId, [...adminIds])),
  ]);
  const codeById = new Map(accounts.map((a) => [a.id, a.code]));
  for (const a of accounts) {
    const map = out.accounts.get(a.adminId) ?? new Map<string, CostBookingAccount>();
    map.set(a.code, { code: a.code, type: a.type, role: a.role });
    out.accounts.set(a.adminId, map);
  }
  for (const b of banks) {
    const code = codeById.get(b.accountId);
    if (!code) continue;
    out.bankCodeOf.set(b.id, code);
    const set = out.bankLedgerCodes.get(b.adminId) ?? new Set<string>();
    set.add(code);
    out.bankLedgerCodes.set(b.adminId, set);
  }
  return out;
}

/** Whether a bank draft books its line as a cost, and whether simply. */
export function costShapeOf(
  draft: Pick<PairDraft, 'adminId' | 'lines'>,
  line: Pick<LineRow, 'bankAccountId'>,
  charts: PairCharts,
): { simple: boolean } | null {
  const bankCode = charts.bankCodeOf.get(line.bankAccountId);
  if (!bankCode) return null;
  return costBookingOf(
    draft.lines,
    bankCode,
    charts.accounts.get(draft.adminId) ?? new Map(),
    charts.bankLedgerCodes.get(draft.adminId) ?? new Set(),
  );
}

/** The cost bookings that stand on lines: pending drafts and posted drafts whose entry isn't reversed. */
export async function costBookingsOn(
  db: Reader,
  lines: readonly LineRow[],
  charts: PairCharts,
): Promise<Map<string, PairCostBooking>> {
  const out = new Map<string, PairCostBooking>();
  if (lines.length === 0) return out;
  const byId = new Map(lines.map((l) => [l.id, l]));
  const rows = await db
    .select({
      id: financeProposals.id,
      adminId: financeProposals.adminId,
      bankLineId: financeProposals.bankLineId,
      kind: financeProposals.kind,
      status: financeProposals.status,
      version: financeProposals.version,
      entryId: financeProposals.entryId,
      entryDate: financeProposals.entryDate,
      lines: financeProposals.lines,
    })
    .from(financeProposals)
    .where(
      and(
        inArray(financeProposals.bankLineId, [...byId.keys()]),
        or(
          inArray(financeProposals.status, [...PENDING]),
          and(
            eq(financeProposals.status, 'posted'),
            sql`not exists (select 1 from finance_entries rev where rev.reverses_entry_id = ${financeProposals.entryId})`,
          ),
        ),
      ),
    )
    .orderBy(financeProposals.createdAt, financeProposals.id);
  for (const p of rows) {
    const line = p.bankLineId ? byId.get(p.bankLineId) : undefined;
    if (!line || p.kind !== 'bank') continue;
    const shape = costShapeOf(p, line, charts);
    if (!shape) continue;
    out.set(line.id, {
      proposalId: p.id,
      version: p.version,
      posted: p.status === 'posted',
      entryId: p.entryId,
      entryDate: p.entryDate,
      simple: shape.simple,
    });
  }
  return out;
}

/** Bank lines of the businesses with one of `amounts` (either sign) dated within `[from, to]`, not set aside. */
async function pairLinesByAmount(
  db: Reader,
  adminIds: readonly string[],
  amounts: readonly number[],
  from: FinanceDate,
  to: FinanceDate,
): Promise<LineRow[]> {
  if (adminIds.length === 0 || amounts.length === 0) return [];
  return db
    .select(lineCols)
    .from(financeBankLines)
    .where(
      and(
        inArray(financeBankLines.adminId, [...adminIds]),
        ne(financeBankLines.status, 'ignored'),
        gte(financeBankLines.bookingDate, from),
        lte(financeBankLines.bookingDate, to),
        sql`abs(${financeBankLines.amount}) in (${sql.join(
          amounts.map((a) => sql`${Math.abs(a)}`),
          sql`, `,
        )})`,
      ),
    )
    .orderBy(financeBankLines.bookingDate, financeBankLines.id);
}

/** Pairs the owner answered, as `${dossierId}\0${bankLineId}`. */
async function answeredPairs(
  db: Reader,
  dossierIds: readonly string[],
  bankLineIds: readonly string[],
): Promise<Set<string>> {
  if (dossierIds.length === 0 || bankLineIds.length === 0) return new Set();
  const rows = await db
    .select({ dossierId: financePurchasePairs.dossierId, bankLineId: financePurchasePairs.bankLineId })
    .from(financePurchasePairs)
    .where(
      and(
        inArray(financePurchasePairs.dossierId, [...new Set(dossierIds)]),
        inArray(financePurchasePairs.bankLineId, [...new Set(bankLineIds)]),
      ),
    );
  return new Set(rows.map((r) => pairKey(r.dossierId, r.bankLineId)));
}

export const pairKey = (dossierId: string, bankLineId: string) => `${dossierId}\0${bankLineId}`;

function reasonOf(
  doc: PairDocument,
  line: LineRow,
  cost: PairCostBooking,
  bounds: PostingBounds | undefined,
): SamePurchaseReason {
  const canUndo = !cost.posted || !bounds || dayBlockedReason(cost.entryDate, bounds) === null;
  return {
    code: 'same_purchase',
    dossierId: doc.id,
    dossierVersion: doc.version,
    documentKind: doc.kind,
    counterpartyName: doc.facts.counterpartyName?.slice(0, 200) ?? null,
    invoiceNumber: doc.facts.invoiceNumber?.slice(0, 80) ?? null,
    documentDate: doc.facts.date,
    documentBooked: doc.status === 'booked',
    bankLineId: line.id,
    lineDate: line.bookingDate,
    amount: line.amount,
    currency: line.currency,
    costProposalId: cost.proposalId,
    costVersion: cost.version,
    costPosted: cost.posted,
    canSame: cost.simple && canUndo,
  };
}

/**
 * The `same_purchase` hold of each draft that has one, by draft id: a pending bank draft booking its line as a cost
 * while a live purchase document of the same party has its amount, and a pending draft of such a document while a
 * payment's cost booking stands, unless the owner answered that pair. One reading for `look` and approval alike.
 */
export async function purchasePairHolds(
  db: Reader,
  drafts: readonly PairDraft[],
): Promise<Map<string, SamePurchaseReason>> {
  const out = new Map<string, SamePurchaseReason>();
  const pending = drafts.filter((d) => (PENDING as readonly string[]).includes(d.status));
  const bankDrafts = pending.filter((d) => d.kind === 'bank' && d.bankLineId && !d.dossierId);
  const docDrafts = pending.filter((d) => d.dossierId);
  if (bankDrafts.length === 0 && docDrafts.length === 0) return out;
  const adminIds = [...new Set(pending.map((d) => d.adminId))];
  const [charts, bounds, ownLines, ownDocRows] = await Promise.all([
    loadPairCharts(db, adminIds),
    postingBounds(db, adminIds),
    bankDrafts.length > 0
      ? db
          .select(lineCols)
          .from(financeBankLines)
          .where(
            inArray(
              financeBankLines.id,
              bankDrafts.map((d) => d.bankLineId as string),
            ),
          )
      : [],
    docDrafts.length > 0
      ? db
          .select(docCols)
          .from(financeDossiers)
          .leftJoin(financeCounterparties, eq(financeCounterparties.id, financeDossiers.counterpartyId))
          .where(
            and(
              inArray(
                financeDossiers.id,
                docDrafts.map((d) => d.dossierId as string),
              ),
              inArray(financeDossiers.kind, [...PAIR_KINDS]),
              notInArray(financeDossiers.status, ['duplicate', 'not_invoice']),
              isNull(financeDossiers.setAsideAt),
            ),
          )
      : [],
  ]);

  // Bank drafts that book their line as a cost, and the documents with their amount.
  const lineById = new Map(ownLines.map((l) => [l.id, l]));
  const costDrafts = bankDrafts.flatMap((d) => {
    const line = lineById.get(d.bankLineId as string);
    const shape = line ? costShapeOf(d, line, charts) : null;
    return line && shape ? [{ draft: d, line, shape }] : [];
  });
  const docsForCosts = await pairDocumentsByAmount(
    db,
    [...new Set(costDrafts.map((c) => c.draft.adminId))],
    [...new Set(costDrafts.map((c) => c.line.amount))],
  );

  // Documents whose drafts wait, and the payments with their amount and a cost booking.
  const ownDocs = ownDocRows.flatMap((r) => pairDocumentOf(r) ?? []);
  const dated = ownDocs.filter((d) => d.facts.date && d.facts.totalGross);
  const days = dated.map((d) => d.facts.date as string).sort();
  const docLines =
    dated.length > 0
      ? await pairLinesByAmount(
          db,
          [...new Set(dated.map((d) => d.adminId))],
          [...new Set(dated.map((d) => d.facts.totalGross as number))],
          addDays(days[0] as string, -WINDOW_AHEAD_DAYS),
          addDays(days[days.length - 1] as string, WINDOW_BACK_DAYS),
        )
      : [];
  const costs = await costBookingsOn(db, docLines, charts);

  const answered = await answeredPairs(
    db,
    [...docsForCosts.map((d) => d.id), ...ownDocs.map((d) => d.id)],
    [...costDrafts.map((c) => c.line.id), ...docLines.map((l) => l.id)],
  );

  for (const { draft, line, shape } of costDrafts) {
    const doc = docsForCosts.find(
      (d) =>
        d.adminId === draft.adminId &&
        !answered.has(pairKey(d.id, line.id)) &&
        purchasePairOf(pairLineFacts(line), d.facts) === 'party',
    );
    if (!doc) continue;
    const cost: PairCostBooking = {
      proposalId: draft.id,
      version: draft.version,
      posted: false,
      entryId: null,
      entryDate: draft.entryDate,
      simple: shape.simple,
    };
    out.set(draft.id, reasonOf(doc, line, cost, bounds.get(draft.adminId)));
  }
  for (const draft of docDrafts) {
    const doc = ownDocs.find((d) => d.id === draft.dossierId);
    if (!doc) continue;
    for (const line of docLines) {
      const cost = costs.get(line.id);
      if (
        !cost ||
        line.adminId !== doc.adminId ||
        answered.has(pairKey(doc.id, line.id)) ||
        purchasePairOf(pairLineFacts(line), doc.facts) !== 'party'
      )
        continue;
      out.set(draft.id, reasonOf(doc, line, cost, bounds.get(draft.adminId)));
      break;
    }
  }
  return out;
}

/** Words of the refusal; the apps show their own from the reason. */
const HELD =
  'This payment is booked as a cost, and a document of the same supplier has exactly its amount. Say whether they are the same purchase first.';

/** Approval's part: a held draft is refused with its reason (`same_purchase`). */
export async function checkPurchasePair(db: Reader, row: PairDraft): Promise<void> {
  const held = (await purchasePairHolds(db, [row])).get(row.id);
  if (held) throw financeError('same_purchase', HELD, { reason: held as unknown as JsonObject });
}

/** The hold on one pair right now (for the owner's answer): the pair as `look` would show it, or null. */
export async function currentPairHold(
  db: Reader,
  input: { adminId: string; dossierId: string; bankLineId: string },
): Promise<SamePurchaseReason | null> {
  const [line] = await db
    .select(lineCols)
    .from(financeBankLines)
    .where(and(eq(financeBankLines.id, input.bankLineId), eq(financeBankLines.adminId, input.adminId)));
  const [docRow] = await db
    .select(docCols)
    .from(financeDossiers)
    .leftJoin(financeCounterparties, eq(financeCounterparties.id, financeDossiers.counterpartyId))
    .where(and(eq(financeDossiers.id, input.dossierId), eq(financeDossiers.adminId, input.adminId)));
  const doc = docRow ? pairDocumentOf(docRow) : null;
  if (
    !line ||
    !doc ||
    docRow?.setAsideAt ||
    docRow?.status === 'duplicate' ||
    docRow?.status === 'not_invoice'
  )
    return null;
  if (purchasePairOf(pairLineFacts(line), doc.facts) !== 'party') return null;
  if ((await answeredPairs(db, [doc.id], [line.id])).size > 0) return null;
  const charts = await loadPairCharts(db, [input.adminId]);
  const cost = (await costBookingsOn(db, [line], charts)).get(line.id);
  if (!cost) return null;
  const bounds = await postingBounds(db, [input.adminId]);
  return reasonOf(doc, line, cost, bounds.get(input.adminId));
}
