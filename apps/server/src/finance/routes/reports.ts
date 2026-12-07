/**
 * Finance's report routes (docs/architecture/finance.md): trial balance, general ledger, open items, the VAT return,
 * the comparison with the accountant's figures (which keeps the differences up to date), explaining a difference,
 * setting the accountant's VAT return, and the CSV export. Owner only (`financeRoute`); reports read Whombat's own
 * journal, and every change goes through a command (`../commands/reports`).
 */
import { api } from '@whombat/core';
import { FINANCE_ICP_MINOR, FINANCE_PERIOD_PACKAGE_MINOR } from '@whombat/protocol/session';
import { burrowLocale } from '../../i18n/locale';
import { ApiError } from '../../lib/errors';
import { STREAM_DATA_CHUNK_BYTES } from '../../managed/session/streams';
import { commitAs } from '../../routes/burrows';
import { Raw, RawStream, type RouteDef } from '../../routes/define';
import { financeArchive } from '../archive';
import {
  financeExplainDifference,
  financeSetReferenceVat,
  financeTrackDifferences,
} from '../commands/reports';
import { dayIn } from '../dates';
import { financeEnabled, financeRoute, whenFinanceOff } from '../module';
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
import { icpReport } from '../reports/icp';
import { icpPackageSection } from '../reports/icp-package';
import { readPackageMissingInvoices } from '../reports/missing-invoices-package';
import { packageFileName, packagePeriodBounds, streamPeriodPackage } from '../reports/package';
import { vatThresholdsReport } from '../reports/thresholds';
import { vatReport } from '../reports/vat';
import { vatFilingPackageSection } from '../vat-filing/package';
import { readsFinanceIcp } from '../views';

const F = api.finance;

/**
 * The ICP listing and the thresholds (and their CSV) are read by apps from minor 73 on: an older app can't read what
 * they answer, so it updates first. Without a session minor (the assistant, a test) it is today's.
 */
function refuseBeforeIcp(protocolMinor: number | undefined): void {
  if (protocolMinor !== undefined && protocolMinor < FINANCE_ICP_MINOR)
    throw new ApiError('unavailable', 'Update the Whombat app, then try again.', {
      details: { code: 'update_app' },
    });
}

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

  financeRoute(F.reportsIcp, async ({ access, services, query, protocolMinor }) => {
    refuseBeforeIcp(protocolMinor);
    const admin = await administrationOf(services.db, access.burrow.id, query.administrationId);
    return icpReport(services.db, admin, query.period, protocolMinor);
  }),

  financeRoute(F.reportsThresholds, async ({ access, services, query, protocolMinor }) => {
    refuseBeforeIcp(protocolMinor);
    const admin = await administrationOf(services.db, access.burrow.id, query.administrationId);
    return vatThresholdsReport(services.db, admin, {
      ...(query.year !== undefined ? { year: query.year } : {}),
      ...(query.quarter !== undefined ? { quarter: query.quarter } : {}),
      today: dayIn(services.clock(), access.burrow.timeZone),
    });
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
    if (query.report === 'icp' || query.report === 'eu_kor') refuseBeforeIcp(protocolMinor);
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

  financeRoute(F.exportsPackage, async ({ access, services, query, protocolMinor }) => {
    // An app from before the package can't read what it is sent (its manifest, what was left out): it updates first.
    // Without a session minor (the assistant, a test) it is today's.
    if (protocolMinor !== undefined && protocolMinor < FINANCE_PERIOD_PACKAGE_MINOR)
      throw new ApiError('unavailable', 'Update the Whombat app, then try again.', {
        details: { code: 'update_app' },
      });
    const admin = await administrationOf(services.db, access.burrow.id, query.administrationId);
    // Validate the period up front so a bad period is refused before opening the export stream.
    packagePeriodBounds(admin, query.period, query.vatYear);
    const burrowId = access.burrow.id;
    const today = dayIn(services.clock(), access.burrow.timeZone);
    const fileName = packageFileName(admin, query.period);
    const archive = financeArchive(services);
    const locale = await burrowLocale(services);
    const stream = new RawStream(
      (signal) =>
        streamPeriodPackage(
          services.db,
          archive,
          burrowId,
          admin,
          query.period,
          today,
          access.burrow.timeZone,
          // Pieces the size of one session DATA frame, so none is split in two; with the returns marked filed.
          {
            now: services.clock(),
            signal,
            locale,
            pieceBytes: STREAM_DATA_CHUNK_BYTES,
            readMissingInvoices: readPackageMissingInvoices,
            vatYear: query.vatYear,
            extraSections: [
              vatFilingPackageSection(locale),
              ...(readsFinanceIcp(protocolMinor) ? [icpPackageSection] : []),
            ],
          },
        ),
      {
        onStart: (stop) => whenFinanceOff(services, burrowId, stop),
        checkReady: () => financeEnabled(services.db, burrowId),
      },
    );
    return new Raw(stream, 200, {
      'content-type': 'application/zip',
      'content-disposition': `attachment; filename="${fileName}"`,
    });
  }),
];
