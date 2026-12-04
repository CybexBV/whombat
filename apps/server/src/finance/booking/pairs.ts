/**
 * Finance's double check on costs (release C2's check, docs/architecture/finance.md): a draft that books a payment as a
 * cost waits while a purchase document of the same party has exactly its amount within the document window, and so does
 * that document's own draft while the payment's cost booking stands (pending or posted). A cost booking is any booking
 * that carries the bank line and books it on costs, whatever kind it was saved as (`isBankBooking`'s reading). A booked
 * document that has its payment holds nothing: its own booking carries its bank line, its own item is settled, or
 * pending payment drafts take what is open on it in full. One with no item of its own the books know stays in the check
 * (`paidDocuments`). Only *Different purchase* ends a hold, and only for the cost booking and the facts it answered
 * (`finance_purchase_pairs.facts_key`): when the document's amount, reference or party, or the cost booking's lines
 * change, the pair is checked again; a later cost booking of the same line is too, and *Same purchase* undoes the
 * booking it answered without freeing the pair. A booking that carries the document itself is that document's booking,
 * never a second one. The live `look` names the hold (`same_purchase`) and approval refuses it (`same_purchase`) from
 * this one reading, so the two never disagree. An amount-only pair holds nothing (`reports/accountant-pairs.ts` lists
 * it for the accountant).
 */
import { createHash } from 'node:crypto';
import type {
  DossierKind,
  DraftLookReason,
  FinanceDate,
  InvoiceFields,
  JsonObject,
  JsonValue,
  ProposalLine,
  SamePurchaseReason,
} from '@whombat/core';
import {
  addDays,
  type CostBookingAccount,
  type CostBookingSnag,
  costBookingOf,
  DOCUMENT_FIT_AFTER_DAYS,
  DOCUMENT_FIT_BEFORE_DAYS,
  documentGross,
  isPurchasePairKind,
  normalizeIban,
  normalizeInvoiceNumber,
  normalizeName,
  type PairDocumentFacts,
  type PairLineFacts,
  pairPaymentSign,
  purchasePairOf,
} from '@whombat/core/finance';
import { and, eq, gte, inArray, isNotNull, isNull, lte, ne, notInArray, or, sql } from 'drizzle-orm';
import type { Db, Tx } from '../../db/client';
import {
  financeAccounts,
  financeBankAccounts,
  financeBankLines,
  financeCounterparties,
  financeDossiers,
  financeLines,
  financeProposals,
  financePurchasePairs,
} from '../../db/schema/index';
import type { ApiError } from '../../lib/errors';
import { financeError } from '../module';
import { type ProposalRow, readsFinanceAnswers } from '../views';
import {
  counterpartiesByIbans,
  dayBlockedReason,
  openItems,
  type PostingBounds,
  postingBounds,
} from './facts';
import { itemReservationKey, loadItemReservations } from './reservations';

type Reader = Db | Tx;

const PAIR_KINDS = ['purchase_invoice', 'receipt', 'purchase_credit_note'] as const;
const PENDING = ['draft', 'approved'] as const;

export type PairDraft = Pick<
  ProposalRow,
  'id' | 'adminId' | 'dossierId' | 'bankLineId' | 'kind' | 'status' | 'version' | 'entryDate' | 'lines'
>;

type LineRow = Pick<
  typeof financeBankLines.$inferSelect,
  | 'id'
  | 'burrowId'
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
  burrowId: string;
  adminId: string;
  kind: (typeof PAIR_KINDS)[number];
  status: string;
  version: number;
  facts: PairDocumentFacts;
  /** What the owner's answer is bound to on this side: its kind, amount, references and party. */
  answerFacts: string;
}

/** A cost booking of a bank line: a pending draft, or the posted draft of an entry that stands. */
export interface PairCostBooking {
  proposalId: string;
  version: number;
  posted: boolean;
  entryId: string | null;
  entryDate: FinanceDate;
  /** The document the booking itself carries: it is that document's booking, and books more than a cost. */
  dossierId: string | null;
  simple: boolean;
  /** What keeps *Same purchase* from undoing it by itself, when anything does. */
  snag: CostBookingSnag | 'document' | null;
  /** What the owner's answer is bound to on this side: the accounts and amounts of its lines. */
  answerFacts: string;
}

