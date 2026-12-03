/**
 * Finance's VAT return routes beside the return (docs/architecture/finance.md, “VAT return: filed, settled, paid”):
 * the *Filed* panel of a period, marking it filed or taking that back, and the provisional assessments for *Set aside*.
 * Owner only (`financeRoute`); every change goes through a command (`../vat-filing/commands`).
 */
import { api } from '@whombat/core';
import { commitAs } from '../../routes/burrows';
import type { RouteDef } from '../../routes/define';
import { dayIn } from '../dates';
import { financeRoute } from '../module';
import { administrationOf } from '../reads';
import { financeTaxAssessmentSet, financeVatFile, financeVatFilingUndo } from '../vat-filing/commands';
import { taxAssessmentsOf } from '../vat-filing/set-aside';
import { vatFilingView } from '../vat-filing/view';

const F = api.finance;

export const financeVatFilingRoutes: RouteDef[] = [
  financeRoute(F.vatFiling, async ({ access, services, query, protocolMinor }) => {
    const admin = await administrationOf(services.db, access.burrow.id, query.administrationId);
    return vatFilingView(
      services.db,
      {
        burrowId: access.burrow.id,
        timeZone: access.burrow.timeZone,
        today: dayIn(services.clock(), access.burrow.timeZone),
        protocolMinor,
      },
      admin,
      query.period,
    );
  }),

  financeRoute(F.vatFile, async (ctx) => commitAs(ctx, financeVatFile, ctx.body)),

  financeRoute(F.vatFilingUndo, async (ctx) => commitAs(ctx, financeVatFilingUndo, ctx.body)),

  financeRoute(F.taxAssessments, async ({ access, services, query }) => {
    const admin = await administrationOf(services.db, access.burrow.id, query.administrationId);
    return taxAssessmentsOf(services.db, admin, dayIn(services.clock(), access.burrow.timeZone));
  }),

  financeRoute(F.taxAssessmentSet, async (ctx) => commitAs(ctx, financeTaxAssessmentSet, ctx.body)),
];
