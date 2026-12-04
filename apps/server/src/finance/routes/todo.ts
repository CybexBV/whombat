/**
 * Finance's To do and overview routes (docs/architecture/finance.md): everything that waits for the owner in one list
 * (`../todo.ts`) and how each business is doing (`../overview.ts`). Owner only (`financeRoute`); reads only.
 */
import { api } from '@whombat/core';
import type { RouteDef } from '../../routes/define';
import { dayIn } from '../dates';
import { financeRoute } from '../module';
import { financeOverview } from '../overview';
import { financeTodo } from '../todo';

const F = api.finance;

export const financeTodoRoutes: RouteDef[] = [
  financeRoute(F.todo, async ({ access, services, query, protocolMinor }) =>
    financeTodo(
      services.db,
      access.burrow.id,
      query,
      protocolMinor,
      await services.newerAutomations.financeRolesReady(),
      dayIn(services.clock(), access.burrow.timeZone),
    ),
  ),

  financeRoute(F.overview, async ({ access, services, query, protocolMinor }) =>
    financeOverview(
      services.db,
      access.burrow.id,
      dayIn(services.clock(), access.burrow.timeZone),
      query.administrationId,
      protocolMinor,
    ),
  ),
];