/** The lines' accounts and amounts, in a fixed order: approving or posting them unchanged keeps them the same. */
export function costAnswerFacts(lines: readonly ProposalLine[]): string {
  return JSON.stringify(
    lines
      .map((l) => [l.accountCode, l.debit, l.credit, l.sourceCurrency ?? null, l.sourceAmount ?? null])
      .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
  );
}

/** A cost booking's facts from its draft and the shape of its lines. */
function costBookingFrom(
  p: Pick<PairDraft, 'id' | 'version' | 'status' | 'entryDate' | 'dossierId' | 'lines'> & {
    entryId: string | null;
  },
  shape: { simple: boolean; snag: CostBookingSnag | null },
): PairCostBooking {
  const snag = p.dossierId ? 'document' : shape.snag;
  return {
    proposalId: p.id,
    version: p.version,
    posted: p.status === 'posted',
    entryId: p.entryId,
    entryDate: p.entryDate,
    dossierId: p.dossierId,
    simple: snag === null,
    snag,
    answerFacts: costAnswerFacts(p.lines),
  };
}

/** The key an answer is stored with and compared against: both sides' facts as the owner saw them. */
export function pairFactsKey(
  doc: Pick<PairDocument, 'answerFacts'>,
  cost: Pick<PairCostBooking, 'answerFacts'>,
) {
  return createHash('sha256').update(`${doc.answerFacts}\0${cost.answerFacts}`).digest('hex');
}

const lineCols = {
  id: financeBankLines.id,
  burrowId: financeBankLines.burrowId,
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

/** The counterparties known to hold each line's IBAN, by normalised IBAN. */
export type IbanHolders = ReadonlyMap<string, readonly string[]>;

export async function ibanHoldersOf(
  db: Reader,
  lines: readonly Pick<LineRow, 'burrowId' | 'counterpartyIban'>[],
): Promise<IbanHolders> {
  const out = new Map<string, string[]>();
  for (const burrowId of new Set(lines.map((l) => l.burrowId))) {
    const held = await counterpartiesByIbans(
      db,
      burrowId,
      lines.filter((l) => l.burrowId === burrowId).map((l) => l.counterpartyIban),
    );
    for (const [iban, holders] of held)
      out.set(
        iban,
        holders.map((h) => h.id),
      );
  }
  return out;
}

export function pairLineFacts(
  line: Omit<LineRow, 'burrowId' | 'bankAccountId' | 'status' | 'id' | 'adminId'>,
  holders?: IbanHolders,
): PairLineFacts {
  const iban = normalizeIban(line.counterpartyIban);
  return {
    amount: line.amount,
    currency: line.currency,
    bookingDate: line.bookingDate,
    counterpartyName: line.counterpartyName,
    counterpartyIban: line.counterpartyIban,
    description: line.description,
    endToEndId: line.endToEndId,
    ibanHolderIds: iban ? (holders?.get(iban) ?? []) : [],
  };
}

/**
 * A document's facts for the check: its fields (what it comes to as its booking reads it: the total, else the amount
 * due), its party's name and known IBANs, its date or the day it came.
 */
export function pairDocumentOf(row: {
  id: string;
  burrowId: string;
  adminId: string | null;
  kind: string;
  status: string;
  version: number;
  fields: InvoiceFields;
  createdAt: Date;
  counterpartyId: string | null;
  cpName: string | null;
  cpIbans: string[] | null;
}): PairDocument | null {
  if (!row.adminId || !isPurchasePairKind(row.kind)) return null;
  const f = row.fields;
  const total = documentGross(f);
  return {
    id: row.id,
    burrowId: row.burrowId,
    adminId: row.adminId,
    kind: row.kind,
    status: row.status,
    version: row.version,
    facts: {
      kind: row.kind as DossierKind,
      totalGross: total,
      currency: f.currency ?? null,
      date: f.issueDate ?? row.createdAt.toISOString().slice(0, 10),
      counterpartyId: row.counterpartyId,
      counterpartyName: row.cpName ?? f.supplier?.name ?? null,
      counterpartyIbans: [...(row.cpIbans ?? []), ...(f.supplier?.iban ? [f.supplier.iban] : [])],
      invoiceNumber: f.invoiceNumber ?? null,
      paymentReference: f.paymentReference ?? null,
    },
    // The party as the document names it, not the IBANs its counterparty learns later from other payments.
    answerFacts: JSON.stringify([
      row.kind,
      total,
      f.currency?.toUpperCase() ?? null,
      normalizeInvoiceNumber(f.invoiceNumber),
      normalizeInvoiceNumber(f.paymentReference),
      row.counterpartyId,
      normalizeName(f.supplier?.name) || null,
      normalizeIban(f.supplier?.iban),
    ]),
  };
}

const docCols = {
  id: financeDossiers.id,
  burrowId: financeDossiers.burrowId,
  adminId: financeDossiers.adminId,
  kind: financeDossiers.kind,
  status: financeDossiers.status,
  version: financeDossiers.version,
  fields: financeDossiers.fields,
  createdAt: financeDossiers.createdAt,
  setAsideAt: financeDossiers.setAsideAt,
  counterpartyId: financeDossiers.counterpartyId,
  cpName: financeCounterparties.name,
  cpIbans: financeCounterparties.ibans,
};

/** What a document comes to in SQL, as `documentGross` reads its fields: the total, else the amount due. */
const grossSql = sql`coalesce(
  (case when jsonb_typeof(${financeDossiers.fields}->'totalGross') = 'number' then (${financeDossiers.fields}->>'totalGross')::numeric end),
  (case when jsonb_typeof(${financeDossiers.fields}->'amountDue') = 'number' then (${financeDossiers.fields}->>'amountDue')::numeric end)
)`;

/** Live purchase documents of the businesses that come to one of `amounts`. */
export async function pairDocumentsByAmount(
  db: Reader,
  adminIds: readonly string[],
  amounts: readonly number[],
): Promise<PairDocument[]> {
  if (adminIds.length === 0 || amounts.length === 0) return [];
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
        sql`abs(${grossSql}) in (${sql.join(
          amounts.map((a) => sql`${Math.abs(a)}`),
          sql`, `,
        )})`,
      ),
    )
    .orderBy(financeDossiers.createdAt, financeDossiers.id);
  return rows.flatMap((r) => pairDocumentOf(r) ?? []);
}

