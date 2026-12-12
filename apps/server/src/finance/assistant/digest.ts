/**
 * `finance_todo_digest` (docs/architecture/finance.md, “The assistant”): what waits in To do, by kind, as counts with a
 * few examples, so the assistant can say “23 card payments at petrol stations and supermarkets wait” and ask about one
 * group at a time. Read from To do itself (`../todo.ts`), as the owner's newest app reads it, so the assistant and the
 * screen never disagree on what waits. A question about documents names them: a “Which business?” group comes with its
 * first documents, who they are from and Whombat's reasons, a supplier card with a few invoices and what they are for,
 * as the owner sees none of them in Chat. Reads only.
 */
import type {
  FinanceBusinessGroup,
  FinanceChatScope,
  FinanceDigestCardSample,
  FinanceDigestDocument,
  FinanceDigestGroupDocument,
  FinanceDigestPayment,
  FinanceDigestPaymentGroup,
  FinanceDossierSummary,
  FinancePaymentGroup,
  FinanceSupplierCard,
  FinanceSureAnswer,
  FinanceTodoDigestInput,
  FinanceTodoDigestOutput,
  FinanceTodoItem,
  FinanceTodoList,
  QuestionReason,
  TodoGroup,
} from '@whombat/core';
import {
  FINANCE_DIGEST_ABOUT_MAX,
  FINANCE_DIGEST_CARD_SAMPLES_MAX,
  FINANCE_DIGEST_GROUP_DOCUMENTS_MAX,
  FINANCE_DIGEST_GROUP_LINES_MAX,
  FINANCE_DIGEST_GROUP_SUPPLIERS_MAX,
  FINANCE_DIGEST_GROUPS_MAX,
} from '@whombat/core';
import {
  groupEntryKey,
  invoiceGroupEntryKey,
  likelyCostOf,
  paymentGroupEntryKey,
  periodRange,
  readCardPayment,
  receiptGroupEntryKey,
  sameWayParty,
  setupEntryKey,
  supplierEntryKey,
  suspenseAnswerFor,
} from '@whombat/core/finance';
import { SESSION_PROTOCOL } from '@whombat/protocol/session';
import { and, eq, inArray, sql } from 'drizzle-orm';
import type { Db } from '../../db/client';
import { financeAdministrations, financeDossiers } from '../../db/schema/index';
import type { Services } from '../../services';
import { financeTodo } from '../todo';
import { vatFilingView } from '../vat-filing/view';
import { scoped, scopeFor, type TodoScope, todoFilter } from './scope';

/** What a scoped digest says it keeps to, with the period's days as To do's filter reads them. */
function digestScope(scope: TodoScope, thread: boolean): NonNullable<FinanceTodoDigestOutput['scope']> {
  const days = scope.period ? periodRange(scope.period) : null;
  return {
    ...(scope.administrationId ? { administrationId: scope.administrationId } : {}),
    ...(scope.period ? { period: scope.period } : {}),
    ...(days ? { from: days.from, to: days.to } : {}),
    thread,
  };
}

/** To do's sections are read a page of 50 at a time; past this many pages the digest stops and says what it counted. */
const PAGES_MAX = 10;
const PAGE = 50;

/** A To do read as the newest app makes it, on the box's day. */
export interface TodoReader {
  services: Services;
  burrowId: string;
  today: string;
  now: Date;
}

async function todoPage(
  r: TodoReader,
  query: Parameters<typeof financeTodo>[2],
  rolesReady: boolean,
): Promise<FinanceTodoList> {
  return financeTodo(r.services.db, r.burrowId, query, SESSION_PROTOCOL.minor, rolesReady, r.today, r.now);
}

/**
 * The first page of a group (for the choices, with what To do shows above its sections) and every item of it after,
 * within the scope.
 */
