/**
 * Finance's bank routes (docs/architecture/finance.md): statements, their lines and what is done with a line. The
 * statements come newest last day first, and of an account's statements ending the same day the one that ends last
 * first, by the bank's times, else their balances (`../bank/order.ts`); each says when that can't be told. `latest`
 * gives each account's latest statement alone, chosen among all of its statements before any paging, as the Bank card
 * shows it. A statement's gap is weighed against the statement before it chosen the same way, a statement of its first
 * day that ends by the bank's times before it starts included.
 * Statements and lines come in through imports (`../bank/camt.ts`). What the owner does with a line (`bank.act`: set
 * aside, bring back, ask for a draft) is booking's (`../commands/booking`).
 */
import { api, FINANCE_LIST_MAX, type FinanceBankStatement } from '@whombat/core';
import { and, asc, desc, eq, inArray, or, type SQL, sql } from 'drizzle-orm';
import type { Db } from '../../db/client';
import {
  financeBankAccounts,
  financeBankLines,
  financeBankStatements,
  financeProposals,
} from '../../db/schema/index';
import { commitAs } from '../../routes/burrows';
import type { RouteDef } from '../../routes/define';
import { computeBankLineNotes } from '../bank/notes';
import { type Bounds, lastBefore, lastOf } from '../bank/order';
import { ownBankAccounts } from '../bank/own-accounts';
import { loadOwnTransferSnapshot } from '../bank/own-transfers';
import { type StatementRow, toFinanceBankLine, toFinanceBankStatement } from '../bank/views';
import { computeBankAnswerFlags, readBankLineAnswers } from '../booking/answers-read';
import { openItems, postingBounds } from '../booking/facts';
import { paymentHints } from '../booking/payment-facts';
import { loadLookSnapshot } from '../booking/look';
import { computeCanPaysItem, readBankPayItems } from '../booking/pays-item';
import { proposalView, withProblems } from '../booking/proposals';
import { financeBankAnswerSame } from '../booking/same-way';
import {
  financeBankAct,
  financeBankAnswer,
  financeBankAnswerOffering,
  financeBankPayItem,
  financeBookPair,
} from '../commands/booking';
import { afterPage, encodePage } from '../imports/paging';
import { inSnapshot } from '../ledger/snapshot';
import { financeRoute } from '../module';
import { queryBankLinePage, waitingBankLines } from '../reads';
import { exactCents } from '../reports/balances';
import {
  readsFinanceAnswers,
  readsFinanceCostAnswers,
  readsFinanceGuards,
  readsFinancePaymentRules,
  readsFinancePaysItem,
  readsFinanceSameWay,
  toFinanceProposal,
} from '../views';

const F = api.finance;

const s = financeBankStatements;

/** What ordering a stored statement needs (`../bank/order.ts`). */
const boundsOf = (row: StatementRow): Bounds & { id: string } => ({
  id: row.id,
  fromDate: row.fromDate,
  toDate: row.toDate,
  fromAt: row.fromAt?.getTime() ?? null,
  toAt: row.toAt?.getTime() ?? null,
  opening: row.openingBalance,
  closing: row.closingBalance,
});

type Before = { row: StatementRow } | { unknown: true };

/**
 * For each statement, the statement of the same bank account before it, by the rule the import's preview uses
 * (`lastBefore`): of those that end before it starts (on an earlier day, or on its first day by the bank's times), the
 * one that ends last by those times, else their balances. When that can't be told it says so; which was stored last
 * never decides. A statement that overlaps it isn't the one before it.
 */