/** A booked document's item that is still open after pending drafts: what *Same purchase* would pay. */
export interface PairDocumentItem {
  itemRef: string;
  side: 'receivable' | 'payable';
}

/** What a booked document's own posted booking (one that stands) carries: its payment's bank line, and its own items. */
interface OwnBooking {
  carriesLine: boolean;
  /**
   * The items that are the document's own, by business, side and item, as `openItems` gives an item its document: one
   * its lines open (a payable credited, a receivable debited), or one its lines are on that no other document's booking
   * opens (a credit note, or an invoice for less than nothing, on an item of its own). A credit note booked on the
   * invoice it corrects owns none.
   */
  items: { adminId: string; itemRef: string; side: 'receivable' | 'payable' }[];
}

/** A line that opens its item: a payable credited, a receivable debited. */
const opensItem = sql`((${financeAccounts.role} = 'receivables' and ${financeLines.debit} > 0) or (${financeAccounts.role} = 'payables' and ${financeLines.credit} > 0))`;

/** A posted draft whose entry stands: not reversed. */
const postingStands = and(
  eq(financeProposals.status, 'posted'),
  isNotNull(financeProposals.entryId),
  sql`not exists (select 1 from finance_entries rev where rev.reverses_entry_id = ${financeProposals.entryId})`,
);

