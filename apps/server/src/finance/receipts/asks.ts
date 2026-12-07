/**
 * Which open receipts and purchase invoices ask how they were paid (To do kind `item`), read the same way by To do and,
 * under the write lock, by the answer (`items.ts`): a booked receipt or purchase invoice whose item is still open after
 * pending drafts, once the statements of every bank account it could have been paid from cover its days without a gap,
 * not put off, and with no unpaired money-out line of exactly its open amount in those days that could pay it (then the
 * row points to that line instead of asking: *Add receipt* for a receipt, *Pays an invoice* for an invoice). Each line
 * is one item's at most, the best fit first (core's `itemPayments`): the same business, the exact amount, the day the
 * money went (a card payment's own day) in the item's window, a line naming the item's party before one that doesn't,
 * then the fewest days apart; two fits equally good leave both without a payment. An invoice never points to a line its
 * party is known to differ from. One item is read (the answer's) the way all of its business's are, so it points where
 * To do showed it pointing.
 *
 * What the owner said counts too: a receipt the business's card paid (*Business card*, or said on its form) doesn't ask
 * until the card day it waits for, and points to a fitting line as soon as one comes in, up to that day (past its own
 * days only a line that shows it is the card payment); a receipt whose form says *My own money* or *Cash* asks once it
 * is booked, without waiting for the bank's statements, with that answer ready (`said`). The owner's rules read the
 * same weighing (`claimedLines`) and leave every line an open item may be paid by to that item. Docs:
 * docs/decisions/finance.md, receipts with their payment, and own money.
 */
import {
  FINANCE_INVOICE_GROUPS_MAX,
  FINANCE_RECEIPT_GROUP_MAX,
  type FinanceInvoiceGroup,
  type FinanceItemAsk,
  type FinanceItemPaidBy,
  type FinanceReceiptFacts,
  type FinanceReceiptGroup,
  type FormKind,
  type ReceiptPaidWith,
} from '@whombat/core';
import {
  addDays,
  bankLinePaidOn,
  type CoverAccount,
  type ItemPaymentFit,
  itemAsksNow,
  itemLaterUntil,
  itemPayments,
  itemPaymentWindow,
  openReceiptDay,
  pairParties,
  readCardPayment,
  statementsCover,
  type TodoPlace,
} from '@whombat/core/finance';
import { and, eq, gte, inArray, isNull, lt, lte, notExists, sql } from 'drizzle-orm';
import type { Db, Tx } from '../../db/client';
import {
  financeAccounts,
  financeAdministrations,
  financeBankAccounts,
  financeBankLines,
  financeBankStatements,
  financeDossiers,
  financeEntries,
  financeItemWaits,
  financeLines,
  financePostings,
  financeProposals,
} from '../../db/schema/index';
import { uniqueOpenRoleAccount } from '../booking/answers';
import { type OpenItemRow, openItems, type PostingBounds, postingBounds } from '../booking/facts';
import { computeCanPaysItem } from '../booking/pays-item';
import { itemReservationKey, loadItemReservations } from '../booking/reservations';
import { readsFinanceDocumentGuesses, readsFinanceDocumentStanding } from '../views';
import { ownMoneyAccount } from './accounts';
import { lineHolders } from './holds';

type Reader = Db | Tx;

/** The kinds of document whose open item asks how it was paid. */
export const ASKING_KINDS: ReadonlySet<string> = new Set(['receipt', 'purchase_invoice']);

/** An open item that asks, with what its row and its answers need. */
export interface ItemAskFound {
  place: TodoPlace;
  ask: FinanceItemAsk;
  /**
   * The last real day statements cover from the document's day (`StatementsCoverage.through`): what *Later* puts the
   * question off past.
   */
  covered: string;
  /** Every account that could have paid closed with its statements (`StatementsCoverage.unbounded`). */
  unbounded: boolean;
  /** The day a payment drafted from an answer is dated: the document's, at the earliest the books' start, in an open month. */
  entryDate: string;
}