async function statementsBefore(db: Db, page: readonly StatementRow[]): Promise<Map<string, Before>> {
  const pairs = [...new Map(page.map((r) => [`${r.bankAccountId} ${r.fromDate}`, r])).values()];
  if (pairs.length === 0) return new Map();
  // The statements ending on each account's last day before each first day the page holds, and on that first day.
  const dayBefore = (r: StatementRow) =>
    sql`(select max(o.to_date) from finance_bank_statements o where o.bank_account_id = ${r.bankAccountId} and o.to_date < ${r.fromDate})`;
  const found = await db
    .select()
    .from(s)
    .where(
      or(
        ...pairs.map(
          (r) =>
            and(
              eq(s.bankAccountId, r.bankAccountId),
              or(eq(s.toDate, dayBefore(r)), eq(s.toDate, r.fromDate)),
            ) as SQL,
        ),
      ),
    );
  const out = new Map<string, Before>();
  for (const r of page) {
    const others = found.filter((o) => o.bankAccountId === r.bankAccountId && o.id !== r.id);
    const { item, known } = lastBefore(
      others.map((o) => ({ ...boundsOf(o), row: o })),
      boundsOf(r),
    );
    if (item) out.set(r.id, known ? { row: item.row } : { unknown: true });
  }
  return out;
}

/**
 * The page's statements with each account's statements of one last day ordered: the one that ends last first, weighed
 * against every statement of the account ending that day (also one on another page). Each of them says when which ends
 * last can't be told; the rest keep the page's order.
 */
async function lastFirst(
  db: Db,
  page: readonly StatementRow[],
): Promise<{ row: StatementRow; orderUnknown: boolean }[]> {
  const key = (r: Pick<StatementRow, 'bankAccountId' | 'toDate'>) =>
    JSON.stringify([r.bankAccountId, r.toDate]);
  const pairs = [...new Map(page.map((r) => [key(r), r])).values()];
  const sameDay =
    pairs.length === 0
      ? []
      : await db
          .select()
          .from(s)
          .where(
            or(...pairs.map((p) => and(eq(s.bankAccountId, p.bankAccountId), eq(s.toDate, p.toDate)) as SQL)),
          );
  const decided = new Map<string, { last: string | undefined; known: boolean }>();
  for (const pair of pairs) {
    const group = sameDay.filter((r) => key(r) === key(pair));
    if (group.length < 2) continue;
    const { item, known } = lastOf(group.map(boundsOf));
    decided.set(key(pair), { last: item?.id, known });
  }
  const out: { row: StatementRow; orderUnknown: boolean }[] = [];
  const placed = new Set<string>();
  for (const r of page) {
    if (placed.has(r.id)) continue;
    const said = decided.get(key(r));
    const group = said ? page.filter((o) => key(o) === key(r)) : [r];
    const ordered = said?.known
      ? [...group].sort((a, b) => Number(b.id === said.last) - Number(a.id === said.last))
      : group;
    for (const o of ordered) {
      placed.add(o.id);
      out.push({ row: o, orderUnknown: !!said && !said.known });
    }
  }
  return out;
}

/**
 * Each bank account's latest statement: of the statements ending on its last day, the one that ends last (`lastOf`),
 * weighed against all of them whatever a page would hold. When that can't be told the statement says so. Accounts in
 * the bank accounts list's order (by name), as many as that list holds.
 */
export async function latestStatements(
  db: Db,
  burrowId: string,
  query: { administrationId?: string; bankAccountId?: string },
): Promise<{ row: StatementRow; orderUnknown: boolean }[]> {
  const rows = await db
    .select({ statement: s })
    .from(s)
    .innerJoin(financeBankAccounts, eq(financeBankAccounts.id, s.bankAccountId))
    .where(
      and(
        eq(s.burrowId, burrowId),
        ...(query.administrationId ? [eq(s.adminId, query.administrationId)] : []),
        ...(query.bankAccountId ? [eq(s.bankAccountId, query.bankAccountId)] : []),
        sql`${s.toDate} = (select max(o.to_date) from finance_bank_statements o where o.bank_account_id = ${s.bankAccountId})`,
      ),
    )
    .orderBy(asc(financeBankAccounts.name), asc(financeBankAccounts.id), desc(s.id));
  const byAccount = new Map<string, StatementRow[]>();
  for (const { statement } of rows)
    byAccount.set(statement.bankAccountId, [...(byAccount.get(statement.bankAccountId) ?? []), statement]);
  return [...byAccount.values()].slice(0, FINANCE_LIST_MAX).flatMap((group) => {
    const { item, known } = lastOf(group.map((r) => ({ ...boundsOf(r), row: r })));
    return item ? [{ row: item.row, orderUnknown: !known }] : [];
  });
}