async function ownBookingsOf(db: Reader, dossierIds: readonly string[]): Promise<Map<string, OwnBooking>> {
  const out = new Map<string, OwnBooking>();
  if (dossierIds.length === 0) return out;
  const postings = await db
    .select({
      dossierId: financeProposals.dossierId,
      bankLineId: financeProposals.bankLineId,
      entryId: financeProposals.entryId,
    })
    .from(financeProposals)
    .where(and(inArray(financeProposals.dossierId, [...dossierIds]), postingStands));
  const dossierOfEntry = new Map<string, string>();
  for (const p of postings) {
    if (!p.dossierId || !p.entryId) continue;
    dossierOfEntry.set(p.entryId, p.dossierId);
    const own = out.get(p.dossierId) ?? { carriesLine: false, items: [] };
    own.carriesLine ||= p.bankLineId !== null;
    out.set(p.dossierId, own);
  }
  if (dossierOfEntry.size === 0) return out;
  const lines = await db
    .select({
      entryId: financeLines.entryId,
      adminId: financeLines.adminId,
      itemRef: sql<string>`${financeLines.itemRef}`,
      role: financeAccounts.role,
      opens: sql<boolean>`${opensItem}`,
    })
    .from(financeLines)
    .innerJoin(financeAccounts, eq(financeAccounts.id, financeLines.accountId))
    .where(
      and(
        inArray(financeLines.entryId, [...dossierOfEntry.keys()]),
        isNotNull(financeLines.itemRef),
        inArray(financeAccounts.role, ['receivables', 'payables']),
      ),
    );
  const sideOf = (role: string | null) => (role === 'receivables' ? 'receivable' : 'payable');
  const keyOf = (l: { adminId: string; itemRef: string; role: string | null }) =>
    `${l.adminId}\0${sideOf(l.role)}\0${l.itemRef}`;
  // For the lines that don't open their item: the other documents whose bookings do.
  const others = lines.filter((l) => !l.opens);
  const openers = new Map<string, Set<string>>();
  if (others.length > 0) {
    const rows = await db
      .selectDistinct({
        adminId: financeLines.adminId,
        itemRef: sql<string>`${financeLines.itemRef}`,
        role: financeAccounts.role,
        dossierId: sql<string>`${financeProposals.dossierId}`,
      })
      .from(financeLines)
      .innerJoin(financeAccounts, eq(financeAccounts.id, financeLines.accountId))
      .innerJoin(financeProposals, eq(financeProposals.entryId, financeLines.entryId))
      .where(
        and(
          inArray(financeLines.adminId, [...new Set(others.map((l) => l.adminId))]),
          inArray(financeLines.itemRef, [...new Set(others.map((l) => l.itemRef))]),
          isNotNull(financeProposals.dossierId),
          postingStands,
          opensItem,
        ),
      );
    for (const r of rows) openers.set(keyOf(r), (openers.get(keyOf(r)) ?? new Set()).add(r.dossierId));
  }
  for (const l of lines) {
    const dossierId = dossierOfEntry.get(l.entryId) as string;
    const own = out.get(dossierId);
    if (!own) continue;
    const openedElsewhere = [...(openers.get(keyOf(l)) ?? [])].some((d) => d !== dossierId);
    if (l.opens || !openedElsewhere)
      own.items.push({ adminId: l.adminId, itemRef: l.itemRef, side: sideOf(l.role) });
  }
  return out;
}

/**
 * The booked documents among `docs` that have their payment, and the open item of each one that waits for it. A
 * booked document has its payment when its own booking carries a bank line, when its own item is settled (`OwnBooking`:
 * one its booking opened, or a standalone credit note's, no longer open in its business), or when what pending drafts
 * take leaves nothing owed on its own open item (the open item it is the document of). One with no item of its own the
 * books know (a receipt an earlier runtime booked without one, a credit note booked on the invoice it corrects) has no
 * payment the books show: it stays in the check. Reads only the items these documents' bookings are on.
 */
