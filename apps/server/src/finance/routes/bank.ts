/**
 * Finance's bank routes (docs/architecture/finance.md): statements, their lines and what is done with a line.
 * Statements and lines come in through imports (`../bank/camt.ts`). What the owner does with a line (`bank.act`: set
 * aside, bring back, ask for a draft) is booking's (`../commands/booking`).
 */
import { api } from '@whombat/core';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { financeBankLines, financeBankStatements } from '../../db/schema/index';
import { commitAs } from '../../routes/burrows';
import type { RouteDef } from '../../routes/define';
import { toFinanceBankLine, toFinanceBankStatement } from '../bank/views';
import { proposalView } from '../booking/proposals';
import { financeBankAct } from '../commands/booking';
import { afterPage, encodePage } from '../imports/paging';
import { financeRoute } from '../module';

const F = api.finance;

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
    const lines = new Map(sums.map((s) => [s.statementId, { count: s.count, sum: Number(s.sum) }]));
    const last = page.at(-1);
    return {
      statements: page.map((r) => toFinanceBankStatement(r, lines.get(r.id) ?? { count: 0, sum: 0 })),
      nextCursor: rows.length > query.limit && last ? encodePage(last.toDate, last.id) : null,
    };
  }),

  financeRoute(F.bankLines, async ({ access, services, query }) => {
    const rows = await services.db
      .select()
      .from(financeBankLines)
      .where(
        and(
          eq(financeBankLines.burrowId, access.burrow.id),
          ...(query.administrationId ? [eq(financeBankLines.adminId, query.administrationId)] : []),
          ...(query.bankAccountId ? [eq(financeBankLines.bankAccountId, query.bankAccountId)] : []),
          ...(query.statementId ? [eq(financeBankLines.statementId, query.statementId)] : []),
          ...(query.status ? [eq(financeBankLines.status, query.status)] : []),
          ...afterPage(query.cursor, financeBankLines.bookingDate, financeBankLines.id),
        ),
      )
      .orderBy(desc(financeBankLines.bookingDate), desc(financeBankLines.id))
      .limit(query.limit + 1);
    const page = rows.slice(0, query.limit);
    const last = page.at(-1);
    return {
      lines: page.map(toFinanceBankLine),
      nextCursor: rows.length > query.limit && last ? encodePage(last.bookingDate, last.id) : null,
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