/** Statements as the apps see them: each with its lines' count and sum, and the statement before it. */
export async function statementViews(
  db: Db,
  shown: readonly { row: StatementRow; orderUnknown: boolean }[],
): Promise<FinanceBankStatement[]> {
  const ids = shown.map(({ row }) => row.id);
  // Each statement's lines counted and added up, to say whether the opening plus the lines gives the closing.
  const sums =
    ids.length === 0
      ? []
      : await db
          .select({
            statementId: financeBankLines.statementId,
            count: sql<number>`count(*)::int`,
            sum: sql<string>`coalesce(sum(${financeBankLines.amount}), 0)::text`,
          })
          .from(financeBankLines)
          .where(inArray(financeBankLines.statementId, ids))
          .groupBy(financeBankLines.statementId);
  // Exact or refused (`too_large`): a rounded sum could say a statement balances when it doesn't.
  const lines = new Map(sums.map((r) => [r.statementId, { count: r.count, sum: exactCents(r.sum) }]));
  const before = await statementsBefore(
    db,
    shown.map(({ row }) => row),
  );
  return shown.map(({ row, orderUnknown }) => {
    const b = before.get(row.id);
    return {
      ...toFinanceBankStatement(
        row,
        lines.get(row.id) ?? { count: 0, sum: 0 },
        b && 'row' in b ? b.row : null,
        orderUnknown,
      ),
      ...(b && 'unknown' in b ? { beforeUnknown: true } : {}),
    };
  });
}