/** Which items to read: every business of the box, or one item of one business (the answer, under the write lock). */
export interface AskFilter {
  adminId?: string;
  itemRef?: string;
  /** The business's day today: what a put-off waits for once every account closed. */
  today: string;
  /**
   * Read for the owner's rules instead (`claimedLines`): every booked open item of these amounts, asking yet or not, and
   * each line any of them may be paid by goes into `found`; nothing is returned.
   */
  claims?: { amounts: ReadonlySet<number>; found: Set<string> };
}

/**
 * The day an answer's payment is dated: the document's own, at the earliest the books' first day, moved to the first day
 * of the next open month when its month is closed.
 */
export function memorialDay(documentDate: string, bounds: PostingBounds | undefined): string {
  const base = bounds && documentDate < bounds.startDate ? bounds.startDate : documentDate;
  return openReceiptDay(base, bounds?.closedMonths ?? new Set<string>());
}

/**
 * Per business, its bank accounts' statements with each account's first and last open day. The first day is its ledger
 * account's when set, else the start of its first statement when that statement opens at zero (a new account); else
 * unknown, and the account counts for every day.
 */
async function coverAccounts(db: Reader, adminIds: readonly string[]): Promise<Map<string, CoverAccount[]>> {
  const rows = await db
    .select({
      adminId: financeBankStatements.adminId,
      bankAccountId: financeBankStatements.bankAccountId,
      from: financeBankStatements.fromDate,
      to: financeBankStatements.toDate,
      openingBalance: financeBankStatements.openingBalance,
      closingBalance: financeBankStatements.closingBalance,
      linesInFile: financeBankStatements.linesInFile,
      linesTotal: financeBankStatements.linesTotal,
      activeFrom: financeAccounts.activeFrom,
      closedAfter: financeAccounts.activeUntil,
    })
    .from(financeBankStatements)
    .innerJoin(financeBankAccounts, eq(financeBankAccounts.id, financeBankStatements.bankAccountId))
    .innerJoin(financeAccounts, eq(financeAccounts.id, financeBankAccounts.accountId))
    .where(inArray(financeBankStatements.adminId, [...adminIds]));
  const byAccount = new Map<
    string,
    { adminId: string; ranges: { from: string; to: string }[]; first: (typeof rows)[number] }
  >();
  for (const r of rows) {
    const held = byAccount.get(r.bankAccountId) ?? { adminId: r.adminId, ranges: [], first: r };
    held.ranges.push({ from: r.from, to: r.to });
    if (r.from < held.first.from) held.first = r;
    byAccount.set(r.bankAccountId, held);
  }
  const out = new Map<string, CoverAccount[]>();
  for (const { adminId, ranges, first } of byAccount.values()) {
    const openedFrom = first.activeFrom ?? (opensNew(first) ? first.from : null);
    out.set(adminId, [...(out.get(adminId) ?? []), { ranges, openedFrom, closedAfter: first.closedAfter }]);
  }
  return out;
}

/**
 * Whether an account's first statement shows it newly opened: it opens at zero and its own lines add up to its closing
 * balance from there. A file without an opening balance is kept as opening at zero too; its lines then don't add up to
 * the closing balance (it started from what the account had), so an older account isn't taken for a new one. A statement
 * stored before its lines were counted says nothing.
 */
function opensNew(s: {
  openingBalance: number;
  closingBalance: number;
  linesInFile: number | null;
  linesTotal: number | null;
}): boolean {
  return (
    s.openingBalance === 0 &&
    s.linesTotal !== null &&
    (s.linesInFile ?? 0) > 0 &&
    s.closingBalance === s.linesTotal
  );
}

/**
 * Money-out bank lines nobody paired with anything yet (no draft, or only Finance's own draft that pays no item) of
 * these amounts, between these days, that could pay an item now as *Pays an invoice* and *Add receipt* would (not
 * another of the business's own accounts, in an open month from the books' first day, no open question, and no draft
 * those can't replace): each may be the payment of an open item of its amount, unless a receipt holds it (`heldBy`:
 * then only that receipt's).
 */