export async function readGroup(
  r: TodoReader,
  scope: TodoScope,
  group: TodoGroup,
  rolesReady?: boolean,
): Promise<{ first: FinanceTodoList; items: FinanceTodoItem[]; complete: boolean }> {
  const ready = rolesReady ?? (await r.services.financeGate.rolesReady());
  const filter = todoFilter(scope);
  const first = await todoPage(r, { ...filter, group, limit: PAGE }, ready);
  const items = [...first.items];
  let cursor = first.nextCursor;
  for (let page = 1; cursor && page < PAGES_MAX; page++) {
    const next = await todoPage(r, { ...filter, group, limit: PAGE, cursor }, ready);
    items.push(...next.items);
    cursor = next.nextCursor;
  }
  return { first, items, complete: cursor === null };
}

/** The choice group within the scope: its first page and every item. */
export function readChoices(r: TodoReader, scope: TodoScope) {
  return readGroup(r, scope, 'choice');
}

/** A payment question: a bank line on its own, not a document's. */
export const paymentItem = (item: FinanceTodoItem) => item.bankLine !== null && item.dossier === null;

/** A receipt or an invoice that asks how it was paid. */
export const receiptItem = (item: FinanceTodoItem) => item.kind === 'item' && item.itemAsk !== undefined;

/** A document that asks which business it is for. */
export const whichBusinessItem = (item: FinanceTodoItem) =>
  item.question?.reason === 'choose_administration' && item.dossier !== null;

function documentOf(d: FinanceDossierSummary): FinanceDigestDocument {
  return {
    dossierId: d.id,
    administrationId: d.administrationId,
    party: d.counterpartyName,
    date: d.issueDate,
    total: d.totalGross,
    currency: d.currency,
  };
}

/**
 * The answer a payment's own words make sure of, as the assistant reads it in a group: the answer, and for one the
 * accountant books what it is (`for_accountant: net salary`). Periods are left out, so a party's payments of other
 * months share it.
 */
export function sureWords(sure: FinanceSureAnswer | undefined): string | null {
  if (!sure) return null;
  switch (sure.answer) {
    case 'payroll':
      return `payroll: ${sure.part.replace('_', ' ')}`;
    case 'for_accountant':
    case 'decide_later':
      return `${sure.answer}: ${sure.tax.replace('_', ' ')}`;
    case 'own_transfer':
      return 'own_transfer: own account';
    default:
      return sure.answer;
  }
}

/** The first words of a bank line that say more than its party: at most 120 characters. */
function wordsOf(description: string, party: string | null): string | null {
  const words = description.replace(/\s+/g, ' ').trim();
  if (!words || (party && words.toLowerCase() === party.toLowerCase())) return null;
  return words.length <= 120 ? words : `${words.slice(0, 119).trimEnd()}…`;
}

function paymentOf(item: FinanceTodoItem): FinanceDigestPayment & { groupKey: string; sure: string | null } {
  const line = item.bankLine as NonNullable<FinanceTodoItem['bankLine']>;
  const card = readCardPayment(line.description);
  const party = card ? card.merchant : line.counterpartyName?.trim() || null;
  const direction = line.amount < 0 ? 'out' : 'in';
  // A shop's card payments group by the shop; anything else by who the bank says was paid, as the same answer offer
  // reads it (an account, else a name; never a payment provider's).
  const who = card
    ? `card:${card.merchant.toLowerCase()}`
    : (() => {
        const p = sameWayParty(line);
        return p ? ('iban' in p ? `iban:${p.iban}` : `name:${p.name}`) : 'none';
      })();
  return {
    bankLineId: line.id,
    date: line.bookingDate,
    amount: line.amount,
    currency: line.currency,
    party,
    cardPayment: card !== null,
    words: card ? null : wordsOf(line.description, party),
    groupKey: `${line.administrationId}|${direction}|${line.currency}|${who}`,
    sure: sureWords(item.sureAnswer),
  };
}

