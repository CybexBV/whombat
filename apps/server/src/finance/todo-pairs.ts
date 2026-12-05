/**
 * To do's payment pairs (docs/architecture/finance.md, To do): the waiting payments and the invoices that fit each
 * other only (core's `paymentPairs`), so To do can offer the two booked in one tap (`finance.bookPair`) and “Which
 * business?” can name the business whose account paid.
 *
 * A payment waits when its line is `new` without a draft or an open question, on a day its business's books take, in
 * the books' own currency, one payment rather than a batch, not to another of the business's own accounts, not held by
 * a receipt, not naming an invoice that is paid already (the row's “already paid” note, read on both sides so a second
 * refund of a credit note counts too: a second payment of a paid bill is no payment of another one), and not undone by
 * a line of the opposite amount from the same account within two weeks (a direct debit the bank reversed). Its invoices are the documents not booked yet (read, waiting for a look, a
 * choice or their draft; not set aside) and what is still open on the ones booked (after what pending drafts take),
 * receipts left out. To do reads its scope only, so a business's To do also weighs the invoices that wait for “Which
 * business?” (any business's payment fits them), and “Which business?”'s own To do reads every business's waiting
 * payments and what they could pay. The tap that books a pair weighs its payment again the same way (`pairOfLine`).
 */
import type { DossierKind, DossierStatus, FinanceProposal } from '@whombat/core';
import {
  addDays,
  counterpartyNamesMatch,
  isPaymentPairKind,
  normalizeIban,
  openAmountOf,
  type PairInvoiceFacts,
  type PairPaymentFacts,
  paymentPairs,
} from '@whombat/core/finance';
import { and, asc, eq, gte, inArray, isNotNull, isNull, sql } from 'drizzle-orm';
import type { Db, Tx } from '../db/client';
import {
  financeAdministrations,
  financeBankLines,
  financeCounterparties,
  financeDossiers,
  financeQuestions,
} from '../db/schema/index';
import { isOwnAccountLine, type OwnBankAccount, ownBankAccounts } from './bank/own-accounts';
import type { BankLineRow } from './bank/views';
import {
  counterpartiesByIbans,
  dayBlockedReason,
  type OpenItemRow,
  openItems,
  type PostingBounds,
  postingBounds,
} from './booking/facts';
import {
  applyReservations,
  itemReservationKey,
  loadItemReservations,
  type ReservationResult,
} from './booking/reservations';
import {
  fullyReservedSettledItems,
  hitsOnlySettledItem,
  type SettledItemFacts,
  settledItemHit,
  settledItems,
  twoYearsBefore,
} from './booking/settled';
import { normalizeCounterpartyName } from './counterparties';
import { SALES_KINDS } from './documents/views';
import { lineHolders } from './receipts/holds';

type Reader = Db | Tx;

/** How many lines and documents one read of pairs weighs at most (To do's own scan). */
export const PAIR_SCAN = 5_000;

/** An invoice not booked yet, as a payment of it is weighed. */
export interface PairDossier {
  id: string;
  administrationId: string | null;
  status: DossierStatus;
  kind: DossierKind;
  setAside: boolean;
  totalGross: number | null;
  currency: string | null;
  issueDate: string | null;
  createdAt: string;
  counterpartyId: string | null;
  counterpartyName: string | null;
  counterpartyIbans: readonly string[];
  invoiceNumber: string | null;
  paymentReference: string | null;
}

/** A booked invoice a payment can settle in full, with what is open on it now. */
export interface PairItem {
  administrationId: string;
  itemRef: string;
  side: 'receivable' | 'payable';
  /** What is open after pending drafts, the way it is owed. */
  open: number;
  dossierId: string | null;
}

/** What a payment's row offers: its invoice's draft and payment booked together, or the payment of a booked one. */
export type LinePair = { kind: 'dossier'; dossierId: string } | ({ kind: 'item' } & PairItem);

export interface DossierPayment {
  bankLineId: string;
  administrationId: string;
  amount: number;
}

export interface TodoPairs {
  /** By bank line id: the one invoice it pays. */
  ofLine: ReadonlyMap<string, LinePair>;
  /** By dossier id: the one waiting payment of it, with that payment's business and money. */
  paymentOfDossier: ReadonlyMap<string, DossierPayment>;
}

