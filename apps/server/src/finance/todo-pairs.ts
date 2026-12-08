/**
 * To do's payment pairs (docs/architecture/finance.md, To do): the waiting payments and the invoices that fit each
 * other only (core's `paymentPairs`), so To do can offer the two booked in one tap (`finance.bookPair`) and “Which
 * business?” can name the business whose account paid.
 *
 * A payment waits when its line is `new` without a draft or an open question, on a day its business's books take, in
 * the books' own currency, one payment rather than a batch, not to another of the business's own accounts, not held by
 * a receipt, not naming an invoice that is paid already (the row's “already paid” note, read on both sides so a second
 * refund of a credit note counts too: a second payment of a paid bill is no payment of another one), and not undone by
 * a line of the opposite amount from the same account within two weeks, booked or not (a direct debit the bank
 * reversed). Its invoices are the documents not booked yet (read, waiting for a look, a choice or their draft; not set
 * aside) and what is still open on the ones booked (after what pending drafts take), a booked receipt's too when the
 * owner said the business's card paid it. Other receipts, open or not booked yet, and bills paid already never pair but
 * count as their party's bills. A pair stands only when the payment's own check
 * would book it as the tap books it (`evaluatePaysItemChoice`: a name another party has, without a long reference,
 * needs a look). Every To do and the tap weigh pairs over the same read of the whole Whombat (`readPairWorld`), so a
 * pair one shows is the pair the other books.
 */
import type { DossierKind, DossierStatus, FinanceProposal } from '@whombat/core';
import {
  addDays,
  bankLineName,
  counterpartyNamesMatch,
  isPaymentPairKind,
  normalizeIban,
  openAmountOf,
  type PairInvoiceFacts,
  type PairPaymentFacts,
  payeeName,
  paymentPairs,
} from '@whombat/core/finance';
import { and, asc, eq, gte, inArray, isNull, lte, sql } from 'drizzle-orm';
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
  type CounterpartyIbanHolder,
  counterpartiesByIbans,
  dayBlockedReason,
  lineAfterBusinessEnd,
  type OpenItemRow,
  openItems,
  type PostingBounds,
  postingBounds,
} from './booking/facts';
import { evaluatePaysItemChoice } from './booking/match';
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
import { cardPaidReceipts } from './receipts/asks';
import { lineHolders } from './receipts/holds';

type Reader = Db | Tx;

/** How many lines and documents one read of pairs weighs at most (To do's own scan). */
export const PAIR_SCAN = 5_000;

/** How far apart a payment and the line that undoes it are at most, in days. */
const UNDO_DAYS = 14;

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

/** Everything a pair is weighed against, read in one snapshot. */
export interface PairWorld {
  /** Bank lines `new` without a draft, before the waiting filter (`waitingPayments`). */
  lines: readonly BankLineRow[];
  /** Lines of any status that could undo one of `lines` (the opposite amount within two weeks). */
  counterLines: readonly BankLineRow[];
  dossiers: readonly PairDossier[];
  items: readonly OpenItemRow[];
  reservations: ReservationResult | undefined;
  ownAccounts: ReadonlyMap<string, readonly OwnBankAccount[]>;
  bounds: ReadonlyMap<string, PostingBounds>;
  baseCurrency: ReadonlyMap<string, string>;
  /** Lines with an open question: the question is their row. */
  askedLineIds: ReadonlySet<string>;
  /** By normalized IBAN: the counterparties known to hold it. */
  ibanHolders: ReadonlyMap<string, readonly CounterpartyIbanHolder[]>;
  /** Lines a receipt holds: the receipt is booked on them. */
  heldLineIds: ReadonlySet<string>;
  /** The items paid already in the lines' businesses, as the row's “already paid” note reads them. */
  settled: readonly SettledItemFacts[];
  /** By name as counterparties compare names (`normalizeCounterpartyName`): the counterparties of that name. */
  nameHolders: ReadonlyMap<string, readonly string[]>;
  /** Every party, as the payment's own check compares a line's name with theirs. */
  counterparties: readonly { id: string; name: string }[];
  /**
   * The booked receipts the owner said the business's card paid (`<business>\0<item>`, `cardPaidReceipts`): their card
   * payment pairs with them as an invoice's does. Every other receipt only counts as its party's bill.
   */
  cardReceipts: ReadonlySet<string>;
}

