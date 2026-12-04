/**
 * Finance's year-end checklist routes (docs/architecture/finance.md, plan item 18): the checklists Reports shows for a
 * business, and saving the owner's answers through its command (`../commands/year-end`). Owner only (`financeRoute`).
 */
import { api } from '@whombat/core';
import { FINANCE_YEAR_END_MINOR } from '@whombat/protocol/session';
import { ApiError } from '../../lib/errors';
import { commitAs } from '../../routes/burrows';
import type { RouteDef } from '../../routes/define';
import { financeYearEndSave } from '../commands/year-end';
import { dayIn } from '../dates';
import { financeRoute } from '../module';
import { administrationOf } from '../reads';
import { yearEndList } from '../reports/year-end';

const F = api.finance;

/**
 * An app from before the checklist reads neither op: it would save answers it can't show again. The assistant and
 * internal calls name no minor and pass.
 */
function fromYearEndMinor(protocolMinor: number | undefined): void {
  if (protocolMinor !== undefined && protocolMinor < FINANCE_YEAR_END_MINOR)
    throw new ApiError('unavailable', 'Update the Whombat app, then try again.');
}

export const financeYearEndRoutes: RouteDef[] = [
  financeRoute(F.yearEnd, async ({ access, services, query, protocolMinor }) => {
    fromYearEndMinor(protocolMinor);
    const admin = await administrationOf(services.db, access.burrow.id, query.administrationId);
    const at = { today: dayIn(services.clock(), access.burrow.timeZone), timeZone: access.burrow.timeZone };
    return { checklists: await yearEndList(services.db, admin, at, { from: query.from, to: query.to }) };
  }),

  financeRoute(F.yearEndSave, async (ctx) => {
    fromYearEndMinor(ctx.protocolMinor);
    return commitAs(ctx, financeYearEndSave, ctx.body);
  }),
];