export async function paidDocuments(
  db: Reader,
  docs: readonly PairDocument[],
): Promise<{ paid: Set<string>; items: Map<string, PairDocumentItem> }> {
  const paid = new Set<string>();
  const items = new Map<string, PairDocumentItem>();
  const booked = docs.filter((d) => d.status === 'booked');
  if (booked.length === 0) return { paid, items };
  const own = await ownBookingsOf(
    db,
    booked.map((d) => d.id),
  );
  const refs = [...new Set([...own.values()].flatMap((o) => o.items.map((i) => i.itemRef)))];
  const open =
    refs.length > 0
      ? (await openItems(db, [...new Set(booked.map((d) => d.adminId))], { itemRefs: refs })).filter(
          (i) => i.open !== 0,
        )
      : [];
  // Two businesses on one box may each book the same party's invoice of the same number: an item is its business's.
  const isOpen = (o: { adminId: string; itemRef: string; side: string }) =>
    open.some((i) => i.administrationId === o.adminId && i.itemRef === o.itemRef && i.side === o.side);
  for (const burrowId of new Set(booked.map((d) => d.burrowId))) {
    const mine = booked.filter((d) => d.burrowId === burrowId);
    const ownOpen = open.filter((i) => mine.some((d) => d.id === i.dossierId));
    const reservations =
      ownOpen.length > 0
        ? await loadItemReservations(db, burrowId, ownOpen, {
            itemRefs: new Set(ownOpen.map((i) => i.itemRef)),
          })
        : null;
    for (const doc of mine) {
      const booking = own.get(doc.id);
      if (booking?.carriesLine) {
        paid.add(doc.id);
        continue;
      }
      const openItem = ownOpen.filter((i) => i.dossierId === doc.id);
      if (openItem.length === 0) {
        if (booking?.items.some((i) => !isOpen(i))) paid.add(doc.id);
        continue;
      }
      for (const i of openItem) {
        const left =
          reservations?.byItem.get(itemReservationKey(i.administrationId, i.side, i.itemRef))?.remaining ??
          i.open;
        // What is left must still be owed the way the document's payment goes; open the other way it was paid over.
        const owed = (i.side === 'receivable' ? 1 : -1) * pairPaymentSign(doc.facts);
        if (left !== 0 && Math.sign(left) === owed) items.set(doc.id, { itemRef: i.itemRef, side: i.side });
      }
      if (!items.has(doc.id)) paid.add(doc.id);
    }
  }
  return { paid, items };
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
): { simple: boolean; snag: CostBookingSnag | null } | null {
  const bankCode = charts.bankCodeOf.get(line.bankAccountId);
  if (!bankCode) return null;
  return costBookingOf(
    draft.lines,
    bankCode,
    charts.accounts.get(draft.adminId) ?? new Map(),
    charts.bankLedgerCodes.get(draft.adminId) ?? new Set(),
  );
}

/**
 * The cost bookings that stand on lines: pending drafts and posted drafts whose entry isn't reversed, of any kind that
 * carries the line (a memorial with the bank line and a cost is one too).
 */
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
      dossierId: financeProposals.dossierId,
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
    if (!line) continue;
    const shape = costShapeOf(p, line, charts);
    if (!shape) continue;
    out.set(line.id, costBookingFrom(p, shape));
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

/**
 * The pairs the owner said are two purchases, as `clearedKey` → the facts they answered (`pairFactsKey`): each for
 * the cost booking it answered, so a later cost booking of the same line is checked again, and only while both sides'
 * facts are what the owner saw (`isCleared`). *Same purchase* clears nothing: it undid the booking it answered.
 */
export async function clearedPairs(
  db: Reader,
  dossierIds: readonly string[],
  bankLineIds: readonly string[],
): Promise<Map<string, string>> {
  if (dossierIds.length === 0 || bankLineIds.length === 0) return new Map();
  const rows = await db
    .select({
      dossierId: financePurchasePairs.dossierId,
      bankLineId: financePurchasePairs.bankLineId,
      costProposalId: financePurchasePairs.costProposalId,
      factsKey: financePurchasePairs.factsKey,
    })
    .from(financePurchasePairs)
    .where(
      and(
        inArray(financePurchasePairs.dossierId, [...new Set(dossierIds)]),
        inArray(financePurchasePairs.bankLineId, [...new Set(bankLineIds)]),
        eq(financePurchasePairs.answer, 'different'),
      ),
    );
  return new Map(rows.map((r) => [clearedKey(r.dossierId, r.bankLineId, r.costProposalId), r.factsKey]));
}

/** A pair and the cost booking an answer was given for. */
export const clearedKey = (dossierId: string, bankLineId: string, costProposalId: string) =>
  `${dossierId}\0${bankLineId}\0${costProposalId}`;

/**
 * Whether the owner's *Different purchase* still frees this pair: given for this cost booking, with the document's
 * amount, references and party and the booking's lines as they are now. Approving or posting them unchanged keeps it.
 */
export function isCleared(
  cleared: ReadonlyMap<string, string>,
  doc: Pick<PairDocument, 'id' | 'answerFacts'>,
  lineId: string,
  cost: Pick<PairCostBooking, 'proposalId' | 'answerFacts'>,
): boolean {
  return cleared.get(clearedKey(doc.id, lineId, cost.proposalId)) === pairFactsKey(doc, cost);
}

/**
 * The document a stored answer still answers, or null: the document is live and it and the cost booking the answer was
 * given for have the facts the owner saw (`pairFactsKey`: the document's kind, amount, references and party, the
 * booking's accounts and amounts, the line's amount with them). Booking either side unchanged bumps its version and
 * keeps them.
 */