export const NO_PAIRS: TodoPairs = { ofLine: new Map(), paymentOfDossier: new Map() };

/** Dossiers that are an invoice not booked yet: read, waiting for a look, a choice or their draft. */
const UNBOOKED: ReadonlySet<DossierStatus> = new Set(['needs_review', 'ready', 'proposed']);

/** Everything a pair is weighed against, read in To do's snapshot. */
export interface PairWorld {
  /** Bank lines `new` without a draft, before the waiting filter (`waitingPayments`). */
  lines: readonly BankLineRow[];
  dossiers: readonly PairDossier[];
  items: readonly OpenItemRow[];
  reservations: ReservationResult | undefined;
  ownAccounts: ReadonlyMap<string, readonly OwnBankAccount[]>;
  bounds: ReadonlyMap<string, PostingBounds>;
  baseCurrency: ReadonlyMap<string, string>;
  /** Lines with an open question: the question is their row. */
  askedLineIds: ReadonlySet<string>;
  /** By normalized IBAN: the counterparties known to hold it. */
  ibanHolders: ReadonlyMap<string, readonly string[]>;
  /** Lines a receipt holds: the receipt is booked on them. */
  heldLineIds: ReadonlySet<string>;
  /** The items paid already in the lines' businesses, as the row's “already paid” note reads them. */
  settled: readonly SettledItemFacts[];
  /** By name as counterparties compare names (`normalizeCounterpartyName`): the counterparties of that name. */
  nameHolders: ReadonlyMap<string, readonly string[]>;
}

/** The lines of `world` that are waiting payments, before the “already paid” check (see the header). Pure. */
export function waitingPayments(
  world: Omit<PairWorld, 'dossiers' | 'items' | 'reservations' | 'settled'>,
): BankLineRow[] {
  return world.lines.filter((l) => {
    if (l.status !== 'new' || l.proposalId !== null || l.amount === 0) return false;
    if (world.askedLineIds.has(l.id) || world.heldLineIds.has(l.id) || (l.transactionCount ?? 1) > 1)
      return false;
    const base = world.baseCurrency.get(l.adminId);
    if (!base || base.toUpperCase() !== l.currency.toUpperCase()) return false;
    const bounds = world.bounds.get(l.adminId);
    if (!bounds || dayBlockedReason(l.bookingDate, bounds) !== null) return false;
    return !isOwnAccountLine(l, world.ownAccounts);
  });
}

const itemKey = (i: Pick<PairItem, 'administrationId' | 'side' | 'itemRef'>) =>
  `item\u0000${itemReservationKey(i.administrationId, i.side, i.itemRef)}`;

/** By business: `list` as it falls to each. */
function byAdmin<T extends { administrationId: string }>(list: readonly T[]): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const x of list) out.set(x.administrationId, [...(out.get(x.administrationId) ?? []), x]);
  return out;
}

/** Lines another line of the opposite amount from the same account undoes within two weeks, each way. Pure. */
function undoneLineIds(lines: readonly BankLineRow[]): Set<string> {
  const out = new Set<string>();
  const byMoney = new Map<string, BankLineRow[]>();
  for (const l of lines) {
    if (l.status !== 'new' || l.proposalId !== null || l.amount === 0) continue;
    const key = `${l.adminId}|${Math.abs(l.amount)}|${l.currency.toUpperCase()}`;
    byMoney.set(key, [...(byMoney.get(key) ?? []), l]);
  }
  for (const group of byMoney.values()) {
    for (const a of group) {
      const iban = normalizeIban(a.counterpartyIban);
      const undone = group.some(
        (b) =>
          b.amount === -a.amount &&
          b.bookingDate >= addDays(a.bookingDate, -14) &&
          b.bookingDate <= addDays(a.bookingDate, 14) &&
          (iban
            ? normalizeIban(b.counterpartyIban) === iban
            : counterpartyNamesMatch(a.counterpartyName, b.counterpartyName)),
      );
      if (undone) out.add(a.id);
    }
  }
  return out;
}