async function unpairedLines(
  db: Reader,
  burrowId: string,
  adminIds: readonly string[],
  amounts: readonly number[],
  from: string,
  to: string,
): Promise<UnpairedLine[]> {
  if (adminIds.length === 0 || amounts.length === 0) return [];
  const rows = await db
    .select({
      line: financeBankLines,
      draftMadeBy: financeProposals.madeBy,
      draftLines: financeProposals.lines,
    })
    .from(financeBankLines)
    .leftJoin(
      financeProposals,
      and(eq(financeProposals.id, financeBankLines.proposalId), eq(financeProposals.status, 'draft')),
    )
    .where(
      and(
        inArray(financeBankLines.adminId, [...adminIds]),
        inArray(financeBankLines.status, ['new', 'proposed']),
        lt(financeBankLines.amount, 0),
        inArray(
          financeBankLines.amount,
          amounts.map((a) => -a),
        ),
        gte(financeBankLines.bookingDate, from),
        lte(financeBankLines.bookingDate, to),
      ),
    )
    .orderBy(financeBankLines.bookingDate, financeBankLines.id);
  const unpaired = rows
    .filter(
      (r) =>
        r.line.status === 'new' ||
        (r.draftMadeBy === 'rule' && !(r.draftLines ?? []).some((l) => l.itemRef !== null)),
    )
    .map((r) => r.line);
  const [canPay, holders] = await Promise.all([
    computeCanPaysItem(db, burrowId, unpaired),
    lineHolders(
      db,
      burrowId,
      unpaired.map((l) => l.id),
    ),
  ]);
  return unpaired
    .filter((l) => canPay.get(l.id) === true)
    .map((l) => ({
      id: l.id,
      administrationId: l.adminId,
      bookingDate: l.bookingDate,
      amount: l.amount,
      currency: l.currency,
      counterpartyName: l.counterpartyName,
      description: l.description ? l.description.slice(0, 500) : null,
      heldBy: holders.get(l.id)?.dossierId ?? null,
      facts: {
        counterpartyIban: l.counterpartyIban,
        description: l.description ?? '',
        endToEndId: l.endToEndId,
      },
    }));
}

/** A line that may pay an open item, with what weighing it needs beside what the row shows of it. */
type UnpairedLine = FinanceItemPaidBy & {
  heldBy: string | null;
  facts: { counterpartyIban: string | null; description: string; endToEndId: string | null };
};

/** Days between two calendar days. */
const daysApart = (a: string, b: string) => Math.round(Math.abs(Date.parse(a) - Date.parse(b)) / 86_400_000);

/** Days after the card was used that the bank may book its payment: the lines are read that much past a window. */
const CARD_BOOKING_DAYS = 7;

/**
 * The VAT each fuel receipt's posted booking deducts now (its unreversed entry's lines on the VAT-to-claim account),
 * by dossier: what *Paid with my own money* would take out of the return.
 */
export async function postedFuelVat(db: Reader, dossierIds: readonly string[]): Promise<Map<string, number>> {
  if (dossierIds.length === 0) return new Map();
  const rows = await db
    .select({
      dossierId: financeProposals.dossierId,
      vat: sql<string>`sum(${financeLines.debit} - ${financeLines.credit})`,
    })
    .from(financeProposals)
    .innerJoin(financePostings, eq(financePostings.proposalId, financeProposals.id))
    .innerJoin(financeEntries, eq(financeEntries.postingId, financePostings.id))
    .innerJoin(financeLines, eq(financeLines.entryId, financeEntries.id))
    .innerJoin(financeAccounts, eq(financeAccounts.id, financeLines.accountId))
    .where(
      and(
        inArray(financeProposals.dossierId, [...dossierIds]),
        eq(financeAccounts.role, 'vat_receivable'),
        isNull(financeEntries.reversesEntryId),
        notExists(
          db
            .select({ one: sql`1` })
            .from(sql`finance_entries rev`)
            .where(sql`rev.reverses_entry_id = ${financeEntries.id}`),
        ),
      ),
    )
    .groupBy(financeProposals.dossierId);
  return new Map(
    rows.flatMap((r) => (r.dossierId && Number(r.vat) > 0 ? [[r.dossierId, Number(r.vat)]] : [])),
  );
}