export const financeBankRoutes: RouteDef[] = [
  financeRoute(F.bankStatements, async ({ access, services, query }) => {
    if (query.latest)
      return {
        statements: await statementViews(
          services.db,
          await latestStatements(services.db, access.burrow.id, query),
        ),
        nextCursor: null,
      };
    const rows = await services.db
      .select()
      .from(s)
      .where(
        and(
          eq(s.burrowId, access.burrow.id),
          ...(query.administrationId ? [eq(s.adminId, query.administrationId)] : []),
          ...(query.bankAccountId ? [eq(s.bankAccountId, query.bankAccountId)] : []),
          ...afterPage(query.cursor, s.toDate, s.id),
        ),
      )
      .orderBy(desc(s.toDate), desc(s.id))
      .limit(query.limit + 1);
    const page = rows.slice(0, query.limit);
    // The cursor is the last row in the page's own order (by day and id), whatever order the same day's are shown in.
    const last = page.at(-1);
    return {
      statements: await statementViews(services.db, await lastFirst(services.db, page)),
      nextCursor: rows.length > query.limit && last ? encodePage(last.toDate, last.id) : null,
    };
  }),

  financeRoute(F.bankLines, async ({ access, services, query, protocolMinor }) =>
    inSnapshot(services.db, async (snap) => {
      const guards = readsFinanceGuards(protocolMinor);
      const { rows: page, nextCursor } = await queryBankLinePage(snap, access.burrow.id, query);
      const ids = query.open ? page.flatMap((l) => (l.proposalId ? [l.proposalId] : [])) : [];
      const [drafts, waiting] = query.open
        ? await Promise.all([
            ids.length === 0
              ? []
              : snap
                  .select()
                  .from(financeProposals)
                  .where(
                    and(
                      eq(financeProposals.burrowId, access.burrow.id),
                      inArray(financeProposals.id, ids),
                      eq(financeProposals.status, 'draft'),
                    ),
                  ),
            waitingBankLines(snap, access.burrow.id, query),
          ])
        : [[], undefined];

      if (!guards) {
        const lines = page.map((r) => toFinanceBankLine(r, protocolMinor));
        if (!query.open) return { lines, nextCursor };
        return {
          lines,
          nextCursor,
          waiting,
          proposals: await withProblems(snap, drafts, protocolMinor),
        };
      }

      // One batched pass over this snapshot: open items, own accounts, own transfers and posting bounds loaded once
      // for draft `look` reasons, bank-line notes and *Pays an invoice* eligibility.
      const paysItem = readsFinancePaysItem(protocolMinor);
      const answersOn = readsFinanceAnswers(protocolMinor);
      const openLines = page.filter((l) => l.status === 'new' || l.status === 'proposed');
      const openLineAdminIds = [...new Set(openLines.map((l) => l.adminId))];
      const draftAdminIds = [...new Set(drafts.map((d) => d.adminId))];
      const allOpenAdminIds = [...new Set([...openLineAdminIds, ...draftAdminIds])];
      const [ownAccounts, boundsByAdmin, allOpenItems, ownTransfers] = await Promise.all([
        openLineAdminIds.length > 0 ? ownBankAccounts(snap, openLineAdminIds) : new Map(),
        openLineAdminIds.length > 0 ? postingBounds(snap, openLineAdminIds) : new Map(),
        allOpenAdminIds.length > 0 ? openItems(snap, allOpenAdminIds) : [],
        allOpenAdminIds.length > 0
          ? loadOwnTransferSnapshot(snap, access.burrow.id, allOpenAdminIds)
          : undefined,
      ]);
      const lookSnap =
        drafts.length > 0
          ? await loadLookSnapshot(snap, access.burrow.id, drafts, {
              openItems: allOpenItems,
              ownTransfers,
            })
          : undefined;
      const [notesByLine, canPaysByLine, answerFlagsByLine, proposals] = await Promise.all([
        computeBankLineNotes(snap, access.burrow.id, page, {
          ownAccounts,
          ownTransfers,
          boundsByAdmin,
          openItems: allOpenItems,
          openItemAdminIds: new Set(allOpenAdminIds),
          ...(lookSnap
            ? { reservations: lookSnap.reservations, reservationAdminIds: new Set(draftAdminIds) }
            : {}),
        }),
        paysItem ? computeCanPaysItem(snap, access.burrow.id, page, { ownAccounts, boundsByAdmin }) : null,
        answersOn
          ? computeBankAnswerFlags(snap, access.burrow.id, page, { ownAccounts, boundsByAdmin })
          : null,
        query.open ? withProblems(snap, drafts, protocolMinor, { lookSnapshot: lookSnap }) : [],
      ]);
      const lines = page.map((r) =>
        toFinanceBankLine(
          r,
          protocolMinor,
          notesByLine.get(r.id) ?? [],
          canPaysByLine?.get(r.id),
          answerFlagsByLine?.get(r.id),
        ),
      );
      // What Whombat knows of each waiting payment's party, for its row (an app that reads it).
      const hints = readsFinancePaymentRules(protocolMinor)
        ? { hints: [...(await paymentHints(snap, access.burrow.id, page)).values()] }
        : {};
      if (!query.open) return { lines, nextCursor, ...hints };
      return { lines, nextCursor, waiting, proposals, ...hints };
    }),
  ),

  financeRoute(F.bankAct, async (ctx) => {
    const out = await commitAs(ctx, financeBankAct, { bankLineId: ctx.params.bankLineId, act: ctx.body });
    return inSnapshot(ctx.services.db, async (snap) => {
      const guards = readsFinanceGuards(ctx.protocolMinor);
      const paysItem = readsFinancePaysItem(ctx.protocolMinor);
      const answersOn = readsFinanceAnswers(ctx.protocolMinor);
      const [notesByLine, canPaysByLine, answerFlagsByLine, proposal] = await Promise.all([
        guards ? computeBankLineNotes(snap, ctx.access.burrow.id, [out.line]) : null,
        paysItem ? computeCanPaysItem(snap, ctx.access.burrow.id, [out.line]) : null,
        answersOn ? computeBankAnswerFlags(snap, ctx.access.burrow.id, [out.line]) : null,
        out.proposal ? proposalView(snap, out.proposal, ctx.protocolMinor) : null,
      ]);
      return {
        line: toFinanceBankLine(
          out.line,
          ctx.protocolMinor,
          notesByLine?.get(out.line.id),
          canPaysByLine?.get(out.line.id),
          answerFlagsByLine?.get(out.line.id),
        ),
        proposal,
      };
    });
  }),

  financeRoute(F.bankPayItems, ({ access, services, params, query }) =>
    readBankPayItems(services.db, access.burrow.id, params.bankLineId, query),
  ),

  financeRoute(F.bankPayItem, async (ctx) => {
    const out = await commitAs(ctx, financeBankPayItem, {
      bankLineId: ctx.params.bankLineId,
      ...ctx.body,
    });
    return inSnapshot(ctx.services.db, async (snap) => {
      const guards = readsFinanceGuards(ctx.protocolMinor);
      const paysItem = readsFinancePaysItem(ctx.protocolMinor);
      const answersOn = readsFinanceAnswers(ctx.protocolMinor);
      const [notesByLine, canPaysByLine, answerFlagsByLine, proposal] = await Promise.all([
        guards ? computeBankLineNotes(snap, ctx.access.burrow.id, [out.line]) : null,
        paysItem ? computeCanPaysItem(snap, ctx.access.burrow.id, [out.line]) : null,
        answersOn ? computeBankAnswerFlags(snap, ctx.access.burrow.id, [out.line]) : null,
        proposalView(snap, out.proposal, ctx.protocolMinor),
      ]);
      return {
        line: toFinanceBankLine(
          out.line,
          ctx.protocolMinor,
          notesByLine?.get(out.line.id),
          canPaysByLine?.get(out.line.id),
          answerFlagsByLine?.get(out.line.id),
        ),
        proposal,
      };
    });
  }),

  financeRoute(F.bookPair, async (ctx) => {
    const out = await commitAs(ctx, financeBookPair, {
      bankLineId: ctx.params.bankLineId,
      ...ctx.body,
      ...(ctx.protocolMinor !== undefined ? { protocolMinor: ctx.protocolMinor } : {}),
    });
    // Both are booked: nothing is left in their way, and the line waits for nothing any more.
    return {
      invoice: out.invoice ? toFinanceProposal(out.invoice, [], ctx.protocolMinor) : null,
      payment: toFinanceProposal(out.payment, [], ctx.protocolMinor),
      line: toFinanceBankLine(out.line, ctx.protocolMinor, []),
    };
  }),

  financeRoute(F.bankAnswers, async ({ access, services, params, protocolMinor }) =>
    readBankLineAnswers(
      services.db,
      access.burrow.id,
      params.bankLineId,
      undefined,
      protocolMinor,
      readsFinanceCostAnswers(protocolMinor) && (await services.newerAutomations.financeCostAnswersReady()),
      readsFinancePaymentRules(protocolMinor) && (await services.newerAutomations.financeMoneyInReady()),
    ),
  ),

  financeRoute(F.bankAnswer, async (ctx) => {
    const input = { bankLineId: ctx.params.bankLineId, body: ctx.body };
    // An app that reads the offer gets the party's other lines that may take the same answer, read in the answer's own
    // command; an older one gets the answer alone.
    const out = readsFinanceSameWay(ctx.protocolMinor)
      ? await commitAs(ctx, financeBankAnswerOffering, input)
      : { ...(await commitAs(ctx, financeBankAnswer, input)), sameWay: null };
    return inSnapshot(ctx.services.db, async (snap) => {
      const guards = readsFinanceGuards(ctx.protocolMinor);
      const paysItem = readsFinancePaysItem(ctx.protocolMinor);
      const answersOn = readsFinanceAnswers(ctx.protocolMinor);
      const [notesByLine, canPaysByLine, answerFlagsByLine, proposal] = await Promise.all([
        guards ? computeBankLineNotes(snap, ctx.access.burrow.id, [out.line]) : null,
        paysItem ? computeCanPaysItem(snap, ctx.access.burrow.id, [out.line]) : null,
        answersOn ? computeBankAnswerFlags(snap, ctx.access.burrow.id, [out.line]) : null,
        proposalView(snap, out.proposal, ctx.protocolMinor),
      ]);
      return {
        line: toFinanceBankLine(
          out.line,
          ctx.protocolMinor,
          notesByLine?.get(out.line.id),
          canPaysByLine?.get(out.line.id),
          answerFlagsByLine?.get(out.line.id),
        ),
        proposal,
        ...(out.sameWay ? { sameWay: out.sameWay } : {}),
      };
    });
  }),

  financeRoute(F.bankAnswerSame, (ctx) =>
    commitAs(ctx, financeBankAnswerSame, { bankLineId: ctx.params.bankLineId, ...ctx.body }),
  ),
];