/** Waiting payments by party and direction, the largest groups first. */
export function paymentGroups(items: readonly FinanceTodoItem[]): FinanceDigestPaymentGroup[] {
  const groups = new Map<string, FinanceDigestPaymentGroup>();
  for (const item of items) {
    const p = paymentOf(item);
    const line = item.bankLine as NonNullable<FinanceTodoItem['bankLine']>;
    const { groupKey, sure, ...payment } = p;
    const found = groups.get(groupKey);
    if (!found) {
      const likely = line.amount < 0 ? likelyCostOf(line) : null;
      groups.set(groupKey, {
        administrationId: line.administrationId,
        party: payment.party,
        direction: line.amount < 0 ? 'out' : 'in',
        count: 1,
        total: line.amount,
        currency: line.currency,
        first: line.bookingDate,
        last: line.bookingDate,
        cardPayment: payment.cardPayment,
        sure,
        ...(likely ? { likely } : {}),
        bankLineIds: [line.id],
        samples: [payment],
        // One payment on its own is To do's row, which a card can show.
        card: item.key,
      });
      continue;
    }
    found.count += 1;
    // To do asks these one by one: no single card shows them all.
    found.card = null;
    found.total += line.amount;
    if (line.bookingDate < found.first) found.first = line.bookingDate;
    if (line.bookingDate > found.last) found.last = line.bookingDate;
    // One sure answer for the group only while every payment of it is sure of the same one.
    if (found.sure !== sure) found.sure = null;
    if (found.bankLineIds.length < FINANCE_DIGEST_GROUP_LINES_MAX) found.bankLineIds.push(line.id);
    if (found.samples.length < 3) found.samples.push(payment);
  }
  return [...groups.values()]
    .sort((a, b) => b.count - a.count || Math.abs(b.total) - Math.abs(a.total))
    .slice(0, FINANCE_DIGEST_GROUPS_MAX);
}

/**
 * A party's payments To do shows as one group (from the payment-rules minor): they leave To do's rows, so the digest
 * takes the group as To do made it.
 */
export function fromPaymentGroup(g: FinancePaymentGroup): FinanceDigestPaymentGroup {
  const cardPayment = readCardPayment(g.line.description) !== null;
  const party = g.name?.slice(0, 200) ?? null;
  const likely = g.direction === 'out' ? likelyCostOf(g.line) : null;
  return {
    administrationId: g.administrationId,
    party,
    direction: g.direction,
    count: g.waiting,
    total: g.total,
    currency: g.currency,
    first: g.from,
    last: g.to,
    cardPayment,
    sure: null,
    ...(likely ? { likely } : {}),
    bankLineIds: g.lines.slice(0, FINANCE_DIGEST_GROUP_LINES_MAX).map((l) => l.id),
    samples: g.lines.slice(-3).map((l) => ({
      bankLineId: l.id,
      date: l.bookingDate,
      amount: l.amount,
      currency: g.currency,
      party,
      cardPayment,
      words: cardPayment ? null : wordsOf(l.description, party),
    })),
    card: paymentGroupEntryKey(g),
  };
}

/* The documents a question is about ------------------------------------------------------------------------------ */

/** What Finance read on a document: its invoice's facts, and the descriptions of its first lines. */
export interface DossierRead {
  date: string | null;
  total: number | null;
  currency: string | null;
  invoiceNumber: string | null;
  lines: readonly unknown[];
}

/** How many of a document's lines `about` looks at: the first that says something is usually what it is for. */
const ABOUT_LINES = 3;

/** A few words of what a document is for: the first of its lines' descriptions that says something, at most 80. */
export function aboutOf(lines: readonly unknown[]): string | null {
  for (const line of lines) {
    if (typeof line !== 'string') continue;
    const words = line.replace(/\s+/g, ' ').trim();
    if (!/[\p{L}\p{N}]/u.test(words)) continue;
    return words.length <= FINANCE_DIGEST_ABOUT_MAX
      ? words
      : `${words.slice(0, FINANCE_DIGEST_ABOUT_MAX - 1).trimEnd()}…`;
  }
  return null;
}