/** The lines of `world` that are waiting payments, before the “already paid” check (see the header). Pure. */
export function waitingPayments(
  world: Pick<
    PairWorld,
    'lines' | 'askedLineIds' | 'heldLineIds' | 'baseCurrency' | 'bounds' | 'ownAccounts'
  >,
): BankLineRow[] {
  return world.lines.filter((l) => {
    if (l.status !== 'new' || l.proposalId !== null || l.amount === 0) return false;
    if (world.askedLineIds.has(l.id) || world.heldLineIds.has(l.id) || (l.transactionCount ?? 1) > 1)
      return false;
    const base = world.baseCurrency.get(l.adminId);
    if (!base || base.toUpperCase() !== l.currency.toUpperCase()) return false;
    const bounds = world.bounds.get(l.adminId);
    if (
      !bounds ||
      dayBlockedReason(l.bookingDate, bounds) !== null ||
      lineAfterBusinessEnd(l.bookingDate, bounds)
    )
      return false;
    return !isOwnAccountLine(l, world.ownAccounts);
  });
}

const moneyKey = (amount: number, currency: string) => `${Math.abs(amount)}|${currency.toUpperCase()}`;

const itemKey = (i: Pick<PairItem, 'administrationId' | 'side' | 'itemRef'>) =>
  `item\u0000${itemReservationKey(i.administrationId, i.side, i.itemRef)}`;

/** By business: `list` as it falls to each. */
function byAdmin<T extends { administrationId: string }>(list: readonly T[]): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const x of list) {
    const group = out.get(x.administrationId);
    if (group) group.push(x);
    else out.set(x.administrationId, [x]);
  }
  return out;
}

/** Whether two lines are the same sender's: by account when both carry one (a returned debit often has none), else name. */
function sameSender(iban: string | null, a: BankLineRow, b: BankLineRow): boolean {
  const other = normalizeIban(b.counterpartyIban);
  return iban && other ? iban === other : counterpartyNamesMatch(a.counterpartyName, b.counterpartyName);
}

/** Of `waiting`, the lines another line of the opposite amount from the same account undoes within two weeks. Pure. */
function undoneLineIds(waiting: readonly BankLineRow[], others: readonly BankLineRow[]): Set<string> {
  const out = new Set<string>();
  const byMoney = new Map<string, BankLineRow[]>();
  const keyOf = (l: BankLineRow, amount: number) => `${l.adminId}|${amount}|${l.currency.toUpperCase()}`;
  for (const l of [...waiting, ...others]) {
    if (l.amount === 0) continue;
    const key = keyOf(l, l.amount);
    const group = byMoney.get(key) ?? [];
    if (!group.some((g) => g.id === l.id)) byMoney.set(key, [...group, l]);
  }
  for (const a of waiting) {
    const iban = normalizeIban(a.counterpartyIban);
    const undone = (byMoney.get(keyOf(a, -a.amount)) ?? []).some(
      (b) =>
        b.id !== a.id &&
        b.bookingDate >= addDays(a.bookingDate, -UNDO_DAYS) &&
        b.bookingDate <= addDays(a.bookingDate, UNDO_DAYS) &&
        sameSender(iban, a, b),
    );
    if (undone) out.add(a.id);
  }
  return out;
}