/** The pairs among the waiting payments and the invoices of `world` (see the header). Pure. */
export function findTodoPairs(world: PairWorld): TodoPairs {
  const waiting = waitingPayments(world);
  if (waiting.length === 0) return NO_PAIRS;
  // A payment naming an invoice paid already gets the row's “already paid” note, as the bank's notes read it: open
  // items after what pending drafts take, and the ones those drafts take in full counted as paid. The note reads the
  // side the money's way gives; a refund of a credit note pays the other one, so that side is read too.
  const openAfter = world.reservations
    ? applyReservations(world.items, world.reservations)
    : [...world.items];
  const openOf = byAdmin(openAfter);
  const paid = [...world.settled, ...fullyReservedSettledItems(world.items, openAfter)];
  const settledOf = byAdmin(paid);
  const undone = undoneLineIds(world.lines);
  const lines = waiting.filter((l) => {
    const settled = settledOf.get(l.adminId) ?? [];
    if (undone.has(l.id) || hitsOnlySettledItem(l, openOf.get(l.adminId) ?? [], settled)) return false;
    return settledItemHit({ ...l, amount: -l.amount }, settled) === null;
  });
  if (lines.length === 0) return NO_PAIRS;
  const payments = lines.map((l): PairPaymentFacts => {
    const iban = normalizeIban(l.counterpartyIban);
    const name = l.counterpartyName ? normalizeCounterpartyName(l.counterpartyName) : '';
    return {
      id: l.id,
      administrationId: l.adminId,
      amount: l.amount,
      currency: l.currency,
      bookingDate: l.bookingDate,
      counterpartyName: l.counterpartyName,
      counterpartyIban: l.counterpartyIban,
      description: l.description,
      endToEndId: l.endToEndId,
      ibanHolderIds: (iban && world.ibanHolders.get(iban)) || [],
      nameHolderIds: (name && world.nameHolders.get(name)) || [],
    };
  });
  const items = new Map<string, PairItem & { documentCount: number }>();
  const invoices: PairInvoiceFacts[] = [];
  for (const d of world.dossiers) {
    if (!UNBOOKED.has(d.status) || d.setAside || !isPaymentPairKind(d.kind)) continue;
    invoices.push({
      id: d.id,
      administrationId: d.administrationId,
      kind: d.kind,
      amount: d.totalGross,
      currency: d.currency,
      // A document's own date, else the day it arrived.
      date: d.issueDate ?? d.createdAt.slice(0, 10),
      counterpartyId: d.counterpartyId,
      counterpartyName: d.counterpartyName,
      counterpartyIbans: d.counterpartyIbans,
      invoiceNumber: d.invoiceNumber,
      paymentReference: d.paymentReference,
    });
  }
  for (const i of world.items) {
    if (i.documentKind === 'receipt') continue;
    const open =
      world.reservations?.byItem.get(itemReservationKey(i.administrationId, i.side, i.itemRef))?.remaining ??
      i.open;
    if (open === 0) continue;
    const item = {
      administrationId: i.administrationId,
      itemRef: i.itemRef,
      side: i.side,
      open,
      dossierId: i.dossierId,
      documentCount: i.documentCount,
    };
    const id = itemKey(item);
    items.set(id, item);
    // What is open the way it is owed: a payable's money goes out as a purchase invoice's does, a receivable's comes in.
    invoices.push({
      id,
      administrationId: i.administrationId,
      kind: i.side === 'payable' ? 'purchase_invoice' : 'sales_invoice',
      amount: open,
      currency: i.currency,
      date: i.documentDate ?? i.entryDate,
      counterpartyId: i.counterpartyId,
      counterpartyName: i.counterpartyName,
      counterpartyIbans: i.counterpartyIbans ?? [],
      invoiceNumber: i.invoiceNumber,
      paymentReference: i.paymentReference ?? null,
    });
  }
  // What was paid already counts as its party's bills: one that recurs, one a payment names.
  for (const [k, p] of paid.entries()) {
    invoices.push({
      id: `paid\u0000${k}`,
      administrationId: p.administrationId,
      kind: p.side === 'payable' ? 'purchase_invoice' : 'sales_invoice',
      amount: p.original,
      currency: p.currency,
      date: p.lastDate,
      counterpartyId: p.counterpartyId,
      counterpartyName: p.counterpartyName,
      counterpartyIbans: p.counterpartyIbans,
      invoiceNumber: p.invoiceNumber,
      paymentReference: p.paymentReference,
      paid: true,
    });
  }

  const pairs = paymentPairs(payments, invoices);
  const ofLine = new Map<string, LinePair>();
  const paymentOfDossier = new Map<string, DossierPayment>();
  const lineOf = new Map(lines.map((l) => [l.id, l]));
  for (const [lineId, invoiceId] of pairs.invoiceOf) {
    const item = items.get(invoiceId);
    if (item) {
      // An item two documents share is paid in full only by asking which one.
      if (item.documentCount <= 1) {
        const { documentCount: _, ...rest } = item;
        ofLine.set(lineId, { kind: 'item', ...rest });
      }
      continue;
    }
    const line = lineOf.get(lineId);
    if (!line) continue;
    ofLine.set(lineId, { kind: 'dossier', dossierId: invoiceId });
    paymentOfDossier.set(invoiceId, {
      bankLineId: lineId,
      administrationId: line.adminId,
      amount: line.amount,
    });
  }
  return { ofLine, paymentOfDossier };
}