export async function answeredDocument(
  db: Reader,
  answer: { dossierId: string; costProposalId: string; factsKey: string },
): Promise<PairDocument | null> {
  const [[docRow], [cost]] = await Promise.all([
    db
      .select(docCols)
      .from(financeDossiers)
      .leftJoin(financeCounterparties, eq(financeCounterparties.id, financeDossiers.counterpartyId))
      .where(eq(financeDossiers.id, answer.dossierId)),
    db
      .select({ lines: financeProposals.lines })
      .from(financeProposals)
      .where(eq(financeProposals.id, answer.costProposalId)),
  ]);
  if (!docRow || !cost || docRow.setAsideAt || ['duplicate', 'not_invoice'].includes(docRow.status))
    return null;
  const doc = pairDocumentOf(docRow);
  return doc && pairFactsKey(doc, { answerFacts: costAnswerFacts(cost.lines) }) === answer.factsKey
    ? doc
    : null;
}

/**
 * Whether the document's own posting (one that stands) put `item` on the books as the answered document says: its
 * lines on the item are on the document's party and come to its amount, the way its payment is owed. Read from the
 * document's own lines, so a payment or a credit note booked on the item elsewhere is no change, while a booking edited
 * by hand to another amount, party or direction is.
 */
export async function ownPostingFits(
  db: Reader,
  doc: PairDocument,
  item: { administrationId: string; itemRef: string; side: 'receivable' | 'payable' },
): Promise<boolean> {
  const total = doc.facts.totalGross;
  const owed = (item.side === 'receivable' ? 1 : -1) * pairPaymentSign(doc.facts);
  if (!total || owed === 0 || !doc.facts.counterpartyId || item.administrationId !== doc.adminId)
    return false;
  const lines = await db
    .select({
      debit: financeLines.debit,
      credit: financeLines.credit,
      counterpartyId: financeLines.counterpartyId,
      sourceCurrency: financeLines.sourceCurrency,
      sourceAmount: financeLines.sourceAmount,
    })
    .from(financeLines)
    .innerJoin(financeAccounts, eq(financeAccounts.id, financeLines.accountId))
    .innerJoin(financeProposals, eq(financeProposals.entryId, financeLines.entryId))
    .where(
      and(
        eq(financeProposals.dossierId, doc.id),
        postingStands,
        eq(financeLines.adminId, item.administrationId),
        eq(financeLines.itemRef, item.itemRef),
        eq(financeAccounts.role, item.side === 'receivable' ? 'receivables' : 'payables'),
      ),
    );
  if (lines.length === 0) return false;
  let moved = 0;
  for (const l of lines) {
    if (l.counterpartyId !== doc.facts.counterpartyId) return false;
    // In the document's own currency when the line carries it, as the answer compared the amounts.
    const inDocCurrency =
      l.sourceAmount !== null && l.sourceCurrency?.toUpperCase() === doc.facts.currency?.toUpperCase();
    const amount = inDocCurrency ? Math.abs(l.sourceAmount as number) : l.debit + l.credit;
    const opens = item.side === 'receivable' ? l.debit > 0 : l.credit > 0;
    moved += opens ? amount : -amount;
  }
  return moved === owed * Math.abs(total);
}

/** Whether the document and the cost booking pair at all: never a booking with its own document. */
function isOwnDocument(doc: Pick<PairDocument, 'id'>, cost: Pick<PairCostBooking, 'dossierId'>): boolean {
  return cost.dossierId === doc.id;
}

function reasonOf(
  doc: PairDocument,
  line: LineRow,
  cost: PairCostBooking,
  bounds: PostingBounds | undefined,
): SamePurchaseReason {
  const canUndo = !cost.posted || !bounds || dayBlockedReason(cost.entryDate, bounds) === null;
  // A booking that carries a document, or isn't simple, is the owner's to change by hand.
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
    canSame: cost.simple && cost.dossierId === null && canUndo,
  };
}

/** A draft the check holds: the reason, which side of the pair the draft is, and the document's open item. */
interface PairHold {
  reason: SamePurchaseReason;
  side: 'cost' | 'document';
  item: PairDocumentItem | null;
}