/** *Not a receipt* undoes only a receipt with nothing but its own booking on its item, and nothing pending on it. */
export function notReceiptAllowed(
  item: Pick<OpenItemRow, 'documentKind' | 'open' | 'original' | 'documentCount'>,
  open: number,
): boolean {
  return (
    item.documentKind === 'receipt' &&
    item.open === item.original &&
    open === item.original &&
    item.documentCount <= 1
  );
}

/**
 * Whether an item the owner said was paid with own money or cash asks: once it is booked, unless put off, and then once
 * statements reach past that day or the day itself came (statements needn't cover it: the bank didn't pay it).
 */
function saidAsksNow(coverage: { through: string } | null, until: string | null, today: string): boolean {
  return until === null || (coverage !== null && coverage.through >= until) || today >= until;
}

/** A receipt dossier's facts count only while it is a receipt. */
function receiptOf(dossier: {
  kind: string;
  receipt: FinanceReceiptFacts | null;
}): FinanceReceiptFacts | null {
  return dossier.kind === 'receipt' ? dossier.receipt : null;
}

/**
 * How the owner said an item was paid: *Business card* on its question (or *Later*, which says nothing), else what its
 * receipt's form says.
 */
function ownerSaid(
  wait: { paidBy: 'card' | null } | undefined,
  dossier: { kind: string; receipt: FinanceReceiptFacts | null } | undefined,
): ReceiptPaidWith | null {
  if (wait) return wait.paidBy === 'card' ? 'card' : null;
  return (dossier && receiptOf(dossier)?.paidWith) ?? null;
}

/**
 * The booked receipts among `items` the owner said the business's card paid, as `<business>\0<item>`: their card
 * payment pairs with them as an invoice's does (`todo-pairs.ts`), never one paid with own money, cash or not said.
 */
export async function cardPaidReceipts(
  db: Reader,
  items: readonly Pick<OpenItemRow, 'administrationId' | 'itemRef' | 'dossierId' | 'documentKind'>[],
): Promise<Set<string>> {
  const receipts = items.filter((i) => i.documentKind === 'receipt' && i.dossierId !== null);
  if (receipts.length === 0) return new Set();
  const [waits, dossiers] = await Promise.all([
    db
      .select({
        adminId: financeItemWaits.adminId,
        itemRef: financeItemWaits.itemRef,
        paidBy: financeItemWaits.paidBy,
      })
      .from(financeItemWaits)
      .where(inArray(financeItemWaits.adminId, [...new Set(receipts.map((i) => i.administrationId))])),
    db
      .select({
        id: financeDossiers.id,
        kind: financeDossiers.kind,
        status: financeDossiers.status,
        receipt: financeDossiers.receipt,
      })
      .from(financeDossiers)
      .where(inArray(financeDossiers.id, [...new Set(receipts.map((i) => i.dossierId as string))])),
  ]);
  const waitOf = new Map(waits.map((w) => [`${w.adminId}\0${w.itemRef}`, w]));
  const dossierOf = new Map(dossiers.map((d) => [d.id, d]));
  const out = new Set<string>();
  for (const item of receipts) {
    const key = `${item.administrationId}\0${item.itemRef}`;
    const dossier = dossierOf.get(item.dossierId as string);
    if (dossier?.status === 'booked' && ownerSaid(waitOf.get(key), dossier) === 'card') out.add(key);
  }
  return out;
}

/**
 * The open receipts and purchase invoices that ask now (see the header), in every business of the box (To do scopes
 * them) or as `filter` says.
 */