/**
 * Whether booking an invoice's `draft` leaves one open item that a payment of `amount` settles exactly: only then does
 * the tap book both. Pure.
 */
export function draftSettledBy(
  draft: Pick<FinanceProposal, 'lines' | 'bankLineId'>,
  kind: DossierKind,
  amount: number,
): boolean {
  if (draft.bankLineId || !isPaymentPairKind(kind)) return false;
  const refs = new Set(draft.lines.flatMap((l) => (l.itemRef ? [l.itemRef] : [])));
  if (refs.size !== 1) return false;
  const side = kind.startsWith('sales_') ? 'receivable' : 'payable';
  const open = openAmountOf(
    side,
    draft.lines.filter((l) => l.itemRef !== null),
  );
  return open !== 0 && open === (side === 'receivable' ? amount : -amount);
}

const f = financeDossiers.fields;

/** What a payment's match reads of a dossier: its kind, money, date and party, nothing of its lines or text. */
export const PAIR_DOSSIER_COLUMNS = {
  id: financeDossiers.id,
  adminId: financeDossiers.adminId,
  status: financeDossiers.status,
  kind: financeDossiers.kind,
  setAsideAt: financeDossiers.setAsideAt,
  createdAt: financeDossiers.createdAt,
  counterpartyId: financeDossiers.counterpartyId,
  issueDate: sql<string | null>`${f}->>'issueDate'`,
  invoiceNumber: sql<string | null>`${f}->>'invoiceNumber'`,
  currency: sql<string | null>`${f}->>'currency'`,
  paymentReference: sql<string | null>`${f}->>'paymentReference'`,
  total: sql<string | null>`coalesce(${f}->>'totalGross', ${f}->>'amountDue')`,
  buyer: sql<string | null>`${f}->'buyer'->>'name'`,
  supplier: sql<string | null>`${f}->'supplier'->>'name'`,
  party: financeCounterparties.name,
  ibans: financeCounterparties.ibans,
};

/** A dossier row as read for To do into what a pair weighs. */
export function toPairDossier(d: {
  id: string;
  adminId: string | null;
  status: string;
  kind: string;
  setAsideAt: Date | null;
  createdAt: Date;
  counterpartyId: string | null;
  issueDate: string | null;
  invoiceNumber: string | null;
  currency: string | null;
  paymentReference: string | null;
  total: string | null;
  buyer: string | null;
  supplier: string | null;
  party: string | null;
  ibans: string[] | null;
}): PairDossier {
  const total = d.total !== null && /^-?\d+$/.test(d.total) ? Number(d.total) : null;
  return {
    id: d.id,
    administrationId: d.adminId,
    status: d.status as DossierStatus,
    kind: d.kind as DossierKind,
    setAside: d.setAsideAt !== null,
    totalGross: total !== null && Number.isSafeInteger(total) ? total : null,
    currency: d.currency,
    issueDate: d.issueDate && /^\d{4}-\d{2}-\d{2}$/.test(d.issueDate) ? d.issueDate : null,
    createdAt: d.createdAt.toISOString(),
    counterpartyId: d.counterpartyId,
    counterpartyName: d.party ?? (SALES_KINDS.has(d.kind) ? d.buyer : d.supplier),
    counterpartyIbans: d.ibans ?? [],
    invoiceNumber: d.invoiceNumber,
    paymentReference: d.paymentReference,
  };
}

