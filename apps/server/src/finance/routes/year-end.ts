/**
 * Finance's year-end checklist routes (docs/architecture/finance.md, plan item 18): the checklists Reports shows for a
 * business, and saving the owner's answers through its command (`../commands/year-end`). Owner only (`financeRoute`).
 */
import { api } from '@whombat/core';
import { commitAs } from '../../routes/burrows';
import type { RouteDef } from '../../routes/define';
import { financeYearEndSave } from '../commands/year-end';
import { dayIn } from '../dates';
import { financeRoute } from '../module';
import { administrationOf } from '../reads';
import { yearEndList } from '../reports/year-end';

const F = api.finance;

export const financeYearEndRoutes: RouteDef[] = [
  financeRoute(F.yearEnd, async ({ access, services, query }) => {
    const admin = await administrationOf(services.db, access.burrow.id, query.administrationId);
    const today = dayIn(services.clock(), access.burrow.timeZone);
    return { checklists: await yearEndList(services.db, admin, today, { from: query.from, to: query.to }) };
  }),

  financeRoute(F.yearEndSave, async (ctx) => commitAs(ctx, financeYearEndSave, ctx.body)),
];