export async function loadItemAsks(db: Reader, burrowId: string, filter: AskFilter): Promise<ItemAskFound[]> {
  const admins = await db
    .select({
      id: financeAdministrations.id,
      baseCurrency: financeAdministrations.baseCurrency,
      formKind: financeAdministrations.formKind,
    })
    .from(financeAdministrations)
    .where(
      and(
        eq(financeAdministrations.burrowId, burrowId),
        ...(filter.adminId ? [eq(financeAdministrations.id, filter.adminId)] : []),
      ),
    );
  if (admins.length === 0) return [];
  const today = filter.today;
  const cover = await coverAccounts(
    db,
    admins.map((a) => a.id),
  );
  // A business without statements is read only for the receipts its owner said were paid with own money or cash.
  const withStatements = admins.filter((a) => cover.has(a.id)).map((a) => a.id);
  const without = admins.filter((a) => !cover.has(a.id)).map((a) => a.id);
  const saidAdmins =
    without.length === 0
      ? []
      : await db
          .selectDistinct({ id: financeDossiers.adminId })
          .from(financeDossiers)
          .where(
            and(
              inArray(financeDossiers.adminId, without),
              eq(financeDossiers.kind, 'receipt'),
              eq(financeDossiers.status, 'booked'),
              sql`${financeDossiers.receipt}->>'paidWith' in ('own_money', 'cash')`,
            ),
          );
  const read = [...withStatements, ...saidAdmins.flatMap((a) => (a.id ? [a.id] : []))];
  if (read.length === 0) return [];
  // Every asking item of the business, also for one item's answer: which line is whose is weighed among them all.
  const items = (await openItems(db, read, { side: 'payable' })).filter(
    (i) => i.dossierId !== null && i.documentKind !== null && ASKING_KINDS.has(i.documentKind) && i.open > 0,
  );
  if (items.length === 0) return [];
  const [reservations, waits, dossiers, accounts, bounds] = await Promise.all([
    loadItemReservations(db, burrowId, items),
    db.select().from(financeItemWaits).where(inArray(financeItemWaits.adminId, read)),
    db
      .select({
        id: financeDossiers.id,
        kind: financeDossiers.kind,
        status: financeDossiers.status,
        receipt: financeDossiers.receipt,
      })
      .from(financeDossiers)
      .where(
        inArray(
          financeDossiers.id,
          items.map((i) => i.dossierId as string),
        ),
      ),
    db.select().from(financeAccounts).where(inArray(financeAccounts.adminId, read)),
    postingBounds(db, read),
  ]);
  const adminOf = new Map(admins.map((a) => [a.id, a]));
  const waitOf = new Map(waits.map((w) => [`${w.adminId}\0${w.itemRef}`, w]));
  const dossierOf = new Map(dossiers.map((d) => [d.id, d]));

  // What asks by statements, put-offs and what the owner said; the bank lines and fuel VAT are read for those only. An
  // item waiting for its card payment is read too, to point to that payment once it comes (`pointOnly`).
  const asking: {
    item: OpenItemRow;
    open: number;
    documentDate: string;
    covered: string;
    unbounded: boolean;
    until: string | null;
    said: ReceiptPaidWith | null;
    /** Waiting for the card payment until this day: a line up to it may be the payment. */
    cardUntil: string | null;
    pointOnly: boolean;
    /** The last day the business's statements cover from the document's day; null without statements. */
    through: string | null;
  }[] = [];
  for (const item of items) {
    const admin = adminOf.get(item.administrationId);
    const dossier = dossierOf.get(item.dossierId as string);
    // The item is in the books' currency whatever the document's: a receipt in pounds asks for what it was booked at.
    if (!admin || dossier?.status !== 'booked') continue;
    const open =
      reservations.byItem.get(itemReservationKey(item.administrationId, item.side, item.itemRef))
        ?.remaining ?? item.open;
    if (open <= 0 || (filter.claims && !filter.claims.amounts.has(open))) continue;
    const documentKind = item.documentKind as 'receipt' | 'purchase_invoice';
    const documentDate = item.documentDate ?? item.entryDate;
    const coverage = statementsCover(cover.get(item.administrationId) ?? [], documentDate);
    const wait = waitOf.get(`${item.administrationId}\0${item.itemRef}`);
    const said = ownerSaid(wait, dossier);
    // A card payment is waited for until the day *Business card* set, or the card day a receipt typed with it has.
    const cardUntil =
      said !== 'card'
        ? null
        : (wait?.until ??
          itemLaterUntil({ documentKind, documentDate, covered: documentDate, unbounded: false, today }));
    const until = wait?.until ?? cardUntil;
    const asks =
      said === 'own_money' || said === 'cash'
        ? saidAsksNow(coverage, until, today)
        : !!coverage &&
          itemAsksNow({ documentKind, documentDate, dueDate: item.dueDate }, coverage, until, today);
    if (!asks && !(cardUntil && coverage) && !filter.claims) continue;
    asking.push({
      item,
      open,
      documentDate,
      covered: coverage?.through ?? today,
      unbounded: coverage?.unbounded ?? false,
      until,
      said,
      cardUntil,
      pointOnly: !asks,
      through: coverage?.through ?? null,
    });
  }
  if (asking.length === 0) return [];

  const ownWindows = asking.map((a) =>
    itemPaymentWindow({
      documentKind: a.item.documentKind as 'receipt' | 'purchase_invoice',
      documentDate: a.documentDate,
      dueDate: a.item.dueDate,
      covered: a.covered,
    }),
  );
  // The card payment the owner said comes may be booked up to the day it is waited for.
  const windows = asking.map((a, i) => {
    const window = ownWindows[i] as { from: string; to: string };
    return a.cardUntil && a.cardUntil > window.to ? { ...window, to: a.cardUntil } : window;
  });
  const [lines, fuelVat] = await Promise.all([
    unpairedLines(
      db,
      burrowId,
      [...new Set(asking.map((a) => a.item.administrationId))],
      [...new Set(asking.map((a) => a.open))],
      windows.reduce((min, w) => (w.from < min ? w.from : min), windows[0]?.from ?? ''),
      // A card payment is booked a few days after the card's day, which the window weighs.
      addDays(
        windows.reduce((max, w) => (w.to > max ? w.to : max), windows[0]?.to ?? ''),
        CARD_BOOKING_DAYS,
      ),
    ),
    postedFuelVat(
      db,
      asking.flatMap((a) => {
        const d = dossierOf.get(a.item.dossierId as string);
        return d && receiptOf(d)?.bought === 'fuel' ? [d.id] : [];
      }),
    ),
  ]);

  // Which line may pay which item, and how well; each line then goes to one item at most.
  const fits: ItemPaymentFit[] = [];
  asking.forEach(({ item, open, documentDate }, i) => {
    const admin = adminOf.get(item.administrationId) as (typeof admins)[number];
    const window = windows[i] as { from: string; to: string };
    for (const l of lines) {
      const paidOn = bankLinePaidOn({ bookingDate: l.bookingDate, description: l.facts.description });
      // A line another receipt holds isn't this item's to point to.
      if (
        l.administrationId !== item.administrationId ||
        l.amount !== -open ||
        l.currency.toUpperCase() !== admin.baseCurrency.toUpperCase() ||
        paidOn < window.from ||
        paidOn > window.to ||
        (l.heldBy !== null && l.heldBy !== item.dossierId)
      )
        continue;
      const parties = pairParties(
        {
          ...l.facts,
          amount: l.amount,
          currency: l.currency,
          bookingDate: l.bookingDate,
          counterpartyName: l.counterpartyName,
        },
        {
          kind: item.documentKind as string,
          totalGross: open,
          currency: admin.baseCurrency,
          date: documentDate,
          counterpartyId: item.counterpartyId,
          counterpartyName: item.counterpartyName,
          counterpartyIbans: item.counterpartyIbans ?? [],
          invoiceNumber: item.invoiceNumber,
          paymentReference: item.paymentReference ?? null,
        },
      );
      // An invoice's supplier is known by name: a payment to someone else isn't its. A shop's till name often differs
      // from the one on its receipt, so a receipt weighs that only as a worse fit.
      if (parties === 'different' && item.documentKind !== 'receipt') continue;
      // In the days only the card wait adds, a line must show it is that card payment: a card's own words, the
      // document's party by name, or the receipt holding it. A transfer of the same amount weeks later is something else.
      if (
        paidOn > (ownWindows[i] as { to: string }).to &&
        !readCardPayment(l.facts.description) &&
        parties !== 'same' &&
        l.heldBy !== item.dossierId
      )
        continue;
      fits.push({
        item: String(i),
        line: l.id,
        agrees: parties === 'same',
        days: daysApart(paidOn, documentDate),
      });
    }
  });
  // Every line an item may be paid by is that item's before any rule's, also when two fit equally well.
  if (filter.claims) {
    for (const f of fits) filter.claims.found.add(f.line);
    return [];
  }
  const paymentOf = itemPayments(fits);
  const lineOf = new Map(lines.map((l) => [l.id, l]));

  const found = asking.flatMap(
    ({ item, open, documentDate, covered, unbounded, until, said, pointOnly, through }, i) => {
      const admin = adminOf.get(item.administrationId) as (typeof admins)[number];
      const entryDate = memorialDay(documentDate, bounds.get(item.administrationId));
      const chart = accounts.filter((a) => a.adminId === item.administrationId);
      const own = ownMoneyAccount((admin.formKind as FormKind | null) ?? null, chart, entryDate);
      const cash = uniqueOpenRoleAccount(chart, 'cash', entryDate);
      const lineId = paymentOf.get(String(i));
      const line = lineId ? lineOf.get(lineId) : undefined;
      const paidBy: FinanceItemPaidBy | null = line
        ? (({ heldBy: _, facts: __, ...rest }) => rest)(line)
        : null;
      // Waiting for its card payment, it shows only once a line may be that payment.
      if (pointOnly && !paidBy) return [];
      const ask: FinanceItemAsk = {
        itemRef: item.itemRef,
        dossierId: item.dossierId as string,
        documentKind: item.documentKind as 'receipt' | 'purchase_invoice',
        counterpartyName: item.counterpartyName,
        invoiceNumber: item.invoiceNumber,
        documentDate: item.documentDate,
        dueDate: item.dueDate,
        open,
        currency: admin.baseCurrency,
        ownMoney: own.ok
          ? { role: own.role, accountCode: own.account.code, accountName: own.account.name }
          : null,
        ownMoneyBlocked: own.ok ? null : own.blocked,
        cashAccount: cash ? { accountCode: cash.code, accountName: cash.name } : null,
        canNotReceipt: notReceiptAllowed(item, open),
        fuelVat: fuelVat.get(item.dossierId as string) ?? null,
        putOff: until !== null && !pointOnly,
        paidBy,
        ...(said ? { said } : {}),
        ...(through ? { statementsThrough: through } : {}),
      };
      const one: ItemAskFound = {
        place: {
          key: `i:${item.dossierId}`,
          group: 'choice',
          kind: 'item',
          administrationId: item.administrationId,
          date: documentDate,
          questionId: null,
          dossierId: item.dossierId,
          bankLineId: null,
          proposalId: null,
          differenceId: null,
          relatedDossierId: null,
        },
        ask,
        covered,
        unbounded,
        entryDate,
      };
      return [one];
    },
  );
  return filter.itemRef ? found.filter((f) => f.ask.itemRef === filter.itemRef) : found;
}

