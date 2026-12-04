/**
 * Routes for Finance tax, KVK and accountant-handover deadlines (item 13).
 * Owner-only (`financeRoute`); every write goes through the commit pipeline (`../commands/deadlines`).
 */
import { api } from '@whombat/core';
import { commitAs } from '../../routes/burrows';
import type { RouteDef } from '../../routes/define';
import { financeDeadlineFilerSet, financeDeadlineSet } from '../commands/deadlines';
import { dayIn } from '../dates';
import { loadBusinessDeadlines } from '../deadlines';
import { financeRoute } from '../module';

const F = api.finance;

export const financeDeadlineRoutes: RouteDef[] = [
  financeRoute(F.deadlinesList, async ({ access, services, query }) => {
    const loaded = await loadBusinessDeadlines(
      services.db,
      access.burrow.id,
      dayIn(services.clock(), access.burrow.timeZone),
      query.administrationId,
      query.period ? { period: query.period } : { periods: true },
    );
    return { today: loaded.today, businesses: loaded.businesses };
  }),

  financeRoute(F.deadlinesSet, async (ctx) =>
    commitAs(ctx, financeDeadlineSet, {
      administrationId: ctx.params.administrationId,
      ...ctx.body,
    }),
  ),

  financeRoute(F.deadlineFilerSet, async (ctx) =>
    commitAs(ctx, financeDeadlineFilerSet, {
      administrationId: ctx.params.administrationId,
      ...ctx.body,
    }),
  ),
];