async function unbookedDossiers(
  db: Reader,
  burrowId: string,
  where: 'staging' | 'filed',
  scan: number,
  adminId?: string,
): Promise<PairDossier[]> {
  const rows = await db
    .select(PAIR_DOSSIER_COLUMNS)
    .from(financeDossiers)
    .leftJoin(financeCounterparties, eq(financeCounterparties.id, financeDossiers.counterpartyId))
    .where(
      and(
        eq(financeDossiers.burrowId, burrowId),
        where === 'staging' ? isNull(financeDossiers.adminId) : isNotNull(financeDossiers.adminId),
        adminId ? eq(financeDossiers.adminId, adminId) : undefined,
        inArray(financeDossiers.status, [...UNBOOKED]),
        isNull(financeDossiers.setAsideAt),
        inArray(financeDossiers.kind, [
          'purchase_invoice',
          'purchase_credit_note',
          'sales_invoice',
          'sales_credit_note',
        ]),
      ),
    )
    .orderBy(asc(financeDossiers.createdAt), asc(financeDossiers.id))
    .limit(scan);
  return rows.map(toPairDossier);
}

/**
 * The payments that wait with no open question, of one business or (without `adminId`) of every business: “Which
 * business?”'s To do reads no bank lines itself.
 */
async function waitingLines(
  db: Reader,
  burrowId: string,
  adminId: string | null,
  scan: number,
): Promise<BankLineRow[]> {
  const rows = await db
    .select({ line: financeBankLines })
    .from(financeBankLines)
    .innerJoin(financeAdministrations, eq(financeAdministrations.id, financeBankLines.adminId))
    .where(
      and(
        eq(financeBankLines.burrowId, burrowId),
        adminId ? eq(financeBankLines.adminId, adminId) : undefined,
        eq(financeBankLines.status, 'new'),
        isNull(financeBankLines.proposalId),
        gte(financeBankLines.bookingDate, financeAdministrations.startDate),
        sql`not exists (select 1 from ${financeQuestions} q where q.bank_line_id = ${financeBankLines.id} and q.status = 'open')`,
      ),
    )
    .orderBy(asc(financeBankLines.bookingDate), asc(financeBankLines.id))
    .limit(scan);
  return rows.map((r) => r.line);
}

/** What To do read already, which the pairs reuse. */
export interface PairPreloaded {
  /**
   * Whether its reads hold everything that waits: a read cut at its limit may leave out the invoice or payment that
   * makes a pair two-way, so then nothing pairs.
   */
  complete: boolean;
  lines: readonly BankLineRow[];
  dossiers: readonly PairDossier[];
  items: readonly OpenItemRow[];
  reservations: ReservationResult | undefined;
  ownAccounts: ReadonlyMap<string, readonly OwnBankAccount[]>;
  bounds: ReadonlyMap<string, PostingBounds>;
  askedLineIds: ReadonlySet<string>;
}

/**
 * The pairs of To do's scope, reading what its own read left out: a business's To do also reads the invoices that wait
 * for “Which business?”, and that To do every business's waiting payments with what they could pay.
 */
export async function loadTodoPairs(
  db: Reader,
  burrowId: string,
  scope: { administrationId?: string | undefined; staging?: boolean | undefined },
  pre: PairPreloaded,
  scan: number,
): Promise<TodoPairs> {
  if (!pre.complete) return NO_PAIRS;
  let world: PairPreloaded = pre;
  if (scope.staging) {
    const lines = await waitingLines(db, burrowId, null, scan);
    if (lines.length === 0) return NO_PAIRS;
    const adminIds = [...new Set(lines.map((l) => l.adminId))];
    const [filed, items, ownAccounts, bounds] = await Promise.all([
      unbookedDossiers(db, burrowId, 'filed', scan),
      openItems(db, adminIds),
      ownBankAccounts(db, adminIds),
      postingBounds(db, adminIds),
    ]);
    world = {
      complete: lines.length < scan && filed.length < scan,
      lines,
      dossiers: [...pre.dossiers, ...filed],
      items,
      reservations: await loadItemReservations(db, burrowId, items),
      ownAccounts,
      bounds,
      askedLineIds: new Set(),
    };
  } else if (scope.administrationId) {
    if (pre.lines.length === 0) return NO_PAIRS;
    const staging = await unbookedDossiers(db, burrowId, 'staging', scan);
    world = { ...pre, complete: staging.length < scan, dossiers: [...pre.dossiers, ...staging] };
  }
  return world.complete ? pairsOf(db, burrowId, world) : NO_PAIRS;
}