/**
 * Which of these money-out lines an open receipt or purchase invoice may be paid by, weighed as To do points to a
 * payment but whether the item asks yet or not, and which a receipt holds: the owner's rules leave those to the
 * document, so a receipt whose card payment comes is paired first and its cost is never booked twice.
 */
export async function claimedLines(
  db: Reader,
  burrowId: string,
  lines: readonly { id: string; adminId: string; amount: number }[],
  today: string,
): Promise<Set<string>> {
  const out = lines.filter((l) => l.amount < 0);
  if (out.length === 0) return new Set();
  const found = new Set(
    (
      await lineHolders(
        db,
        burrowId,
        out.map((l) => l.id),
      )
    ).keys(),
  );
  for (const adminId of new Set(out.map((l) => l.adminId))) {
    const amounts = new Set(out.filter((l) => l.adminId === adminId).map((l) => -l.amount));
    await loadItemAsks(db, burrowId, { adminId, today, claims: { amounts, found } });
  }
  return found;
}

/**
 * An item's question as an app reads it: from before *Business card* without what the owner said, and from before the
 * page's plain sentence without the statements' last day.
 */
export function askForMinor(ask: FinanceItemAsk, minor: number | undefined): FinanceItemAsk {
  const { said, statementsThrough, ...rest } = ask;
  return {
    ...rest,
    ...(said && readsFinanceDocumentGuesses(minor) ? { said } : {}),
    ...(statementsThrough && readsFinanceDocumentStanding(minor) ? { statementsThrough } : {}),
  };
}

