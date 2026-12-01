/**
 * Finance's bank routes (docs/architecture/finance.md): statements, their lines and what is done with a line.
 * Statements and lines come in through imports (`../bank/camt.ts`). What the owner does with a line (`bank.act`: set
 * aside, bring back, ask for a draft) is booking's (`../commands/booking`).
 */
import { api } from '@whombat/core';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import type { Db } from '../../db/client';
import { financeBankLines, financeBankStatements } from '../../db/schema/index';
import { commitAs } from '../../routes/burrows';
import type { RouteDef } from '../../routes/define';
import { type StatementRow, toFinanceBankLine, toFinanceBankStatement } from '../bank/views';
import { proposalView } from '../booking/proposals';
import { financeBankAct } from '../commands/booking';
import { afterPage, encodePage } from '../imports/paging';
import { financeRoute } from '../module';
import { listBankLines } from '../reads';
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
    const last = page.at(-1);
    return {
      statements: page.map((r) =>
        toFinanceBankStatement(r, lines.get(r.id) ?? { count: 0, sum: 0 }, before.get(r.id) ?? null),
      ),
      nextCursor: rows.length > query.limit && last ? encodePage(last.toDate, last.id) : null,
    };
  }),

  financeRoute(F.bankLines, async ({ access, services, query }) =>
    listBankLines(services.db, access.burrow.id, query),
  ),

  financeRoute(F.bankAct, async (ctx) => {
    const out = await commitAs(ctx, financeBankAct, { bankLineId: ctx.params.bankLineId, act: ctx.body });
    return {
      line: toFinanceBankLine(out.line),
      proposal: out.proposal ? await proposalView(ctx.services.db, out.proposal) : null,
    };
  }),
];