/**
 * The pair of one waiting payment, weighed again as its business's To do weighs it (its business's waiting payments,
 * documents and open items, and the documents that wait for “Which business?”), read in the caller's transaction: the
 * tap that books a pair books only what this still says. Null when the payment pairs with nothing now.
 */
export async function pairOfLine(db: Reader, burrowId: string, line: BankLineRow): Promise<LinePair | null> {
  const adminIds = [line.adminId];
  const [lines, filed, staging, items, ownAccounts, bounds] = await Promise.all([
    waitingLines(db, burrowId, line.adminId, PAIR_SCAN),
    unbookedDossiers(db, burrowId, 'filed', PAIR_SCAN, line.adminId),
    unbookedDossiers(db, burrowId, 'staging', PAIR_SCAN),
    openItems(db, adminIds),
    ownBankAccounts(db, adminIds),
    postingBounds(db, adminIds),
  ]);
  // A payment with an open question isn't one To do pairs; a read cut at its limit may miss what makes it two-way.
  if (!lines.some((l) => l.id === line.id)) return null;
  if (Math.max(lines.length, filed.length, staging.length) >= PAIR_SCAN) return null;
  const pairs = await pairsOf(db, burrowId, {
    complete: true,
    lines,
    dossiers: [...filed, ...staging],
    items,
    reservations: await loadItemReservations(db, burrowId, items),
    ownAccounts,
    bounds,
    askedLineIds: new Set(),
  });
  return pairs.ofLine.get(line.id) ?? null;
}

/** The pairs of `world`, with what only its lines need: their books' currency, their IBANs' holders, holds, paid bills. */
async function pairsOf(db: Reader, burrowId: string, world: PairPreloaded): Promise<TodoPairs> {
  const adminIds = [...new Set(world.lines.map((l) => l.adminId))];
  if (adminIds.length === 0) return NO_PAIRS;
  const earliest = world.lines.reduce(
    (min, l) => (l.bookingDate < min ? l.bookingDate : min),
    world.lines[0]?.bookingDate ?? '',
  );
  const names = [
    ...new Set(
      world.lines.flatMap((l) => (l.counterpartyName ? [normalizeCounterpartyName(l.counterpartyName)] : [])),
    ),
  ].filter(Boolean);
  const [currencies, holders, held, settled, named] = await Promise.all([
    db
      .select({ id: financeAdministrations.id, baseCurrency: financeAdministrations.baseCurrency })
      .from(financeAdministrations)
      .where(inArray(financeAdministrations.id, adminIds)),
    counterpartiesByIbans(
      db,
      burrowId,
      world.lines.map((l) => l.counterpartyIban),
    ),
    lineHolders(
      db,
      burrowId,
      world.lines.map((l) => l.id),
    ),
    settledItems(db, adminIds, { since: twoYearsBefore(earliest) }),
    names.length > 0
      ? db
          .select({ id: financeCounterparties.id, nameNorm: financeCounterparties.nameNorm })
          .from(financeCounterparties)
          .where(
            and(eq(financeCounterparties.burrowId, burrowId), inArray(financeCounterparties.nameNorm, names)),
          )
      : [],
  ]);
  const nameHolders = new Map<string, string[]>();
  for (const r of named) nameHolders.set(r.nameNorm, [...(nameHolders.get(r.nameNorm) ?? []), r.id]);
  return findTodoPairs({
    ...world,
    baseCurrency: new Map(currencies.map((c) => [c.id, c.baseCurrency])),
    ibanHolders: new Map([...holders].map(([iban, list]) => [iban, list.map((h) => h.id)])),
    heldLineIds: new Set(held.keys()),
    settled,
    nameHolders,
  });
}