/**
 * The receipts that ask how they were paid, one group per business with two or more, oldest first: what one answer can
 * settle together. A receipt a bank line may pay keeps its own row (it is paired, not answered), and so does an invoice.
 */
export function receiptGroupsOf(found: readonly ItemAskFound[]): FinanceReceiptGroup[] {
  const byAdmin = new Map<string, ItemAskFound[]>();
  for (const f of found) {
    const adminId = f.place.administrationId;
    if (!adminId || f.ask.documentKind !== 'receipt' || f.ask.paidBy) continue;
    byAdmin.set(adminId, [...(byAdmin.get(adminId) ?? []), f]);
  }
  return [...byAdmin].flatMap(([administrationId, list]) => {
    if (list.length < 2) return [];
    const sorted = [...list].sort(
      (a, b) =>
        (a.place.date ?? '').localeCompare(b.place.date ?? '') ||
        a.ask.dossierId.localeCompare(b.ask.dossierId),
    );
    // The card counts the receipts it lists: those past the bound stay rows of their own, counted there.
    const receipts = sorted.slice(0, FINANCE_RECEIPT_GROUP_MAX).map((f) => f.ask);
    return [{ administrationId, count: receipts.length, receipts }];
  });
}

/** Oldest first, by the document's day, then by dossier: the order a group's card lists its documents in. */
const oldestFirst = (a: ItemAskFound, b: ItemAskFound) =>
  (a.place.date ?? '').localeCompare(b.place.date ?? '') || a.ask.dossierId.localeCompare(b.ask.dossierId);

