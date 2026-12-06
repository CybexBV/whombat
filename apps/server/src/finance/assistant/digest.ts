/**
 * `finance_todo_digest` (docs/architecture/finance.md, “The assistant”): what waits in To do, by kind, as counts with a
 * few examples, so the assistant can say “23 card payments at petrol stations and supermarkets wait” and ask about one
 * group at a time. Read from To do itself (`../todo.ts`), as the owner's newest app reads it, so the assistant and the
 * screen never disagree on what waits. Reads only.
 */
import type {
  FinanceDigestDocument,
  FinanceDigestPayment,
  FinanceDigestPaymentGroup,
  FinanceDossierSummary,
  FinanceTodoDigestInput,
  FinanceTodoDigestOutput,
  FinanceTodoItem,
  FinanceTodoList,
  QuestionReason,
} from '@whombat/core';
import { FINANCE_DIGEST_GROUP_LINES_MAX, FINANCE_DIGEST_GROUPS_MAX } from '@whombat/core';
import { readCardPayment, sameWayParty } from '@whombat/core/finance';
import { SESSION_PROTOCOL } from '@whombat/protocol/session';
import type { Services } from '../../services';
import { financeTodo } from '../todo';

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

/** The first page of the choice group (with what To do shows above its sections) and every item of it after. */
export async function readChoices(
  r: TodoReader,
  administrationId: string | undefined,
): Promise<{ first: FinanceTodoList; items: FinanceTodoItem[]; complete: boolean }> {
  const rolesReady = await r.services.newerAutomations.financeRolesReady();
  const scope = administrationId ? { administrationId } : {};
  const first = await todoPage(r, { ...scope, group: 'choice', limit: PAGE }, rolesReady);
  const items = [...first.items];
  let cursor = first.nextCursor;
  for (let page = 1; cursor && page < PAGES_MAX; page++) {
    const next = await todoPage(r, { ...scope, group: 'choice', limit: PAGE, cursor }, rolesReady);
    items.push(...next.items);
    cursor = next.nextCursor;
  }
  return { first, items, complete: cursor === null };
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
    card: card !== null,
    words: card ? null : wordsOf(line.description, party),
    groupKey: `${line.administrationId}|${direction}|${line.currency}|${who}`,
    sure: item.sureAnswer?.answer ?? null,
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
      groups.set(groupKey, {
        administrationId: line.administrationId,
        party: payment.party,
        direction: line.amount < 0 ? 'out' : 'in',
        count: 1,
        total: line.amount,
        currency: line.currency,
        first: line.bookingDate,
        last: line.bookingDate,
        card: payment.card,
        sure,
        bankLineIds: [line.id],
        samples: [payment],
      });
      continue;
    }
    found.count += 1;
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

/** What waits in To do, by kind, for the assistant. */
export async function todoDigest(
  r: TodoReader,
  input: FinanceTodoDigestInput,
): Promise<FinanceTodoDigestOutput> {
  const rolesReady = await r.services.newerAutomations.financeRolesReady();
  const scope = input.administrationId ? { administrationId: input.administrationId } : {};
  const [choices, ready, look] = await Promise.all([
    readChoices(r, input.administrationId),
    todoPage(r, { ...scope, group: 'ready', limit: 5 }, rolesReady),
    todoPage(r, { ...scope, group: 'look', limit: PAGE }, rolesReady),
  ]);
  const { first, items } = choices;
  const payments = items.filter(paymentItem);
  const receipts = items.filter(receiptItem);
  const which = items.filter(whichBusinessItem);
  const groups = first.businessGroups ?? [];
  const cards = first.supplierCards ?? [];
  const reasons = new Map<QuestionReason | 'other', number>();
  for (const item of look.items) {
    const reason = item.question?.reason ?? 'other';
    reasons.set(reason, (reasons.get(reason) ?? 0) + 1);
  }
  return {
    counts: first.counts,
    ready: {
      waiting: first.counts.ready,
      samples: ready.items.flatMap((item) => (item.dossier ? [documentOf(item.dossier)] : [])).slice(0, 5),
    },
    payments: { waiting: payments.length, groups: paymentGroups(payments) },
    suppliers: {
      waiting: cards.filter((c) => c.chosen === null).length,
      cards: cards.slice(0, FINANCE_DIGEST_GROUPS_MAX).map((c) => ({
        administrationId: c.administrationId,
        counterpartyId: c.counterpartyId,
        name: c.name,
        invoices: c.documents,
        chosen: c.chosen?.choice ?? null,
        suggested: c.suggested,
        choices: [...c.options.map((o) => o.choice), 'other' as const],
      })),
    },
    whichBusiness: {
      waiting: which.length + groups.reduce((n, g) => n + g.waiting, 0),
      groups: groups.slice(0, FINANCE_DIGEST_GROUPS_MAX).map((g) => ({
        by: g.by,
        key: g.key,
        name: g.name,
        waiting: g.waiting,
      })),
      documents: which.slice(0, FINANCE_DIGEST_GROUPS_MAX).map((item) => ({
        ...documentOf(item.dossier as FinanceDossierSummary),
        leansTo: item.suggestedAdministrationId,
      })),
    },
    receipts: {
      waiting: receipts.length,
      samples: receipts.slice(0, FINANCE_DIGEST_GROUPS_MAX).map((item) => {
        const ask = item.itemAsk as NonNullable<FinanceTodoItem['itemAsk']>;
        return {
          dossierId: ask.dossierId,
          administrationId: item.administrationId,
          party: ask.counterpartyName,
          date: ask.documentDate,
          total: ask.open,
          currency: ask.currency,
        };
      }),
    },
    setup: (first.setup ?? []).slice(0, FINANCE_DIGEST_GROUPS_MAX).map((s) => ({
      administrationId: s.administrationId,
      key: s.key,
      kind: s.kind,
    })),
    vatReturns: (first.vatLines ?? []).map((v) => ({
      administrationId: v.administrationId,
      period: v.period,
      due: v.due,
      waiting: v.documents + v.bankLines + v.others,
    })),
    look: {
      waiting: first.counts.look,
      reasons: [...reasons].map(([reason, count]) => ({ reason, count })),
    },
  };
}