/**
 * The check's reading of some drafts: the hold of each draft that has one, and for each cost draft the documents the
 * owner said *Different purchase* for, while the facts answered stand, also a booked one whose payment is drafted
 * meanwhile (only live holds leave out a paid document).
 */
interface PairReading {
  holds: Map<string, PairHold>;
  different: Map<string, Set<string>>;
}

/**
 * The hold of each draft that has one, by draft id: a pending draft that carries its bank line and books it as a cost
 * while a live purchase document of the same party has its amount (a booked one only while it still waits for its
 * payment), and a pending draft of such a document while a payment's cost booking stands, unless the owner said
 * *Different purchase* for that cost booking and those facts. A draft that carries both the document and the line is
 * that document's booking, never held against it.
 */
async function pairHoldsOf(db: Reader, drafts: readonly PairDraft[]): Promise<PairReading> {
  const out = new Map<string, PairHold>();
  const different = new Map<string, Set<string>>();
  const pending = drafts.filter((d) => (PENDING as readonly string[]).includes(d.status));
  const lineDrafts = pending.filter((d) => d.bankLineId);
  const docDrafts = pending.filter((d) => d.dossierId);
  if (lineDrafts.length === 0 && docDrafts.length === 0) return { holds: out, different };
  const adminIds = [...new Set(pending.map((d) => d.adminId))];
  const [charts, bounds, ownLines, ownDocRows] = await Promise.all([
    loadPairCharts(db, adminIds),
    postingBounds(db, adminIds),
    lineDrafts.length > 0
      ? db
          .select(lineCols)
          .from(financeBankLines)
          .where(
            inArray(
              financeBankLines.id,
              lineDrafts.map((d) => d.bankLineId as string),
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

  // Drafts that book their line as a cost, and the documents with their amount (a paid booked one has its payment).
  const lineById = new Map(ownLines.map((l) => [l.id, l]));
  const costDrafts = lineDrafts.flatMap((d) => {
    const line = lineById.get(d.bankLineId as string);
    const shape = line ? costShapeOf(d, line, charts) : null;
    return line && shape ? [{ draft: d, line, cost: costBookingFrom({ ...d, entryId: null }, shape) }] : [];
  });
  const found = await pairDocumentsByAmount(
    db,
    [...new Set(costDrafts.map((c) => c.draft.adminId))],
    [...new Set(costDrafts.map((c) => c.line.amount))],
  );
  const { paid, items } = await paidDocuments(db, found);
  const docsForCosts = found.filter((d) => !paid.has(d.id));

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
          // C1's window around each document's date: a payment from 14 days before to 60 days after it.
          addDays(days[0] as string, -DOCUMENT_FIT_BEFORE_DAYS),
          addDays(days[days.length - 1] as string, DOCUMENT_FIT_AFTER_DAYS),
        )
      : [];
  const [costs, holders, cleared] = await Promise.all([
    costBookingsOn(db, docLines, charts),
    ibanHoldersOf(db, [...costDrafts.map((c) => c.line), ...docLines]),
    // Every document found, paid or not: *Different purchase* keeps C1's notes quiet while the payment is drafted too.
    clearedPairs(
      db,
      [...found.map((d) => d.id), ...ownDocs.map((d) => d.id)],
      [...costDrafts.map((c) => c.line.id), ...docLines.map((l) => l.id)],
    ),
  ]);
  const holds = (doc: PairDocument, line: LineRow, cost: PairCostBooking) =>
    doc.adminId === line.adminId &&
    !isOwnDocument(doc, cost) &&
    !isCleared(cleared, doc, line.id, cost) &&
    purchasePairOf(pairLineFacts(line, holders), doc.facts) === 'party';

  for (const { draft, line, cost } of costDrafts) {
    const doc = docsForCosts.find((d) => holds(d, line, cost));
    if (doc)
      out.set(draft.id, {
        reason: reasonOf(doc, line, cost, bounds.get(draft.adminId)),
        side: 'cost',
        item: items.get(doc.id) ?? null,
      });
    const answered = found.filter(
      (d) => d.adminId === line.adminId && !isOwnDocument(d, cost) && isCleared(cleared, d, line.id, cost),
    );
    if (answered.length > 0) different.set(draft.id, new Set(answered.map((d) => d.id)));
  }
  for (const draft of docDrafts) {
    if (out.has(draft.id)) continue;
    const doc = ownDocs.find((d) => d.id === draft.dossierId);
    if (!doc) continue;
    for (const line of docLines) {
      const cost = costs.get(line.id);
      if (!cost || cost.proposalId === draft.id || !holds(doc, line, cost)) continue;
      out.set(draft.id, {
        reason: reasonOf(doc, line, cost, bounds.get(draft.adminId)),
        side: 'document',
        item: null,
      });
      break;
    }
  }
  return { holds: out, different };
}

/**
 * The `same_purchase` hold of each draft that has one, by draft id (`pairHoldsOf`), and the documents each cost draft
 * was answered *Different purchase* for, which C1's notes leave alone too: one reading for `look`.
 */
export async function purchasePairHolds(
  db: Reader,
  drafts: readonly PairDraft[],
): Promise<{ holds: Map<string, SamePurchaseReason>; different: Map<string, Set<string>> }> {
  const { holds, different } = await pairHoldsOf(db, drafts);
  return { holds: new Map([...holds].map(([id, hold]) => [id, hold.reason])), different };
}

/** Words of the refusal; the apps show their own from the reason. */
const HELD =
  'This payment is booked as a cost, and a document of the same supplier has exactly its amount. Say whether they are the same purchase first.';

/** Approval's part: a held draft is refused with its reason (`same_purchase`). */
export async function checkPurchasePair(db: Reader, row: PairDraft): Promise<void> {
  const held = (await pairHoldsOf(db, [row])).holds.get(row.id);
  if (held) throw financeError('same_purchase', HELD, { reason: held.reason as unknown as JsonObject });
}

/**
 * The refusal an app below the double check's minor knows for a held draft, which it can't answer there: `needs_look`
 * with C1's reason that says what to do with the cost draft (book the waiting document first, or pay the booked one
 * with *Pays an invoice*), and none for a document's draft. The hold itself stays: approval refused it.
 */
export async function olderPairRefusal(
  db: Reader,
  proposalId: string,
  protocolMinor: number | undefined,
): Promise<ApiError> {
  const [row] = await db.select().from(financeProposals).where(eq(financeProposals.id, proposalId));
  const hold = row ? (await pairHoldsOf(db, [row])).holds.get(row.id) : undefined;
  let reason: DraftLookReason | null = null;
  if (hold?.side === 'cost' && readsFinanceAnswers(protocolMinor)) {
    const r = hold.reason;
    if (!r.documentBooked)
      reason = {
        code: 'document_unbooked',
        dossierId: r.dossierId,
        counterpartyName: r.counterpartyName,
        invoiceNumber: r.invoiceNumber,
      };
    else if (hold.item)
      reason = {
        code: 'invoice_booked_use_pays',
        itemRef: hold.item.itemRef.slice(0, 140),
        side: hold.item.side,
        dossierId: r.dossierId,
        invoiceNumber: r.invoiceNumber,
        counterpartyName: r.counterpartyName,
      };
  }
  return financeError(
    'needs_look',
    'This draft needs a look before booking.',
    reason ? { reason: reason as unknown as JsonObject, reasons: [reason] as unknown as JsonValue } : {},
  );
}

/** The hold on one pair right now (for the owner's answer): the pair as `look` would show it, its cost booking and the facts the answer binds to. */
export async function currentPairHold(
  db: Reader,
  input: { adminId: string; dossierId: string; bankLineId: string },
): Promise<{ reason: SamePurchaseReason; cost: PairCostBooking; factsKey: string } | null> {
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
  const holders = await ibanHoldersOf(db, [line]);
  if (purchasePairOf(pairLineFacts(line, holders), doc.facts) !== 'party') return null;
  const charts = await loadPairCharts(db, [input.adminId]);
  const cost = (await costBookingsOn(db, [line], charts)).get(line.id);
  if (!cost || isOwnDocument(doc, cost)) return null;
  // A pending cost draft is held only while a booked document still waits for its payment, as `look` reads it.
  if (!cost.posted && (await paidDocuments(db, [doc])).paid.has(doc.id)) return null;
  if (isCleared(await clearedPairs(db, [doc.id], [line.id]), doc, line.id, cost)) return null;
  const bounds = await postingBounds(db, [input.adminId]);
  return {
    reason: reasonOf(doc, line, cost, bounds.get(input.adminId)),
    cost,
    factsKey: pairFactsKey(doc, cost),
  };
}
