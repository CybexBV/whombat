/**
 * Finance's report routes (docs/architecture/finance.md): trial balance, general ledger, open items, the VAT return,
 * the comparison with the accountant's figures (which keeps the differences up to date), explaining a difference,
 * setting the accountant's VAT return, and the CSV export. Owner only (`financeRoute`); reports read Whombat's own
 * journal, and every change goes through a command (`../commands/reports`).
 */
import { api } from '@whombat/core';
import { commitAs } from '../../routes/burrows';
import { Raw, type RouteDef } from '../../routes/define';
import {
  financeExplainDifference,
  financeSetReferenceVat,
  financeTrackDifferences,
} from '../commands/reports';
import { dayIn } from '../dates';
import { financeRoute } from '../module';
import { administrationOf, ledgerOf, openItemsOf } from '../reads';
import { accountantReport } from '../reports/accountant';
import { trialBalance } from '../reports/balances';
import {
  compareFigures,
  comparisonView,
  differenceChanges,
  storedDifferences,
  toFinanceDifference,
} from '../reports/comparison';
import { financeCsv } from '../reports/csv';
import { vatReport } from '../reports/vat';

const F = api.finance;

export const financeReportRoutes: RouteDef[] = [
  financeRoute(F.reportsTrialBalance, async ({ access, services, query }) => {
    const admin = await administrationOf(services.db, access.burrow.id, query.administrationId);
    return trialBalance(services.db, admin, query.from, query.to);
  }),

  financeRoute(F.reportsLedger, async ({ access, services, query, protocolMinor }) => {
    const admin = await administrationOf(services.db, access.burrow.id, query.administrationId);
    return ledgerOf(services.db, admin, query, protocolMinor);
  }),

  financeRoute(F.reportsOpenItems, async ({ access, services, query, protocolMinor }) => {
    const admin = await administrationOf(services.db, access.burrow.id, query.administrationId);
    const at = query.at ?? dayIn(services.clock(), access.burrow.timeZone);
    return openItemsOf(services.db, admin, { ...query, at }, protocolMinor);
  }),

  financeRoute(F.reportsVat, async ({ access, services, query, protocolMinor }) => {
    const admin = await administrationOf(services.db, access.burrow.id, query.administrationId);
    return vatReport(services.db, admin, query.period, query.cursor, protocolMinor);
  }),

  financeRoute(F.reportsComparison, async (ctx) => {
    const { access, services, query } = ctx;
    const admin = await administrationOf(services.db, access.burrow.id, query.administrationId);
    let figures = await compareFigures(services.db, admin, query.period);
    let stored = await storedDifferences(services.db, admin.id, query.period);
    // Every difference is kept until it is explained: a read that finds one new or changed records it first.
    if (!figures.waiting && differenceChanges(figures.rows, stored) > 0) {
      const tracked = await commitAs(ctx, financeTrackDifferences, {
        administrationId: admin.id,
        period: query.period,
      });
      figures = tracked.figures;
      stored = tracked.differences;
    }
    return comparisonView(admin.id, query.period, figures, stored, query.scope);
  }),

  financeRoute(F.reportsAccountant, async ({ access, services, query, protocolMinor }) => {
    const admin = await administrationOf(services.db, access.burrow.id, query.administrationId);
    return accountantReport(
      services.db,
      access.burrow.id,
      admin,
      query.from,
      query.to,
      dayIn(services.clock(), access.burrow.timeZone),
      protocolMinor,
    );
  }),

  financeRoute(F.differencesExplain, async (ctx) => {
    const row = await commitAs(ctx, financeExplainDifference, {
      ...ctx.body,
      differenceId: ctx.params.differenceId,
    });
    return { difference: toFinanceDifference(row) };
  }),

  financeRoute(F.referenceSetVat, async (ctx) => commitAs(ctx, financeSetReferenceVat, ctx.body)),

  financeRoute(F.exportsCsv, async ({ access, services, query, protocolMinor }) => {
    const admin = await administrationOf(services.db, access.burrow.id, query.administrationId);
    const { csv, fileName } = await financeCsv(
      services.db,
      admin,
      query,
      dayIn(services.clock(), access.burrow.timeZone),
      undefined,
      protocolMinor,
    );
    return new Raw(csv, 200, {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': `attachment; filename="${fileName}"`,
    });
  }),
];