/** Whether the payment's own check, as the tap books it, would ask for a look at `line` paying `invoice`. */
function checkStops(
  line: BankLineRow,
  invoice: PairInvoiceFacts,
  side: 'receivable' | 'payable',
  world: Pick<PairWorld, 'ibanHolders' | 'counterparties'>,
): boolean {
  const { lookReasons } = evaluatePaysItemChoice({
    line,
    item: {
      itemRef: invoice.id,
      side,
      counterpartyId: invoice.counterpartyId,
      counterpartyName: invoice.counterpartyName,
      counterpartyIbans: invoice.counterpartyIbans,
      invoiceNumber: invoice.invoiceNumber,
      paymentReference: invoice.paymentReference,
      documentCount: 1,
    },
    availableOpen: side === 'receivable' ? line.amount : -line.amount,
    // Another bill of the same amount is the pair's own question, weighed among its party's bills.
    hasOtherExactAmountItem: false,
    holdersByIban: world.ibanHolders,
    allCounterparties: world.counterparties,
    hasOverpaymentPlaceholder: false,
  });
  return lookReasons.length > 0;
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
  const undone = undoneLineIds(waiting, [...world.lines, ...world.counterLines]);
  const lines = waiting.filter((l) => {
    const settled = settledOf.get(l.adminId) ?? [];
    if (undone.has(l.id) || hitsOnlySettledItem(l, openOf.get(l.adminId) ?? [], settled)) return false;
    return settledItemHit({ ...l, amount: -l.amount }, settled) === null;
  });
  if (lines.length === 0) return NO_PAIRS;
  const payments = lines.map((l): PairPaymentFacts & { nameMatchIds?: string[] } => {
    const iban = normalizeIban(l.counterpartyIban);
    // Named as the payment's payee: on one a provider collected, the shop before “via”; on a card payment without a
    // name, the shop its words name, which other parties' names are weighed against as a name is.
    const payee = payeeName(bankLineName(l));
    const name = payee ? normalizeCounterpartyName(payee) : '';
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
      ibanHolderIds: ((iban && world.ibanHolders.get(iban)) || []).map((h) => h.id),
      nameHolderIds: (name && world.nameHolders.get(name)) || [],
    };
  });
  const items = new Map<string, PairItem & { documentCount: number }>();
  const invoices: PairInvoiceFacts[] = [];
  for (const d of world.dossiers) {
    const receipt = d.kind === 'receipt';
    if (!UNBOOKED.has(d.status) || d.setAside || (!receipt && !isPaymentPairKind(d.kind))) continue;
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
      // A receipt never pairs (it may have been paid in cash or privately), but it is one of its party's bills.
      ...(receipt ? { paid: true } : {}),
    });
  }
  for (const i of world.items) {
    const open =
      world.reservations?.byItem.get(itemReservationKey(i.administrationId, i.side, i.itemRef))?.remaining ??
      i.open;
    if (open === 0) continue;
    // A booked receipt the owner said the business's card paid pairs with that card payment as an invoice does; any
    // other receipt may have been paid in cash or privately, and only counts as its party's bill.
    if (i.documentKind === 'receipt' && !world.cardReceipts.has(`${i.administrationId}\0${i.itemRef}`)) {
      invoices.push({
        id: itemKey(i),
        administrationId: i.administrationId,
        kind: 'receipt',
        amount: open,
        billed: i.original ? Math.abs(i.original) : null,
        currency: i.currency,
        date: i.documentDate ?? i.entryDate,
        counterpartyId: i.counterpartyId,
        counterpartyName: i.counterpartyName,
        counterpartyIbans: i.counterpartyIbans ?? [],
        invoiceNumber: i.invoiceNumber,
        paymentReference: i.paymentReference ?? null,
        paid: true,
      });
      continue;
    }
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
      billed: i.original ? Math.abs(i.original) : null,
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
      billed: p.billed ?? p.original,
    });
  }

  // The parties whose names match each line's as bank lines compare them, for the lines whose amount some invoice has.
  const amounts = new Set(
    invoices.flatMap((i) => (!i.paid && i.amount && i.currency ? [moneyKey(i.amount, i.currency)] : [])),
  );
  for (const p of payments) {
    const payee = payeeName(bankLineName(p));
    if (!payee || !amounts.has(moneyKey(p.amount, p.currency))) continue;
    p.nameMatchIds = world.counterparties.flatMap((c) =>
      counterpartyNamesMatch(payee, c.name) ? [c.id] : [],
    );
  }
  const pairs = paymentPairs(payments, invoices);
  const ofLine = new Map<string, LinePair>();
  const paymentOfDossier = new Map<string, DossierPayment>();
  const lineOf = new Map(lines.map((l) => [l.id, l]));
  const invoiceOf = new Map(invoices.map((i) => [i.id, i]));
  for (const [lineId, invoiceId] of pairs.invoiceOf) {
    const item = items.get(invoiceId);
    const line = lineOf.get(lineId);
    const invoice = invoiceOf.get(invoiceId);
    if (!line || !invoice) continue;
    const side = item?.side ?? (String(invoice.kind).startsWith('sales_') ? 'receivable' : 'payable');
    // What the tap would only book after a look is no pair.
    if (checkStops(line, invoice, side, world)) continue;
    if (item) {
      // An item two documents share is paid in full only by asking which one.
      if (item.documentCount <= 1) {
        const { documentCount: _, ...rest } = item;
        ofLine.set(lineId, { kind: 'item', ...rest });
      }
      continue;
    }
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

async function unbookedDossiers(db: Reader, burrowId: string, scan: number): Promise<PairDossier[]> {
  const rows = await db
    .select(PAIR_DOSSIER_COLUMNS)
    .from(financeDossiers)
    .leftJoin(financeCounterparties, eq(financeCounterparties.id, financeDossiers.counterpartyId))
    .where(
      and(
        eq(financeDossiers.burrowId, burrowId),
        inArray(financeDossiers.status, [...UNBOOKED]),
        isNull(financeDossiers.setAsideAt),
        inArray(financeDossiers.kind, [
          'purchase_invoice',
          'purchase_credit_note',
          'sales_invoice',
          'sales_credit_note',
          'receipt',
        ]),
      ),
    )
    .orderBy(asc(financeDossiers.createdAt), asc(financeDossiers.id))
    .limit(scan);
  return rows.map(toPairDossier);
}

/** Every business's payments that wait with no open question. */
async function waitingLines(db: Reader, burrowId: string, scan: number): Promise<BankLineRow[]> {
  const rows = await db
    .select({ line: financeBankLines })
    .from(financeBankLines)
    .innerJoin(financeAdministrations, eq(financeAdministrations.id, financeBankLines.adminId))
    .where(
      and(
        eq(financeBankLines.burrowId, burrowId),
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

/** The lines of any status, booked or ignored too, that could undo one of `lines`: the opposite amount within two weeks. */
async function counterLinesOf(
  db: Reader,
  burrowId: string,
  lines: readonly BankLineRow[],
  scan: number,
): Promise<BankLineRow[]> {
  const days = lines.map((l) => l.bookingDate).sort();
  const [first, last] = [days[0], days.at(-1)];
  if (!first || !last) return [];
  const rows = await db
    .select({ line: financeBankLines })
    .from(financeBankLines)
    .where(
      and(
        eq(financeBankLines.burrowId, burrowId),
        inArray(financeBankLines.amount, [...new Set(lines.map((l) => -l.amount))]),
        gte(financeBankLines.bookingDate, addDays(first, -UNDO_DAYS)),
        lte(financeBankLines.bookingDate, addDays(last, UNDO_DAYS)),
      ),
    )
    .limit(scan);
  return rows.map((r) => r.line);
}

/**
 * The parties the waiting lines could name, by the names they carry or the IBAN they come from. Their names are
 * compared in memory word by word (`counterpartyNamesMatch`); this reads a little more than that compares (one name's
 * letters inside the other's, spaces left out), so no party a line names is left out, and a Whombat with many parties
 * still weighs its pairs.
 */
async function partiesForLines(
  db: Reader,
  burrowId: string,
  lines: readonly BankLineRow[],
  scan: number,
): Promise<{ id: string; name: string; nameNorm: string }[]> {
  const names = new Set<string>();
  const ibans = new Set<string>();
  for (const l of lines) {
    const own = bankLineName(l);
    for (const name of [l.counterpartyName, own, own ? payeeName(own) : null]) {
      const compact = name ? normalizeCounterpartyName(name).replace(/ /g, '') : '';
      if (compact) names.add(compact);
    }
    const iban = normalizeIban(l.counterpartyIban);
    if (iban) ibans.add(iban);
  }
  if (names.size === 0 && ibans.size === 0) return [];
  const list = (values: Set<string>) =>
    sql`array[${sql.join(
      [...values].map((v) => sql`${v}`),
      sql`, `,
    )}]::text[]`;
  const compact = sql`replace(${financeCounterparties.nameNorm}, ' ', '')`;
  const byName =
    names.size === 0
      ? sql`false`
      : sql`(${compact} <> '' and exists (select 1 from unnest(${list(names)}) as n(v)
          where strpos(n.v, ${compact}) > 0 or strpos(${compact}, n.v) > 0))`;
  const byIban =
    ibans.size === 0 ? sql`false` : sql`jsonb_exists_any(${financeCounterparties.ibans}, ${list(ibans)})`;
  return db
    .select({
      id: financeCounterparties.id,
      name: financeCounterparties.name,
      nameNorm: financeCounterparties.nameNorm,
    })
    .from(financeCounterparties)
    .where(and(eq(financeCounterparties.burrowId, burrowId), sql`(${byName} or ${byIban})`))
    .limit(scan);
}

/**
 * What a read of pairs weighs, the same for every To do and for the tap: the whole Whombat's waiting payments, its
 * documents not booked yet (receipts too, as their party's bills), every business's open items with what pending
 * drafts take, the bills paid in the last two years, the lines that could undo a payment, and the parties the lines
 * could name (`partiesForLines`). Null when there is no waiting payment, or when a read stopped at its limit: what it
 * left out could be the second invoice or payment that makes a pair two-way.
 */
async function readPairWorld(db: Reader, burrowId: string, scan: number): Promise<PairWorld | null> {
  const lines = await waitingLines(db, burrowId, scan);
  if (lines.length === 0 || lines.length >= scan) return null;
  const admins = await db
    .select({ id: financeAdministrations.id, baseCurrency: financeAdministrations.baseCurrency })
    .from(financeAdministrations)
    .where(eq(financeAdministrations.burrowId, burrowId));
  const adminIds = admins.map((a) => a.id);
  const lineAdminIds = [...new Set(lines.map((l) => l.adminId))];
  const earliest = lines.reduce(
    (min, l) => (l.bookingDate < min ? l.bookingDate : min),
    lines[0]?.bookingDate ?? '',
  );
  const [dossiers, items, ownAccounts, bounds, counterLines, holders, held, settled, parties] =
    await Promise.all([
      unbookedDossiers(db, burrowId, scan),
      openItems(db, adminIds),
      ownBankAccounts(db, lineAdminIds),
      postingBounds(db, lineAdminIds),
      counterLinesOf(db, burrowId, lines, scan),
      counterpartiesByIbans(
        db,
        burrowId,
        lines.map((l) => l.counterpartyIban),
      ),
      lineHolders(
        db,
        burrowId,
        lines.map((l) => l.id),
      ),
      settledItems(db, adminIds, { since: twoYearsBefore(earliest) }),
      partiesForLines(db, burrowId, lines, scan),
    ]);
  if (Math.max(dossiers.length, counterLines.length, parties.length) >= scan) return null;
  const nameHolders = new Map<string, string[]>();
  for (const r of parties) {
    const ids = nameHolders.get(r.nameNorm);
    if (ids) ids.push(r.id);
    else nameHolders.set(r.nameNorm, [r.id]);
  }
  const [reservations, cardReceipts] = await Promise.all([
    loadItemReservations(db, burrowId, items),
    cardPaidReceipts(db, items),
  ]);
  return {
    lines,
    counterLines,
    dossiers,
    items,
    reservations,
    ownAccounts,
    bounds,
    baseCurrency: new Map(admins.map((a) => [a.id, a.baseCurrency])),
    askedLineIds: new Set(),
    ibanHolders: holders,
    heldLineIds: new Set(held.keys()),
    settled,
    nameHolders,
    counterparties: parties.map(({ id, name }) => ({ id, name })),
    cardReceipts,
  };
}

/**
 * To do's pairs, weighed over the whole Whombat whatever the page's scope (`readPairWorld`), so every To do and the tap
 * agree. `complete` says whether To do's own reads, which the rows' buttons come from, held everything.
 */
export async function loadTodoPairs(
  db: Reader,
  burrowId: string,
  complete: boolean,
  scan: number,
): Promise<TodoPairs> {
  if (!complete) return NO_PAIRS;
  const world = await readPairWorld(db, burrowId, scan);
  return world ? findTodoPairs(world) : NO_PAIRS;
}

/**
 * Every pair of the whole Whombat with the waiting payments they were weighed among, read in the caller's transaction
 * as To do and the tap weigh them: what Whombat books by itself (`booking/sure-pairs.ts`). Null when nothing waits or a
 * read stopped at its limit.
 */
export async function readTodoPairs(
  db: Reader,
  burrowId: string,
): Promise<{ pairs: TodoPairs; lines: readonly BankLineRow[] } | null> {
  const world = await readPairWorld(db, burrowId, PAIR_SCAN);
  return world ? { pairs: findTodoPairs(world), lines: world.lines } : null;
}

/**
 * The pair of one waiting payment, weighed again as To do weighs it, read in the caller's transaction: the tap that
 * books a pair books only what this still says. Null when the payment pairs with nothing now.
 */
export async function pairOfLine(db: Reader, burrowId: string, line: BankLineRow): Promise<LinePair | null> {
  const world = await readPairWorld(db, burrowId, PAIR_SCAN);
  // A payment with an open question isn't one To do pairs.
  if (!world?.lines.some((l) => l.id === line.id)) return null;
  return findTodoPairs(world).ofLine.get(line.id) ?? null;
}

/**
 * The one waiting payment of a document, weighed as To do weighs it (over the whole Whombat): what a document's page
 * names as evidence of whose invoice it is. Null when nothing pairs with it, or the read was cut at its limit.
 */
export async function paymentOfDossier(
  db: Reader,
  burrowId: string,
  dossierId: string,
): Promise<DossierPayment | null> {
  const world = await readPairWorld(db, burrowId, PAIR_SCAN);
  return world ? (findTodoPairs(world).paymentOfDossier.get(dossierId) ?? null) : null;
}