/**
 * A supplier's booked invoices that ask how they were paid, one group per supplier and business with two or more, oldest
 * first: what one answer can settle together, as the receipts' groups are (`receiptGroupsOf`). The supplier is the one
 * the invoice's document is from. An invoice a bank line may pay keeps its own row (it is paired, not answered), and so
 * does one whose document names no supplier. The groups that settle the most come first.
 */
export async function invoiceGroupsOf(
  db: Reader,
  found: readonly ItemAskFound[],
): Promise<FinanceInvoiceGroup[]> {
  const invoices = found.filter(
    (f) => f.place.administrationId && f.ask.documentKind === 'purchase_invoice' && !f.ask.paidBy,
  );
  if (invoices.length < 2) return [];
  const suppliers = await db
    .select({ id: financeDossiers.id, counterpartyId: financeDossiers.counterpartyId })
    .from(financeDossiers)
    .where(
      inArray(
        financeDossiers.id,
        invoices.map((f) => f.ask.dossierId),
      ),
    );
  const supplierOf = new Map(suppliers.map((d) => [d.id, d.counterpartyId]));
  const bySupplier = new Map<
    string,
    { administrationId: string; counterpartyId: string; list: ItemAskFound[] }
  >();
  for (const f of invoices) {
    const counterpartyId = supplierOf.get(f.ask.dossierId);
    const administrationId = f.place.administrationId;
    if (!counterpartyId || !administrationId) continue;
    const key = `${administrationId}|${counterpartyId}`;
    const held = bySupplier.get(key) ?? { administrationId, counterpartyId, list: [] };
    held.list.push(f);
    bySupplier.set(key, held);
  }
  return [...bySupplier.values()]
    .flatMap(({ administrationId, counterpartyId, list }) => {
      if (list.length < 2) return [];
      // The card counts the invoices it lists: those past the bound stay rows of their own, counted there.
      const invoices = [...list]
        .sort(oldestFirst)
        .slice(0, FINANCE_RECEIPT_GROUP_MAX)
        .map((f) => f.ask);
      const name = invoices.find((i) => i.counterpartyName)?.counterpartyName ?? null;
      return [{ administrationId, counterpartyId, name, count: invoices.length, invoices }];
    })
    .sort(
      (a, b) =>
        b.count - a.count ||
        (a.name ?? '').localeCompare(b.name ?? '') ||
        `${a.administrationId}|${a.counterpartyId}`.localeCompare(
          `${b.administrationId}|${b.counterpartyId}`,
        ),
    )
    .slice(0, FINANCE_INVOICE_GROUPS_MAX);
}