/** A total as stored (minor units as a JSON number), or null when it isn't one. */
function minorAmount(value: string | null): number | null {
  if (value === null || !/^-?\d+$/.test(value)) return null;
  const n = Number(value);
  return Number.isSafeInteger(n) ? n : null;
}

/**
 * What Finance read on these documents, in one query: only the few facts a question names, never a whole document's
 * fields, so the read stays small however long the invoices are.
 */
export async function dossierReads(
  db: Pick<Db, 'select'>,
  burrowId: string,
  ids: readonly string[],
): Promise<Map<string, DossierRead>> {
  if (ids.length === 0) return new Map();
  const f = financeDossiers.fields;
  const rows = await db
    .select({
      id: financeDossiers.id,
      date: sql<string | null>`${f}->>'issueDate'`,
      total: sql<string | null>`coalesce(${f}->>'totalGross', ${f}->>'amountDue')`,
      currency: sql<string | null>`${f}->>'currency'`,
      invoiceNumber: sql<string | null>`${f}->>'invoiceNumber'`,
      lines: sql<
        unknown[] | null
      >`jsonb_path_query_array(${f}, ${`$.lines[0 to ${ABOUT_LINES - 1}].description`}::jsonpath)`,
    })
    .from(financeDossiers)
    .where(and(eq(financeDossiers.burrowId, burrowId), inArray(financeDossiers.id, [...new Set(ids)])));
  return new Map(
    rows.map((r) => [
      r.id,
      {
        date: r.date && /^\d{4}-\d{2}-\d{2}$/.test(r.date) ? r.date : null,
        total: minorAmount(r.total),
        currency: r.currency && /^[A-Z]{3}$/.test(r.currency) ? r.currency : null,
        invoiceNumber: r.invoiceNumber?.slice(0, 80) || null,
        lines: Array.isArray(r.lines) ? r.lines : [],
      },
    ]),
  );
}

/** The documents of a group the digest names: its first ones, as To do lists them (oldest first). */
export const groupDocumentIds = (g: FinanceBusinessGroup) =>
  g.dossiers.slice(0, FINANCE_DIGEST_GROUP_DOCUMENTS_MAX).map((d) => d.id);

/** The invoices of a supplier card the digest names: its newest ones, oldest first. */
export const cardSampleIds = (c: FinanceSupplierCard) =>
  (c.dossiers ?? []).slice(-FINANCE_DIGEST_CARD_SAMPLES_MAX).map((d) => d.id);

/** Who a group's documents are from, each name with how many, most first (then by name). */
export function suppliersOf(g: FinanceBusinessGroup): { name: string | null; count: number }[] {
  const counts = new Map<string | null, number>();
  for (const d of g.dossiers) counts.set(d.supplierName, (counts.get(d.supplierName) ?? 0) + 1);
  return [...counts]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || (a.name ?? '\uffff').localeCompare(b.name ?? '\uffff'))
    .slice(0, FINANCE_DIGEST_GROUP_SUPPLIERS_MAX);
}

/** A “Which business?” group as the digest names it: its first documents, who they are from and Whombat's reasons. */
export function digestGroup(
  g: FinanceBusinessGroup,
  reads: ReadonlyMap<string, DossierRead>,
): FinanceTodoDigestOutput['whichBusiness']['groups'][number] {
  const documents = g.dossiers.slice(0, FINANCE_DIGEST_GROUP_DOCUMENTS_MAX).map(
    (d): FinanceDigestGroupDocument => ({
      dossierId: d.id,
      // A document in a group waits for its business: it is in none yet.
      administrationId: null,
      party: d.supplierName,
      date: d.issueDate,
      total: d.totalGross,
      currency: d.currency,
      invoiceNumber: d.invoiceNumber,
      paidFrom: d.paidFromAdministrationId,
      about: aboutOf(reads.get(d.id)?.lines ?? []),
    }),
  );
  return {
    by: g.by,
    key: g.key,
    name: g.name,
    waiting: g.waiting,
    documents,
    suppliers: suppliersOf(g),
    ...(g.why ? { why: g.why } : {}),
    card: groupEntryKey(g),
  };
}

