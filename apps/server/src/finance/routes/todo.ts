/**
 * Finance's To do and overview routes (docs/architecture/finance.md): everything that waits for the owner in one list
 * (`../todo.ts`) and how each business is doing (`../overview.ts`). Owner only (`financeRoute`); reads only, but for
 * leaving a setup fact out for good, which goes through the commit pipeline (`../commands/setup.ts`).
 */
import { api } from '@whombat/core';
import { commitAs } from '../../routes/burrows';
import type { RouteDef } from '../../routes/define';
import { financeSetupDismiss } from '../commands/setup';
import { dayIn } from '../dates';
import { financeRoute } from '../module';
import { financeOverview } from '../overview';
import { financeTodo } from '../todo';
import { readsFinanceSetupLater } from '../views';

const F = api.finance;

export const financeTodoRoutes: RouteDef[] = [
  financeRoute(F.todo, async ({ access, services, query, protocolMinor }) => {
    const now = services.clock();
    return financeTodo(
      services.db,
      access.burrow.id,
      query,
      protocolMinor,
      await services.newerAutomations.financeRolesReady(),
      dayIn(now, access.burrow.timeZone),
      now,
    );
  }),

  financeRoute(F.overview, async ({ access, services, query, protocolMinor }) =>
    financeOverview(
      services.db,
      access.burrow.id,
      dayIn(services.clock(), access.burrow.timeZone),
      query.administrationId,
      protocolMinor,
      access.burrow.timeZone,
    ),
  ),

  financeRoute(F.setupDismiss, async (ctx) => {
    const { until, ...left } = await commitAs(ctx, financeSetupDismiss, {
      administrationId: ctx.params.administrationId,
      ...ctx.body,
    });
    // An older app knows only leaving a fact out for good: it never sends *Later*, nor reads its day.
    return until && readsFinanceSetupLater(ctx.protocolMinor) ? { ...left, until } : left;
  }),
];
