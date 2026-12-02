/**
 * Finance's bank routes (docs/architecture/finance.md): statements, their lines and what is done with a line. The
 * statements come newest last day first, and of an account's statements ending the same day the one that ends last
 * first, by the bank's times, else their balances (`../bank/order.ts`); each says when that can't be told.
 * Statements and lines come in through imports (`../bank/camt.ts`). What the owner does with a line (`bank.act`: set
 * aside, bring back, ask for a draft) is booking's (`../commands/booking`).
 */
import { api } from '@whombat/core';
import { and, desc, eq, inArray, or, type SQL, sql } from 'drizzle-orm';
import type { Db } from '../../db/client';
import { financeBankLines, financeBankStatements, financeProposals } from '../../db/schema/index';
import { commitAs } from '../../routes/burrows';
import type { RouteDef } from '../../routes/define';
import { lastOf } from '../bank/order';
import { type StatementRow, toFinanceBankLine, toFinanceBankStatement } from '../bank/views';
import { proposalView, withProblems } from '../booking/proposals';
import { financeBankAct } from '../commands/booking';
import { afterPage, encodePage } from '../imports/paging';
import { financeRoute } from '../module';
import { listBankLines, waitingBankLines } from '../reads';
import { exactCents } from '../reports/balances';

const F = api.finance;

type Before = Pick<StatementRow, 'toDate' | 'closingBalance'>;

/**
 * For each statement, the statement of the same bank account before it: the one that ends latest before its first day
 * (the newest stored first among equals), as the import's preview compares them. A statement that overlaps it isn't the
 * one before it.
 */
async function statementsBefore(db: Db, page: readonly StatementRow[]): Promise<Map<string, Before>> {
  const accounts = [...new Set(page.map((s) => s.bankAccountId))];
  if (accounts.length === 0) return new Map();
  const all = await db
    .select({
      id: financeBankStatements.id,
      bankAccountId: financeBankStatements.bankAccountId,
      toDate: financeBankStatements.toDate,
      closingBalance: financeBankStatements.closingBalance,
      createdAt: financeBankStatements.createdAt,
    })
    .from(financeBankStatements)
    .where(inArray(financeBankStatements.bankAccountId, accounts))
    .orderBy(desc(financeBankStatements.toDate), desc(financeBankStatements.createdAt));
  const out = new Map<string, Before>();
  for (const s of page) {
    const prev = all.find(
      (o) => o.bankAccountId === s.bankAccountId && o.id !== s.id && o.toDate < s.fromDate,
    );
    if (prev) out.set(s.id, prev);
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
  const key = (s: Pick<StatementRow, 'bankAccountId' | 'toDate'>) =>
    JSON.stringify([s.bankAccountId, s.toDate]);
  const pairs = [...new Map(page.map((s) => [key(s), s])).values()];
  const sameDay =
    pairs.length === 0
      ? []
      : await db
          .select()
          .from(financeBankStatements)
          .where(
            or(
              ...pairs.map(
                (p) =>
                  and(
                    eq(financeBankStatements.bankAccountId, p.bankAccountId),
                    eq(financeBankStatements.toDate, p.toDate),
                  ) as SQL,
              ),
            ),
          );
  const decided = new Map<string, { last: string | undefined; known: boolean }>();
  for (const pair of pairs) {
    const group = sameDay.filter((s) => key(s) === key(pair));
    if (group.length < 2) continue;
    const { item, known } = lastOf(
      group.map((s) => ({
        id: s.id,
        fromDate: s.fromDate,
        toDate: s.toDate,
        fromAt: s.fromAt?.getTime() ?? null,
        toAt: s.toAt?.getTime() ?? null,
        opening: s.openingBalance,
        closing: s.closingBalance,
      })),
    );
    decided.set(key(pair), { last: item?.id, known });
  }
  const out: { row: StatementRow; orderUnknown: boolean }[] = [];
  const placed = new Set<string>();
  for (const s of page) {
    if (placed.has(s.id)) continue;
    const said = decided.get(key(s));
    const group = said ? page.filter((o) => key(o) === key(s)) : [s];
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

export const financeBankRoutes: RouteDef[] = [
  financeRoute(F.bankStatements, async ({ access, services, query }) => {
    const rows = await services.db
      .select()
      .from(financeBankStatements)
      .where(
        and(
          eq(financeBankStatements.burrowId, access.burrow.id),
          ...(query.administrationId ? [eq(financeBankStatements.adminId, query.administrationId)] : []),
          ...(query.bankAccountId ? [eq(financeBankStatements.bankAccountId, query.bankAccountId)] : []),
          ...afterPage(query.cursor, financeBankStatements.toDate, financeBankStatements.id),
        ),
      )
      .orderBy(desc(financeBankStatements.toDate), desc(financeBankStatements.id))
      .limit(query.limit + 1);
    const page = rows.slice(0, query.limit);
    // Each statement's lines counted and added up, to say whether the opening plus the lines gives the closing.
    const sums =
      page.length === 0
        ? []
        : await services.db
            .select({
              statementId: financeBankLines.statementId,
              count: sql<number>`count(*)::int`,
              sum: sql<string>`coalesce(sum(${financeBankLines.amount}), 0)::text`,
            })
            .from(financeBankLines)
            .where(
              inArray(
                financeBankLines.statementId,
                page.map((r) => r.id),
              ),
            )
            .groupBy(financeBankLines.statementId);
    // Exact or refused (`too_large`): a rounded sum could say a statement balances when it doesn't.
    const lines = new Map(sums.map((s) => [s.statementId, { count: s.count, sum: exactCents(s.sum) }]));
    const before = await statementsBefore(services.db, page);
    // The cursor is the last row in the page's own order (by day and id), whatever order the same day's are shown in.
    const last = page.at(-1);
    return {
      statements: (await lastFirst(services.db, page)).map(({ row, orderUnknown }) =>
        toFinanceBankStatement(
          row,
          lines.get(row.id) ?? { count: 0, sum: 0 },
          before.get(row.id) ?? null,
          orderUnknown,
        ),
      ),
      nextCursor: rows.length > query.limit && last ? encodePage(last.toDate, last.id) : null,
    };
  }),

  financeRoute(F.bankLines, async ({ access, services, query }) => {
    const list = await listBankLines(services.db, access.burrow.id, query);
    if (!query.open) return list;
    // The queue's page, with what it needs whatever page it is: the true counts of what waits, and its lines' drafts.
    const ids = list.lines.flatMap((l) => (l.proposalId ? [l.proposalId] : []));
    const drafts =
      ids.length === 0
        ? []
        : await services.db
            .select()
            .from(financeProposals)
            .where(
              and(
                eq(financeProposals.burrowId, access.burrow.id),
                inArray(financeProposals.id, ids),
                eq(financeProposals.status, 'draft'),
              ),
            );
    return {
      ...list,
      waiting: await waitingBankLines(services.db, access.burrow.id, query),
      proposals: await withProblems(services.db, drafts),
    };
  }),

  financeRoute(F.bankAct, async (ctx) => {
    const out = await commitAs(ctx, financeBankAct, { bankLineId: ctx.params.bankLineId, act: ctx.body });
    return {
      line: toFinanceBankLine(out.line),
      proposal: out.proposal ? await proposalView(ctx.services.db, out.proposal) : null,
    };
  }),
];