/** A supplier card's invoices as the digest names them, and what they are for (the newest that says). */
export function cardDocuments(
  c: FinanceSupplierCard,
  reads: ReadonlyMap<string, DossierRead>,
): { samples: FinanceDigestCardSample[]; first: string; last: string; about: string | null } {
  const samples = cardSampleIds(c).flatMap((id): FinanceDigestCardSample[] => {
    const read = reads.get(id);
    if (!read) return [];
    const { date, total, currency, invoiceNumber } = read;
    return [{ dossierId: id, date, total, currency, invoiceNumber }];
  });
  let about: string | null = null;
  for (const s of [...samples].reverse()) {
    about = aboutOf(reads.get(s.dossierId)?.lines ?? []);
    if (about) break;
  }
  return { samples, first: c.firstDay, last: c.lastDay, about };
}

/** What waits in To do, by kind, for the assistant. */
export async function todoDigest(
  r: TodoReader & { timeZone: string },
  input: FinanceTodoDigestInput,
  /** The selection the turn's thread keeps to, when it keeps to one. */
  thread: FinanceChatScope | null = null,
): Promise<FinanceTodoDigestOutput> {
  const rolesReady = await r.services.financeGate.rolesReady();
  const scope = scopeFor(thread, input);
  const filter = todoFilter(scope);
  // Focused To do already counts the whole period. Read its checklist as Reports does, even
  // when this is not the next return, and keep general setup reminders outside the review.
  const [choices, ready, look, businesses] = await Promise.all([
    readChoices(r, scope),
    todoPage(r, { ...filter, group: 'ready', limit: 5 }, rolesReady),
    todoPage(r, { ...filter, group: 'look', limit: PAGE }, rolesReady),
    r.services.db
      .select()
      .from(financeAdministrations)
      .where(
        and(
          eq(financeAdministrations.burrowId, r.burrowId),
          scope.administrationId ? eq(financeAdministrations.id, scope.administrationId) : undefined,
        ),
      ),
  ]);
  const business = businesses.find((b) => b.id === scope.administrationId);
  const readiness =
    scope.period && business
      ? (
          await vatFilingView(
            r.services.db,
            {
              burrowId: r.burrowId,
              timeZone: r.timeZone,
              today: r.today,
              protocolMinor: SESSION_PROTOCOL.minor,
            },
            business,
            scope.period,
          )
        ).readiness
      : undefined;
  // Where the owner keeps the books, a supplier's choice left to sort out is theirs to decide later, as their card says.
  const ownBooks = new Set(
    businesses.filter((b) => suspenseAnswerFor(b.officialFiler) === 'decide_later').map((b) => b.id),
  );
  const { first, items } = choices;
  const payments = items.filter(paymentItem);
  const receipts = items.filter(receiptItem);
  // Payments, receipts and a supplier's invoices To do shows as one card each leave its rows: they wait all the same.
  const grouped = (first.paymentGroups ?? []).map(fromPaymentGroup);
  const itemGroups = [
    ...(first.receiptGroups ?? []).map((g) => ({
      administrationId: g.administrationId,
      asks: g.receipts,
      card: receiptGroupEntryKey(g),
    })),
    ...(first.invoiceGroups ?? []).map((g) => ({
      administrationId: g.administrationId,
      asks: g.invoices,
      card: invoiceGroupEntryKey(g),
    })),
  ];
  const which = items.filter(whichBusinessItem);
  const allGroups = first.businessGroups ?? [];
  const groups = allGroups.slice(0, FINANCE_DIGEST_GROUPS_MAX);
  const cards = first.supplierCards ?? [];
  const shownCards = cards.slice(0, FINANCE_DIGEST_GROUPS_MAX);
  const singles = which.slice(0, FINANCE_DIGEST_GROUPS_MAX);
  // Only the documents the digest names are read: at most 8 per group, 5 per card and one per single question.
  const reads = await dossierReads(r.services.db, r.burrowId, [
    ...groups.flatMap(groupDocumentIds),
    ...shownCards.flatMap(cardSampleIds),
    ...singles.flatMap((item) => (item.dossier ? [item.dossier.id] : [])),
  ]);
  const reasons = new Map<QuestionReason | 'other', number>();
  for (const item of look.items) {
    const reason = item.question?.reason ?? 'other';
    reasons.set(reason, (reasons.get(reason) ?? 0) + 1);
  }
  const counts = first.counts;
  return {
    ...(readiness ? { readiness } : {}),
    ...(scoped(scope) ? { scope: digestScope(scope, thread !== null) } : {}),
    counts,
    ready: {
      waiting: counts.ready,
      samples: ready.items.flatMap((item) => (item.dossier ? [documentOf(item.dossier)] : [])).slice(0, 5),
    },
    payments: {
      waiting: payments.length + grouped.reduce((n, g) => n + g.count, 0),
      groups: [...grouped, ...paymentGroups(payments)]
        .sort((a, b) => b.count - a.count || Math.abs(b.total) - Math.abs(a.total))
        .slice(0, FINANCE_DIGEST_GROUPS_MAX),
    },
    suppliers: {
      waiting: cards.filter((c) => c.chosen === null).length,
      cards: shownCards.map((c) => ({
        administrationId: c.administrationId,
        counterpartyId: c.counterpartyId,
        name: c.name,
        invoices: c.documents,
        chosen: c.chosen?.choice ?? null,
        suggested: c.suggested,
        choices: [...c.options.map((o) => o.choice), 'other' as const],
        ...(ownBooks.has(c.administrationId) ? { ownBooks: true as const } : {}),
        ...cardDocuments(c, reads),
        card: c.chosen === null ? supplierEntryKey(c) : null,
      })),
    },
    whichBusiness: {
      waiting: which.length + allGroups.reduce((n, g) => n + g.waiting, 0),
      groups: groups.map((g) => digestGroup(g, reads)),
      documents: singles.map((item) => {
        const d = item.dossier as FinanceDossierSummary;
        return {
          ...documentOf(d),
          leansTo: item.suggestedAdministrationId,
          invoiceNumber: d.invoiceNumber,
          about: aboutOf(reads.get(d.id)?.lines ?? []),
          card: item.key,
        };
      }),
    },
    receipts: {
      waiting: receipts.length + itemGroups.reduce((n, g) => n + g.asks.length, 0),
      samples: [
        ...itemGroups.flatMap((g) =>
          g.asks.map((ask) => ({ ask, administrationId: g.administrationId, card: g.card })),
        ),
        ...receipts.map((item) => ({
          ask: item.itemAsk as NonNullable<FinanceTodoItem['itemAsk']>,
          administrationId: item.administrationId,
          card: item.key,
        })),
      ]
        .slice(0, FINANCE_DIGEST_GROUPS_MAX)
        .map(({ ask, administrationId, card }) => ({
          dossierId: ask.dossierId,
          administrationId,
          party: ask.counterpartyName,
          date: ask.documentDate,
          total: ask.open,
          currency: ask.currency,
          card,
        })),
    },
    setup: (first.setup ?? []).slice(0, FINANCE_DIGEST_GROUPS_MAX).map((s) => ({
      administrationId: s.administrationId,
      key: s.key,
      kind: s.kind,
      card: setupEntryKey(s),
    })),
    vatReturns:
      readiness && business
        ? [
            {
              administrationId: business.id,
              period: readiness.period,
              due: readiness.due,
              waiting: counts.ready + counts.choice + counts.look,
            },
          ]
        : (first.vatLines ?? []).map((v) => ({
            administrationId: v.administrationId,
            period: v.period,
            due: v.due,
            waiting: v.documents + v.bankLines + v.others,
          })),
    look: {
      waiting: counts.look,
      reasons: [...reasons].map(([reason, count]) => ({ reason, count })),
    },
  };
}
